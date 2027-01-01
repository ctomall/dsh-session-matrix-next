import { describeError } from '../infra/structured-log.js'

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

function safeTokenTotal(tokenUsage) {
  if (tokenUsage === null || typeof tokenUsage !== 'object' || Array.isArray(tokenUsage)) return undefined
  const totals = tokenUsage.totals !== null
    && typeof tokenUsage.totals === 'object'
    && !Array.isArray(tokenUsage.totals)
    ? tokenUsage.totals
    : tokenUsage
  if (totals === null || typeof totals !== 'object' || Array.isArray(totals)) return undefined
  const fields = ['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
  let total = 0
  for (const field of fields) {
    const value = totals[field]
    if (!Number.isSafeInteger(value) || value < 0) return undefined
    total += value
  }
  return Number.isSafeInteger(total) && total >= 0 ? total : undefined
}

function projectionSample(projection, seatId) {
  if (projection === null || typeof projection !== 'object' || Array.isArray(projection)) return null
  const values = projection.values
  if (values === null || typeof values !== 'object' || Array.isArray(values)) return null
  const sample = { seatId }
  const tokenTotal = safeTokenTotal(values.tokenUsage)
  if (tokenTotal !== undefined) sample.tokenTotal = tokenTotal
  const pressure = values.contextPressure
  if (
    pressure !== null
    && typeof pressure === 'object'
    && !Array.isArray(pressure)
    && Number.isSafeInteger(pressure.pressureTokens)
    && pressure.pressureTokens >= 0
    && Number.isSafeInteger(pressure.contextWindow)
    && pressure.contextWindow > 0
  ) {
    sample.pressureTokens = pressure.pressureTokens
    sample.contextWindow = pressure.contextWindow
  }
  if (sample.tokenTotal === undefined && sample.pressureTokens === undefined) return null
  return sample
}

/**
 * Passively reads DSH session projections for bound seats and records token or
 * context changes through the Actor. The projections API does not activate a
 * session; a missing projection is treated as "unavailable", never as zero.
 */
export class BudgetManager {
  constructor({
    core,
    sessions,
    clock = () => new Date().toISOString(),
    intervalMs = 3000,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(core !== null && typeof core === 'object', 'BudgetManager 需要 core。')
    assert(typeof core.bootstrap === 'function', 'core 缺少 bootstrap。')
    assert(typeof core.submitBudget === 'function', 'core 缺少 submitBudget。')
    assert(sessions !== null && typeof sessions === 'object', 'BudgetManager 需要 sessions。')
    assert(typeof sessions.projections === 'function', 'sessions 缺少 projections。')
    assert(typeof clock === 'function', 'clock 必须是函数。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    this.core = core
    this.sessions = sessions
    this.clock = clock
    this.intervalMs = intervalMs
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.running = false
    this.ticking = false
    this.timer = null
    this.currentTick = null
    this.lastError = null
    this.lastSampleKey = ''
    this.sequence = 0
  }

  log(level, message, error) {
    if (this.structuredLogger) {
      const detail = describeError(error)
      this.structuredLogger.emit(level, 'budget', 'worker.log', {
        projectId: this.core?.projectId ?? null,
        ...detail,
        reason: message,
      })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.warn
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] budget: ' + message, error)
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
    if (this.ticking) return Promise.resolve(false)
    this.ticking = true
    const promise = this.sample().finally(() => {
      this.ticking = false
      if (this.currentTick === promise) this.currentTick = null
    })
    this.currentTick = promise
    return promise
  }

  async sample() {
    this.lastError = null
    try {
      if (typeof this.core.isReadOnly === 'function' && this.core.isReadOnly()) return false
      const view = await this.core.bootstrap()
      if (view.project === null) return false
      if (view.budget?.day !== this.clock().slice(0, 10)) {
        // Force a sample on a UTC day change so the aggregate can reset its
        // counters even when the raw cumulative token values did not move.
        this.lastSampleKey = ''
      }
      const seats = Object.values(view.snapshot.seats ?? {})
        .filter(seat => seat.state === 'bound')
        .sort((left, right) => String(left.id).localeCompare(String(right.id)))
      if (seats.length === 0) return false
      const samples = []
      for (const seat of seats) {
        try {
          const projection = await this.sessions.projections({ sessionId: seat.sessionId })
          const sample = projectionSample(projection, seat.id)
          if (sample !== null) samples.push(sample)
        } catch (error) {
          this.log('warn', '读取席位投影失败：' + seat.id, error)
        }
      }
      if (samples.length === 0) return false
      const key = JSON.stringify(samples)
      if (key === this.lastSampleKey) return false
      this.lastSampleKey = key
      const operationId = 'budget-sample:' + Date.now() + ':' + String(this.sequence++)
      await this.core.submitBudget({
        type: 'budget.sample',
        operationId,
        payload: { samples },
      })
      this.structuredLogger?.info?.('budget', 'budget.sampled', {
        projectId: this.core?.projectId ?? null,
        correlationId: operationId,
        sampleCount: samples.length,
        seatIds: samples.map(sample => sample.seatId),
        reason: 'sampled',
      })
      return true
    } catch (error) {
      this.lastError = error
      this.log('error', 'budget tick failed', error)
      return false
    }
  }
}
