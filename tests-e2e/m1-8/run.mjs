#!/usr/bin/env node
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const PROBE_ENTRY = join(HERE, 'probe', 'index.js')
const MODEL_SERVER = join(HERE, 'model-server.mjs')
const DSH_BIN = process.env.DSH_BIN || 'dsh'
const PROFILE = 'm18-e2e'
const SCRIPTED_KEY = 'scripted-key'
const AUTO_RESUME = '@deepseek-ai/dsh-session-auto-resume'
const MODEL_PROVIDER = 'scripted'
const MODEL_ID = 'scripted-model'

function readArg(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index !== -1 && typeof process.argv[index + 1] === 'string') return process.argv[index + 1]
  return fallback
}

const OUT_ARG = readArg('--out', null)
const KEEP = process.argv.includes('--keep') || process.env.SMN_M18_E2E_KEEP === '1'
const ONLY = (() => {
  const value = readArg('--only', '')
  if (!value) return null
  return new Set(value.split(',').map(part => part.trim()).filter(Boolean))
})()

const root = mkdtempSync(join(tmpdir(), 'smn-m18-e2e-'))
const homeDir = join(root, 'home')
const workDir = join(root, 'workspace')
const logDir = join(root, 'logs')
const sessionsFile = join(root, 'sessions.json')
const probeStatePath = join(root, 'probe-state.json')
const probeLogPath = join(root, 'probe.log')
const auditPath = join(root, 'audit.json')
const modelLogDir = join(root, 'model-logs')
const probePatchPath = join(root, 'probe.patch.yml')

mkdirSync(homeDir, { recursive: true })
mkdirSync(workDir, { recursive: true })
mkdirSync(logDir, { recursive: true })
mkdirSync(modelLogDir, { recursive: true })

const OUT_PATH = OUT_ARG !== null
  ? resolve(process.cwd(), OUT_ARG)
  : ONLY === null
    ? join(HERE, 'evidence', 'm1-8-evidence.json')
    : join(tmpdir(), 'smn-m18-e2e-partial-evidence.json')

const runtime = {
  model: null,
  modelPort: 0,
  dshPort: 0,
  dsh: null,
  api: null,
  sessions: null,
  origin: null,
  token: null,
  dshGeneration: 0,
}

const evidence = {
  task: 'M1-8',
  generatedAt: null,
  environment: null,
  scenarios: [],
}

let operationCounter = 0

function line(message) {
  console.log('[m1-8] ' + message)
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function tail(text, limit = 4000) {
  const value = String(text ?? '')
  return value.length <= limit ? value : value.slice(-limit)
}

function stripAnsi(text) {
  return String(text ?? '').replace(/\u001b\[[0-9;]*m/g, '')
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function waitFor(description, fn, timeoutMs = 60000, intervalMs = 200) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value !== null && value !== undefined && value !== false) return value
    await sleep(intervalMs)
  }
  throw new Error('Timed out waiting for ' + description)
}

function addCheck(checks, name, actual, expected) {
  let passed = true
  try {
    assert.deepEqual(actual, expected)
  } catch {
    passed = false
  }
  checks.push({ name, passed, actual, expected })
}

function writeEvidence() {
  evidence.generatedAt = new Date().toISOString()
  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
}

function launch(name, command, args, env) {
  const outPath = join(logDir, name + '.out.log')
  const errPath = join(logDir, name + '.err.log')
  const outStream = createWriteStream(outPath)
  const errStream = createWriteStream(errPath)
  const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', chunk => {
    stdout += chunk
    if (stdout.length > 262144) stdout = stdout.slice(-262144)
    outStream.write(chunk)
  })
  child.stderr?.on('data', chunk => {
    stderr += chunk
    if (stderr.length > 262144) stderr = stderr.slice(-262144)
    errStream.write(chunk)
  })
  const launched = {
    name,
    child,
    exitInfo: null,
    getStdout: () => stdout,
    getStderr: () => stderr,
    exit: null,
  }
  launched.exit = new Promise(resolve => {
    child.once('error', error => {
      outStream.end()
      errStream.end()
      resolve({ code: null, signal: null, error })
    })
    child.once('close', (code, signal) => {
      outStream.end()
      errStream.end()
      resolve({ code, signal })
    })
  })
  launched.exit.then(info => { launched.exitInfo = info })
  return launched
}

async function freePort() {
  return await new Promise((resolvePort, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(error => error ? reject(error) : resolvePort(port))
    })
  })
}

function portListening(port) {
  return new Promise(resolvePort => {
    const socket = net.connect({ host: '127.0.0.1', port })
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      socket.destroy()
      resolvePort(value)
    }
    socket.setTimeout(400)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function waitPortFree(port, timeoutMs = 10000) {
  await waitFor(`port ${port} to be free`, async () => !(await portListening(port)), timeoutMs, 100)
}

class OwnerApi {
  constructor(origin) {
    this.origin = origin
    this.cookie = null
  }

  async connect(token) {
    let lastError = null
    for (let attempt = 0; attempt < 40; attempt += 1) {
      try {
        const response = await fetch(
          this.origin + '/connect?token=' + encodeURIComponent(token) + '&interactions=none',
          { redirect: 'manual' },
        )
        if (response.status === 302) {
          const values = response.headers.getSetCookie ? response.headers.getSetCookie() : []
          const cookie = values.map(value => value.split(';')[0]).join('; ')
          if (cookie) {
            this.cookie = cookie
            return
          }
          lastError = new Error('connect returned 302 without a cookie')
        } else {
          lastError = new Error('connect returned HTTP ' + response.status)
        }
      } catch (error) {
        lastError = error
      }
      await sleep(200)
    }
    throw lastError ?? new Error('connect failed')
  }

  async request(path, init = {}) {
    const headers = {
      ...(this.cookie ? { cookie: this.cookie } : {}),
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    }
    const response = await fetch(this.origin + path, { ...init, headers })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!response.ok || body?.ok !== true) {
      const error = new Error(body?.error?.message ?? ('HTTP ' + response.status))
      error.code = body?.error?.code ?? null
      error.status = response.status
      throw error
    }
    return body.data
  }

  async bootstrap() {
    return await this.request('/session-matrix-next/api/core/bootstrap')
  }
}

function operationId(scenarioId, label) {
  operationCounter += 1
  return `m18_${scenarioId}_${label}_${operationCounter}`.replace(/[^a-zA-Z0-9_:-]/g, '_')
}

async function submitCommand(type, payload, opId) {
  let lastError = null
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const view = await runtime.api.bootstrap()
    try {
      return await runtime.api.request('/session-matrix-next/api/core/commands', {
        method: 'POST',
        body: JSON.stringify({
          type,
          operationId: opId,
          expectedRevision: view.revision,
          payload,
        }),
      })
    } catch (error) {
      if (error.code !== 'stale_revision') throw error
      lastError = error
      await sleep(100)
    }
  }
  throw lastError ?? new Error('command failed: ' + type)
}

async function bootstrapProject(projectId) {
  return await runtime.api.request(
    '/session-matrix-next/api/core/bootstrap?projectId=' + encodeURIComponent(projectId),
  )
}

async function submitProjectCommand(projectId, type, payload, opId) {
  let lastError = null
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const view = await bootstrapProject(projectId)
    try {
      return await runtime.api.request(
        '/session-matrix-next/api/core/commands?projectId=' + encodeURIComponent(projectId),
        {
          method: 'POST',
          body: JSON.stringify({
            type,
            operationId: opId,
            expectedRevision: view.revision,
            payload,
          }),
        },
      )
    } catch (error) {
      if (error.code !== 'stale_revision') throw error
      lastError = error
      await sleep(100)
    }
  }
  throw lastError ?? new Error('project command failed: ' + type)
}

function modelBaseUrl() {
  return 'http://127.0.0.1:' + runtime.modelPort
}

async function readModelControl() {
  const response = await fetch(modelBaseUrl() + '/control')
  if (!response.ok) throw new Error('model control returned HTTP ' + response.status)
  return await response.json()
}

async function setModelMode(mode) {
  const response = await fetch(modelBaseUrl() + '/control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode, resetHold: true }),
  })
  if (!response.ok) throw new Error('model control update returned HTTP ' + response.status)
  return await response.json()
}

function autoResumeCounts(audit) {
  return {
    exec: audit?.sessions?.exec?.autoResumeContinuations ?? 0,
    review: audit?.sessions?.review?.autoResumeContinuations ?? 0,
  }
}

function autoResumeDelta(before, after) {
  return {
    exec: after.exec - before.exec,
    review: after.review - before.review,
  }
}

function prepareProfile() {
  const versionResult = spawnSync(DSH_BIN, ['--version'], {
    env: { ...process.env, DSH_HOME: homeDir },
    encoding: 'utf8',
    timeout: 30000,
  })
  if (versionResult.error) throw versionResult.error
  const version = (versionResult.stdout ?? '').trim() || 'unknown'

  const create = spawnSync(
    DSH_BIN,
    ['--profile', PROFILE, '--from-default-profile', 'web', '--help'],
    { env: { ...process.env, DSH_HOME: homeDir }, encoding: 'utf8', timeout: 120000 },
  )
  if (create.error) throw create.error
  if (create.status !== 0) {
    throw new Error('failed to create test profile: ' + tail(create.stderr || create.stdout))
  }

  const add = spawnSync(
    DSH_BIN,
    ['plugin', '--profile', PROFILE, 'add', 'link:' + REPO_ROOT],
    { env: { ...process.env, DSH_HOME: homeDir }, encoding: 'utf8', timeout: 240000 },
  )
  if (add.error) throw add.error
  if (add.status !== 0) {
    throw new Error('failed to add the plugin to the test profile: ' + tail(add.stderr || add.stdout))
  }

  const profileDir = join(homeDir, 'profiles', PROFILE)
  const packagePath = join(profileDir, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(AUTO_RESUME)) {
    pkg.dsh.profile.bundles.push(AUTO_RESUME)
  }
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')

  writeFileSync(
    join(profileDir, 'cordis.patch.yml'),
    `- id: agent-default-model
  config:
    provider: ${MODEL_PROVIDER}
    model: ${MODEL_ID}
- id: llm-pi-ai
  config:
    providers:
      ${MODEL_PROVIDER}:
        displayName: Scripted Model
        apiKeyEnv: SCRIPTED_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${runtime.modelPort}/v1
        models:
          - id: ${MODEL_ID}
            name: Scripted Model
            contextWindow: 128000
            maxTokens: 4096
            input: [text]
- id: session-auto-resume
  config:
    policy: resume
    unsettledPolicy: resume
    settleMs: 1000
    concurrency: 4
`,
  )
  writeFileSync(
    probePatchPath,
    `- insert:
    - id: smn-m18-probe
      name: ${JSON.stringify(PROBE_ENTRY)}
`,
  )

  evidence.environment = {
    node: process.version,
    dsh: version,
    platform: process.platform,
    arch: process.arch,
    profile: PROFILE,
    bundles: [...pkg.dsh.profile.bundles],
    scriptedModel: {
      provider: MODEL_PROVIDER,
      model: MODEL_ID,
      transport: 'openai-completions',
      endpoint: 'loopback',
    },
    autoResume: {
      policy: 'resume',
      unsettledPolicy: 'resume',
      settleMs: 1000,
      concurrency: 4,
    },
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no tokens or cookies are written to evidence',
    command: 'node tests-e2e/m1-8/run.mjs',
  }
  line('profile prepared: ' + PROFILE + ' bundles=' + pkg.dsh.profile.bundles.join(','))
}

async function startModelServer() {
  const env = {
    ...process.env,
    SMN_M18_MODEL_PORT: String(runtime.modelPort),
    SMN_M18_MODEL_LOG_DIR: modelLogDir,
  }
  if (process.env.SMN_M18_LOG_REQUEST_BODIES) {
    env.SMN_M18_LOG_REQUEST_BODIES = process.env.SMN_M18_LOG_REQUEST_BODIES
  }
  const launched = launch('model', process.execPath, [MODEL_SERVER], env)
  runtime.model = launched
  await waitFor('scripted model health', async () => {
    if (launched.exitInfo) {
      throw new Error('scripted model exited early: ' + tail(launched.getStderr()))
    }
    try {
      const response = await fetch(modelBaseUrl() + '/health')
      return response.ok
    } catch {
      return false
    }
  }, 15000, 200)
}

async function startDshAndConnect(crashMode) {
  await waitPortFree(runtime.dshPort)
  rmSync(probeStatePath, { force: true })
  runtime.dshGeneration += 1
  const env = {
    ...process.env,
    DSH_HOME: homeDir,
    SCRIPTED_API_KEY: SCRIPTED_KEY,
    SMN_M18_WORKDIR: workDir,
    SMN_M18_SESSIONS_FILE: sessionsFile,
    SMN_M18_PROBE_LOG: probeLogPath,
    SMN_M18_PROBE_STATE: probeStatePath,
    SMN_M18_AUDIT_FILE: auditPath,
    SMN_M18_CRASH_MODE: crashMode,
  }
  const launched = launch(
    'dsh-' + runtime.dshGeneration,
    DSH_BIN,
    [
      '--profile',
      PROFILE,
      '--patch',
      probePatchPath,
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      String(runtime.dshPort),
    ],
    env,
  )
  runtime.dsh = launched
  const token = await waitFor('DSH launch token', () => {
    if (launched.exitInfo) {
      throw new Error('DSH exited before printing a launch token: ' + tail(launched.getStderr()))
    }
    const match = stripAnsi(launched.getStdout()).match(/\?token=([^\s]+)/)
    return match ? match[1] : null
  }, 90000, 200)
  await waitFor('probe ready', () => {
    const state = readJsonFile(probeStatePath)
    if (!state) return null
    if (state.phase === 'error') throw new Error('probe failed: ' + (state.message ?? 'unknown'))
    if (state.phase === 'ready' && state.crashMode === crashMode) return state
    return null
  }, 60000, 200)
  if (!existsSync(sessionsFile)) throw new Error('probe did not write the sessions file')
  runtime.sessions = JSON.parse(readFileSync(sessionsFile, 'utf8'))
  runtime.origin = 'http://127.0.0.1:' + runtime.dshPort
  runtime.token = token
  const api = new OwnerApi(runtime.origin)
  await api.connect(token)
  await waitFor('Owner API ready', async () => {
    try {
      await api.bootstrap()
      return true
    } catch {
      return false
    }
  }, 30000, 250)
  runtime.api = api
  line('DSH generation ' + runtime.dshGeneration + ' ready (crashMode=' + crashMode + ')')
}

async function stopDshGraceful() {
  const proc = runtime.dsh
  if (!proc) return
  if (!proc.exitInfo) {
    proc.child.kill('SIGTERM')
    const info = await withTimeout(proc.exit, 10000)
    if (info) {
      proc.exitInfo = info
    } else {
      proc.child.kill('SIGKILL')
      const killed = await withTimeout(proc.exit, 5000)
      if (killed) proc.exitInfo = killed
    }
  }
  runtime.dsh = null
  runtime.api = null
}

async function crashDsh() {
  const proc = runtime.dsh
  assert.ok(proc, 'no running DSH process to crash')
  proc.child.kill('SIGKILL')
  const info = await withTimeout(proc.exit, 5000)
  assert.ok(info, 'DSH did not exit after SIGKILL')
  proc.exitInfo = info
  assert.equal(info.signal, 'SIGKILL', 'DSH was not terminated by SIGKILL: ' + JSON.stringify(info))
  runtime.dsh = null
  runtime.api = null
  return info
}

async function cleanup() {
  try {
    await stopDshGraceful()
  } catch {}
  const model = runtime.model
  if (model) {
    if (!model.exitInfo) {
      model.child.kill('SIGTERM')
      const info = await withTimeout(model.exit, 5000)
      if (info) {
        model.exitInfo = info
      } else {
        model.child.kill('SIGKILL')
        const killed = await withTimeout(model.exit, 3000)
        if (killed) model.exitInfo = killed
      }
    }
    runtime.model = null
  }
}

async function ensureSeats(scenarioId, execCapacity) {
  const view = await runtime.api.bootstrap()
  const seats = view.snapshot.seats ?? {}
  if (!seats.seat_exec) {
    await submitCommand('seat.bind', {
      seatId: 'seat_exec',
      sessionId: runtime.sessions.exec,
      label: 'Scripted Executor',
      roles: ['backend'],
      capacity: { maxRuns: execCapacity },
    }, operationId(scenarioId, 'bind_exec'))
  }
  if (!seats.seat_review) {
    await submitCommand('seat.bind', {
      seatId: 'seat_review',
      sessionId: runtime.sessions.review,
      label: 'Scripted Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 1 },
    }, operationId(scenarioId, 'bind_review'))
  }
  await submitCommand('seat.roles', {
    seatId: 'seat_exec',
    capacity: { maxRuns: execCapacity },
  }, operationId(scenarioId, 'exec_capacity'))
  await submitCommand('seat.roles', {
    seatId: 'seat_review',
    capacity: { maxRuns: 1 },
  }, operationId(scenarioId, 'review_capacity'))
}

async function ensureCoordinatorSeat(scenarioId) {
  const view = await runtime.api.bootstrap()
  if (!view.snapshot.seats?.seat_coord) {
    assert.ok(runtime.sessions.coord, 'coordinator session was not created by the probe')
    await submitCommand('seat.bind', {
      seatId: 'seat_coord',
      sessionId: runtime.sessions.coord,
      label: 'Scripted Coordinator',
      roles: ['coordinator'],
      capacity: { maxRuns: 1 },
    }, operationId(scenarioId, 'bind_coord'))
  }
}

async function createPlan(scenarioId, { title, items }) {
  const objective = await submitCommand('objective.create', {
    title,
    brief: 'M1-8 scripted-model end-to-end verification',
    risk: 'low',
  }, operationId(scenarioId, 'objective'))
  const plan = await submitCommand('plan.submit', {
    objectiveId: objective.data.objectiveId,
    items,
  }, operationId(scenarioId, 'plan'))
  return {
    objectiveId: objective.data.objectiveId,
    planId: plan.data.planId,
    items: plan.data.items,
    autoAssignments: plan.data.autoAssignments ?? [],
  }
}

function requireRunId(plan, itemId) {
  const assignment = plan.autoAssignments.find(item => item.workItemId === itemId)
  if (!assignment?.runId) throw new Error('plan did not auto-assign work item ' + itemId)
  return assignment.runId
}

function workItem(key, title, dependencies = []) {
  return {
    key,
    title,
    brief: title + ' using the deterministic scripted model.',
    acceptanceCriteria: [title + ' is recorded with a report and review'],
    requiredRole: 'backend',
    dependencies,
    risk: 'low',
  }
}

async function waitForItemsDone(scenarioId, itemIds, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs
  let last = []
  while (Date.now() < deadline) {
    const view = await runtime.api.bootstrap()
    last = itemIds.map(itemId => {
      const item = view.snapshot.workItems[itemId]
      return itemId + ':' + (item?.state ?? 'missing')
        + (item?.waitingOn ? '/' + item.waitingOn.kind + (item.waitingOn.reason ? ':' + item.waitingOn.reason : '') : '')
    })
    if (itemIds.every(itemId => view.snapshot.workItems[itemId]?.state === 'done')) return view
    await sleep(300)
  }
  throw new Error('Timed out waiting for ' + scenarioId + ' items done: ' + last.join(', '))
}

function countEvents(aggregate, type, key, value) {
  let count = 0
  for (const event of aggregate.events ?? []) {
    if (event.type === type && event.payload?.[key] === value) count += 1
  }
  return count
}

function readAggregate() {
  const path = join(homeDir, 'storages', 'dsh_session_matrix_next_core.json')
  const document = JSON.parse(readFileSync(path, 'utf8'))
  return document.tables.projects['project/project_default']
}

function writeOrphanCreationIntent(entry) {
  const path = join(homeDir, 'storages', 'dsh_session_matrix_next_core.json')
  const document = JSON.parse(readFileSync(path, 'utf8'))
  const journal = document.tables.projects['registry/session-creations']
  assert.ok(
    journal && journal.format === 'smn-session-creations/1' && journal.entries !== null
      && typeof journal.entries === 'object',
    'creation journal record is missing before orphan injection',
  )
  journal.entries[entry.operationId] = entry
  journal.updatedAt = new Date().toISOString()
  writeFileSync(path, JSON.stringify(document, null, 2) + '\n')
}

function readWorkspaceArchivedIds() {
  const path = join(homeDir, 'storages', 'workspace.json')
  const document = JSON.parse(readFileSync(path, 'utf8'))
  return Array.isArray(document.global?.archivedSessionIds) ? document.global.archivedSessionIds : []
}

function byRunId(a, b) {
  if (a.runId < b.runId) return -1
  if (a.runId > b.runId) return 1
  return 0
}

async function verifyCompleted(scenarioId, itemIds, attemptsByRun = {}) {
  const view = await runtime.api.bootstrap()
  const items = itemIds.map(itemId => view.snapshot.workItems[itemId])
  const runs = Object.values(view.snapshot.runs).filter(run => itemIds.includes(run.workItemId))
  const executeRuns = runs.filter(run => run.kind === 'execute')
  const reviewRuns = runs.filter(run => run.kind === 'review')
  const effects = view.outbox.filter(effect => runs.some(run => run.id === effect.payload?.runId))
  const effectsByRun = new Map()
  for (const effect of effects) {
    const runId = effect.payload?.runId
    if (!effectsByRun.has(runId)) effectsByRun.set(runId, [])
    effectsByRun.get(runId).push(effect)
  }

  const auditWaitStarted = Date.now()
  const audit = await waitFor(`${scenarioId}: both sessions idle after completion`, () => {
    const value = readJsonFile(auditPath)
    if (!value || Date.parse(value.at) < auditWaitStarted) return null
    const execState = value.sessions?.exec?.sessionState
    const reviewState = value.sessions?.review?.sessionState
    return execState?.idle === true && reviewState?.idle === true ? value : null
  }, 30000, 300)

  const control = await readModelControl()
  const aggregate = readAggregate()
  const checks = []
  const openExceptions = Object.values(view.snapshot.exceptions ?? {})
    .filter(exception => exception.state === 'open')
  const runIds = runs.map(run => run.id).sort()

  addCheck(checks, 'all work items are done', items.map(item => item?.state ?? null), itemIds.map(() => 'done'))
  addCheck(checks, 'review cycles', items.map(item => item?.reviewCycles ?? null), itemIds.map(() => 1))
  addCheck(checks, 'one execute run per work item', executeRuns.length, itemIds.length)
  addCheck(checks, 'one review run per work item', reviewRuns.length, itemIds.length)
  addCheck(checks, 'run attempts', runs.map(run => run.attemptNo).sort((a, b) => a - b), runs.map(() => 1))
  addCheck(checks, 'run states', runs.map(run => run.state).sort(), runs.map(() => 'settled'))
  addCheck(checks, 'execute reports are done', executeRuns.map(run => view.snapshot.reports[run.id]?.status ?? null), executeRuns.map(() => 'done'))
  addCheck(checks, 'review verdicts are pass', reviewRuns.map(run => view.snapshot.verdicts[run.id]?.verdict ?? null), reviewRuns.map(() => 'pass'))
  addCheck(checks, 'no open exceptions', openExceptions, [])

  addCheck(
    checks,
    'one delivery effect per run',
    runs.map(run => ({ runId: run.id, count: effectsByRun.get(run.id)?.length ?? 0 })).sort(byRunId),
    runs.map(run => ({ runId: run.id, count: 1 })).sort(byRunId),
  )
  addCheck(
    checks,
    'delivery effects are done',
    runs.map(run => ({ runId: run.id, state: effectsByRun.get(run.id)?.[0]?.state ?? null })).sort(byRunId),
    runs.map(run => ({ runId: run.id, state: 'done' })).sort(byRunId),
  )
  addCheck(
    checks,
    'delivery effect attempts',
    runs.map(run => ({ runId: run.id, attempts: effectsByRun.get(run.id)?.[0]?.attempts ?? null })).sort(byRunId),
    runs.map(run => ({ runId: run.id, attempts: attemptsByRun[run.id] ?? 1 })).sort(byRunId),
  )

  const auditEvidence = []
  for (const run of [...runs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const effect = effectsByRun.get(run.id)?.[0] ?? null
    const role = run.kind === 'review' ? 'review' : 'exec'
    const target = audit.sessions?.[role] ?? null
    const rpcId = effect ? `smn-deliver:${effect.id}` : null
    const targetUser = rpcId ? target?.counts?.[rpcId] ?? 0 : 0
    const targetInbox = rpcId ? target?.inboxCounts?.[rpcId] ?? 0 : 0
    const userTotal = rpcId
      ? (audit.sessions?.exec?.counts?.[rpcId] ?? 0) + (audit.sessions?.review?.counts?.[rpcId] ?? 0)
      : 0
    const inboxTotal = rpcId
      ? (audit.sessions?.exec?.inboxCounts?.[rpcId] ?? 0) + (audit.sessions?.review?.inboxCounts?.[rpcId] ?? 0)
      : 0
    addCheck(
      checks,
      `delivery message once for ${run.kind} ${run.id}`,
      { targetUser, targetInbox, userTotal, inboxTotal },
      { targetUser: 1, targetInbox: 1, userTotal: 1, inboxTotal: 1 },
    )
    const expectedTools = run.kind === 'review'
      ? { 'matrix_work:read': 1, matrix_review: 1 }
      : { 'matrix_work:read': 1, 'matrix_work:report': 1 }
    const actualTools = target?.toolCallsByRun?.[run.id] ?? {}
    addCheck(checks, `scripted model tool calls for ${run.kind} ${run.id}`, actualTools, expectedTools)
    auditEvidence.push({
      runId: run.id,
      kind: run.kind,
      targetSession: role,
      rpcId,
      userMessages: targetUser,
      inboxSplices: targetInbox,
      userMessageTotal: userTotal,
      inboxSpliceTotal: inboxTotal,
      toolCalls: actualTools,
    })
  }

  const deliveredCounts = runs.map(run => ({
    runId: run.id,
    type: 'run.delivered',
    count: countEvents(aggregate, 'run.delivered', 'runId', run.id),
  })).sort(byRunId)
  addCheck(
    checks,
    'one run.delivered event per run',
    deliveredCounts,
    runs.map(run => ({ runId: run.id, type: 'run.delivered', count: 1 })).sort(byRunId),
  )
  const reportedCounts = executeRuns.map(run => ({
    runId: run.id,
    type: 'run.reported',
    count: countEvents(aggregate, 'run.reported', 'runId', run.id),
  })).sort(byRunId)
  addCheck(
    checks,
    'one run.reported event per execute run',
    reportedCounts,
    executeRuns.map(run => ({ runId: run.id, type: 'run.reported', count: 1 })).sort(byRunId),
  )
  const verdictCounts = reviewRuns.map(run => ({
    runId: run.id,
    type: 'review.completed',
    count: countEvents(aggregate, 'review.completed', 'reviewRunId', run.id),
  })).sort(byRunId)
  addCheck(
    checks,
    'one review.completed event per review run',
    verdictCounts,
    reviewRuns.map(run => ({ runId: run.id, type: 'review.completed', count: 1 })).sort(byRunId),
  )

  const workOrders = control.workOrders.filter(order => runIds.includes(order.runId))
  addCheck(
    checks,
    'scripted model saw every run',
    [...new Set(workOrders.map(order => order.runId))].sort(),
    runIds,
  )

  const autoResume = {
    exec: audit.sessions?.exec?.autoResumeContinuations ?? 0,
    review: audit.sessions?.review?.autoResumeContinuations ?? 0,
  }
  const data = {
    revision: view.revision,
    lastSeq: view.lastSeq,
    items: items.map(item => ({
      id: item.id,
      title: item.title,
      state: item.state,
      reviewCycles: item.reviewCycles,
    })),
    runs: runs.map(run => ({
      id: run.id,
      kind: run.kind,
      state: run.state,
      attemptNo: run.attemptNo,
      workItemId: run.workItemId,
    })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    reports: executeRuns.map(run => ({
      runId: run.id,
      status: view.snapshot.reports[run.id]?.status ?? null,
    })),
    verdicts: reviewRuns.map(run => ({
      runId: run.id,
      verdict: view.snapshot.verdicts[run.id]?.verdict ?? null,
    })),
    deliveryEffects: runs.map(run => {
      const effect = effectsByRun.get(run.id)?.[0]
      return {
        runId: run.id,
        effectId: effect?.id ?? null,
        state: effect?.state ?? null,
        attempts: effect?.attempts ?? null,
      }
    }).sort(byRunId),
    deliveries: auditEvidence.sort(byRunId),
    eventCounts: [...deliveredCounts, ...reportedCounts, ...verdictCounts]
      .sort((a, b) => (a.runId + a.type).localeCompare(b.runId + b.type)),
    scriptedModel: {
      totalRequests: control.requests,
      workOrders: workOrders.sort(byRunId),
    },
    autoResumeContinuations: autoResume,
    openExceptions: openExceptions.length,
    sessionsIdleAfterCompletion: true,
  }
  return { checks, data }
}

function finishScenario(scenarioId, title, data, checks) {
  const normalized = checks.map(check => ({
    ...check,
    name: scenarioId + ': ' + check.name,
  }))
  const failed = normalized.filter(check => !check.passed)
  evidence.scenarios.push({
    id: scenarioId,
    title,
    result: failed.length === 0 ? 'pass' : 'fail',
    checks: normalized,
    data,
  })
  writeEvidence()
  if (failed.length > 0) {
    console.error('[m1-8] FAIL ' + scenarioId + ': ' + failed.length + '/' + normalized.length + ' checks failed')
    for (const check of failed.slice(0, 10)) {
      console.error('  - ' + check.name)
      console.error('    actual=' + JSON.stringify(check.actual))
      console.error('    expected=' + JSON.stringify(check.expected))
    }
    throw new Error('M1-8 scenario failed: ' + scenarioId)
  }
  line('PASS ' + scenarioId + ' (' + normalized.length + ' checks)')
}

async function scenarioBaseline() {
  const scenarioId = 'baseline'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 1)
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 baseline',
    items: [
      workItem('implement', 'Implement scripted feature'),
      workItem('verify', 'Verify scripted feature', ['implement']),
    ],
  })
  assert.equal(plan.autoAssignments.length, 1, 'baseline plan should auto-assign only the first ready item')
  const itemIds = plan.items.map(item => item.workItemId)
  await waitForItemsDone(scenarioId, itemIds)
  const completion = await verifyCompleted(scenarioId, itemIds)
  const checks = []
  addCheck(checks, 'initial auto-assignments', plan.autoAssignments.length, 1)
  addCheck(checks, 'auto-resume continuations', completion.data.autoResumeContinuations, { exec: 0, review: 0 })
  checks.push(...completion.checks)
  finishScenario(scenarioId, '无崩溃目标→计划→执行→评审→完成', {
    objectiveId: plan.objectiveId,
    planId: plan.planId,
    initialAutoAssignments: plan.autoAssignments,
    crash: null,
    ...completion.data,
  }, checks)
}

async function scenarioCrashAfterDelivery() {
  const scenarioId = 'crash-after-delivery'
  line('scenario: ' + scenarioId)
  await setModelMode('hold-work-order-response')
  await ensureSeats(scenarioId, 1)
  const autoResumeBefore = autoResumeCounts(readJsonFile(auditPath))
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 crash after delivery',
    items: [workItem('one', 'Deliver then crash')],
  })
  assert.equal(plan.autoAssignments.length, 1, 'single item should auto-assign')
  const itemId = plan.items[0].workItemId
  const runId = requireRunId(plan, itemId)
  await waitFor(`${scenarioId}: delivery recorded and first model response held`, async () => {
    const [view, control] = await Promise.all([runtime.api.bootstrap(), readModelControl()])
    const item = view.snapshot.workItems[itemId]
    const run = view.snapshot.runs[runId]
    const effect = view.outbox.find(candidate => candidate.payload?.runId === runId)
    const held = control.held
    if (
      item?.state === 'assigned'
      && run?.state === 'delivered'
      && effect?.state === 'done'
      && effect?.attempts === 1
      && held?.runId === runId
      && held.mode === 'hold-work-order-response'
      && held.final === false
    ) return true
    return null
  }, 60000, 200)
  await sleep(700)
  const viewBefore = await runtime.api.bootstrap()
  const controlBefore = await readModelControl()
  const auditBefore = readJsonFile(auditPath)
  const effectBefore = viewBefore.outbox.find(candidate => candidate.payload?.runId === runId)
  const crashAt = new Date().toISOString()
  const crash = await crashDsh()
  await startDshAndConnect('none')
  await waitForItemsDone(scenarioId, [itemId])
  const completion = await verifyCompleted(scenarioId, [itemId])
  const checks = []
  addCheck(checks, 'initial auto-assignments', plan.autoAssignments.length, 1)
  addCheck(checks, 'pre-crash item state', viewBefore.snapshot.workItems[itemId]?.state ?? null, 'assigned')
  addCheck(checks, 'pre-crash run state', viewBefore.snapshot.runs[runId]?.state ?? null, 'delivered')
  addCheck(
    checks,
    'pre-crash delivery effect',
    { state: effectBefore?.state ?? null, attempts: effectBefore?.attempts ?? null },
    { state: 'done', attempts: 1 },
  )
  addCheck(checks, 'pre-crash report absent', viewBefore.snapshot.reports[runId] ?? null, null)
  addCheck(
    checks,
    'pre-crash hold',
    controlBefore.held
      ? {
          mode: controlBefore.held.mode,
          runId: controlBefore.held.runId,
          tool: controlBefore.held.tool,
          final: controlBefore.held.final,
        }
      : null,
    { mode: 'hold-work-order-response', runId, tool: 'matrix_work', final: false },
  )
  addCheck(checks, 'crash signal', crash.signal, 'SIGKILL')
  addCheck(
    checks,
    'auto-resume resumed the interrupted turn',
    autoResumeDelta(autoResumeBefore, completion.data.autoResumeContinuations),
    { exec: 1, review: 0 },
  )
  checks.push(...completion.checks)
  finishScenario(scenarioId, '投递后、模型响应前杀进程，重启自动续跑', {
    objectiveId: plan.objectiveId,
    planId: plan.planId,
    crash: {
      stage: 'after-delivery',
      signal: crash.signal,
      at: crashAt,
      modelHold: 'hold-work-order-response',
      modelHeld: controlBefore.held,
      pre: {
        itemState: viewBefore.snapshot.workItems[itemId]?.state ?? null,
        runState: viewBefore.snapshot.runs[runId]?.state ?? null,
        deliveryEffect: effectBefore
          ? { state: effectBefore.state, attempts: effectBefore.attempts }
          : null,
        reportPresent: Boolean(viewBefore.snapshot.reports[runId]),
        autoResume: autoResumeCounts(auditBefore),
      },
    },
    ...completion.data,
  }, checks)
}

async function scenarioCrashBeforeReport() {
  const scenarioId = 'crash-before-report'
  line('scenario: ' + scenarioId)
  await setModelMode('hold-final-tool-response')
  await ensureSeats(scenarioId, 1)
  const autoResumeBefore = autoResumeCounts(readJsonFile(auditPath))
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 crash before report',
    items: [workItem('one', 'Report then crash')],
  })
  assert.equal(plan.autoAssignments.length, 1, 'single item should auto-assign')
  const itemId = plan.items[0].workItemId
  const runId = requireRunId(plan, itemId)
  await waitFor(`${scenarioId}: report tool call response held`, async () => {
    const [view, control] = await Promise.all([runtime.api.bootstrap(), readModelControl()])
    const item = view.snapshot.workItems[itemId]
    const run = view.snapshot.runs[runId]
    const effect = view.outbox.find(candidate => candidate.payload?.runId === runId)
    const held = control.held
    if (
      item?.state === 'assigned'
      && run?.state === 'delivered'
      && effect?.state === 'done'
      && effect?.attempts === 1
      && view.snapshot.reports[runId] === undefined
      && held?.runId === runId
      && held.mode === 'hold-final-tool-response'
      && held.final === true
      && held.tool === 'matrix_work'
    ) return true
    return null
  }, 60000, 200)
  await sleep(700)
  const auditBefore = await waitFor(`${scenarioId}: read tool call visible before crash`, () => {
    const value = readJsonFile(auditPath)
    const calls = value?.sessions?.exec?.toolCallsByRun?.[runId]
    if (calls?.['matrix_work:read'] === 1 && !calls?.['matrix_work:report']) return value
    return null
  }, 10000, 250)
  const viewBefore = await runtime.api.bootstrap()
  const controlBefore = await readModelControl()
  const effectBefore = viewBefore.outbox.find(candidate => candidate.payload?.runId === runId)
  const crashAt = new Date().toISOString()
  const crash = await crashDsh()
  await startDshAndConnect('none')
  await waitForItemsDone(scenarioId, [itemId])
  const completion = await verifyCompleted(scenarioId, [itemId])
  const checks = []
  addCheck(checks, 'initial auto-assignments', plan.autoAssignments.length, 1)
  addCheck(checks, 'pre-crash item state', viewBefore.snapshot.workItems[itemId]?.state ?? null, 'assigned')
  addCheck(checks, 'pre-crash run state', viewBefore.snapshot.runs[runId]?.state ?? null, 'delivered')
  addCheck(
    checks,
    'pre-crash delivery effect',
    { state: effectBefore?.state ?? null, attempts: effectBefore?.attempts ?? null },
    { state: 'done', attempts: 1 },
  )
  addCheck(checks, 'pre-crash report absent', viewBefore.snapshot.reports[runId] ?? null, null)
  addCheck(
    checks,
    'pre-crash read call',
    {
      read: auditBefore.sessions?.exec?.toolCallsByRun?.[runId]?.['matrix_work:read'] ?? 0,
      report: auditBefore.sessions?.exec?.toolCallsByRun?.[runId]?.['matrix_work:report'] ?? 0,
    },
    { read: 1, report: 0 },
  )
  addCheck(
    checks,
    'pre-crash hold',
    controlBefore.held
      ? {
          mode: controlBefore.held.mode,
          runId: controlBefore.held.runId,
          tool: controlBefore.held.tool,
          final: controlBefore.held.final,
        }
      : null,
    { mode: 'hold-final-tool-response', runId, tool: 'matrix_work', final: true },
  )
  addCheck(checks, 'crash signal', crash.signal, 'SIGKILL')
  addCheck(
    checks,
    'auto-resume resumed the interrupted turn',
    autoResumeDelta(autoResumeBefore, completion.data.autoResumeContinuations),
    { exec: 1, review: 0 },
  )
  checks.push(...completion.checks)
  finishScenario(scenarioId, '汇报前杀进程，重启不重复汇报并自动完成', {
    objectiveId: plan.objectiveId,
    planId: plan.planId,
    crash: {
      stage: 'before-report',
      signal: crash.signal,
      at: crashAt,
      modelHold: 'hold-final-tool-response',
      modelHeld: controlBefore.held,
      pre: {
        itemState: viewBefore.snapshot.workItems[itemId]?.state ?? null,
        runState: viewBefore.snapshot.runs[runId]?.state ?? null,
        deliveryEffect: effectBefore
          ? { state: effectBefore.state, attempts: effectBefore.attempts }
          : null,
        reportPresent: Boolean(viewBefore.snapshot.reports[runId]),
        toolCalls: {
          read: auditBefore.sessions?.exec?.toolCallsByRun?.[runId]?.['matrix_work:read'] ?? 0,
          report: auditBefore.sessions?.exec?.toolCallsByRun?.[runId]?.['matrix_work:report'] ?? 0,
        },
        autoResume: autoResumeCounts(auditBefore),
      },
    },
    ...completion.data,
  }, checks)
}

async function scenarioCrashBeforeDelivery() {
  const scenarioId = 'crash-before-delivery'
  line('scenario: ' + scenarioId)
  const autoResumeBefore = autoResumeCounts(readJsonFile(auditPath))
  await stopDshGraceful()
  await startDshAndConnect('block-first-prompt')
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 2)
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 crash before delivery',
    items: [
      workItem('one', 'First delivery crash'),
      workItem('two', 'Second delivery waits'),
    ],
  })
  assert.equal(plan.autoAssignments.length, 2, 'two independent items with capacity 2 should both auto-assign')
  const itemIds = plan.items.map(item => item.workItemId)
  const runIds = plan.autoAssignments.map(item => item.runId)
  const snapshot = await waitFor(`${scenarioId}: first prompt blocked and second effect pending`, async () => {
    const state = readJsonFile(probeStatePath)
    if (state?.phase !== 'blocking-first-prompt') return null
    const view = await runtime.api.bootstrap()
    const blockedEffect = view.outbox.find(effect => `smn-deliver:${effect.id}` === state.requestId)
    if (!blockedEffect) return null
    const blockedRunId = blockedEffect.payload?.runId
    const otherRunId = runIds.find(candidate => candidate !== blockedRunId)
    const blockedRun = view.snapshot.runs[blockedRunId]
    const otherRun = view.snapshot.runs[otherRunId]
    const currentBlockedEffect = view.outbox.find(effect => effect.id === blockedEffect.id)
    const otherEffect = view.outbox.find(effect => effect.payload?.runId === otherRunId)
    const allAssigned = itemIds.every(itemId => view.snapshot.workItems[itemId]?.state === 'assigned')
    if (
      allAssigned
      && blockedRun?.state === 'dispatching'
      && otherRun?.state === 'queued'
      && currentBlockedEffect?.state === 'inflight'
      && currentBlockedEffect?.attempts === 1
      && otherEffect?.state === 'pending'
      && otherEffect?.attempts === 0
    ) {
      return {
        state,
        view,
        blockedRunId,
        otherRunId,
        blockedEffect: currentBlockedEffect,
        otherEffect,
      }
    }
    return null
  }, 60000, 200)
  const auditBefore = readJsonFile(auditPath)
  const controlBefore = await readModelControl()
  const blockedRpcId = `smn-deliver:${snapshot.blockedEffect.id}`
  const preUserCount = auditBefore?.sessions?.exec?.counts?.[blockedRpcId] ?? 0
  const preInboxCount = auditBefore?.sessions?.exec?.inboxCounts?.[blockedRpcId] ?? 0
  const preWorkOrders = controlBefore.workOrders.filter(order => runIds.includes(order.runId))
  const crashAt = new Date().toISOString()
  const crash = await crashDsh()
  await startDshAndConnect('none')
  await waitForItemsDone(scenarioId, itemIds)
  const completion = await verifyCompleted(scenarioId, itemIds, {
    [snapshot.blockedRunId]: 2,
  })
  const checks = []
  addCheck(checks, 'initial auto-assignments', plan.autoAssignments.length, 2)
  addCheck(
    checks,
    'pre-crash item states',
    itemIds.map(itemId => viewState(snapshot.view, itemId)),
    itemIds.map(() => 'assigned'),
  )
  addCheck(
    checks,
    'pre-crash run states',
    {
      blocked: snapshot.view.snapshot.runs[snapshot.blockedRunId]?.state ?? null,
      other: snapshot.view.snapshot.runs[snapshot.otherRunId]?.state ?? null,
    },
    { blocked: 'dispatching', other: 'queued' },
  )
  addCheck(
    checks,
    'pre-crash delivery effects',
    {
      blocked: { state: snapshot.blockedEffect.state, attempts: snapshot.blockedEffect.attempts },
      other: { state: snapshot.otherEffect.state, attempts: snapshot.otherEffect.attempts },
    },
    {
      blocked: { state: 'inflight', attempts: 1 },
      other: { state: 'pending', attempts: 0 },
    },
  )
  addCheck(
    checks,
    'pre-crash probe state',
    { phase: snapshot.state.phase, requestIdMatches: snapshot.state.requestId === blockedRpcId },
    { phase: 'blocking-first-prompt', requestIdMatches: true },
  )
  addCheck(
    checks,
    'prompt was not accepted by DSH',
    { userMessages: preUserCount, inboxSplices: preInboxCount },
    { userMessages: 0, inboxSplices: 0 },
  )
  addCheck(checks, 'no model request for the blocked runs', preWorkOrders.length, 0)
  addCheck(checks, 'crash signal', crash.signal, 'SIGKILL')
  addCheck(
    checks,
    'no auto-resume without an accepted turn',
    autoResumeDelta(autoResumeBefore, completion.data.autoResumeContinuations),
    { exec: 0, review: 0 },
  )
  checks.push(...completion.checks)
  finishScenario(scenarioId, '投递前/中杀进程：pending 与 inflight 均恢复且只投递一次', {
    objectiveId: plan.objectiveId,
    planId: plan.planId,
    blockedRunId: snapshot.blockedRunId,
    otherRunId: snapshot.otherRunId,
    crash: {
      stage: 'before-delivery',
      signal: crash.signal,
      at: crashAt,
      probePhase: snapshot.state.phase,
      pre: {
        itemStates: itemIds.map(itemId => ({ itemId, state: viewState(snapshot.view, itemId) })),
        runStates: {
          blocked: snapshot.view.snapshot.runs[snapshot.blockedRunId]?.state ?? null,
          other: snapshot.view.snapshot.runs[snapshot.otherRunId]?.state ?? null,
        },
        deliveryEffects: {
          blocked: { state: snapshot.blockedEffect.state, attempts: snapshot.blockedEffect.attempts },
          other: { state: snapshot.otherEffect.state, attempts: snapshot.otherEffect.attempts },
        },
        dshHistory: { userMessages: preUserCount, inboxSplices: preInboxCount },
        modelWorkOrdersForBlockedRuns: preWorkOrders.length,
        autoResume: autoResumeCounts(auditBefore),
      },
    },
    ...completion.data,
  }, checks)
}

function viewState(view, itemId) {
  return view.snapshot.workItems[itemId]?.state ?? null
}

async function scenarioCrashAfterAcceptedPrompt() {
  const scenarioId = 'crash-after-accepted-prompt'
  line('scenario: ' + scenarioId)
  const autoResumeBefore = autoResumeCounts(readJsonFile(auditPath))
  await stopDshGraceful()
  await startDshAndConnect('accept-then-block')
  await setModelMode('hold-work-order-response')
  await ensureSeats(scenarioId, 1)
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 crash after accepted prompt',
    items: [workItem('one', 'Accepted prompt crash')],
  })
  assert.equal(plan.autoAssignments.length, 1, 'single item should auto-assign')
  const itemId = plan.items[0].workItemId
  const runId = requireRunId(plan, itemId)
  const snapshot = await waitFor(`${scenarioId}: prompt accepted, message recorded and model held`, async () => {
    const state = readJsonFile(probeStatePath)
    if (state?.phase !== 'accepted-first-prompt') return null
    const [view, control] = await Promise.all([runtime.api.bootstrap(), readModelControl()])
    const item = view.snapshot.workItems[itemId]
    const run = view.snapshot.runs[runId]
    const effect = view.outbox.find(candidate => candidate.payload?.runId === runId)
    if (!effect) return null
    const rpcId = `smn-deliver:${effect.id}`
    const audit = readJsonFile(auditPath)
    const userMessages = audit?.sessions?.exec?.counts?.[rpcId] ?? 0
    const inboxSplices = audit?.sessions?.exec?.inboxCounts?.[rpcId] ?? 0
    const held = control.held
    if (
      item?.state === 'assigned'
      && run?.state === 'dispatching'
      && effect.state === 'inflight'
      && effect.attempts === 1
      && state.requestId === rpcId
      && held?.runId === runId
      && held.mode === 'hold-work-order-response'
      && held.final === false
      && userMessages === 1
      && inboxSplices === 1
    ) {
      return { state, view, control, effect, rpcId, userMessages, inboxSplices }
    }
    return null
  }, 60000, 200)
  await sleep(700)
  const auditBefore = await waitFor(`${scenarioId}: accepted message still recorded once`, () => {
    const value = readJsonFile(auditPath)
    const user = value?.sessions?.exec?.counts?.[snapshot.rpcId] ?? 0
    const inbox = value?.sessions?.exec?.inboxCounts?.[snapshot.rpcId] ?? 0
    return user === 1 && inbox === 1 ? value : null
  }, 8000, 250)
  const viewBefore = await runtime.api.bootstrap()
  const controlBefore = await readModelControl()
  const effectBefore = viewBefore.outbox.find(candidate => candidate.payload?.runId === runId)
  const crashAt = new Date().toISOString()
  const crash = await crashDsh()
  await startDshAndConnect('none')
  await waitForItemsDone(scenarioId, [itemId])
  const completion = await verifyCompleted(scenarioId, [itemId])
  const checks = []
  addCheck(checks, 'initial auto-assignments', plan.autoAssignments.length, 1)
  addCheck(checks, 'pre-crash item state', viewBefore.snapshot.workItems[itemId]?.state ?? null, 'assigned')
  addCheck(checks, 'pre-crash run state', viewBefore.snapshot.runs[runId]?.state ?? null, 'dispatching')
  addCheck(
    checks,
    'pre-crash delivery effect',
    { state: effectBefore?.state ?? null, attempts: effectBefore?.attempts ?? null },
    { state: 'inflight', attempts: 1 },
  )
  addCheck(checks, 'pre-crash report absent', viewBefore.snapshot.reports[runId] ?? null, null)
  addCheck(
    checks,
    'prompt accepted and recorded by DSH',
    {
      phase: snapshot.state.phase,
      requestIdMatches: snapshot.state.requestId === snapshot.rpcId,
      userMessages: auditBefore.sessions?.exec?.counts?.[snapshot.rpcId] ?? 0,
      inboxSplices: auditBefore.sessions?.exec?.inboxCounts?.[snapshot.rpcId] ?? 0,
    },
    {
      phase: 'accepted-first-prompt',
      requestIdMatches: true,
      userMessages: 1,
      inboxSplices: 1,
    },
  )
  addCheck(
    checks,
    'pre-crash hold',
    controlBefore.held
      ? {
          mode: controlBefore.held.mode,
          runId: controlBefore.held.runId,
          tool: controlBefore.held.tool,
          final: controlBefore.held.final,
        }
      : null,
    { mode: 'hold-work-order-response', runId, tool: 'matrix_work', final: false },
  )
  addCheck(checks, 'crash signal', crash.signal, 'SIGKILL')
  addCheck(
    checks,
    'auto-resume resumed the accepted turn',
    autoResumeDelta(autoResumeBefore, completion.data.autoResumeContinuations),
    { exec: 1, review: 0 },
  )
  checks.push(...completion.checks)
  finishScenario(scenarioId, 'DSH 接受 prompt 后、回执写回前杀进程：对账不重投', {
    objectiveId: plan.objectiveId,
    planId: plan.planId,
    crash: {
      stage: 'after-accepted-prompt',
      signal: crash.signal,
      at: crashAt,
      modelHold: 'hold-work-order-response',
      modelHeld: controlBefore.held,
      pre: {
        itemState: viewBefore.snapshot.workItems[itemId]?.state ?? null,
        runState: viewBefore.snapshot.runs[runId]?.state ?? null,
        deliveryEffect: effectBefore
          ? { state: effectBefore.state, attempts: effectBefore.attempts }
          : null,
        reportPresent: Boolean(viewBefore.snapshot.reports[runId]),
        dshHistory: {
          userMessages: auditBefore.sessions?.exec?.counts?.[snapshot.rpcId] ?? 0,
          inboxSplices: auditBefore.sessions?.exec?.inboxCounts?.[snapshot.rpcId] ?? 0,
        },
        autoResume: autoResumeCounts(auditBefore),
      },
    },
    ...completion.data,
  }, checks)
}

async function scenarioCoordinatorPlan() {
  const scenarioId = 'coordinator-plan'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 1)
  await ensureCoordinatorSeat(scenarioId)
  await submitCommand('policy.update', {
    assignment: { mode: 'manual' },
  }, operationId(scenarioId, 'manual'))
  const before = await runtime.api.bootstrap()
  const title = 'M1-8 coordinator plan'
  const objective = await submitCommand('objective.create', {
    title,
    brief: 'Automatic coordinator decomposition through the real matrix_plan tool',
    risk: 'low',
  }, operationId(scenarioId, 'objective'))
  const planned = objective.data.autoPlanRuns?.[0] ?? null
  assert.ok(planned, 'objective.create did not start an automatic plan run')
  assert.equal(planned.seatId, 'seat_coord')
  const planRunId = planned.planRunId
  const view = await waitFor(`${scenarioId}: coordinator plan settled`, async () => {
    const current = await runtime.api.bootstrap()
    const run = current.snapshot.runs[planRunId]
    if (!run || run.state !== 'settled' || typeof run.planId !== 'string' || !run.planId) return null
    return current
  }, 60000, 200)
  const planRun = view.snapshot.runs[planRunId]
  const plan = view.snapshot.plans[planRun.planId]
  const planItems = plan.items.map(entry => view.snapshot.workItems[entry.workItemId])
  const item = planItems[0] ?? null
  const itemExecuteRuns = Object.values(view.snapshot.runs).filter(run => run.workItemId === item?.id)
  const openExceptions = Object.values(view.snapshot.exceptions ?? {})
    .filter(exception => exception.state === 'open')
  const planEffect = view.outbox.find(effect => effect.payload?.runId === planRunId)
  const auditStartedAt = Date.now()
  const audit = await waitFor(`${scenarioId}: coordinator session idle`, () => {
    const value = readJsonFile(auditPath)
    if (!value || Date.parse(value.at) < auditStartedAt) return null
    return value.sessions?.coord?.sessionState?.idle === true ? value : null
  }, 30000, 300)
  const control = await readModelControl()
  const aggregate = readAggregate()
  const coordAudit = audit.sessions?.coord ?? null
  const rpcId = planEffect ? 'smn-deliver:' + planEffect.id : null
  const seenPlanOrders = control.workOrders
    .filter(order => order.runId === planRunId)
    .map(order => ({ kind: order.kind, expectedTool: order.expectedTool }))
  const checks = []
  addCheck(checks, 'objective.create started a coordinator plan run', planned.seatId, 'seat_coord')
  addCheck(checks, 'plan run kind and state', { kind: planRun.kind, state: planRun.state }, { kind: 'plan', state: 'settled' })
  addCheck(checks, 'plan contains one item', plan.items.length, 1)
  addCheck(checks, 'plan accepted event count', countEvents(aggregate, 'plan.accepted', 'planRunId', planRunId), 1)
  addCheck(checks, 'plan item role and state', { role: item?.requiredRole ?? null, state: item?.state ?? null }, { role: 'backend', state: 'ready' })
  addCheck(checks, 'manual assignment leaves no execute or review runs', itemExecuteRuns.map(run => run.id), [])
  addCheck(checks, 'no open exceptions', openExceptions, [])
  addCheck(checks, 'plan delivery effect is done', { state: planEffect?.state ?? null, attempts: planEffect?.attempts ?? null }, { state: 'done', attempts: 1 })
  addCheck(checks, 'coordinator delivery message once', {
    user: rpcId ? coordAudit?.counts?.[rpcId] ?? 0 : 0,
    inbox: rpcId ? coordAudit?.inboxCounts?.[rpcId] ?? 0 : 0,
  }, { user: 1, inbox: 1 })
  addCheck(checks, 'coordinator scripted tool calls', coordAudit?.toolCallsByRun?.[planRunId] ?? {}, {
    'matrix_work:read': 1,
    matrix_plan: 1,
  })
  addCheck(checks, 'scripted model saw coordinator plan work order', seenPlanOrders, [
    { kind: 'plan', expectedTool: 'matrix_plan' },
  ])
  finishScenario(scenarioId, '目标自动启动协调者计划并由 matrix_plan 创建任务', {
    objectiveId: objective.data.objectiveId,
    planRunId,
    planId: planRun.planId,
    itemId: item?.id ?? null,
    beforeRevision: before.revision,
  }, checks)
}

async function scenarioSeatLifecycle() {
  const scenarioId = 'seat-lifecycle'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 1)
  await ensureCoordinatorSeat(scenarioId)
  await submitCommand('policy.update', {
    assignment: { mode: 'manual' },
  }, operationId(scenarioId, 'manual'))
  const before = await runtime.api.bootstrap()
  const projectId = before.snapshot.project.id
  const created = await submitCommand('seat.create', {
    label: 'Lifecycle real seat',
    roles: ['member'],
    capacity: { maxRuns: 1 },
  }, operationId(scenarioId, 'create'))
  const seatId = created.data.seatId
  const sessionId = created.data.sessionId
  assert.ok(typeof seatId === 'string' && seatId.length > 0, 'seat.create did not return a seat id')
  assert.ok(typeof sessionId === 'string' && sessionId.length > 0, 'seat.create did not return a session id')
  const createdView = await runtime.api.bootstrap()
  const createdSeat = createdView.snapshot.seats[seatId]
  const sessionsBefore = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const sessionBefore = sessionsBefore.items.find(item => item.sessionId === sessionId) ?? null
  const workBefore = await runtime.api.request(
    '/session-matrix-next/api/core/session-work?sessionId=' + encodeURIComponent(sessionId)
      + '&projectId=' + encodeURIComponent(projectId),
  )
  const toolStart = Date.now()
  const toolsInstalled = await waitFor(`${scenarioId}: new seat session receives matrix tools`, () => {
    const audit = readJsonFile(auditPath)
    if (!audit || Date.parse(audit.at) < toolStart) return null
    const tools = audit.liveMatrixTools?.[sessionId]
    return tools && tools.matrix_work && tools.matrix_review && tools.matrix_plan ? tools : null
  }, 30000, 300)
  const unbound = await submitCommand('seat.unbind', {
    seatId,
    sessionId,
    reason: 'm1-8 seat lifecycle',
  }, operationId(scenarioId, 'unbind'))
  const unboundView = await runtime.api.bootstrap()
  const removedSeat = unboundView.snapshot.seats[seatId]
  const sessionsAfter = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const sessionAfter = sessionsAfter.items.find(item => item.sessionId === sessionId) ?? null
  const workAfter = await runtime.api.request(
    '/session-matrix-next/api/core/session-work?sessionId=' + encodeURIComponent(sessionId)
      + '&projectId=' + encodeURIComponent(projectId),
  )
  const toolRemovalStart = Date.now()
  const toolsRemoved = await waitFor(`${scenarioId}: unbound session loses matrix tools`, () => {
    const audit = readJsonFile(auditPath)
    if (!audit || Date.parse(audit.at) < toolRemovalStart) return null
    const tools = audit.liveMatrixTools?.[sessionId]
    const remaining = tools === undefined
      ? []
      : Object.entries(tools).filter(([, present]) => present === true).map(([name]) => name)
    if (remaining.length > 0) return null
    return { liveAgent: tools !== undefined, remaining }
  }, 30000, 300)
  const checks = []
  addCheck(checks, 'seat.create created a bound seat with a real session', {
    state: createdSeat?.state ?? null,
    sessionMatches: createdSeat?.sessionId === sessionId,
    bindingEpoch: createdSeat?.bindingEpoch ?? null,
  }, { state: 'bound', sessionMatches: true, bindingEpoch: 1 })
  addCheck(checks, 'created session is listed and bound to the project seat', {
    exists: sessionBefore !== null,
    archived: sessionBefore?.archived ?? null,
    status: sessionBefore?.matrixBinding?.status ?? null,
    projectMatches: sessionBefore?.matrixBinding?.projectId === projectId,
    seatMatches: sessionBefore?.matrixBinding?.seatId === seatId,
  }, {
    exists: true,
    archived: false,
    status: 'bound',
    projectMatches: true,
    seatMatches: true,
  })
  addCheck(checks, 'bound new session receives matrix_work, matrix_review and matrix_plan', toolsInstalled, {
    matrix_work: true,
    matrix_review: true,
    matrix_plan: true,
  })
  addCheck(checks, 'session work view sees the new seat as bound', {
    bound: workBefore?.bound ?? null,
    seatId: workBefore?.seat?.id ?? null,
  }, { bound: true, seatId })
  addCheck(checks, 'seat.unbind keeps the seat record and archives the binding epoch', {
    state: removedSeat?.state ?? null,
    bindingEpoch: removedSeat?.bindingEpoch ?? null,
    hasUnboundAt: typeof removedSeat?.unboundAt === 'string',
    sessionMatches: removedSeat?.sessionId === sessionId,
  }, { state: 'removed', bindingEpoch: 2, hasUnboundAt: true, sessionMatches: true })
  addCheck(checks, 'unbound session remains in DSH but no longer has a project binding', {
    exists: sessionAfter !== null,
    archived: sessionAfter?.archived ?? null,
    matrixBinding: sessionAfter?.matrixBinding ?? null,
  }, { exists: true, archived: false, matrixBinding: null })
  addCheck(checks, 'session work view returns to unbound after seat.unbind', workAfter?.bound ?? null, false)
  addCheck(checks, 'unbound session has no matrix tools left', toolsRemoved.remaining, [])
  finishScenario(scenarioId, '新建会话并绑定、矩阵工具安装与解绑注销', {
    seatId,
    sessionId,
    projectId,
    unboundOperation: unbound.operationId,
    liveAgentAfterUnbind: toolsRemoved.liveAgent,
  }, checks)
}

async function scenarioOrphanCleanup() {
  const scenarioId = 'orphan-cleanup'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 1)
  await ensureCoordinatorSeat(scenarioId)
  await submitCommand('policy.update', {
    assignment: { mode: 'manual' },
  }, operationId(scenarioId, 'manual'))
  const before = await runtime.api.bootstrap()
  const projectId = before.snapshot.project.id
  const created = await submitCommand('seat.create', {
    label: 'Orphan cleanup seat',
    roles: ['member'],
    capacity: { maxRuns: 1 },
  }, operationId(scenarioId, 'create'))
  const seatId = created.data.seatId
  const sessionId = created.data.sessionId
  await submitCommand('seat.unbind', {
    seatId,
    sessionId,
    reason: 'm1-8 orphan injection',
  }, operationId(scenarioId, 'unbind'))
  const sessionsBeforeStop = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const sessionBeforeStop = sessionsBeforeStop.items.find(item => item.sessionId === sessionId) ?? null
  await stopDshGraceful()
  writeOrphanCreationIntent({
    operationId: 'm18_orphan_cleanup_intent_1',
    projectId,
    operationType: 'seat.create',
    origin: 'seat.create',
    seatId,
    sessionId,
    createdAt: new Date().toISOString(),
  })
  await startDshAndConnect('none')
  const archivedIds = readWorkspaceArchivedIds()
  const diagnostics = await runtime.api.request(
    '/session-matrix-next/api/core/diagnostics?projectId=' + encodeURIComponent(projectId),
  )
  const sessionsAfterRestart = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const sessionAfterRestart = sessionsAfterRestart.items.find(item => item.sessionId === sessionId) ?? null
  const afterRestart = await runtime.api.bootstrap()
  const checks = []
  addCheck(checks, 'target session was unbound before restart', {
    exists: sessionBeforeStop !== null,
    archived: sessionBeforeStop?.archived ?? null,
    matrixBinding: sessionBeforeStop?.matrixBinding ?? null,
  }, { exists: true, archived: false, matrixBinding: null })
  addCheck(checks, 'startup reconciliation archived the orphaned session', archivedIds.includes(sessionId), true)
  addCheck(checks, 'creation journal has no pending entry after cleanup', diagnostics.hub?.sessionCreations ?? null, {
    total: 0,
    cleanupFailed: 0,
  })
  addCheck(checks, 'archived session is no longer offered as an active binding', {
    archived: sessionAfterRestart === null ? true : sessionAfterRestart.archived === true,
    matrixBinding: sessionAfterRestart?.matrixBinding ?? null,
  }, { archived: true, matrixBinding: null })
  addCheck(checks, 'seat record remains removed after restart', {
    state: afterRestart.snapshot.seats?.[seatId]?.state ?? null,
    sessionMatches: afterRestart.snapshot.seats?.[seatId]?.sessionId === sessionId,
  }, { state: 'removed', sessionMatches: true })
  finishScenario(scenarioId, '崩溃遗留的未绑定会话在启动时归档清理', {
    seatId,
    sessionId,
    projectId,
    sessionListedAfterRestart: sessionAfterRestart !== null,
  }, checks)
}

async function scenarioSlaEscalation() {
  const scenarioId = 'sla-escalation'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  await ensureSeats(scenarioId, 1)
  let view = await runtime.api.bootstrap()
  if (view.snapshot.seats?.seat_coord) {
    await submitCommand('seat.unbind', {
      seatId: 'seat_coord',
      sessionId: runtime.sessions.coord,
      reason: 'M1-8 SLA escalation uses automatic execution assignment',
    }, operationId(scenarioId, 'unbind_coord'))
  }
  await submitCommand('policy.update', {
    assignment: { mode: 'manual' },
    sla: { executeMs: 2_000, escalationMs: 8_000 },
  }, operationId(scenarioId, 'policy'))
  await setModelMode('hold-work-order-response')
  const plan = await createPlan(scenarioId, {
    title: 'M1-8 SLA escalation',
    items: [workItem('sla', 'Active session SLA escalation')],
  })
  const itemId = plan.items[0].workItemId
  assert.equal(plan.autoAssignments.length, 0, 'manual SLA scenario should not auto-assign existing ready items')
  const assignment = await submitCommand('workItem.assign', {
    id: itemId,
    seatId: 'seat_exec',
  }, operationId(scenarioId, 'assign'))
  const runId = assignment.data.runId

  const held = await waitFor(`${scenarioId}: work order response held`, async () => {
    const control = await readModelControl()
    return control.held?.runId === runId ? control : null
  }, 60000, 300)

  const firstSla = await waitFor(`${scenarioId}: first SLA nudge recorded`, async () => {
    const current = await runtime.api.bootstrap()
    const run = current.snapshot.runs?.[runId]
    if (!run || typeof run.slaNudgedAt !== 'string') return null
    const slaTimer = current.timers.find(timer => timer.kind === 'run.sla' && timer.refId === runId)
    const escalationTimer = current.timers.find(timer => timer.kind === 'run.sla.escalation' && timer.refId === runId)
    if (!slaTimer?.firedAt || !escalationTimer || escalationTimer.firedAt) return null
    return { view: current, slaTimer, escalationTimer }
  }, 30000, 300)
  const firstView = firstSla.view
  const nudgeId = 'smn-nudge:' + firstSla.slaTimer.id
  const firstAudit = await waitFor(`${scenarioId}: nudge message and running session observed`, () => {
    const audit = readJsonFile(auditPath)
    if (!audit) return null
    const exec = audit.sessions?.exec
    const nudgeCount = (exec?.counts?.[nudgeId] ?? 0) + (exec?.inboxCounts?.[nudgeId] ?? 0)
    if (nudgeCount < 1) return null
    return { audit, nudgeCount, exec }
  }, 30000, 300)

  const escalated = await waitFor(`${scenarioId}: SLA escalation exception opened`, async () => {
    const current = await runtime.api.bootstrap()
    const exception = Object.values(current.snapshot.exceptions ?? {})
      .find(entry => entry.state === 'open' && entry.kind === 'sla_escalated' && entry.workItemId === itemId)
    if (!exception) return null
    return { view: current, exception }
  }, 30000, 300)
  const escalationView = escalated.view
  const effect = escalationView.outbox.find(entry => entry.payload?.runId === runId)
  const deliveryId = effect ? 'smn-deliver:' + effect.id : null
  const escalationAudit = await waitFor(`${scenarioId}: escalation audit observed`, () => {
    const audit = readJsonFile(auditPath)
    if (!audit) return null
    const exec = audit.sessions?.exec
    const nudgeCount = (exec?.counts?.[nudgeId] ?? 0) + (exec?.inboxCounts?.[nudgeId] ?? 0)
    const deliveryUser = deliveryId === null ? 0 : exec?.counts?.[deliveryId] ?? 0
    const deliveryInbox = deliveryId === null ? 0 : exec?.inboxCounts?.[deliveryId] ?? 0
    if (nudgeCount !== 1 || deliveryUser !== 1 || deliveryInbox !== 1) return null
    if (exec?.sessionState?.running !== true) return null
    return { audit, nudgeCount, deliveryUser, deliveryInbox, exec }
  }, 30000, 300)

  await submitCommand('exception.resolve', {
    id: escalated.exception.id,
    decision: 'continue',
    reason: 'M1-8 owner keeps the active session running',
  }, operationId(scenarioId, 'continue'))
  const afterContinue = await waitFor(`${scenarioId}: owner continue recorded`, async () => {
    const current = await runtime.api.bootstrap()
    const decision = current.snapshot.exceptions?.[escalated.exception.id]
    if (!decision || decision.state !== 'resolved' || decision.decision?.value !== 'continue') return null
    return current
  }, 30000, 300)
  const continueAudit = await waitFor(`${scenarioId}: no duplicate nudge after continue`, () => {
    const audit = readJsonFile(auditPath)
    if (!audit) return null
    const exec = audit.sessions?.exec
    const nudgeCount = (exec?.counts?.[nudgeId] ?? 0) + (exec?.inboxCounts?.[nudgeId] ?? 0)
    if (nudgeCount !== 1) return null
    return { audit, nudgeCount, exec }
  }, 30000, 300)

  await submitCommand('workItem.cancel', {
    id: itemId,
    reason: 'M1-8 SLA escalation verification complete',
  }, operationId(scenarioId, 'cancel'))
  const afterCancel = await waitFor(`${scenarioId}: owner cancel recorded`, async () => {
    const current = await runtime.api.bootstrap()
    const run = current.snapshot.runs?.[runId]
    const item = current.snapshot.workItems?.[itemId]
    if (run?.state !== 'cancelled' || item?.state !== 'cancelled') return null
    return current
  }, 30000, 300)

  const openAfterContinue = Object.values(afterContinue.snapshot.exceptions ?? {})
    .filter(entry => entry.state === 'open')
  const openAfterCancel = Object.values(afterCancel.snapshot.exceptions ?? {})
    .filter(entry => entry.state === 'open')
  const runAtFirstSla = firstView.snapshot.runs?.[runId] ?? null
  const itemAtFirstSla = firstView.snapshot.workItems?.[itemId] ?? null
  const runAtEscalation = escalationView.snapshot.runs?.[runId] ?? null
  const itemAtEscalation = escalationView.snapshot.workItems?.[itemId] ?? null
  const runAfterContinue = afterContinue.snapshot.runs?.[runId] ?? null
  const itemAfterContinue = afterContinue.snapshot.workItems?.[itemId] ?? null
  const checks = []
  addCheck(checks, 'SLA policy persists execute and escalation delay', {
    executeMs: firstView.snapshot.policy?.sla?.executeMs ?? null,
    escalationMs: firstView.snapshot.policy?.sla?.escalationMs ?? null,
  }, { executeMs: 2_000, escalationMs: 8_000 })
  addCheck(checks, 'first SLA check nudges once and schedules a persistent second check', {
    runActive: ['delivered', 'active'].includes(runAtFirstSla?.state),
    itemActive: ['assigned', 'running'].includes(itemAtFirstSla?.state),
    runNudged: typeof runAtFirstSla?.slaNudgedAt === 'string',
    firstTimerFired: Boolean(firstSla.slaTimer.firedAt),
    secondTimerPending: firstSla.escalationTimer.firedAt === null,
    nudgeMessages: firstAudit.nudgeCount,
    sessionRunning: firstAudit.exec?.sessionState?.running === true,
  }, {
    runActive: true,
    itemActive: true,
    runNudged: true,
    firstTimerFired: true,
    secondTimerPending: true,
    nudgeMessages: 1,
    sessionRunning: true,
  })
  addCheck(checks, 'second SLA check opens an owner exception without failing the active run', {
    exceptionKind: escalated.exception.kind,
    exceptionReason: escalated.exception.reason,
    options: escalated.exception.options,
    runActive: ['delivered', 'active'].includes(runAtEscalation?.state),
    itemActive: ['assigned', 'running'].includes(itemAtEscalation?.state),
    escalated: typeof runAtEscalation?.slaEscalatedAt === 'string',
    openExceptions: Object.values(escalationView.snapshot.exceptions ?? {})
      .filter(entry => entry.state === 'open').length,
  }, {
    exceptionKind: 'sla_escalated',
    exceptionReason: 'execute_sla_escalated',
    options: ['continue', 'cancel'],
    runActive: true,
    itemActive: true,
    escalated: true,
    openExceptions: 1,
  })
  addCheck(checks, 'second check does not re-deliver or send another nudge', {
    nudgeMessages: escalationAudit.nudgeCount,
    deliveryUserMessages: escalationAudit.deliveryUser,
    deliveryInboxMessages: escalationAudit.deliveryInbox,
    modelHold: escalationAudit.exec?.sessionState?.running === true && held.held?.runId === runId,
  }, {
    nudgeMessages: 1,
    deliveryUserMessages: 1,
    deliveryInboxMessages: 1,
    modelHold: true,
  })
  addCheck(checks, 'owner continue acknowledges escalation and keeps the run active', {
    decision: afterContinue.snapshot.exceptions?.[escalated.exception.id]?.decision?.value ?? null,
    runActive: ['delivered', 'active'].includes(runAfterContinue?.state),
    itemActive: ['assigned', 'running'].includes(itemAfterContinue?.state),
    openExceptions: openAfterContinue.length,
    nudgeMessages: continueAudit.nudgeCount,
  }, {
    decision: 'continue',
    runActive: true,
    itemActive: true,
    openExceptions: 0,
    nudgeMessages: 1,
  })
  addCheck(checks, 'owner cancel terminates the escalated run and work item', {
    runState: afterCancel.snapshot.runs?.[runId]?.state ?? null,
    itemState: afterCancel.snapshot.workItems?.[itemId]?.state ?? null,
    openExceptions: openAfterCancel.length,
  }, {
    runState: 'cancelled',
    itemState: 'cancelled',
    openExceptions: 0,
  })
  finishScenario(scenarioId, '活动会话首次催办后二次升级到 owner 收件箱，不误判、不重投', {
    objectiveId: plan.objectiveId,
    itemId,
    runId,
    firstSlaTimerId: firstSla.slaTimer.id,
    escalationTimerId: firstSla.escalationTimer.id,
    exceptionId: escalated.exception.id,
    modelHold: { mode: held.held?.mode ?? null, runId: held.held?.runId ?? null },
    nudgeId,
    deliveryId,
    auditAt: {
      first: firstAudit.audit.at ?? null,
      escalation: escalationAudit.audit.at ?? null,
      continue: continueAudit.audit.at ?? null,
    },
  }, checks)
}


async function scenarioSessionPolicy() {
  const scenarioId = 'session-policy'
  line('scenario: ' + scenarioId)
  await setModelMode('baseline')
  const createdProject = await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '会话策略真实 DSH', rootPath: workDir }),
  })
  const projectId = createdProject.project.id
  await submitProjectCommand(projectId, 'policy.update', {
    assignment: { mode: 'manual' },
    sessions: {
      autoCreateSeats: true,
      rotationMode: 'perPhase',
      allowReplacement: true,
      contextHighWaterPercent: 75,
      agentPreset: 'cordis',
    },
  }, operationId(scenarioId, 'policy_manual'))
  const initial = await bootstrapProject(projectId)
  const roles = (initial.snapshot.project.roleCatalog ?? []).map(role => ({
    id: role.id,
    capabilities: [...role.capabilities],
  }))
  if (!roles.some(role => role.id === 'autoseat')) {
    roles.push({ id: 'autoseat', capabilities: ['execute'] })
        await submitProjectCommand(projectId, 'project.update', { roles }, operationId(scenarioId, 'roles'))
  }
  const reviewer = await submitProjectCommand(projectId, 'seat.create', {
    label: 'Policy Reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
    title: 'Policy Reviewer',
    agentPreset: 'standard',
  }, operationId(scenarioId, 'reviewer_seat'))
  const reviewerSeatId = reviewer.data.seatId
  const reviewerSessionId = reviewer.data.sessionId
  const objective = await submitProjectCommand(projectId, 'objective.create', {
    title: '会话策略目标',
    brief: 'M1-8 session policy real DSH verification',
    risk: 'low',
  }, operationId(scenarioId, 'objective'))
  const first = await submitProjectCommand(projectId, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Session policy build item',
    brief: 'Runs through an automatically created real session.',
    acceptanceCriteria: ['build phase item is reported and reviewed'],
    requiredRole: 'autoseat',
    requiredCapabilities: [],
    phase: 'build',
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, operationId(scenarioId, 'first_item'))
  const firstItemId = first.data.workItemId
  await submitProjectCommand(projectId, 'policy.update', {
    assignment: { mode: 'auto' },
  }, operationId(scenarioId, 'policy_auto'))

  const firstState = await waitFor('auto seat and first work item complete', async () => {
    const boot = await bootstrapProject(projectId)
    const seats = Object.values(boot.snapshot.seats ?? {}).filter(seat => seat.state === 'bound')
    const autoSeat = seats.find(seat => (seat.roles ?? []).includes('autoseat'))
    if (autoSeat === undefined) return null
    const item = boot.snapshot.workItems?.[firstItemId]
    if (item?.state !== 'done') return null
    if (autoSeat.sessionPhase !== 'build') return null
    return { boot, autoSeat, item }
  }, 90000, 500)
  const sessionsAfterFirst = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const autoSession = sessionsAfterFirst.items.find(item => item.sessionId === firstState.autoSeat.sessionId) ?? null
  const reviewerSession = sessionsAfterFirst.items.find(item => item.sessionId === reviewerSessionId) ?? null
  const firstPresets = await waitFor(`${scenarioId}: live agent presets after auto creation`, () => {
    const audit = readJsonFile(auditPath)
    const presets = audit?.liveAgentPresets
    if (!presets) return null
    return presets[firstState.autoSeat.sessionId] === 'cordis' && presets[reviewerSessionId] === 'standard'
      ? presets
      : null
  }, 30000, 300)
  const second = await submitProjectCommand(projectId, 'workItem.create', {
    objectiveId: objective.data.objectiveId,
    title: 'Session policy verify item',
    brief: 'Runs after an explicit phase rotation.',
    acceptanceCriteria: ['verify phase item is reported and reviewed'],
    requiredRole: 'autoseat',
    requiredCapabilities: [],
    phase: 'verify',
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, operationId(scenarioId, 'second_item'))
  const secondItemId = second.data.workItemId
  const secondState = await waitFor('phase rotation and second work item complete', async () => {
    const boot = await bootstrapProject(projectId)
    const autoSeat = Object.values(boot.snapshot.seats ?? {}).find(seat => (seat.roles ?? []).includes('autoseat'))
    const reviewerSeat = boot.snapshot.seats?.[reviewerSeatId]
    const item = boot.snapshot.workItems?.[secondItemId]
    if (autoSeat?.sessionPhase !== 'verify' || item?.state !== 'done') return null
    if (autoSeat.sessionId === firstState.autoSeat.sessionId) return null
    if (reviewerSeat?.sessionPhase !== 'verify') return null
    if ((reviewerSeat.sessionHistory?.length ?? 0) < 1) return null
    return { boot, autoSeat, reviewerSeat }
  }, 90000, 500)
  const sessionsAfterSecond = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const rotatedAutoSession = sessionsAfterSecond.items
    .find(item => item.sessionId === secondState.autoSeat.sessionId) ?? null
  const rotatedReviewerSession = sessionsAfterSecond.items
    .find(item => item.sessionId === secondState.reviewerSeat.sessionId) ?? null
  const secondPresets = await waitFor(`${scenarioId}: live agent presets after rotation`, () => {
    const audit = readJsonFile(auditPath)
    const presets = audit?.liveAgentPresets
    if (!presets) return null
    return presets[secondState.autoSeat.sessionId] === 'cordis'
      && presets[secondState.reviewerSeat.sessionId] === 'cordis'
      ? presets
      : null
  }, 30000, 300)
  const presetsRoster = firstState.boot.agentPresets ?? []
  const archivedBefore = new Set(readWorkspaceArchivedIds())
  let failure = null
  try {
    await submitProjectCommand(projectId, 'seat.create', {
      label: 'Bad title seat',
      roles: ['member'],
      capacity: { maxRuns: 1 },
      title: '\u200b',
    }, operationId(scenarioId, 'bad_title_seat'))
  } catch (error) {
    failure = error
  }
  const archivedAfter = readWorkspaceArchivedIds()
  const newlyArchived = archivedAfter.filter(id => !archivedBefore.has(id))
  const diagnostics = await runtime.api.request(
    '/session-matrix-next/api/core/diagnostics?projectId=' + encodeURIComponent(projectId),
  )
  const sessionsAfterFailure = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const failureBoot = await bootstrapProject(projectId)
  const checks = []
  addCheck(checks, 'plugin exposes the DSH agent preset roster', {
    hasStandard: presetsRoster.some(preset => preset.id === 'standard'),
    hasCordis: presetsRoster.some(preset => preset.id === 'cordis'),
  }, { hasStandard: true, hasCordis: true })
  addCheck(checks, 'seat.create applies the requested title and preset in real DSH', {
    reviewerTitle: reviewerSession?.projections?.values?.title ?? null,
    reviewerPreset: firstPresets[reviewerSessionId] ?? null,
  }, {
    reviewerTitle: 'Policy Reviewer',
    reviewerPreset: 'standard',
  })
  addCheck(checks, 'autoCreateSeats creates a real session with policy title and preset and assigns the role shortage', {
    state: firstState.autoSeat.state,
    sessionIdMatches: firstState.autoSeat.sessionId !== reviewerSessionId,
    sessionTitle: autoSession?.projections?.values?.title ?? null,
    sessionPreset: firstPresets[firstState.autoSeat.sessionId] ?? null,
    itemState: firstState.item.state,
    sessionPhase: firstState.autoSeat.sessionPhase,
    workOrderPhase: firstState.item.phase,
  }, {
    state: 'bound',
    sessionIdMatches: true,
    sessionTitle: '自动 · autoseat',
    sessionPreset: 'cordis',
    itemState: 'done',
    sessionPhase: 'build',
    workOrderPhase: 'build',
  })
  addCheck(checks, 'perPhase rotates execution and review seats on the next explicit phase', {
    autoRotated: secondState.autoSeat.sessionId !== firstState.autoSeat.sessionId,
    autoReason: secondState.autoSeat.sessionHistory?.[0]?.reason ?? null,
    autoTitle: rotatedAutoSession?.projections?.values?.title ?? null,
    autoPreset: secondPresets[secondState.autoSeat.sessionId] ?? null,
    reviewerRotated: secondState.reviewerSeat.sessionId !== reviewerSessionId,
    reviewerReason: secondState.reviewerSeat.sessionHistory?.[0]?.reason ?? null,
    reviewerTitle: rotatedReviewerSession?.projections?.values?.title ?? null,
    reviewerPreset: secondPresets[secondState.reviewerSeat.sessionId] ?? null,
    secondItemState: secondState.boot.snapshot.workItems?.[secondItemId]?.state ?? null,
    autoSessionPhase: secondState.autoSeat.sessionPhase,
    reviewerSessionPhase: secondState.reviewerSeat.sessionPhase,
  }, {
    autoRotated: true,
    autoReason: 'per_phase',
    autoTitle: '自动 · autoseat · 新会话',
    autoPreset: 'cordis',
    reviewerRotated: true,
    reviewerReason: 'per_phase',
    reviewerTitle: 'Policy Reviewer · 新会话',
    reviewerPreset: 'cordis',
    secondItemState: 'done',
    autoSessionPhase: 'verify',
    reviewerSessionPhase: 'verify',
  })
  addCheck(checks, 'failed title creation is archived and leaves no pending creation journal or seat', {
    errorCode: failure?.code ?? null,
    newlyArchived: newlyArchived.length,
    journalTotal: diagnostics.hub?.sessionCreations?.total ?? null,
    journalFailed: diagnostics.hub?.sessionCreations?.cleanupFailed ?? null,
    seatCreated: Object.values(failureBoot.snapshot.seats ?? {}).some(seat => seat.label === 'Bad title seat'),
    unarchivedNewSessions: sessionsAfterFailure.items
      .filter(item => !archivedBefore.has(item.sessionId) && item.archived !== true)
      .filter(item => item.sessionId !== firstState.autoSeat.sessionId)
      .filter(item => item.sessionId !== secondState.autoSeat.sessionId)
      .filter(item => item.sessionId !== reviewerSessionId)
      .filter(item => item.sessionId !== secondState.reviewerSeat.sessionId)
      .filter(item => item.matrixBinding?.projectId === projectId).length,
  }, {
    errorCode: 'session_create_failed',
    newlyArchived: 1,
    journalTotal: 0,
    journalFailed: 0,
    seatCreated: false,
    unarchivedNewSessions: 0,
  })
  finishScenario(scenarioId, '自动新增真实会话、显式阶段轮换、标题/预设与失败归档清理', {
    projectId,
    reviewerSeatId,
    reviewerSessionId,
    autoSeatId: firstState.autoSeat.id,
    firstAutoSessionId: firstState.autoSeat.sessionId,
    rotatedAutoSessionId: secondState.autoSeat.sessionId,
    rotatedReviewerSessionId: secondState.reviewerSeat.sessionId,
    firstItemId,
    secondItemId,
    newlyArchived,
  }, checks)
}

const SCENARIOS = [
  ['baseline', scenarioBaseline],
  ['crash-after-delivery', scenarioCrashAfterDelivery],
  ['crash-before-report', scenarioCrashBeforeReport],
  ['crash-before-delivery', scenarioCrashBeforeDelivery],
  ['crash-after-accepted-prompt', scenarioCrashAfterAcceptedPrompt],
  ['coordinator-plan', scenarioCoordinatorPlan],
  ['seat-lifecycle', scenarioSeatLifecycle],
  ['orphan-cleanup', scenarioOrphanCleanup],
  ['sla-escalation', scenarioSlaEscalation],
  ['session-policy', scenarioSessionPolicy],
]

async function main() {
  runtime.modelPort = await freePort()
  runtime.dshPort = await freePort()
  while (runtime.dshPort === runtime.modelPort) runtime.dshPort = await freePort()
  prepareProfile()
  await startModelServer()
  await startDshAndConnect('none')
  for (const [scenarioId, scenario] of SCENARIOS) {
    if (ONLY && !ONLY.has(scenarioId)) continue
    await scenario()
  }
}

let exitCode = 0
let succeeded = false
try {
  await main()
  succeeded = true
  writeEvidence()
  line('all selected scenarios passed')
  line('evidence: ' + OUT_PATH)
} catch (error) {
  exitCode = 1
  evidence.error = { message: error?.message ?? String(error) }
  writeEvidence()
  console.error('[m1-8] ERROR: ' + (error?.stack ?? error))
} finally {
  await cleanup()
  if (succeeded && !KEEP) {
    rmSync(root, { recursive: true, force: true })
  } else {
    console.log('[m1-8] isolated environment kept at ' + root)
  }
}
process.exitCode = exitCode
