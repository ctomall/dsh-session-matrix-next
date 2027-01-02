import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { RetentionWorker } from '../host/application/retention-worker.js'
import {
  DEFAULT_OPERATION_RETENTION,
  createEmptyRetentionSummary,
  pruneOperationReceipts,
  snapshotDigest,
} from '../host/infra/retention.js'
import { FakeKvTable, FakeSessionAdapter } from '../tests-support/fake-adapters.mjs'

const T0 = '2026-02-01T00:00:00.000Z'
const DAY_MS = 86_400_000

class PersistentStorageDomain {
  constructor() {
    this.units = new Map()
  }

  async open(spec) {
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

function makeClock(now = T0) {
  return { now, set(value) { this.now = value } }
}

async function openEngine({ storageDomain, sessions, projectId, clock }) {
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId,
    projectName: 'Retention maintenance',
    rootPath: '/tmp/retention-maintenance',
    clock: () => clock.now,
  })
  await engine.open()
  return engine
}

function countWrites(engine) {
  const original = engine.store.storage.write.bind(engine.store.storage)
  const counter = { writes: 0 }
  engine.store.storage.write = async (...args) => {
    counter.writes += 1
    return original(...args)
  }
  return counter
}

async function send(engine, type, operationId, payload = {}) {
  const view = await engine.bootstrap()
  return engine.submitCommand({ type, operationId, expectedRevision: view.revision, payload })
}

test('operation receipt pruning honors age and count windows, protects session receipts and refreshes readModel metadata', () => {
  const now = '2026-02-15T00:00:00.000Z'
  const old = '2026-01-01T00:00:00.000Z'
  const recent = '2026-02-10T00:00:00.000Z'
  const makeAggregate = operations => ({
    events: [],
    baseSeq: 0,
    baseSnapshot: null,
    snapshot: { marker: 'state' },
    operations,
    retentionSummary: createEmptyRetentionSummary(),
    readModel: {
      rebuiltAt: '2026-01-02T00:00:00.000Z',
      baseSeq: 0,
      eventsReplayed: 0,
      digest: 'sha256:old',
    },
  })
  const operation = (operationId, type, commitSeq, at) => ({
    operationId,
    type,
    requestHash: 'hash_' + operationId,
    eventIds: ['evt_' + commitSeq],
    result: {},
    commitSeq,
    lastSeq: commitSeq,
    at,
  })
  assert.deepEqual(DEFAULT_OPERATION_RETENTION, { maxAgeDays: 30, maxCount: 2000 })

  const aggregate = makeAggregate([
    operation('op_old', 'objective.create', 1, old),
    operation('op_keep_recent', 'workItem.create', 2, recent),
    operation('op_preserved', 'objective.create', 3, old),
    operation('op_seat_create', 'seat.create', 4, old),
    operation('op_seat_rotate', 'seat.rotate', 5, old),
  ])
  const aged = pruneOperationReceipts(aggregate, { now, preserveOperationIds: ['op_preserved'] })
  assert.equal(aged.changed, true)
  assert.deepEqual(aged.prunedOperationIds, ['op_old'])
  assert.equal(aged.prunedOperations, 1)
  assert.equal(aged.retainedOperations, 4)
  assert.deepEqual(
    aged.aggregate.operations.map(item => item.operationId),
    ['op_keep_recent', 'op_preserved', 'op_seat_create', 'op_seat_rotate'],
  )
  assert.equal(aged.aggregate.retentionSummary.prunedOperations, 1)
  assert.equal(aged.aggregate.retentionSummary.lastPrunedAt, now)
  assert.equal(aged.aggregate.readModel.updatedAt, now)
  assert.equal(aged.aggregate.readModel.rebuiltAt, '2026-01-02T00:00:00.000Z')
  assert.equal(aged.aggregate.readModel.baseSeq, 0)
  assert.equal(aged.aggregate.readModel.eventsReplayed, 0)
  assert.equal(aged.aggregate.readModel.digest, snapshotDigest(aggregate.snapshot))
  // Original aggregate is never mutated.
  assert.equal(aggregate.operations.length, 5)

  const counted = pruneOperationReceipts(makeAggregate([
    operation('op_1', 'objective.create', 1, recent),
    operation('op_2', 'objective.create', 2, recent),
    operation('op_3', 'objective.create', 3, recent),
    operation('op_4', 'objective.create', 4, recent),
    operation('op_5', 'objective.create', 5, recent),
    operation('op_seat_create', 'seat.create', 6, old),
    operation('op_seat_rotate', 'seat.rotate', 7, old),
  ]), { now, maxCount: 3 })
  assert.equal(counted.changed, true)
  assert.equal(counted.prunedOperations, 4)
  assert.deepEqual(
    counted.aggregate.operations.map(item => item.operationId),
    ['op_5', 'op_seat_create', 'op_seat_rotate'],
  )

  const unchanged = pruneOperationReceipts(aggregate, { now, maxAgeDays: 3650, maxCount: 2000 })
  assert.equal(unchanged.changed, false)
  assert.equal(unchanged.aggregate, aggregate)
})

test('background retention compacts an idle project once, prunes receipts, refreshes readModel and stops writing', async () => {
  const storageDomain = new PersistentStorageDomain()
  const sessions = new FakeSessionAdapter()
  const projectId = 'project_bg_retention'
  const clock = makeClock()
  const engine = await openEngine({ storageDomain, sessions, projectId, clock })
  await engine.bootstrap()
  await send(engine, 'objective.create', 'op_bg_objective', { title: 'Idle goal', brief: '', risk: 'low' })
  const before = await engine.bootstrap()
  const operationsBefore = engine.store.peek().operations.length
  const lastSeqBefore = before.lastSeq

  clock.set(new Date(Date.parse(T0) + 31 * DAY_MS).toISOString())
  const writes = countWrites(engine)
  const result = await engine.runBackgroundRetention({ now: clock.now })
  assert.equal(result.compacted, true)
  assert.equal(result.trigger, 'background')
  assert.equal(result.baseSeq, lastSeqBefore)
  assert.equal(result.retainedEvents, 0)
  assert.ok(result.droppedEvents > 0)
  assert.ok(result.prunedOperations > 0)
  assert.equal(result.totalPrunedOperations, result.prunedOperations)
  assert.equal(result.lastPrunedAt, clock.now)
  assert.equal(writes.writes, 1)
  const after = await engine.bootstrap()
  assert.equal(after.revision, before.revision)
  assert.equal(after.lastSeq, before.lastSeq)
  assert.equal(engine.store.peek().operations.length, operationsBefore - result.prunedOperations)

  const diagnostics = await engine.diagnostics({ limit: 100 })
  assert.equal(diagnostics.events.retained, 0)
  assert.equal(diagnostics.events.compacted, result.droppedEvents)
  assert.equal(diagnostics.events.retentionMode, 'compacted')
  assert.equal(diagnostics.retention.baseSeq, lastSeqBefore)
  assert.equal(diagnostics.retention.lastCompaction.trigger, 'background')
  assert.equal(diagnostics.retention.prunedOperations, result.prunedOperations)
  assert.equal(diagnostics.operations.retained, engine.store.peek().operations.length)
  assert.equal(diagnostics.operations.pruned, result.prunedOperations)
  assert.equal(diagnostics.operations.lastPrunedAt, clock.now)
  assert.equal(diagnostics.readModel.updatedAt, clock.now)
  assert.equal(diagnostics.readModel.baseSeq, lastSeqBefore)
  assert.equal(diagnostics.readModel.eventsReplayed, 0)
  assert.equal(diagnostics.readModel.digest, snapshotDigest((await engine.bootstrap()).snapshot))

  const second = await engine.runBackgroundRetention({ now: clock.now })
  assert.equal(second.compacted, false)
  assert.equal(second.prunedOperations, 0)
  assert.equal(writes.writes, 1)
  assert.equal((await engine.bootstrap()).revision, before.revision)

  // New commits after compaction keep their own operation receipts even though
  // the clock is already past the old window.
  const created = await send(engine, 'objective.create', 'op_bg_objective_after', {
    title: 'After compaction', brief: '', risk: 'low',
  })
  assert.equal(created.replayed, false)
  assert.ok(engine.store.peek().operations.some(item => item.operationId === 'op_bg_objective_after'))

  // Background retention on a read-only aggregate is a no-op and never writes.
  const writesBeforeReadOnly = writes.writes
  engine.store.readOnly = { reason: 'schema_too_new', storedVersion: 2, supportedVersion: 1 }
  const skipped = await engine.runBackgroundRetention({ now: clock.now })
  assert.deepEqual(skipped, { skipped: 'read_only', compacted: false, prunedOperations: 0 })
  assert.equal(writes.writes, writesBeforeReadOnly)
  engine.store.readOnly = null

  // Restart keeps compaction and receipt pruning persisted.
  const restarted = await openEngine({ storageDomain, sessions, projectId, clock })
  await restarted.open()
  const restartedDiagnostics = await restarted.diagnostics({ limit: 100 })
  assert.equal(restartedDiagnostics.events.retentionMode, 'compacted')
  assert.equal(restartedDiagnostics.events.compacted, result.droppedEvents)
  assert.equal(restartedDiagnostics.retention.prunedOperations, result.prunedOperations)
  assert.equal(restartedDiagnostics.readModel.updatedAt, clock.now)
})

test('RetentionWorker runs on an interval, logs applied maintenance and stops cleanly', async () => {
  const storageDomain = new PersistentStorageDomain()
  const sessions = new FakeSessionAdapter()
  const clock = makeClock()
  const engine = await openEngine({ storageDomain, sessions, projectId: 'project_worker', clock })
  await engine.bootstrap()
  await send(engine, 'objective.create', 'op_worker_objective', { title: 'Worker goal', brief: '', risk: 'low' })
  clock.set(new Date(Date.parse(T0) + 31 * DAY_MS).toISOString())

  const logs = []
  const structuredLogger = {
    debug: (...args) => logs.push(['debug', ...args]),
    info: (...args) => logs.push(['info', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
    error: (...args) => logs.push(['error', ...args]),
    emit: (...args) => logs.push(['emit', ...args]),
  }
  const worker = new RetentionWorker({
    core: engine,
    clock: () => clock.now,
    intervalMs: 10,
    structuredLogger,
  })
  const first = await worker.tick()
  assert.equal(first.compacted, true)
  assert.equal(worker.lastError, null)
  assert.ok(logs.some(entry => entry[0] === 'info' && entry[1] === 'retention' && entry[2] === 'retention.applied'))
  const logCountAfterApply = logs.length
  const second = await worker.tick()
  assert.equal(second.compacted, false)
  assert.equal(logs.length, logCountAfterApply)
  assert.equal(worker.lastResult, second)

  // A custom core proves the periodic timer and clean stop.
  let calls = 0
  const fakeCore = {
    projectId: 'fake',
    isReadOnly: () => false,
    runBackgroundRetention: async () => {
      calls += 1
      return { compacted: false, prunedOperations: 0 }
    },
  }
  const timerWorker = new RetentionWorker({ core: fakeCore, intervalMs: 5 })
  timerWorker.start()
  const deadline = Date.now() + 1000
  while (calls < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(calls >= 2, 'expected the worker to tick periodically')
  await timerWorker.stop()
  assert.equal(timerWorker.timer, null)
  assert.equal(timerWorker.running, false)
  const settled = calls
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls, settled, 'worker must not tick after stop')

  // Read-only cores never reach runBackgroundRetention.
  const readOnlyCore = {
    projectId: 'fake',
    isReadOnly: () => true,
    runBackgroundRetention: async () => {
      throw new Error('read-only core must not run retention')
    },
  }
  const readOnlyWorker = new RetentionWorker({ core: readOnlyCore, intervalMs: 1000 })
  assert.equal(await readOnlyWorker.tick(), null)
})

async function setupDeliverable({ projectId, clock }) {
  const storageDomain = new PersistentStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = await openEngine({ storageDomain, sessions, projectId, clock })
  await engine.open()
  const session = await sessions.createSession({ cwd: '/tmp/retention-maintenance', agentPreset: 'standard' })
  const objective = await send(engine, 'objective.create', 'op_rec_objective', {
    title: 'Reconcile goal', brief: '', risk: 'low',
  })
  await send(engine, 'seat.bind', 'op_rec_seat', {
    seatId: 'seat_rec',
    sessionId: session.sessionId,
    label: 'Reconcile seat',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const item = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_rec_item',
    expectedRevision: (await engine.bootstrap()).revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Reconcile item',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    },
  })
  const view = await engine.bootstrap()
  const runId = item.data.autoAssignments[0].runId
  const effect = view.outbox.find(entry => entry.payload?.runId === runId)
  assert.ok(effect, 'expected a delivery effect for the assigned run')
  return { storageDomain, sessions, engine, session, runId, effect }
}

test('owner reconcile verifies DSH receipts for dispatching deliveries and settles them without prompting again', async () => {
  const clock = makeClock()
  const ctx = await setupDeliverable({ projectId: 'project_receipts', clock })
  const { engine, sessions, session, runId, effect } = ctx
  const requestId = 'smn-deliver:' + effect.id
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'op_rec_claim',
    payload: { runId, leaseMs: 60_000 },
  })
  // The DSH session accepted the work order before the local receipt was
  // recorded (crash window): history has the message, the aggregate does not.
  await sessions.promptText({
    sessionId: session.sessionId,
    text: 'accepted before local receipt',
    mode: 'queue',
    requestId,
  })
  const promptsBefore = sessions.calls.filter(call => call.method === 'promptText').length
  const receiptsBefore = sessions.calls.filter(call => call.method === 'findPromptReceipt').length
  const view = await engine.bootstrap()
  assert.equal(view.snapshot.runs[runId].state, 'dispatching')
  const claimedEffect = view.outbox.find(entry => entry.id === effect.id)
  assert.equal(claimedEffect.state, 'inflight')
  assert.ok(Date.parse(claimedEffect.leaseUntil) > Date.parse(clock.now))

  const reconciled = await engine.submitCommand({
    type: 'diagnostics.reconcile',
    operationId: 'op_rec_reconcile',
    expectedRevision: view.revision,
    payload: {},
  })
  assert.equal(reconciled.reconciled, true)
  assert.equal(reconciled.checked, 1)
  assert.equal(reconciled.updated, 0)
  assert.equal(reconciled.receiptChecked, 1)
  assert.equal(reconciled.receiptsFound, 1)
  assert.equal(reconciled.delivered, 1)
  // The run.delivered commit auto-settles the matching Outbox effect, so no
  // extra direct Outbox write is needed.
  assert.equal(reconciled.receiptsUpdated, 0)
  assert.equal(reconciled.receiptErrors, 0)
  assert.equal(sessions.calls.filter(call => call.method === 'promptText').length, promptsBefore)
  const receiptCalls = sessions.calls.filter(call => call.method === 'findPromptReceipt')
  assert.equal(receiptCalls.length, receiptsBefore + 1)
  assert.equal(receiptCalls.at(-1).sessionId, session.sessionId)
  assert.equal(receiptCalls.at(-1).requestId, requestId)

  const after = await engine.bootstrap()
  const run = after.snapshot.runs[runId]
  const settled = after.outbox.find(entry => entry.id === effect.id)
  assert.equal(run.state, 'delivered')
  assert.equal(run.deliveryId, effect.id)
  assert.equal(run.messageId, 'message_1')
  assert.equal(run.receiptSeq, 1)
  assert.equal(run.deliveredAt, clock.now)
  assert.equal(settled.state, 'done')
  assert.equal(settled.leaseUntil, null)

  // Running reconcile again is a no-op and never re-queries the settled run.
  const revisionAfter = after.revision
  const again = await engine.submitCommand({
    type: 'diagnostics.reconcile',
    operationId: 'op_rec_reconcile_again',
    expectedRevision: revisionAfter,
    payload: {},
  })
  assert.equal(again.delivered, 0)
  assert.equal(again.receiptChecked, 0)
  assert.equal(again.updated, 0)
  assert.equal(sessions.calls.filter(call => call.method === 'findPromptReceipt').length, receiptCalls.length)
  assert.equal(sessions.calls.filter(call => call.method === 'promptText').length, promptsBefore)
})

test('owner reconcile keeps local lease requeue when history lacks a receipt and settles once the receipt appears', async () => {
  const clock = makeClock()
  const ctx = await setupDeliverable({ projectId: 'project_receipts_absent', clock })
  const { engine, sessions, session, runId, effect } = ctx
  const requestId = 'smn-deliver:' + effect.id
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'op_rec2_claim',
    payload: { runId, leaseMs: 1_000 },
  })
  const claimed = await engine.bootstrap()
  assert.equal(claimed.outbox.find(entry => entry.id === effect.id).state, 'inflight')
  await engine.updateOutbox([{ id: effect.id, state: 'inflight', leaseUntil: T0 }])
  clock.set(new Date(Date.parse(T0) + 3_600_000).toISOString())

  const absent = await engine.submitCommand({
    type: 'diagnostics.reconcile',
    operationId: 'op_rec2_reconcile_absent',
    expectedRevision: (await engine.bootstrap()).revision,
    payload: {},
  })
  assert.equal(absent.reconciled, true)
  assert.equal(absent.requeued, 1)
  assert.equal(absent.updated, 1)
  assert.equal(absent.receiptChecked, 1)
  assert.equal(absent.receiptsFound, 0)
  assert.equal(absent.delivered, 0)
  assert.equal(absent.receiptsUpdated, 0)
  assert.equal(sessions.calls.filter(call => call.method === 'promptText').length, 0)
  const requeuedView = await engine.bootstrap()
  const requeued = requeuedView.outbox.find(entry => entry.id === effect.id)
  assert.equal(requeued.state, 'pending')
  assert.equal(requeued.leaseUntil, null)
  assert.equal(requeued.nextAttemptAt, clock.now)
  assert.equal(requeuedView.snapshot.runs[runId].state, 'dispatching')

  // DSH accepted the message afterwards without the local worker noticing.
  await sessions.promptText({
    sessionId: session.sessionId,
    text: 'accepted after requeue',
    mode: 'queue',
    requestId,
  })
  const settled = await engine.submitCommand({
    type: 'diagnostics.reconcile',
    operationId: 'op_rec2_reconcile_found',
    expectedRevision: requeuedView.revision,
    payload: {},
  })
  assert.equal(settled.reconciled, true)
  assert.equal(settled.requeued, 0)
  assert.equal(settled.receiptChecked, 1)
  assert.equal(settled.receiptsFound, 1)
  assert.equal(settled.delivered, 1)
  // The pending effect is claimed first so run.delivered can derive its
  // inflight -> done transition.
  assert.equal(settled.receiptsUpdated, 1)
  assert.equal(settled.updated, 1)
  const finalView = await engine.bootstrap()
  const finalEffect = finalView.outbox.find(entry => entry.id === effect.id)
  const finalRun = finalView.snapshot.runs[runId]
  assert.equal(finalEffect.state, 'done')
  assert.equal(finalRun.state, 'delivered')
  assert.equal(finalRun.messageId, 'message_1')
  assert.equal(finalRun.receiptSeq, 1)
})
