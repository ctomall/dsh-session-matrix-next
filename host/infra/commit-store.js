import { randomUUID } from 'node:crypto'
import { applyEventsInPlace, assertProjectInvariants, createEmptyState } from '../domain/model.js'
import {
  compactAggregate,
  createEmptyRetentionSummary,
  pruneOperationReceipts,
  replayFrom,
  snapshotDigest,
  stableStringify,
} from './retention.js'
import {
  AGGREGATE_SCHEMA_VERSION,
  EVENT_SCHEMA_VERSION,
  LEGACY_AGGREGATE_SCHEMA_VERSION,
  SUPPORTED_AGGREGATE_SCHEMA_VERSIONS,
} from './data-version.js'
import {
  createMigrationBackup,
  createMigrationRecord,
  MIGRATION_BACKUP_FORMAT,
  migrationBackupKey,
  readMigrationRecord,
  rollbackAvailability,
  summarizeMigrationRecord,
  valueDigest,
  writeMigrationRecord,
} from './data-migrations.js'

export { AGGREGATE_SCHEMA_VERSION }

const EFFECT_STATES = ['pending', 'inflight', 'done', 'failed']
const EFFECT_STATE_SET = new Set(EFFECT_STATES)
const EFFECT_TRANSITIONS = {
  pending: new Set(['pending', 'inflight', 'failed']),
  inflight: new Set(['inflight', 'done', 'failed', 'pending']),
  done: new Set(),
  failed: new Set(),
}
const EFFECT_UPDATE_FIELDS = new Set(['id', 'state', 'attempts', 'nextAttemptAt', 'leaseUntil', 'lastError'])
const TIMER_UPDATE_FIELDS = new Set(['id', 'firedAt'])
// 席位隔离可以在同一席位上反复发生；旧的 seat.recover Timer 保留用于审计，
// 新的隔离周期会创建独立的 seat.recover Timer，由 timer.fire 的 untilAt 决定是否生效。
const REPEATABLE_TIMER_KINDS = new Set(['seat.recover'])

function timerKeyCanRepeat(kind) {
  return REPEATABLE_TIMER_KINDS.has(kind)
}

export class CommitError extends Error {
  constructor(code, message, details) {
    super(message)
    this.name = 'CommitError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

function fail(code, message) {
  throw new CommitError(code, message)
}

function assert(condition, code, message) {
  if (!condition) fail(code, message)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertPlainObject(value, label, code = 'invalid_payload') {
  assert(isPlainObject(value), code, label + ' 必须是对象。')
}

function assertNonEmptyString(value, label, code = 'invalid_payload') {
  assert(typeof value === 'string' && value.trim().length > 0, code, label + ' 必须是非空字符串。')
}

function assertTimestamp(value, label) {
  assertNonEmptyString(value, label)
  assert(!Number.isNaN(Date.parse(value)), 'invalid_payload', label + ' 必须是可解析的时间。')
}

function assertArray(value, label) {
  assert(Array.isArray(value), 'invalid_payload', label + ' 必须是数组。')
}

function compactUuid() {
  return randomUUID().replaceAll('-', '')
}

function newId(prefix) {
  return prefix + '_' + compactUuid().slice(0, 20)
}

/**
 * One project's entire durable state lives in one JSON value:
 * event log, derived projection, pending outbox, and timers.
 * The backing storage's write(key, value) is the commit boundary; it must
 * replace the value atomically (for example via atomic rename).
 */
export function createEmptyAggregate(projectId) {
  assertNonEmptyString(projectId, '项目 ID')
  return {
    schemaVersion: AGGREGATE_SCHEMA_VERSION,
    eventSchemaVersion: EVENT_SCHEMA_VERSION,
    projectId,
    commitSeq: 0,
    lastSeq: 0,
    events: [],
    snapshot: createEmptyState(),
    baseSeq: 0,
    baseSnapshot: null,
    baseSnapshotHash: null,
    compaction: null,
    retentionSummary: createEmptyRetentionSummary(),
    readModel: null,
    outbox: [],
    timers: [],
    operations: [],
    committedAt: null,
  }
}

function validateEventsForCommit(events, startSeq, projectId) {
  assertArray(events, '事件批次')
  assert(events.length > 0, 'empty_commit', '提交批次至少需要一个事件。')
  const seenIds = new Set()
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    assertPlainObject(event, '事件', 'invalid_event')
    assert(event.projectId === projectId, 'wrong_project', '事件不属于当前项目。')
    assert(event.seq === startSeq + index, 'sequence_gap', '事件序号必须从 ' + startSeq + ' 连续递增。')
    if (event.schemaVersion !== undefined) {
      assert(
        Number.isSafeInteger(event.schemaVersion) && event.schemaVersion >= 1 && event.schemaVersion <= EVENT_SCHEMA_VERSION,
        'schema_too_new',
        '事件使用了更高版本的 schema（v' + String(event.schemaVersion) + '），当前仅支持 v' + EVENT_SCHEMA_VERSION + '。',
      )
    }
    if (event.id !== undefined) {
      assertNonEmptyString(event.id, '事件 ID', 'invalid_event')
      assert(!seenIds.has(event.id), 'duplicate_event_id', '同一批次的事件 ID 不能重复：' + event.id)
      seenIds.add(event.id)
    }
  }
}

function validateStoredEffect(effect, projectId) {
  assertPlainObject(effect, 'Outbox 记录', 'invalid_aggregate')
  assert(effect.projectId === projectId, 'invalid_aggregate', 'Outbox 记录不属于当前项目。')
  assertNonEmptyString(effect.id, 'Outbox ID', 'invalid_aggregate')
  assertNonEmptyString(effect.kind, 'Outbox kind', 'invalid_aggregate')
  assert(effect.target !== undefined && effect.target !== null, 'invalid_aggregate', 'Outbox 记录缺少 target。')
  assert(effect.payload !== undefined, 'invalid_aggregate', 'Outbox 记录缺少 payload。')
  assertNonEmptyString(effect.idempotencyKey, 'Outbox 幂等键', 'invalid_aggregate')
  assert(EFFECT_STATE_SET.has(effect.state), 'invalid_aggregate', 'Outbox 状态无效：' + effect.id)
  assert(Number.isSafeInteger(effect.attempts) && effect.attempts >= 0, 'invalid_aggregate', 'Outbox attempts 无效：' + effect.id)
  assertTimestamp(effect.nextAttemptAt, 'Outbox nextAttemptAt')
  if (effect.leaseUntil !== null && effect.leaseUntil !== undefined) {
    assertTimestamp(effect.leaseUntil, 'Outbox leaseUntil')
  }
  assertTimestamp(effect.createdAt, 'Outbox createdAt')
  assertTimestamp(effect.updatedAt, 'Outbox updatedAt')
  return structuredClone(effect)
}

function validateStoredTimer(timer, projectId) {
  assertPlainObject(timer, 'Timer 记录', 'invalid_aggregate')
  assert(timer.projectId === projectId, 'invalid_aggregate', 'Timer 记录不属于当前项目。')
  assertNonEmptyString(timer.id, 'Timer ID', 'invalid_aggregate')
  assertNonEmptyString(timer.kind, 'Timer kind', 'invalid_aggregate')
  assertNonEmptyString(timer.refId, 'Timer refId', 'invalid_aggregate')
  assertTimestamp(timer.dueAt, 'Timer dueAt')
  if (timer.firedAt !== null && timer.firedAt !== undefined) {
    assertTimestamp(timer.firedAt, 'Timer firedAt')
  }
  assertTimestamp(timer.createdAt, 'Timer createdAt')
  return structuredClone(timer)
}

function validateStoredOperation(operation, raw, eventIds, baseSeq) {
  assertPlainObject(operation, 'Operation 记录', 'invalid_aggregate')
  assert(operation.projectId === raw.projectId, 'invalid_aggregate', 'Operation 记录不属于当前项目。')
  assertNonEmptyString(operation.operationId, 'operationId', 'invalid_aggregate')
  assertNonEmptyString(operation.type, 'Operation 类型', 'invalid_aggregate')
  assertNonEmptyString(operation.requestHash, 'Operation requestHash', 'invalid_aggregate')
  assertArray(operation.eventIds, 'Operation eventIds')
  assert(Number.isSafeInteger(operation.commitSeq) && operation.commitSeq >= 1 && operation.commitSeq <= raw.commitSeq, 'invalid_aggregate', 'Operation commitSeq 无效：' + operation.operationId)
  assert(Number.isSafeInteger(operation.lastSeq) && operation.lastSeq >= 0 && operation.lastSeq <= raw.lastSeq, 'invalid_aggregate', 'Operation lastSeq 无效：' + operation.operationId)
  assertTimestamp(operation.at, 'Operation at')
  const seen = new Set()
  for (const eventId of operation.eventIds) {
    assertNonEmptyString(eventId, 'Operation eventId', 'invalid_aggregate')
    assert(!seen.has(eventId), 'invalid_aggregate', 'Operation 引用的事件重复：' + eventId)
    // Operation receipts are kept for idempotency after their events are
    // compacted into the base snapshot. A receipt may only lose its event
    // references when the whole batch sits in the compacted prefix.
    assert(
      eventIds.has(eventId) || operation.lastSeq <= baseSeq,
      'invalid_aggregate',
      'Operation 引用的事件不存在：' + eventId,
    )
    seen.add(eventId)
  }
  return structuredClone(operation)
}

/**
 * Rebuild the authoritative projection from the event log. The stored
 * snapshot is a cache and may be stale or missing; it is never trusted.
 */
export function recoverProjectAggregate(raw) {
  assertPlainObject(raw, '项目聚合', 'invalid_aggregate')
  assert(
    raw.schemaVersion === AGGREGATE_SCHEMA_VERSION
      || raw.schemaVersion === 2
      || raw.schemaVersion === LEGACY_AGGREGATE_SCHEMA_VERSION,
    'invalid_aggregate',
    '项目聚合版本不匹配。',
  )
  const legacy = raw.schemaVersion === LEGACY_AGGREGATE_SCHEMA_VERSION
  const eventSchemaVersion = raw.eventSchemaVersion === undefined || raw.eventSchemaVersion === null
    ? EVENT_SCHEMA_VERSION
    : raw.eventSchemaVersion
  assert(
    Number.isSafeInteger(eventSchemaVersion) && eventSchemaVersion >= 1 && eventSchemaVersion <= EVENT_SCHEMA_VERSION,
    'schema_too_new',
    '项目聚合使用了更高版本的事件 schema（v' + String(eventSchemaVersion) + '），当前仅支持 v' + EVENT_SCHEMA_VERSION + '。',
  )
  assertNonEmptyString(raw.projectId, '项目 ID', 'invalid_aggregate')
  assert(Number.isSafeInteger(raw.commitSeq) && raw.commitSeq >= 0, 'invalid_aggregate', 'commitSeq 无效。')
  assert(Number.isSafeInteger(raw.lastSeq) && raw.lastSeq >= 0, 'invalid_aggregate', 'lastSeq 无效。')
  assertArray(raw.events, '事件日志')
  assertArray(raw.outbox, 'Outbox')
  assertArray(raw.timers, 'Timers')
  assert(raw.operations === undefined || Array.isArray(raw.operations), 'invalid_aggregate', 'operations 必须是数组。')
  if (raw.committedAt !== null && raw.committedAt !== undefined) {
    assertTimestamp(raw.committedAt, 'committedAt')
  }

  const baseSeq = legacy ? 0 : (raw.baseSeq ?? 0)
  assert(Number.isSafeInteger(baseSeq) && baseSeq >= 0 && baseSeq <= raw.lastSeq, 'invalid_aggregate', 'baseSeq 无效。')
  let baseSnapshot = null
  let baseSnapshotHash = null
  if (baseSeq > 0) {
    assertPlainObject(raw.baseSnapshot, '基线快照', 'invalid_aggregate')
    assert(
      Number.isSafeInteger(raw.baseSnapshot.lastSeq) && raw.baseSnapshot.lastSeq === baseSeq,
      'invalid_aggregate',
      '基线快照序号与 baseSeq 不一致。',
    )
    try {
      assertProjectInvariants(raw.baseSnapshot)
    } catch (error) {
      fail('invalid_aggregate', '基线快照无效：' + (error?.message ?? String(error)))
    }
    assertNonEmptyString(raw.baseSnapshotHash, '基线快照摘要', 'invalid_aggregate')
    assert(raw.baseSnapshotHash === snapshotDigest(raw.baseSnapshot), 'invalid_aggregate', '基线快照摘要不匹配。')
    baseSnapshot = structuredClone(raw.baseSnapshot)
    baseSnapshotHash = raw.baseSnapshotHash
  } else {
    assert(raw.baseSnapshot === null || raw.baseSnapshot === undefined, 'invalid_aggregate', '没有 baseSeq 时不应存在基线快照。')
    assert(raw.baseSnapshotHash === null || raw.baseSnapshotHash === undefined, 'invalid_aggregate', '没有 baseSeq 时不应存在基线快照摘要。')
  }

  const compaction = legacy ? null : (raw.compaction ?? null)
  if (baseSeq > 0) {
    assert(compaction !== null && typeof compaction === 'object' && !Array.isArray(compaction), 'invalid_aggregate', '压缩基线缺少压缩记录。')
    assert(Number.isSafeInteger(compaction.baseSeq) && compaction.baseSeq === baseSeq, 'invalid_aggregate', '压缩记录的 baseSeq 不一致。')
  }
  if (compaction !== null) {
    assertPlainObject(compaction, '压缩记录', 'invalid_aggregate')
    assertTimestamp(compaction.at, '压缩时间')
  }
  const retentionSummary = raw.retentionSummary === undefined || raw.retentionSummary === null
    ? createEmptyRetentionSummary()
    : structuredClone(raw.retentionSummary)
  assertPlainObject(retentionSummary, '保留摘要', 'invalid_aggregate')
  const readModel = raw.readModel === undefined || raw.readModel === null ? null : structuredClone(raw.readModel)
  if (readModel !== null) assertPlainObject(readModel, '读模型记录', 'invalid_aggregate')

  let snapshot
  if (raw.events.length === 0) {
    if (baseSeq > 0) {
      assert(raw.lastSeq === baseSeq, 'invalid_aggregate', '没有保留事件时 lastSeq 必须等于 baseSeq。')
      snapshot = structuredClone(baseSnapshot)
    } else {
      assert(raw.lastSeq === 0, 'invalid_aggregate', '空事件日志不应有 lastSeq。')
      snapshot = createEmptyState()
    }
  } else {
    validateEventsForCommit(raw.events, baseSeq + 1, raw.projectId)
    snapshot = replayFrom(baseSeq > 0 ? baseSnapshot : createEmptyState(), raw.events)
    assert(snapshot.lastSeq === raw.lastSeq, 'invalid_aggregate', '事件序号与 lastSeq 不一致。')
  }

  const outbox = raw.outbox.map(effect => validateStoredEffect(effect, raw.projectId))
  const effectIds = new Set()
  const effectKeys = new Set()
  for (const effect of outbox) {
    assert(!effectIds.has(effect.id), 'invalid_aggregate', 'Outbox ID 重复：' + effect.id)
    assert(!effectKeys.has(effect.idempotencyKey), 'invalid_aggregate', 'Outbox 幂等键重复：' + effect.idempotencyKey)
    effectIds.add(effect.id)
    effectKeys.add(effect.idempotencyKey)
  }

  const timers = raw.timers.map(timer => validateStoredTimer(timer, raw.projectId))
  const timerIds = new Set()
  const timerKeys = new Set()
  for (const timer of timers) {
    const key = timer.kind + '\u0000' + timer.refId
    assert(!timerIds.has(timer.id), 'invalid_aggregate', 'Timer ID 重复：' + timer.id)
    assert(
      timerKeyCanRepeat(timer.kind) || !timerKeys.has(key),
      'invalid_aggregate',
      '同一 kind/refId 的 Timer 重复：' + timer.kind + '/' + timer.refId,
    )
    timerIds.add(timer.id)
    timerKeys.add(key)
  }

  const eventIds = new Set(raw.events.map(event => event.id).filter(Boolean))
  const operations = (raw.operations ?? []).map(operation => validateStoredOperation(operation, raw, eventIds, baseSeq))
  const operationIds = new Set()
  for (const operation of operations) {
    assert(!operationIds.has(operation.operationId), 'invalid_aggregate', 'Operation ID 重复：' + operation.operationId)
    operationIds.add(operation.operationId)
  }

  return {
    schemaVersion: AGGREGATE_SCHEMA_VERSION,
    eventSchemaVersion: EVENT_SCHEMA_VERSION,
    projectId: raw.projectId,
    commitSeq: raw.commitSeq,
    lastSeq: snapshot.lastSeq,
    events: structuredClone(raw.events),
    snapshot,
    baseSeq,
    baseSnapshot,
    baseSnapshotHash,
    compaction,
    retentionSummary,
    readModel,
    outbox,
    timers,
    operations,
    committedAt: raw.committedAt ?? null,
  }
}

function normalizeNewEffect(input, context) {
  assertPlainObject(input, 'Outbox 请求')
  const id = input.id ?? newId('effect')
  assertNonEmptyString(id, 'Outbox ID')
  assert(!context.effectIds.has(id), 'duplicate_effect', 'Outbox ID 已存在：' + id)
  assertNonEmptyString(input.kind, 'Outbox kind')
  assert(input.target !== undefined && input.target !== null, 'invalid_payload', 'Outbox 缺少 target。')
  const idempotencyKey = input.idempotencyKey ?? ('effect:' + id)
  assertNonEmptyString(idempotencyKey, 'Outbox 幂等键')
  assert(!context.effectKeys.has(idempotencyKey), 'duplicate_effect', 'Outbox 幂等键已存在：' + idempotencyKey)
  if (input.state !== undefined) {
    assert(input.state === 'pending', 'invalid_payload', '新提交的 Outbox 状态必须是 pending。')
  }
  if (input.attempts !== undefined) {
    assert(input.attempts === 0, 'invalid_payload', '新提交的 Outbox attempts 必须是 0。')
  }
  const nextAttemptAt = input.nextAttemptAt ?? context.now
  assertTimestamp(nextAttemptAt, 'Outbox nextAttemptAt')
  const record = {
    id,
    projectId: context.projectId,
    kind: input.kind,
    target: structuredClone(input.target),
    payload: structuredClone(input.payload ?? {}),
    idempotencyKey,
    state: 'pending',
    attempts: 0,
    nextAttemptAt,
    leaseUntil: null,
    lastError: null,
    createdAt: context.now,
    updatedAt: context.now,
  }
  context.effectIds.add(id)
  context.effectKeys.add(idempotencyKey)
  return record
}

function normalizeEffectUpdate(input, context) {
  assertPlainObject(input, 'Outbox 更新')
  assertNonEmptyString(input.id, 'Outbox ID')
  const existing = context.byId.get(input.id)
  assert(existing !== undefined, 'not_found', 'Outbox 记录不存在：' + input.id)
  assert(existing.state !== 'done' && existing.state !== 'failed', 'invalid_transition', 'Outbox 已处于终态：' + input.id)
  for (const field of Object.keys(input)) {
    assert(EFFECT_UPDATE_FIELDS.has(field), 'invalid_payload', 'Outbox 更新包含不支持的字段：' + field)
  }
  const next = structuredClone(existing)
  if (input.state !== undefined) {
    assert(EFFECT_STATE_SET.has(input.state), 'invalid_payload', 'Outbox 状态无效：' + input.state)
    const allowed = EFFECT_TRANSITIONS[existing.state] ?? new Set()
    assert(
      allowed.has(input.state),
      'invalid_transition',
      'Outbox 状态不能从 ' + existing.state + ' 变为 ' + input.state + '：' + input.id,
    )
    next.state = input.state
  }
  if (input.attempts !== undefined) {
    assert(
      Number.isSafeInteger(input.attempts) && input.attempts >= existing.attempts,
      'invalid_payload',
      'Outbox attempts 不能减少：' + input.id,
    )
    next.attempts = input.attempts
  }
  if (input.nextAttemptAt !== undefined) {
    assertTimestamp(input.nextAttemptAt, 'Outbox nextAttemptAt')
    next.nextAttemptAt = input.nextAttemptAt
  }
  if (input.leaseUntil !== undefined) {
    if (input.leaseUntil !== null) assertTimestamp(input.leaseUntil, 'Outbox leaseUntil')
    next.leaseUntil = input.leaseUntil
  }
  if (input.lastError !== undefined) {
    assert(input.lastError === null || typeof input.lastError === 'string', 'invalid_payload', 'Outbox lastError 必须是字符串或 null。')
    next.lastError = input.lastError
  }
  if (next.state === 'done' || next.state === 'failed') next.leaseUntil = null
  next.updatedAt = context.now
  context.byId.set(input.id, next)
  return next
}

function normalizeNewTimer(input, context) {
  assertPlainObject(input, 'Timer 请求')
  const id = input.id ?? newId('timer')
  assertNonEmptyString(id, 'Timer ID')
  assert(!context.timerIds.has(id), 'duplicate_timer', 'Timer ID 已存在：' + id)
  assertNonEmptyString(input.kind, 'Timer kind')
  assertNonEmptyString(input.refId, 'Timer refId')
  assertTimestamp(input.dueAt, 'Timer dueAt')
  if (input.firedAt !== undefined && input.firedAt !== null) {
    assert(false, 'invalid_payload', '新提交的 Timer 不能已经触发。')
  }
  const key = input.kind + '\u0000' + input.refId
  assert(
    timerKeyCanRepeat(input.kind) || !context.timerKeys.has(key),
    'duplicate_timer',
    '同一 kind/refId 的 Timer 已存在。',
  )
  const record = {
    id,
    projectId: context.projectId,
    kind: input.kind,
    refId: input.refId,
    dueAt: input.dueAt,
    firedAt: null,
    createdAt: context.now,
  }
  context.timerIds.add(id)
  context.timerKeys.add(key)
  return record
}

function normalizeTimerUpdate(input, context) {
  assertPlainObject(input, 'Timer 更新')
  assertNonEmptyString(input.id, 'Timer ID')
  const existing = context.byId.get(input.id)
  assert(existing !== undefined, 'not_found', 'Timer 记录不存在：' + input.id)
  for (const field of Object.keys(input)) {
    assert(TIMER_UPDATE_FIELDS.has(field), 'invalid_payload', 'Timer 更新包含不支持的字段：' + field)
  }
  const next = structuredClone(existing)
  if (input.firedAt !== undefined) {
    assertTimestamp(input.firedAt, 'Timer firedAt')
    assert(
      existing.firedAt === null || existing.firedAt === undefined,
      'invalid_transition',
      'Timer 已经触发：' + input.id,
    )
    next.firedAt = input.firedAt
  }
  context.byId.set(input.id, next)
  return next
}

function normalizeNewOperation(input, context) {
  assertPlainObject(input, 'Operation 请求')
  assertNonEmptyString(input.operationId, 'operationId')
  assert(!context.operationIds.has(input.operationId), 'duplicate_operation', 'operationId 已存在：' + input.operationId)
  assertNonEmptyString(input.type, 'Operation 类型')
  assertNonEmptyString(input.requestHash, 'Operation requestHash')
  const eventIds = input.eventIds ?? []
  assertArray(eventIds, 'Operation eventIds')
  const seen = new Set()
  for (const eventId of eventIds) {
    assertNonEmptyString(eventId, 'Operation eventId')
    assert(!seen.has(eventId), 'invalid_payload', 'Operation 引用的事件重复：' + eventId)
    assert(context.eventIds.has(eventId), 'invalid_payload', 'Operation 引用了本次提交之外的事件：' + eventId)
    seen.add(eventId)
  }
  const record = {
    projectId: context.projectId,
    operationId: input.operationId,
    type: input.type,
    requestHash: input.requestHash,
    eventIds: [...eventIds],
    result: input.result === undefined ? null : structuredClone(input.result),
    commitSeq: context.commitSeq,
    lastSeq: context.lastSeq,
    at: context.now,
  }
  context.operationIds.add(input.operationId)
  return record
}

/**
 * Build a read-only view of a record written by a newer plugin version. Only
 * the already-materialized projection is exposed; the record is never
 * rewritten and all write entry points refuse commands. Unknown records
 * without a readable snapshot fail loudly instead of guessing.
 */
function readOnlyAggregateFromRaw(raw, projectId) {
  assertPlainObject(raw, '项目聚合', 'invalid_aggregate')
  assert(raw.projectId === projectId, 'invalid_aggregate', '存储记录属于其他项目。')
  const storedVersion = Number.isSafeInteger(raw.schemaVersion) ? raw.schemaVersion : null
  if (!isPlainObject(raw.snapshot)) {
    throw new CommitError(
      'schema_too_new',
      '数据由更高版本插件写入（v' + String(storedVersion) + '，当前支持 v' + AGGREGATE_SCHEMA_VERSION + '），且缺少可读快照，无法只读加载。',
      { reason: 'snapshot_unavailable', storedVersion, supportedVersion: AGGREGATE_SCHEMA_VERSION },
    )
  }
  return {
    schemaVersion: raw.schemaVersion,
    eventSchemaVersion: raw.eventSchemaVersion ?? null,
    projectId,
    commitSeq: Number.isSafeInteger(raw.commitSeq) ? raw.commitSeq : 0,
    lastSeq: Number.isSafeInteger(raw.lastSeq) ? raw.lastSeq : 0,
    events: Array.isArray(raw.events) ? structuredClone(raw.events) : [],
    snapshot: structuredClone(raw.snapshot),
    baseSeq: Number.isSafeInteger(raw.baseSeq) ? raw.baseSeq : 0,
    baseSnapshot: raw.baseSnapshot ?? null,
    baseSnapshotHash: raw.baseSnapshotHash ?? null,
    compaction: raw.compaction ?? null,
    retentionSummary: raw.retentionSummary === undefined || raw.retentionSummary === null
      ? createEmptyRetentionSummary()
      : structuredClone(raw.retentionSummary),
    readModel: raw.readModel ?? null,
    outbox: Array.isArray(raw.outbox) ? structuredClone(raw.outbox) : [],
    timers: Array.isArray(raw.timers) ? structuredClone(raw.timers) : [],
    operations: Array.isArray(raw.operations) ? structuredClone(raw.operations) : [],
    committedAt: raw.committedAt ?? null,
  }
}

export class CommitStore {
  constructor({ storage, projectId, key, now = () => new Date().toISOString(), pluginVersion = null }) {
    assert(storage !== null && typeof storage === 'object', 'invalid_storage', 'CommitStore 需要 storage。')
    assert(typeof storage.read === 'function' && typeof storage.write === 'function', 'invalid_storage', 'storage 必须提供 read/write。')
    assertNonEmptyString(projectId, '项目 ID')
    assertNonEmptyString(key ?? ('project/' + projectId), '聚合键')
    assert(typeof now === 'function', 'invalid_clock', 'now 必须是函数。')
    this.storage = storage
    this.projectId = projectId
    this.key = key ?? ('project/' + projectId)
    this.now = now
    this.pluginVersion = pluginVersion ?? null
    this.aggregate = createEmptyAggregate(projectId)
    this.readOnly = null
    this.migrationRecord = null
    this.loaded = false
    this.queue = Promise.resolve()
  }

  /**
   * Load the committed aggregate. A missing record is an empty aggregate; an
   * older aggregate is backed up and migrated before commands are accepted; a
   * newer aggregate is loaded read-only and all writes are refused.
   */
  async open() {
    const raw = await this.storage.read(this.key)
    this.readOnly = null
    this.migrationRecord = null
    if (raw === undefined || raw === null) {
      this.aggregate = createEmptyAggregate(this.projectId)
      this.loaded = true
      return structuredClone(this.aggregate)
    }
    assertPlainObject(raw, '项目聚合', 'invalid_aggregate')
    const storedVersion = raw.schemaVersion
    if (Number.isSafeInteger(storedVersion) && storedVersion > AGGREGATE_SCHEMA_VERSION) {
      const aggregate = readOnlyAggregateFromRaw(raw, this.projectId)
      this.migrationRecord = await readMigrationRecord(this.storage, this.projectId)
      this.readOnly = {
        reason: 'schema_too_new',
        storedVersion,
        supportedVersion: AGGREGATE_SCHEMA_VERSION,
      }
      this.aggregate = aggregate
      this.loaded = true
      return structuredClone(aggregate)
    }
    const recovered = recoverProjectAggregate(raw)
    assert(recovered.projectId === this.projectId, 'project_mismatch', '存储记录属于其他项目。')
    const record = await readMigrationRecord(this.storage, this.projectId)
    if (storedVersion < AGGREGATE_SCHEMA_VERSION) {
      this.migrationRecord = await this.persistMigration(raw, recovered)
    } else if (record?.status === 'in_progress' && record.toVersion === AGGREGATE_SCHEMA_VERSION) {
      const completed = {
        ...record,
        status: 'complete',
        completedAt: this.now(),
        toCommitSeq: recovered.commitSeq,
        toLastSeq: recovered.lastSeq,
      }
      await writeMigrationRecord(this.storage, this.projectId, completed)
      this.migrationRecord = completed
    } else {
      this.migrationRecord = record
    }
    this.aggregate = recovered
    this.loaded = true
    return structuredClone(recovered)
  }

  /**
   * Write the backup and migration record before replacing the stored record
   * with the migrated aggregate, then mark the record complete. A crash between
   * steps leaves either the old record (retried next open) or a complete
   * migration with an in-progress record that the next open reconciles.
   */
  async persistMigration(raw, recovered) {
    const at = this.now()
    const fromVersion = raw.schemaVersion
    const backupKey = migrationBackupKey(this.projectId)
    const backup = createMigrationBackup(raw, {
      projectId: this.projectId,
      fromVersion,
      toVersion: AGGREGATE_SCHEMA_VERSION,
      at,
      pluginVersion: this.pluginVersion,
    })
    const record = createMigrationRecord({
      projectId: this.projectId,
      fromVersion,
      toVersion: AGGREGATE_SCHEMA_VERSION,
      fromCommitSeq: Number.isSafeInteger(raw.commitSeq) ? raw.commitSeq : 0,
      fromLastSeq: Number.isSafeInteger(raw.lastSeq) ? raw.lastSeq : 0,
      toCommitSeq: recovered.commitSeq,
      toLastSeq: recovered.lastSeq,
      startedAt: at,
      pluginVersion: this.pluginVersion,
      backup: { key: backupKey, digest: backup.digest, bytes: backup.bytes },
      outboxDigest: valueDigest(recovered.outbox ?? []),
      timersDigest: valueDigest(recovered.timers ?? []),
    })
    try {
      await this.storage.write(backupKey, backup)
      await writeMigrationRecord(this.storage, this.projectId, record)
      await this.storage.write(this.key, structuredClone(recovered))
      const completed = { ...record, status: 'complete', completedAt: this.now() }
      await writeMigrationRecord(this.storage, this.projectId, completed)
      return completed
    } catch (error) {
      this.loaded = false
      throw error
    }
  }

  assertWritable() {
    if (this.readOnly === null) return
    if (this.readOnly.reason === 'schema_too_new') {
      throw new CommitError(
        'schema_too_new',
        '数据由更高版本插件写入（v' + this.readOnly.storedVersion + '，当前支持 v' + this.readOnly.supportedVersion + '），当前处于只读模式，已拒绝写入。',
        { ...this.readOnly },
      )
    }
    throw new CommitError(
      'read_only',
      '当前数据处于只读模式（' + (this.readOnly.reason === 'rolled_back' ? '已回滚迁移，请切换到上一版本插件后重启' : this.readOnly.reason) + '），已拒绝写入。',
      { ...this.readOnly },
    )
  }

  dataVersionInfo() {
    if (!this.loaded) throw new CommitError('not_loaded', '项目聚合尚未加载。')
    const storedVersion = this.readOnly?.storedVersion ?? this.aggregate.schemaVersion
    const rollback = this.readOnly === null
      ? rollbackAvailability(this.aggregate, this.migrationRecord)
      : { available: false, reason: this.readOnly.reason }
    return {
      aggregateSchemaVersion: AGGREGATE_SCHEMA_VERSION,
      supportedAggregateSchemaVersions: [...SUPPORTED_AGGREGATE_SCHEMA_VERSIONS],
      eventSchemaVersion: EVENT_SCHEMA_VERSION,
      storedAggregateVersion: storedVersion,
      mode: this.readOnly === null ? 'read_write' : 'read_only',
      readOnlyReason: this.readOnly?.reason ?? null,
      migration: summarizeMigrationRecord(this.migrationRecord),
      backupAvailable: Boolean(this.migrationRecord?.backup),
      rollback,
    }
  }

  /**
   * Restore the pre-migration backup only while no commit happened after the
   * migration. The current process then stays read-only until the owner
   * switches to the previous plugin version or restarts on the old record.
   */
  rollbackMigration({ reason = 'owner' } = {}) {
    const run = this.queue.then(() => this.rollbackMigrationInternal({ reason }))
    this.queue = run.catch(() => {})
    return run
  }

  async rollbackMigrationInternal({ reason }) {
    if (!this.loaded) await this.open()
    const record = this.migrationRecord
    const availability = this.readOnly === null
      ? rollbackAvailability(this.aggregate, record)
      : { available: false, reason: this.readOnly.reason }
    if (!availability.available) {
      throw new CommitError(
        'rollback_unavailable',
        '当前无法在插件内回滚迁移（' + availability.reason + '）；请停止 DSH 并从 DSH_HOME 备份恢复。',
        availability,
      )
    }
    this.assertWritable()
    const backup = await this.storage.read(record.backup.key)
    if (!isPlainObject(backup) || backup.format !== MIGRATION_BACKUP_FORMAT || backup.projectId !== this.projectId || !isPlainObject(backup.raw)) {
      throw new CommitError('rollback_unavailable', '迁移前备份缺失或格式无效。', { reason: 'backup_missing' })
    }
    if (typeof backup.digest === 'string' && valueDigest(backup.raw) !== backup.digest) {
      throw new CommitError('rollback_unavailable', '迁移前备份摘要不匹配，已拒绝回滚。', { reason: 'backup_digest_mismatch' })
    }
    let restoredView
    try {
      restoredView = recoverProjectAggregate(backup.raw)
    } catch (error) {
      throw new CommitError('rollback_unavailable', '迁移前备份无法读取：' + (error?.message ?? String(error)), { reason: 'backup_invalid' })
    }
    assert(restoredView.projectId === this.projectId, 'project_mismatch', '迁移前备份属于其他项目。')
    const at = this.now()
    const pending = { ...record, status: 'rollback_pending', rollbackStartedAt: at, rollbackReason: reason }
    const rolledBack = {
      ...pending,
      status: 'rolled_back',
      rolledBackAt: at,
      rolledBackToVersion: backup.raw.schemaVersion ?? record.fromVersion,
    }
    try {
      await writeMigrationRecord(this.storage, this.projectId, pending)
      await this.storage.write(this.key, structuredClone(backup.raw))
      await writeMigrationRecord(this.storage, this.projectId, rolledBack)
    } catch (error) {
      this.loaded = false
      throw error
    }
    this.aggregate = restoredView
    this.migrationRecord = rolledBack
    this.readOnly = {
      reason: 'rolled_back',
      storedVersion: backup.raw.schemaVersion ?? record.fromVersion,
      supportedVersion: AGGREGATE_SCHEMA_VERSION,
    }
    this.loaded = true
    return {
      rolledBack: true,
      fromVersion: record.fromVersion,
      toVersion: backup.raw.schemaVersion ?? record.fromVersion,
      at,
      readOnly: true,
    }
  }

  current() {
    return structuredClone(this.aggregate)
  }

  /**
   * Read-only access to the in-memory aggregate for callers that build a
   * bounded view and finish synchronously before any queued write can run.
   * Callers must never mutate the returned object.
   */
  peek() {
    if (!this.loaded) throw new CommitError('not_loaded', '项目聚合尚未加载。')
    return this.aggregate
  }

  async ensureLoaded() {
    if (!this.loaded) await this.open()
  }

  /**
   * Appends one event batch and its outbox/timers with a single storage write.
   * If the write throws, the store is marked unloaded so the next operation
   * re-reads the durable record instead of continuing from a stale projection.
   */
  commit(input) {
    const run = this.queue.then(() => this.commitInternal(input))
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * Update only existing Outbox records without adding an event or operation.
   * This is internal worker bookkeeping; event revision and projection stay unchanged.
   */
  updateEffects(effectUpdates) {
    const run = this.queue.then(() => this.updateEffectsInternal(effectUpdates))
    this.queue = run.catch(() => {})
    return run
  }

  async commitInternal(input) {
    if (!this.loaded) await this.open()
    this.assertWritable()
    assertPlainObject(input, '提交请求')
    const events = input.events
    assertArray(events, '事件批次')
    const effectsInput = input.effects ?? []
    const effectUpdatesInput = input.effectUpdates ?? []
    const timersInput = input.timers ?? []
    const timerUpdatesInput = input.timerUpdates ?? []
    const operationsInput = input.operations ?? []
    assertArray(effectsInput, 'Outbox 批次')
    assertArray(effectUpdatesInput, 'Outbox 更新批次')
    assertArray(timersInput, 'Timer 批次')
    assertArray(timerUpdatesInput, 'Timer 更新批次')
    assertArray(operationsInput, 'Operation 批次')
    validateEventsForCommit(events, this.aggregate.lastSeq + 1, this.projectId)

    const committedAt = this.now()
    assertTimestamp(committedAt, '提交时间')
    const next = structuredClone(this.aggregate)
    applyEventsInPlace(next.snapshot, events)
    assert(next.snapshot.lastSeq === events[events.length - 1].seq, 'sequence_gap', '事件投影序号与批次不一致。')

    const effectIds = new Set(next.outbox.map(item => item.id))
    const effectKeys = new Set(next.outbox.map(item => item.idempotencyKey))
    const timerIds = new Set(next.timers.map(item => item.id))
    const timerKeys = new Set(next.timers.map(item => item.kind + '\u0000' + item.refId))
    const effects = effectsInput.map(item => normalizeNewEffect(item, {
      projectId: this.projectId,
      now: committedAt,
      effectIds,
      effectKeys,
    }))
    const timers = timersInput.map(item => normalizeNewTimer(item, {
      projectId: this.projectId,
      now: committedAt,
      timerIds,
      timerKeys,
    }))
    const operationIds = new Set(next.operations.map(item => item.operationId))
    const operationEventIds = new Set(events.map(event => event.id).filter(Boolean))
    const nextCommitSeq = next.commitSeq + 1
    const operations = operationsInput.map(item => normalizeNewOperation(item, {
      projectId: this.projectId,
      now: committedAt,
      operationIds,
      eventIds: operationEventIds,
      commitSeq: nextCommitSeq,
      lastSeq: next.snapshot.lastSeq,
    }))

    const combinedOutbox = [...next.outbox, ...effects]
    const effectById = new Map(combinedOutbox.map(effect => [effect.id, effect]))
    const updatedEffects = effectUpdatesInput.map(update => normalizeEffectUpdate(update, {
      now: committedAt,
      byId: effectById,
    }))
    const combinedTimers = [...next.timers, ...timers]
    const timerById = new Map(combinedTimers.map(timer => [timer.id, timer]))
    const updatedTimers = timerUpdatesInput.map(update => normalizeTimerUpdate(update, {
      byId: timerById,
    }))
    next.events.push(...structuredClone(events))
    next.outbox = combinedOutbox.map(effect => effectById.get(effect.id))
    next.timers = combinedTimers.map(timer => timerById.get(timer.id))
    next.operations.push(...operations)
    next.lastSeq = next.snapshot.lastSeq
    next.commitSeq = nextCommitSeq
    next.committedAt = committedAt

    // Retention is applied in the same atomic write as the new events so a
    // crash can never leave an event log that exceeds its configured bound.
    const retention = compactAggregate(next, { now: committedAt, trigger: 'auto' })
    if (retention.compacted) {
      next.events = retention.aggregate.events
      next.baseSeq = retention.aggregate.baseSeq
      next.baseSnapshot = retention.aggregate.baseSnapshot
      next.baseSnapshotHash = retention.aggregate.baseSnapshotHash
      next.compaction = retention.aggregate.compaction
      next.retentionSummary = retention.aggregate.retentionSummary
      next.readModel = retention.aggregate.readModel
      next.snapshot = retention.aggregate.snapshot
    }
    const operationPruning = pruneOperationReceipts(next, {
      now: committedAt,
      preserveOperationIds: new Set(operations.map(operation => operation.operationId)),
    })
    if (operationPruning.changed) {
      next.operations = operationPruning.aggregate.operations
      next.retentionSummary = operationPruning.aggregate.retentionSummary
      next.readModel = operationPruning.aggregate.readModel
    }

    try {
      await this.storage.write(this.key, structuredClone(next))
    } catch (error) {
      this.loaded = false
      throw error
    }
    this.aggregate = next
    return {
      aggregate: structuredClone(next),
      effects: structuredClone(effects),
      effectUpdates: structuredClone(updatedEffects),
      timers: structuredClone(timers),
      timerUpdates: structuredClone(updatedTimers),
      operations: structuredClone(operations),
    }
  }

  async updateEffectsInternal(effectUpdates) {
    if (!this.loaded) await this.open()
    this.assertWritable()
    assertArray(effectUpdates, 'Outbox 更新批次')
    assert(effectUpdates.length > 0, 'empty_outbox_update', 'Outbox 更新批次不能为空。')
    const updatedAt = this.now()
    assertTimestamp(updatedAt, 'Outbox 更新时间')
    const next = structuredClone(this.aggregate)
    const effectById = new Map(next.outbox.map(effect => [effect.id, effect]))
    const updatedEffects = effectUpdates.map(update => normalizeEffectUpdate(update, {
      now: updatedAt,
      byId: effectById,
    }))
    next.outbox = next.outbox.map(effect => effectById.get(effect.id))
    next.committedAt = updatedAt
    try {
      await this.storage.write(this.key, structuredClone(next))
    } catch (error) {
      this.loaded = false
      throw error
    }
    this.aggregate = next
    return {
      aggregate: structuredClone(next),
      effectUpdates: structuredClone(updatedEffects),
    }
  }

  /**
   * Apply the retention policy immediately without appending an event. Used by
   * the owner's "refresh retention" maintenance action and by tests that need
   * a deterministic clock jump without another commit.
   */
  compact({ now, trigger = 'owner' } = {}) {
    const run = this.queue.then(() => this.compactInternal({ now, trigger }))
    this.queue = run.catch(() => {})
    return run
  }

  async compactInternal({ now, trigger }) {
    if (!this.loaded) await this.open()
    this.assertWritable()
    const at = now ?? this.now()
    assertTimestamp(at, '压缩时间')
    const result = compactAggregate(this.aggregate, {
      now: at,
      trigger,
      policyRetention: this.aggregate.snapshot?.policy?.retention,
    })
    let next = result.compacted ? result.aggregate : this.aggregate
    const operationPruning = pruneOperationReceipts(next, { now: at })
    if (operationPruning.changed) next = operationPruning.aggregate
    const summary = {
      compacted: result.compacted,
      trigger,
      policy: result.policy,
      baseSeq: result.baseSeq,
      droppedEvents: result.droppedEvents,
      retainedEvents: result.retainedEvents,
      droppedFromSeq: result.droppedFromSeq ?? null,
      droppedToSeq: result.droppedToSeq ?? null,
      droppedByType: result.droppedByType ?? {},
      triggers: result.triggers ?? [],
      prunedOperations: operationPruning.prunedOperations,
    }
    if (!result.compacted && !operationPruning.changed) return summary
    try {
      await this.storage.write(this.key, structuredClone(next))
    } catch (error) {
      this.loaded = false
      throw error
    }
    this.aggregate = next
    return {
      ...summary,
      compactions: next.retentionSummary?.compactions ?? 0,
      compactedEvents: next.retentionSummary?.compactedEvents ?? 0,
      lastCompactedAt: next.retentionSummary?.lastCompactedAt ?? null,
      lastPrunedAt: next.retentionSummary?.lastPrunedAt ?? null,
      totalPrunedOperations: next.retentionSummary?.prunedOperations ?? 0,
    }
  }

  /**
   * Recompute the projection from the base snapshot plus retained events and
   * persist it. The stored projection is always a cache; this operation also
   * verifies invariants and records the digest of the rebuilt read model.
   */
  rebuildReadModel({ now } = {}) {
    const run = this.queue.then(() => this.rebuildReadModelInternal({ now }))
    this.queue = run.catch(() => {})
    return run
  }

  async rebuildReadModelInternal({ now }) {
    if (!this.loaded) await this.open()
    this.assertWritable()
    const at = now ?? this.now()
    assertTimestamp(at, '重建时间')
    let rebuilt
    try {
      rebuilt = replayFrom(
        (this.aggregate.baseSeq ?? 0) > 0 ? this.aggregate.baseSnapshot : createEmptyState(),
        this.aggregate.events ?? [],
      )
      assertProjectInvariants(rebuilt)
    } catch (error) {
      throw new CommitError('invalid_aggregate', '无法从事件重建读模型：' + (error?.message ?? String(error)))
    }
    const digest = snapshotDigest(rebuilt)
    const changed = stableStringify(rebuilt) !== stableStringify(this.aggregate.snapshot)
    const next = structuredClone(this.aggregate)
    next.snapshot = rebuilt
    next.readModel = {
      rebuiltAt: at,
      baseSeq: next.baseSeq ?? 0,
      eventsReplayed: next.events.length,
      digest,
      changed,
    }
    try {
      await this.storage.write(this.key, structuredClone(next))
    } catch (error) {
      this.loaded = false
      throw error
    }
    this.aggregate = next
    return {
      rebuilt: true,
      changed,
      baseSeq: next.baseSeq ?? 0,
      eventsReplayed: next.events.length,
      digest,
      at,
      readModel: structuredClone(next.readModel),
    }
  }
}
