import { randomUUID } from 'node:crypto'

const CONTROLLER_METHODS = ['create', 'prompt', 'resumeQueue', 'state', 'wait', 'cancel', 'list']
const CREATE_FIELDS = ['workspaceId', 'cwd', 'sessionId', 'agentPreset']
const WAIT_FIELDS = ['timeoutMs', 'afterSeq', 'maxMessages']

function requireNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(label + ' 必须是非空字符串。')
  }
}

function defaultSignal() {
  return new AbortController().signal
}

function compactRequest(fields, request) {
  const next = {}
  for (const field of fields) {
    if (request[field] !== undefined) next[field] = request[field]
  }
  return next
}

function normalizeSignal(signal) {
  if (signal === undefined) return defaultSignal()
  if (signal === null || typeof signal !== 'object' || typeof signal.aborted !== 'boolean') {
    throw new TypeError('signal 必须是 AbortSignal。')
  }
  return signal
}

/**
 * Thin adapter over DSH sessionController. It keeps DSH request shapes,
 * branded ids and AbortSignal handling in one place for the application layer.
 */
export class DshSessionAdapter {
  constructor(sessionController) {
    if (sessionController === null || typeof sessionController !== 'object') {
      throw new TypeError('DshSessionAdapter 需要 sessionController 服务。')
    }
    for (const method of CONTROLLER_METHODS) {
      if (typeof sessionController[method] !== 'function') {
        throw new TypeError('sessionController 缺少方法：' + method)
      }
    }
    this.sessionController = sessionController
  }

  async createSession(request = {}) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) {
      throw new TypeError('createSession 的 request 必须是对象。')
    }
    return this.sessionController.create(compactRequest(CREATE_FIELDS, request))
  }

  async promptText({
    sessionId,
    text,
    mode = 'queue',
    requestId,
    clientTimeZone,
    signal,
  } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    requireNonEmptyString(text, 'text')
    if (mode !== 'queue' && mode !== 'steer') throw new TypeError('mode 只能是 queue 或 steer。')
    if (requestId !== undefined) requireNonEmptyString(requestId, 'requestId')
    if (clientTimeZone !== undefined) requireNonEmptyString(clientTimeZone, 'clientTimeZone')
    const request = {
      requestId: requestId ?? ('smn-' + randomUUID()),
      sessionId,
      mode,
      content: [{ type: 'text', text }],
    }
    if (clientTimeZone !== undefined) request.clientTimeZone = clientTimeZone
    return this.sessionController.prompt(request, normalizeSignal(signal))
  }

  async resumeQueue(sessionId) {
    requireNonEmptyString(sessionId, 'sessionId')
    return this.sessionController.resumeQueue({ sessionId })
  }

  async listSessions({ signal } = {}) {
    return this.sessionController.list({}, normalizeSignal(signal))
  }

  async state(sessionId, { signal } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    return this.sessionController.state({ sessionId }, normalizeSignal(signal))
  }

  async wait({
    sessionId,
    timeoutMs,
    afterSeq,
    maxMessages,
    signal,
  } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    const request = { sessionId, ...compactRequest(WAIT_FIELDS, { timeoutMs, afterSeq, maxMessages }) }
    return this.sessionController.wait(request, normalizeSignal(signal))
  }

  async cancel(sessionId) {
    requireNonEmptyString(sessionId, 'sessionId')
    return this.sessionController.cancel({ sessionId })
  }
}
