import { buildWorkOrderForRun, renderWorkOrderText } from './work-order.js'
import { describeError } from '../infra/structured-log.js'

const RUN_DELIVER_KIND = 'run.deliver'
const ACCEPTED_RUN_STATES = new Set(['delivered', 'active', 'reported', 'settled'])
const FAILED_RUN_STATES = new Set(['failed', 'cancelled'])

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

function isoAfter(now, ms) {
  return new Date(Date.parse(now) + ms).toISOString()
}

function timeoutSignal(ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms)
  timer.unref?.()
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  }
}

export class OutboxWorker {
  constructor({
    core,
    sessions,
    clock = () => new Date().toISOString(),
    intervalMs = 500,
    leaseMs = 30_000,
    promptTimeoutMs = 15_000,
    maxPerTick = 20,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(core !== null && typeof core === 'object', 'OutboxWorker 需要 core。')
    assert(typeof core.bootstrap === 'function', 'core 缺少 bootstrap。')
    assert(typeof core.submitInternal === 'function', 'core 缺少 submitInternal。')
    assert(typeof core.updateOutbox === 'function', 'core 缺少 updateOutbox。')
    assert(sessions !== null && typeof sessions === 'object', 'OutboxWorker 需要 sessions。')
    assert(typeof sessions.promptText === 'function', 'sessions 缺少 promptText。')
    assert(typeof sessions.findPromptReceipt === 'function', 'sessions 缺少 findPromptReceipt。')
    assert(typeof clock === 'function', 'clock 必须是函数。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    assert(Number.isSafeInteger(leaseMs) && leaseMs > 0, 'leaseMs 必须是正整数。')
    assert(Number.isSafeInteger(promptTimeoutMs) && promptTimeoutMs > 0, 'promptTimeoutMs 必须是正整数。')
    assert(Number.isSafeInteger(maxPerTick) && maxPerTick > 0, 'maxPerTick 必须是正整数。')
    this.core = core
    this.sessions = sessions
    this.clock = clock
    this.intervalMs = intervalMs
    this.leaseMs = leaseMs
    this.promptTimeoutMs = promptTimeoutMs
    this.maxPerTick = maxPerTick
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.running = false
    this.ticking = false
    this.timer = null
    this.currentTick = null
    this.lastError = null
  }

  log(level, message, error) {
    if (this.structuredLogger) {
      const detail = describeError(error)
      this.structuredLogger.emit(level, 'outbox', 'worker.log', {
        projectId: this.core?.projectId ?? null,
        ...detail,
        reason: message,
      })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.warn
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] outbox: ' + message, error)
  }

  start() {
    if (this.timer !== null) return
    this.running = true
    this.timer = setInterval(() => {
      if (this.running) void this.tick()
    }, this.intervalMs)
    this.timer.unref?.()
    void this.tick()
  }

  async stop() {
    this.running = false
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    const current = this.currentTick
    if (current !== null) await current.catch(() => {})
  }

  tick() {
    if (this.ticking) return Promise.resolve(0)
    this.ticking = true
    const promise = this.process().finally(() => {
      this.ticking = false
      if (this.currentTick === promise) this.currentTick = null
    })
    this.currentTick = promise
    return promise
  }

  async process() {
    let processed = 0
    this.lastError = null
    try {
      if (typeof this.core.isReadOnly === 'function' && this.core.isReadOnly()) return processed
      for (let index = 0; index < this.maxPerTick; index += 1) {
        const progressed = await this.processOne()
        if (!progressed) break
        processed += 1
      }
    } catch (error) {
      this.lastError = error
      this.log('error', 'worker tick failed', error)
    }
    return processed
  }

  async processOne() {
    const aggregate = await this.core.bootstrap()
    const snapshot = aggregate.snapshot
    const now = this.clock()
    const nowMs = Date.parse(now)

    for (const effect of aggregate.outbox ?? []) {
      if (effect.kind !== RUN_DELIVER_KIND) continue
      if (effect.state !== 'pending' && effect.state !== 'inflight') continue
      const runId = effect.payload?.runId
      const run = runId === undefined ? undefined : snapshot.runs?.[runId]
      if (run === undefined || run.kind !== effect.payload?.kind) {
        await this.markEffectFailed(effect.id, 'run_missing')
        return true
      }

      if (effect.state === 'pending') {
        if (run.state === 'queued') {
          const due = Date.parse(effect.nextAttemptAt)
          if (Number.isFinite(due) && due > nowMs) continue
          return await this.processDelivery({ effect, run, project: aggregate.project, snapshot })
        }
        if (run.state === 'dispatching') {
          await this.updateEffect({
            id: effect.id,
            state: 'inflight',
            attempts: effect.attempts + 1,
            leaseUntil: isoAfter(now, this.leaseMs),
            lastError: null,
          })
          return true
        }
        if (ACCEPTED_RUN_STATES.has(run.state)) {
          await this.updateEffect({ id: effect.id, state: 'done', leaseUntil: null, lastError: null })
          return true
        }
        if (FAILED_RUN_STATES.has(run.state)) {
          await this.markEffectFailed(effect.id, run.error?.message ?? run.cancellationReason ?? 'run_terminal')
          return true
        }
        continue
      }

      if (run.state === 'dispatching') {
        return await this.processDelivery({ effect, run, project: aggregate.project, snapshot })
      }
      if (run.state === 'queued') {
        await this.updateEffect({
          id: effect.id,
          state: 'pending',
          leaseUntil: null,
          nextAttemptAt: now,
        })
        return true
      }
      if (ACCEPTED_RUN_STATES.has(run.state)) {
        await this.updateEffect({ id: effect.id, state: 'done', leaseUntil: null, lastError: null })
        return true
      }
      if (FAILED_RUN_STATES.has(run.state)) {
        await this.markEffectFailed(effect.id, run.error?.message ?? run.cancellationReason ?? 'run_terminal')
        return true
      }
    }
    return false
  }

  async processDelivery({ effect, run, project, snapshot }) {
    const workItem = run.kind === 'plan' ? null : snapshot.workItems?.[run.workItemId]
    if (run.kind !== 'plan' && workItem === undefined) {
      await this.markEffectFailed(effect.id, 'work_item_missing')
      return true
    }
    if (run.kind === 'plan' && snapshot.objectives?.[run.objectiveId] === undefined) {
      await this.markEffectFailed(effect.id, 'objective_missing')
      return true
    }
    const sessionId = effect.target?.sessionId ?? run.sessionId
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      await this.recordFailure(effect, run, Object.assign(new Error('目标会话未绑定。'), { code: 'session_not_bound' }))
      return true
    }
    const deliveryId = effect.id
    const requestId = 'smn-deliver:' + effect.id
    let text
    try {
      text = renderWorkOrderText(buildWorkOrderForRun({ snapshot, project, workItem, run, deliveryId }))
    } catch (error) {
      await this.markEffectFailed(effect.id, error?.message ?? 'work_order_invalid')
      return true
    }

    if (effect.state === 'inflight') {
      const receipt = await this.findReceipt(sessionId, requestId)
      if (receipt !== null) {
        await this.recordDelivered(effect, run, deliveryId, receipt)
        return true
      }
      await this.updateEffect({
        id: effect.id,
        state: 'inflight',
        attempts: effect.attempts + 1,
        leaseUntil: isoAfter(this.clock(), this.leaseMs),
        lastError: null,
      })
    } else {
      try {
        await this.core.submitInternal({
          type: 'run.dispatching',
          operationId: 'outbox-claim:' + effect.id,
          payload: { runId: run.id, leaseMs: this.leaseMs },
        })
      } catch (error) {
        this.log('warn', '投递领取失败：' + effect.id, error)
        return false
      }
    }

    const timeout = timeoutSignal(this.promptTimeoutMs)
    try {
      const result = await this.sessions.promptText({
        sessionId,
        text,
        mode: 'queue',
        requestId,
        signal: timeout.signal,
      })
      if (result?.accepted !== true) {
        throw Object.assign(new Error('DSH 未接受工作单投递。'), { code: 'delivery_not_accepted' })
      }
    } catch (error) {
      await this.recordFailure(effect, run, error)
      return true
    } finally {
      timeout.clear()
    }

    const receipt = await this.findReceipt(sessionId, requestId)
    await this.recordDelivered(effect, run, deliveryId, receipt)
    return true
  }

  async findReceipt(sessionId, requestId) {
    const timeout = timeoutSignal(this.promptTimeoutMs)
    try {
      return await this.sessions.findPromptReceipt({
        sessionId,
        requestId,
        signal: timeout.signal,
      })
    } catch (error) {
      this.log('warn', '会话历史对账失败：' + requestId, error)
      return null
    } finally {
      timeout.clear()
    }
  }

  async recordDelivered(effect, run, deliveryId, receipt) {
    try {
      await this.core.submitInternal({
        type: 'run.delivered',
        operationId: 'outbox-deliver:' + effect.id,
        payload: {
          runId: run.id,
          deliveryId,
          messageId: receipt?.messageId ?? null,
          receiptSeq: receipt?.seq ?? null,
        },
      })
      this.structuredLogger?.info?.('outbox', 'delivery.sent', {
        projectId: this.core?.projectId ?? null,
        effectId: effect.id,
        runId: run.id,
        workItemId: run.workItemId ?? null,
        attempt: run.attemptNo ?? null,
        effectAttempts: effect.attempts ?? null,
        status: 'delivered',
        correlationId: effect.id,
        reason: receipt === null ? 'accepted_without_receipt' : 'receipt_found',
      })
      return true
    } catch (error) {
      this.log('warn', '记录投递回执失败：' + effect.id, error)
      return false
    }
  }

  async recordFailure(effect, run, error) {
    const code = typeof error?.code === 'string' && error.code.length > 0 ? error.code : 'delivery_failed'
    const message = typeof error?.message === 'string' && error.message.length > 0 ? error.message : '投递失败。'
    const retryable = code !== 'session/not-found' && code !== 'gateway/bad-request' && code !== 'session_not_bound'
    try {
      await this.core.submitInternal({
        type: 'run.fail',
        operationId: 'outbox-fail:' + effect.id,
        payload: {
          runId: run.id,
          retryable,
          error: { code, message },
        },
      })
      this.structuredLogger?.warn?.('outbox', 'delivery.failed', {
        projectId: this.core?.projectId ?? null,
        effectId: effect.id,
        runId: run.id,
        workItemId: run.workItemId ?? null,
        attempt: run.attemptNo ?? null,
        effectAttempts: effect.attempts ?? null,
        correlationId: effect.id,
        code,
        reason: message,
        retryable,
      })
      return true
    } catch (failure) {
      this.log('warn', '记录投递失败回执失败：' + effect.id, failure)
      return false
    }
  }

  async updateEffect(update) {
    await this.core.updateOutbox([update])
  }

  async markEffectFailed(effectId, reason) {
    await this.updateEffect({
      id: effectId,
      state: 'failed',
      leaseUntil: null,
      lastError: typeof reason === 'string' && reason.length > 0 ? reason : 'delivery_failed',
    })
    this.structuredLogger?.warn?.('outbox', 'effect.failed', {
      projectId: this.core?.projectId ?? null,
      effectId,
      correlationId: effectId,
      status: 'failed',
      reason: typeof reason === 'string' && reason.length > 0 ? reason : 'delivery_failed',
    })
  }
}
