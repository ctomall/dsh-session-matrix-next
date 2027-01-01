import { createHash } from 'node:crypto'
import { applyEvent, createEmptyState } from '../domain/model.js'

export const DEFAULT_RETENTION_POLICY = Object.freeze({
  eventMaxAgeDays: 30,
  eventMaxEvents: 20_000,
})

const DAY_MS = 86_400_000

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function stableStringify(value) {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

/** Digest of the authoritative state used to protect a compacted base snapshot. */
export function snapshotDigest(state) {
  return 'sha256:' + createHash('sha256').update(stableStringify(state)).digest('hex')
}

export function createEmptyRetentionSummary() {
  return {
    compactions: 0,
    compactedEvents: 0,
    byType: {},
    lastCompactedAt: null,
    lastBaseSeq: 0,
    lastDroppedFromSeq: null,
    lastDroppedToSeq: null,
  }
}

export function normalizeRetentionPolicy(policyRetention) {
  const raw = isPlainObject(policyRetention) ? policyRetention : {}
  const eventMaxAgeDays = Number.isSafeInteger(raw.eventMaxAgeDays) && raw.eventMaxAgeDays >= 0
    ? raw.eventMaxAgeDays
    : DEFAULT_RETENTION_POLICY.eventMaxAgeDays
  const eventMaxEvents = Number.isSafeInteger(raw.eventMaxEvents) && raw.eventMaxEvents >= 0
    ? raw.eventMaxEvents
    : DEFAULT_RETENTION_POLICY.eventMaxEvents
  return { eventMaxAgeDays, eventMaxEvents }
}

export function replayFrom(baseSnapshot, events) {
  let state = structuredClone(baseSnapshot)
  for (const event of events) state = applyEvent(state, event)
  return state
}

export function rebuildSnapshot(aggregate) {
  const baseSeq = Number.isSafeInteger(aggregate?.baseSeq) ? aggregate.baseSeq : 0
  const base = baseSeq > 0
    ? aggregate.baseSnapshot
    : createEmptyState()
  if (!isPlainObject(base)) throw new Error('项目基线快照缺失。')
  const events = Array.isArray(aggregate.events) ? aggregate.events : []
  return replayFrom(base, events)
}

/**
 * Pick the newest event seq that can be compacted without splitting one
 * command's event batch. Operation receipts remain valid because an operation
 * either has all of its events retained or all of them inside the base snapshot.
 */
export function safeCompactionBase(aggregate, candidateBaseSeq) {
  if (!Number.isSafeInteger(candidateBaseSeq) || candidateBaseSeq <= 0) return 0
  const events = Array.isArray(aggregate.events) ? aggregate.events : []
  const operations = Array.isArray(aggregate.operations) ? aggregate.operations : []
  const seqById = new Map()
  for (const event of events) {
    if (typeof event?.id === 'string' && Number.isSafeInteger(event?.seq)) seqById.set(event.id, event.seq)
  }
  let base = candidateBaseSeq
  let changed = true
  while (changed) {
    changed = false
    for (const operation of operations) {
      const eventIds = Array.isArray(operation?.eventIds) ? operation.eventIds : []
      if (eventIds.length === 0) continue
      const seqs = eventIds.map(id => seqById.get(id)).filter(Number.isSafeInteger)
      // Operations whose events were already compacted are not candidates here.
      if (seqs.length !== eventIds.length) continue
      const minSeq = Math.min(...seqs)
      const maxSeq = Math.max(...seqs)
      if (minSeq <= base && maxSeq > base) {
        base = minSeq - 1
        changed = true
      }
    }
  }
  return Math.max(base, 0)
}

export function planCompaction(aggregate, policyRetention, now) {
  const policy = normalizeRetentionPolicy(policyRetention)
  const events = Array.isArray(aggregate.events) ? aggregate.events : []
  if (events.length === 0) {
    return { policy, dropCount: 0, candidateBaseSeq: 0, triggers: [] }
  }
  const nowMs = Date.parse(now)
  let ageDrop = 0
  if (policy.eventMaxAgeDays > 0 && Number.isFinite(nowMs)) {
    const cutoff = nowMs - policy.eventMaxAgeDays * DAY_MS
    while (ageDrop < events.length) {
      const at = Date.parse(events[ageDrop]?.at)
      if (!Number.isFinite(at) || at >= cutoff) break
      ageDrop += 1
    }
  }
  const countDrop = policy.eventMaxEvents > 0
    ? Math.max(0, events.length - policy.eventMaxEvents)
    : 0
  const dropCount = Math.max(ageDrop, countDrop)
  const triggers = []
  if (ageDrop > 0) triggers.push('age')
  if (dropCount > ageDrop) triggers.push('count')
  if (dropCount === 0) return { policy, dropCount: 0, candidateBaseSeq: 0, triggers: [] }
  const candidateBaseSeq = events[dropCount - 1]?.seq ?? 0
  return { policy, dropCount, candidateBaseSeq, triggers }
}

function addTypeCounts(target, source) {
  const next = { ...(isPlainObject(target) ? target : {}) }
  for (const [type, count] of Object.entries(source)) {
    next[type] = (Number.isSafeInteger(next[type]) ? next[type] : 0) + count
  }
  return next
}

/**
 * Fold the prefix of the event log into a base snapshot plus a bounded summary.
 * The current snapshot is left untouched; retained events are still replayed
 * from the base snapshot on recovery.
 */
export function compactAggregate(aggregate, { now, trigger = 'auto', policyRetention } = {}) {
  const nowIso = typeof now === 'string' && !Number.isNaN(Date.parse(now)) ? now : new Date().toISOString()
  const policy = normalizeRetentionPolicy(policyRetention ?? aggregate.snapshot?.policy?.retention)
  const events = Array.isArray(aggregate.events) ? aggregate.events : []
  const plan = planCompaction(aggregate, policy, nowIso)
  if (plan.dropCount === 0) {
    return {
      compacted: false,
      aggregate,
      policy,
      triggers: [],
      baseSeq: Number.isSafeInteger(aggregate.baseSeq) ? aggregate.baseSeq : 0,
      droppedEvents: 0,
      retainedEvents: events.length,
    }
  }
  const currentBaseSeq = Number.isSafeInteger(aggregate.baseSeq) ? aggregate.baseSeq : 0
  const baseSeq = safeCompactionBase(aggregate, plan.candidateBaseSeq)
  if (baseSeq <= currentBaseSeq) {
    return {
      compacted: false,
      aggregate,
      policy,
      triggers: [],
      baseSeq: currentBaseSeq,
      droppedEvents: 0,
      retainedEvents: events.length,
    }
  }
  const dropped = events.filter(event => event.seq <= baseSeq)
  const retained = events.filter(event => event.seq > baseSeq)
  const baseSnapshot = currentBaseSeq > 0
    ? replayFrom(aggregate.baseSnapshot, dropped)
    : replayFrom(createEmptyState(), dropped)
  if (baseSnapshot.lastSeq !== baseSeq) {
    throw new Error('压缩后的基线快照序号与基线事件不一致。')
  }
  const byType = {}
  for (const event of dropped) byType[event.type] = (byType[event.type] ?? 0) + 1
  const next = structuredClone(aggregate)
  next.events = retained
  next.baseSeq = baseSeq
  next.baseSnapshot = baseSnapshot
  next.baseSnapshotHash = snapshotDigest(baseSnapshot)
  next.compaction = {
    at: nowIso,
    trigger,
    baseSeq,
    droppedEvents: dropped.length,
    droppedFromSeq: dropped[0]?.seq ?? null,
    droppedToSeq: dropped[dropped.length - 1]?.seq ?? null,
    retainedEvents: retained.length,
    droppedByType: byType,
    policy,
  }
  const previous = isPlainObject(aggregate.retentionSummary)
    ? aggregate.retentionSummary
    : createEmptyRetentionSummary()
  next.retentionSummary = {
    compactions: (Number.isSafeInteger(previous.compactions) ? previous.compactions : 0) + 1,
    compactedEvents: (Number.isSafeInteger(previous.compactedEvents) ? previous.compactedEvents : 0) + dropped.length,
    byType: addTypeCounts(previous.byType, byType),
    lastCompactedAt: nowIso,
    lastBaseSeq: baseSeq,
    lastDroppedFromSeq: dropped[0]?.seq ?? null,
    lastDroppedToSeq: dropped[dropped.length - 1]?.seq ?? null,
  }
  return {
    compacted: true,
    aggregate: next,
    policy,
    triggers: plan.triggers,
    baseSeq,
    droppedEvents: dropped.length,
    retainedEvents: retained.length,
    droppedFromSeq: dropped[0]?.seq ?? null,
    droppedToSeq: dropped[dropped.length - 1]?.seq ?? null,
    droppedByType: byType,
  }
}
