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

  const workItem = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_item',
    expectedRevision: seat.revision,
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
      payload: { runId: assignment.data.runId, report: { status: 'done', summary: 'x', artifacts: [], idempotencyKey: 'r' } },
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

  const unchanged = await engine.bootstrap()
  assert.equal(unchanged.revision, view.revision)
  assert.equal(unchanged.snapshot.objectives[objective.data.objectiveId].title, 'Goal')

  await engine.open()
  assert.equal(storageDomain.opened.length, 1)
  await engine.close()
  assert.equal(storageDomain.closed, 1)
})
