import { randomUUID } from 'node:crypto'

const CONTROLLER_METHODS = ['create', 'prompt', 'resumeQueue', 'state', 'wait', 'cancel', 'list', 'events']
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

function promptReceiptFromEvent(event, requestId) {
  if (event === null || typeof event !== 'object') return null
  let messages
  if (event.type === 'user/message') messages = [event.data]
  else if (event.type === 'agent/inbox/spliced') messages = event.data?.inserted
  else return null
  if (!Array.isArray(messages)) return null
  for (const message of messages) {
    const source = message?.source
    if (source === undefined || source === null) continue
    if (source.kind !== 'user' && source.kind !== 'retry') continue
    if (source.rpcId !== requestId) continue
    return {
      found: true,
      messageId: typeof message.id === 'string' && message.id.length > 0 ? message.id : null,
      seq: Number.isSafeInteger(event.seq) ? event.seq : null,
      eventType: event.type,
    }
  }
  return null
}

/**
 * Thin adapter over DSH sessionController. It keeps DSH request shapes,
 * branded ids and AbortSignal handling in one place for the application layer.
 */
export class DshSessionAdapter {
  constructor(sessionController, { workspaceRegistry = null, workspaceController = null } = {}) {
    if (sessionController === null || typeof sessionController !== 'object') {
      throw new TypeError('DshSessionAdapter 需要 sessionController 服务。')
    }
    for (const method of CONTROLLER_METHODS) {
      if (typeof sessionController[method] !== 'function') {
        throw new TypeError('sessionController 缺少方法：' + method)
      }
    }
    this.sessionController = sessionController
    if (
      workspaceRegistry !== null
      && typeof workspaceRegistry !== 'object'
      && typeof workspaceRegistry !== 'function'
    ) {
      throw new TypeError('workspaceRegistry 必须是对象、函数或 null。')
    }
    if (
      workspaceController !== null
      && typeof workspaceController !== 'object'
      && typeof workspaceController !== 'function'
    ) {
      throw new TypeError('workspaceController 必须是对象、函数或 null。')
    }
    this.resolveWorkspaceRegistry = typeof workspaceRegistry === 'function'
      ? workspaceRegistry
      : () => workspaceRegistry
    this.resolveWorkspaceController = typeof workspaceController === 'function'
      ? workspaceController
      : () => workspaceController
  }

  async createSession(request = {}) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) {
      throw new TypeError('createSession 的 request 必须是对象。')
    }
    return this.sessionController.create(compactRequest(CREATE_FIELDS, request))
  }

  /**
   * Resolve the Workspace new Sessions of one project directory belong to,
   * creating it on first use. Returns null when the DSH Workspace service is
   * unavailable so callers can fall back to the older cwd-only request shape.
   */
  async ensureWorkspace(rootPath, title) {
    requireNonEmptyString(rootPath, 'rootPath')
    const registry = this.resolveWorkspaceRegistry()
    if (registry === null || registry === undefined) return null
    const canResolve = typeof registry.resolveByPath === 'function'
    const canCreate = typeof registry.create === 'function'
    if (!canResolve && !canCreate) return null
    if (canResolve) {
      const existing = await registry.resolveByPath(rootPath)
      if (existing !== undefined && existing !== null) return existing
    }
    if (!canCreate) return null
    const normalizedTitle = typeof title === 'string' ? title.trim() : ''
    return normalizedTitle.length > 0
      ? await registry.create(rootPath, normalizedTitle)
      : await registry.create(rootPath)
  }

  /**
   * Attach member Sessions that no DSH Workspace accounts yet to the project
   * Workspace. Sessions already owned by any Workspace (including another
   * project's) are left untouched. Returns a per-session summary for logs and
   * tests; an unavailable Workspace service is reported, never thrown.
   */
  async reconcileSessionWorkspaces({ rootPath, title, sessionIds } = {}) {
    requireNonEmptyString(rootPath, 'rootPath')
    const registry = this.resolveWorkspaceRegistry()
    if (registry === null || registry === undefined || typeof registry.resolveBySession !== 'function') {
      return { available: false, workspaceId: null, attached: [], alreadyAccounted: [], failed: [] }
    }
    const unique = []
    const seen = new Set()
    for (const raw of Array.isArray(sessionIds) ? sessionIds : []) {
      if (typeof raw !== 'string' || raw.trim().length === 0) continue
      const sessionId = raw.trim()
      if (seen.has(sessionId)) continue
      seen.add(sessionId)
      unique.push(sessionId)
    }
    const unaccounted = []
    const alreadyAccounted = []
    for (const sessionId of unique) {
      if (registry.resolveBySession(sessionId) === undefined) unaccounted.push(sessionId)
      else alreadyAccounted.push(sessionId)
    }
    if (unaccounted.length === 0) {
      return { available: true, workspaceId: null, attached: [], alreadyAccounted, failed: [] }
    }
    let workspace
    try {
      workspace = await this.ensureWorkspace(rootPath, title)
    } catch (error) {
      return {
        available: true,
        workspaceId: null,
        attached: [],
        alreadyAccounted,
        failed: unaccounted.map(sessionId => ({
          sessionId,
          code: error?.code ?? error?.name ?? null,
          message: error?.message ?? String(error),
        })),
      }
    }
    if (workspace === null || workspace === undefined || typeof workspace.attachSession !== 'function') {
      return { available: false, workspaceId: null, attached: [], alreadyAccounted, failed: [] }
    }
    const attached = []
    const failed = []
    for (const sessionId of unaccounted) {
      // Ownership is decided again at attach time because another writer may
      // have claimed the Session while the project Workspace was resolving.
      if (registry.resolveBySession(sessionId) !== undefined) {
        alreadyAccounted.push(sessionId)
        continue
      }
      try {
        await workspace.attachSession(sessionId)
        attached.push(sessionId)
      } catch (error) {
        if (error?.name === 'WorkspaceSessionOwnedError' || error?.code === 'WORKSPACE_SESSION_OWNED') {
          alreadyAccounted.push(sessionId)
          continue
        }
        failed.push({
          sessionId,
          code: error?.code ?? error?.name ?? null,
          message: error?.message ?? String(error),
        })
      }
    }
    return {
      available: true,
      workspaceId: typeof workspace.id === 'string' ? workspace.id : null,
      attached,
      alreadyAccounted,
      failed,
    }
  }

  /**
   * Apply an explicit display title to a freshly created session. The title
   * service is optional on older DSH faces, so callers can clean up the
   * unbound session when this method rejects.
   */
  async renameSession(sessionId, title) {
    requireNonEmptyString(sessionId, 'sessionId')
    requireNonEmptyString(title, 'title')
    if (typeof this.sessionController.rename !== 'function') {
      const error = new Error('当前 DSH 版本未提供会话标题设置能力。')
      error.code = 'session_title_unavailable'
      throw error
    }
    return this.sessionController.rename({ sessionId, title })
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

  /**
   * Reconcile a delivery by finding the DSH user/inbox message carrying the
   * stable prompt request id. Scan a bounded set of recent history pages.
   */
  async findPromptReceipt({ sessionId, requestId, maxMessages = 200, maxPages = 5, signal } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    requireNonEmptyString(requestId, 'requestId')
    if (!Number.isSafeInteger(maxMessages) || maxMessages <= 0) throw new TypeError('maxMessages 必须是正整数。')
    if (!Number.isSafeInteger(maxPages) || maxPages <= 0) throw new TypeError('maxPages 必须是正整数。')
    const normalizedSignal = normalizeSignal(signal)
    let beforeSeq
    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const request = {
        address: { kind: 'session', sessionId },
        maxMessages,
      }
      if (beforeSeq !== undefined) request.beforeSeq = beforeSeq
      const page = await this.sessionController.events(request, normalizedSignal)
      const records = Array.isArray(page?.records) ? page.records : []
      let earliest = null
      for (const record of records) {
        if (record?.type !== 'event' || record.event === undefined) continue
        const receipt = promptReceiptFromEvent(record.event, requestId)
        if (receipt !== null) return receipt
        const seq = record.event.seq
        if (Number.isSafeInteger(seq) && (earliest === null || seq < earliest)) earliest = seq
      }
      if (page?.hasMore !== true || earliest === null || earliest <= 0 || beforeSeq === earliest) break
      beforeSeq = earliest
    }
    return null
  }

  async listSessions({ signal } = {}) {
    return this.sessionController.list({}, normalizeSignal(signal))
  }

  /**
   * Archive a Session created by this plugin when binding fails or a stale
   * creation is recovered. DSH has no hard-delete API; archiving hides the
   * Session from grouping and blocks model steps, while leaving its history
   * available. The Workspace registry is the preferred host service because
   * it also exposes the archived id set.
   */
  async archiveSession(sessionId, { stopActivity = false } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    const registry = this.resolveWorkspaceRegistry()
    if (registry !== null && registry !== undefined && typeof registry.archiveSession === 'function') {
      try {
        await registry.archiveSession(sessionId, stopActivity === true ? { stopActivity: true } : {})
        return { archived: true, via: 'workspaceRegistry' }
      } catch (error) {
        if (error?.name === 'WorkspaceUnknownSessionError' || error?.code === 'session/not-found') {
          const missing = new Error('会话不存在：' + sessionId)
          missing.code = 'session_not_found'
          throw missing
        }
        throw error
      }
    }
    const controller = this.resolveWorkspaceController()
    if (controller !== null && controller !== undefined && typeof controller.archiveSession === 'function') {
      try {
        await controller.archiveSession({
          sessionId,
          ...(stopActivity === true ? { stopActivity: true } : {}),
        })
        return { archived: true, via: 'workspaceController' }
      } catch (error) {
        if (error?.name === 'WorkspaceUnknownSessionError' || error?.code === 'session/not-found') {
          const missing = new Error('会话不存在：' + sessionId)
          missing.code = 'session_not_found'
          throw missing
        }
        throw error
      }
    }
    const error = new Error('当前 DSH 版本未提供会话归档能力。')
    error.code = 'session_archive_unavailable'
    throw error
  }

  /** Archived Session ids when the Workspace registry exposes them. */
  async archivedSessionIds() {
    const registry = this.resolveWorkspaceRegistry()
    if (registry === null || registry === undefined) return []
    const ids = registry.archivedSessionIds
    return Array.isArray(ids) ? [...ids] : []
  }

  /**
   * Read a passive projection baseline for budget accounting without
   * activating the Session. Older controller faces may not expose this call.
   */
  async projections({ sessionId, signal } = {}) {
    requireNonEmptyString(sessionId, 'sessionId')
    if (typeof this.sessionController.projections !== 'function') return null
    return this.sessionController.projections({ sessionId }, normalizeSignal(signal))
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
