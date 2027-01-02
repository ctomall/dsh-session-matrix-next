import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DSH_BIN = process.env.DSH_BIN || 'dsh'
const PROFILE = 'next-gaps'
const PLUGIN_NAME = 'dsh-session-matrix-next'
const MODEL_PROVIDER = 'scripted'
const MODEL_ID = 'scripted-model'
const SCRIPTED_KEY = 'scripted-key'
const MODEL_SERVER = join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')

function readArg(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index !== -1 && typeof process.argv[index + 1] === 'string') return process.argv[index + 1]
  return fallback
}

const OUT_ARG = readArg('--out', null)
const KEEP = process.argv.includes('--keep') || process.env.SMN_REAL_DSH_GAPS_KEEP === '1'
const OUT_PATH = OUT_ARG !== null
  ? resolve(process.cwd(), OUT_ARG)
  : join(HERE, 'evidence', 'real-dsh-gaps-evidence.json')

const root = mkdtempSync(join(tmpdir(), 'smn-real-dsh-gaps-'))
const homeDir = join(root, 'home')
const workDir = join(root, 'workspace')
const logDir = join(root, 'logs')
const modelLogDir = join(root, 'model-logs')
mkdirSync(homeDir, { recursive: true })
mkdirSync(workDir, { recursive: true })
mkdirSync(logDir, { recursive: true })
mkdirSync(modelLogDir, { recursive: true })

const runtime = {
  model: null,
  modelPort: 0,
  dshPort: 0,
  dsh: null,
  api: null,
  origin: null,
  token: null,
}

const evidence = {
  task: 'real-dsh-gaps',
  startedAt: new Date().toISOString(),
  generatedAt: null,
  finishedAt: null,
  environment: null,
  scenarios: [],
}

let operationCounter = 0

function line(message) {
  console.log('[real-dsh-gaps] ' + message)
}

function sleep(ms) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, ms))
}

function tail(text) {
  return String(text ?? '').slice(-3000)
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
  evidence.finishedAt = new Date().toISOString()
  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
}

async function waitFor(description, fn, timeoutMs = 60000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value !== null && value !== undefined && value !== false) return value
    } catch (error) {
      lastError = error
    }
    await sleep(intervalMs)
  }
  throw new Error('Timed out waiting for ' + description + (lastError ? ': ' + (lastError.message ?? lastError) : ''))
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

function launch(name, command, args, env) {
  const outStream = createWriteStream(join(logDir, name + '.out.log'))
  const errStream = createWriteStream(join(logDir, name + '.err.log'))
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
  launched.exit = new Promise(resolveExit => {
    child.once('error', error => {
      outStream.end()
      errStream.end()
      resolveExit({ code: null, signal: null, error })
    })
    child.once('close', (code, signal) => {
      outStream.end()
      errStream.end()
      resolveExit({ code, signal })
    })
  })
  launched.exit.then(info => { launched.exitInfo = info })
  return launched
}

async function withTimeout(promise, ms) {
  if (ms === undefined) return await promise
  let timer = null
  const timeout = new Promise(resolveTimeout => {
    timer = setTimeout(() => resolveTimeout(null), ms)
  })
  return await Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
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
  return `gaps_${scenarioId}_${label}_${operationCounter}`.replace(/[^a-zA-Z0-9_:-]/g, '_')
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

async function setModelControl(patch) {
  const response = await fetch(modelBaseUrl() + '/control', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  })
  if (!response.ok) throw new Error('model control update returned HTTP ' + response.status)
  return await response.json()
}

async function createProject(name, rootPath) {
  const created = await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name, rootPath }),
  })
  return created.project
}

async function createSeat(scenarioId, projectId, spec) {
  const result = await submitProjectCommand(projectId, 'seat.create', {
    label: spec.label,
    roles: spec.roles,
    capacity: spec.capacity ?? { maxRuns: 1 },
    title: spec.title ?? spec.label,
    agentPreset: spec.agentPreset ?? 'standard',
  }, operationId(scenarioId, 'seat_' + spec.label))
  return { seatId: result.data.seatId, sessionId: result.data.sessionId }
}

async function createObjective(scenarioId, projectId, title) {
  const result = await submitProjectCommand(projectId, 'objective.create', {
    title,
    brief: 'real DSH gaps verification',
    risk: 'low',
  }, operationId(scenarioId, 'objective'))
  return result.data.objectiveId
}

async function createWorkItem(scenarioId, projectId, objectiveId, title, requiredRole = 'backend') {
  const result = await submitProjectCommand(projectId, 'workItem.create', {
    objectiveId,
    title,
    brief: '',
    acceptanceCriteria: ['real DSH verification'],
    requiredRole,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, operationId(scenarioId, 'item'))
  return result.data.workItemId
}

function openBudgetExceptions(boot) {
  return Object.values(boot.snapshot.exceptions ?? {}).filter(exception => (
    exception.kind === 'budget' && exception.state === 'open'
  ))
}

function finishScenario(id, title, checks, data) {
  const failed = checks.filter(check => !check.passed)
  evidence.scenarios.push({
    id,
    title,
    result: failed.length === 0 ? 'pass' : 'fail',
    checks: checks.map(check => ({ ...check, name: id + ': ' + check.name })),
    data,
  })
  writeEvidence()
  if (failed.length > 0) {
    console.error('[real-dsh-gaps] FAIL ' + id + ': ' + failed.length + '/' + checks.length + ' checks failed')
    for (const check of failed) {
      console.error('  - ' + check.name)
      console.error('    actual=' + JSON.stringify(check.actual))
      console.error('    expected=' + JSON.stringify(check.expected))
    }
    throw new Error('real-dsh-gaps scenario failed: ' + id)
  }
  line('PASS ' + id + ' (' + checks.length + ' checks)')
}

async function scenarioAutoSeat() {
  const id = 'auto-seat'
  line('scenario: ' + id)
  await setModelControl({ promptTokens: 120, negativeReportRemaining: 0, resetRejections: true })
  const project = await createProject('缺口验证-自动席位', workDir)
  await submitProjectCommand(project.id, 'policy.update', {
    assignment: { mode: 'auto' },
    sessions: { autoCreateSeats: true, agentPreset: 'standard' },
  }, operationId(id, 'policy'))
  const reviewer = await createSeat(id, project.id, {
    label: '自动席位评审',
    roles: ['review'],
    capacity: { maxRuns: 1 },
    title: '自动席位评审',
    agentPreset: 'standard',
  })
  const objectiveId = await createObjective(id, project.id, '自动席位验证目标')
  const itemId = await createWorkItem(id, project.id, objectiveId, '自动席位工作项', 'backend')
  const state = await waitFor(id + ': auto seat and work item complete', async () => {
    const boot = await bootstrapProject(project.id)
    const seats = Object.values(boot.snapshot.seats ?? {}).filter(seat => seat.state === 'bound')
    const autoSeat = seats.find(seat => (seat.roles ?? []).includes('backend') && String(seat.label).startsWith('自动 ·'))
    const item = boot.snapshot.workItems?.[itemId]
    if (autoSeat === undefined || item?.state !== 'done') return null
    return { boot, autoSeat, item }
  }, 120000, 500)
  const sessions = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const autoSession = sessions.items.find(item => item.sessionId === state.autoSeat.sessionId)
  const reviewerSession = sessions.items.find(item => item.sessionId === reviewer.sessionId)
  const checks = []
  addCheck(checks, 'autoCreateSeats creates and binds a real DSH session for the missing role', {
    seatState: state.autoSeat.state,
    sessionIdPresent: typeof state.autoSeat.sessionId === 'string' && state.autoSeat.sessionId.length > 0,
    distinctFromReviewer: state.autoSeat.sessionId !== reviewer.sessionId,
    sessionTitle: autoSession?.projections?.values?.title ?? null,
    matrixBinding: autoSession?.matrixBinding?.projectId ?? null,
    reviewerBinding: reviewerSession?.matrixBinding?.projectId ?? null,
  }, {
    seatState: 'bound',
    sessionIdPresent: true,
    distinctFromReviewer: true,
    sessionTitle: '自动 · backend',
    matrixBinding: project.id,
    reviewerBinding: project.id,
  })
  addCheck(checks, 'auto-created seat completes the execute and review loop', {
    itemState: state.item.state,
    reviewCycles: state.item.reviewCycles,
    reviewerSeatId: state.item.reviewerSeatId === reviewer.seatId,
    autoSeatCount: Object.values(state.boot.snapshot.seats ?? {}).filter(seat => String(seat.label).startsWith('自动 ·')).length,
  }, {
    itemState: 'done',
    reviewCycles: 1,
    reviewerSeatId: true,
    autoSeatCount: 1,
  })
  finishScenario(id, '自动新增真实 DSH 会话并绑定缺失角色席位', checks, {
    projectId: project.id,
    autoSeatId: state.autoSeat.id,
    autoSessionId: state.autoSeat.sessionId,
    reviewerSeatId: reviewer.seatId,
    reviewerSessionId: reviewer.sessionId,
    itemId,
  })
}

async function scenarioConstraintNegative() {
  const id = 'constraint-negative'
  line('scenario: ' + id)
  await setModelControl({ promptTokens: 120, negativeReportRemaining: 0, resetRejections: true })

  const rootA = join(root, 'constraint-a')
  mkdirSync(join(rootA, 'e2e'), { recursive: true })
  writeFileSync(join(rootA, 'e2e', 'scripted-evidence.md'), 'real DSH gaps evidence\n')
  const projectA = await createProject('缺口验证-约束缺项', rootA)
  await submitProjectCommand(projectA.id, 'policy.update', {
    assignment: { mode: 'auto' },
  }, operationId(id, 'policy_a'))
  const execA = await createSeat(id, projectA.id, { label: '约束执行A', roles: ['backend'], title: '约束执行A', agentPreset: 'standard' })
  const reviewA = await createSeat(id, projectA.id, { label: '约束评审A', roles: ['review'], title: '约束评审A', agentPreset: 'standard' })
  const constraintA = await submitProjectCommand(projectA.id, 'constraint.create', {
    constraint: {
      type: 'require',
      title: '必须汇报验证成果',
      description: '真实 DSH 负向报告验证',
      requiredChecks: ['scripted-e2e'],
      requiredArtifacts: ['e2e/scripted-evidence.md'],
      scope: { roles: ['backend'] },
      enabled: true,
    },
  }, operationId(id, 'constraint_a'))
  const objectiveA = await createObjective(id, projectA.id, '约束缺项目标')
  await setModelControl({ negativeReportRemaining: 1, resetRejections: true })
  const itemA = await createWorkItem(id, projectA.id, objectiveA, '约束缺项工作项', 'backend')
  const stateA = await waitFor(id + ': constraint report rejection and completion', async () => {
    const boot = await bootstrapProject(projectA.id)
    const item = boot.snapshot.workItems?.[itemA]
    const control = await readModelControl()
    const rejection = (control.rejectedReports ?? []).find(entry => entry.text.includes('缺少约束'))
    if (item?.state !== 'done' || rejection === undefined) return null
    return { boot, item, control, rejection }
  }, 120000, 500)
  const runsA = Object.values(stateA.boot.snapshot.runs ?? {}).filter(run => run.workItemId === itemA)
  const executeA = runsA.find(run => run.kind === 'execute')
  const reportA = stateA.boot.snapshot.reports?.[executeA?.id] ?? null

  const rootB = join(root, 'constraint-b')
  const projectB = await createProject('缺口验证-缺失成果', rootB)
  await submitProjectCommand(projectB.id, 'policy.update', {
    assignment: { mode: 'auto' },
  }, operationId(id, 'policy_b'))
  const execB = await createSeat(id, projectB.id, { label: '约束执行B', roles: ['backend'], title: '约束执行B', agentPreset: 'standard' })
  const reviewB = await createSeat(id, projectB.id, { label: '约束评审B', roles: ['review'], title: '约束评审B', agentPreset: 'standard' })
  const constraintB = await submitProjectCommand(projectB.id, 'constraint.create', {
    constraint: {
      type: 'require',
      title: '必须汇报成果文件',
      description: '真实 DSH 缺失成果负向验证',
      requiredChecks: ['scripted-e2e'],
      requiredArtifacts: ['e2e/*.md'],
      scope: { roles: ['backend'] },
      enabled: true,
    },
  }, operationId(id, 'constraint_b'))
  const objectiveB = await createObjective(id, projectB.id, '缺失成果目标')
  await setModelControl({ negativeReportRemaining: 0, resetRejections: true })
  const itemB = await createWorkItem(id, projectB.id, objectiveB, '缺失成果工作项', 'backend')
  const artifactRejection = await waitFor(id + ': missing artifact rejection', async () => {
    const control = await readModelControl()
    return (control.rejectedReports ?? []).find(entry => entry.text.includes('约束要求的成果文件不存在')) ?? null
  }, 60000, 250)
  mkdirSync(join(rootB, 'e2e'), { recursive: true })
  writeFileSync(join(rootB, 'e2e', 'scripted-evidence.md'), 'late real DSH gaps evidence\n')
  const stateB = await waitFor(id + ': missing artifact recovery and completion', async () => {
    const boot = await bootstrapProject(projectB.id)
    const item = boot.snapshot.workItems?.[itemB]
    if (item?.state !== 'done') return null
    return { boot, item }
  }, 120000, 500)
  const runsB = Object.values(stateB.boot.snapshot.runs ?? {}).filter(run => run.workItemId === itemB)
  const executeB = runsB.find(run => run.kind === 'execute')
  const reportB = stateB.boot.snapshot.reports?.[executeB?.id] ?? null
  const checks = []
  addCheck(checks, 'missing required evidence is rejected by the real matrix_work tool and then recovered', {
    rejectionHasRunId: stateA.rejection.runId === executeA?.id,
    rejectionMentionsCheck: stateA.rejection.text.includes('scripted-e2e'),
    itemState: stateA.item.state,
    reportChecks: reportA?.checks?.map(check => check.name) ?? [],
    reportArtifacts: reportA?.artifacts?.map(artifact => artifact.path) ?? [],
    executeRunCount: runsA.filter(run => run.kind === 'execute').length,
    constraintSnapshotIncludes: Array.isArray(executeA?.constraintSnapshot) && executeA.constraintSnapshot.some(constraint => constraint.id === constraintA.data.constraintId),
  }, {
    rejectionHasRunId: true,
    rejectionMentionsCheck: true,
    itemState: 'done',
    reportChecks: ['scripted-e2e'],
    reportArtifacts: ['e2e/scripted-evidence.md'],
    executeRunCount: 1,
    constraintSnapshotIncludes: true,
  })
  addCheck(checks, 'a required artifact missing from disk is rejected by the Host and succeeds after it appears', {
    rejectionMentionsArtifact: artifactRejection.text.includes('e2e/*.md') || artifactRejection.text.includes('成果文件'),
    artifactRejectionRunId: artifactRejection.runId === executeB?.id,
    itemState: stateB.item.state,
    reportArtifactSha: typeof reportB?.artifacts?.[0]?.sha256 === 'string'
      && /^[0-9a-f]{64}$/.test(reportB.artifacts[0].sha256)
      && Number.isSafeInteger(reportB.artifacts[0].size)
      && reportB.artifacts[0].size > 0,
    reportCheckNames: reportB?.checks?.map(check => check.name) ?? [],
    constraintSnapshotIncludes: Array.isArray(executeB?.constraintSnapshot) && executeB.constraintSnapshot.some(constraint => constraint.id === constraintB.data.constraintId),
    taskCount: runsB.length,
  }, {
    rejectionMentionsArtifact: true,
    artifactRejectionRunId: true,
    itemState: 'done',
    reportArtifactSha: true,
    reportCheckNames: ['scripted-e2e'],
    constraintSnapshotIncludes: true,
    taskCount: 2,
  })
  finishScenario(id, '约束缺项负向报告与缺失成果拒绝均经真实 DSH 工具管线并恢复', checks, {
    projectA: { id: projectA.id, itemId: itemA, executeRunId: executeA?.id ?? null, reviewSeatId: reviewA.seatId, execSeatId: execA.seatId },
    projectB: { id: projectB.id, itemId: itemB, executeRunId: executeB?.id ?? null, reviewSeatId: reviewB.seatId, execSeatId: execB.seatId },
    rejections: [stateA.rejection, artifactRejection],
  })
}

async function scenarioBudgetWakeup() {
  const id = 'budget-wakeup'
  line('scenario: ' + id)
  await setModelControl({ promptTokens: 120, negativeReportRemaining: 0, resetRejections: true })
  const project = await createProject('缺口验证-唤醒预算', workDir)
  await submitProjectCommand(project.id, 'policy.update', {
    assignment: { mode: 'auto' },
    budgets: {
      project: { dailyWakeups: 1, dailyTokens: 2_000_000 },
      contextHighWaterPercent: 0,
    },
  }, operationId(id, 'policy'))
  const exec = await createSeat(id, project.id, { label: '唤醒预算执行', roles: ['backend'], title: '唤醒预算执行', agentPreset: 'standard' })
  await createSeat(id, project.id, { label: '唤醒预算评审', roles: ['review'], title: '唤醒预算评审', agentPreset: 'standard' })
  const objectiveId = await createObjective(id, project.id, '唤醒预算目标')
  const itemId = await createWorkItem(id, project.id, objectiveId, '唤醒预算工作项', 'backend')
  const state = await waitFor(id + ': wakeup budget pause and exception', async () => {
    const boot = await bootstrapProject(project.id)
    const exceptions = openBudgetExceptions(boot)
    if (boot.snapshot.project?.schedule !== 'paused') return null
    const wakeupException = exceptions.find(exception => String(exception.reason).includes('唤醒'))
    if (wakeupException === undefined) return null
    return { boot, wakeupException }
  }, 60000, 300)
  const usage = state.boot.snapshot.budgetUsage ?? {}
  const checks = []
  const wakeupActual = {
    schedule: state.boot.snapshot.project?.schedule ?? null,
    wakeups: usage.project?.wakeups ?? null,
    limit: state.boot.snapshot.policy?.budgets?.project?.dailyWakeups ?? null,
    exceptionKind: state.wakeupException.kind,
    exceptionOptions: state.wakeupException.options,
    exceptionReason: state.wakeupException.reason,
    workItemId: state.wakeupException.workItemId,
    runId: state.wakeupException.runId,
    contextViolation: openBudgetExceptions(state.boot).some(exception => String(exception.reason).includes('上下文')),
  }
  addCheck(checks, 'wakeup budget exhaustion pauses the real project and opens a budget exception', wakeupActual.schedule === 'paused'
    && wakeupActual.wakeups === 1
    && wakeupActual.limit === 1
    && wakeupActual.exceptionKind === 'budget'
    && JSON.stringify(wakeupActual.exceptionOptions) === JSON.stringify(['acknowledge'])
    && wakeupActual.exceptionReason.includes('唤醒')
    && wakeupActual.exceptionReason.includes('已达上限')
    && wakeupActual.workItemId === null
    && wakeupActual.runId === null
    && wakeupActual.contextViolation === false, true)
  const wakeupItemState = state.boot.snapshot.workItems?.[itemId]?.state ?? null
  addCheck(checks, 'wakeup budget pause keeps the in-flight work item and its exception instead of dropping it', ['assigned', 'running', 'review', 'done'].includes(wakeupItemState)
    && state.boot.snapshot.project?.schedule === 'paused'
    && state.wakeupException.state === 'open'
    && state.boot.snapshot.budgetUsage?.project?.wakeups === 1, true)
  finishScenario(id, '真实 DSH 下唤醒预算耗尽自动暂停并打开预算异常', checks, {
    projectId: project.id,
    execSeatId: exec.seatId,
    itemId,
    wakeups: usage.project?.wakeups ?? null,
    exceptionId: state.wakeupException.id,
  })
}

async function scenarioBudgetHighWater() {
  const id = 'budget-high-water'
  line('scenario: ' + id)
  await setModelControl({ promptTokens: 2000, negativeReportRemaining: 0, resetRejections: true })
  const project = await createProject('缺口验证-上下文高水', workDir)
  await submitProjectCommand(project.id, 'policy.update', {
    assignment: { mode: 'auto' },
    budgets: {
      contextHighWaterPercent: 1,
      project: { dailyWakeups: 120, dailyTokens: 2_000_000 },
    },
  }, operationId(id, 'policy'))
  const exec = await createSeat(id, project.id, { label: '高水位执行', roles: ['backend'], title: '高水位执行', agentPreset: 'standard' })
  await createSeat(id, project.id, { label: '高水位评审', roles: ['review'], title: '高水位评审', agentPreset: 'standard' })
  const objectiveId = await createObjective(id, project.id, '上下文高水位目标')
  const itemId = await createWorkItem(id, project.id, objectiveId, '上下文高水位工作项', 'backend')
  const state = await waitFor(id + ': context high-water pause and exception', async () => {
    const boot = await bootstrapProject(project.id)
    const exceptions = openBudgetExceptions(boot)
    const highWater = exceptions.find(exception => String(exception.reason).includes('上下文达到高水位'))
    if (boot.snapshot.project?.schedule !== 'paused' || highWater === undefined) return null
    return { boot, highWater }
  }, 60000, 300)
  const usage = state.boot.snapshot.budgetUsage ?? {}
  const seatUsage = usage.seats?.[exec.seatId] ?? {}
  const checks = []
  const highWaterActual = {
    schedule: state.boot.snapshot.project?.schedule ?? null,
    pressureTokens: seatUsage.pressureTokens ?? null,
    contextWindow: seatUsage.contextWindow ?? null,
    exceptionKind: state.highWater.kind,
    exceptionReason: state.highWater.reason,
    limitPercent: state.boot.snapshot.policy?.budgets?.contextHighWaterPercent ?? null,
    wakeupException: openBudgetExceptions(state.boot).some(exception => String(exception.reason).includes('唤醒')),
  }
  addCheck(checks, 'real DSH context pressure crosses the 1% budget threshold and pauses the project', highWaterActual.schedule === 'paused'
    && highWaterActual.pressureTokens === 2000
    && highWaterActual.contextWindow === 128000
    && highWaterActual.exceptionKind === 'budget'
    && highWaterActual.exceptionReason.includes('上下文达到高水位')
    && highWaterActual.exceptionReason.includes('1.5%')
    && highWaterActual.exceptionReason.includes('阈值 1%')
    && highWaterActual.limitPercent === 1
    && highWaterActual.wakeupException === false, true)
  const totalTokens = usage.project?.tokens ?? 0
  const seatTokens = seatUsage.tokenTotal ?? null
  addCheck(checks, 'high-water usage is recorded in the projection budget counters', Number.isSafeInteger(totalTokens)
    && totalTokens >= 0
    && Number.isSafeInteger(seatTokens)
    && seatTokens >= 2000
    && seatUsage.pressureTokens === 2000
    && seatUsage.contextWindow === 128000, true)
  finishScenario(id, '真实 DSH 下上下文高水位触发预算异常并暂停项目', checks, {
    projectId: project.id,
    execSeatId: exec.seatId,
    itemId,
    pressureTokens: seatUsage.pressureTokens ?? null,
    contextWindow: seatUsage.contextWindow ?? null,
    exceptionId: state.highWater.id,
  })
}

async function scenarioToolRouting() {
  const id = 'tool-routing'
  line('scenario: ' + id)
  await setModelControl({ promptTokens: 120, negativeReportRemaining: 0, resetRejections: true })
  const projects = []
  for (const [index, name] of [[0, '缺口验证-路由甲'], [1, '缺口验证-路由乙']]) {
    const rootPath = join(root, 'routing-' + index)
    mkdirSync(rootPath, { recursive: true })
    const project = await createProject(name, rootPath)
    await submitProjectCommand(project.id, 'policy.update', {
      assignment: { mode: 'auto' },
    }, operationId(id, 'policy_' + index))
    const exec = await createSeat(id, project.id, { label: '路由执行' + (index + 1), roles: ['backend'], title: '路由执行' + (index + 1), agentPreset: 'standard' })
    const review = await createSeat(id, project.id, { label: '路由评审' + (index + 1), roles: ['review'], title: '路由评审' + (index + 1), agentPreset: 'standard' })
    const objectiveId = await createObjective(id, project.id, name + '目标')
    const itemId = await createWorkItem(id, project.id, objectiveId, name + '工作项', 'backend')
    projects.push({ projectId: project.id, name, exec, review, itemId, objectiveId })
  }
  const states = await waitFor(id + ': both projects complete', async () => {
    const boots = []
    for (const entry of projects) {
      const boot = await bootstrapProject(entry.projectId)
      if (boot.snapshot.workItems?.[entry.itemId]?.state !== 'done') return null
      boots.push(boot)
    }
    return boots
  }, 150000, 500)
  const sessions = await runtime.api.request('/session-matrix-next/api/core/sessions')
  const sessionById = new Map(sessions.items.map(item => [item.sessionId, item]))
  const perProject = projects.map((entry, index) => {
    const boot = states[index]
    const item = boot.snapshot.workItems[entry.itemId]
    const runs = Object.values(boot.snapshot.runs ?? {}).filter(run => run.workItemId === entry.itemId)
    const execute = runs.find(run => run.kind === 'execute')
    const review = runs.find(run => run.kind === 'review')
    const boundSeats = Object.values(boot.snapshot.seats ?? {}).filter(seat => seat.state === 'bound')
    const bindings = boundSeats.map(seat => ({
      seatId: seat.id,
      sessionId: seat.sessionId,
      binding: sessionById.get(seat.sessionId)?.matrixBinding?.projectId ?? null,
      projectId: sessionById.get(seat.sessionId)?.matrixBinding?.projectId ?? null,
    }))
    return {
      projectId: entry.projectId,
      itemId: entry.itemId,
      itemState: item.state,
      reviewCycles: item.reviewCycles,
      execSeatId: entry.exec.seatId,
      reviewSeatId: entry.review.seatId,
      execSessionId: entry.exec.sessionId,
      reviewSessionId: entry.review.sessionId,
      executeRunId: execute?.id ?? null,
      reviewRunId: review?.id ?? null,
      reportStatus: execute ? (boot.snapshot.reports?.[execute.id]?.status ?? null) : null,
      verdict: review ? (boot.snapshot.verdicts?.[review.id]?.verdict ?? null) : null,
      runCount: runs.length,
      bindings,
      otherProjectItemPresent: Object.keys(boot.snapshot.workItems ?? {}).some(itemId => itemId === projects[1 - index].itemId),
      allBindingsOwnProject: bindings.length === 2
        && bindings.every(binding => binding.binding === entry.projectId)
        && bindings.some(binding => binding.seatId === entry.exec.seatId && binding.projectId === entry.projectId)
        && bindings.some(binding => binding.seatId === entry.review.seatId && binding.projectId === entry.projectId),
    }
  })
  const checks = []
  addCheck(checks, 'two real DSH sessions in separate projects execute matrix_work and matrix_review against their own project', {
    projects: perProject.map(entry => ({
      projectId: entry.projectId,
      itemState: entry.itemState,
      reviewCycles: entry.reviewCycles,
      reportStatus: entry.reportStatus,
      verdict: entry.verdict,
      runCount: entry.runCount,
      allBindingsOwnProject: entry.allBindingsOwnProject,
      otherProjectItemPresent: entry.otherProjectItemPresent,
    })),
  }, {
    projects: projects.map(entry => ({
      projectId: entry.projectId,
      itemState: 'done',
      reviewCycles: 1,
      reportStatus: 'done',
      verdict: 'pass',
      runCount: 2,
      allBindingsOwnProject: true,
      otherProjectItemPresent: false,
    })),
  })
  addCheck(checks, 'session directory bindings map every real session to exactly its owning project and seat', {
    bindings: perProject.map(entry => ({ projectId: entry.projectId, sessions: entry.bindings.map(binding => ({ seatId: binding.seatId, sessionId: binding.sessionId, binding: binding.binding })) })),
  }, {
    bindings: projects.map((entry, index) => ({
      projectId: entry.projectId,
      sessions: [
        { seatId: entry.exec.seatId, sessionId: entry.exec.sessionId, binding: entry.projectId },
        { seatId: entry.review.seatId, sessionId: entry.review.sessionId, binding: entry.projectId },
      ],
    })),
  })
  finishScenario(id, '两个项目中的真实 DSH 会话按绑定路由执行矩阵工具并完成', checks, {
    projects: perProject,
  })
}

async function prepareProfile() {
  const versionResult = await new Promise(resolveVersion => {
    const child = spawn(DSH_BIN, ['--version'], { env: { ...process.env, DSH_HOME: homeDir }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => { out += chunk })
    child.once('close', () => resolveVersion(out.trim()))
    child.once('error', () => resolveVersion('unknown'))
  })
  const create = spawn(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], {
    env: { ...process.env, DSH_HOME: homeDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let createError = ''
  create.stderr.setEncoding('utf8')
  create.stderr.on('data', chunk => { createError += chunk })
  const created = await new Promise(resolveCreate => create.once('close', code => resolveCreate(code)))
  if (created !== 0) throw new Error('failed to create test profile: ' + tail(createError))
  const add = spawn(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', 'link:' + REPO_ROOT], {
    env: { ...process.env, DSH_HOME: homeDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let addError = ''
  add.stderr.setEncoding('utf8')
  add.stderr.on('data', chunk => { addError += chunk })
  const added = await new Promise(resolveAdd => add.once('close', code => resolveAdd(code)))
  if (added !== 0) throw new Error('failed to add plugin to test profile: ' + tail(addError))
  const profileDir = join(homeDir, 'profiles', PROFILE)
  const packagePath = join(profileDir, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `- id: agent-default-model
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
`)
  evidence.environment = {
    node: process.version,
    dsh: versionResult || 'unknown',
    platform: process.platform,
    arch: process.arch,
    profile: PROFILE,
    bundles: [...pkg.dsh.profile.bundles],
    scriptedModel: { provider: MODEL_PROVIDER, model: MODEL_ID, transport: 'openai-completions', endpoint: 'loopback' },
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no tokens or cookies are written to evidence',
    command: 'node tests-e2e/real-dsh-gaps/run.mjs',
  }
  line('profile prepared: ' + PROFILE)
}

async function startModelServer() {
  const launched = launch('model', process.execPath, [MODEL_SERVER], {
    ...process.env,
    SMN_M18_MODEL_PORT: String(runtime.modelPort),
    SMN_M18_MODEL_LOG_DIR: modelLogDir,
  })
  runtime.model = launched
  await waitFor('scripted model health', async () => {
    if (launched.exitInfo) throw new Error('scripted model exited early: ' + tail(launched.getStderr()))
    try {
      const response = await fetch(modelBaseUrl() + '/health')
      return response.ok
    } catch {
      return false
    }
  }, 15000, 200)
}

async function startDsh() {
  await waitPortFree(runtime.dshPort)
  const launched = launch('dsh', DSH_BIN, [
    '--profile', PROFILE,
    '--no-open',
    '--host', '127.0.0.1',
    '--port', String(runtime.dshPort),
  ], {
    ...process.env,
    DSH_HOME: homeDir,
    SCRIPTED_API_KEY: SCRIPTED_KEY,
  })
  runtime.dsh = launched
  const token = await waitFor('DSH launch token', () => {
    if (launched.exitInfo) throw new Error('DSH exited before printing a launch token: ' + tail(launched.getStderr()))
    const raw = launched.getStdout()
    const match = raw.match(/\?token=([^\s]+)/)
    return match ? match[1] : null
  }, 120000, 200)
  runtime.origin = 'http://127.0.0.1:' + runtime.dshPort
  runtime.token = token
  runtime.api = new OwnerApi(runtime.origin)
  await runtime.api.connect(token)
  await waitFor('Owner API ready', async () => {
    try {
      await runtime.api.bootstrap()
      return true
    } catch {
      return false
    }
  }, 60000, 250)
  line('DSH ready on loopback port ' + runtime.dshPort)
}

async function cleanup() {
  try {
    const proc = runtime.dsh
    if (proc !== null && proc !== undefined) {
      if (!proc.exitInfo) {
        proc.child.kill('SIGTERM')
        const info = await withTimeout(proc.exit, 8000)
        if (info === null) {
          proc.child.kill('SIGKILL')
          await withTimeout(proc.exit, 5000)
        }
      }
      runtime.dsh = null
    }
  } catch {}
  try {
    const model = runtime.model
    if (model !== null && model !== undefined) {
      if (!model.exitInfo) {
        model.child.kill('SIGTERM')
        const info = await withTimeout(model.exit, 5000)
        if (info === null) {
          model.child.kill('SIGKILL')
          await withTimeout(model.exit, 3000)
        }
      }
      runtime.model = null
    }
  } catch {}
  if (!KEEP) rmSync(root, { recursive: true, force: true })
  else console.log('[real-dsh-gaps] isolated environment kept at ' + root)
}

async function main() {
  runtime.modelPort = await freePort()
  runtime.dshPort = await freePort()
  while (runtime.dshPort === runtime.modelPort) runtime.dshPort = await freePort()
  await prepareProfile()
  await startModelServer()
  await startDsh()
  await scenarioAutoSeat()
  await scenarioConstraintNegative()
  await scenarioBudgetWakeup()
  await scenarioBudgetHighWater()
  await scenarioToolRouting()
}

let exitCode = 0
let succeeded = false
try {
  await main()
  succeeded = true
  const total = evidence.scenarios.reduce((sum, scenario) => sum + scenario.checks.length, 0)
  const passed = evidence.scenarios.reduce((sum, scenario) => sum + scenario.checks.filter(check => check.passed).length, 0)
  evidence.summary = { total, passed, failed: total - passed, scenarios: evidence.scenarios.length }
  writeEvidence()
  line('all scenarios passed: ' + passed + '/' + total + ' checks')
  line('evidence: ' + OUT_PATH)
} catch (error) {
  exitCode = 1
  evidence.error = { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 4000) }
  writeEvidence()
  console.error('[real-dsh-gaps] ERROR: ' + (error?.stack ?? error))
} finally {
  await cleanup()
  if (succeeded && !KEEP) {
    // cleanup() already removed root when KEEP is false
  }
}
process.exitCode = exitCode
