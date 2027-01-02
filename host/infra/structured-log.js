import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

const LEVELS = new Set(['debug', 'info', 'warn', 'error'])
const MAX_STRING = 240
const MAX_ARRAY = 20
const SENSITIVE_KEY = /^(payload|report|reports|summary|brief|text|messages|message|content|prompt|promptText|apiKey|secret|token|accessToken|refreshToken|authorization|credential|credentials|body)$/i

export const DEFAULT_LOG_MAX_BYTES = 5 * 1024 * 1024
export const DEFAULT_LOG_MAX_FILES = 5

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

export function readLogRotationConfig(env = process.env) {
  const maxBytesRaw = Number(env?.SMN_LOG_MAX_BYTES ?? DEFAULT_LOG_MAX_BYTES)
  const maxFilesRaw = Number(env?.SMN_LOG_MAX_FILES ?? DEFAULT_LOG_MAX_FILES)
  return {
    maxBytes: Number.isSafeInteger(maxBytesRaw) && maxBytesRaw >= 0 ? maxBytesRaw : DEFAULT_LOG_MAX_BYTES,
    maxFiles: Number.isSafeInteger(maxFilesRaw) && maxFilesRaw >= 1 ? maxFilesRaw : DEFAULT_LOG_MAX_FILES,
  }
}

/**
 * Append-only JSON-line file sink with size-based local rotation. `maxFiles`
 * counts the active file plus archives (`.1` … `.maxFiles-1`); a single line
 * larger than `maxBytes` is still written, and rotation happens before the
 * next line. Logging failures never break the plugin.
 */
export function createFileLogSink(file, options = {}) {
  if (typeof file !== 'string' || file.trim().length === 0) return null
  const target = file.trim()
  const maxBytes = Number.isSafeInteger(options.maxBytes) && options.maxBytes >= 0
    ? options.maxBytes
    : DEFAULT_LOG_MAX_BYTES
  const maxFiles = Number.isSafeInteger(options.maxFiles) && options.maxFiles >= 1
    ? options.maxFiles
    : DEFAULT_LOG_MAX_FILES
  try {
    mkdirSync(dirname(target), { recursive: true })
  } catch {
    return null
  }
  let size = 0
  let rotations = 0
  let lastRotatedAt = null
  try {
    if (existsSync(target)) size = statSync(target).size
  } catch {
    size = 0
  }
  function archivePath(index) {
    return target + '.' + index
  }
  function rotate() {
    if (maxFiles <= 1) {
      rmSync(target, { force: true })
    } else {
      rmSync(archivePath(maxFiles - 1), { force: true })
      for (let index = maxFiles - 2; index >= 1; index -= 1) {
        const from = archivePath(index)
        if (existsSync(from)) renameSync(from, archivePath(index + 1))
      }
      if (existsSync(target)) renameSync(target, archivePath(1))
    }
    size = 0
    rotations += 1
    lastRotatedAt = new Date().toISOString()
  }
  return {
    file: target,
    write(line) {
      const payload = String(line) + '\n'
      const bytes = Buffer.byteLength(payload, 'utf8')
      try {
        if (maxBytes > 0 && size > 0 && size + bytes > maxBytes) rotate()
        appendFileSync(target, payload, 'utf8')
        size += bytes
      } catch {
        // Logging must never break the plugin.
      }
    },
    stats() {
      return { file: target, maxBytes, maxFiles, bytes: size, rotations, lastRotatedAt }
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

  function restoreStats(saved) {
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return
    if (Number.isSafeInteger(saved.total) && saved.total >= 0) total += saved.total
    if (saved.byLevel !== null && typeof saved.byLevel === 'object' && !Array.isArray(saved.byLevel)) {
      for (const level of LEVELS) {
        const count = saved.byLevel[level]
        if (Number.isSafeInteger(count) && count > 0) byLevel[level] += count
      }
    }
  }

  return {
    emit,
    debug: (component, event, fields) => emit('debug', component, event, fields),
    info: (component, event, fields) => emit('info', component, event, fields),
    warn: (component, event, fields) => emit('warn', component, event, fields),
    error: (component, event, fields) => emit('error', component, event, fields),
    recent: (count = 50) => buffer.slice(-Math.max(0, count)).map(record => structuredClone(record)),
    restoreStats,
    stats: () => ({
      buffered: buffer.length,
      total,
      byLevel: { ...byLevel },
      sink: sink !== null && typeof sink === 'object' && typeof sink.stats === 'function' ? sink.stats() : null,
    }),
    bufferSize: limit,
  }
}
