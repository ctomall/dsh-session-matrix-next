import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { PLAN_LIMITS } from '../host/domain/model.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

async function setup() {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_plan',
    projectName: 'Plan project',
    rootPath: '/tmp/plan-project',
  })
  await engine.open()
  let view = await engine.bootstrap()
  const coordinator = await sessions.createSession({ cwd: '/tmp/plan-project', agentPreset: 'standard' })
  const backend = await sessions.createSession({ cwd: '/tmp/plan-project', agentPreset: 'standard' })
  let result = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_plan_seat_coord',
    expectedRevision: view.revision,
    payload: {
      seatId: 'seat_coord',
      sessionId: coordinator.sessionId,
      label: 'Coordinator',
      roles: ['coordinator'],
      capacity: { maxRuns: 1 },
    },
  })
  result = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_plan_seat_backend',
    expectedRevision: result.revision,
    payload: {
      seatId: 'seat_backend',
      sessionId: backend.sessionId,
      label: 'Backend',
      roles: ['backend'],
      capacity: { maxRuns: 2 },
    },
  })
  return { engine, sessions, coordinator, backend, revision: result.revision }
}

async function createObjectiveWithPlan(context, title) {
  const view = await context.engine.bootstrap()
  const created = await context.engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_plan_objective_' + title,
    expectedRevision: view.revision,
    payload: { title, brief: 'plan target', risk: 'low' },
  })
  const planned = created.data.autoPlanRuns?.[0]
  assert.ok(planned, 'objective.create should start a plan run')
  assert.equal(planned.seatId, 'seat_coord')
  await context.engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'op_plan_dispatch_' + planned.planRunId,
    payload: { runId: planned.planRunId },
  })
  await context.engine.submitInternal({
    type: 'run.delivered',
    operationId: 'op_plan_deliver_' + planned.planRunId,
    payload: { runId: planned.planRunId, deliveryId: 'effect_deliver_' + planned.planRunId },
  })
  return { objectiveId: created.data.objectiveId, planRunId: planned.planRunId }
}

function planItem(key, overrides = {}) {
  return {
    key,
    title: 'Plan item ' + key,
    brief: '',
    acceptanceCriteria: ['acceptance ' + key],
    requiredRole: 'backend',
    dependencies: [],
    risk: 'low',
    ...overrides,
  }
}

test('objective.create starts a coordinator plan run and matrix_plan accepts a plan idempotently', async () => {
  const context = await setup()
  try {
    const { objectiveId, planRunId } = await createObjectiveWithPlan(context, 'Coordinator objective')
    let view = await context.engine.bootstrap()
    const planRun = view.snapshot.runs[planRunId]
    assert.equal(planRun.kind, 'plan')
    assert.equal(planRun.objectiveId, objectiveId)
    assert.equal(planRun.seatId, 'seat_coord')
    assert.equal(planRun.workItemId, null)
    assert.equal(planRun.state, 'delivered')
    const effect = view.outbox.find(entry => entry.payload?.runId === planRunId)
    assert.equal(effect.state, 'done')

    const items = [planItem('api', { dependencies: [] }), planItem('ui', { dependencies: ['api'], requiredRole: 'backend' })]
    const result = await context.engine.agentPlanSubmit(context.coordinator.sessionId, {
      planRunId,
      objectiveId,
      items,
    })
    assert.equal(result.ok, true)
    assert.equal(result.planRunId, planRunId)
    assert.equal(result.replayed, false)
    assert.equal(result.planId !== null, true)
    assert.equal(result.runState, 'settled')
    assert.equal(result.autoAssignments.length, 1)
    assert.equal(result.autoAssignments[0].seatId, 'seat_backend')

    view = await context.engine.bootstrap()
    const plan = view.snapshot.plans[result.planId]
    assert.equal(plan.objectiveId, objectiveId)
    assert.equal(plan.items.length, 2)
    assert.equal(view.snapshot.workItems[plan.items[0].workItemId].title, 'Plan item api')
    assert.equal(view.snapshot.workItems[plan.items[0].workItemId].dependencies.length, 0)
    assert.deepEqual(view.snapshot.workItems[plan.items[1].workItemId].dependencies, [plan.items[0].workItemId])
    const workItemsBefore = Object.keys(view.snapshot.workItems).length

    const replay = await context.engine.agentPlanSubmit(context.coordinator.sessionId, {
      planRunId,
      objectiveId,
      items,
    })
    assert.equal(replay.ok, true)
    assert.equal(replay.replayed, true)
    assert.equal(replay.planId, result.planId)
    const afterReplay = await context.engine.bootstrap()
    assert.equal(Object.keys(afterReplay.snapshot.workItems).length, workItemsBefore)

    const diag = await context.engine.diagnostics({ limit: 100 })
    const planRequested = diag.timeline.find(entry => entry.type === 'plan.requested')
    const planAccepted = diag.timeline.find(entry => entry.type === 'plan.accepted')
    assert.equal(planRequested.objectiveId, objectiveId)
    assert.equal(planRequested.runId, planRunId)
    assert.equal(planAccepted.objectiveId, objectiveId)
    assert.equal(planAccepted.runId, planRunId)
    assert.match(planAccepted.summary, /2 个工作项/)
  } finally {
    await context.engine.close()
  }
})

test('matrix_plan returns validation issues and allows a corrected retry on the same run', async () => {
  const context = await setup()
  try {
    const { objectiveId, planRunId } = await createObjectiveWithPlan(context, 'Retry objective')
    const invalid = await context.engine.agentPlanSubmit(context.coordinator.sessionId, {
      planRunId,
      objectiveId,
      items: [planItem('bad', { acceptanceCriteria: [] })],
    })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'invalid_plan')
    assert.equal(invalid.runState, 'active')
    assert.equal(invalid.planRejections, 1)
    assert.equal(invalid.retryable, true)
    assert.equal(Array.isArray(invalid.error.issues), true)
    const before = await context.engine.bootstrap()
    assert.equal(Object.values(before.snapshot.workItems).length, 0)
    const rejectedDiag = await context.engine.diagnostics({ limit: 100 })
    const planRejected = rejectedDiag.timeline.find(entry => entry.type === 'plan.rejected')
    assert.equal(planRejected.objectiveId, objectiveId)
    assert.equal(planRejected.runId, planRunId)
    assert.match(planRejected.summary, /计划校验未通过/)

    const corrected = await context.engine.agentPlanSubmit(context.coordinator.sessionId, {
      planRunId,
      objectiveId,
      items: [planItem('fixed')],
    })
    assert.equal(corrected.ok, true)
    assert.equal(corrected.runState, 'settled')
    assert.equal(corrected.planRejections, 1)
    const after = await context.engine.bootstrap()
    assert.equal(Object.values(after.snapshot.workItems).length, 1)
    assert.equal(after.snapshot.runs[planRunId].planId !== null, true)
  } finally {
    await context.engine.close()
  }
})

test('plan revisions stop at the configured limit and owner plan.retry starts a new run', async () => {
  const context = await setup()
  try {
    const { objectiveId, planRunId } = await createObjectiveWithPlan(context, 'Revision limit objective')
    let last
    for (let attempt = 1; attempt <= PLAN_LIMITS.maxRevisions; attempt += 1) {
      last = await context.engine.agentPlanSubmit(context.coordinator.sessionId, {
        planRunId,
        objectiveId,
        items: [planItem('bad', { acceptanceCriteria: [] })],
      })
      assert.equal(last.ok, false)
      assert.equal(last.planRejections, attempt)
    }
    assert.equal(last.retryable, false)
    assert.equal(last.runState, 'failed')
    let view = await context.engine.bootstrap()
    assert.equal(view.snapshot.runs[planRunId].error.code, 'plan_revisions_exhausted')

    const retried = await context.engine.submitCommand({
      type: 'plan.retry',
      operationId: 'op_plan_retry',
      expectedRevision: view.revision,
      payload: { objectiveId },
    })
    const newRunId = retried.data.planRunId
    assert.match(newRunId, /^planRun_/)
    view = await context.engine.bootstrap()
    const newRun = view.snapshot.runs[newRunId]
    assert.equal(newRun.kind, 'plan')
    assert.equal(newRun.attemptNo, 2)
    assert.equal(newRun.seatId, 'seat_coord')
    assert.equal(newRun.state, 'queued')
    assert.equal(view.outbox.some(entry => entry.payload?.runId === newRunId), true)
  } finally {
    await context.engine.close()
  }
})
