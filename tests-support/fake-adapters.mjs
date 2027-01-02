export class FakeKvTable {
  constructor() {
    this.records = new Map()
    this.puts = 0
  }

  get(key) {
    return this.records.has(key) ? structuredClone(this.records.get(key)) : undefined
  }

  async put(key, value) {
    this.puts += 1
    this.records.set(key, structuredClone(value))
  }

  async delete(key) {
    this.records.delete(key)
  }
}

export class FakeStorageDomain {
  constructor() {
    this.opened = []
    this.closed = 0
    this.units = new Map()
  }

  async open(spec) {
    this.opened.push(spec)
    const tables = new Map()
    for (const tableName of Object.keys(spec.tables ?? {})) {
      tables.set(tableName, new FakeKvTable())
    }
    this.units.set(spec.name, tables)
    return {
      name: spec.name,
      table(name) {
        const table = tables.get(name)
        if (table === undefined) throw new Error('table 不存在：' + name)
        return table
      },
      close: async () => {
        this.closed += 1
      },
    }
  }
}

export class FakeSessionAdapter {
  constructor() {
    this.sessions = new Map()
    this.archivedIds = new Set()
    this.calls = []
    this.nextSessionId = 1
    this.nextPromptId = 1
    this.projectionsBySession = new Map()
  }

  setProjections(sessionId, projection) {
    this.projectionsBySession.set(sessionId, projection)
  }

  async createSession(request = {}) {
    this.calls.push({ method: 'createSession', request: structuredClone(request) })
    const sessionId = request.sessionId ?? ('session_' + this.nextSessionId++)
    if (this.sessions.has(sessionId)) throw new Error('session 已存在：' + sessionId)
    this.sessions.set(sessionId, {
      id: sessionId,
      cwd: request.cwd,
      agentPreset: request.agentPreset ?? null,
      title: null,
      state: { cursor: 0, active: true, running: false, queue: null, pendingInput: [] },
      prompts: [],
      nextSeq: 1,
    })
    return {
      sessionId,
      ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
    }
  }

  async renameSession(sessionId, title) {
    this.calls.push({ method: 'renameSession', sessionId, title })
    if (typeof title !== 'string' || title.trim().length === 0) {
      const error = new Error('session title must contain visible characters')
      error.code = 'session/title-invalid'
      throw error
    }
    const session = this.requireSession(sessionId)
    session.title = title.trim()
    return { title: session.title, seq: session.nextSeq++ }
  }

  async promptText({ sessionId, text, mode = 'queue', requestId } = {}) {
    this.calls.push({ method: 'promptText', sessionId, text, mode, requestId })
    const session = this.requireSession(sessionId)
    if (typeof text !== 'string' || text.trim().length === 0) throw new TypeError('text 不能为空。')
    if (mode !== 'queue' && mode !== 'steer') throw new TypeError('mode 只能是 queue 或 steer。')
    session.prompts.push({
      id: requestId ?? ('prompt_' + this.nextPromptId++),
      text,
      mode,
      seq: session.nextSeq++,
    })
    session.state = { ...session.state, active: true, running: true }
    return { accepted: true }
  }

  async resumeQueue(sessionId) {
    this.calls.push({ method: 'resumeQueue', sessionId })
    this.requireSession(sessionId)
    return { accepted: true }
  }

  async findPromptReceipt({ sessionId, requestId } = {}) {
    this.calls.push({ method: 'findPromptReceipt', sessionId, requestId })
    const session = this.requireSession(sessionId)
    const prompt = session.prompts.find(item => item.id === requestId)
    if (prompt === undefined) return null
    return {
      found: true,
      messageId: 'message_' + prompt.seq,
      seq: prompt.seq,
      eventType: 'user/message',
    }
  }

  async listSessions() {
    this.calls.push({ method: 'listSessions' })
    return {
      items: [...this.sessions.values()].map(session => ({
        sessionId: session.id,
        updatedAt: 0,
        running: session.state.running,
        blank: false,
        agentAvailable: true,
        ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
        ...(session.title === null
          ? {}
          : { projections: { kind: 'sequenced', values: { title: session.title } } }),
      })),
    }
  }

  async archiveSession(sessionId, { stopActivity = false } = {}) {
    this.calls.push({ method: 'archiveSession', sessionId, stopActivity })
    const session = this.sessions.get(sessionId)
    if (session === undefined) {
      const error = new Error('session not found: ' + sessionId)
      error.code = 'session_not_found'
      throw error
    }
    if (!stopActivity && session.state.running) {
      const error = new Error('session is active: ' + sessionId)
      error.code = 'workspace/session-active'
      throw error
    }
    this.archivedIds.add(sessionId)
    if (stopActivity) session.state = { ...session.state, running: false }
    return { archived: true }
  }

  async archivedSessionIds() {
    this.calls.push({ method: 'archivedSessionIds' })
    return [...this.archivedIds]
  }

  async projections({ sessionId } = {}) {
    this.calls.push({ method: 'projections', sessionId })
    return this.projectionsBySession.get(sessionId) ?? null
  }

  async state(sessionId) {
    this.calls.push({ method: 'state', sessionId })
    return structuredClone(this.requireSession(sessionId).state)
  }

  async wait({ sessionId } = {}) {
    this.calls.push({ method: 'wait', sessionId })
    const state = structuredClone(this.requireSession(sessionId).state)
    const reason = state.pendingInput.length > 0 ? 'input-required' : state.running ? 'timeout' : 'idle'
    return { reason, state, output: { records: [], truncated: false } }
  }

  async cancel(sessionId) {
    this.calls.push({ method: 'cancel', sessionId })
    const session = this.requireSession(sessionId)
    session.state = { ...session.state, running: false }
    return { accepted: true }
  }

  finishTurn(sessionId, { pendingInput = [] } = {}) {
    const session = this.requireSession(sessionId)
    session.state = {
      ...session.state,
      running: false,
      pendingInput: [...pendingInput],
    }
    return structuredClone(session.state)
  }

  setState(sessionId, patch) {
    const session = this.requireSession(sessionId)
    session.state = { ...session.state, ...structuredClone(patch) }
    return structuredClone(session.state)
  }

  requireSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      throw new TypeError('sessionId 必须是非空字符串。')
    }
    const session = this.sessions.get(sessionId)
    if (session === undefined) throw new Error('session 不存在：' + sessionId)
    return session
  }
}

export class FakeToolsAdapter {
  constructor() {
    this.registered = new Map()
    this.restrictions = []
    this.guards = []
  }

  register(tool) {
    if (tool === null || typeof tool !== 'object' || typeof tool.name !== 'string' || !tool.name) {
      throw new TypeError('tool.name 必须是非空字符串。')
    }
    if (this.registered.has(tool.name)) throw new Error('tool 已注册：' + tool.name)
    this.registered.set(tool.name, tool)
    return () => {
      if (this.registered.get(tool.name) === tool) this.registered.delete(tool.name)
    }
  }

  restrict(filter) {
    this.restrictions.push(filter)
    return () => {
      const index = this.restrictions.indexOf(filter)
      if (index >= 0) this.restrictions.splice(index, 1)
    }
  }

  guard(guard) {
    if (typeof guard !== 'function') throw new TypeError('guard 必须是函数。')
    this.guards.push(guard)
    return () => {
      const index = this.guards.indexOf(guard)
      if (index >= 0) this.guards.splice(index, 1)
    }
  }
}

export class FakeTokenMeterAdapter {
  constructor({ pressureTokens, contextWindow } = {}) {
    this.pressureTokens = pressureTokens
    this.contextWindow = contextWindow
    this.calls = []
  }

  contextPressure(session) {
    this.calls.push(session)
    const result = {}
    if (this.pressureTokens !== undefined) result.pressureTokens = this.pressureTokens
    if (this.contextWindow !== undefined) result.contextWindow = this.contextWindow
    return result
  }
}
