import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitStore, recoverProjectAggregate } from '../host/infra/commit-store.js'
import {
  createEmptyRetentionSummary,
  safeCompactionBase,
} from '../host/infra/retention.js'
import { CoreService } from '../host/core-service.js'
import { FakeKvTable, FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

const PROJECT_ID = 'project_retention'
const T0 = '2026-02-01T00:00:00.000Z'
let eventCounter = 0

class MemoryStorage {
  constructor() {
    this.value = undefined
    this.writes = 0
  }

  async read() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  async write(_key, value) {
    this.writes += 1
    this.value = structuredClone(value)
  }

  peek() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  replaceRaw(value) {
    this.value = structuredClone(value)
  }
}

class PersistentStorageDomain {
  constructor() {
    this.units = new Map()
    this.opened = 0
  }

  async open(spec) {
    this.opened += 1
    let tables = this.units.get(spec.name)
    if (tables === undefined) {
      tables = new Map()
      this.units.set(spec.name, tables)
    }
    for (const tableName of Object.keys(spec.tables ?? {})) {
      if (!tables.has(tableName)) tables.set(tableName, new FakeKvTable())
    }
    return {
      name: spec.name,
      table(name) {
        const table = tables.get(name)
        if (table === undefined) throw new Error('table 不存在：' + name)
        return table
      },
      close: async () => {},
    }
  }
}

function event(seq, type, payload, at = T0, id = undefined) {
  eventCounter += 1
  return {
    id: id ?? ('evt_ret_' + eventCounter),
    projectId: PROJECT_ID,
    seq,
    type,
    payload,
    actor: { kind: 'owner', id: 'owner' },
    at,
  }
}

function projectEvent(seq = 1, at = T0) {
  return event(seq, 'project.created', { id: PROJECT_ID, name: 'Retention project', rootPath: '/tmp/retention' }, at, 'evt_ret_project')
}

function policyEvent(seq, retention, at = T0, id = undefined) {
  return event(seq, 'policy.updated', { retention }, at, id)
}

function objectiveEvent(seq, id, at = T0) {
  return event(seq, 'objective.created', { id, title: 'Goal ' + id, brief: '', risk: 'low' }, at)
}

function operation(operationId, eventIds, result = {}) {
  return {
    operationId,
    type: 'test.command',
    requestHash: 'hash_' + operationId,
    eventIds,
    result,
  }
}

function makeStore(storage, clock = { now: T0 }) {
  return new CommitStore({ storage, projectId: PROJECT_ID, now: () => clock.now })
}

async function send(engine, type, operationId, payload = {}) {
  const view = await engine.bootstrap()
  return engine.submitCommand({ type, operationId, expectedRevision: view.revision, payload })
}

test('policy retention defaults, validation and partial updates are backfilled for old events', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_policy_retention',
    projectName: 'Policy retention',
    rootPath: '/tmp/policy-retention',
  })
  await engine.open()
  let view = await engine.bootstrap()
  assert.deepEqual(view.snapshot.policy.retention, { eventMaxAgeDays: 30, eventMaxEvents: 20_000 })

  await send(engine, 'policy.update', 'op_ret_1', { retention: { eventMaxEvents: 123 } })
  view = await engine.bootstrap()
  assert.deepEqual(view.snapshot.policy.retention, { eventMaxAgeDays: 30, eventMaxEvents: 123 })

  await assert.rejects(
    () => send(engine, 'policy.update', 'op_ret_bad_days', { retention: { eventMaxAgeDays: -1 } }),
    error => error.code === 'invalid_payload',
  )
  await assert.rejects(
    () => send(engine, 'policy.update', 'op_ret_bad_events', { retention: { eventMaxEvents: 1_000_001 } }),
    error => error.code === 'invalid_payload',
  )
  await assert.rejects(
    () => send(engine, 'policy.update', 'op_ret_bad_key', { retention: { unknown: 1 } }),
    error => error.code === 'invalid_payload',
  )
})

test('automatic count retention compacts a safe operation boundary and recovers without losing state', async () => {
  const storage = new MemoryStorage()
  const clock = { now: T0 }
  const store = makeStore(storage, clock)
  await store.open()
  await store.commit({
    events: [projectEvent(1)],
    operations: [operation('op_project', ['evt_ret_project'])],
  })
  await store.commit({
    events: [policyEvent(2, { eventMaxEvents: 3, eventMaxAgeDays: 0 }, T0, 'evt_ret_policy')],
    operations: [operation('op_policy', ['evt_ret_policy'])],
  })
  const eventA = objectiveEvent(3, 'objective_a')
  await store.commit({
    events: [eventA],
    operations: [operation('op_a', [eventA.id])],
  })
  const eventB = objectiveEvent(4, 'objective_b')
  const committed = await store.commit({
    events: [eventB],
    operations: [operation('op_b', [eventB.id])],
  })
  const first = committed.aggregate
  assert.equal(first.baseSeq, 1)
  assert.equal(first.events.length, 3)
  assert.deepEqual(first.events.map(item => item.seq), [2, 3, 4])
  assert.equal(first.baseSnapshot.lastSeq, 1)
  assert.equal(first.baseSnapshot.project.id, PROJECT_ID)
  assert.match(first.baseSnapshotHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(first.compaction.droppedEvents, 1)
  assert.equal(first.compaction.trigger, 'auto')
  assert.equal(first.compaction.droppedByType['project.created'], 1)
  assert.equal(first.retentionSummary.compactions, 1)
  assert.equal(first.retentionSummary.compactedEvents, 1)
  assert.equal(Object.keys(first.snapshot.objectives).length, 2)

  const recovered = await makeStore(storage, clock).open()
  assert.equal(recovered.baseSeq, 1)
  assert.deepEqual(recovered.events.map(item => item.seq), [2, 3, 4])
  assert.deepEqual(Object.keys(recovered.snapshot.objectives).sort(), ['objective_a', 'objective_b'])
  assert.equal(recovered.snapshot.lastSeq, 4)

  const eventC = objectiveEvent(5, 'objective_c')
  const next = await makeStore(storage, clock).commit({
    events: [eventC],
    operations: [operation('op_c', [eventC.id])],
  })
  assert.equal(next.aggregate.baseSeq, 2)
  assert.deepEqual(next.aggregate.events.map(item => item.seq), [3, 4, 5])
  assert.equal(next.aggregate.compaction.trigger, 'auto')
  assert.equal(next.aggregate.retentionSummary.compactedEvents, 2)
  assert.deepEqual(Object.keys(next.aggregate.snapshot.objectives).sort(), ['objective_a', 'objective_b', 'objective_c'])

  const bad = storage.peek()
  const victim = bad.operations.find(item => item.lastSeq > bad.baseSeq)
  assert.ok(victim, 'expected a retained operation to falsify')
  victim.eventIds.push('evt_missing')
  assert.throws(
    () => recoverProjectAggregate(bad),
    error => error?.code === 'invalid_aggregate' && String(error.message).includes('Operation 引用的事件不存在'),
  )
})

test('age retention folds all expired events into a base snapshot and accepts new events after an empty log', async () => {
  const storage = new MemoryStorage()
  const clock = { now: T0 }
  const store = makeStore(storage, clock)
  await store.open()
  await store.commit({ events: [projectEvent(1)] })
  await store.commit({ events: [policyEvent(2, { eventMaxAgeDays: 1, eventMaxEvents: 0 })] })
  await store.commit({ events: [objectiveEvent(3, 'objective_old', '2026-02-01T00:30:00.000Z')] })
  const before = await store.rebuildReadModel({ now: '2026-02-01T01:00:00.000Z' })
  assert.equal(before.changed, false)

  clock.now = '2026-02-03T00:00:00.000Z'
  const compacted = await store.compact({ now: clock.now, trigger: 'owner' })
  assert.equal(compacted.compacted, true)
  assert.equal(compacted.droppedEvents, 3)
  assert.equal(compacted.retainedEvents, 0)
  assert.equal(compacted.baseSeq, 3)
  assert.deepEqual(compacted.triggers, ['age'])
  const current = store.current()
  assert.equal(current.baseSeq, 3)
  assert.equal(current.events.length, 0)
  assert.equal(current.baseSnapshot.lastSeq, 3)
  assert.deepEqual(current.baseSnapshot, current.snapshot)
  assert.equal(current.compaction.trigger, 'owner')
  assert.equal(current.compaction.policy.eventMaxAgeDays, 1)
  assert.equal(current.retentionSummary.compactions, 1)
  assert.equal(current.retentionSummary.compactedEvents, 3)

  const reopened = await makeStore(storage, clock).open()
  assert.equal(reopened.baseSeq, 3)
  assert.equal(reopened.events.length, 0)
  assert.equal(reopened.snapshot.lastSeq, 3)
  assert.equal(reopened.snapshot.objectives.objective_old.title, 'Goal objective_old')

  const appended = await makeStore(storage, clock).commit({
    events: [objectiveEvent(4, 'objective_new', '2026-02-03T00:00:00.000Z')],
  })
  assert.equal(appended.aggregate.baseSeq, 3)
  assert.deepEqual(appended.aggregate.events.map(item => item.seq), [4])
  assert.equal(appended.aggregate.snapshot.objectives.objective_new.title, 'Goal objective_new')
  const again = await makeStore(storage, clock).open()
  assert.equal(again.snapshot.lastSeq, 4)
  assert.equal(again.baseSeq, 3)
  assert.equal(again.events.length, 1)
})

test('safe compaction base never splits one command batch and legacy v1 aggregates migrate on recovery', async () => {
  const aggregate = {
    events: [1, 2, 3, 4, 5].map(seq => ({ id: 'evt_' + seq, seq })),
    operations: [{ eventIds: ['evt_2', 'evt_3'], lastSeq: 3 }],
  }
  assert.equal(safeCompactionBase(aggregate, 3), 3)
  assert.equal(safeCompactionBase(aggregate, 2), 1)
  assert.equal(safeCompactionBase(aggregate, 5), 5)
  assert.equal(safeCompactionBase(aggregate, 0), 0)

  const storage = new MemoryStorage()
  const clock = { now: T0 }
  const store = makeStore(storage, clock)
  await store.open()
  await store.commit({ events: [projectEvent(1), objectiveEvent(2, 'objective_legacy')] })
  const legacy = storage.peek()
  legacy.schemaVersion = 1
  delete legacy.baseSeq
  delete legacy.baseSnapshot
  delete legacy.baseSnapshotHash
  delete legacy.compaction
  delete legacy.retentionSummary
  delete legacy.readModel
  storage.replaceRaw(legacy)

  const recovered = recoverProjectAggregate(storage.peek())
  assert.equal(recovered.schemaVersion, 2)
  assert.equal(recovered.baseSeq, 0)
  assert.equal(recovered.baseSnapshot, null)
  assert.equal(recovered.snapshot.objectives.objective_legacy.title, 'Goal objective_legacy')
  assert.deepEqual(recovered.retentionSummary, createEmptyRetentionSummary())
  assert.equal(recovered.readModel, null)

  const upgraded = await makeStore(storage, clock)
  const opened = await upgraded.open()
  assert.equal(opened.snapshot.objectives.objective_legacy.title, 'Goal objective_legacy')
  const next = await upgraded.commit({ events: [objectiveEvent(3, 'objective_after_upgrade')] })
  assert.equal(next.aggregate.schemaVersion, 2)
  assert.equal(next.aggregate.events.length, 3)
})

test('read-model rebuild repairs a stale in-memory projection and records its digest', async () => {
  const storage = new MemoryStorage()
  const clock = { now: T0 }
  const store = makeStore(storage, clock)
  await store.open()
  await store.commit({ events: [projectEvent(1), objectiveEvent(2, 'objective_rebuild')] })

  const first = await store.rebuildReadModel({ now: '2026-02-01T02:00:00.000Z' })
  assert.equal(first.rebuilt, true)
  assert.equal(first.changed, false)
  assert.equal(first.baseSeq, 0)
  assert.equal(first.eventsReplayed, 2)
  assert.match(first.digest, /^sha256:[0-9a-f]{64}$/)
  assert.equal(first.at, '2026-02-01T02:00:00.000Z')

  const raw = storage.peek()
  raw.snapshot = { stale: true }
  storage.replaceRaw(raw)
  const reopened = await makeStore(storage, clock).open()
  assert.equal(reopened.snapshot.objectives.objective_rebuild.title, 'Goal objective_rebuild')
  const persisted = reopened.readModel
  assert.equal(persisted.rebuiltAt, '2026-02-01T02:00:00.000Z')
  assert.equal(persisted.eventsReplayed, 2)

  store.aggregate.snapshot = { stale: true }
  const repaired = await store.rebuildReadModel({ now: '2026-02-01T03:00:00.000Z' })
  assert.equal(repaired.rebuilt, true)
  assert.equal(repaired.changed, true)
  assert.equal(store.current().snapshot.objectives.objective_rebuild.title, 'Goal objective_rebuild')
  assert.equal(store.current().readModel.rebuiltAt, '2026-02-01T03:00:00.000Z')
  assert.equal(store.current().readModel.changed, true)
})

test('owner maintenance commands reconcile deliveries, rebuild the read model and refresh retention', async () => {
  const storageDomain = new PersistentStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = { now: T0 }
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_maintenance',
    projectName: 'Maintenance project',
    rootPath: '/tmp/maintenance',
    clock: () => clock.now,
  })
  await engine.open()
  const session = await sessions.createSession({ cwd: '/tmp/maintenance', agentPreset: 'standard' })
  const initial = await engine.bootstrap()
  const objectiveCommand = {
    type: 'objective.create',
    operationId: 'op_ret_objective',
    expectedRevision: initial.revision,
    payload: { title: 'Maintenance goal', brief: '', risk: 'low' },
  }
  const objective = await engine.submitCommand(objectiveCommand)
  await send(engine, 'seat.bind', 'op_ret_seat', {
    seatId: 'seat_ret',
    sessionId: session.sessionId,
    label: 'Retention seat',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  await send(engine, 'workItem.create', 'op_ret_item', {
    objectiveId: objective.data.objectiveId,
    title: 'Retention item',
    brief: '',
    acceptanceCriteria: ['retention acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  let view = await engine.bootstrap()
  const effect = view.outbox.find(entry => entry.kind === 'run.deliver')
  assert.ok(effect, 'expected an auto-assigned delivery effect')

  await engine.updateOutbox([{
    id: effect.id,
    state: 'inflight',
    attempts: 1,
    leaseUntil: '2000-01-01T00:00:00.000Z',
  }])
  const revBeforeMaintenance = (await engine.bootstrap()).revision
  const reconciled = await send(engine, 'diagnostics.reconcile', 'op_ret_reconcile')
  assert.equal(reconciled.reconciled, true)
  assert.equal(reconciled.checked, 1)
  assert.equal(reconciled.requeued, 1)
  assert.equal(reconciled.updated, 1)
  assert.equal(reconciled.requeued + reconciled.done + reconciled.failed + reconciled.untouched, 1)
  view = await engine.bootstrap()
  const requeued = view.outbox.find(entry => entry.id === effect.id)
  assert.equal(requeued.state, 'pending')
  assert.equal(requeued.leaseUntil, null)
  assert.equal(requeued.nextAttemptAt, clock.now)
  assert.equal(view.revision, revBeforeMaintenance)

  const rebuilt = await send(engine, 'diagnostics.rebuild', 'op_ret_rebuild')
  assert.equal(rebuilt.rebuilt, true)
  assert.equal(rebuilt.changed, false)
  assert.ok(rebuilt.eventsReplayed >= 5)
  assert.match(rebuilt.digest, /^sha256:[0-9a-f]{64}$/)
  assert.equal((await engine.bootstrap()).revision, revBeforeMaintenance)
  let diagnostics = await engine.diagnostics({ limit: 100 })
  assert.equal(diagnostics.readModel.lastRebuiltAt, clock.now)
  assert.equal(diagnostics.events.retentionMode, 'full')
  assert.equal(diagnostics.events.compacted, 0)

  const noop = await send(engine, 'retention.refresh', 'op_ret_refresh_noop')
  assert.equal(noop.compacted, false)
  assert.equal(noop.droppedEvents, 0)
  assert.equal(noop.retainedEvents, diagnostics.events.retained)

  await send(engine, 'policy.update', 'op_ret_policy', { retention: { eventMaxAgeDays: 1, eventMaxEvents: 0 } })
  view = await engine.bootstrap()
  assert.deepEqual(view.snapshot.policy.retention, { eventMaxAgeDays: 1, eventMaxEvents: 0 })
  const lastSeqBefore = view.lastSeq
  const revisionBefore = view.revision
  clock.now = '2026-02-03T00:00:00.000Z'
  const refreshed = await send(engine, 'retention.refresh', 'op_ret_refresh')
  assert.equal(refreshed.compacted, true)
  assert.equal(refreshed.trigger, 'owner')
  assert.ok(refreshed.droppedEvents > 0)
  assert.equal(refreshed.retainedEvents, 0)
  assert.equal(refreshed.baseSeq, lastSeqBefore)
  assert.equal(refreshed.compactions, 1)
  assert.equal((await engine.bootstrap()).revision, revisionBefore)

  diagnostics = await engine.diagnostics({ limit: 100 })
  assert.equal(diagnostics.events.retained, 0)
  assert.equal(diagnostics.events.compacted, refreshed.droppedEvents)
  assert.equal(diagnostics.events.total, refreshed.droppedEvents)
  assert.equal(diagnostics.events.retentionMode, 'compacted')
  assert.equal(diagnostics.events.baseSeq, lastSeqBefore)
  assert.equal(diagnostics.retention.lastCompaction.trigger, 'owner')
  assert.equal(diagnostics.retention.policy.eventMaxAgeDays, 1)
  assert.equal(diagnostics.timeline.length, 0)
  view = await engine.bootstrap()
  assert.equal(view.snapshot.project.id, 'project_maintenance')
  assert.ok(Object.keys(view.snapshot.objectives).length >= 1)
  assert.ok(view.snapshot.workItems[Object.keys(view.snapshot.workItems)[0]])

  const replay = await engine.submitCommand(objectiveCommand)
  assert.equal(replay.replayed, true)
  assert.equal(replay.data.objectiveId, objective.data.objectiveId)

  const after = await send(engine, 'objective.create', 'op_ret_after', {
    title: 'After compaction',
    brief: '',
    risk: 'low',
  })
  assert.equal(after.replayed, false)
  view = await engine.bootstrap()
  assert.equal(view.lastSeq, lastSeqBefore + 1)
  const aggregate = engine.store.current()
  assert.equal(aggregate.baseSeq, lastSeqBefore)
  assert.equal(aggregate.events.length, 1)
  assert.equal(aggregate.events[0].seq, lastSeqBefore + 1)
  assert.equal(Object.keys(view.snapshot.objectives).length, 2)

  const restarted = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_maintenance',
    projectName: 'Maintenance project',
    rootPath: '/tmp/maintenance',
    clock: () => clock.now,
  })
  await restarted.open()
  const restartedView = await restarted.bootstrap()
  assert.equal(restartedView.lastSeq, view.lastSeq)
  assert.equal(restartedView.revision, view.revision)
  assert.deepEqual(Object.keys(restartedView.snapshot.objectives).sort(), Object.keys(view.snapshot.objectives).sort())
  const restartedDiagnostics = await restarted.diagnostics({ limit: 100 })
  assert.equal(restartedDiagnostics.events.retained, 1)
  assert.equal(restartedDiagnostics.events.compacted, refreshed.droppedEvents)
  assert.equal(restartedDiagnostics.events.retentionMode, 'compacted')

  const stale = await (async () => {
    try {
      await engine.submitCommand({ type: 'diagnostics.rebuild', operationId: 'op_ret_stale', expectedRevision: 0, payload: {} })
      return null
    } catch (error) {
      return error
    }
  })()
  assert.equal(stale?.code, 'stale_revision')
  await assert.rejects(
    () => engine.submitInternal({ type: 'diagnostics.rebuild', operationId: 'op_ret_internal', payload: {} }),
    error => error.code === 'invalid_command',
  )
  const revisionForPayload = (await engine.bootstrap()).revision
  await assert.rejects(
    () => engine.submitCommand({ type: 'retention.refresh', operationId: 'op_ret_payload', expectedRevision: revisionForPayload, payload: { extra: true } }),
    error => error.code === 'invalid_command',
  )
})
