export const OBSERVABILITY_FORMAT = 'smn-observability/1'
export const OBSERVABILITY_SCHEMA_VERSION = 1
export const GLOBAL_OBSERVABILITY_KEY = 'observability/global'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function safeText(value, max = 240) {
  if (typeof value !== 'string') return null
  const text = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (text.length === 0) return null
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

export function projectObservabilityKey(projectId) {
  if (typeof projectId !== 'string' || projectId.trim().length === 0) {
    throw new TypeError('项目 ID 必须是非空字符串。')
  }
  return 'observability/project/' + projectId
}

export function emptyActorMetrics() {
  return {
    processed: 0,
    failed: 0,
    maxQueueDepth: 0,
    durations: [],
    lastCommandAt: null,
    lastError: null,
  }
}

export function normalizeActorMetrics(raw) {
  if (!isPlainObject(raw)) return emptyActorMetrics()
  const durations = Array.isArray(raw.durations)
    ? raw.durations.filter(value => typeof value === 'number' && Number.isFinite(value) && value >= 0).slice(-200)
    : []
  return {
    processed: safeCount(raw.processed),
    failed: safeCount(raw.failed),
    maxQueueDepth: safeCount(raw.maxQueueDepth),
    durations,
    lastCommandAt: safeText(raw.lastCommandAt, 80),
    lastError: safeText(raw.lastError, 240),
  }
}

export function buildProjectObservabilityRecord({ projectId, savedAt, actor }) {
  return {
    format: OBSERVABILITY_FORMAT,
    schemaVersion: OBSERVABILITY_SCHEMA_VERSION,
    scope: 'project',
    projectId,
    savedAt,
    actor: normalizeActorMetrics(actor),
  }
}

export function parseProjectObservabilityRecord(raw, projectId) {
  if (!isPlainObject(raw)) return null
  if (raw.format !== OBSERVABILITY_FORMAT) return null
  if (!Number.isSafeInteger(raw.schemaVersion) || raw.schemaVersion < 1 || raw.schemaVersion > OBSERVABILITY_SCHEMA_VERSION) return null
  if (raw.scope !== undefined && raw.scope !== 'project') return null
  if (raw.projectId !== projectId) return null
  if (typeof raw.savedAt !== 'string' || Number.isNaN(Date.parse(raw.savedAt))) return null
  return {
    savedAt: raw.savedAt,
    actor: normalizeActorMetrics(raw.actor),
  }
}

export function normalizeLogStats(raw) {
  if (!isPlainObject(raw)) return { total: 0, byLevel: {} }
  const byLevel = {}
  if (isPlainObject(raw.byLevel)) {
    for (const level of ['debug', 'info', 'warn', 'error']) {
      const count = safeCount(raw.byLevel[level])
      if (count > 0) byLevel[level] = count
    }
  }
  return { total: safeCount(raw.total), byLevel }
}

function normalizeChannelStats(raw) {
  if (!isPlainObject(raw)) return null
  const channel = safeText(raw.channel, 40)
  if (channel === null) return null
  return {
    channel,
    queued: safeCount(raw.queued),
    delivered: safeCount(raw.delivered),
    failed: safeCount(raw.failed),
    dropped: safeCount(raw.dropped),
    retried: safeCount(raw.retried),
    exhausted: safeCount(raw.exhausted),
    lastAttemptAt: safeText(raw.lastAttemptAt, 80),
    lastError: safeText(raw.lastError, 240),
  }
}

export function normalizeNotificationStats(raw) {
  if (!isPlainObject(raw)) {
    return {
      queued: 0,
      delivered: 0,
      failed: 0,
      dropped: 0,
      retried: 0,
      exhausted: 0,
      lastAttemptAt: null,
      lastError: null,
      channels: [],
    }
  }
  const channels = Array.isArray(raw.channels)
    ? raw.channels.map(normalizeChannelStats).filter(item => item !== null).slice(0, 4)
    : []
  return {
    queued: safeCount(raw.queued),
    delivered: safeCount(raw.delivered),
    failed: safeCount(raw.failed),
    dropped: safeCount(raw.dropped),
    retried: safeCount(raw.retried),
    exhausted: safeCount(raw.exhausted),
    lastAttemptAt: safeText(raw.lastAttemptAt, 80),
    lastError: safeText(raw.lastError, 240),
    channels,
  }
}

export function normalizeGlobalRateLimitStats(raw) {
  if (!isPlainObject(raw)) {
    return { allowed: 0, rejected: 0, lastRejectedAt: null, lastRejectedReason: null }
  }
  return {
    allowed: safeCount(raw.allowed),
    rejected: safeCount(raw.rejected),
    lastRejectedAt: safeText(raw.lastRejectedAt, 80),
    lastRejectedReason: safeText(raw.lastRejectedReason, 80),
  }
}

export function buildGlobalObservabilityRecord({ savedAt, logs, notifications, globalRateLimit }) {
  return {
    format: OBSERVABILITY_FORMAT,
    schemaVersion: OBSERVABILITY_SCHEMA_VERSION,
    scope: 'global',
    savedAt,
    logs: normalizeLogStats(logs),
    notifications: normalizeNotificationStats(notifications),
    globalRateLimit: normalizeGlobalRateLimitStats(globalRateLimit),
  }
}

export function parseGlobalObservabilityRecord(raw) {
  if (!isPlainObject(raw)) return null
  if (raw.format !== OBSERVABILITY_FORMAT) return null
  if (!Number.isSafeInteger(raw.schemaVersion) || raw.schemaVersion < 1 || raw.schemaVersion > OBSERVABILITY_SCHEMA_VERSION) return null
  if (raw.scope !== 'global') return null
  if (typeof raw.savedAt !== 'string' || Number.isNaN(Date.parse(raw.savedAt))) return null
  return {
    savedAt: raw.savedAt,
    logs: normalizeLogStats(raw.logs),
    notifications: normalizeNotificationStats(raw.notifications),
    globalRateLimit: normalizeGlobalRateLimitStats(raw.globalRateLimit),
  }
}
