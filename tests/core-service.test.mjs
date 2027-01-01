import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CoreService,
  CORE_DOMAIN_NAME,
  CORE_TABLE_NAME,
} from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

test('CoreService bootstraps a project and exposes the owner command/query flow', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_test',
    projectName: 'Test project',
    rootPath: '/tmp/project',
  })
  await engine.open()
  assert.equal(storageDomain.opened.length, 1)
  assert.equal(storageDomain.opened[0].name, CORE_DOMAIN_NAME)
  assert.ok(storageDomain.opened[0].tables[CORE_TABLE_NAME])

  let view = await engine.bootstrap()
  assert.equal(view.project.id, 'project_test')
  assert.equal(view.project.name, 'Test project')
  assert.equal(view.revision, 1)
  assert.equal(view.lastSeq, 1)
  assert.deepEqual(view.outbox, [])
  assert.equal(view.snapshot.project.id, 'project_test')

  const session = await sessions.createSession({ cwd: '/tmp/project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_objective',
    expectedRevision: view.revision,
    payload: { title: 'Goal', brief: '', risk: 'low' },
  })
  assert.equal(objective.replayed, false)
  assert.equal(objective.revision, 2)
  assert.match(objective.data.objectiveId, /^objective_/)

  const seat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_seat',
    expectedRevision: objective.revision,
    payload: {
      sessionId: session.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    },
  })
  assert.match(seat.data.seatId, /^seat_/)

  const policy = await engine.submitCommand({
    type: 'policy.update',
    operationId: 'op_policy_manual',
    expectedRevision: seat.revision,
    payload: { assignment: { mode: 'manual' } },
  })
  assert.equal(policy.data.assignmentMode, 'manual')

  const workItem = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_item',
    expectedRevision: policy.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Item',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'backend',
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  assert.match(workItem.data.workItemId, /^workItem_/)

  const assignment = await engine.submitCommand({
    type: 'workItem.assign',
    operationId: 'op_assign',
    expectedRevision: workItem.revision,
    payload: { id: workItem.data.workItemId, seatId: seat.data.seatId },
  })
  assert.match(assignment.data.runId, /^run_/)

  view = await engine.bootstrap()
  assert.equal(view.revision, assignment.revision)
  assert.equal(view.snapshot.workItems[workItem.data.workItemId].state, 'assigned')
  assert.equal(view.snapshot.runs[assignment.data.runId].state, 'queued')
  assert.equal(view.outbox.length, 1)
  assert.equal(view.outbox[0].kind, 'run.deliver')

  const listed = await engine.listSessions()
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].sessionId, session.sessionId)

  await assert.rejects(
    () => engine.submitCommand({
      type: 'run.report',
      operationId: 'op_forbidden',
      expectedRevision: view.revision,
      payload: {
        runId: assignment.data.runId,
        report: {
          status: 'done',
          summary: 'x',
          artifacts: [{ path: 'evidence.txt' }],
          checks: [{ name: 'acceptance', status: 'pass' }],
          idempotencyKey: 'r',
        },
      },
    }),
    error => error instanceof Error && error.code === 'not_owner_command',
  )
  await assert.rejects(
    () => engine.submitCommand({
      type: 'objective.create',
      operationId: 'op_no_revision',
      payload: { title: 'No revision' },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitAgentCommand('session_agent', {
      type: 'exception.resolve',
      operationId: 'op_agent_exception',
      payload: { id: 'missing', decision: 'retry' },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitInternal({
      type: 'exception.resolve',
      operationId: 'op_internal_exception',
      payload: { id: 'missing', decision: 'retry' },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitTimer({
      type: 'exception.resolve',
      operationId: 'op_timer_exception',
      payload: { id: 'missing', decision: 'retry' },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitCommand({
      type: 'exception.resolve',
      operationId: 'op_owner_missing_exception',
      expectedRevision: view.revision,
      payload: { id: 'missing', decision: 'retry' },
    }),
    error => error instanceof Error && error.code === 'not_found',
  )

  const unchanged = await engine.bootstrap()
  assert.equal(unchanged.revision, view.revision)
  assert.equal(unchanged.snapshot.objectives[objective.data.objectiveId].title, 'Goal')

  await engine.open()
  assert.equal(storageDomain.opened.length, 1)
  await engine.close()
  assert.equal(storageDomain.closed, 1)
})

test('CoreService accepts valid plans and rejects invalid plans without advancing revision', async () => {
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
  const session = await sessions.createSession({ cwd: '/tmp/plan-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_plan_objective',
    expectedRevision: view.revision,
    payload: { title: 'Plan goal', brief: '', risk: 'low' },
  })
  const seat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_plan_seat',
    expectedRevision: objective.revision,
    payload: { sessionId: session.sessionId, label: 'Executor', roles: ['backend'], capacity: { maxRuns: 1 } },
  })

  const invalidPlan = {
    type: 'plan.submit',
    operationId: 'op_plan_submit',
    expectedRevision: seat.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      items: [
        {
          key: 'api',
          title: 'Build API',
          brief: '',
          acceptanceCriteria: ['endpoint works'],
          requiredRole: 'missing-role',
          dependencies: [],
          risk: 'medium',
        },
        {
          key: 'ui',
          title: 'Build UI',
          brief: '',
          acceptanceCriteria: ['screen works'],
          requiredRole: 'backend',
          dependencies: ['missing-dependency'],
          risk: 'low',
        },
      ],
    },
  }
  await assert.rejects(
    () => engine.submitCommand(invalidPlan),
    error => {
      assert.equal(error.code, 'invalid_plan')
      assert.ok(error.details.issues.some(issue => issue.code === 'role_not_found' && issue.path === 'items[0].requiredRole'))
      assert.ok(error.details.issues.some(issue => issue.code === 'unknown_dependency' && issue.path === 'items[1].dependencies[0]'))
      return true
    },
  )
  view = await engine.bootstrap()
  assert.equal(view.revision, seat.revision)
  assert.equal(view.lastSeq, seat.lastSeq)
  assert.deepEqual(view.snapshot.plans, {})
  assert.equal(Object.keys(view.snapshot.workItems).length, 0)

  invalidPlan.expectedRevision = view.revision
  invalidPlan.payload.items[0].requiredRole = 'backend'
  invalidPlan.payload.items[1].dependencies = ['api']
  const accepted = await engine.submitCommand(invalidPlan)
  assert.equal(accepted.replayed, false)
  assert.match(accepted.data.planId, /^plan_/)
  assert.deepEqual(accepted.data.items.map(item => item.key), ['api', 'ui'])
  assert.equal(accepted.data.autoAssignments.length, 1)
  assert.equal(accepted.data.autoAssignments[0].workItemId, accepted.data.items[0].workItemId)
  assert.equal(accepted.data.autoAssignments[0].seatId, seat.data.seatId)
  assert.match(accepted.data.autoAssignments[0].runId, /^run_/)
  view = await engine.bootstrap()
  assert.equal(view.revision, accepted.revision)
  assert.equal(view.snapshot.plans[accepted.data.planId].state, 'accepted')
  assert.deepEqual(view.snapshot.plans[accepted.data.planId].items, accepted.data.items)
  assert.equal(view.snapshot.workItems[accepted.data.items[0].workItemId].state, 'assigned')
  assert.equal(view.snapshot.workItems[accepted.data.items[0].workItemId].assigneeSeatId, seat.data.seatId)
  assert.equal(view.snapshot.workItems[accepted.data.items[1].workItemId].state, 'open')
  assert.equal(view.outbox.length, 1)
  assert.equal(view.snapshot.runs[accepted.data.autoAssignments[0].runId].state, 'queued')
  assert.deepEqual(
    view.snapshot.workItems[accepted.data.items[1].workItemId].dependencies,
    [accepted.data.items[0].workItemId],
  )

  const replayed = await engine.submitCommand(invalidPlan)
  assert.equal(replayed.replayed, true)
  assert.deepEqual(replayed.data, accepted.data)
  const afterReplay = await engine.bootstrap()
  assert.equal(afterReplay.revision, accepted.revision)
  assert.equal(Object.keys(afterReplay.snapshot.plans).length, 1)
  assert.equal(Object.keys(afterReplay.snapshot.workItems).length, 2)
  await engine.close()
})

test('CoreService exposes role catalog and seat updates and automatically dispatches eligible work', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_roles',
    projectName: 'Role project',
    rootPath: '/tmp/role-project',
  })
  await engine.open()

  let view = await engine.bootstrap()
  const session = await sessions.createSession({ cwd: '/tmp/role-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_role_objective',
    expectedRevision: view.revision,
    payload: { title: 'Role goal', brief: '', risk: 'low' },
  })
  const roles = structuredClone(view.project.roleCatalog)
  roles.push({ id: 'builder', capabilities: ['execute', 'build'] })
  const catalog = await engine.submitCommand({
    type: 'project.update',
    operationId: 'op_role_catalog',
    expectedRevision: objective.revision,
    payload: { roles },
  })
  assert.equal(catalog.replayed, false)
  view = await engine.bootstrap()
  assert.equal(view.project.roleCatalog.some(role => role.id === 'builder'), true)
  assert.equal(view.project.roleCatalog.find(role => role.id === 'builder').capabilities.includes('build'), true)

  const seat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_role_seat',
    expectedRevision: view.revision,
    payload: {
      seatId: 'seat_builder',
      sessionId: session.sessionId,
      label: 'Builder',
      roles: ['builder'],
      capacity: { maxRuns: 1 },
    },
  })
  assert.equal(seat.data.seatId, 'seat_builder')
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
  const first = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_role_item_1',
    expectedRevision: seat.revision,
    payload: { ...baseItem, title: 'First' },
  })
  assert.equal(first.data.autoAssignments.length, 1)
  assert.equal(first.data.autoAssignments[0].seatId, 'seat_builder')
  assert.equal(first.data.autoAssignments[0].workItemId, first.data.workItemId)

  const second = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_role_item_2',
    expectedRevision: first.revision,
    payload: { ...baseItem, title: 'Second' },
  })
  assert.equal(second.data.autoAssignments, undefined)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.workItems[second.data.workItemId].state, 'ready')

  const capacity = await engine.submitCommand({
    type: 'seat.roles',
    operationId: 'op_role_capacity',
    expectedRevision: second.revision,
    payload: { seatId: 'seat_builder', capacity: { maxRuns: 2 } },
  })
  assert.equal(capacity.data.autoAssignments.length, 1)
  assert.equal(capacity.data.autoAssignments[0].workItemId, second.data.workItemId)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.seats.seat_builder.capacity.maxRuns, 2)
  assert.equal(view.snapshot.workItems[second.data.workItemId].state, 'assigned')
  assert.equal(view.outbox.length, 2)
  await engine.close()
})

test('owner-only policy, pause and resume commands reject agent, outbox and timer callers', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m21_owner',
    projectName: 'M2-1 owner project',
    rootPath: '/tmp/m21-owner',
  })
  await engine.open()
  const view = await engine.bootstrap()
  for (const type of ['project.pause', 'project.resume', 'policy.update']) {
    await assert.rejects(
      () => engine.submitAgentCommand('session_agent', {
        type,
        operationId: 'agent_' + type,
        payload: {},
      }),
      error => error instanceof Error && error.code === 'invalid_command',
    )
    await assert.rejects(
      () => engine.submitInternal({
        type,
        operationId: 'internal_' + type,
        payload: {},
      }),
      error => error instanceof Error && error.code === 'invalid_command',
    )
    await assert.rejects(
      () => engine.submitTimer({
        type,
        operationId: 'timer_' + type,
        payload: {},
      }),
      error => error instanceof Error && error.code === 'invalid_command',
    )
  }

  const policy = await engine.submitCommand({
    type: 'policy.update',
    operationId: 'owner_policy_m21',
    expectedRevision: view.revision,
    payload: { review: { maxCycles: 1 }, retry: { maxAttempts: 1 }, gates: { executionRisks: [] } },
  })
  assert.equal(policy.replayed, false)
  assert.equal(policy.data.assignmentMode, null)
  let current = await engine.bootstrap()
  assert.equal(current.snapshot.policy.review.maxCycles, 1)
  assert.equal(current.snapshot.policy.retry.maxAttempts, 1)
  assert.deepEqual(current.snapshot.policy.gates.executionRisks, [])

  const paused = await engine.submitCommand({
    type: 'project.pause',
    operationId: 'owner_pause_m21',
    expectedRevision: current.revision,
    payload: { reason: 'owner maintenance' },
  })
  assert.equal(paused.data.reason, 'owner maintenance')
  current = await engine.bootstrap()
  assert.equal(current.snapshot.project.schedule, 'paused')

  const resumed = await engine.submitCommand({
    type: 'project.resume',
    operationId: 'owner_resume_m21',
    expectedRevision: current.revision,
    payload: { reason: 'done' },
  })
  assert.equal(resumed.data.reason, 'done')
  current = await engine.bootstrap()
  assert.equal(current.snapshot.project.schedule, 'running')
  await engine.close()
})

test('budget sampling is internal-only and bootstrap exposes derived budget status', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m22_channel',
    projectName: 'M2-2 channel project',
    rootPath: '/tmp/m22-channel',
  })
  await engine.open()
  const view = await engine.bootstrap()
  assert.equal(typeof view.budget.day, 'string')
  assert.equal(view.budget.exhausted, false)
  assert.equal(view.budget.usage.project.tokens, 0)

  await assert.rejects(
    () => engine.submitCommand({
      type: 'budget.sample',
      operationId: 'owner_budget_sample',
      expectedRevision: view.revision,
      payload: { samples: [] },
    }),
    error => error instanceof Error && error.code === 'not_owner_command',
  )
  await assert.rejects(
    () => engine.submitInternal({
      type: 'budget.sample',
      operationId: 'outbox_budget_sample',
      payload: { samples: [] },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitTimer({
      type: 'budget.sample',
      operationId: 'timer_budget_sample',
      payload: { samples: [] },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.submitAgentCommand('session_agent', {
      type: 'budget.sample',
      operationId: 'agent_budget_sample',
      payload: { samples: [] },
    }),
    error => error instanceof Error && error.code === 'invalid_command',
  )

  const sampled = await engine.submitBudget({
    type: 'budget.sample',
    operationId: 'internal_budget_sample',
    payload: { samples: [] },
  })
  assert.equal(sampled.replayed, false)
  const current = await engine.bootstrap()
  assert.equal(current.budget.day, view.budget.day)
  await engine.close()
})

test('CoreService edits owner work item dependencies and rejects dependency cycles', async () => {
  const storageDomain = new FakeStorageDomain()
  const engine = new CoreService({
    storageDomain,
    sessions: new FakeSessionAdapter(),
    projectId: 'project_dependency_ui',
    projectName: 'Dependency UI project',
    rootPath: '/tmp/dependency-ui',
  })
  await engine.open()
  try {
    const initial = await engine.bootstrap()
    const objective = await engine.submitCommand({
      type: 'objective.create',
      operationId: 'op_dep_objective',
      expectedRevision: initial.revision,
      payload: { title: 'Dependency edit goal', brief: '', risk: 'low' },
    })
    const itemPayload = {
      objectiveId: objective.data.objectiveId,
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: null,
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }
    const a = await engine.submitCommand({
      type: 'workItem.create',
      operationId: 'op_dep_item_a',
      expectedRevision: objective.revision,
      payload: { ...itemPayload, title: 'Dependency A' },
    })
    const b = await engine.submitCommand({
      type: 'workItem.create',
      operationId: 'op_dep_item_b',
      expectedRevision: a.revision,
      payload: { ...itemPayload, title: 'Dependency B', dependencies: [a.data.workItemId] },
    })
    const c = await engine.submitCommand({
      type: 'workItem.create',
      operationId: 'op_dep_item_c',
      expectedRevision: b.revision,
      payload: { ...itemPayload, title: 'Dependency C' },
    })
    let view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[b.data.workItemId].state, 'open')
    await assert.rejects(
      () => engine.submitCommand({
        type: 'workItem.dependencies',
        operationId: 'op_dep_cycle',
        expectedRevision: c.revision,
        payload: {
          id: a.data.workItemId,
          dependencies: [b.data.workItemId],
        },
      }),
      error => error.code === 'dependency_cycle',
    )

    const updated = await engine.submitCommand({
      type: 'workItem.dependencies',
      operationId: 'op_dep_update',
      expectedRevision: c.revision,
      payload: {
        id: b.data.workItemId,
        dependencies: [c.data.workItemId],
      },
    })
    assert.equal(updated.data.workItemId, b.data.workItemId)
    assert.deepEqual(updated.data.dependencies, [c.data.workItemId])
    view = await engine.bootstrap()
    assert.deepEqual(view.snapshot.workItems[b.data.workItemId].dependencies, [c.data.workItemId])
    assert.equal(view.snapshot.workItems[b.data.workItemId].state, 'open')
    assert.equal(view.snapshot.workItems[b.data.workItemId].waitingOn.kind, 'dependency')

    const cleared = await engine.submitCommand({
      type: 'workItem.dependencies',
      operationId: 'op_dep_clear',
      expectedRevision: updated.revision,
      payload: { id: b.data.workItemId, dependencies: [] },
    })
    view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[b.data.workItemId].state, 'ready')
    assert.equal(view.snapshot.workItems[b.data.workItemId].waitingOn.kind, 'assignment')

    view = await engine.bootstrap()
    assert.deepEqual(view.snapshot.workItems[a.data.workItemId].dependencies, [])
  } finally {
    await engine.close()
  }
})
