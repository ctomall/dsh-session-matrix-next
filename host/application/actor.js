import { createHash } from 'node:crypto'
import { CommandError } from './errors.js'
import { getCommandDefinition, generateId } from './commands.js'
import { planDeliveryReconciliation } from './maintenance.js'
import {
  applyEvent,
  budgetStatus,
  planAutoAssignments,
  planAutoReviews,
  planDependencyUnlocks,
  planExecutionGates,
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
    if (spec.type === 'workItem.assigned') {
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
  for (const run of sortedRuns) {
    if (run.state !== 'delivered' && run.state !== 'active') continue
    if (run.reportIdempotencyKey !== undefined) continue
    if (run.kind !== 'execute' && run.kind !== 'review') continue
    const kind = run.kind === 'execute' ? 'run.sla' : 'review.sla'
    const delay = run.kind === 'execute' ? finalState.policy.sla.executeMs : finalState.policy.sla.reviewMs
    const baseMs = Date.parse(run.deliveredAt ?? run.createdAt ?? now)
    const dueAt = new Date((Number.isNaN(baseMs) ? nowMs : baseMs) + delay).toISOString()
    add(kind, run.id, dueAt)
  }
  const sortedSeats = Object.values(finalState.seats ?? {})
    .sort((left, right) => compareText(left.id, right.id))
  for (const seat of sortedSeats) {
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

export class ProjectActor {
  constructor({ store, clock = () => new Date().toISOString() }) {
    assert(store !== null && typeof store === 'object', 'invalid_actor', 'ProjectActor 需要 store。')
    assert(typeof store.open === 'function' && typeof store.ensureLoaded === 'function' && typeof store.commit === 'function' && typeof store.current === 'function', 'invalid_actor', 'store 接口不完整。')
    assert(typeof store.updateEffects === 'function', 'invalid_actor', 'store 缺少 updateEffects。')
    assert(typeof clock === 'function', 'invalid_actor', 'clock 必须是函数。')
    this.store = store
    this.clock = clock
    this.queue = Promise.resolve()
  }

  async open() {
    await this.store.open()
  }

  async ensureLoaded() {
    await this.store.ensureLoaded()
  }

  revision() {
    return this.store.current().commitSeq
  }

  snapshot() {
    return this.store.current().snapshot
  }

  current() {
    return this.store.current()
  }

  submit(command) {
    const run = this.queue.then(() => this.handle(command))
    this.queue = run.catch(() => {})
    return run
  }

  /**
   * Owner maintenance commands reuse the Actor queue so they serialize with
   * normal commands, but they do not append events or consume an operation id.
   * expectedRevision is checked after the queue turn begins.
   */
  maintain(command) {
    const run = this.queue.then(() => this.handleMaintenance(command))
    this.queue = run.catch(() => {})
    return run
  }

  async handleMaintenance(command) {
    await this.store.ensureLoaded()
    const aggregate = this.store.current()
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
    throw new CommandError('unknown_command', '未知维护命令：' + command.type)
  }

  updateOutbox(effectUpdates) {
    const run = this.queue.then(() => this.handleOutboxUpdate(effectUpdates))
    this.queue = run.catch(() => {})
    return run
  }

  async handleOutboxUpdate(effectUpdates) {
    await this.store.ensureLoaded()
    return this.store.updateEffects(effectUpdates)
  }

  async handle(command) {
    const { definition, payload, actor, hash } = validateCommand(command)
    await this.store.ensureLoaded()
    const aggregate = this.store.current()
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
      payload: structuredClone(spec.payload),
      actor: structuredClone(actor),
      at: now,
    }))
    const baseEvents = makeEvents(baseSpecs, 0)
    let afterBase = aggregate.snapshot
    for (const event of baseEvents) afterBase = applyEvent(afterBase, event)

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
    let afterBudget = afterBase
    for (const event of budgetEvents) afterBudget = applyEvent(afterBudget, event)

    const settleSpecs = Object.values(afterBudget.runs)
      .filter(run => run.state === 'reported')
      .sort((left, right) => compareText(left.id, right.id))
      .map(run => ({ type: 'run.settled', payload: { runId: run.id } }))
    const settleEvents = makeEvents(settleSpecs, offset)
    offset += settleEvents.length
    let afterSettle = afterBudget
    for (const event of settleEvents) afterSettle = applyEvent(afterSettle, event)

    const unlocked = planDependencyUnlocks(afterSettle)
    const unlockSpecs = unlocked.map(workItemId => ({
      type: 'workItem.ready',
      payload: { id: workItemId },
    }))
    const unlockEvents = makeEvents(unlockSpecs, offset)
    offset += unlockEvents.length
    let afterUnlock = afterSettle
    for (const event of unlockEvents) afterUnlock = applyEvent(afterUnlock, event)

    const gated = planExecutionGates(afterUnlock)
    const gateSpecs = gated.map(workItemId => ({
      type: 'workItem.gateRequired',
      payload: { id: workItemId },
    }))
    const gateEvents = makeEvents(gateSpecs, offset)
    offset += gateEvents.length
    let afterGate = afterUnlock
    for (const event of gateEvents) afterGate = applyEvent(afterGate, event)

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
    let afterAssign = afterGate
    for (const event of autoEvents) afterAssign = applyEvent(afterAssign, event)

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
    let finalState = afterAssign
    for (const event of autoReviewEvents) finalState = applyEvent(finalState, event)

    const exceptionPlan = planExceptionActions({ finalState, usedExceptionIds })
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
    let afterExceptionClose = finalState
    for (const event of exceptionCloseEvents) afterExceptionClose = applyEvent(afterExceptionClose, event)
    const exceptionOpenSpecs = exceptionPlan.openSpecs.map(item => ({
      type: 'exception.opened',
      payload: item,
    }))
    const exceptionOpenEvents = makeEvents(exceptionOpenSpecs, offset)
    let finalStateWithExceptions = afterExceptionClose
    for (const event of exceptionOpenEvents) finalStateWithExceptions = applyEvent(finalStateWithExceptions, event)
    const timerSpecs = planTimers({ aggregate, finalState: finalStateWithExceptions, now })

    const eventSpecs = [
      ...baseSpecs,
      ...budgetSpecs,
      ...settleSpecs,
      ...unlockSpecs,
      ...gateSpecs,
      ...autoSpecs,
      ...autoReviewSpecs,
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
