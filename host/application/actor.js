import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { CommandError } from './errors.js'
import { getCommandDefinition, generateId } from './commands.js'
import { planDeliveryReconciliation } from './maintenance.js'
import { buildExceptionNotification } from './notifications.js'
import { describeError } from '../infra/structured-log.js'
import { EVENT_SCHEMA_VERSION } from '../infra/data-version.js'
import {
  applyEvents,
  budgetStatus,
  planAutoAssignments,
  planAutoPlanRuns,
  planAutoReviews,
  planDependencyUnlocks,
  planExecutionGates,
  slaPolicyOf,
  workItemExceptionSpec,
} from '../domain/model.js'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assert(condition, code, message, details) {
  if (!condition) throw new CommandError(code, message, details)
}

function stableStringify(value) {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stableStringify(value[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

function compareText(left, right) {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function requestHash(type, payload, expectedRevision) {
  return createHash('sha256')
    .update(stableStringify({ type, payload, expectedRevision: expectedRevision ?? null }))
    .digest('hex')
}

function eventIdFor(projectId, operationId, index) {
  return 'evt_' + createHash('sha256')
    .update(projectId)
    .update('\u0000')
    .update(operationId)
    .update('\u0000')
    .update(String(index))
    .digest('hex')
    .slice(0, 24)
}

function validateCommand(command) {
  assert(isPlainObject(command), 'invalid_command', '命令必须是对象。')
  assert(typeof command.type === 'string' && command.type.trim().length > 0, 'invalid_command', '命令 type 必须是非空字符串。')
  assert(typeof command.operationId === 'string' && command.operationId.trim().length > 0, 'invalid_command', '命令 operationId 必须是非空字符串。')
  assert(command.operationId.length <= 200, 'invalid_command', 'operationId 不能超过 200 个字符。')
  if (command.expectedRevision !== undefined) {
    assert(Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0, 'invalid_command', 'expectedRevision 必须是非负整数。')
  }
  const definition = getCommandDefinition(command.type)
  assert(definition !== undefined, 'unknown_command', '未知命令：' + command.type)
  const payload = command.payload ?? {}
  assert(isPlainObject(payload), 'invalid_command', '命令 payload 必须是对象。')
  let actor = { kind: 'owner', id: 'owner' }
  if (command.actor !== undefined) {
    assert(isPlainObject(command.actor), 'invalid_command', '命令 actor 必须是对象。')
    assert(typeof command.actor.kind === 'string' && command.actor.kind.trim().length > 0, 'invalid_command', 'actor.kind 必须是非空字符串。')
    assert(typeof command.actor.id === 'string' && command.actor.id.trim().length > 0, 'invalid_command', 'actor.id 必须是非空字符串。')
    actor = { kind: command.actor.kind, id: command.actor.id }
  }
  const hash = requestHash(command.type, payload, command.expectedRevision)
  return { definition, payload, actor, hash }
}

function planEffects(snapshot, eventSpecs) {
  const effects = []
  for (const spec of eventSpecs) {
    if (spec.type === 'workItem.assigned' || spec.type === 'workItem.claimed') {
      const seat = snapshot.seats[spec.payload.seatId]
      effects.push({
        id: 'effect_deliver_' + spec.payload.runId,
        kind: 'run.deliver',
        target: { seatId: spec.payload.seatId, sessionId: seat?.sessionId ?? null },
        payload: { runId: spec.payload.runId, workItemId: spec.payload.id, kind: 'execute' },
        idempotencyKey: 'deliver:' + spec.payload.runId,
      })
    } else if (spec.type === 'review.requested') {
      const seat = snapshot.seats[spec.payload.reviewerSeatId]
      effects.push({
        id: 'effect_deliver_' + spec.payload.reviewRunId,
        kind: 'run.deliver',
        target: { seatId: spec.payload.reviewerSeatId, sessionId: seat?.sessionId ?? null },
        payload: { runId: spec.payload.reviewRunId, workItemId: spec.payload.workItemId, kind: 'review' },
        idempotencyKey: 'deliver:' + spec.payload.reviewRunId,
      })
    } else if (spec.type === 'plan.requested') {
      const run = snapshot.runs?.[spec.payload.planRunId]
      const seatId = run?.seatId ?? spec.payload.seatId
      const seat = snapshot.seats[seatId]
      effects.push({
        id: 'effect_deliver_' + spec.payload.planRunId,
        kind: 'run.deliver',
        target: { seatId, sessionId: seat?.sessionId ?? null },
        payload: { runId: spec.payload.planRunId, objectiveId: spec.payload.objectiveId, kind: 'plan' },
        idempotencyKey: 'deliver:' + spec.payload.planRunId,
      })
    }
  }
  return effects
}

const DEFAULT_OUTBOX_LEASE_MS = 30_000

function deliveryEffectId(runId) {
  return 'effect_deliver_' + runId
}

function deriveEffectUpdates({ aggregate, finalState, events, now, defaultLeaseMs = DEFAULT_OUTBOX_LEASE_MS }) {
  const existing = new Map(aggregate.outbox.map(effect => [effect.id, effect]))
  const updates = new Map()
  const setUpdate = (effectId, patch) => {
    updates.set(effectId, { ...(updates.get(effectId) ?? { id: effectId }), ...patch })
  }
  for (const event of events) {
    if (event.type === 'run.dispatching') {
      const runId = event.payload?.runId
      if (typeof runId !== 'string') continue
      const effectId = deliveryEffectId(runId)
      const effect = existing.get(effectId)
      if (effect === undefined || (effect.state !== 'pending' && effect.state !== 'inflight')) continue
      const leaseMs = Number.isSafeInteger(event.payload.leaseMs) && event.payload.leaseMs > 0
        ? event.payload.leaseMs
        : defaultLeaseMs
      setUpdate(effectId, {
        state: 'inflight',
        attempts: effect.attempts + 1,
        leaseUntil: new Date(Date.parse(now) + leaseMs).toISOString(),
        lastError: null,
      })
    } else if (event.type === 'run.delivered') {
      const runId = event.payload?.runId
      if (typeof runId !== 'string') continue
      const effectId = deliveryEffectId(runId)
      const effect = existing.get(effectId)
      if (effect === undefined || (effect.state !== 'pending' && effect.state !== 'inflight')) continue
      setUpdate(effectId, { state: 'done', leaseUntil: null, lastError: null })
    }
  }
  for (const [runId, run] of Object.entries(finalState.runs)) {
    const previous = aggregate.snapshot.runs[runId]
    if (previous === undefined || previous.state === run.state) continue
    if (run.state !== 'failed' && run.state !== 'cancelled') continue
    const effectId = deliveryEffectId(runId)
    const effect = existing.get(effectId)
    if (effect === undefined || effect.state === 'done' || effect.state === 'failed') continue
    if (updates.get(effectId)?.state === 'done') continue
    const message = run.error?.message ?? run.cancellationReason ?? '投递运行已终止。'
    setUpdate(effectId, {
      state: 'failed',
      leaseUntil: null,
      lastError: typeof message === 'string' ? message : '投递运行已终止。',
    })
  }
  return [...updates.values()]
}

function planTimers({ aggregate, finalState, now }) {
  const existingKeys = new Set(aggregate.timers.map(timer => timer.kind + '\u0000' + timer.refId))
  const existingIds = new Set(aggregate.timers.map(timer => timer.id))
  const unfiredSeatRecovery = new Map()
  for (const timer of aggregate.timers) {
    if (timer.kind !== 'seat.recover' || (timer.firedAt !== null && timer.firedAt !== undefined)) continue
    const dueTimes = unfiredSeatRecovery.get(timer.refId) ?? new Set()
    dueTimes.add(timer.dueAt)
    unfiredSeatRecovery.set(timer.refId, dueTimes)
  }
  const specs = []
  const add = (kind, refId, dueAt, { allowAfterFired = false } = {}) => {
    const key = kind + '\u0000' + refId
    if (allowAfterFired) {
      const dueTimes = unfiredSeatRecovery.get(refId)
      if (dueTimes?.has(dueAt)) return
      if (dueTimes === undefined) unfiredSeatRecovery.set(refId, new Set([dueAt]))
      else dueTimes.add(dueAt)
    } else {
      if (existingKeys.has(key)) return
      existingKeys.add(key)
    }
    let id = 'timer_' + kind.replaceAll('.', '_') + '_' + refId
    while (existingIds.has(id)) id = generateId('timer')
    existingIds.add(id)
    specs.push({ id, kind, refId, dueAt })
  }
  const nowMs = Date.parse(now)
  const sortedItems = Object.values(finalState.workItems)
    .sort((left, right) => (
      compareText(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareText(left.id, right.id)
    ))
  for (const item of sortedItems) {
    const waiting = item.waitingOn
    if (item.state !== 'ready' || waiting?.kind !== 'retry' || typeof waiting.refId !== 'string') continue
    const parsed = typeof waiting.dueAt === 'string' ? Date.parse(waiting.dueAt) : Number.NaN
    const dueAt = new Date(Number.isNaN(parsed) ? nowMs : parsed).toISOString()
    add('run.retry', waiting.refId, dueAt)
  }
  const sortedRuns = Object.values(finalState.runs)
    .sort((left, right) => (
      compareText(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareText(left.id, right.id)
    ))
  const slaPolicy = slaPolicyOf(finalState.policy)
  for (const run of sortedRuns) {
    if (run.state !== 'delivered' && run.state !== 'active') continue
    if (run.reportIdempotencyKey !== undefined) continue
    if (run.kind !== 'execute' && run.kind !== 'review') continue
    const kind = run.kind === 'execute' ? 'run.sla' : 'review.sla'
    const delay = run.kind === 'execute' ? slaPolicy.executeMs : slaPolicy.reviewMs
    const baseMs = Date.parse(run.deliveredAt ?? run.createdAt ?? now)
    const dueAt = new Date((Number.isNaN(baseMs) ? nowMs : baseMs) + delay).toISOString()
    add(kind, run.id, dueAt)
    if (
      typeof run.slaNudgedAt === 'string'
      && (run.slaEscalatedAt === undefined || run.slaEscalatedAt === null)
    ) {
      const escalationKind = run.kind === 'execute' ? 'run.sla.escalation' : 'review.sla.escalation'
      const nudgeMs = Date.parse(run.slaNudgedAt)
      const escalationDueAt = new Date(
        (Number.isNaN(nudgeMs) ? nowMs : nudgeMs) + slaPolicy.escalationMs,
      ).toISOString()
      add(escalationKind, run.id, escalationDueAt)
    }
  }
  for (const run of sortedRuns) {
    if (run.kind !== 'execute') continue
    if (!['queued', 'dispatching', 'delivered', 'active'].includes(run.state)) continue
    if (typeof run.claimExpiresAt !== 'string') continue
    const claimDueMs = Date.parse(run.claimExpiresAt)
    if (Number.isNaN(claimDueMs)) continue
    add('claim.expire', run.id, new Date(claimDueMs).toISOString())
  }
  const sortedSeats = Object.values(finalState.seats ?? {})
    .sort((left, right) => compareText(left.id, right.id))
  for (const seat of sortedSeats) {
    if (seat.state !== 'bound') continue
    if (seat.quarantined !== true) continue
    const parsed = typeof seat.quarantineUntil === 'string' ? Date.parse(seat.quarantineUntil) : Number.NaN
    const dueAt = new Date(Number.isNaN(parsed) ? nowMs : parsed).toISOString()
    add('seat.recover', seat.id, dueAt, { allowAfterFired: true })
  }
  return specs
}

function planBudgetControl(state) {
  const status = budgetStatus(state)
  const open = Object.values(state.exceptions ?? {})
    .find(exception => exception.kind === 'budget' && exception.state === 'open') ?? null
  const shouldPause = status.exhausted && state.project?.schedule === 'running'
  return {
    status,
    open,
    shouldPause,
    shouldOpen: shouldPause && open === null,
    shouldClose: !status.exhausted && open !== null,
  }
}

function planExceptionActions({ finalState, usedExceptionIds }) {
  const openExceptions = Object.values(finalState.exceptions ?? {})
    .filter(exception => exception.state === 'open' && exception.kind !== 'budget')
    .sort((left, right) => (
      compareText(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareText(left.id, right.id)
    ))
  const openByItem = new Map(openExceptions.map(exception => [exception.workItemId, exception]))
  const closeSpecs = []
  const closedIds = new Set()
  for (const exception of openExceptions) {
    const item = finalState.workItems[exception.workItemId]
    const spec = item === undefined ? null : workItemExceptionSpec(finalState, item)
    if (
      spec === null
      || spec.kind !== exception.kind
      || spec.runId !== exception.runId
      || spec.reason !== exception.reason
    ) {
      closeSpecs.push({ exceptionId: exception.id })
      closedIds.add(exception.id)
    }
  }
  const openSpecs = []
  const sortedItems = Object.values(finalState.workItems)
    .sort((left, right) => (
      compareText(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareText(left.id, right.id)
    ))
  for (const item of sortedItems) {
    const spec = workItemExceptionSpec(finalState, item)
    if (spec === null) continue
    const existing = openByItem.get(item.id)
    if (existing !== undefined && !closedIds.has(existing.id)) continue
    let id
    do {
      id = generateId('exception')
    } while (usedExceptionIds.has(id))
    usedExceptionIds.add(id)
    openSpecs.push({
      id,
      kind: spec.kind,
      workItemId: item.id,
      runId: spec.runId,
      reason: spec.reason,
      options: spec.options,
    })
  }
  return { closeSpecs, openSpecs }
}

function publicResult(operation, replayed) {
  return {
    ok: true,
    operationId: operation.operationId,
    type: operation.type,
    revision: operation.commitSeq,
    lastSeq: operation.lastSeq,
    eventIds: [...operation.eventIds],
    data: structuredClone(operation.result),
    replayed,
  }
}

function normalizePositiveInteger(value, fallback = 0) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function normalizeRateLimit(value) {
  if (value === null || value === undefined || value === false) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const windowMs = Number(value.windowMs)
  const max = Number(value.max)
  if (!Number.isSafeInteger(windowMs) || windowMs < 1) return null
  if (!Number.isSafeInteger(max) || max < 1) return null
  return { windowMs, max }
}

function eventLogFields(projectId, event, aggregate, operationId, commandType) {
  const payload = event.payload ?? {}
  const snapshot = aggregate?.snapshot ?? {}
  const fields = {
    projectId,
    eventId: event.id ?? null,
    eventType: event.type,
    seq: event.seq ?? null,
    actor: event.actor ?? null,
    commandType: commandType ?? null,
    correlationId: operationId ?? event.id ?? null,
    revision: aggregate?.commitSeq ?? null,
  }
  let workItemId = null
  let runId = null
  let attempt = null
  let reason = null
  switch (event.type) {
    case 'project.paused':
    case 'project.resumed':
      reason = typeof payload.reason === 'string' ? payload.reason : event.type
      break
    case 'objective.created':
      if (typeof payload.id === 'string') fields.objectiveId = payload.id
      break
    case 'plan.accepted':
      if (typeof payload.objectiveId === 'string') fields.objectiveId = payload.objectiveId
      if (typeof payload.planId === 'string') fields.planId = payload.planId
      if (typeof payload.planRunId === 'string') {
        runId = payload.planRunId
        const planRun = snapshot.runs?.[runId] ?? null
        attempt = planRun?.attemptNo ?? null
      }
      break
    case 'plan.requested':
      if (typeof payload.objectiveId === 'string') fields.objectiveId = payload.objectiveId
      if (typeof payload.seatId === 'string') fields.seatId = payload.seatId
      runId = payload.planRunId ?? null
      attempt = runId === null ? null : (snapshot.runs?.[runId]?.attemptNo ?? null)
      break
    case 'plan.rejected': {
      runId = payload.planRunId ?? null
      const run = runId === null ? null : snapshot.runs?.[runId] ?? null
      if (run?.objectiveId) fields.objectiveId = run.objectiveId
      attempt = run?.attemptNo ?? null
      if (Array.isArray(payload.issues) && payload.issues.length > 0) {
        reason = payload.issues[0]?.code ?? 'plan_rejected'
      } else {
        reason = 'plan_rejected'
      }
      break
    }
    case 'seat.bound':
    case 'seat.rolesUpdated':
    case 'seat.rotated':
    case 'seat.unbound':
      if (typeof payload.seatId === 'string') fields.seatId = payload.seatId
      break
    case 'workItem.created':
      workItemId = typeof payload.id === 'string' ? payload.id : null
      if (typeof payload.objectiveId === 'string') fields.objectiveId = payload.objectiveId
      break
    case 'workItem.ready':
    case 'workItem.gateRequired':
    case 'workItem.unblocked':
    case 'workItem.cancelled':
    case 'workItem.superseded':
    case 'workItem.dependenciesUpdated':
      workItemId = payload.workItemId ?? payload.id ?? null
      break
    case 'workItem.assigned':
    case 'workItem.claimed':
      workItemId = payload.id ?? payload.workItemId ?? null
      runId = payload.runId ?? null
      break
    case 'workItem.gateResolved':
      workItemId = payload.workItemId ?? payload.id ?? null
      reason = typeof payload.decision === 'string' ? payload.decision : null
      break
    case 'run.dispatching':
    case 'run.delivered':
    case 'run.activated':
    case 'run.reported':
    case 'run.settled':
    case 'run.failed':
    case 'run.cancelled': {
      runId = payload.runId ?? null
      const run = runId === null ? null : snapshot.runs?.[runId]
      workItemId = run?.workItemId ?? null
      attempt = run?.attemptNo ?? null
      if (event.type === 'run.reported') reason = payload.report?.status ?? null
      if (event.type === 'run.failed') reason = payload.error?.code ?? null
      if (event.type === 'run.cancelled') reason = typeof payload.reason === 'string' ? payload.reason : null
      break
    }
    case 'review.requested':
      workItemId = payload.workItemId ?? null
      runId = payload.reviewRunId ?? null
      attempt = runId === null ? null : (snapshot.runs?.[runId]?.attemptNo ?? null)
      break
    case 'review.completed':
      workItemId = payload.workItemId ?? null
      runId = payload.reviewRunId ?? null
      reason = payload.verdict?.verdict ?? null
      break
    case 'exception.opened':
      fields.exceptionId = payload.id ?? null
      workItemId = payload.workItemId ?? null
      runId = payload.runId ?? null
      fields.kind = payload.kind ?? null
      reason = typeof payload.reason === 'string' ? payload.reason : null
      break
    case 'exception.resolved': {
      fields.exceptionId = payload.id ?? null
      const exception = payload.id === undefined || payload.id === null ? null : snapshot.exceptions?.[payload.id]
      workItemId = exception?.workItemId ?? null
      runId = exception?.runId ?? null
      reason = payload.value ?? payload.reason ?? null
      break
    }
    case 'timer.fired': {
      fields.timerId = payload.timerId ?? null
      fields.kind = payload.kind ?? null
      if (
        payload.kind === 'run.retry'
        || payload.kind === 'run.sla'
        || payload.kind === 'review.sla'
        || payload.kind === 'run.sla.escalation'
        || payload.kind === 'review.sla.escalation'
        || payload.kind === 'claim.expire'
      ) {
        runId = payload.refId ?? null
        if (runId !== null) {
          const run = snapshot.runs?.[runId]
          workItemId = run?.workItemId ?? null
          attempt = run?.attemptNo ?? null
        }
      }
      reason = payload.kind ?? 'timer'
      break
    }
    case 'timer.reconciled':
      reason = 'reconciled'
      break
    case 'budget.sampled':
      fields.sampleCount = Array.isArray(payload.samples) ? payload.samples.length : 0
      break
    default:
      break
  }
  if (workItemId !== null && workItemId !== undefined) fields.workItemId = workItemId
  if (runId !== null && runId !== undefined) fields.runId = runId
  if (attempt !== null && attempt !== undefined) fields.attempt = attempt
  if (reason !== null && reason !== undefined) fields.reason = reason
  return fields
}

function eventLogLevel(event) {
  if (event.type === 'run.failed' || event.type === 'exception.opened' || event.type === 'project.paused') return 'warn'
  if (event.type === 'review.completed' && event.payload?.verdict?.verdict === 'fail') return 'warn'
  return 'info'
}

function maintenanceLogSummary(type, result) {
  if (result === null || result === undefined || typeof result !== 'object') return {}
  if (type === 'diagnostics.rebuild') {
    return {
      changed: result.changed ?? null,
      baseSeq: result.baseSeq ?? null,
      eventsReplayed: result.eventsReplayed ?? null,
    }
  }
  if (type === 'retention.refresh') {
    return {
      compacted: result.compacted ?? null,
      droppedEvents: result.droppedEvents ?? null,
      retainedEvents: result.retainedEvents ?? null,
      baseSeq: result.baseSeq ?? null,
      prunedOperations: result.prunedOperations ?? null,
    }
  }
  if (type === 'diagnostics.reconcile') {
    return {
      checked: result.checked ?? null,
      updated: result.updated ?? null,
      done: result.done ?? null,
      failed: result.failed ?? null,
      requeued: result.requeued ?? null,
    }
  }
  if (type === 'data.rollback') {
    return {
      rolledBack: result.rolledBack ?? null,
      fromVersion: result.fromVersion ?? null,
      toVersion: result.toVersion ?? null,
      readOnly: result.readOnly ?? null,
    }
  }
  return {}
}

export class ProjectActor {
  constructor({
    store,
    clock = () => new Date().toISOString(),
    maxPendingCommands = 0,
    commandRateLimit = null,
    globalRateLimiter = null,
    notifier = null,
    structuredLogger = null,
  }) {
    assert(store !== null && typeof store === 'object', 'invalid_actor', 'ProjectActor 需要 store。')
    assert(typeof store.open === 'function' && typeof store.ensureLoaded === 'function' && typeof store.commit === 'function' && typeof store.current === 'function', 'invalid_actor', 'store 接口不完整。')
    assert(typeof store.updateEffects === 'function', 'invalid_actor', 'store 缺少 updateEffects。')
    assert(typeof clock === 'function', 'invalid_actor', 'clock 必须是函数。')
    this.store = store
    this.clock = clock
    this.queue = Promise.resolve()
    this.maxPendingCommands = normalizePositiveInteger(maxPendingCommands, 0)
    this.commandRateLimit = normalizeRateLimit(commandRateLimit)
    this.globalRateLimiter = globalRateLimiter
    this.commandTimestamps = []
    this.notifier = notifier
    this.structuredLogger = structuredLogger
    this.runtime = {
      queueDepth: 0,
      maxQueueDepth: 0,
      processed: 0,
      failed: 0,
      durations: [],
      lastError: null,
      lastCommandAt: null,
    }
  }

  async open() {
    await this.store.open()
  }

  async ensureLoaded() {
    await this.store.ensureLoaded()
  }

  revision() {
    return this.store.peek().commitSeq
  }

  snapshot() {
    return this.store.current().snapshot
  }

  current() {
    return this.store.current()
  }

  admissionError(kind, command = null) {
    if (this.maxPendingCommands > 0 && this.runtime.queueDepth >= this.maxPendingCommands) {
      return new CommandError('rate_limited', '项目命令队列暂时已满，请稍后重试。', {
        reason: 'queue_full',
        kind,
        queueDepth: this.runtime.queueDepth,
        maxPendingCommands: this.maxPendingCommands,
        retryAfterMs: 100,
      })
    }
    if (kind !== 'command' && kind !== 'maintenance') return null
    // Internal outbox/timer/budget bookkeeping bypasses the owner/agent global
    // limiter; their own idle/persistent timers and per-project queue still
    // bound them.
    const actorKind = command?.actor?.kind ?? null
    const limitedActor = kind === 'maintenance' || actorKind === 'owner' || actorKind === 'agent'
    if (limitedActor && this.globalRateLimiter !== null && typeof this.globalRateLimiter.consume === 'function') {
      const global = this.globalRateLimiter.consume()
      if (global !== null && global !== undefined && global.allowed === false) {
        const retryAfterMs = Math.max(1, Number(global.retryAfterMs) || 1)
        return new CommandError('rate_limited', '全局命令提交过于频繁，请稍后重试。', {
          reason: 'global_rate',
          scope: 'global',
          kind,
          windowMs: global.windowMs ?? null,
          max: global.max ?? null,
          retryAfterMs,
        })
      }
    }
    if (this.commandRateLimit === null) return null
    const now = Date.now()
    const cutoff = now - this.commandRateLimit.windowMs
    while (this.commandTimestamps.length > 0 && this.commandTimestamps[0] <= cutoff) this.commandTimestamps.shift()
    if (this.commandTimestamps.length >= this.commandRateLimit.max) {
      const retryAfterMs = Math.max(1, this.commandTimestamps[0] + this.commandRateLimit.windowMs - now)
      return new CommandError('rate_limited', '项目命令提交过于频繁，请稍后重试。', {
        reason: 'command_rate',
        kind,
        windowMs: this.commandRateLimit.windowMs,
        max: this.commandRateLimit.max,
        retryAfterMs,
      })
    }
    this.commandTimestamps.push(now)
    return null
  }

  logRejected(kind, command, error) {
    const detail = describeError(error)
    this.structuredLogger?.warn?.('actor', 'command.rejected', {
      projectId: this.store.projectId,
      operationId: command?.operationId ?? null,
      commandType: command?.type ?? kind,
      actor: command?.actor ?? null,
      correlationId: command?.operationId ?? null,
      kind,
      ...detail,
      reason: error?.details?.reason ?? detail.reason,
      retryAfterMs: error?.details?.retryAfterMs ?? null,
      queueDepth: this.runtime.queueDepth,
    })
    return error
  }

  enqueue(fn) {
    this.runtime.queueDepth += 1
    if (this.runtime.queueDepth > this.runtime.maxQueueDepth) this.runtime.maxQueueDepth = this.runtime.queueDepth
    const run = this.queue.then(async () => {
      const startedAt = performance.now()
      try {
        return await fn()
      } catch (error) {
        this.runtime.failed += 1
        this.runtime.lastError = typeof error?.code === 'string' ? error.code : 'error'
        throw error
      } finally {
        const durationMs = Math.max(0, performance.now() - startedAt)
        this.runtime.processed += 1
        this.runtime.durations.push(durationMs)
        if (this.runtime.durations.length > 200) this.runtime.durations.shift()
        this.runtime.lastCommandAt = this.clock()
        this.runtime.queueDepth = Math.max(0, this.runtime.queueDepth - 1)
      }
    })
    this.queue = run.catch(() => {})
    return run
  }

  logCommandCompleted(command, result) {
    if (!this.structuredLogger) return
    const aggregate = this.store.peek()
    const eventIds = Array.isArray(result.eventIds) ? result.eventIds : []
    const idSet = new Set(eventIds)
    const events = aggregate.events.filter(event => idSet.has(event.id))
    const operationId = result.operationId ?? command?.operationId ?? null
    const commandType = result.type ?? command?.type ?? null
    this.structuredLogger.info('actor', 'command.committed', {
      projectId: this.store.projectId,
      operationId,
      correlationId: operationId,
      commandType,
      revision: result.revision ?? aggregate.commitSeq,
      lastSeq: result.lastSeq ?? aggregate.lastSeq,
      eventCount: events.length,
      eventTypes: [...new Set(events.map(event => event.type))],
      actor: command?.actor ?? null,
    })
    for (const event of events) {
      this.structuredLogger.emit(
        eventLogLevel(event),
        'actor',
        'event.committed',
        eventLogFields(this.store.projectId, event, aggregate, operationId, commandType),
      )
      if (event.type === 'exception.opened' && this.notifier && typeof this.notifier.notify === 'function') {
        try {
          this.notifier.notify(buildExceptionNotification(aggregate, event))
        } catch {
          // Notification is optional and must never affect the committed flow.
        }
      }
    }
  }

  logCommandFailed(command, error) {
    if (!this.structuredLogger) return
    const detail = describeError(error)
    const level = typeof error?.code === 'string' ? 'warn' : 'error'
    this.structuredLogger.emit(level, 'actor', 'command.failed', {
      projectId: this.store.projectId,
      operationId: command?.operationId ?? null,
      correlationId: command?.operationId ?? null,
      commandType: command?.type ?? null,
      actor: command?.actor ?? null,
      ...detail,
    })
  }

  submit(command) {
    const rejection = this.admissionError('command', command)
    if (rejection !== null) {
      try { this.logRejected('command', command, rejection) } catch {}
      return Promise.reject(rejection)
    }
    return this.enqueue(async () => {
      try {
        const result = await this.handle(command)
        if (!result.replayed) {
          try { this.logCommandCompleted(command, result) } catch {}
        }
        return result
      } catch (error) {
        try { this.logCommandFailed(command, error) } catch {}
        throw error
      }
    })
  }

  /**
   * Owner maintenance commands reuse the Actor queue so they serialize with
   * normal commands, but they do not append events or consume an operation id.
   * expectedRevision is checked after the queue turn begins.
   */
  maintain(command) {
    const rejection = this.admissionError('maintenance', command)
    if (rejection !== null) {
      try { this.logRejected('maintenance', command, rejection) } catch {}
      return Promise.reject(rejection)
    }
    return this.enqueue(async () => {
      try {
        const result = await this.handleMaintenance(command)
        try {
          this.structuredLogger?.info?.('actor', 'maintenance.completed', {
            projectId: this.store.projectId,
            operationId: command?.operationId ?? null,
            commandType: command?.type ?? null,
            correlationId: command?.operationId ?? null,
            reason: command?.type ?? 'maintenance',
            revision: command?.expectedRevision ?? null,
            ...maintenanceLogSummary(command?.type, result),
          })
        } catch {}
        return result
      } catch (error) {
        try { this.logCommandFailed(command, error) } catch {}
        throw error
      }
    })
  }

  runtimeMetrics() {
    const durations = [...this.runtime.durations].sort((left, right) => left - right)
    const count = durations.length
    const total = durations.reduce((sum, value) => sum + value, 0)
    const index = count === 0 ? 0 : Math.min(count - 1, Math.ceil(count * 0.95) - 1)
    return {
      queueDepth: this.runtime.queueDepth,
      maxQueueDepth: this.runtime.maxQueueDepth,
      processed: this.runtime.processed,
      failed: this.runtime.failed,
      lastError: this.runtime.lastError,
      lastCommandAt: this.runtime.lastCommandAt,
      recent: {
        count,
        avgMs: count === 0 ? null : Math.round(total / count),
        p95Ms: count === 0 ? null : durations[Math.max(0, index)],
        maxMs: count === 0 ? null : durations[count - 1],
      },
    }
  }

  exportRuntimeMetrics() {
    return {
      processed: this.runtime.processed,
      failed: this.runtime.failed,
      maxQueueDepth: this.runtime.maxQueueDepth,
      durations: this.runtime.durations.slice(-200),
      lastCommandAt: this.runtime.lastCommandAt,
      lastError: this.runtime.lastError,
    }
  }

  /**
   * Seed cumulative runtime counters restored from persisted observability
   * metadata. Current queue depth is always a live value and starts at zero.
   */
  restoreRuntimeMetrics(saved) {
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return false
    let restored = false
    for (const field of ['processed', 'failed', 'maxQueueDepth']) {
      if (Number.isSafeInteger(saved[field]) && saved[field] >= 0) {
        this.runtime[field] += saved[field]
        restored = true
      }
    }
    if (Array.isArray(saved.durations)) {
      const durations = saved.durations
        .filter(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)
        .slice(-200)
      if (durations.length > 0) {
        this.runtime.durations = [...this.runtime.durations, ...durations].slice(-200)
        restored = true
      }
    }
    if (typeof saved.lastCommandAt === 'string') {
      this.runtime.lastCommandAt = saved.lastCommandAt
      restored = true
    }
    if (typeof saved.lastError === 'string' || saved.lastError === null) {
      this.runtime.lastError = saved.lastError
      restored = true
    }
    return restored
  }

  async handleMaintenance(command) {
    await this.store.ensureLoaded()
    const aggregate = this.store.peek()
    if (command.expectedRevision !== undefined) {
      assert(
        command.expectedRevision === aggregate.commitSeq,
        'stale_revision',
        '项目 revision 已变化。',
        { expectedRevision: command.expectedRevision, currentRevision: aggregate.commitSeq },
      )
    }
    const now = this.clock()
    if (command.type === 'diagnostics.rebuild') {
      return this.store.rebuildReadModel({ now })
    }
    if (command.type === 'retention.refresh') {
      return this.store.compact({ now, trigger: 'owner' })
    }
    if (command.type === 'diagnostics.reconcile') {
      const plan = planDeliveryReconciliation(aggregate, now)
      if (plan.effectUpdates.length > 0) await this.store.updateEffects(plan.effectUpdates)
      return plan.summary
    }
    if (command.type === 'data.rollback') {
      return this.store.rollbackMigration({ reason: 'owner' })
    }
    throw new CommandError('unknown_command', '未知维护命令：' + command.type)
  }

  updateOutbox(effectUpdates) {
    const rejection = this.admissionError('outbox')
    if (rejection !== null) {
      try { this.logRejected('outbox', null, rejection) } catch {}
      return Promise.reject(rejection)
    }
    return this.enqueue(() => this.handleOutboxUpdate(effectUpdates))
  }

  async handleOutboxUpdate(effectUpdates) {
    await this.store.ensureLoaded()
    return this.store.updateEffects(effectUpdates)
  }

  async handle(command) {
    const { definition, payload, actor, hash } = validateCommand(command)
    await this.store.ensureLoaded()
    const aggregate = this.store.peek()
    const existing = aggregate.operations.find(operation => operation.operationId === command.operationId)
    if (existing !== undefined) {
      assert(
        existing.requestHash === hash,
        'operation_conflict',
        'operationId 已被另一条命令使用。',
        { operationId: command.operationId, originalType: existing.type },
      )
      return publicResult(existing, true)
    }
    if (command.expectedRevision !== undefined) {
      assert(
        command.expectedRevision === aggregate.commitSeq,
        'stale_revision',
        '项目 revision 已变化。',
        { expectedRevision: command.expectedRevision, currentRevision: aggregate.commitSeq },
      )
    }

    const prepared = definition.prepare(payload, { projectId: this.store.projectId })
    const now = this.clock()
    const baseSpecs = Array.isArray(prepared.events)
      ? prepared.events
      : [{ type: definition.eventType, payload: prepared.payload }]
    const makeEvents = (specs, offset) => specs.map((spec, index) => ({
      id: eventIdFor(this.store.projectId, command.operationId, offset + index),
      projectId: this.store.projectId,
      seq: aggregate.lastSeq + offset + index + 1,
      type: spec.type,
      schemaVersion: EVENT_SCHEMA_VERSION,
      payload: structuredClone(spec.payload),
      actor: structuredClone(actor),
      at: now,
    }))
    const baseEvents = makeEvents(baseSpecs, 0)
    const afterBase = applyEvents(aggregate.snapshot, baseEvents)

    let offset = baseEvents.length
    const usedExceptionIds = new Set(Object.keys(afterBase.exceptions ?? {}))
    const budgetControl = planBudgetControl(afterBase)
    const budgetAlertReason = budgetControl.status.violations[0]?.message ?? '预算或上下文达到上限'
    const budgetPauseSpecs = budgetControl.shouldPause
      ? [{ type: 'project.paused', payload: { reason: '预算/上下文达到上限：' + budgetAlertReason } }]
      : []
    const budgetCloseSpecs = budgetControl.shouldClose
      ? [{
          type: 'exception.resolved',
          payload: {
            id: budgetControl.open.id,
            value: 'auto_resolved',
            reason: 'budget_cleared',
            apply: false,
          },
        }]
      : []
    let budgetOpenSpec = null
    if (budgetControl.shouldOpen) {
      let exceptionId
      do {
        exceptionId = generateId('exception')
      } while (usedExceptionIds.has(exceptionId))
      usedExceptionIds.add(exceptionId)
      budgetOpenSpec = {
        type: 'exception.opened',
        payload: {
          id: exceptionId,
          kind: 'budget',
          workItemId: null,
          runId: null,
          reason: budgetAlertReason,
          options: ['acknowledge'],
        },
      }
    }
    const budgetSpecs = [
      ...budgetPauseSpecs,
      ...budgetCloseSpecs,
      ...(budgetOpenSpec === null ? [] : [budgetOpenSpec]),
    ]
    const budgetEvents = makeEvents(budgetSpecs, offset)
    offset += budgetEvents.length
    const afterBudget = applyEvents(afterBase, budgetEvents)

    const settleSpecs = Object.values(afterBudget.runs)
      .filter(run => run.state === 'reported')
      .sort((left, right) => compareText(left.id, right.id))
      .map(run => ({ type: 'run.settled', payload: { runId: run.id } }))
    const settleEvents = makeEvents(settleSpecs, offset)
    offset += settleEvents.length
    const afterSettle = applyEvents(afterBudget, settleEvents)

    const unlocked = planDependencyUnlocks(afterSettle)
    const unlockSpecs = unlocked.map(workItemId => ({
      type: 'workItem.ready',
      payload: { id: workItemId },
    }))
    const unlockEvents = makeEvents(unlockSpecs, offset)
    offset += unlockEvents.length
    const afterUnlock = applyEvents(afterSettle, unlockEvents)

    const gated = planExecutionGates(afterUnlock)
    const gateSpecs = gated.map(workItemId => ({
      type: 'workItem.gateRequired',
      payload: { id: workItemId },
    }))
    const gateEvents = makeEvents(gateSpecs, offset)
    offset += gateEvents.length
    const afterGate = applyEvents(afterUnlock, gateEvents)

    const usedRunIds = new Set(Object.keys(afterGate.runs))
    const autoAssignments = planAutoAssignments(afterGate).map(selection => {
      let runId
      do {
        runId = generateId('run')
      } while (usedRunIds.has(runId))
      usedRunIds.add(runId)
      return {
        workItemId: selection.workItemId,
        seatId: selection.seatId,
        runId,
      }
    })
    const autoSpecs = autoAssignments.map(assignment => ({
      type: 'workItem.assigned',
      payload: {
        id: assignment.workItemId,
        runId: assignment.runId,
        seatId: assignment.seatId,
      },
    }))
    const autoEvents = makeEvents(autoSpecs, offset)
    offset += autoEvents.length
    const afterAssign = applyEvents(afterGate, autoEvents)

    const autoReviews = planAutoReviews(afterAssign).map(selection => {
      let reviewRunId
      do {
        reviewRunId = generateId('reviewRun')
      } while (usedRunIds.has(reviewRunId))
      usedRunIds.add(reviewRunId)
      return {
        workItemId: selection.workItemId,
        reviewerSeatId: selection.reviewerSeatId,
        reviewRunId,
      }
    })
    const autoReviewSpecs = autoReviews.map(review => ({
      type: 'review.requested',
      payload: {
        workItemId: review.workItemId,
        reviewRunId: review.reviewRunId,
        reviewerSeatId: review.reviewerSeatId,
      },
    }))
    const autoReviewEvents = makeEvents(autoReviewSpecs, offset)
    offset += autoReviewEvents.length
    const finalState = applyEvents(afterAssign, autoReviewEvents)

    const autoPlanRuns = planAutoPlanRuns(finalState).map(selection => {
      let planRunId
      do {
        planRunId = generateId('planRun')
      } while (usedRunIds.has(planRunId))
      usedRunIds.add(planRunId)
      return { ...selection, planRunId }
    })
    const autoPlanSpecs = autoPlanRuns.map(plan => ({
      type: 'plan.requested',
      payload: {
        objectiveId: plan.objectiveId,
        planRunId: plan.planRunId,
        seatId: plan.seatId,
      },
    }))
    const autoPlanEvents = makeEvents(autoPlanSpecs, offset)
    offset += autoPlanEvents.length
    const afterPlans = applyEvents(finalState, autoPlanEvents)

    const exceptionPlan = planExceptionActions({ finalState: afterPlans, usedExceptionIds })
    const exceptionCloseSpecs = exceptionPlan.closeSpecs.map(item => ({
      type: 'exception.resolved',
      payload: {
        id: item.exceptionId,
        value: 'auto_resolved',
        reason: 'state_changed',
        apply: false,
      },
    }))
    const exceptionCloseEvents = makeEvents(exceptionCloseSpecs, offset)
    offset += exceptionCloseEvents.length
    const afterExceptionClose = applyEvents(afterPlans, exceptionCloseEvents)
    const exceptionOpenSpecs = exceptionPlan.openSpecs.map(item => ({
      type: 'exception.opened',
      payload: item,
    }))
    const exceptionOpenEvents = makeEvents(exceptionOpenSpecs, offset)
    const finalStateWithExceptions = applyEvents(afterExceptionClose, exceptionOpenEvents)
    const timerSpecs = planTimers({ aggregate, finalState: finalStateWithExceptions, now })

    const eventSpecs = [
      ...baseSpecs,
      ...budgetSpecs,
      ...settleSpecs,
      ...unlockSpecs,
      ...gateSpecs,
      ...autoSpecs,
      ...autoReviewSpecs,
      ...autoPlanSpecs,
      ...exceptionCloseSpecs,
      ...exceptionOpenSpecs,
    ]
    const events = [
      ...baseEvents,
      ...budgetEvents,
      ...settleEvents,
      ...unlockEvents,
      ...gateEvents,
      ...autoEvents,
      ...autoReviewEvents,
      ...autoPlanEvents,
      ...exceptionCloseEvents,
      ...exceptionOpenEvents,
    ]
    const effects = planEffects(finalStateWithExceptions, eventSpecs)
    const effectUpdates = deriveEffectUpdates({ aggregate, finalState: finalStateWithExceptions, events, now })
    const timerUpdates = []
    if (command.type === 'timer.fire') {
      const timer = aggregate.timers.find(item => item.id === payload.timerId)
      assert(timer !== undefined, 'not_found', 'Timer 记录不存在：' + payload.timerId)
      assert(timer.firedAt === null || timer.firedAt === undefined, 'invalid_transition', 'Timer 已经触发：' + payload.timerId)
      assert(timer.kind === payload.kind && timer.refId === payload.refId, 'invalid_payload', 'Timer 事件与记录不匹配。')
      timerUpdates.push({ id: timer.id, firedAt: now })
    }
    const result = { ...(prepared.result ?? {}) }
    if (budgetControl.shouldPause) result.autoPaused = true
    if (budgetOpenSpec !== null) result.autoBudgetAlert = structuredClone(budgetOpenSpec.payload)
    if (budgetControl.shouldClose) result.autoBudgetCleared = true
    if (autoAssignments.length > 0) result.autoAssignments = autoAssignments
    if (autoReviews.length > 0) result.autoReviews = autoReviews
    if (autoPlanRuns.length > 0) result.autoPlanRuns = autoPlanRuns
    if (settleSpecs.length > 0) result.autoSettled = settleSpecs.map(spec => spec.payload.runId)
    if (unlocked.length > 0) result.autoUnlocked = unlocked
    if (gated.length > 0) result.autoGated = gated
    if (timerSpecs.length > 0) result.autoTimers = timerSpecs
    if (exceptionOpenSpecs.length > 0) result.autoExceptionsOpened = exceptionOpenSpecs.map(spec => spec.payload)
    if (exceptionCloseSpecs.length > 0) result.autoExceptionsResolved = exceptionCloseSpecs.map(spec => spec.payload.id)
    const operation = {
      operationId: command.operationId,
      type: command.type,
      requestHash: hash,
      eventIds: events.map(event => event.id),
      result,
    }
    const committed = await this.store.commit({
      events,
      effects,
      effectUpdates,
      timers: timerSpecs,
      timerUpdates,
      operations: [operation],
    })
    const stored = committed.aggregate.operations.find(item => item.operationId === command.operationId)
    assert(stored !== undefined, 'operation_missing', '提交后未找到 operation 记录。')
    return publicResult(stored, false)
  }
}
