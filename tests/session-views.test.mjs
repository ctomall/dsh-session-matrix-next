import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let receipt = 0

async function deliverRun(engine, runId) {
  receipt += 1
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'view-dispatch:' + runId,
    payload: { runId },
  })
  await engine.submitInternal({
    type: 'run.delivered',
    operationId: 'view-delivered:' + runId,
    payload: {
      runId,
      deliveryId: 'effect_deliver_' + runId,
      messageId: 'message_' + runId,
      receiptSeq: receipt,
    },
  })
}

async function setup({ withReviewer = true, manual = false } = {}) {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_views',
    projectName: 'Views project',
    rootPath: '/tmp/views-project',
  })
  await engine.open()
  let view = await engine.bootstrap()
  const executorSession = await sessions.createSession({ cwd: '/tmp/views-project', agentPreset: 'standard' })
  const reviewerSession = withReviewer
    ? await sessions.createSession({ cwd: '/tmp/views-project', agentPreset: 'standard' })
    : null
  const otherSession = await sessions.createSession({ cwd: '/tmp/views-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_views_objective',
    expectedRevision: view.revision,
    payload: { title: 'Views goal', brief: '', risk: 'low' },
  })
  const executorSeat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_views_executor',
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: executorSession.sessionId,
      label: 'Executor Seat',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    },
  })
  let revision = executorSeat.revision
  let reviewerSeat = null
  if (withReviewer) {
    reviewerSeat = await engine.submitCommand({
      type: 'seat.bind',
      operationId: 'op_views_reviewer',
      expectedRevision: revision,
      payload: {
        seatId: 'seat_review',
        sessionId: reviewerSession.sessionId,
        label: 'Reviewer Seat',
        roles: ['review'],
        capacity: { maxRuns: 1 },
      },
    })
    revision = reviewerSeat.revision
  }
  if (manual) {
    const policy = await engine.submitCommand({
      type: 'policy.update',
      operationId: 'op_views_manual',
      expectedRevision: revision,
      payload: { assignment: { mode: 'manual' } },
    })
    revision = policy.revision
  }
  const item = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_views_item',
    expectedRevision: revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Views item',
      brief: 'Work for the in-session view.',
      acceptanceCriteria: ['acceptance evidence'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  let assignment = item.data.autoAssignments?.[0] ?? null
  let current = item
  if (manual) {
    assignment = await engine.submitCommand({
      type: 'workItem.assign',
      operationId: 'op_views_assign',
      expectedRevision: item.revision,
      payload: { id: item.data.workItemId, seatId: 'seat_exec' },
    })
    current = assignment
  }
  assert.ok(assignment?.runId)
  view = await engine.bootstrap()
  return {
    engine,
    sessions,
    executorSession,
    reviewerSession,
    otherSession,
    executorSeat,
    reviewerSeat,
    objective,
    item,
    workItemId: item.data.workItemId,
    runId: assignment.runId,
    view,
  }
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

test('unbound session work exposes only join-form data', async () => {
  const context = await setup()
  const work = await context.engine.sessionWork(context.otherSession.sessionId)
  assert.equal(work.bound, false)
  assert.equal(work.project.id, 'project_views')
  assert.equal(work.project.name, 'Views project')
  assert.ok(Array.isArray(work.roles))
  assert.ok(work.roles.some(role => role.id === 'backend'))
  assert.equal(work.defaults.roleId, 'backend')
  assert.equal(work.defaults.label, '会话 …' + context.otherSession.sessionId.slice(-8))
  assert.equal(work.seat, undefined)
  assert.equal(work.items, undefined)
  assert.equal(work.timeline, undefined)
  const serialized = JSON.stringify(work)
  assert.ok(!serialized.includes(context.executorSession.sessionId))
  assert.ok(!serialized.includes(context.reviewerSession.sessionId))
  assert.ok(!serialized.includes('Executor Seat'))
  assert.ok(!serialized.includes('Reviewer Seat'))
  await assert.rejects(
    () => context.engine.sessionWork('   '),
    error => error.code === 'invalid_command',
  )
})

test('bound session work projects the current work item, run, deadline and latest report', async () => {
  const context = await setup()
  await deliverRun(context.engine, context.runId)

  const executing = await context.engine.sessionWork(context.executorSession.sessionId)
  assert.equal(executing.bound, true)
  assert.equal(executing.project.name, 'Views project')
  assert.equal(executing.seat.label, 'Executor Seat')
  assert.deepEqual(executing.seat.roles, ['backend'])
  assert.equal(executing.schedule.state, 'running')
  assert.equal(executing.items.length, 1)
  const item = executing.items[0]
  assert.equal(item.id, context.workItemId)
  assert.equal(item.title, 'Views item')
  assert.equal(item.waitingOn.kind, 'run')
  assert.equal(item.run.id, context.runId)
  assert.equal(item.run.kind, 'execute')
  assert.equal(item.run.state, 'delivered')
  assert.equal(item.deadlineKind, 'run.sla')
  assert.ok(typeof item.deadline === 'string' && item.deadline.length > 0)
  assert.equal(item.latestReport, null)

  const report = await context.engine.agentWorkReport(
    context.executorSession.sessionId,
    reportDone(context.runId),
  )
  assert.equal(report.workItemState, 'review')
  assert.equal(report.autoReviews.length, 1)
  const reviewRunId = report.autoReviews[0].reviewRunId

  const reported = await context.engine.sessionWork(context.executorSession.sessionId)
  const reportedItem = reported.items.find(candidate => candidate.id === context.workItemId)
  assert.ok(reportedItem)
  assert.equal(reportedItem.state, 'review')
  assert.equal(reportedItem.waitingOn.kind, 'review')
  assert.equal(reportedItem.run.state, 'settled')
  assert.equal(reportedItem.latestReport.status, 'done')
  assert.equal(reportedItem.latestReport.summary, 'implemented the item')
  assert.equal(reportedItem.latestReport.runId, context.runId)
  assert.equal(reportedItem.deadline, null)
  assert.equal(reportedItem.latestReport.artifacts, undefined)
  assert.equal(reportedItem.latestReport.checks, undefined)

  const reviewingBeforeDelivery = await context.engine.sessionWork(context.reviewerSession.sessionId)
  const waitingReview = reviewingBeforeDelivery.items.find(candidate => candidate.id === context.workItemId)
  assert.ok(waitingReview)
  assert.equal(waitingReview.run.id, reviewRunId)
  assert.equal(waitingReview.run.kind, 'review')
  assert.equal(waitingReview.run.state, 'queued')
  assert.equal(waitingReview.deadline, null)
  assert.equal(waitingReview.latestReport.summary, 'implemented the item')

  await deliverRun(context.engine, reviewRunId)
  const reviewing = await context.engine.sessionWork(context.reviewerSession.sessionId)
  const deliveredReview = reviewing.items.find(candidate => candidate.id === context.workItemId)
  assert.equal(deliveredReview.run.state, 'delivered')
  assert.equal(deliveredReview.deadlineKind, 'review.sla')
  assert.ok(deliveredReview.deadline)

  const executorJson = JSON.stringify(executing) + JSON.stringify(reported)
  assert.ok(!executorJson.includes(context.reviewerSession.sessionId))
  assert.ok(!executorJson.includes('Reviewer Seat'))
  const reviewerJson = JSON.stringify(reviewing)
  assert.ok(!reviewerJson.includes(context.executorSession.sessionId))
  assert.ok(!reviewerJson.includes('Executor Seat'))
})

test('diagnostics summarizes outbox, timers and events and filters the timeline safely', async () => {
  const context = await setup()
  await deliverRun(context.engine, context.runId)
  const report = await context.engine.agentWorkReport(
    context.executorSession.sessionId,
    reportDone(context.runId, 'diagnostic report'),
  )
  await deliverRun(context.engine, report.autoReviews[0].reviewRunId)

  const full = await context.engine.diagnostics({ limit: 100 })
  assert.equal(full.project.id, 'project_views')
  assert.equal(full.project.name, 'Views project')
  assert.equal(full.workItem, null)
  assert.equal(full.schedule.state, 'running')
  assert.equal(full.schedule.assignmentMode, 'auto')
  assert.equal(full.outbox.total, 2)
  assert.equal(full.outbox.done, 2)
  assert.equal(full.outbox.pending, 0)
  assert.equal(full.outbox.failed, 0)
  assert.equal(full.outbox.lastError, null)
  assert.equal(full.timers.total, 2)
  assert.equal(full.timers.active, 2)
  assert.ok(typeof full.timers.nextDueAt === 'string' && full.timers.nextDueAt.length > 0)
  assert.ok(['run.sla', 'review.sla'].includes(full.timers.nextDueKind))
  assert.ok(full.events.total >= 10)
  assert.equal(full.events.retained, full.events.total)
  assert.equal(full.events.retentionMode, 'full')
  assert.equal(full.events.matching, full.events.total)
  assert.equal(full.timeline.length, full.events.total)
  const seqs = full.timeline.map(entry => entry.seq)
  assert.deepEqual(seqs, [...seqs].sort((left, right) => right - left))
  const types = new Set(full.timeline.map(entry => entry.type))
  for (const type of [
    'workItem.assigned',
    'run.dispatching',
    'run.delivered',
    'run.activated',
    'run.reported',
    'run.settled',
    'review.requested',
  ]) {
    assert.ok(types.has(type), 'timeline is missing ' + type)
  }
  for (const entry of full.timeline) {
    assert.equal('payload' in entry, false)
    assert.equal('actor' in entry, false)
  }
  const fullJson = JSON.stringify(full)
  assert.ok(!fullJson.includes(context.executorSession.sessionId))
  assert.ok(!fullJson.includes(context.reviewerSession.sessionId))
  assert.ok(!fullJson.includes(context.otherSession.sessionId))
  assert.ok(!fullJson.includes('deliveryId'))

  const filtered = await context.engine.diagnostics({ itemId: context.workItemId, limit: 100 })
  assert.equal(filtered.workItem.id, context.workItemId)
  assert.equal(filtered.workItem.title, 'Views item')
  assert.ok(filtered.events.matching > 0)
  assert.ok(filtered.events.matching < full.events.total)
  assert.equal(filtered.timeline.length, filtered.events.matching)
  assert.equal(filtered.events.matching, filtered.events.timelineShown)
  assert.ok(filtered.timeline.every(entry => entry.workItemId === context.workItemId))
  const filteredTypes = new Set(filtered.timeline.map(entry => entry.type))
  assert.ok(filteredTypes.has('run.activated'))
  assert.ok(filteredTypes.has('review.requested'))
  assert.ok(!filteredTypes.has('seat.bound'))

  const limited = await context.engine.diagnostics({ limit: 3 })
  assert.equal(limited.events.matching, full.events.total)
  assert.equal(limited.events.timelineShown, 3)
  assert.equal(limited.timeline.length, 3)
  assert.equal(limited.timeline[0].seq, seqs[0])

  await assert.rejects(
    () => context.engine.diagnostics({ itemId: 'workItem_missing' }),
    error => error.code === 'not_found',
  )
  for (const limit of [0, 101, 1.5, '10']) {
    await assert.rejects(
      () => context.engine.diagnostics({ limit }),
      error => error.code === 'invalid_command',
    )
  }
  await assert.rejects(
    () => context.engine.diagnostics({ itemId: 42 }),
    error => error.code === 'invalid_command',
  )
})

test('diagnostics reports recent run and outbox failures without exposing payloads', async () => {
  const context = await setup({ withReviewer: false })
  await context.engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'op_views_fail_dispatch',
    payload: { runId: context.runId },
  })
  await context.engine.submitInternal({
    type: 'run.fail',
    operationId: 'op_views_fail',
    payload: { runId: context.runId, error: 'delivery exploded', retryable: false },
  })
  const diagnostics = await context.engine.diagnostics({ limit: 100 })
  assert.equal(diagnostics.outbox.failed, 1)
  assert.equal(diagnostics.outbox.lastError.message, 'delivery exploded')
  assert.equal(diagnostics.outbox.lastError.source, 'outbox')
  assert.equal(diagnostics.recentErrors.length, 2)
  assert.deepEqual(new Set(diagnostics.recentErrors.map(entry => entry.source)), new Set(['run', 'outbox']))
  assert.ok(diagnostics.recentErrors.every(entry => entry.message === 'delivery exploded'))
  assert.ok(diagnostics.timeline.some(entry => entry.type === 'run.failed'))
  assert.ok(diagnostics.timeline.some(entry => entry.type === 'exception.opened'))
  const failedEntry = diagnostics.timeline.find(entry => entry.type === 'run.failed')
  assert.match(failedEntry.summary, /delivery exploded/)
  assert.equal('payload' in failedEntry, false)
  const diagnosticsJson = JSON.stringify(diagnostics)
  assert.ok(!diagnosticsJson.includes(context.executorSession.sessionId))
  assert.ok(!diagnosticsJson.includes('deliveryId'))
})
