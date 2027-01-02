import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

const REPORT = {
  status: 'done',
  summary: 'implemented the item',
  artifacts: [{ path: 'src/a.js', description: 'implementation' }],
  checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
}

async function seed({ capacity = 1 } = {}) {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_agent',
    projectName: 'Agent project',
    rootPath: '/tmp/agent-project',
  })
  await engine.open()
  const view = await engine.bootstrap()
  const session = await sessions.createSession({ cwd: '/tmp/agent-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_agent_objective',
    expectedRevision: view.revision,
    payload: { title: 'Agent goal', brief: '', risk: 'low' },
  })
  const seat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_agent_seat',
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: session.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: capacity },
    },
  })
  const policy = await engine.submitCommand({
    type: 'policy.update',
    operationId: 'op_agent_manual',
    expectedRevision: seat.revision,
    payload: { assignment: { mode: 'manual' } },
  })
  const item = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_agent_item',
    expectedRevision: policy.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Deliverable item',
      brief: 'Work brief',
      acceptanceCriteria: ['acceptance evidence'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      phase: 'build',
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  const assignment = await engine.submitCommand({
    type: 'workItem.assign',
    operationId: 'op_agent_assign',
    expectedRevision: item.revision,
    payload: { id: item.data.workItemId, seatId: 'seat_exec' },
  })
  const runId = assignment.data.runId
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'seed-dispatch:' + runId,
    payload: { runId },
  })
  await engine.submitInternal({
    type: 'run.delivered',
    operationId: 'seed-delivered:' + runId,
    payload: {
      runId,
      deliveryId: 'effect_deliver_' + runId,
      messageId: 'message_' + runId,
      receiptSeq: 1,
    },
  })
  return {
    engine,
    sessions,
    session,
    objective,
    seat,
    item,
    runId,
  }
}

function validReport(runId, overrides = {}) {
  return { runId, ...REPORT, ...overrides }
}

test('matrix_work list/read resolve the bound seat and keep runs private to that seat', async () => {
  const context = await seed({ capacity: 2 })
  const { engine, sessions, session, runId } = context
  try {
    const list = await engine.agentWorkList(session.sessionId)
    assert.equal(list.seat.id, 'seat_exec')
    assert.equal(list.runs.length, 1)
    assert.equal(list.runs[0].runId, runId)
    assert.equal(list.runs[0].phase, 'build')
    assert.equal(list.runs[0].canReport, true)
    assert.equal(list.runs[0].reportStatus, null)

    const read = await engine.agentWorkRead(session.sessionId, runId)
    assert.equal(read.seat.id, 'seat_exec')
    assert.equal(read.workOrder.runId, runId)
    assert.equal(read.workOrder.kind, 'execute')
    assert.equal(read.workOrder.expectedToolProtocol, 'matrix_work')
    assert.deepEqual(read.workOrder.acceptanceCriteria, ['acceptance evidence'])
    assert.equal(read.workOrder.brief, 'Work brief')
    assert.equal(read.workOrder.requiredRole, 'backend')
    assert.equal(read.workOrder.phase, 'build')
    assert.equal(read.run.state, 'delivered')
    assert.equal(read.run.messageId, 'message_' + runId)
    assert.equal(read.report, null)
    assert.equal(read.workItem.title, 'Deliverable item')
    assert.equal(read.workItem.phase, 'build')

    await assert.rejects(
      () => engine.agentWorkList('session_unbound'),
      error => error.code === 'seat_not_bound',
    )
    await assert.rejects(
      () => engine.agentWorkRead('session_unbound', runId),
      error => error.code === 'seat_not_bound',
    )

    const otherSession = await sessions.createSession({ cwd: '/tmp/agent-project', agentPreset: 'standard' })
    const view = await engine.bootstrap()
    await engine.submitCommand({
      type: 'seat.bind',
      operationId: 'op_agent_other_seat',
      expectedRevision: view.revision,
      payload: {
        seatId: 'seat_other',
        sessionId: otherSession.sessionId,
        label: 'Other',
        roles: ['backend'],
        capacity: { maxRuns: 1 },
      },
    })
    const otherList = await engine.agentWorkList(otherSession.sessionId)
    assert.equal(otherList.seat.id, 'seat_other')
    assert.equal(otherList.runs.length, 0)
    await assert.rejects(
      () => engine.agentWorkRead(otherSession.sessionId, runId),
      error => error.code === 'not_your_run',
    )
    await assert.rejects(
      () => engine.agentWorkReport(otherSession.sessionId, validReport(runId)),
      error => error.code === 'not_your_run',
    )
  } finally {
    await engine.close()
  }
})

test('matrix_work report validates first, activates a delivered run and replays the original receipt', async () => {
  const context = await seed()
  const { engine, session, item, runId } = context
  try {
    await assert.rejects(
      () => engine.agentWorkReport(session.sessionId, validReport(runId, { artifacts: [] })),
      error => error.code === 'report_artifacts_required',
    )
    await assert.rejects(
      () => engine.agentWorkReport(session.sessionId, validReport(runId, { checks: [] })),
      error => error.code === 'report_checks_required',
    )
    await assert.rejects(
      () => engine.agentWorkReport(session.sessionId, {
        runId,
        status: 'blocked',
        summary: 'missing input',
      }),
      error => error.code === 'report_blocked_reason_required',
    )
    let view = await engine.bootstrap()
    assert.equal(view.snapshot.runs[runId].state, 'delivered')
    assert.equal(view.snapshot.workItems[item.data.workItemId].state, 'assigned')
    assert.equal(view.snapshot.reports[runId], undefined)

    const result = await engine.agentWorkReport(session.sessionId, validReport(runId))
    assert.equal(result.replayed, false)
    assert.equal(result.runState, 'settled')
    assert.equal(result.workItemState, 'review')
    assert.equal(result.report.status, 'done')
    assert.equal(result.report.summary, 'implemented the item')
    assert.deepEqual(result.report.artifacts, [{ path: 'src/a.js', description: 'implementation' }])
    assert.deepEqual(result.report.checks, [
      { name: 'tests', status: 'pass', detail: 'pnpm test' },
    ])
    assert.equal(result.report.idempotencyKey, 'matrix_work:report:' + runId)

    view = await engine.bootstrap()
    assert.equal(view.snapshot.runs[runId].state, 'settled')
    assert.equal(view.snapshot.workItems[item.data.workItemId].state, 'review')
    const deliverEvents = engine.actor.current().events
      .filter(event => (
        event.payload.runId === runId
        && (event.type === 'run.activated' || event.type === 'run.reported' || event.type === 'run.settled')
      ))
    assert.deepEqual(deliverEvents.map(event => event.actor), [
      { kind: 'agent', id: session.sessionId },
      { kind: 'agent', id: session.sessionId },
      { kind: 'agent', id: session.sessionId },
    ])

    const replay = await engine.agentWorkReport(session.sessionId, validReport(runId, {
      summary: 'a different summary must not replace the stored report',
    }))
    assert.equal(replay.replayed, true)
    assert.equal(replay.runState, 'settled')
    assert.equal(replay.report.summary, 'implemented the item')
    assert.deepEqual(replay.report.checks, [
      { name: 'tests', status: 'pass', detail: 'pnpm test' },
    ])
  } finally {
    await engine.close()
  }
})

test('matrix_work report supports blocked work with a required reason', async () => {
  const context = await seed()
  const { engine, session, item, runId } = context
  try {
    const result = await engine.agentWorkReport(session.sessionId, {
      runId,
      status: 'blocked',
      summary: 'waiting for credentials',
      blockedReason: 'missing API key',
      artifacts: [{ path: 'notes/blocker.md' }],
      checks: [{ name: 'credentials', status: 'skipped', detail: 'not available' }],
    })
    assert.equal(result.replayed, false)
    assert.equal(result.runState, 'settled')
    assert.equal(result.workItemState, 'blocked')
    assert.equal(result.report.status, 'blocked')
    assert.equal(result.report.blockedReason, 'missing API key')
    assert.deepEqual(result.report.checks, [
      { name: 'credentials', status: 'skipped', detail: 'not available' },
    ])

    const view = await engine.bootstrap()
    const workItem = view.snapshot.workItems[item.data.workItemId]
    assert.equal(workItem.state, 'blocked')
    assert.deepEqual(workItem.waitingOn, {
      kind: 'input',
      reason: 'missing API key',
      refId: runId,
    })
    assert.equal(view.snapshot.runs[runId].state, 'settled')

    const replay = await engine.agentWorkReport(session.sessionId, {
      runId,
      status: 'done',
      summary: 'later',
      artifacts: [{ path: 'src/a.js' }],
      checks: [{ name: 'tests', status: 'pass' }],
    })
    assert.equal(replay.replayed, true)
    assert.equal(replay.report.status, 'blocked')
  } finally {
    await engine.close()
  }
})

test('concurrent matrix_work reports serialize to one stored report and one replayed receipt', async () => {
  const context = await seed()
  const { engine, session, runId } = context
  try {
    const [left, right] = await Promise.all([
      engine.agentWorkReport(session.sessionId, validReport(runId, { summary: 'first writer' })),
      engine.agentWorkReport(session.sessionId, validReport(runId, { summary: 'second writer' })),
    ])
    const first = left.replayed ? right : left
    const second = left.replayed ? left : right
    assert.equal(first.replayed, false)
    assert.equal(second.replayed, true)
    assert.equal(first.report.summary, 'first writer')
    assert.equal(second.report.summary, 'first writer')
    const view = await engine.bootstrap()
    assert.equal(view.snapshot.reports[runId].summary, 'first writer')
    assert.equal(view.snapshot.runs[runId].state, 'settled')
  } finally {
    await engine.close()
  }
})

test('CoreService notifies seat change listeners only for seat bindings and role updates', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_listener',
    projectName: 'Listener project',
    rootPath: '/tmp/listener-project',
  })
  await engine.open()
  try {
    const view = await engine.bootstrap()
    const session = await sessions.createSession({ cwd: '/tmp/listener-project', agentPreset: 'standard' })
    let notifications = 0
    const off = engine.onSeatChange(() => {
      notifications += 1
    })
    const objective = await engine.submitCommand({
      type: 'objective.create',
      operationId: 'op_listener_objective',
      expectedRevision: view.revision,
      payload: { title: 'Listener goal', brief: '', risk: 'low' },
    })
    assert.equal(notifications, 0)
    const seat = await engine.submitCommand({
      type: 'seat.bind',
      operationId: 'op_listener_seat',
      expectedRevision: objective.revision,
      payload: {
        seatId: 'seat_exec',
        sessionId: session.sessionId,
        label: 'Executor',
        roles: ['backend'],
        capacity: { maxRuns: 1 },
      },
    })
    assert.equal(notifications, 1)
    const policy = await engine.submitCommand({
      type: 'policy.update',
      operationId: 'op_listener_manual',
      expectedRevision: seat.revision,
      payload: { assignment: { mode: 'manual' } },
    })
    assert.equal(notifications, 1)
    await engine.submitCommand({
      type: 'seat.roles',
      operationId: 'op_listener_roles',
      expectedRevision: policy.revision,
      payload: { seatId: 'seat_exec', capacity: { maxRuns: 2 } },
    })
    assert.equal(notifications, 2)
    off()
    const current = await engine.bootstrap()
    await engine.submitCommand({
      type: 'seat.roles',
      operationId: 'op_listener_roles_after_off',
      expectedRevision: current.revision,
      payload: { seatId: 'seat_exec', capacity: { maxRuns: 1 } },
    })
    assert.equal(notifications, 2)
  } finally {
    await engine.close()
  }
})

test('claim mode lists eligible ready work and validates seat, project capacity, pause and role permissions', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_claim',
    projectName: 'Claim project',
    rootPath: '/tmp/claim-project',
  })
  await engine.open()
  let opNo = 0
  async function command(type, payload) {
    opNo += 1
    const view = await engine.bootstrap()
    return engine.submitCommand({
      type,
      operationId: 'op_claim_' + opNo,
      expectedRevision: view.revision,
      payload,
    })
  }
  try {
    const session = await sessions.createSession({ cwd: '/tmp/claim-project', agentPreset: 'standard' })
    const otherSession = await sessions.createSession({ cwd: '/tmp/claim-project', agentPreset: 'standard' })
    const frontendSession = await sessions.createSession({ cwd: '/tmp/claim-project', agentPreset: 'standard' })
    const objective = await command('objective.create', {
      title: 'Claim goal',
      brief: '',
      risk: 'low',
    })
    await command('seat.bind', {
      seatId: 'seat_exec',
      sessionId: session.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    })
    await command('seat.bind', {
      seatId: 'seat_other',
      sessionId: otherSession.sessionId,
      label: 'Other Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    })
    await command('seat.bind', {
      seatId: 'seat_frontend',
      sessionId: frontendSession.sessionId,
      label: 'Frontend',
      roles: ['frontend'],
      capacity: { maxRuns: 1 },
    })
    await command('policy.update', {
      assignment: { mode: 'claim', claimTimeoutMs: 60_000 },
    })
    const itemIds = []
    for (const title of ['Claim A', 'Claim B', 'Claim C']) {
      const item = await command('workItem.create', {
        objectiveId: objective.data.objectiveId,
        title,
        brief: '',
        acceptanceCriteria: [title],
        requiredRole: 'backend',
        requiredCapabilities: [],
        dependencies: [],
        risk: 'medium',
        requiresApproval: false,
      })
      itemIds.push(item.data.workItemId)
    }
    let view = await engine.bootstrap()
    assert.equal(Object.keys(view.snapshot.runs).length, 0)
    const listBefore = await engine.agentWorkList(session.sessionId)
    assert.equal(listBefore.assignmentMode, 'claim')
    assert.deepEqual(
      listBefore.available.map(item => item.workItemId).sort(),
      [...itemIds].sort(),
    )
    assert.equal(listBefore.runs.length, 0)
    assert.deepEqual((await engine.agentWorkList(frontendSession.sessionId)).available, [])

    await command('project.pause', { reason: 'claim pause check' })
    assert.deepEqual((await engine.agentWorkList(session.sessionId)).available, [])
    await assert.rejects(
      () => engine.agentWorkClaim(session.sessionId, itemIds[0]),
      error => error.code === 'invalid_transition',
    )
    await command('project.resume', {})

    const claimedA = await engine.agentWorkClaim(session.sessionId, itemIds[0])
    assert.equal(claimedA.claimed, true)
    assert.equal(claimedA.workItemId, itemIds[0])
    assert.equal(claimedA.seat.id, 'seat_exec')
    assert.equal(claimedA.runState, 'queued')
    assert.equal(typeof claimedA.claimExpiresAt, 'string')
    view = await engine.bootstrap()
    const runA = view.snapshot.runs[claimedA.runId]
    assert.equal(runA.state, 'queued')
    assert.equal(typeof runA.claimedAt, 'string')
    assert.equal(
      Date.parse(runA.claimExpiresAt) - Date.parse(runA.claimedAt),
      60_000,
    )
    assert.equal(view.snapshot.workItems[itemIds[0]].state, 'assigned')
    assert.equal(view.snapshot.seats.seat_exec.sessionWorkItemId, itemIds[0])
    assert.deepEqual((await engine.agentWorkList(session.sessionId)).available, [])
    await assert.rejects(
      () => engine.agentWorkClaim(otherSession.sessionId, itemIds[0]),
      error => error.code === 'invalid_transition',
    )
    await assert.rejects(
      () => engine.agentWorkClaim(session.sessionId, itemIds[1]),
      error => error.code === 'capacity_exceeded',
    )

    await command('seat.roles', { seatId: 'seat_exec', capacity: { maxRuns: 3 } })
    await command('policy.update', { budgets: { project: { maxConcurrentRuns: 2 } } })
    const claimedB = await engine.agentWorkClaim(session.sessionId, itemIds[1])
    assert.equal(claimedB.runState, 'queued')
    await assert.rejects(
      () => engine.agentWorkClaim(session.sessionId, itemIds[2]),
      error => error.code === 'capacity_exceeded',
    )
    await assert.rejects(
      () => engine.agentWorkClaim(otherSession.sessionId, itemIds[2]),
      error => error.code === 'capacity_exceeded',
    )
    await assert.rejects(
      () => engine.agentWorkClaim(frontendSession.sessionId, itemIds[2]),
      error => error.code === 'capability_mismatch',
    )
    const claimedEvents = engine.actor.current().events
      .filter(event => event.type === 'workItem.claimed')
    assert.equal(claimedEvents.length, 2)
    assert.deepEqual(claimedEvents.map(event => event.actor), [
      { kind: 'agent', id: session.sessionId },
      { kind: 'agent', id: session.sessionId },
    ])
    assert.ok(claimedEvents.every(event => event.payload.seatId === 'seat_exec'))
  } finally {
    await engine.close()
  }
})
