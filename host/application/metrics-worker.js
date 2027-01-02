import { describeError } from '../infra/structured-log.js'

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

/**
 * Periodically persists cumulative runtime/observability counters so they
 * survive a process restart (the final flush also runs from ProjectHub.close).
 * A tick never touches project aggregates or DSH sessions.
 */
export class MetricsWorker {
  constructor({
    hub,
    intervalMs = 15_000,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(hub !== null && typeof hub === 'object', 'MetricsWorker 需要 hub。')
    assert(typeof hub.persistMetrics === 'function', 'hub 缺少 persistMetrics。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    this.hub = hub
    this.intervalMs = intervalMs
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.running = false
    this.ticking = false
    this.timer = null
    this.currentTick = null
    this.lastError = null
    this.lastResult = null
  }

  log(level, message, error) {
    const detail = describeError(error)
    if (this.structuredLogger) {
      this.structuredLogger.emit(level, 'metrics', 'worker.log', { ...detail, reason: message })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.warn
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] metrics: ' + message, error)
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
    if (this.ticking) return Promise.resolve(null)
    this.ticking = true
    const promise = this.process().finally(() => {
      this.ticking = false
      if (this.currentTick === promise) this.currentTick = null
    })
    this.currentTick = promise
    return promise
  }

  async process() {
    this.lastError = null
    try {
      const result = await this.hub.persistMetrics({ trigger: 'interval' })
      this.lastResult = result
      if (result !== null && result !== undefined && result.saved === false && result.reason !== 'not_open') {
        this.log('warn', 'metrics persistence failed: ' + String(result.reason ?? 'unknown'))
      }
      return result
    } catch (error) {
      this.lastError = error
      this.log('error', 'worker tick failed', error)
      return null
    }
  }
}
