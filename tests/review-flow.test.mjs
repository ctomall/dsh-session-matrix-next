import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let receipt = 0

async function deliverRun(engine, runId) {
  receipt += 1
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'test-dispatch:' + runId,
    payload: { runId },
  })
  await engine.submitInternal({
    type: 'run.delivered',
    operationId: 'test-delivered:' + runId,
    payload: {
      runId,
      deliveryId: 'effect_deliver_' + runId,
      messageId: 'message_' + runId,
      receiptSeq: receipt,
    },
  })
}

async function setup() {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_review',
    projectName: 'Review project',
    rootPath: '/tmp/review-project',
  })
  await engine.open()
  const view = await engine.bootstrap()
  const executorSession = await sessions.createSession({ cwd: '/tmp/review-project', agentPreset: 'standard' })
  const reviewerSession = await sessions.createSession({ cwd: '/tmp/review-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_review_objective',
    expectedRevision: view.revision,
    payload: { title: 'Review goal', brief: '', risk: 'low' },
  })
  const executorSeat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_review_executor',
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: executorSession.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    },
  })
  const reviewerSeat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_review_reviewer',
    expectedRevision: executorSeat.revision,
    payload: {
      seatId: 'seat_review',
      sessionId: reviewerSession.sessionId,
      label: 'Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 1 },
    },
  })
  const item = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_review_item',
    expectedRevision: reviewerSeat.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Reviewable item',
      brief: 'Work brief',
      acceptanceCriteria: ['acceptance evidence'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  assert.equal(item.data.autoAssignments.length, 1)
  const runId = item.data.autoAssignments[0].runId
  await deliverRun(engine, runId)
  return {
    engine,
    sessions,
    executorSession,
    reviewerSession,
    objective,
    executorSeat,
    reviewerSeat,
    item,
    runId,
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

function reviewRunsOf(engine, itemId) {
  return Object.values(engine.actor.snapshot().runs)
    .filter(run => run.workItemId === itemId && run.kind === 'review')
}

test('report done auto-creates an independent review run and matrix_review pass completes the item', async () => {
  const context = await setup()
  const { engine, executorSession, reviewerSession, reviewerSeat, item, runId } = context
  try {
    const report = await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
    assert.equal(report.runState, 'settled')
    assert.equal(report.workItemState, 'review')
    assert.deepEqual(report.autoSettled, [runId])
    assert.equal(report.autoReviews.length, 1)
    let view = await engine.bootstrap()
    const workItem = view.snapshot.workItems[item.data.workItemId]
    assert.equal(workItem.state, 'review')
    assert.equal(workItem.reviewerSeatId, reviewerSeat.data.seatId)
    const reviews = reviewRunsOf(engine, item.data.workItemId)
    assert.equal(reviews.length, 1)
    const reviewRunId = reviews[0].id
    assert.equal(reviews[0].state, 'queued')
    assert.equal(reviews[0].seatId, reviewerSeat.data.seatId)
    assert.equal(workItem.waitingOn.refId, reviewRunId)
    const reviewEffect = view.outbox.find(effect => effect.payload?.runId === reviewRunId)
    assert.equal(reviewEffect.kind, 'run.deliver')

    await deliverRun(engine, reviewRunId)
    const list = await engine.agentWorkList(reviewerSession.sessionId)
    assert.equal(list.runs.length, 1)
    assert.equal(list.runs[0].runId, reviewRunId)
    assert.equal(list.runs[0].kind, 'review')
    assert.equal(list.runs[0].canReport, false)
    assert.equal(list.runs[0].verdictResult, null)
    assert.equal(list.runs[0].reviewCycles, 0)

    const read = await engine.agentWorkRead(reviewerSession.sessionId, reviewRunId)
    assert.equal(read.workOrder.kind, 'review')
    assert.equal(read.workOrder.expectedToolProtocol, 'matrix_review')
    assert.equal(read.workOrder.reportHistory.length, 1)
    assert.equal(read.workOrder.reportHistory[0].summary, 'implemented the item')
    assert.equal(read.workOrder.reviewHistory.length, 0)
    assert.equal(read.latestReport.summary, 'implemented the item')
    assert.equal(read.report, null)
    assert.equal(read.verdict, null)
    assert.deepEqual(read.workOrder.acceptanceCriteria, ['acceptance evidence'])

    await assert.rejects(
      () => engine.agentReview(executorSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
      }),
      error => error.code === 'not_your_run',
    )
    await assert.rejects(
      () => engine.agentReview(reviewerSession.sessionId, {
        runId,
        verdict: 'pass',
      }),
      error => error.code === 'not_your_run',
    )
    await assert.rejects(
      () => engine.agentReview(executorSession.sessionId, {
        runId,
        verdict: 'pass',
      }),
      error => error.code === 'invalid_command',
    )
    await assert.rejects(
      () => engine.agentReview('session_unbound', {
        runId: reviewRunId,
        verdict: 'pass',
      }),
      error => error.code === 'seat_not_bound',
    )
    await assert.rejects(
      () => engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
        findings: [123],
      }),
      error => error.code === 'invalid_payload',
    )
    view = await engine.bootstrap()
    assert.equal(view.snapshot.runs[reviewRunId].state, 'delivered')

    const verdict = await engine.agentReview(reviewerSession.sessionId, {
      runId: reviewRunId,
      verdict: 'pass',
      findings: ['acceptance criteria met'],
      severity: 'low',
    })
    assert.equal(verdict.replayed, false)
    assert.equal(verdict.runState, 'settled')
    assert.equal(verdict.workItemState, 'done')
    assert.equal(verdict.reviewCycles, 1)
    assert.equal(verdict.verdict.verdict, 'pass')
    assert.deepEqual(verdict.autoSettled, [reviewRunId])
    assert.deepEqual(verdict.autoUnlocked, [])
    assert.deepEqual(verdict.autoAssignments, [])
    assert.deepEqual(verdict.autoReviews, [])
    assert.deepEqual(verdict.verdict.findings, ['acceptance criteria met'])
    assert.equal(verdict.verdict.severity, 'low')

    const replay = await engine.agentReview(reviewerSession.sessionId, {
      runId: reviewRunId,
      verdict: 'fail',
      findings: ['a later verdict must not replace the stored one'],
    })
    assert.equal(replay.replayed, true)
    assert.equal(replay.verdict.verdict, 'pass')
    assert.equal(replay.verdict.findings[0], 'acceptance criteria met')

    view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[item.data.workItemId].state, 'done')
    assert.equal(view.snapshot.workItems[item.data.workItemId].reviewCycles, 1)
    assert.equal(view.snapshot.runs[runId].state, 'settled')
    assert.equal(view.snapshot.runs[reviewRunId].state, 'settled')
    assert.equal(view.snapshot.verdicts[reviewRunId].verdict, 'pass')
  } finally {
    await engine.close()
  }
})

test('a failed review auto-assigns rework with findings and a second review can pass', async () => {
  const context = await setup()
  const { engine, executorSession, reviewerSession, item, runId } = context
  try {
    await engine.agentWorkReport(executorSession.sessionId, reportDone(runId, 'first implementation'))
    const firstReview = reviewRunsOf(engine, item.data.workItemId)[0]
    const firstReviewRunId = firstReview.id
    await deliverRun(engine, firstReviewRunId)

    const fail = await engine.agentReview(reviewerSession.sessionId, {
      runId: firstReviewRunId,
      verdict: 'fail',
      findings: ['missing edge-case test', 'error path not covered'],
      severity: 'medium',
    })
    assert.equal(fail.replayed, false)
    assert.equal(fail.runState, 'settled')
    assert.equal(fail.workItemState, 'assigned')
    assert.equal(fail.reviewCycles, 1)
    assert.equal(fail.verdict.verdict, 'fail')
    assert.deepEqual(fail.autoSettled, [firstReviewRunId])
    assert.equal(fail.autoAssignments.length, 1)

    let view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[item.data.workItemId].state, 'assigned')
    assert.equal(view.snapshot.workItems[item.data.workItemId].reviewCycles, 1)
    const executeRuns = Object.values(view.snapshot.runs)
      .filter(run => run.workItemId === item.data.workItemId && run.kind === 'execute')
    assert.equal(executeRuns.length, 2)
    const reworkRun = executeRuns.find(run => run.id !== runId)
    assert.equal(reworkRun.state, 'queued')
    assert.equal(reworkRun.seatId, 'seat_exec')
    assert.equal(fail.autoAssignments[0].runId, reworkRun.id)

    await deliverRun(engine, reworkRun.id)
    const reworkRead = await engine.agentWorkRead(executorSession.sessionId, reworkRun.id)
    assert.equal(reworkRead.workOrder.expectedToolProtocol, 'matrix_work')
    assert.equal(reworkRead.workOrder.reportHistory.length, 1)
    assert.equal(reworkRead.workOrder.reportHistory[0].summary, 'first implementation')
    assert.equal(reworkRead.workOrder.reviewHistory.length, 1)
    assert.deepEqual(reworkRead.workOrder.reviewHistory[0].findings, [
      'missing edge-case test',
      'error path not covered',
    ])

    const reworkReport = await engine.agentWorkReport(executorSession.sessionId, reportDone(reworkRun.id, 'second implementation'))
    assert.equal(reworkReport.runState, 'settled')
    assert.equal(reworkReport.workItemState, 'review')
    const secondReview = reviewRunsOf(engine, item.data.workItemId)
      .find(run => run.id !== firstReviewRunId)
    assert.ok(secondReview)
    await deliverRun(engine, secondReview.id)
    const pass = await engine.agentReview(reviewerSession.sessionId, {
      runId: secondReview.id,
      verdict: 'pass',
      findings: ['edge cases covered'],
      severity: 'low',
    })
    assert.equal(pass.replayed, false)
    assert.equal(pass.runState, 'settled')
    assert.equal(pass.workItemState, 'done')
    assert.equal(pass.reviewCycles, 2)

    view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[item.data.workItemId].state, 'done')
    assert.equal(view.snapshot.workItems[item.data.workItemId].reviewCycles, 2)
    assert.equal(view.snapshot.verdicts[firstReviewRunId].verdict, 'fail')
    assert.equal(view.snapshot.verdicts[secondReview.id].verdict, 'pass')
    assert.equal(view.snapshot.runs[reworkRun.id].state, 'settled')
    assert.equal(view.snapshot.runs[secondReview.id].state, 'settled')
  } finally {
    await engine.close()
  }
})

test('concurrent matrix_review verdicts serialize to one stored conclusion and one replayed receipt', async () => {
  const context = await setup()
  const { engine, executorSession, reviewerSession, item, runId } = context
  try {
    await engine.agentWorkReport(executorSession.sessionId, reportDone(runId))
    const reviewRunId = reviewRunsOf(engine, item.data.workItemId)[0].id
    await deliverRun(engine, reviewRunId)

    const [left, right] = await Promise.all([
      engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
        findings: ['first reviewer'],
        severity: 'low',
      }),
      engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'fail',
        findings: ['second reviewer'],
        severity: 'high',
      }),
    ])
    const first = left.replayed ? right : left
    const second = left.replayed ? left : right
    assert.equal(first.replayed, false)
    assert.equal(second.replayed, true)
    assert.equal(second.verdict.verdict, first.verdict.verdict)
    assert.deepEqual(second.verdict.findings, first.verdict.findings)
    const view = await engine.bootstrap()
    assert.equal(view.snapshot.verdicts[reviewRunId].verdict, first.verdict.verdict)
    assert.deepEqual(view.snapshot.verdicts[reviewRunId].findings, first.verdict.findings)
  } finally {
    await engine.close()
  }
})
