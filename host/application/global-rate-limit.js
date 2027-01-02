export const DEFAULT_GLOBAL_RATE_LIMIT = Object.freeze({
  windowMs: 60_000,
  max: 1200,
})

function positiveInteger(value, fallback) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : fallback
}

/** Normalize the Host-wide command rate window; `max: 0` disables it. */
export function normalizeGlobalRateLimit(value) {
  if (value === null || value === undefined || value === false) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const rawMax = Number(value.max)
  if (!Number.isSafeInteger(rawMax) || rawMax < 0) return null
  return {
    windowMs: positiveInteger(value.windowMs, DEFAULT_GLOBAL_RATE_LIMIT.windowMs),
    max: rawMax,
  }
}

/**
 * Host-wide sliding-window limiter shared by every project Actor in one DSH
 * process. It limits owner/agent commands, not timer/outbox/budget bookkeeping.
 * The window timestamps are process memory; cumulative allow/reject counters
 * can be persisted and restored for diagnostics.
 */
export class GlobalRateLimiter {
  constructor({
    windowMs = DEFAULT_GLOBAL_RATE_LIMIT.windowMs,
    max = DEFAULT_GLOBAL_RATE_LIMIT.max,
    now = () => Date.now(),
  } = {}) {
    this.windowMs = positiveInteger(windowMs, DEFAULT_GLOBAL_RATE_LIMIT.windowMs)
    this.max = Number.isSafeInteger(max) && max >= 0 ? max : DEFAULT_GLOBAL_RATE_LIMIT.max
    this.now = typeof now === 'function' ? now : () => Date.now()
    this.timestamps = []
    this.counters = {
      allowed: 0,
      rejected: 0,
      lastRejectedAt: null,
      lastRejectedReason: null,
    }
  }

  get enabled() {
    return this.max > 0
  }

  prune(nowMs) {
    const cutoff = nowMs - this.windowMs
    while (this.timestamps.length > 0 && this.timestamps[0] <= cutoff) this.timestamps.shift()
  }

  consume() {
    if (!this.enabled) return { allowed: true, enabled: false }
    const nowMs = this.now()
    this.prune(nowMs)
    if (this.timestamps.length >= this.max) {
      const retryAfterMs = Math.max(1, this.timestamps[0] + this.windowMs - nowMs)
      this.counters.rejected += 1
      this.counters.lastRejectedAt = new Date(nowMs).toISOString()
      this.counters.lastRejectedReason = 'global_rate'
      return {
        allowed: false,
        enabled: true,
        reason: 'global_rate',
        retryAfterMs,
        windowMs: this.windowMs,
        max: this.max,
      }
    }
    this.timestamps.push(nowMs)
    this.counters.allowed += 1
    return { allowed: true, enabled: true }
  }

  restoreStats(saved) {
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return
    for (const field of ['allowed', 'rejected']) {
      if (Number.isSafeInteger(saved[field]) && saved[field] >= 0) {
        this.counters[field] += saved[field]
      }
    }
    if (typeof saved.lastRejectedAt === 'string') this.counters.lastRejectedAt = saved.lastRejectedAt
    if (typeof saved.lastRejectedReason === 'string') this.counters.lastRejectedReason = saved.lastRejectedReason
  }

  stats() {
    const nowMs = this.now()
    this.prune(nowMs)
    const used = this.timestamps.length
    return {
      enabled: this.enabled,
      windowMs: this.windowMs,
      max: this.max,
      used,
      remaining: this.enabled ? Math.max(0, this.max - used) : null,
      resetAt: used > 0 ? new Date(this.timestamps[0] + this.windowMs).toISOString() : null,
      allowed: this.counters.allowed,
      rejected: this.counters.rejected,
      lastRejectedAt: this.counters.lastRejectedAt,
      lastRejectedReason: this.counters.lastRejectedReason,
    }
  }
}
