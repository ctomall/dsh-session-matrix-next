import { describeError } from '../infra/structured-log.js'

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

/**
 * Periodically applies the project retention policy to idle projects. It only
 * rewrites storage when age/count compaction or operation-receipt pruning
 * actually changes the aggregate, so an idle project is read-only on most
 * ticks. DSH sessions and run/event state are never touched.
 */
export class RetentionWorker {
  constructor({
    core,
    clock = () => new Date().toISOString(),
    intervalMs = 60_000,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(core !== null && typeof core === 'object', 'RetentionWorker 需要 core。')
    assert(typeof core.runBackgroundRetention === 'function', 'core 缺少 runBackgroundRetention。')
    assert(typeof clock === 'function', 'clock 必须是函数。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    this.core = core
    this.clock = clock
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
    if (this.structuredLogger) {
      const detail = describeError(error)
      this.structuredLogger.emit(level, 'retention', 'worker.log', {
        projectId: this.core?.projectId ?? null,
        ...detail,
        reason: message,
      })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.warn
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] retention: ' + message, error)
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
      if (typeof this.core.isReadOnly === 'function' && this.core.isReadOnly()) return null
      const result = await this.core.runBackgroundRetention({ now: this.clock() })
      this.lastResult = result
      if (result?.compacted || (result?.prunedOperations ?? 0) > 0) {
        this.structuredLogger?.info?.('retention', 'retention.applied', {
          projectId: this.core?.projectId ?? null,
          baseSeq: result.baseSeq ?? null,
          droppedEvents: result.droppedEvents ?? 0,
          prunedOperations: result.prunedOperations ?? 0,
          trigger: result.trigger ?? 'background',
        })
      }
      return result
    } catch (error) {
      this.lastError = error
      this.log('error', 'worker tick failed', error)
      return null
    }
  }
}
