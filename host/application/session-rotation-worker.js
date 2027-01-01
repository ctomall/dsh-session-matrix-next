import { describeError } from '../infra/structured-log.js'

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

/**
 * Periodic host-side trigger for automatic session rotation. The worker is a
 * thin timer around ProjectHub.rotateAutomaticSeats(); all safety checks
 * (active runs, policy, directory update, audit) live in the hub and domain.
 * It exists for commands and worker outcomes that never pass through the
 * owner HTTP path, such as in-session Agent reports and timer events.
 */
export class SessionRotationWorker {
  constructor({
    hub,
    projectId,
    intervalMs = 1500,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(hub !== null && typeof hub === 'object', 'SessionRotationWorker 需要 hub。')
    assert(typeof hub.rotateAutomaticSeats === 'function', 'hub 缺少 rotateAutomaticSeats。')
    assert(typeof projectId === 'string' && projectId.length > 0, 'projectId 必须是非空字符串。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    this.hub = hub
    this.projectId = projectId
    this.intervalMs = intervalMs
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.running = false
    this.ticking = false
    this.timer = null
    this.currentTick = null
    this.lastError = null
  }

  logError(error) {
    this.lastError = error
    if (this.structuredLogger) {
      this.structuredLogger.emit('warn', 'rotation', 'worker.log', {
        projectId: this.projectId,
        ...describeError(error),
        reason: 'automatic session rotation tick failed',
      })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger.warn === 'function' ? logger.warn : logger.error
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] rotation: automatic session rotation tick failed', error)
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
    if (this.ticking) return Promise.resolve([])
    this.ticking = true
    const promise = (async () => {
      try {
        this.lastError = null
        return await this.hub.rotateAutomaticSeats(this.projectId)
      } catch (error) {
        this.logError(error)
        return []
      }
    })().finally(() => {
      this.ticking = false
      if (this.currentTick === promise) this.currentTick = null
    })
    this.currentTick = promise
    return promise
  }
}
