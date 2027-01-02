import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export const name = 'smn-m18-probe'
export const inject = ['sessionController', 'agents']

const LOG_PATH = process.env.SMN_M18_PROBE_LOG || '/tmp/smn-m18-probe.log'
const STATE_PATH = process.env.SMN_M18_PROBE_STATE || '/tmp/smn-m18-probe-state.json'
const SESSIONS_FILE = process.env.SMN_M18_SESSIONS_FILE || '/tmp/smn-m18-sessions.json'
const AUDIT_FILE = process.env.SMN_M18_AUDIT_FILE || '/tmp/smn-m18-audit.json'
const WORKDIR = process.env.SMN_M18_WORKDIR || '/tmp/smn-m18-workspace'
const PROVIDER = process.env.SMN_M18_PROVIDER || 'scripted'
const MODEL = process.env.SMN_M18_MODEL || 'scripted-model'
const CRASH_MODE = process.env.SMN_M18_CRASH_MODE || 'none'
const EXEC_SESSION = process.env.SMN_M18_EXEC_SESSION || 'session-smn-m18-exec'
const REVIEW_SESSION = process.env.SMN_M18_REVIEW_SESSION || 'session-smn-m18-review'
const COORD_SESSION = process.env.SMN_M18_COORD_SESSION || 'session-smn-m18-coord'

for (const path of [LOG_PATH, STATE_PATH, SESSIONS_FILE, AUDIT_FILE]) {
  mkdirSync(dirname(path), { recursive: true })
}

function log(entry) {
  appendFileSync(LOG_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

function writeState(entry) {
  writeFileSync(STATE_PATH, JSON.stringify({ at: new Date().toISOString(), ...entry }, null, 2))
  log({ phase: 'state', ...entry })
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function createAndSelect(ctx) {
  if (existsSync(SESSIONS_FILE)) {
    const existing = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8'))
    log({ phase: 'sessions-exist', existing })
    return existing
  }
  log({ phase: 'create-sessions', workdir: WORKDIR, provider: PROVIDER, model: MODEL })
  const exec = await ctx.sessionController.create({
    sessionId: EXEC_SESSION,
    cwd: WORKDIR,
    agentPreset: 'standard',
  })
  const review = await ctx.sessionController.create({
    sessionId: REVIEW_SESSION,
    cwd: WORKDIR,
    agentPreset: 'standard',
  })
  const coord = await ctx.sessionController.create({
    sessionId: COORD_SESSION,
    cwd: WORKDIR,
    agentPreset: 'standard',
  })
  log({ phase: 'created', exec, review, coord })
  let selected = null
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const execSelection = await ctx.sessionController.selectModel({
        sessionId: exec.sessionId,
        provider: PROVIDER,
        model: MODEL,
      })
      const reviewSelection = await ctx.sessionController.selectModel({
        sessionId: review.sessionId,
        provider: PROVIDER,
        model: MODEL,
      })
      const coordSelection = await ctx.sessionController.selectModel({
        sessionId: coord.sessionId,
        provider: PROVIDER,
        model: MODEL,
      })
      selected = { execSelection, reviewSelection, coordSelection }
      break
    } catch (error) {
      log({
        phase: 'select-retry',
        attempt,
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      })
      await sleep(500)
    }
  }
  if (selected === null) throw new Error('selectModel failed for scripted provider')
  log({ phase: 'selected', selected })
  const result = {
    exec: exec.sessionId,
    review: review.sessionId,
    coord: coord.sessionId,
    provider: PROVIDER,
    model: MODEL,
    selectedAt: new Date().toISOString(),
  }
  writeFileSync(SESSIONS_FILE, JSON.stringify(result, null, 2))
  log({ phase: 'sessions-written', result })
  return result
}

function installPromptCrashHook(ctx) {
  if (CRASH_MODE === 'none') {
    log({ phase: 'prompt-hook', mode: 'none' })
    return
  }
  const service = ctx.sessionController
  const originalPrompt = service.prompt.bind(service)
  let calls = 0
  service.prompt = async function patchedPrompt(request, signal) {
    calls += 1
    log({ phase: 'prompt-call', call: calls, mode: CRASH_MODE, sessionId: request?.sessionId ?? null, requestId: request?.requestId ?? null })
    if (calls === 1 && CRASH_MODE === 'block-first-prompt') {
      writeState({
        phase: 'blocking-first-prompt',
        sessionId: request?.sessionId ?? null,
        requestId: request?.requestId ?? null,
        mode: CRASH_MODE,
      })
      await new Promise(() => {})
    }
    const result = await originalPrompt(request, signal)
    if (calls === 1 && CRASH_MODE === 'accept-then-block') {
      writeState({
        phase: 'accepted-first-prompt',
        sessionId: request?.sessionId ?? null,
        requestId: request?.requestId ?? null,
        mode: CRASH_MODE,
        result,
      })
      await new Promise(() => {})
    }
    return result
  }
  log({ phase: 'prompt-hook', mode: CRASH_MODE })
}

function promptSource(event) {
  if (!event || typeof event !== 'object') return null
  let messages = null
  if (event.type === 'user/message') messages = [event.data]
  else if (event.type === 'agent/inbox/spliced') messages = event.data?.inserted
  if (!Array.isArray(messages)) return null
  for (const message of messages) {
    const rpcId = message?.source?.rpcId
    if (typeof rpcId === 'string') return rpcId
  }
  return null
}

function toolCallKey(event) {
  if (event?.type !== 'tool/call') return null
  const name = event.data?.name
  const runId = parseRunId(event.data?.arguments)
  if (typeof name !== 'string' || typeof runId !== 'string') return null
  if (name === 'matrix_work') {
    let action = null
    try { action = JSON.parse(event.data.arguments)?.action ?? null } catch {}
    if (typeof action === 'string') return 'matrix_work:' + action
  }
  if (name === 'matrix_plan') return 'matrix_plan'
  if (name === 'matrix_review') return 'matrix_review'
  return null
}

function parseRunId(raw) {
  try {
    const args = JSON.parse(raw)
    if (typeof args?.runId === 'string') return args.runId
    return typeof args?.planRunId === 'string' ? args.planRunId : null
  } catch {
    return null
  }
}

async function auditSession(ctx, sessionId) {
  const counts = {}
  const inboxCounts = {}
  const eventsByType = {}
  const toolCallsByRun = {}
  let autoResumeContinuations = 0
  const pages = []
  let beforeSeq
  for (let pageIndex = 0; pageIndex < 5; pageIndex += 1) {
    const request = {
      address: { kind: 'session', sessionId },
      maxMessages: 1000,
    }
    if (beforeSeq !== undefined) request.beforeSeq = beforeSeq
    const page = await ctx.sessionController.events(request, new AbortController().signal)
    const records = Array.isArray(page?.records) ? page.records : []
    let earliest = null
    for (const record of records) {
      if (record?.type !== 'event' || record.event === undefined) continue
      const event = record.event
      const eventType = event.type
      eventsByType[eventType] = (eventsByType[eventType] ?? 0) + 1
      const rpcId = promptSource(event)
      if (typeof rpcId === 'string' && (rpcId.startsWith('smn-deliver:') || rpcId.startsWith('smn-nudge:'))) {
        if (eventType === 'user/message') counts[rpcId] = (counts[rpcId] ?? 0) + 1
        else if (eventType === 'agent/inbox/spliced') inboxCounts[rpcId] = (inboxCounts[rpcId] ?? 0) + 1
      }
      if (eventType === 'user/message' && event.data?.source?.kind === 'session-auto-resume') {
        autoResumeContinuations += 1
      }
      const callKey = toolCallKey(event)
      const runId = parseRunId(event?.data?.arguments)
      if (callKey !== null && runId !== null) {
        const entry = toolCallsByRun[runId] ?? (toolCallsByRun[runId] = {})
        entry[callKey] = (entry[callKey] ?? 0) + 1
      }
      const seq = event.seq
      if (Number.isSafeInteger(seq) && (earliest === null || seq < earliest)) earliest = seq
    }
    pages.push({ records: records.length, hasMore: page?.hasMore === true })
    if (page?.hasMore !== true || earliest === null || earliest <= 0 || beforeSeq === earliest) break
    beforeSeq = earliest
  }
  let sessionState = null
  try {
    const state = await ctx.sessionController.state(
      { sessionId },
      new AbortController().signal,
    )
    sessionState = {
      active: state?.active === true,
      running: state?.running === true,
      queueLength: Array.isArray(state?.queue) ? state.queue.length : null,
      pendingInput: Array.isArray(state?.pendingInput) ? state.pendingInput : null,
      idle: state?.running === false
        && (state?.queue === null || (Array.isArray(state?.queue) && state.queue.length === 0))
        && (state?.pendingInput === undefined || state?.pendingInput === null || (Array.isArray(state?.pendingInput) && state.pendingInput.length === 0)),
    }
  } catch (error) {
    sessionState = { error: error?.message ?? String(error) }
  }
  return { counts, inboxCounts, eventsByType, toolCallsByRun, autoResumeContinuations, sessionState, pages }
}

function startAudit(ctx, sessions) {
  let running = false
  let auditTimer = null
  const liveAgentPresets = () => {
    const presetService = typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
    const service = ctx.agents
    if (
      presetService === null
      || presetService === undefined
      || typeof presetService.presetForSession !== 'function'
      || service === undefined
      || service === null
      || typeof service.list !== 'function'
    ) {
      return null
    }
    const result = {}
    for (const agent of service.list() ?? []) {
      if (typeof agent?.id !== 'string') continue
      try {
        const preset = presetService.presetForSession(agent.session)
        if (typeof preset === 'string' && preset.length > 0) result[agent.id] = preset
      } catch {
        // A disposed or mid-creation agent may not expose a session yet.
      }
    }
    return result
  }
  const liveMatrixTools = () => {
    const service = ctx.agents
    if (service === undefined || service === null || typeof service.list !== 'function') return null
    const result = {}
    for (const agent of service.list() ?? []) {
      if (typeof agent?.id !== 'string') continue
      const tools = agent.ctx?.tools
      const has = name => {
        if (tools === undefined || tools === null || typeof tools.get !== 'function') return false
        try {
          return tools.get(name, agent) !== undefined
        } catch {
          return false
        }
      }
      result[agent.id] = {
        matrix_work: has('matrix_work'),
        matrix_review: has('matrix_review'),
        matrix_plan: has('matrix_plan'),
      }
    }
    return result
  }
  const run = async () => {
    if (running) return
    running = true
    try {
      const sessionsAudit = {}
      for (const [role, sessionId] of Object.entries({ exec: sessions.exec, review: sessions.review, coord: sessions.coord })) {
        if (typeof sessionId !== 'string' || sessionId.length === 0) continue
        sessionsAudit[role] = { sessionId, ...(await auditSession(ctx, sessionId)) }
      }
      writeFileSync(
        AUDIT_FILE,
        JSON.stringify({
          at: new Date().toISOString(),
          sessions: sessionsAudit,
          liveMatrixTools: liveMatrixTools(),
          liveAgentPresets: liveAgentPresets(),
        }, null, 2),
      )
    } catch (error) {
      log({
        phase: 'audit-error',
        message: error?.message ?? String(error),
        stack: String(error?.stack ?? '').slice(0, 1200),
      })
    } finally {
      running = false
    }
  }
  auditTimer = setInterval(() => { void run() }, 1500)
  void run()
  return () => {
    if (auditTimer !== null) clearInterval(auditTimer)
    auditTimer = null
  }
}

export async function apply(ctx) {
  log({ phase: 'apply', crashMode: CRASH_MODE })
  let stopAudit = null
  ctx.effect(() => () => {
    stopAudit?.()
    log({ phase: 'dispose' })
  })
  setTimeout(() => {
    void (async () => {
      try {
        const sessions = await createAndSelect(ctx)
        installPromptCrashHook(ctx)
        stopAudit = startAudit(ctx, sessions)
        writeState({ phase: 'ready', crashMode: CRASH_MODE, sessionsFile: SESSIONS_FILE })
      } catch (error) {
        log({
          phase: 'probe-error',
          message: error?.message ?? String(error),
          stack: String(error?.stack ?? '').slice(0, 2000),
        })
        writeState({ phase: 'error', message: error?.message ?? String(error) })
      }
    })()
  }, 500)
}
