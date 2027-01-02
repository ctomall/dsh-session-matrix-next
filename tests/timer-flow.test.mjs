import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { OutboxWorker } from '../host/application/outbox-worker.js'
import { TimerManager } from '../host/application/timer-manager.js'
import { FakeKvTable, FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let operationCounter = 0

function nextOperation(prefix) {
  operationCounter += 1
  return 'm17_' + prefix + '_' + operationCounter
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

class PersistentStorageDomain {
  constructor() {
    this.domains = new Map()
    this.opened = []
    this.closed = 0
  }

  async open(spec) {
    this.opened.push(spec)
    let tables = this.domains.get(spec.name)
    if (tables === undefined) {
      tables = new Map()
      for (const tableName of Object.keys(spec.tables ?? {})) {
        tables.set(tableName, new FakeKvTable())
      }
      this.domains.set(spec.name, tables)
    }
    return {
      name: spec.name,
      table: name => {
        const table = tables.get(name)
        if (table === undefined) throw new Error('table 不存在：' + name)
        return table
      },
      close: async () => {
        this.closed += 1
      },
    }
  }
}

async function setup({ reviewer = false, capacity = 1 } = {}) {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = makeClock()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m17',
    projectName: 'M1-7 project',
    rootPath: '/tmp/m17',
    clock: clock.now,
  })
  await engine.open()
  const view = await engine.bootstrap()
  const executorSession = await sessions.createSession({ cwd: '/tmp/m17', agentPreset: 'standard' })
  const reviewerSession = reviewer
    ? await sessions.createSession({ cwd: '/tmp/m17', agentPreset: 'standard' })
    : null
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: nextOperation('objective'),
    expectedRevision: view.revision,
    payload: { title: 'M1-7 goal', brief: '', risk: 'low' },
  })
  const executorSeat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: nextOperation('exec_seat'),
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: executorSession.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: capacity },
    },
  })
  let revision = executorSeat.revision
  let reviewerSeatId = null
  if (reviewer) {
    const seat = await engine.submitCommand({
      type: 'seat.bind',
      operationId: nextOperation('review_seat'),
      expectedRevision: revision,
      payload: {
        seatId: 'seat_review',
        sessionId: reviewerSession.sessionId,
        label: 'Reviewer',
        roles: ['review'],
        capacity: { maxRuns: 1 },
      },
    })
    revision = seat.revision
    reviewerSeatId = seat.data.seatId
  }
  const worker = new OutboxWorker({
    core: engine,
    sessions,
    clock: clock.now,
    promptTimeoutMs: 500,
  })
  const timers = new TimerManager({
    core: engine,
    sessions,
    clock: clock.now,
    promptTimeoutMs: 500,
  })
  return {
    engine,
    sessions,
    clock,
    objectiveId: objective.data.objectiveId,
    executorSession,
    reviewerSession,
    reviewerSeatId,
    worker,
    timers,
    revision,
  }
}

async function createItem(engine, objectiveId, { title = 'Work item', dependencies = [], requiresApproval = false } = {}) {
  const view = await engine.bootstrap()
  const result = await engine.submitCommand({
    type: 'workItem.create',
    operationId: nextOperation('item'),
    expectedRevision: view.revision,
    payload: {
      objectiveId,
      title,
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies,
      risk: 'medium',
      requiresApproval,
    },
  })
  return { ...result, workItemId: result.data.workItemId }
}

function reportDone(runId, summary = 'implemented the item') {
  return {
    runId,
    status: 'done',
    summary,
    artifacts: [{ path: 'src/a.js', description: 'implementation' }],
    checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
  }
}

function openExceptionOf(view, workItemId) {
  return Object.values(view.snapshot.exceptions).find(exception => (
    exception.workItemId === workItemId && exception.state === 'open'
  )) ?? null
}

test('persistent SLA and retry timers drive retry exhaustion into the inbox and owner retry resumes', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, executorSession, objectiveId } = context
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const firstRunId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)

  clock.advance(11 * 60_000)
  assert.equal(await timers.tick(), 1)
  let view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.equal(current.waitingOn.kind, 'retry')
  assert.equal(current.waitingOn.refId, firstRunId)
  assert.equal(current.retryCount, 1)
  const firstRetry = view.timers.find(timer => timer.kind === 'run.retry' && timer.refId === firstRunId)
  assert.ok(firstRetry)
  assert.equal(Date.parse(firstRetry.dueAt) - clock.millis(), 30_000)
  assert.equal(openExceptionOf(view, itemId), null)

  clock.advance(30_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const secondRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.notEqual(secondRunId, firstRunId)
  assert.equal(view.snapshot.runs[secondRunId].state, 'queued')
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)

  clock.advance(11 * 60_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.equal(current.waitingOn.kind, 'retry')
  assert.equal(current.waitingOn.refId, secondRunId)
  assert.equal(current.retryCount, 2)
  const secondRetry = view.timers.find(timer => timer.kind === 'run.retry' && timer.refId === secondRunId)
  assert.ok(secondRetry)
  assert.equal(Date.parse(secondRetry.dueAt) - clock.millis(), 60_000)

  clock.advance(60_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const thirdRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)

  clock.advance(11 * 60_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.kind, 'input')
  assert.equal(current.waitingOn.reason, 'retry_exhausted')
  assert.equal(current.waitingOn.refId, thirdRunId)
  assert.equal(current.retryCount, 2)
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'retry_exhausted')
  assert.deepEqual(exception.options, ['retry', 'cancel'])
  assert.equal(exception.runId, thirdRunId)
  assert.equal(view.timers.some(timer => timer.kind === 'run.retry' && timer.refId === thirdRunId), false)

  const resolved = await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('resolve_retry'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'retry', reason: 'owner retry after reviewing the failure' },
  })
  assert.equal(resolved.data.exceptionId, exception.id)
  assert.equal(resolved.data.decision, 'retry')
  assert.equal(resolved.data.autoAssignments.length, 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'assigned')
  assert.equal(current.waitingOn.kind, 'run')
  const resolvedException = view.snapshot.exceptions[exception.id]
  assert.equal(resolvedException.state, 'resolved')
  assert.equal(resolvedException.decision.actor, 'owner')
  assert.equal(resolvedException.decision.value, 'retry')
  assert.equal(openExceptionOf(view, itemId), null)
})

for (const scenario of [
  {
    name: 'running',
    prepare: async (sessions, sessionId) => {
      assert.equal(sessions.requireSession(sessionId).state.running, true)
    },
  },
  {
    name: 'waiting for approval',
    prepare: async (sessions, sessionId) => {
      sessions.finishTurn(sessionId)
      sessions.setState(sessionId, { pendingInput: ['approval'] })
    },
  },
]) {
  test('SLA nudges a ' + scenario.name + ' session once, then escalates to the owner without failing it', async () => {
    const context = await setup()
    const { engine, sessions, clock, worker, timers, executorSession, objectiveId } = context
    const item = await createItem(engine, objectiveId)
    const itemId = item.workItemId
    const runId = item.data.autoAssignments[0].runId
    assert.equal(await worker.tick(), 1)
    await scenario.prepare(sessions, executorSession.sessionId)

    clock.advance(11 * 60_000)
    assert.equal(await timers.tick(), 1)
    let view = await engine.bootstrap()
    const current = view.snapshot.workItems[itemId]
    assert.equal(current.state, 'assigned')
    assert.equal(current.waitingOn.refId, runId)
    assert.equal(view.snapshot.runs[runId].state, 'delivered')
    assert.equal(openExceptionOf(view, itemId), null)
    const sla = view.timers.find(timer => timer.kind === 'run.sla' && timer.refId === runId)
    assert.ok(sla)
    assert.ok(sla.firedAt)
    assert.equal(view.snapshot.runs[runId].slaNudgedAt !== undefined, true)
    const escalation = view.timers.find(timer => timer.kind === 'run.sla.escalation' && timer.refId === runId)
    assert.ok(escalation)
    assert.equal(escalation.firedAt, null)
    const nudges = sessions.calls.filter(call => (
      call.method === 'promptText' && String(call.requestId).startsWith('smn-nudge:')
    ))
    assert.equal(nudges.length, 1)
    assert.match(nudges[0].text, new RegExp(runId))

    clock.advance(2 * 60_000)
    assert.equal(await timers.tick(), 1)
    view = await engine.bootstrap()
    const escalated = openExceptionOf(view, itemId)
    assert.ok(escalated)
    assert.equal(escalated.kind, 'sla_escalated')
    assert.equal(escalated.reason, 'execute_sla_escalated')
    assert.deepEqual(escalated.options, ['continue', 'cancel'])
    assert.equal(view.snapshot.runs[runId].state, 'delivered')
    assert.equal(view.snapshot.runs[runId].slaEscalatedAt !== undefined, true)
    const nudgesAtEscalation = sessions.calls.filter(call => (
      call.method === 'promptText' && String(call.requestId).startsWith('smn-nudge:')
    ))
    assert.equal(nudgesAtEscalation.length, 1)

    const resolved = await engine.submitCommand({
      type: 'exception.resolve',
      operationId: nextOperation('continue_sla'),
      expectedRevision: view.revision,
      payload: { id: escalated.id, decision: 'continue', reason: 'keep the active session running' },
    })
    assert.equal(resolved.replayed, false)
    view = await engine.bootstrap()
    assert.equal(view.snapshot.exceptions[escalated.id].state, 'resolved')
    assert.equal(view.snapshot.exceptions[escalated.id].decision.value, 'continue')
    assert.equal(openExceptionOf(view, itemId), null)
    assert.equal(view.snapshot.runs[runId].state, 'delivered')
    assert.equal(view.snapshot.runs[runId].slaEscalatedAt, null)
    assert.equal(view.snapshot.workItems[itemId].state, 'assigned')
    assert.equal(view.timers.filter(timer => timer.kind === 'run.sla' && timer.refId === runId).length, 1)
    assert.equal(view.timers.filter(timer => timer.kind === 'run.sla.escalation' && timer.refId === runId).length, 1)
    clock.advance(30 * 60_000)
    assert.equal(await timers.tick(), 0)

    view = await engine.bootstrap()
    const nudgesAfter = sessions.calls.filter(call => (
      call.method === 'promptText' && String(call.requestId).startsWith('smn-nudge:')
    ))
    assert.equal(nudgesAfter.length, 1)
    assert.equal(view.snapshot.workItems[itemId].state, 'assigned')
  })
}

test('configured SLA escalation rechecks an idle session at the second deadline and starts a retry', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, executorSession, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('sla_escalation_policy'),
    expectedRevision: view.revision,
    payload: { sla: { executeMs: 2_000, escalationMs: 3_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)

  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[runId].slaNudgedAt !== undefined, true)
  assert.equal(openExceptionOf(view, itemId), null)
  const followUp = view.timers.find(timer => timer.kind === 'run.sla.escalation' && timer.refId === runId)
  assert.ok(followUp)
  assert.equal(
    Date.parse(followUp.dueAt) - Date.parse(view.snapshot.runs[runId].slaNudgedAt),
    3_000,
  )

  clock.advance(2_999)
  assert.equal(await timers.tick(), 0)
  sessions.finishTurn(executorSession.sessionId)
  clock.advance(1)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.equal(current.waitingOn.kind, 'retry')
  assert.equal(current.waitingOn.refId, runId)
  assert.equal(view.snapshot.runs[runId].state, 'failed')
  assert.equal(view.snapshot.runs[runId].error.code, 'no_report')
  assert.equal(openExceptionOf(view, itemId), null)
  const firedFollowUp = view.timers.find(timer => timer.kind === 'run.sla.escalation' && timer.refId === runId)
  assert.ok(firedFollowUp?.firedAt)
})

test('review SLA second check escalates an active review instead of failing it', async () => {
  const context = await setup({ reviewer: true })
  const { engine, sessions, clock, worker, timers, executorSession, reviewerSession, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('review_sla_escalation_policy'),
    expectedRevision: view.revision,
    payload: { sla: { reviewMs: 2_000, escalationMs: 3_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)
  const report = await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
  assert.equal(report.workItemState, 'review')
  view = await engine.bootstrap()
  const reviewRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(view.snapshot.workItems[itemId].waitingOn.kind, 'review')
  assert.equal(await worker.tick(), 1)
  assert.equal(sessions.requireSession(reviewerSession.sessionId).state.running, true)

  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[reviewRunId].slaNudgedAt !== undefined, true)
  assert.equal(openExceptionOf(view, itemId), null)
  clock.advance(3_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'sla_escalated')
  assert.equal(exception.reason, 'review_sla_escalated')
  assert.deepEqual(exception.options, ['continue', 'cancel'])
  assert.equal(view.snapshot.runs[reviewRunId].state, 'delivered')
  assert.equal(view.snapshot.workItems[itemId].state, 'review')
  const nudges = sessions.calls.filter(call => (
    call.method === 'promptText' && String(call.requestId).startsWith('smn-nudge:')
  ))
  assert.equal(nudges.length, 1)

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('continue_review_sla'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'continue', reason: 'keep the review running' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[exception.id].decision.value, 'continue')
  assert.equal(openExceptionOf(view, itemId), null)
  assert.equal(view.snapshot.runs[reviewRunId].state, 'delivered')
  assert.equal(view.snapshot.workItems[itemId].state, 'review')
})

test('owner can cancel an active run from an SLA escalation exception', async () => {
  const context = await setup()
  const { engine, clock, worker, timers, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('sla_cancel_policy'),
    expectedRevision: view.revision,
    payload: { sla: { executeMs: 2_000, escalationMs: 3_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  clock.advance(3_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'sla_escalated')

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('cancel_sla_run'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'cancel', reason: 'owner stopped the long-running session' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[exception.id].decision.value, 'cancel')
  assert.equal(view.snapshot.runs[runId].state, 'cancelled')
  assert.equal(view.snapshot.workItems[itemId].state, 'cancelled')
  assert.equal(openExceptionOf(view, itemId), null)
  assert.equal(await timers.tick(), 0)
})

test('a report after an SLA escalation closes the owner exception automatically', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, executorSession, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('sla_auto_close_policy'),
    expectedRevision: view.revision,
    payload: { sla: { executeMs: 2_000, escalationMs: 3_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  clock.advance(3_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'sla_escalated')

  sessions.finishTurn(executorSession.sessionId)
  const report = await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
  assert.equal(report.workItemState, 'review')
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[exception.id].decision.value, 'auto_resolved')
  assert.equal(openExceptionOf(view, itemId), null)
  assert.equal(view.snapshot.workItems[itemId].state, 'review')
  assert.equal(view.snapshot.runs[runId].state, 'settled')
})

test('a review verdict after an SLA escalation closes the owner exception automatically', async () => {
  const context = await setup({ reviewer: true })
  const { engine, sessions, clock, worker, timers, executorSession, reviewerSession, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('review_sla_auto_close_policy'),
    expectedRevision: view.revision,
    payload: { sla: { reviewMs: 2_000, escalationMs: 3_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)
  const report = await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
  assert.equal(report.workItemState, 'review')
  view = await engine.bootstrap()
  const reviewRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(await worker.tick(), 1)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  clock.advance(3_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'sla_escalated')
  assert.equal(exception.reason, 'review_sla_escalated')

  const verdict = await engine.agentReview(reviewerSession.sessionId, {
    runId: reviewRunId,
    verdict: 'pass',
    findings: ['reviewed after the SLA escalation'],
    severity: 'low',
  })
  assert.equal(verdict.workItemState, 'done')
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[exception.id].decision.value, 'auto_resolved')
  assert.equal(openExceptionOf(view, itemId), null)
  assert.equal(view.snapshot.workItems[itemId].state, 'done')
  assert.equal(view.snapshot.runs[reviewRunId].state, 'settled')
})

test('review SLA escalates a missing verdict and owner retry_review starts a new review', async () => {
  const context = await setup({ reviewer: true })
  const { engine, sessions, clock, worker, timers, executorSession, reviewerSession, objectiveId } = context
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)
  const report = await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
  assert.equal(report.workItemState, 'review')
  assert.equal(report.autoReviews.length, 1)
  let view = await engine.bootstrap()
  const firstReviewRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(view.snapshot.workItems[itemId].waitingOn.kind, 'review')
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(reviewerSession.sessionId)

  clock.advance(21 * 60_000)
  assert.equal(await timers.tick(), 2)
  view = await engine.bootstrap()
  const current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'review_run_failed')
  assert.equal(current.waitingOn.refId, firstReviewRunId)
  assert.equal(view.snapshot.runs[firstReviewRunId].state, 'failed')
  assert.equal(view.snapshot.runs[firstReviewRunId].error.code, 'no_verdict')
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'review_run_failed')
  assert.deepEqual(exception.options, ['retry_review', 'cancel'])

  const resolved = await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('resolve_review'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'retry_review', reason: 'ask for another review' },
  })
  assert.equal(resolved.data.autoReviews.length, 1)
  view = await engine.bootstrap()
  const retried = view.snapshot.workItems[itemId]
  assert.equal(retried.state, 'review')
  const secondReviewRunId = retried.waitingOn.refId
  assert.notEqual(secondReviewRunId, firstReviewRunId)
  assert.equal(view.snapshot.runs[secondReviewRunId].state, 'queued')
  assert.equal(openExceptionOf(view, itemId), null)

  assert.equal(await worker.tick(), 1)
  const verdict = await engine.agentReview(reviewerSession.sessionId, {
    runId: secondReviewRunId,
    verdict: 'pass',
    findings: ['reviewed the existing execution report'],
    severity: 'low',
  })
  assert.equal(verdict.workItemState, 'done')
  assert.equal(verdict.runState, 'settled')
})

test('execution approval gates open a gate exception and resolve into automatic dispatch', async () => {
  const context = await setup({ capacity: 2 })
  const { engine, objectiveId } = context
  const gated = await createItem(engine, objectiveId, { title: 'Gated work', requiresApproval: true })
  let view = await engine.bootstrap()
  let current = view.snapshot.workItems[gated.workItemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.kind, 'gate')
  assert.equal(current.waitingOn.reason, 'execution')
  let exception = openExceptionOf(view, gated.workItemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'gate')
  assert.deepEqual(exception.options, ['approve', 'reject'])
  assert.equal(gated.data.autoExceptionsOpened.length, 1)

  const approved = await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('approve_gate'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'approve', reason: 'approved by owner' },
  })
  assert.equal(approved.data.autoAssignments.length, 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[gated.workItemId]
  assert.equal(current.state, 'assigned')
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(openExceptionOf(view, gated.workItemId), null)

  const rejected = await createItem(engine, objectiveId, { title: 'Rejected work', requiresApproval: true })
  view = await engine.bootstrap()
  exception = openExceptionOf(view, rejected.workItemId)
  assert.ok(exception)
  const decision = await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('reject_gate'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'reject', reason: 'not ready' },
  })
  view = await engine.bootstrap()
  current = view.snapshot.workItems[rejected.workItemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'gate_rejected')
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  const followUp = openExceptionOf(view, rejected.workItemId)
  assert.ok(followUp)
  assert.equal(followUp.kind, 'gate_rejected')
  assert.deepEqual(followUp.options, ['retry', 'cancel'])
  assert.equal(decision.data.autoExceptionsOpened.length, 1)

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('retry_rejected'),
    expectedRevision: view.revision,
    payload: { id: followUp.id, decision: 'retry', reason: 'owner will try again' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[rejected.workItemId].state, 'assigned')
  assert.equal(openExceptionOf(view, rejected.workItemId), null)

  const cancelledGate = await createItem(engine, objectiveId, { title: 'Cancelled gate', requiresApproval: true })
  view = await engine.bootstrap()
  const cancelledGateException = openExceptionOf(view, cancelledGate.workItemId)
  assert.ok(cancelledGateException)
  await engine.submitCommand({
    type: 'workItem.cancel',
    operationId: nextOperation('cancel_gate'),
    expectedRevision: view.revision,
    payload: { id: cancelledGate.workItemId, reason: 'no longer needed' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[cancelledGate.workItemId].state, 'cancelled')
  assert.equal(view.snapshot.exceptions[cancelledGateException.id].state, 'resolved')
  assert.equal(openExceptionOf(view, cancelledGate.workItemId), null)
})

test('blocked reports and cancelled dependencies enter the inbox and owner actions resume or requeue', async () => {
  const context = await setup({ capacity: 2 })
  const { engine, sessions, worker, executorSession, objectiveId } = context
  const blockedItem = await createItem(engine, objectiveId, { title: 'Blocked work' })
  const blockedRunId = blockedItem.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  const report = await engine.agentWorkReport(executorSession.sessionId, {
    runId: blockedRunId,
    status: 'blocked',
    summary: 'need credentials',
    blockedReason: 'waiting for an API key',
  })
  assert.equal(report.workItemState, 'blocked')
  let view = await engine.bootstrap()
  const blockedException = openExceptionOf(view, blockedItem.workItemId)
  assert.ok(blockedException)
  assert.equal(blockedException.kind, 'blocked')
  assert.equal(blockedException.reason, 'waiting for an API key')
  assert.deepEqual(blockedException.options, ['unblock', 'cancel'])

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('unblock'),
    expectedRevision: view.revision,
    payload: { id: blockedException.id, decision: 'unblock', reason: 'credentials supplied' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[blockedItem.workItemId].state, 'assigned')
  assert.equal(view.snapshot.exceptions[blockedException.id].state, 'resolved')
  assert.equal(openExceptionOf(view, blockedItem.workItemId), null)

  const dependency = await createItem(engine, objectiveId, { title: 'Dependency work' })
  const child = await createItem(engine, objectiveId, {
    title: 'Dependent work',
    dependencies: [dependency.workItemId],
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[child.workItemId].state, 'open')
  const cancelled = await engine.submitCommand({
    type: 'workItem.cancel',
    operationId: nextOperation('cancel_dependency'),
    expectedRevision: view.revision,
    payload: { id: dependency.workItemId, reason: 'dependency dropped' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[dependency.workItemId].state, 'cancelled')
  const dependencyException = openExceptionOf(view, child.workItemId)
  assert.ok(dependencyException)
  assert.equal(dependencyException.kind, 'dependency_cancelled')
  assert.deepEqual(dependencyException.options, ['requeue', 'cancel'])
  assert.equal(cancelled.data.autoExceptionsOpened.length, 1)

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('requeue_dependency'),
    expectedRevision: view.revision,
    payload: { id: dependencyException.id, decision: 'requeue', reason: 'proceed without the dropped dependency' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[child.workItemId].state, 'assigned')
  assert.equal(view.snapshot.exceptions[dependencyException.id].state, 'resolved')
  assert.equal(openExceptionOf(view, child.workItemId), null)
})

test('gateResolve and unblock owner commands close their matching inbox records', async () => {
  const context = await setup({ capacity: 2 })
  const { engine, worker, executorSession, objectiveId } = context
  const gated = await createItem(engine, objectiveId, { title: 'Legacy gate', requiresApproval: true })
  let view = await engine.bootstrap()
  const gateException = openExceptionOf(view, gated.workItemId)
  assert.ok(gateException)
  await engine.submitCommand({
    type: 'workItem.gateResolve',
    operationId: nextOperation('legacy_gate'),
    expectedRevision: view.revision,
    payload: { id: gated.workItemId, decision: 'approve' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[gateException.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[gateException.id].decision.value, 'approve')
  assert.equal(view.snapshot.workItems[gated.workItemId].state, 'assigned')
  assert.equal(openExceptionOf(view, gated.workItemId), null)

  const blocked = await createItem(engine, objectiveId, { title: 'Legacy blocked' })
  const blockedRunId = blocked.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 2)
  await engine.agentWorkReport(executorSession.sessionId, {
    runId: blockedRunId,
    status: 'blocked',
    summary: 'need input',
    blockedReason: 'waiting for an answer',
  })
  view = await engine.bootstrap()
  const blockedException = openExceptionOf(view, blocked.workItemId)
  assert.ok(blockedException)
  await engine.submitCommand({
    type: 'workItem.unblock',
    operationId: nextOperation('legacy_unblock'),
    expectedRevision: view.revision,
    payload: { id: blocked.workItemId },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.exceptions[blockedException.id].state, 'resolved')
  assert.equal(view.snapshot.exceptions[blockedException.id].decision.value, 'unblock')
  assert.equal(view.snapshot.workItems[blocked.workItemId].state, 'assigned')
  assert.equal(openExceptionOf(view, blocked.workItemId), null)
})

test('non-retryable delivery failures open the inbox and owner retry resumes', async () => {
  const context = await setup()
  const { engine, sessions, worker, objectiveId } = context
  sessions.promptText = async () => {
    const error = new Error('bad request')
    error.code = 'gateway/bad-request'
    throw error
  }
  const item = await createItem(engine, objectiveId, { title: 'Non-retryable work' })
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  let view = await engine.bootstrap()
  const current = view.snapshot.workItems[item.workItemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'not_retryable')
  assert.equal(current.retryCount, 0)
  assert.equal(view.snapshot.runs[runId].state, 'failed')
  assert.equal(view.snapshot.runs[runId].error.code, 'gateway/bad-request')
  const exception = openExceptionOf(view, item.workItemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'not_retryable')
  assert.equal(exception.runId, runId)
  assert.deepEqual(exception.options, ['retry', 'cancel'])

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('retry_not_retryable'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'retry', reason: 'owner retries the failed delivery' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[item.workItemId].state, 'assigned')
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(openExceptionOf(view, item.workItemId), null)
})

test('cancelled runs open the inbox and owner retry resumes the work item', async () => {
  const context = await setup()
  const { engine, worker, objectiveId } = context
  const item = await createItem(engine, objectiveId, { title: 'Cancelled work' })
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  let view = await engine.bootstrap()
  // run.cancel is a domain/engine command; the owner API allowlist for manual
  // run override remains part of M2-1. This test covers the exception path.
  const cancelled = await engine.actor.submit({
    type: 'run.cancel',
    operationId: nextOperation('run_cancel'),
    expectedRevision: view.revision,
    payload: { runId, reason: 'owner override' },
  })
  assert.equal(cancelled.data.autoExceptionsOpened.length, 1)
  view = await engine.bootstrap()
  const current = view.snapshot.workItems[item.workItemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'run_cancelled')
  assert.equal(view.snapshot.runs[runId].state, 'cancelled')
  const exception = openExceptionOf(view, item.workItemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'run_cancelled')
  assert.equal(exception.runId, runId)
  assert.deepEqual(exception.options, ['retry', 'cancel'])

  await engine.submitCommand({
    type: 'exception.resolve',
    operationId: nextOperation('retry_cancelled_run'),
    expectedRevision: view.revision,
    payload: { id: exception.id, decision: 'retry', reason: 'owner retries after cancellation' },
  })
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[item.workItemId].state, 'assigned')
  assert.equal(view.snapshot.exceptions[exception.id].state, 'resolved')
  assert.equal(openExceptionOf(view, item.workItemId), null)
})

test('restart recovers a persisted timer and fires an overdue run after reconciliation', async () => {
  const storageDomain = new PersistentStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = makeClock()
  const engineOne = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m17_restart',
    projectName: 'Restart project',
    rootPath: '/tmp/m17-restart',
    clock: clock.now,
  })
  await engineOne.open()
  const view = await engineOne.bootstrap()
  const executorSession = await sessions.createSession({ cwd: '/tmp/m17-restart', agentPreset: 'standard' })
  const objective = await engineOne.submitCommand({
    type: 'objective.create',
    operationId: nextOperation('restart_objective'),
    expectedRevision: view.revision,
    payload: { title: 'Restart goal', brief: '', risk: 'low' },
  })
  const seat = await engineOne.submitCommand({
    type: 'seat.bind',
    operationId: nextOperation('restart_seat'),
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: executorSession.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    },
  })
  const item = await engineOne.submitCommand({
    type: 'workItem.create',
    operationId: nextOperation('restart_item'),
    expectedRevision: seat.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Work surviving restart',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  const itemId = item.data.workItemId
  const runId = item.data.autoAssignments[0].runId
  const worker = new OutboxWorker({ core: engineOne, sessions, clock: clock.now, promptTimeoutMs: 500 })
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)
  let aggregate = await engineOne.bootstrap()
  const persistedSla = aggregate.timers.find(timer => timer.kind === 'run.sla' && timer.refId === runId)
  assert.ok(persistedSla)
  assert.equal(persistedSla.firedAt, null)
  await engineOne.close()

  clock.advance(11 * 60_000)
  const engineTwo = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m17_restart',
    projectName: 'Restart project',
    rootPath: '/tmp/m17-restart',
    clock: clock.now,
  })
  await engineTwo.open()
  const timers = new TimerManager({
    core: engineTwo,
    sessions,
    clock: clock.now,
    promptTimeoutMs: 500,
  })
  assert.equal(await timers.tick(), 1)
  aggregate = await engineTwo.bootstrap()
  const recovered = aggregate.snapshot.workItems[itemId]
  assert.equal(recovered.state, 'ready')
  assert.equal(recovered.waitingOn.kind, 'retry')
  assert.equal(recovered.waitingOn.refId, runId)
  assert.equal(aggregate.snapshot.runs[runId].state, 'failed')
  assert.equal(aggregate.snapshot.runs[runId].error.code, 'no_report')
  const firedSla = aggregate.timers.find(timer => timer.kind === 'run.sla' && timer.refId === runId)
  assert.ok(firedSla.firedAt)
  const recoveredRetry = aggregate.timers.find(timer => timer.kind === 'run.retry' && timer.refId === runId)
  assert.ok(recoveredRetry)
  assert.equal(recoveredRetry.firedAt, null)
  const events = engineTwo.actor.current().events
  assert.equal(events.some(event => event.type === 'timer.reconciled'), true)
  assert.equal(events.some(event => event.type === 'timer.fired'), true)
  await engineTwo.close()
})

test('claim leases release unstarted work and never interrupt an active session', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, executorSession, objectiveId } = context
  let view = await engine.bootstrap()
  await engine.submitCommand({
    type: 'policy.update',
    operationId: nextOperation('claim_lease_policy'),
    expectedRevision: view.revision,
    payload: { assignment: { mode: 'claim', claimTimeoutMs: 5_000 } },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  assert.equal(await worker.tick(), 0)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[itemId].state, 'ready')
  assert.equal(Object.keys(view.snapshot.runs).length, 0)

  const queued = await engine.agentWorkClaim(executorSession.sessionId, itemId)
  view = await engine.bootstrap()
  let timer = view.timers.find(entry => entry.kind === 'claim.expire' && entry.refId === queued.runId)
  assert.ok(timer)
  assert.equal(timer.firedAt, null)
  clock.advance(5_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[queued.runId].state, 'cancelled')
  assert.equal(view.snapshot.runs[queued.runId].cancellationReason, 'claim_expired')
  assert.equal(view.snapshot.workItems[itemId].state, 'ready')
  assert.equal(view.snapshot.seats.seat_exec.sessionWorkItemId, null)
  const queuedEffect = view.outbox.find(effect => effect.payload?.runId === queued.runId)
  assert.equal(queuedEffect?.state, 'failed')

  const delivered = await engine.agentWorkClaim(executorSession.sessionId, itemId)
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(executorSession.sessionId)
  clock.advance(5_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[delivered.runId].state, 'cancelled')
  assert.equal(view.snapshot.runs[delivered.runId].cancellationReason, 'claim_expired')
  assert.equal(view.snapshot.workItems[itemId].state, 'ready')
  assert.equal(openExceptionOf(view, itemId), null)

  const active = await engine.agentWorkClaim(executorSession.sessionId, itemId)
  assert.equal(await worker.tick(), 1)
  assert.equal(sessions.requireSession(executorSession.sessionId).state.running, true)
  clock.advance(5_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[active.runId].state, 'delivered')
  assert.equal(view.snapshot.workItems[itemId].state, 'assigned')
  assert.equal(view.snapshot.seats.seat_exec.sessionWorkItemId, itemId)
  timer = view.timers.find(entry => entry.kind === 'claim.expire' && entry.refId === active.runId)
  assert.ok(timer?.firedAt)
  assert.equal(openExceptionOf(view, itemId), null)
})
