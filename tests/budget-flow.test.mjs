import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { OutboxWorker } from '../host/application/outbox-worker.js'
import { BudgetManager } from '../host/application/budget-manager.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let operationCounter = 0

function nextOperation(prefix) {
  operationCounter += 1
  return 'm22_' + prefix + '_' + operationCounter
}

function makeClock(start = '2027-01-01T00:00:00.000Z') {
  let current = Date.parse(start)
  return {
    now: () => new Date(current).toISOString(),
    advance(ms) {
      current += ms
    },
    millis: () => current,
  }
}

async function submit(engine, type, payload) {
  const view = await engine.bootstrap()
  return await engine.submitCommand({
    type,
    operationId: nextOperation(type.replaceAll('.', '_')),
    expectedRevision: view.revision,
    payload,
  })
}

async function setup() {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = makeClock()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m22',
    projectName: 'M2-2 project',
    rootPath: '/tmp/m22',
    clock: clock.now,
  })
  await engine.open()
  const objective = await submit(engine, 'objective.create', {
    title: 'M2-2 goal',
    brief: '',
    risk: 'low',
  })
  const session = await sessions.createSession({ cwd: '/tmp/m22', agentPreset: 'standard' })
  await submit(engine, 'seat.bind', {
    seatId: 'seat_exec_1',
    sessionId: session.sessionId,
    label: 'Executor 1',
    roles: ['backend'],
    capacity: { maxRuns: 2 },
  })
  const worker = new OutboxWorker({
    core: engine,
    sessions,
    clock: clock.now,
    promptTimeoutMs: 500,
  })
  const budget = new BudgetManager({
    core: engine,
    sessions,
    clock: clock.now,
    intervalMs: 3000,
  })
  return {
    engine,
    sessions,
    clock,
    worker,
    budget,
    objectiveId: objective.data.objectiveId,
    sessionId: session.sessionId,
  }
}

async function createItem(engine, objectiveId, { title = 'Work item' } = {}) {
  const result = await submit(engine, 'workItem.create', {
    objectiveId,
    title,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  return { ...result, workItemId: result.data.workItemId }
}

function openBudgetException(view) {
  return Object.values(view.snapshot.exceptions)
    .find(exception => exception.kind === 'budget' && exception.state === 'open') ?? null
}

test('wakeup budget auto-pauses, opens a budget exception and resumes after the owner raises the limit', async () => {
  const { engine, worker, objectiveId } = await setup()
  await submit(engine, 'policy.update', {
    budgets: {
      project: { dailyTokens: 0, dailyWakeups: 1, maxConcurrentRuns: 4 },
      seat: { dailyTokens: 0, dailyWakeups: 0 },
      contextHighWaterPercent: 0,
    },
  })
  const itemA = await createItem(engine, objectiveId, { title: 'Wakeup A' })
  assert.equal(await worker.tick(), 1)
  let view = await engine.bootstrap()
  assert.equal(view.snapshot.project.schedule, 'paused')
  assert.match(view.snapshot.project.pauseReason, /唤醒/)
  assert.equal(view.budget.exhausted, true)
  assert.equal(view.budget.usage.project.wakeups, 1)
  assert.ok(view.budget.violations.some(item => item.metric === 'wakeups'))
  const exception = openBudgetException(view)
  assert.ok(exception)
  assert.deepEqual(exception.options, ['acknowledge'])

  const itemB = await createItem(engine, objectiveId, { title: 'Wakeup B' })
  assert.equal(itemB.data.autoAssignments, undefined)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[itemB.workItemId].state, 'ready')

  const acknowledged = await submit(engine, 'exception.resolve', {
    id: exception.id,
    decision: 'acknowledge',
    reason: 'owner saw the budget alert',
  })
  assert.equal(acknowledged.data.decision, 'acknowledge')
  view = await engine.bootstrap()
  assert.equal(view.snapshot.project.schedule, 'paused')
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')

  await submit(engine, 'policy.update', { budgets: { project: { dailyWakeups: 5 } } })
  await submit(engine, 'workItem.cancel', {
    id: itemA.workItemId,
    reason: 'free the seat before resuming',
  })
  const resumed = await submit(engine, 'project.resume', { reason: 'budget raised' })
  assert.equal(resumed.data.autoAssignments.length, 1)
  assert.equal(resumed.data.autoAssignments[0].workItemId, itemB.workItemId)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.project.schedule, 'running')
  assert.equal(view.snapshot.workItems[itemB.workItemId].state, 'assigned')
})

test('token samples accumulate deltas, warn at 80% and pause at 100%', async () => {
  const { engine, sessions, worker, budget, objectiveId, sessionId } = await setup()
  await submit(engine, 'policy.update', {
    budgets: {
      project: { dailyTokens: 1000, dailyWakeups: 0, maxConcurrentRuns: 4 },
      seat: { dailyTokens: 0, dailyWakeups: 0 },
      contextHighWaterPercent: 0,
    },
  })
  await createItem(engine, objectiveId, { title: 'Token item' })
  assert.equal(await worker.tick(), 1)

  const projection = (tokens) => ({
    kind: 'sequenced',
    values: {
      tokenUsage: {
        uncachedInputTokens: tokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
  })
  sessions.setProjections(sessionId, projection(1000))
  assert.equal(await budget.tick(), true)
  let view = await engine.bootstrap()
  assert.equal(view.budget.usage.project.tokens, 0)
  assert.equal(view.snapshot.project.schedule, 'running')

  sessions.setProjections(sessionId, projection(1800))
  assert.equal(await budget.tick(), true)
  view = await engine.bootstrap()
  assert.equal(view.budget.usage.project.tokens, 800)
  assert.equal(view.budget.exhausted, false)
  assert.equal(view.snapshot.project.schedule, 'running')
  assert.ok(view.budget.warnings.some(item => item.metric === 'tokens' && item.percent === 80))

  sessions.setProjections(sessionId, projection(2100))
  assert.equal(await budget.tick(), true)
  view = await engine.bootstrap()
  assert.equal(view.budget.usage.project.tokens, 1100)
  assert.equal(view.budget.exhausted, true)
  assert.equal(view.snapshot.project.schedule, 'paused')
  const exception = openBudgetException(view)
  assert.ok(exception)
  assert.match(exception.reason, /Token/)

  await submit(engine, 'policy.update', { budgets: { project: { dailyTokens: 5000 } } })
  view = await engine.bootstrap()
  assert.equal(view.budget.exhausted, false)
  assert.equal(view.snapshot.project.schedule, 'paused')
  assert.equal(openBudgetException(view), null)
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
})

test('context high-water samples pause the project only after the threshold is reached', async () => {
  const { engine, sessions, worker, budget, objectiveId, sessionId } = await setup()
  await submit(engine, 'policy.update', {
    budgets: {
      project: { dailyTokens: 0, dailyWakeups: 0, maxConcurrentRuns: 4 },
      seat: { dailyTokens: 0, dailyWakeups: 0 },
      contextHighWaterPercent: 80,
    },
  })
  await createItem(engine, objectiveId, { title: 'Context item' })
  assert.equal(await worker.tick(), 1)

  const projection = (pressureTokens) => ({
    kind: 'sequenced',
    values: {
      contextPressure: { pressureTokens, contextWindow: 100 },
    },
  })
  sessions.setProjections(sessionId, projection(75))
  assert.equal(await budget.tick(), true)
  let view = await engine.bootstrap()
  assert.equal(view.snapshot.project.schedule, 'running')
  assert.equal(view.budget.usage.seats.seat_exec_1.pressureTokens, 75)
  assert.equal(view.budget.exhausted, false)

  sessions.setProjections(sessionId, projection(85))
  assert.equal(await budget.tick(), true)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.project.schedule, 'paused')
  assert.equal(view.budget.exhausted, true)
  assert.ok(view.budget.violations.some(item => item.metric === 'context'))
  const exception = openBudgetException(view)
  assert.ok(exception)
  assert.match(exception.reason, /上下文/)
})

test('project concurrency queues ready work and resumes it when capacity is free', async () => {
  const { engine, objectiveId } = await setup()
  await submit(engine, 'policy.update', {
    budgets: {
      project: { dailyTokens: 0, dailyWakeups: 0, maxConcurrentRuns: 1 },
      seat: { dailyTokens: 0, dailyWakeups: 0 },
      contextHighWaterPercent: 0,
    },
  })
  const itemA = await createItem(engine, objectiveId, { title: 'Concurrency A' })
  assert.equal(itemA.data.autoAssignments.length, 1)
  const itemB = await createItem(engine, objectiveId, { title: 'Concurrency B' })
  assert.equal(itemB.data.autoAssignments, undefined)
  let view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[itemB.workItemId].state, 'ready')
  assert.equal(view.budget.maxConcurrentRuns, 1)
  assert.equal(view.budget.activeRuns, 1)

  await submit(engine, 'workItem.cancel', {
    id: itemA.workItemId,
    reason: 'free project concurrency',
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[itemB.workItemId].state, 'assigned')
  assert.equal(view.budget.activeRuns, 1)
})

test('UTC day rollover resets daily counters and establishes a fresh token baseline', async () => {
  const { engine, sessions, worker, budget, clock, objectiveId, sessionId } = await setup()
  await submit(engine, 'policy.update', {
    budgets: {
      project: { dailyTokens: 0, dailyWakeups: 0, maxConcurrentRuns: 4 },
      seat: { dailyTokens: 0, dailyWakeups: 0 },
      contextHighWaterPercent: 0,
    },
  })
  await createItem(engine, objectiveId, { title: 'Day rollover item' })
  assert.equal(await worker.tick(), 1)
  const projection = (tokens) => ({
    kind: 'sequenced',
    values: {
      tokenUsage: {
        uncachedInputTokens: tokens,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    },
  })
  sessions.setProjections(sessionId, projection(1000))
  assert.equal(await budget.tick(), true)
  clock.advance(24 * 60 * 60 * 1000)
  sessions.setProjections(sessionId, projection(1000))
  assert.equal(await budget.tick(), true)
  const view = await engine.bootstrap()
  assert.equal(view.budget.day, '2027-01-02')
  assert.equal(view.budget.usage.project.tokens, 0)
  assert.equal(view.budget.usage.project.wakeups, 0)
  assert.equal(view.budget.usage.seats.seat_exec_1.tokenTotal, 1000)
  assert.equal(view.budget.usage.seats.seat_exec_1.tokens, 0)
})
