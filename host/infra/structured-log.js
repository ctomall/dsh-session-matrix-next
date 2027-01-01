import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const LEVELS = new Set(['debug', 'info', 'warn', 'error'])
const MAX_STRING = 240
const MAX_ARRAY = 20
const SENSITIVE_KEY = /^(payload|report|reports|summary|brief|text|messages|message|content|prompt|promptText|apiKey|secret|token|accessToken|refreshToken|authorization|credential|credentials|body)$/i

function cleanString(value) {
  const text = String(value).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > MAX_STRING ? text.slice(0, MAX_STRING - 1) + '…' : text
}

function sanitizeValue(value, depth = 0) {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return cleanString(value)
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    if (depth > 0) return null
    return value.slice(0, MAX_ARRAY).map(item => sanitizeValue(item, depth + 1)).filter(item => item !== null)
  }
  if (typeof value === 'object') {
    if (depth > 0) return null
    const out = {}
    for (const key of Object.keys(value).slice(0, 20)) {
      if (SENSITIVE_KEY.test(key)) continue
      const cleaned = sanitizeValue(value[key], depth + 1)
      if (cleaned !== null) out[key] = cleaned
    }
    return Object.keys(out).length === 0 ? null : out
  }
  return null
}

/**
 * Safely describe an error for logs: a short code and a bounded reason, never
 * a stack or a raw payload.
 */
export function describeError(error) {
  if (error === null || error === undefined) return { code: null, reason: null }
  if (typeof error === 'string') return { code: null, reason: cleanString(error) }
  const code = typeof error.code === 'string' ? cleanString(error.code) : null
  const raw = typeof error.message === 'string' ? error.message : String(error)
  return { code, reason: cleanString(raw) }
}

/**
 * Append-only JSON-line file sink for operational logs. The host's logger
 * buffer is not guaranteed to be persisted, so structured records are also
 * written to a bounded local file when a path is configured.
 */
export function createFileLogSink(file) {
  if (typeof file !== 'string' || file.trim().length === 0) return null
  const target = file.trim()
  try {
    mkdirSync(dirname(target), { recursive: true })
  } catch {
    return null
  }
  return {
    file: target,
    write(line) {
      try {
        appendFileSync(target, String(line) + '\n', 'utf8')
      } catch {
        // Logging must never break the plugin.
      }
    },
  }
}

/**
 * Emit bounded JSON log lines with stable correlation fields. The logger never
 * receives report bodies, Agent messages, credentials, or raw event payloads:
 * only explicitly supplied scalar/small fields are written.
 */
export function createStructuredLogger({
  sink = null,
  clock = () => new Date().toISOString(),
  bufferSize = 200,
} = {}) {
  const buffer = []
  const byLevel = { debug: 0, info: 0, warn: 0, error: 0 }
  let total = 0
  const limit = Number.isSafeInteger(bufferSize) && bufferSize > 0 ? bufferSize : 200

  function emit(level, component, event, fields = {}) {
    const normalizedLevel = LEVELS.has(level) ? level : 'info'
    const record = {
      ts: clock(),
      level: normalizedLevel,
      component: cleanString(component ?? 'session-matrix-next'),
      event: cleanString(event ?? 'log'),
    }
    if (fields !== null && typeof fields === 'object' && !Array.isArray(fields)) {
      for (const key of Object.keys(fields)) {
        if (key === 'ts' || key === 'level' || key === 'component' || key === 'event') continue
        if (SENSITIVE_KEY.test(key)) continue
        const cleaned = sanitizeValue(fields[key])
        if (cleaned !== null) record[key] = cleaned
      }
    }
    buffer.push(record)
    if (buffer.length > limit) buffer.shift()
    total += 1
    byLevel[normalizedLevel] += 1
    try {
      const line = JSON.stringify(record)
      const target = sink && typeof sink === 'object'
        ? (typeof sink[normalizedLevel] === 'function' ? sink[normalizedLevel] : (typeof sink.log === 'function' ? sink.log : null))
        : null
      if (target !== null) target.call(sink, line)
    } catch {
      // Logging must never break a committed command or a delivery attempt.
    }
    return record
  }

  return {
    emit,
    debug: (component, event, fields) => emit('debug', component, event, fields),
    info: (component, event, fields) => emit('info', component, event, fields),
    warn: (component, event, fields) => emit('warn', component, event, fields),
    error: (component, event, fields) => emit('error', component, event, fields),
    recent: (count = 50) => buffer.slice(-Math.max(0, count)).map(record => structuredClone(record)),
    stats: () => ({ buffered: buffer.length, total, byLevel: { ...byLevel } }),
    bufferSize: limit,
  }
}
