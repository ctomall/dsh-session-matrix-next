import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitStore, recoverProjectAggregate } from '../host/infra/commit-store.js'
import {
  AGGREGATE_SCHEMA_VERSION,
  EVENT_SCHEMA_VERSION,
  LEGACY_STATE_SCHEMA_VERSION,
} from '../host/infra/data-version.js'
import {
  MIGRATION_BACKUP_FORMAT,
  migrationBackupKey,
  migrationRecordKey,
  readMigrationRecord,
  valueDigest,
} from '../host/infra/data-migrations.js'
import { ProjectActor } from '../host/application/actor.js'
import { CoreService } from '../host/core-service.js'
import { StateStore } from '../host/state.js'
import { FakeKvTable, FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

const PROJECT_ID = 'project_migration'
const PROJECT_KEY = 'project/' + PROJECT_ID
const NOW = '2027-03-01T00:00:00.000Z'

class KeyedMemoryStorage {
  constructor() {
    this.records = new Map()
    this.writeLog = []
    this.failKeys = new Set()
  }

  async read(key) {
    return this.records.has(key) ? structuredClone(this.records.get(key)) : undefined
  }

  async write(key, value) {
    this.writeLog.push(key)
    if (this.failKeys.has(key)) throw new Error('injected write failure: ' + key)
    this.records.set(key, structuredClone(value))
  }

  peek(key) {
    return this.records.has(key) ? structuredClone(this.records.get(key)) : undefined
  }
}

function makeStore(storage, pluginVersion = 'test-version') {
  return new CommitStore({ storage, projectId: PROJECT_ID, now: () => NOW, pluginVersion })
}

function makeActor(storage) {
  const store = makeStore(storage)
  return { store, actor: new ProjectActor({ store, clock: () => NOW }) }
}

let operationCounter = 0
function command(type, payload) {
  return { type, payload, operationId: 'op_migration_' + (++operationCounter) }
}

/**
 * Build a project with custom policy, a paused schedule, a waiting gate item
 * and one active run, then rewrite the stored aggregate to the v2 format that
 * the previous plugin release wrote (no eventSchemaVersion, no per-event
 * schemaVersion).
 */
async function buildLegacyV2() {
  const storage = new KeyedMemoryStorage()
  const { actor } = makeActor(storage)
  const project = await actor.submit(command('project.create', { name: 'Legacy Project', rootPath: '/tmp/legacy' }))
  assert.equal(project.ok, true)
  await actor.submit(command('policy.update', {
    assignment: { mode: 'manual' },
    review: { maxCycles: 5 },
    retry: { maxAttempts: 4, backoffBaseMs: 2_000, backoffMaxMs: 30_000, quarantineAfterFailures: 4 },
    budgets: {
      project: { dailyTokens: 123_456, dailyWakeups: 7, maxConcurrentRuns: 2 },
      seat: { dailyTokens: 111, dailyWakeups: 3 },
      contextHighWaterPercent: 70,
    },
    gates: { executionRisks: ['high', 'medium'], completionRisks: ['medium'] },
    retention: { eventMaxAgeDays: 14, eventMaxEvents: 1_234 },
  }))
  const objective = await actor.submit(command('objective.create', {
    title: 'Legacy goal',
    brief: '',
    risk: 'low',
    createdBy: 'owner',
  }))
  const executor = await actor.submit(command('seat.bind', {
    sessionId: 'session_exec',
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  }))
  await actor.submit(command('seat.bind', {
    sessionId: 'session_reviewer',
    label: 'Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  }))
  const item = await actor.submit(command('workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Legacy active item',
    brief: 'kept across migration',
    acceptanceCriteria: ['nothing is lost'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }))
  const assigned = await actor.submit(command('workItem.assign', {
    id: item.data.workItemId,
    seatId: executor.data.seatId,
  }))
  const runId = assigned.data.runId
  await actor.submit(command('run.dispatching', { runId }))
  await actor.submit(command('run.delivered', { runId }))
  await actor.submit(command('run.activate', { runId }))
  await actor.submit(command('project.pause', { reason: 'upgrade drill' }))
  const current = storage.peek(PROJECT_KEY)
  assert.equal(current.snapshot.runs[runId].state, 'active')
  assert.equal(current.snapshot.project.schedule, 'paused')

  const legacy = structuredClone(current)
  legacy.schemaVersion = 2
  delete legacy.eventSchemaVersion
  for (const event of legacy.events) delete event.schemaVersion
  storage.records.set(PROJECT_KEY, structuredClone(legacy))
  storage.records.delete(migrationRecordKey(PROJECT_ID))
  storage.records.delete(migrationBackupKey(PROJECT_ID))
  storage.writeLog.length = 0
  return {
    storage,
    legacy,
    runId,
    objectiveId: objective.data.objectiveId,
    itemId: item.data.workItemId,
    seatId: executor.data.seatId,
  }
}

test('a v2 aggregate is backed up and migrated to v3 while preserving policy, pause and active runs', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  const opened = await store.open()

  assert.equal(opened.schemaVersion, AGGREGATE_SCHEMA_VERSION)
  assert.equal(opened.eventSchemaVersion, EVENT_SCHEMA_VERSION)
  assert.equal(opened.commitSeq, fixture.legacy.commitSeq)
  assert.equal(opened.lastSeq, fixture.legacy.lastSeq)
  assert.equal(opened.snapshot.project.schedule, 'paused')
  assert.equal(opened.snapshot.project.pauseReason, 'upgrade drill')
  assert.equal(opened.snapshot.policy.review.maxCycles, 5)
  assert.equal(opened.snapshot.policy.retry.maxAttempts, 4)
  assert.equal(opened.snapshot.policy.budgets.project.dailyTokens, 123_456)
  assert.equal(opened.snapshot.policy.gates.executionRisks.includes('medium'), true)
  assert.equal(opened.snapshot.policy.retention.eventMaxEvents, 1_234)
  assert.equal(opened.snapshot.runs[fixture.runId].state, 'active')
  assert.equal(opened.snapshot.workItems[fixture.itemId].assigneeSeatId, fixture.seatId)
  assert.equal(opened.snapshot.objectives[fixture.objectiveId].title, 'Legacy goal')

  const stored = fixture.storage.peek(PROJECT_KEY)
  assert.equal(stored.schemaVersion, 3)
  assert.equal(stored.eventSchemaVersion, 1)
  assert.equal(stored.events.every(event => event.schemaVersion === undefined), true)
  const backup = fixture.storage.peek(migrationBackupKey(PROJECT_ID))
  assert.equal(backup.format, MIGRATION_BACKUP_FORMAT)
  assert.equal(backup.fromVersion, 2)
  assert.equal(backup.toVersion, 3)
  assert.equal(backup.raw.schemaVersion, 2)
  assert.equal(backup.digest, valueDigest(fixture.legacy))
  assert.equal(backup.raw.snapshot.runs[fixture.runId].state, 'active')
  const record = await readMigrationRecord(fixture.storage, PROJECT_ID)
  assert.equal(record.status, 'complete')
  assert.equal(record.fromVersion, 2)
  assert.equal(record.toVersion, 3)
  assert.equal(record.steps.some(step => step.step === 'aggregate.v2-to-v3'), true)
  assert.equal(record.backup.key, migrationBackupKey(PROJECT_ID))
  assert.equal(record.toCommitSeq, fixture.legacy.commitSeq)
  const info = store.dataVersionInfo()
  assert.equal(info.storedAggregateVersion, 3)
  assert.equal(info.mode, 'read_write')
  assert.equal(info.backupAvailable, true)
  assert.deepEqual(info.rollback, { available: true, reason: null, fromVersion: 2, toVersion: 3 })

  // A write after migration works and uses the explicit event schema version.
  const next = await store.commit({
    events: [{
      id: 'evt_after_migration',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'objective.created',
      schemaVersion: 1,
      payload: { id: 'objective_after_upgrade', title: 'After upgrade', brief: '', risk: 'low', createdBy: 'owner' },
      actor: { kind: 'owner', id: 'owner' },
      at: NOW,
    }],
  })
  assert.equal(next.aggregate.snapshot.objectives.objective_after_upgrade.title, 'After upgrade')
  assert.equal(store.dataVersionInfo().rollback.available, false)
  assert.equal(store.dataVersionInfo().rollback.reason, 'new_commits_after_migration')
})

test('a v1 aggregate migrates through both steps and records the full step chain', async () => {
  const fixture = await buildLegacyV2()
  const legacyV1 = structuredClone(fixture.legacy)
  legacyV1.schemaVersion = 1
  delete legacyV1.baseSeq
  delete legacyV1.baseSnapshot
  delete legacyV1.baseSnapshotHash
  delete legacyV1.compaction
  delete legacyV1.retentionSummary
  delete legacyV1.readModel
  fixture.storage.records.set(PROJECT_KEY, legacyV1)

  const store = makeStore(fixture.storage)
  const opened = await store.open()
  assert.equal(opened.schemaVersion, 3)
  assert.equal(opened.snapshot.runs[fixture.runId].state, 'active')
  assert.equal(opened.snapshot.project.schedule, 'paused')
  const record = await readMigrationRecord(fixture.storage, PROJECT_ID)
  assert.equal(record.fromVersion, 1)
  assert.equal(record.toVersion, 3)
  assert.deepEqual(record.steps.map(step => step.step), ['aggregate.v1-to-v2', 'aggregate.v2-to-v3'])
  const backup = fixture.storage.peek(migrationBackupKey(PROJECT_ID))
  assert.equal(backup.raw.schemaVersion, 1)
})

test('a failed backup write aborts migration before the aggregate is rewritten', async () => {
  const fixture = await buildLegacyV2()
  fixture.storage.failKeys.add(migrationBackupKey(PROJECT_ID))
  const store = makeStore(fixture.storage)
  await assert.rejects(() => store.open(), /injected write failure/)
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 2)
  assert.equal(fixture.storage.peek(migrationBackupKey(PROJECT_ID)), undefined)
  assert.equal(await readMigrationRecord(fixture.storage, PROJECT_ID), null)

  fixture.storage.failKeys.clear()
  const retried = makeStore(fixture.storage)
  const opened = await retried.open()
  assert.equal(opened.schemaVersion, 3)
  assert.equal(retried.dataVersionInfo().migration.status, 'complete')
})

test('a higher aggregate schema opens read-only, keeps reads available and rejects writes with schema_too_new', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  await store.open()
  const future = fixture.storage.peek(PROJECT_KEY)
  future.schemaVersion = AGGREGATE_SCHEMA_VERSION + 1
  fixture.storage.records.set(PROJECT_KEY, structuredClone(future))

  const readOnly = makeStore(fixture.storage)
  const opened = await readOnly.open()
  assert.equal(opened.snapshot.runs[fixture.runId].state, 'active')
  assert.equal(opened.snapshot.project.schedule, 'paused')
  const info = readOnly.dataVersionInfo()
  assert.equal(info.mode, 'read_only')
  assert.equal(info.readOnlyReason, 'schema_too_new')
  assert.equal(info.storedAggregateVersion, 4)
  assert.equal(info.aggregateSchemaVersion, 3)
  assert.equal(info.rollback.available, false)

  await assert.rejects(
    () => readOnly.commit({ events: [{
      id: 'evt_readonly',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'project.resumed',
      schemaVersion: 1,
      payload: { reason: 'not allowed' },
      actor: { kind: 'owner', id: 'owner' },
      at: NOW,
    }] }),
    error => error.code === 'schema_too_new' && error.details.storedVersion === 4,
  )
  await assert.rejects(() => readOnly.updateEffects([{ id: 'effect_x', state: 'pending' }]), error => error.code === 'schema_too_new')
  await assert.rejects(() => readOnly.compact(), error => error.code === 'schema_too_new')
  await assert.rejects(() => readOnly.rebuildReadModel(), error => error.code === 'schema_too_new')
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 4)
  assert.equal(fixture.storage.peek(PROJECT_KEY).lastSeq, future.lastSeq)

  // CoreService reads diagnostics/bootstrap from the read-only aggregate and
  // rejects owner commands while leaving the stored record untouched.
  const domain = new FakeStorageDomain()
  const table = new FakeKvTable()
  table.records.set(PROJECT_KEY, structuredClone(future))
  domain.units.set('dsh_session_matrix_next_core', new Map([['projects', table]]))
  // FakeStorageDomain.open always creates fresh tables, so wrap it to reuse ours.
  const persistentDomain = {
    async open(spec) {
      return {
        name: spec.name,
        table: name => domain.units.get(spec.name).get(name),
        close: async () => {},
      }
    },
  }
  const engine = new CoreService({
    storageDomain: persistentDomain,
    sessions: new FakeSessionAdapter(),
    projectId: PROJECT_ID,
    projectName: 'Legacy Project',
  })
  await engine.open()
  const boot = await engine.bootstrap()
  assert.equal(boot.revision, future.commitSeq)
  assert.equal(boot.snapshot.runs[fixture.runId].state, 'active')
  const diagnostics = await engine.diagnostics()
  assert.equal(diagnostics.dataVersion.mode, 'read_only')
  assert.equal(diagnostics.dataVersion.storedAggregateVersion, 4)
  assert.equal(diagnostics.dataVersion.legacyStateSchemaVersion, LEGACY_STATE_SCHEMA_VERSION)
  assert.equal(diagnostics.dataVersion.projectionSchemaVersion, 1)
  await assert.rejects(
    () => engine.submitCommand({
      type: 'objective.create',
      operationId: 'op_ro',
      expectedRevision: boot.revision,
      payload: { title: 'Blocked', brief: '', risk: 'low' },
    }),
    error => error.code === 'schema_too_new',
  )
  await assert.rejects(
    () => engine.submitCommand({
      type: 'diagnostics.rebuild',
      operationId: 'op_ro_maintenance',
      expectedRevision: boot.revision,
      payload: {},
    }),
    error => error.code === 'schema_too_new',
  )
  assert.equal(table.records.get(PROJECT_KEY).schemaVersion, 4)
  assert.equal(table.records.get(PROJECT_KEY).lastSeq, future.lastSeq)
  await engine.close()
})

test('rollback restores the pre-migration record only when no commit happened after migration', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  await store.open()
  assert.equal(store.dataVersionInfo().rollback.available, true)

  const rolled = await store.rollbackMigration({ reason: 'owner_test' })
  assert.equal(rolled.rolledBack, true)
  assert.equal(rolled.fromVersion, 2)
  assert.equal(rolled.toVersion, 2)
  assert.equal(rolled.readOnly, true)
  const restored = fixture.storage.peek(PROJECT_KEY)
  assert.equal(restored.schemaVersion, 2)
  assert.equal(restored.snapshot.runs[fixture.runId].state, 'active')
  assert.equal(restored.snapshot.project.schedule, 'paused')
  assert.deepEqual(restored, fixture.legacy)
  const record = await readMigrationRecord(fixture.storage, PROJECT_ID)
  assert.equal(record.status, 'rolled_back')
  assert.equal(record.rollbackReason, 'owner_test')
  assert.equal(record.backup.key, migrationBackupKey(PROJECT_ID))
  const info = store.dataVersionInfo()
  assert.equal(info.mode, 'read_only')
  assert.equal(info.readOnlyReason, 'rolled_back')
  assert.equal(info.storedAggregateVersion, 2)
  await assert.rejects(
    () => store.commit({ events: [{
      id: 'evt_after_rollback',
      projectId: PROJECT_ID,
      seq: fixture.legacy.lastSeq + 1,
      type: 'project.resumed',
      schemaVersion: 1,
      payload: { reason: 'blocked' },
      actor: { kind: 'owner', id: 'owner' },
      at: NOW,
    }] }),
    error => error.code === 'read_only',
  )
  await assert.rejects(() => store.rollbackMigration(), error => error.code === 'rollback_unavailable')
  // The restored raw record is valid for the previous plugin's version-2 reader.
  const legacyView = recoverProjectAggregate(restored)
  assert.equal(legacyView.schemaVersion, 3)
  assert.equal(legacyView.snapshot.runs[fixture.runId].state, 'active')
})

test('rollback is refused after a new commit and missing or tampered backups are rejected', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  const opened = await store.open()
  await store.commit({
    events: [{
      id: 'evt_new_commit',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'objective.created',
      schemaVersion: 1,
      payload: { id: 'objective_new', title: 'New', brief: '', risk: 'low', createdBy: 'owner' },
      actor: { kind: 'owner', id: 'owner' },
      at: NOW,
    }],
  })
  await assert.rejects(
    () => store.rollbackMigration(),
    error => error.code === 'rollback_unavailable' && error.details.reason === 'new_commits_after_migration',
  )
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 3)

  const second = await buildLegacyV2()
  const fresh = makeStore(second.storage)
  await fresh.open()
  const backupKey = migrationBackupKey(PROJECT_ID)
  const backup = second.storage.peek(backupKey)
  backup.raw.snapshot.project.name = 'tampered'
  second.storage.records.set(backupKey, backup)
  await assert.rejects(
    () => fresh.rollbackMigration(),
    error => error.code === 'rollback_unavailable' && error.details.reason === 'backup_digest_mismatch',
  )
  second.storage.records.delete(backupKey)
  await assert.rejects(
    () => fresh.rollbackMigration(),
    error => error.code === 'rollback_unavailable' && error.details.reason === 'backup_missing',
  )
  assert.equal(second.storage.peek(PROJECT_KEY).schemaVersion, 3)
})

test('a trailing startup timer-reconcile audit event still allows rollback', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  const opened = await store.open()
  await store.commit({
    events: [{
      id: 'evt_timer_reconciled',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'timer.reconciled',
      schemaVersion: 1,
      payload: {},
      actor: { kind: 'timer', id: 'timer' },
      at: NOW,
    }],
  })
  assert.equal(store.dataVersionInfo().rollback.available, true)
  assert.equal(store.dataVersionInfo().rollback.reason, null)
  const rolled = await store.rollbackMigration()
  assert.equal(rolled.rolledBack, true)
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 2)
  assert.equal(fixture.storage.peek(PROJECT_KEY).lastSeq, fixture.legacy.lastSeq)
})

test('trailing budget sampling after migration still allows in-plugin rollback', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  const opened = await store.open()
  await store.commit({
    events: [{
      id: 'evt_budget_sampled',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'budget.sampled',
      schemaVersion: 1,
      payload: { samples: [{ seatId: fixture.seatId, tokenTotal: 42 }] },
      actor: { kind: 'budget', id: 'budget' },
      at: NOW,
    }],
  })
  const info = store.dataVersionInfo()
  assert.equal(info.rollback.available, true)
  assert.equal(info.rollback.reason, null)
  const rolled = await store.rollbackMigration()
  assert.equal(rolled.rolledBack, true)
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 2)
  assert.equal(fixture.storage.peek(PROJECT_KEY).lastSeq, fixture.legacy.lastSeq)
  assert.deepEqual(fixture.storage.peek(PROJECT_KEY).snapshot, fixture.legacy.snapshot)
})

test('a business commit beside allowed background events still blocks rollback', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  const opened = await store.open()
  await store.commit({
    events: [{
      id: 'evt_budget_sampled_then_paused',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 1,
      type: 'budget.sampled',
      schemaVersion: 1,
      payload: { samples: [{ seatId: fixture.seatId, tokenTotal: 43 }] },
      actor: { kind: 'budget', id: 'budget' },
      at: NOW,
    }],
  })
  assert.equal(store.dataVersionInfo().rollback.available, true)
  await store.commit({
    events: [{
      id: 'evt_project_resumed_after_migration',
      projectId: PROJECT_ID,
      seq: opened.lastSeq + 2,
      type: 'project.resumed',
      schemaVersion: 1,
      payload: { reason: 'owner' },
      actor: { kind: 'owner', id: 'owner' },
      at: NOW,
    }],
  })
  await assert.rejects(
    () => store.rollbackMigration(),
    error => error.code === 'rollback_unavailable' && error.details.reason === 'new_commits_after_migration',
  )
  assert.equal(fixture.storage.peek(PROJECT_KEY).schemaVersion, 3)
})

test('an interrupted migration record is reconciled on the next open', async () => {
  const fixture = await buildLegacyV2()
  const store = makeStore(fixture.storage)
  await store.open()
  const record = await readMigrationRecord(fixture.storage, PROJECT_ID)
  fixture.storage.records.set(migrationRecordKey(PROJECT_ID), { ...record, status: 'in_progress', completedAt: null })
  const reopened = makeStore(fixture.storage)
  await reopened.open()
  const reconciled = await readMigrationRecord(fixture.storage, PROJECT_ID)
  assert.equal(reconciled.status, 'complete')
  assert.equal(typeof reconciled.completedAt, 'string')
})

test('new events carry the explicit event schema version and legacy events without it still replay', async () => {
  const storage = new KeyedMemoryStorage()
  const { actor } = makeActor(storage)
  await actor.submit(command('project.create', { name: 'Events', rootPath: '/tmp/events' }))
  const raw = storage.peek(PROJECT_KEY)
  assert.equal(raw.schemaVersion, 3)
  assert.equal(raw.eventSchemaVersion, EVENT_SCHEMA_VERSION)
  assert.equal(raw.events.every(event => event.schemaVersion === EVENT_SCHEMA_VERSION), true)

  const legacy = structuredClone(raw)
  legacy.schemaVersion = 2
  delete legacy.eventSchemaVersion
  for (const event of legacy.events) delete event.schemaVersion
  const recovered = recoverProjectAggregate(legacy)
  assert.equal(recovered.schemaVersion, 3)
  assert.equal(recovered.eventSchemaVersion, 1)
  assert.equal(recovered.snapshot.project.name, 'Events')
})

test('legacy goal/task state written by a newer plugin version is read-only and rejects mutations', async () => {
  const records = new Map([[
    'current',
    {
      schemaVersion: 2,
      revision: 3,
      goals: [{ id: 'g1', title: '未来目标', note: '', createdAt: NOW, updatedAt: NOW }],
      tasks: [],
    },
  ]])
  const ctx = {
    storageDomain: {
      async open() {
        return {
          table: () => ({
            get: key => records.get(key),
            put: async (key, value) => { records.set(key, structuredClone(value)) },
          }),
          close: async () => {},
        }
      },
    },
  }
  const store = new StateStore(ctx)
  await store.open()
  assert.equal(store.snapshot().goals[0].title, '未来目标')
  assert.equal(store.dataVersionInfo().mode, 'read_only')
  assert.equal(store.dataVersionInfo().storedSchemaVersion, 2)
  assert.equal(store.dataVersionInfo().schemaVersion, 1)
  await assert.rejects(
    () => store.addGoal({ title: '不应写入' }),
    error => error.code === 'schema_too_new' && error.details.storedVersion === 2,
  )
  assert.equal(records.get('current').goals.length, 1)
})
