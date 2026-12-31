import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { OutboxWorker } from '../host/application/outbox-worker.js'
import { TimerManager } from '../host/application/timer-manager.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let operationCounter = 0

function nextOperation(prefix) {
  operationCounter += 1
  return 'm21_' + prefix + '_' + operationCounter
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

async function setup({ execSeats = 1, reviewer = false } = {}) {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = makeClock()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m21',
    projectName: 'M2-1 project',
    rootPath: '/tmp/m21',
    clock: clock.now,
  })
  await engine.open()
  const objective = await submit(engine, 'objective.create', {
    title: 'M2-1 goal',
    brief: '',
    risk: 'low',
  })
  const execSessions = []
  for (let index = 0; index < execSeats; index += 1) {
    const session = await sessions.createSession({ cwd: '/tmp/m21', agentPreset: 'standard' })
    execSessions.push(session)
    await submit(engine, 'seat.bind', {
      seatId: 'seat_exec_' + (index + 1),
      sessionId: session.sessionId,
      label: 'Executor ' + (index + 1),
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    })
  }
  let reviewerSession = null
  if (reviewer) {
    reviewerSession = await sessions.createSession({ cwd: '/tmp/m21', agentPreset: 'standard' })
    await submit(engine, 'seat.bind', {
      seatId: 'seat_review',
      sessionId: reviewerSession.sessionId,
      label: 'Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 1 },
    })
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
    worker,
    timers,
    objectiveId: objective.data.objectiveId,
    execSessions,
    reviewerSession,
  }
}

async function createItem(engine, objectiveId, { title = 'Work item', risk = 'medium' } = {}) {
  const result = await submit(engine, 'workItem.create', {
    objectiveId,
    title,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk,
    requiresApproval: false,
  })
  return { ...result, workItemId: result.data.workItemId }
}

function openExceptionOf(view, workItemId) {
  return Object.values(view.snapshot.exceptions).find(exception => (
    exception.workItemId === workItemId && exception.state === 'open'
  )) ?? null
}

function reportDone(runId) {
  return {
    runId,
    status: 'done',
    summary: 'implemented the item',
    artifacts: [{ path: 'src/a.js', description: 'implementation' }],
    checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
  }
}

test('configured retry attempts, backoff and execute SLA drive retry exhaustion into the inbox', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, objectiveId, execSessions } = context
  await submit(engine, 'policy.update', {
    retry: {
      maxAttempts: 2,
      backoffBaseMs: 1_000,
      backoffMaxMs: 1_500,
      quarantineAfterFailures: 5,
    },
    sla: { executeMs: 2_000 },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const sessionId = execSessions[0].sessionId
  const firstRunId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(sessionId)

  clock.advance(1_999)
  assert.equal(await timers.tick(), 0)
  clock.advance(1)
  assert.equal(await timers.tick(), 1)
  let view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.equal(current.waitingOn.kind, 'retry')
  assert.equal(current.retryCount, 1)
  const firstRetry = view.timers.find(timer => timer.kind === 'run.retry' && timer.refId === firstRunId)
  assert.ok(firstRetry)
  assert.equal(Date.parse(firstRetry.dueAt) - clock.millis(), 1_000)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 1)

  clock.advance(1_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const secondRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.notEqual(secondRunId, firstRunId)
  assert.equal(view.snapshot.workItems[itemId].assigneeSeatId, 'seat_exec_1')
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(sessionId)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.equal(current.waitingOn.kind, 'retry')
  assert.equal(current.retryCount, 2)
  const secondRetry = view.timers.find(timer => timer.kind === 'run.retry' && timer.refId === secondRunId)
  assert.ok(secondRetry)
  assert.equal(Date.parse(secondRetry.dueAt) - clock.millis(), 1_500)

  clock.advance(1_500)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  const thirdRunId = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(sessionId)
  clock.advance(2_000)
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
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, false)
})

test('one consecutive seat failure quarantines it, the retry is reassigned, and recovery re-enables it', async () => {
  const context = await setup({ execSeats: 2 })
  const { engine, sessions, clock, worker, timers, objectiveId, execSessions } = context
  await submit(engine, 'policy.update', {
    retry: {
      maxAttempts: 2,
      backoffBaseMs: 1_000,
      backoffMaxMs: 5_000,
      quarantineAfterFailures: 1,
      quarantineMs: 5_000,
    },
    sla: { executeMs: 2_000 },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const firstRunId = item.data.autoAssignments[0].runId
  assert.equal(item.data.autoAssignments[0].seatId, 'seat_exec_1')
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(execSessions[0].sessionId)

  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  let view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, true)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 1)
  const recovery = view.timers.find(timer => timer.kind === 'seat.recover' && timer.refId === 'seat_exec_1')
  assert.ok(recovery)
  assert.equal(Date.parse(recovery.dueAt) - clock.millis(), 5_000)
  assert.equal(view.snapshot.workItems[itemId].waitingOn.kind, 'retry')

  clock.advance(1_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(view.snapshot.workItems[itemId].assigneeSeatId, 'seat_exec_2')
  assert.equal(view.snapshot.workItems[itemId].state, 'assigned')
  const secondRun = Object.values(view.snapshot.runs)
    .find(run => run.workItemId === itemId && run.id !== firstRunId)
  assert.ok(secondRun)
  assert.equal(secondRun.seatId, 'seat_exec_2')
  assert.equal(secondRun.state, 'queued')

  clock.advance(4_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, false)
  assert.equal(view.snapshot.seats.seat_exec_1.quarantineUntil, null)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 0)

  const next = await createItem(engine, objectiveId, { title: 'Reassigned after recovery' })
  assert.equal(next.data.autoAssignments.length, 1)
  assert.equal(next.data.autoAssignments[0].seatId, 'seat_exec_1')
})

test('owner retry clears quarantine and a stale recovery timer cannot end a later quarantine', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, objectiveId, execSessions } = context
  await submit(engine, 'policy.update', {
    retry: {
      maxAttempts: 0,
      backoffBaseMs: 1_000,
      backoffMaxMs: 5_000,
      quarantineAfterFailures: 1,
      quarantineMs: 5_000,
    },
    sla: { executeMs: 2_000 },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const sessionId = execSessions[0].sessionId
  const firstRunId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(sessionId)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  let view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'retry_exhausted')
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, true)
  const exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'retry_exhausted')
  const firstRecovery = view.timers.find(timer => timer.kind === 'seat.recover' && timer.refId === 'seat_exec_1')
  assert.ok(firstRecovery)
  assert.equal(firstRecovery.firedAt ?? null, null)
  assert.equal(Date.parse(firstRecovery.dueAt) - clock.millis(), 5_000)

  const resolved = await submit(engine, 'exception.resolve', {
    id: exception.id,
    decision: 'retry',
    reason: 'owner explicitly retries the failed seat',
  })
  assert.equal(resolved.data.autoAssignments.length, 1)
  const secondRunId = resolved.data.autoAssignments[0].runId
  assert.notEqual(secondRunId, firstRunId)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, false)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 0)
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(sessionId)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'retry_exhausted')
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, true)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 1)
  const recoveryTimers = view.timers.filter(timer => timer.kind === 'seat.recover' && timer.refId === 'seat_exec_1')
  assert.equal(recoveryTimers.length, 2)
  const oldTimer = recoveryTimers.find(timer => timer.id === firstRecovery.id)
  const newTimer = recoveryTimers.find(timer => timer.id !== firstRecovery.id)
  assert.ok(oldTimer)
  assert.ok(newTimer)
  assert.equal(oldTimer.firedAt ?? null, null)
  assert.equal(newTimer.firedAt ?? null, null)
  assert.ok(Date.parse(newTimer.dueAt) > Date.parse(oldTimer.dueAt))

  clock.advance(Date.parse(oldTimer.dueAt) - clock.millis())
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, true)
  assert.ok(view.timers.find(timer => timer.id === oldTimer.id).firedAt)
  assert.equal(view.timers.find(timer => timer.id === newTimer.id).firedAt ?? null, null)

  clock.advance(Date.parse(newTimer.dueAt) - clock.millis())
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_exec_1.quarantined, false)
  assert.equal(view.snapshot.seats.seat_exec_1.failureStreak, 0)
  assert.ok(view.timers.find(timer => timer.id === newTimer.id).firedAt)
})

test('configured review SLA and one-review maximum escalate and retries use a fresh review run', async () => {
  const context = await setup({ reviewer: true })
  const { engine, sessions, clock, worker, timers, objectiveId, execSessions, reviewerSession } = context
  await submit(engine, 'policy.update', {
    review: { maxCycles: 1 },
    sla: { reviewMs: 2_000 },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(execSessions[0].sessionId)
  await engine.agentWorkReport(execSessions[0].sessionId, reportDone(runId))
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(reviewerSession.sessionId)
  let view = await engine.bootstrap()
  const firstReview = view.snapshot.workItems[itemId].waitingOn.refId
  assert.equal(view.snapshot.workItems[itemId].waitingOn.kind, 'review')

  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.waitingOn.reason, 'review_run_failed')
  let exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'review_run_failed')
  assert.deepEqual(exception.options, ['retry_review', 'cancel'])

  const retryReview = await submit(engine, 'exception.resolve', {
    id: exception.id,
    decision: 'retry_review',
    reason: 'retry the timed-out review',
  })
  assert.equal(retryReview.data.autoReviews.length, 1)
  const secondReview = retryReview.data.autoReviews[0].reviewRunId
  assert.notEqual(secondReview, firstReview)
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(reviewerSession.sessionId)
  const failed = await engine.agentReview(reviewerSession.sessionId, {
    runId: secondReview,
    verdict: 'fail',
    findings: ['acceptance evidence is incomplete'],
    severity: 'medium',
  })
  assert.equal(failed.workItemState, 'waiting_human')
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'waiting_human')
  assert.equal(current.reviewCycles, 1)
  assert.equal(current.waitingOn.reason, 'review_cycles_exhausted')
  exception = openExceptionOf(view, itemId)
  assert.ok(exception)
  assert.equal(exception.kind, 'review_cycles_exhausted')
  assert.deepEqual(exception.options, ['retry_review', 'cancel'])
})

test('pausing keeps a due retry timer waiting and resume dispatches the retry', async () => {
  const context = await setup()
  const { engine, sessions, clock, worker, timers, objectiveId, execSessions } = context
  await submit(engine, 'policy.update', {
    retry: {
      maxAttempts: 2,
      backoffBaseMs: 1_000,
      backoffMaxMs: 5_000,
      quarantineAfterFailures: 5,
    },
    sla: { executeMs: 2_000 },
  })
  const item = await createItem(engine, objectiveId)
  const itemId = item.workItemId
  const runId = item.data.autoAssignments[0].runId
  assert.equal(await worker.tick(), 1)
  sessions.finishTurn(execSessions[0].sessionId)
  clock.advance(2_000)
  assert.equal(await timers.tick(), 1)
  let view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[itemId].waitingOn.kind, 'retry')

  await submit(engine, 'project.pause', { reason: 'owner paused scheduling' })
  clock.advance(1_000)
  assert.equal(await timers.tick(), 1)
  view = await engine.bootstrap()
  let current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'ready')
  assert.deepEqual(current.waitingOn, { kind: 'assignment', reason: 'retry_due' })
  assert.equal(view.snapshot.runs[runId].state, 'failed')
  assert.equal(view.snapshot.project.schedule, 'paused')
  const runsBeforeResume = Object.keys(view.snapshot.runs).length
  assert.equal(view.snapshot.workItems[itemId].assigneeSeatId, null)
  assert.equal(view.snapshot.runs[runId].state, 'failed')

  const resumed = await submit(engine, 'project.resume', { reason: 'owner resumed scheduling' })
  assert.equal(resumed.data.autoAssignments.length, 1)
  view = await engine.bootstrap()
  current = view.snapshot.workItems[itemId]
  assert.equal(current.state, 'assigned')
  assert.equal(current.waitingOn.kind, 'run')
  assert.equal(Object.keys(view.snapshot.runs).length, runsBeforeResume + 1)
  assert.equal(view.snapshot.project.schedule, 'running')
})
