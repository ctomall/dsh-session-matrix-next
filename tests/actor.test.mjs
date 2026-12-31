import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitStore } from '../host/infra/commit-store.js'
import { ProjectActor } from '../host/application/actor.js'

const PROJECT_ID = 'project_1'
const NOW = '2026-03-01T00:00:00.000Z'
let autoOperation = 0

class MemoryStorage {
  constructor() {
    this.value = undefined
    this.writes = 0
    this.failMode = null
  }

  async read() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  async write(_key, value) {
    this.writes += 1
    if (this.failMode === 'before') throw new Error('injected write failure')
    this.value = structuredClone(value)
    if (this.failMode === 'after') {
      this.failMode = null
      throw new Error('injected post-write failure')
    }
  }

  peek() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }
}

function makeActor(storage = new MemoryStorage()) {
  const store = new CommitStore({ storage, projectId: PROJECT_ID, now: () => NOW })
  const actor = new ProjectActor({ store, clock: () => NOW })
  return { storage, store, actor }
}

function autoCommand(type, payload) {
  return { type, payload, operationId: 'auto_op_' + (++autoOperation) }
}

function execute(actor, type, payload) {
  return actor.submit(autoCommand(type, payload))
}

async function rejectsCode(fn, code) {
  await assert.rejects(fn, error => {
    assert.ok(error instanceof Error)
    assert.equal(error.code, code)
    return true
  })
}

test('project commands persist operation results and deduplicate after restart', async () => {
  const { storage, actor } = makeActor()
  const projectCommand = {
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    payload: { name: 'Project', rootPath: '/tmp/project' },
  }
  const project = await actor.submit(projectCommand)
  assert.equal(project.ok, true)
  assert.equal(project.replayed, false)
  assert.equal(project.type, 'project.create')
  assert.equal(project.data.projectId, PROJECT_ID)
  assert.equal(project.revision, 1)
  assert.equal(project.lastSeq, 1)
  assert.equal(project.eventIds.length, 1)
  assert.equal(actor.revision(), 1)
  assert.equal(actor.snapshot().project.name, 'Project')

  const again = await actor.submit(projectCommand)
  assert.equal(again.replayed, true)
  assert.deepEqual(again.data, project.data)
  assert.equal(again.revision, 1)
  assert.equal(storage.writes, 1)

  await rejectsCode(
    () => actor.submit({ ...projectCommand, payload: { name: 'Other', rootPath: '/tmp/other' } }),
    'operation_conflict',
  )
  assert.equal(storage.writes, 1)

  const restarted = makeActor(storage)
  const afterRestart = await restarted.actor.submit(projectCommand)
  assert.equal(afterRestart.replayed, true)
  assert.deepEqual(afterRestart.data, project.data)
  assert.equal(storage.writes, 1)

  const objective = await restarted.actor.submit({
    type: 'objective.create',
    operationId: 'op_objective',
    expectedRevision: 1,
    payload: { title: 'Goal', brief: '', risk: 'low', createdBy: 'owner' },
  })
  assert.equal(objective.replayed, false)
  assert.equal(objective.revision, 2)
  assert.equal(objective.lastSeq, 2)
  assert.match(objective.data.objectiveId, /^objective_/)
  assert.equal(restarted.actor.snapshot().objectives[objective.data.objectiveId].title, 'Goal')

  await rejectsCode(
    () => restarted.actor.submit({
      type: 'objective.create',
      operationId: 'op_stale',
      expectedRevision: 1,
      payload: { title: 'Stale', brief: '', risk: 'low' },
    }),
    'stale_revision',
  )
  assert.equal(storage.writes, 2)
})

test('mailbox serializes concurrent commands and deduplicates identical operations', async () => {
  const { storage, actor } = makeActor()
  await actor.submit({
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    payload: { name: 'Project', rootPath: '/tmp/project' },
  })

  const [first, second] = await Promise.all([
    actor.submit({
      type: 'objective.create',
      operationId: 'op_obj_a',
      payload: { title: 'A', brief: '', risk: 'low' },
    }),
    actor.submit({
      type: 'objective.create',
      operationId: 'op_obj_b',
      payload: { title: 'B', brief: '', risk: 'low' },
    }),
  ])
  assert.equal(first.replayed, false)
  assert.equal(second.replayed, false)
  assert.equal(second.revision, first.revision + 1)
  assert.equal(storage.writes, 3)
  const snapshot = actor.snapshot()
  assert.equal(Object.values(snapshot.objectives).some(item => item.title === 'A'), true)
  assert.equal(Object.values(snapshot.objectives).some(item => item.title === 'B'), true)

  const duplicate = {
    type: 'objective.create',
    operationId: 'op_obj_dup',
    payload: { title: 'Dup', brief: '', risk: 'low' },
  }
  const [duplicateFirst, duplicateSecond] = await Promise.all([
    actor.submit(duplicate),
    actor.submit(duplicate),
  ])
  assert.equal(duplicateFirst.replayed, false)
  assert.equal(duplicateSecond.replayed, true)
  assert.equal(duplicateFirst.data.objectiveId, duplicateSecond.data.objectiveId)
  assert.equal(duplicateFirst.revision, duplicateSecond.revision)
  assert.equal(storage.writes, 4)
  assert.equal(actor.current().operations.length, 4)
})

test('actor drives a work item through execution and review and enqueues delivery effects', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', {
    name: 'Project',
    rootPath: '/tmp/project',
    policy: { assignment: { mode: 'manual' } },
  })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  const executor = await execute(actor, 'seat.bind', {
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const reviewer = await execute(actor, 'seat.bind', {
    sessionId: 'session_reviewer',
    label: 'Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  const item = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Lifecycle item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const itemId = item.data.workItemId
  assert.match(itemId, /^workItem_/)

  const assignCommand = {
    type: 'workItem.assign',
    operationId: 'op_assign',
    payload: { id: itemId, seatId: executor.data.seatId },
  }
  const assigned = await actor.submit(assignCommand)
  const runId = assigned.data.runId
  assert.equal(assigned.replayed, false)
  assert.match(runId, /^run_/)
  assert.equal(actor.snapshot().workItems[itemId].state, 'assigned')
  assert.equal(actor.snapshot().runs[runId].state, 'queued')
  assert.equal(actor.current().outbox.length, 1)
  assert.deepEqual(actor.current().outbox[0].target, {
    seatId: executor.data.seatId,
    sessionId: 'session_exec',
  })
  assert.deepEqual(actor.current().outbox[0].payload, {
    runId,
    workItemId: itemId,
    kind: 'execute',
  })
  assert.equal(actor.current().outbox[0].idempotencyKey, 'deliver:' + runId)

  const assignedAgain = await actor.submit(assignCommand)
  assert.equal(assignedAgain.replayed, true)
  assert.equal(assignedAgain.revision, assigned.revision)
  assert.equal(actor.current().outbox.length, 1)

  await execute(actor, 'run.dispatching', { runId })
  await execute(actor, 'run.delivered', { runId })
  await execute(actor, 'run.activate', { runId })
  const report = await execute(actor, 'run.report', {
    runId,
    report: {
      status: 'done',
      summary: 'implemented',
      artifacts: [{ path: 'src/a.js' }],
      checks: [{ name: 'tests', status: 'pass' }],
      idempotencyKey: 'report:' + runId,
    },
  })
  assert.equal(report.data.status, 'done')
  assert.deepEqual(report.data.autoSettled, [runId])
  assert.equal(actor.snapshot().runs[runId].state, 'settled')
  assert.equal(report.data.autoReviews.length, 1)
  const autoReview = report.data.autoReviews[0]
  const reviewRunId = autoReview.reviewRunId
  assert.match(reviewRunId, /^reviewRun_/)
  assert.equal(autoReview.workItemId, itemId)
  assert.equal(autoReview.reviewerSeatId, reviewer.data.seatId)
  assert.equal(actor.snapshot().workItems[itemId].state, 'review')
  assert.equal(actor.current().outbox.length, 2)
  assert.equal(actor.current().outbox[1].kind, 'run.deliver')
  assert.deepEqual(actor.current().outbox[1].payload, {
    runId: reviewRunId,
    workItemId: itemId,
    kind: 'review',
  })
  assert.deepEqual(actor.current().outbox[1].target, {
    seatId: reviewer.data.seatId,
    sessionId: 'session_reviewer',
  })

  await execute(actor, 'run.dispatching', { runId: reviewRunId })
  await execute(actor, 'run.delivered', { runId: reviewRunId })
  await execute(actor, 'run.activate', { runId: reviewRunId })
  await execute(actor, 'review.complete', {
    workItemId: itemId,
    reviewRunId,
    verdict: 'pass',
    findings: [],
    severity: null,
    idempotencyKey: 'verdict:' + reviewRunId,
  })

  const final = actor.current()
  assert.equal(final.snapshot.workItems[itemId].state, 'done')
  assert.equal(final.snapshot.verdicts[reviewRunId].verdict, 'pass')
  assert.equal(final.snapshot.runs[runId].state, 'settled')
  assert.equal(final.snapshot.runs[reviewRunId].state, 'settled')
})

test('failed reviews create rework runs and escalate when maxCycles is exhausted', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', {
    name: 'Project',
    rootPath: '/tmp/project',
  })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  const executor = await execute(actor, 'seat.bind', {
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const reviewer = await execute(actor, 'seat.bind', {
    sessionId: 'session_reviewer',
    label: 'Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  const item = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Rework item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const itemId = item.data.workItemId
  assert.equal(item.data.autoAssignments.length, 1)
  const assignment = item.data.autoAssignments[0]
  assert.equal(assignment.seatId, executor.data.seatId)
  let runId = assignment.runId

  async function deliverAndReport() {
    await execute(actor, 'run.dispatching', { runId })
    await execute(actor, 'run.delivered', { runId })
    await execute(actor, 'run.activate', { runId })
    return await execute(actor, 'run.report', {
      runId,
      report: {
        status: 'done',
        summary: 'implemented',
        artifacts: [{ path: 'src/a.js' }],
        checks: [{ name: 'tests', status: 'pass' }],
        idempotencyKey: 'report:' + runId,
      },
    })
  }

  async function deliverAndActivateReview(reviewRunId) {
    await execute(actor, 'run.dispatching', { runId: reviewRunId })
    await execute(actor, 'run.delivered', { runId: reviewRunId })
    await execute(actor, 'run.activate', { runId: reviewRunId })
  }

  const firstReport = await deliverAndReport()
  assert.equal(actor.snapshot().runs[runId].state, 'settled')
  assert.equal(firstReport.data.autoReviews.length, 1)
  let reviewRunId = firstReport.data.autoReviews[0].reviewRunId
  assert.equal(firstReport.data.autoReviews[0].reviewerSeatId, reviewer.data.seatId)
  await deliverAndActivateReview(reviewRunId)

  const firstVerdict = await execute(actor, 'review.complete', {
    workItemId: itemId,
    reviewRunId,
    verdict: 'fail',
    findings: ['missing edge-case test'],
    severity: 'medium',
    idempotencyKey: 'verdict:' + reviewRunId,
  })
  assert.deepEqual(firstVerdict.data.autoSettled, [reviewRunId])
  assert.equal(firstVerdict.data.autoAssignments.length, 1)
  const rework = firstVerdict.data.autoAssignments[0]
  assert.equal(rework.workItemId, itemId)
  assert.equal(rework.seatId, executor.data.seatId)
  assert.notEqual(rework.runId, runId)
  runId = rework.runId
  assert.equal(actor.snapshot().workItems[itemId].state, 'assigned')
  assert.equal(actor.snapshot().workItems[itemId].reviewCycles, 1)
  assert.equal(actor.snapshot().runs[reviewRunId].state, 'settled')
  assert.equal(
    actor.current().outbox.some(effect => effect.kind === 'run.deliver' && effect.payload?.runId === runId),
    true,
  )

  const secondReport = await deliverAndReport()
  assert.equal(actor.snapshot().runs[runId].state, 'settled')
  assert.equal(secondReport.data.autoReviews.length, 1)
  reviewRunId = secondReport.data.autoReviews[0].reviewRunId
  await deliverAndActivateReview(reviewRunId)

  const secondVerdict = await execute(actor, 'review.complete', {
    workItemId: itemId,
    reviewRunId,
    verdict: 'fail',
    findings: ['still missing edge-case test'],
    severity: 'high',
    idempotencyKey: 'verdict:' + reviewRunId,
  })
  assert.deepEqual(secondVerdict.data.autoSettled, [reviewRunId])
  assert.equal(secondVerdict.data.autoAssignments, undefined)
  const final = actor.current()
  assert.equal(final.snapshot.workItems[itemId].state, 'waiting_human')
  assert.deepEqual(final.snapshot.workItems[itemId].waitingOn, {
    kind: 'input',
    reason: 'review_cycles_exhausted',
    refId: reviewRunId,
  })
  assert.equal(final.snapshot.workItems[itemId].reviewCycles, 2)
  assert.equal(final.snapshot.runs[runId].state, 'settled')
  assert.equal(final.snapshot.runs[reviewRunId].state, 'settled')
  assert.deepEqual(final.snapshot.verdicts[reviewRunId].findings, ['still missing edge-case test'])
  const openExceptions = Object.values(final.snapshot.exceptions).filter(exception => exception.state === 'open')
  assert.equal(openExceptions.length, 1)
  const exhausted = openExceptions[0]
  assert.equal(exhausted.kind, 'review_cycles_exhausted')
  assert.equal(exhausted.workItemId, itemId)
  assert.equal(exhausted.runId, reviewRunId)
  assert.deepEqual(exhausted.options, ['retry_review', 'cancel'])

  const retryReview = await execute(actor, 'exception.resolve', {
    id: exhausted.id,
    decision: 'retry_review',
    reason: 'owner requests another review',
  })
  assert.equal(retryReview.data.autoReviews.length, 1)
  const reviewAgain = actor.current()
  assert.equal(reviewAgain.snapshot.workItems[itemId].state, 'review')
  assert.equal(reviewAgain.snapshot.exceptions[exhausted.id].state, 'resolved')
  assert.equal(reviewAgain.snapshot.exceptions[exhausted.id].decision.value, 'retry_review')
  const nextReviewRunId = retryReview.data.autoReviews[0].reviewRunId
  assert.notEqual(nextReviewRunId, reviewRunId)
  assert.equal(reviewAgain.snapshot.workItems[itemId].waitingOn.refId, nextReviewRunId)
})

test('a waiting review starts when an independent reviewer seat is bound later', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', {
    name: 'Project',
    rootPath: '/tmp/project',
    policy: { assignment: { mode: 'manual' } },
  })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  const executor = await execute(actor, 'seat.bind', {
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const item = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Waiting review item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const itemId = item.data.workItemId
  const assignment = await execute(actor, 'workItem.assign', {
    id: itemId,
    seatId: executor.data.seatId,
  })
  const runId = assignment.data.runId
  await execute(actor, 'run.dispatching', { runId })
  await execute(actor, 'run.delivered', { runId })
  await execute(actor, 'run.activate', { runId })
  const report = await execute(actor, 'run.report', {
    runId,
    report: {
      status: 'done',
      summary: 'implemented',
      artifacts: [{ path: 'src/a.js' }],
      checks: [{ name: 'tests', status: 'pass' }],
      idempotencyKey: 'report:' + runId,
    },
  })
  assert.equal(report.data.autoReviews, undefined)
  assert.equal(actor.snapshot().runs[runId].state, 'settled')
  assert.equal(actor.snapshot().workItems[itemId].state, 'review')
  assert.equal(actor.snapshot().workItems[itemId].reviewerSeatId, null)

  const reviewer = await execute(actor, 'seat.bind', {
    sessionId: 'session_reviewer',
    label: 'Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  assert.equal(reviewer.data.autoReviews.length, 1)
  const review = reviewer.data.autoReviews[0]
  assert.equal(review.workItemId, itemId)
  assert.equal(review.reviewerSeatId, reviewer.data.seatId)
  assert.equal(actor.snapshot().workItems[itemId].reviewerSeatId, reviewer.data.seatId)
  assert.equal(actor.snapshot().workItems[itemId].waitingOn.refId, review.reviewRunId)
  assert.equal(actor.snapshot().runs[review.reviewRunId].kind, 'review')
  assert.equal(
    actor.current().outbox.some(effect => effect.kind === 'run.deliver' && effect.payload?.runId === review.reviewRunId),
    true,
  )
})

test('completing a dependency unlocks and auto-assigns its successor in the same command', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', {
    name: 'Project',
    rootPath: '/tmp/project',
  })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  const executor = await execute(actor, 'seat.bind', {
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  await execute(actor, 'seat.bind', {
    sessionId: 'session_reviewer',
    label: 'Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  const dependency = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Dependency',
    brief: '',
    acceptanceCriteria: ['dependency acceptance'],
    requiredRole: 'backend',
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const dependencyId = dependency.data.workItemId
  assert.equal(dependency.data.autoAssignments.length, 1)
  const dependencyRunId = dependency.data.autoAssignments[0].runId

  const successor = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Successor',
    brief: '',
    acceptanceCriteria: ['successor acceptance'],
    requiredRole: 'backend',
    dependencies: [dependencyId],
    risk: 'medium',
    requiresApproval: false,
  })
  const successorId = successor.data.workItemId
  assert.equal(successor.data.autoAssignments, undefined)
  assert.equal(actor.snapshot().workItems[successorId].state, 'open')

  await execute(actor, 'run.dispatching', { runId: dependencyRunId })
  await execute(actor, 'run.delivered', { runId: dependencyRunId })
  await execute(actor, 'run.activate', { runId: dependencyRunId })
  const report = await execute(actor, 'run.report', {
    runId: dependencyRunId,
    report: {
      status: 'done',
      summary: 'dependency implemented',
      artifacts: [{ path: 'src/dependency.js' }],
      checks: [{ name: 'tests', status: 'pass' }],
      idempotencyKey: 'report:' + dependencyRunId,
    },
  })
  assert.equal(report.data.autoReviews.length, 1)
  assert.equal(actor.snapshot().workItems[successorId].state, 'open')
  const reviewRunId = report.data.autoReviews[0].reviewRunId
  await execute(actor, 'run.dispatching', { runId: reviewRunId })
  await execute(actor, 'run.delivered', { runId: reviewRunId })
  await execute(actor, 'run.activate', { runId: reviewRunId })
  const verdict = await execute(actor, 'review.complete', {
    workItemId: dependencyId,
    reviewRunId,
    verdict: 'pass',
    findings: ['dependency accepted'],
    severity: 'low',
    idempotencyKey: 'verdict:' + reviewRunId,
  })
  assert.deepEqual(verdict.data.autoUnlocked, [successorId])
  assert.equal(verdict.data.autoAssignments.length, 1)
  const successorRun = verdict.data.autoAssignments[0]
  assert.equal(successorRun.workItemId, successorId)
  assert.equal(successorRun.seatId, executor.data.seatId)

  const final = actor.current()
  assert.equal(final.snapshot.workItems[dependencyId].state, 'done')
  assert.equal(final.snapshot.workItems[successorId].state, 'assigned')
  assert.equal(final.snapshot.workItems[successorId].waitingOn.refId, successorRun.runId)
  assert.equal(final.snapshot.runs[successorRun.runId].state, 'queued')
  assert.equal(final.snapshot.runs[successorRun.runId].attemptNo, 1)
  assert.equal(final.snapshot.runs[successorRun.runId].seatId, executor.data.seatId)
  assert.equal(
    actor.current().outbox.some(effect => effect.kind === 'run.deliver' && effect.payload?.runId === successorRun.runId),
    true,
  )
})

test('retrying the same operation after a durable post-write failure returns the committed result', async () => {
  const { storage, actor } = makeActor()
  await actor.submit({
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    payload: { name: 'Project', rootPath: '/tmp/project' },
  })
  const objectiveCommand = {
    type: 'objective.create',
    operationId: 'op_after',
    expectedRevision: 1,
    payload: { title: 'After crash', brief: '', risk: 'low' },
  }
  storage.failMode = 'after'
  await assert.rejects(
    () => actor.submit(objectiveCommand),
    error => error instanceof Error && error.message.includes('injected post-write failure'),
  )

  const raw = storage.peek()
  assert.equal(raw.commitSeq, 2)
  const stored = raw.operations.find(operation => operation.operationId === 'op_after')
  assert.ok(stored)
  assert.equal(raw.snapshot.objectives[stored.result.objectiveId].title, 'After crash')
  const writesAfterFailure = storage.writes

  const retried = await actor.submit(objectiveCommand)
  assert.equal(retried.replayed, true)
  assert.equal(retried.revision, 2)
  assert.equal(retried.data.objectiveId, stored.result.objectiveId)
  assert.equal(storage.writes, writesAfterFailure)
  assert.equal(Object.keys(actor.snapshot().objectives).length, 1)
})

test('invalid and failed commands do not write or consume operationId', async () => {
  const { storage, actor } = makeActor()
  await actor.submit({
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    payload: {
      name: 'Project',
      rootPath: '/tmp/project',
      policy: { assignment: { mode: 'manual' } },
    },
  })
  const writesAfterProject = storage.writes

  await rejectsCode(
    () => actor.submit({ type: 'not.a.command', operationId: 'op_unknown', payload: {} }),
    'unknown_command',
  )
  await rejectsCode(
    () => actor.submit({ type: 'objective.create', payload: { title: 'Missing operation' } }),
    'invalid_command',
  )
  assert.equal(storage.writes, writesAfterProject)

  const objective = await actor.submit({
    type: 'objective.create',
    operationId: 'op_objective',
    payload: { title: 'Goal', brief: '', risk: 'low' },
  })
  const seat = await actor.submit({
    type: 'seat.bind',
    operationId: 'op_seat',
    payload: { sessionId: 'session_exec', roles: ['backend'], capacity: { maxRuns: 1 } },
  })

  const failedAssignment = {
    type: 'workItem.assign',
    operationId: 'op_assign_retry',
    payload: { id: 'item_missing', seatId: seat.data.seatId },
  }
  await rejectsCode(() => actor.submit(failedAssignment), 'not_found')
  assert.equal(actor.current().operations.some(operation => operation.operationId === 'op_assign_retry'), false)

  await actor.submit({
    type: 'workItem.create',
    operationId: 'op_item',
    payload: {
      id: 'item_missing',
      objectiveId: objective.data.objectiveId,
      title: 'Item',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: null,
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    },
  })

  const assigned = await actor.submit(failedAssignment)
  assert.equal(assigned.replayed, false)
  assert.equal(assigned.data.workItemId, 'item_missing')
  assert.match(assigned.data.runId, /^run_/)
  assert.equal(actor.snapshot().workItems.item_missing.state, 'assigned')
  assert.equal(actor.current().operations.some(operation => operation.operationId === 'op_assign_retry'), true)
})

test('plan.submit keeps failed operations reusable and replays accepted plans once', async () => {
  const { storage, actor } = makeActor()
  await execute(actor, 'project.create', { name: 'Project', rootPath: '/tmp/project' })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal', brief: '', risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    sessionId: 'session_exec', label: 'Executor', roles: ['backend'], capacity: { maxRuns: 1 },
  })
  const writesBeforePlan = storage.writes

  const planCommand = {
    type: 'plan.submit',
    operationId: 'op_plan',
    expectedRevision: actor.revision(),
    payload: {
      objectiveId: objective.data.objectiveId,
      planId: 'client_plan_id',
      items: [
        {
          key: 'api',
          workItemId: 'client_work_item_id',
          title: 'Build API',
          brief: '',
          acceptanceCriteria: ['endpoint works'],
          requiredRole: 'pilot',
          dependencies: [],
          risk: 'medium',
        },
        {
          key: 'ui',
          title: 'Build UI',
          brief: '',
          acceptanceCriteria: ['reviewed'],
          requiredRole: 'backend',
          dependencies: ['api'],
          risk: 'low',
        },
      ],
    },
  }
  await assert.rejects(
    () => actor.submit(planCommand),
    error => {
      assert.equal(error.code, 'invalid_plan')
      assert.ok(error.details.issues.some(issue => issue.code === 'role_not_found' && issue.path === 'items[0].requiredRole'))
      return true
    },
  )
  assert.equal(storage.writes, writesBeforePlan)
  assert.equal(actor.current().operations.some(operation => operation.operationId === 'op_plan'), false)
  assert.equal(Object.keys(actor.snapshot().plans).length, 0)
  assert.equal(Object.keys(actor.snapshot().workItems).length, 0)

  planCommand.expectedRevision = actor.revision()
  planCommand.payload.items[0].requiredRole = 'backend'
  const accepted = await actor.submit(planCommand)
  assert.equal(accepted.replayed, false)
  assert.equal(accepted.type, 'plan.submit')
  assert.match(accepted.data.planId, /^plan_/)
  assert.notEqual(accepted.data.planId, 'client_plan_id')
  assert.equal(accepted.data.objectiveId, objective.data.objectiveId)
  assert.deepEqual(accepted.data.items.map(item => item.key), ['api', 'ui'])
  for (const item of accepted.data.items) assert.match(item.workItemId, /^workItem_/)
  assert.notEqual(accepted.data.items[0].workItemId, 'client_work_item_id')
  assert.notEqual(accepted.data.items[0].workItemId, accepted.data.items[1].workItemId)
  const snapshot = actor.snapshot()
  assert.equal(Object.keys(snapshot.workItems).length, 2)
  assert.equal(Object.keys(snapshot.plans).length, 1)
  assert.deepEqual(
    snapshot.workItems[accepted.data.items[1].workItemId].dependencies,
    [accepted.data.items[0].workItemId],
  )
  assert.equal(accepted.data.autoAssignments.length, 1)
  assert.equal(accepted.data.autoAssignments[0].workItemId, accepted.data.items[0].workItemId)
  assert.match(accepted.data.autoAssignments[0].seatId, /^seat_/)
  assert.match(accepted.data.autoAssignments[0].runId, /^run_/)
  assert.equal(snapshot.workItems[accepted.data.items[0].workItemId].state, 'assigned')
  assert.equal(snapshot.workItems[accepted.data.items[0].workItemId].assigneeSeatId, accepted.data.autoAssignments[0].seatId)
  assert.equal(snapshot.workItems[accepted.data.items[1].workItemId].state, 'open')
  assert.equal(actor.current().outbox.length, 1)

  const writesAfterAccept = storage.writes
  const replayed = await actor.submit(planCommand)
  assert.equal(replayed.replayed, true)
  assert.deepEqual(replayed.data, accepted.data)
  assert.equal(replayed.revision, accepted.revision)
  assert.equal(storage.writes, writesAfterAccept)
  assert.equal(Object.keys(actor.snapshot().workItems).length, 2)
  assert.equal(Object.keys(actor.snapshot().plans).length, 1)
})

test('automatic dispatch fills seats deterministically and reacts to seat capacity updates', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', { name: 'Project', rootPath: '/tmp/project' })
  const catalog = structuredClone(actor.snapshot().project.roleCatalog)
  catalog.push({ id: 'builder', capabilities: ['execute', 'build'] })
  await execute(actor, 'project.update', { roles: catalog })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal', brief: '', risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_b',
    sessionId: 'session_b',
    label: 'Builder B',
    roles: ['builder'],
    capacity: { maxRuns: 1 },
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_a',
    sessionId: 'session_a',
    label: 'Builder A',
    roles: ['builder'],
    capacity: { maxRuns: 1 },
  })
  const baseItem = {
    objectiveId: objective.data.objectiveId,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'builder',
    requiredCapabilities: ['build'],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  }

  const first = await execute(actor, 'workItem.create', { ...baseItem, title: 'First' })
  assert.equal(first.data.autoAssignments.length, 1)
  assert.equal(first.data.autoAssignments[0].workItemId, first.data.workItemId)
  assert.equal(first.data.autoAssignments[0].seatId, 'seat_a')
  assert.match(first.data.autoAssignments[0].runId, /^run_/)
  let snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[first.data.workItemId].state, 'assigned')
  assert.equal(snapshot.workItems[first.data.workItemId].assigneeSeatId, 'seat_a')
  assert.equal(snapshot.runs[first.data.autoAssignments[0].runId].state, 'queued')
  assert.equal(actor.current().outbox.length, 1)
  assert.deepEqual(actor.current().outbox[0].target, { seatId: 'seat_a', sessionId: 'session_a' })

  const second = await execute(actor, 'workItem.create', { ...baseItem, title: 'Second' })
  assert.equal(second.data.autoAssignments.length, 1)
  assert.equal(second.data.autoAssignments[0].seatId, 'seat_b')
  snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[second.data.workItemId].state, 'assigned')
  assert.equal(actor.current().outbox.length, 2)

  const third = await execute(actor, 'workItem.create', { ...baseItem, title: 'Third' })
  assert.equal(third.data.autoAssignments, undefined)
  snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[third.data.workItemId].state, 'ready')
  assert.equal(actor.current().outbox.length, 2)

  const capacity = await execute(actor, 'seat.roles', {
    seatId: 'seat_a',
    capacity: { maxRuns: 2 },
  })
  assert.equal(capacity.data.autoAssignments.length, 1)
  assert.equal(capacity.data.autoAssignments[0].workItemId, third.data.workItemId)
  assert.equal(capacity.data.autoAssignments[0].seatId, 'seat_a')
  snapshot = actor.snapshot()
  assert.equal(snapshot.seats.seat_a.capacity.maxRuns, 2)
  assert.equal(snapshot.workItems[third.data.workItemId].state, 'assigned')
  assert.equal(snapshot.workItems[third.data.workItemId].assigneeSeatId, 'seat_a')
  assert.equal(actor.current().outbox.length, 3)
})

test('assignment policy controls manual and automatic dispatch and policy updates replay once', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', { name: 'Project', rootPath: '/tmp/project' })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal', brief: '', risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_exec',
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 2 },
  })
  await execute(actor, 'policy.update', { assignment: { mode: 'manual' } })
  const baseItem = {
    objectiveId: objective.data.objectiveId,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  }
  const first = await execute(actor, 'workItem.create', { ...baseItem, title: 'First' })
  const second = await execute(actor, 'workItem.create', { ...baseItem, title: 'Second' })
  assert.equal(first.data.autoAssignments, undefined)
  assert.equal(second.data.autoAssignments, undefined)
  let snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[first.data.workItemId].state, 'ready')
  assert.equal(snapshot.workItems[second.data.workItemId].state, 'ready')
  assert.equal(actor.current().outbox.length, 0)

  const assignment = await execute(actor, 'workItem.assign', {
    id: first.data.workItemId,
    seatId: 'seat_exec',
  })
  assert.match(assignment.data.runId, /^run_/)
  assert.equal(assignment.data.autoAssignments, undefined)
  snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[first.data.workItemId].state, 'assigned')
  assert.equal(snapshot.workItems[second.data.workItemId].state, 'ready')
  assert.equal(actor.current().outbox.length, 1)

  const autoCommand = {
    type: 'policy.update',
    operationId: 'op_policy_auto',
    expectedRevision: actor.revision(),
    payload: { assignment: { mode: 'auto' } },
  }
  const auto = await actor.submit(autoCommand)
  assert.equal(auto.replayed, false)
  assert.equal(auto.data.autoAssignments.length, 1)
  assert.equal(auto.data.autoAssignments[0].workItemId, second.data.workItemId)
  assert.equal(auto.data.autoAssignments[0].seatId, 'seat_exec')
  assert.match(auto.data.autoAssignments[0].runId, /^run_/)
  snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[second.data.workItemId].state, 'assigned')
  assert.equal(actor.current().outbox.length, 2)

  const revisionAfterAuto = auto.revision
  const replay = await actor.submit(autoCommand)
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.data, auto.data)
  assert.equal(replay.revision, revisionAfterAuto)
  assert.equal(actor.current().outbox.length, 2)
  assert.equal(actor.snapshot().workItems[second.data.workItemId].state, 'assigned')
})

test('run delivery events claim, complete and clean up outbox effects with receipts', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', {
    name: 'Project',
    rootPath: '/tmp/project',
    policy: { assignment: { mode: 'manual' } },
  })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal', brief: '', risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_exec',
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 2 },
  })
  const item = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Deliverable',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const assignment = await execute(actor, 'workItem.assign', {
    id: item.data.workItemId,
    seatId: 'seat_exec',
  })
  const runId = assignment.data.runId
  const effectId = 'effect_deliver_' + runId
  assert.equal(actor.current().outbox.find(effect => effect.id === effectId).state, 'pending')

  await execute(actor, 'run.dispatching', { runId, leaseMs: 5000 })
  let effect = actor.current().outbox.find(entry => entry.id === effectId)
  assert.equal(effect.state, 'inflight')
  assert.equal(effect.attempts, 1)
  assert.equal(effect.leaseUntil, new Date(Date.parse(NOW) + 5000).toISOString())
  assert.equal(actor.snapshot().runs[runId].state, 'dispatching')

  const delivered = await execute(actor, 'run.delivered', {
    runId,
    deliveryId: 'delivery_' + effectId,
    messageId: 'message_1',
    receiptSeq: 7,
  })
  effect = actor.current().outbox.find(entry => entry.id === effectId)
  assert.equal(effect.state, 'done')
  assert.equal(effect.leaseUntil, null)
  assert.equal(delivered.data.deliveryId, 'delivery_' + effectId)
  const run = actor.snapshot().runs[runId]
  assert.equal(run.state, 'delivered')
  assert.equal(run.deliveryId, 'delivery_' + effectId)
  assert.equal(run.messageId, 'message_1')
  assert.equal(run.receiptSeq, 7)

  const second = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Cancel me',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const secondAssignment = await execute(actor, 'workItem.assign', {
    id: second.data.workItemId,
    seatId: 'seat_exec',
  })
  const secondRunId = secondAssignment.data.runId
  const secondEffectId = 'effect_deliver_' + secondRunId
  await execute(actor, 'workItem.cancel', {
    id: second.data.workItemId,
    reason: 'cancel before delivery',
  })
  const secondEffect = actor.current().outbox.find(entry => entry.id === secondEffectId)
  assert.equal(secondEffect.state, 'failed')
  assert.equal(secondEffect.leaseUntil, null)
  assert.match(secondEffect.lastError, /cancel before delivery/)
  assert.equal(actor.snapshot().runs[secondRunId].state, 'cancelled')
})

test('policy tightening gates a ready work item and opens the gate exception', async () => {
  const { actor } = makeActor()
  await execute(actor, 'project.create', { name: 'Project', rootPath: '/tmp/project' })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_exec',
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  await execute(actor, 'policy.update', { assignment: { mode: 'manual' } })
  const created = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Risk item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const itemId = created.data.workItemId
  assert.equal(actor.snapshot().workItems[itemId].state, 'ready')

  const tightened = await execute(actor, 'policy.update', {
    assignment: { mode: 'auto' },
    gates: { executionRisks: ['medium'] },
  })
  assert.deepEqual(tightened.data.autoGated, [itemId])
  assert.equal(tightened.data.autoAssignments, undefined)
  let snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[itemId].state, 'waiting_human')
  assert.deepEqual(snapshot.workItems[itemId].waitingOn, { kind: 'gate', reason: 'execution' })
  const exception = Object.values(snapshot.exceptions)
    .find(candidate => candidate.workItemId === itemId && candidate.state === 'open')
  assert.ok(exception)
  assert.equal(exception.kind, 'gate')
  assert.deepEqual(exception.options, ['approve', 'reject'])
  await rejectsCode(
    () => execute(actor, 'workItem.assign', { id: itemId, seatId: 'seat_exec' }),
    'invalid_transition',
  )

  const approved = await execute(actor, 'exception.resolve', {
    id: exception.id,
    decision: 'approve',
    reason: 'reviewed risk',
  })
  assert.equal(approved.data.autoAssignments.length, 1)
  assert.equal(approved.data.autoAssignments[0].workItemId, itemId)
  snapshot = actor.snapshot()
  assert.equal(snapshot.workItems[itemId].state, 'assigned')
  assert.equal(snapshot.workItems[itemId].executionGateResolved, true)
  assert.equal(Object.values(snapshot.exceptions).filter(candidate => candidate.state === 'open').length, 0)
})

test('project pause persists across actor restart and resume dispatches waiting work', async () => {
  const { storage, actor } = makeActor()
  await execute(actor, 'project.create', { name: 'Project', rootPath: '/tmp/project' })
  const objective = await execute(actor, 'objective.create', {
    title: 'Goal',
    brief: '',
    risk: 'low',
  })
  await execute(actor, 'seat.bind', {
    seatId: 'seat_exec',
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  await execute(actor, 'policy.update', { assignment: { mode: 'manual' } })
  const created = await execute(actor, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Waiting item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const itemId = created.data.workItemId

  const paused = await execute(actor, 'project.pause', { reason: 'maintenance' })
  assert.equal(paused.data.reason, 'maintenance')
  assert.equal(actor.snapshot().project.schedule, 'paused')
  await rejectsCode(() => execute(actor, 'project.pause', { reason: 'again' }), 'invalid_transition')

  const auto = await execute(actor, 'policy.update', { assignment: { mode: 'auto' } })
  assert.equal(auto.data.autoAssignments, undefined)
  assert.equal(actor.snapshot().workItems[itemId].state, 'ready')
  assert.equal(actor.current().outbox.length, 0)

  const restarted = makeActor(storage)
  await restarted.actor.ensureLoaded()
  assert.equal(restarted.actor.snapshot().project.schedule, 'paused')
  const neutral = await execute(restarted.actor, 'policy.update', { review: { maxCycles: 3 } })
  assert.equal(neutral.data.autoAssignments, undefined)
  assert.equal(restarted.actor.snapshot().workItems[itemId].state, 'ready')

  const resumed = await execute(restarted.actor, 'project.resume', { reason: 'maintenance done' })
  assert.equal(resumed.data.reason, 'maintenance done')
  assert.equal(restarted.actor.snapshot().project.schedule, 'running')
  assert.equal(resumed.data.autoAssignments.length, 1)
  assert.equal(resumed.data.autoAssignments[0].workItemId, itemId)
  assert.equal(restarted.actor.snapshot().workItems[itemId].state, 'assigned')
  assert.equal(restarted.actor.current().outbox.length, 1)
  await rejectsCode(() => execute(restarted.actor, 'project.resume', { reason: 'again' }), 'invalid_transition')
})
