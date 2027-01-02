import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const EVIDENCE_DIR = join(HERE, 'evidence')
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PROFILE = 'next-session-workspace'
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const MODEL_SERVER = join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')

function readArg(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index !== -1 && typeof process.argv[index + 1] === 'string') return process.argv[index + 1]
  return fallback
}

const KEEP = process.argv.includes('--keep')
const OUT_ARG = readArg('--out', null)
const OUT_PATH = OUT_ARG === null
  ? join(EVIDENCE_DIR, 'session-workspace-preset-evidence.json')
  : resolve(process.cwd(), OUT_ARG)

const root = mkdtempSync(join(tmpdir(), 'smn-session-workspace-'))
const homeDir = join(root, 'home')
const workDir = join(root, 'project')
const autoDir = join(root, 'auto-project')
const otherDir = join(root, 'other-workspace')
for (const directory of [homeDir, workDir, autoDir, otherDir]) {
  mkdirSync(directory, { recursive: true })
}
const canonical = {
  workDir: realpathSync(workDir),
  autoDir: realpathSync(autoDir),
  otherDir: realpathSync(otherDir),
}
mkdirSync(EVIDENCE_DIR, { recursive: true })

const runtime = {
  model: null,
  dsh: null,
  api: null,
  origin: null,
  modelPort: 0,
  dshPort: 0,
}

const evidence = {
  task: 'session-workspace-preset',
  startedAt: new Date().toISOString(),
  generatedAt: null,
  environment: null,
  presets: null,
  projects: null,
  checks: [],
}

function line(message) {
  console.log('[workspace-preset] ' + message)
}

function tail(text) {
  return String(text ?? '').slice(-4000)
}

function sleep(ms) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, ms))
}

function addCheck(name, actual, expected) {
  let passed = true
  try {
    assert.deepEqual(actual, expected)
  } catch {
    passed = false
  }
  evidence.checks.push({ name, passed, actual, expected })
  line((passed ? 'pass: ' : 'FAIL: ') + name)
}

function sorted(values) {
  return [...values].sort()
}

function run(command, args, env) {
  return new Promise(resolveRun => {
    const child = spawn(command, args, {
      cwd: REPO_ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.once('close', code => resolveRun({ code, stdout, stderr }))
    child.once('error', error => resolveRun({ code: -1, stdout, stderr: String(error) }))
  })
}

function freePort() {
  return new Promise((resolvePort, reject) => {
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
  throw new Error(
    'Timed out waiting for ' + description
    + (lastError ? ': ' + (lastError.message ?? lastError) : ''),
  )
}

function launch(name, command, args, env) {
  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const proc = {
    name,
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    exitInfo: null,
    exit: null,
  }
  proc.exit = new Promise(resolveExit => child.once('close', code => {
    proc.exitInfo = { code }
    resolveExit({ code })
  }))
  return proc
}

class OwnerApi {
  constructor(origin) {
    this.origin = origin
    this.cookie = null
    this.rpcCounter = 0
  }

  async connect(token) {
    let lastError = null
    for (let attempt = 0; attempt < 60; attempt += 1) {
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

  async dshCall(endpoint, args) {
    this.rpcCounter += 1
    const rpcId = 'workspace_preset_' + this.rpcCounter
    const response = await fetch(this.origin + '/api/' + endpoint, {
      method: 'POST',
      headers: { cookie: this.cookie ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({
        type: 'client-request',
        rpcId,
        method: endpoint,
        payload: { args },
      }),
    })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    if (!body?.result?.ok) {
      const error = new Error(body?.result?.error?.message ?? ('DSH API HTTP ' + response.status))
      error.code = body?.result?.error?.code ?? null
      error.status = response.status
      throw error
    }
    return body.result.value
  }
}

let operationCounter = 0
function operationId(label) {
  operationCounter += 1
  return 'ws_preset_' + label + '_' + operationCounter
}

async function getAllProjectBootstrap() {
  return await runtime.api.request('/session-matrix-next/api/core/bootstrap')
}

async function bootstrapProject(projectId) {
  return await runtime.api.request(
    '/session-matrix-next/api/core/bootstrap?projectId=' + encodeURIComponent(projectId),
  )
}

async function submitProjectCommand(projectId, type, payload, label) {
  const operation = operationId(label)
  let lastError = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const view = await bootstrapProject(projectId)
    try {
      return await runtime.api.request(
        '/session-matrix-next/api/core/commands?projectId=' + encodeURIComponent(projectId),
        {
          method: 'POST',
          body: JSON.stringify({
            type,
            operationId: operation,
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

function agentPresetOf(session) {
  return session?.agentPreset ?? session?.projections?.values?.agentPreset ?? null
}

async function sessionRecord(sessionId) {
  const list = await runtime.api.request('/session-matrix-next/api/core/sessions')
  return list.items.find(item => item.sessionId === sessionId) ?? null
}

async function waitForAgentPreset(sessionId, expected) {
  return await waitFor(
    'agent preset of ' + sessionId + ' to become ' + expected,
    async () => {
      const session = await sessionRecord(sessionId)
      if (session === null) return null
      return agentPresetOf(session) === expected ? session : null
    },
    30000,
    200,
  )
}

async function workspaceFor(rootPath) {
  return await runtime.api.dshCall('workspace/create', { request: { path: rootPath } })
}

function collectSeatSessionIds(boot, exclude = new Set()) {
  const ids = new Set()
  for (const seat of Object.values(boot.snapshot.seats ?? {})) {
    if (typeof seat.sessionId === 'string' && !exclude.has(seat.sessionId)) ids.add(seat.sessionId)
    for (const entry of Array.isArray(seat.sessionHistory) ? seat.sessionHistory : []) {
      if (typeof entry.sessionId === 'string' && !exclude.has(entry.sessionId)) ids.add(entry.sessionId)
    }
  }
  return ids
}

async function addRolePresetToProject(projectId, roleId) {
  const boot = await bootstrapProject(projectId)
  const roles = (boot.snapshot.project.roleCatalog ?? []).map(role => ({
    id: role.id,
    capabilities: [...role.capabilities],
  }))
  const existing = roles.find(role => role.id === roleId)
  if (existing !== undefined) {
    if (!existing.capabilities.includes('execute')) existing.capabilities.push('execute')
  } else {
    roles.push({ id: roleId, capabilities: ['execute'] })
  }
  await submitProjectCommand(projectId, 'project.update', { roles }, 'roles')
}

async function newDshSession(args) {
  const value = await runtime.api.dshCall('session/create', { request: args })
  return value.sessionId
}

async function startDsh() {
  runtime.dsh = launch('dsh', DSH_BIN, [
    '--profile', PROFILE,
    '--no-open',
    '--host', '127.0.0.1',
    '--port', String(runtime.dshPort),
  ], {
    ...process.env,
    DSH_HOME: homeDir,
    SCRIPTED_API_KEY: 'scripted-key',
  })
  const token = await waitFor('DSH launch token', () => {
    if (runtime.dsh.exitInfo !== null) {
      throw new Error('DSH exited early: ' + tail(runtime.dsh.getStderr() || runtime.dsh.getStdout()))
    }
    const match = (runtime.dsh.getStdout() + runtime.dsh.getStderr()).match(/\?token=([^\s&]+)/)
    return match ? decodeURIComponent(match[1]) : null
  }, 120000, 250)
  runtime.origin = 'http://127.0.0.1:' + runtime.dshPort
  runtime.api = new OwnerApi(runtime.origin)
  await runtime.api.connect(token)
  await waitFor('plugin API ready', async () => {
    try {
      await runtime.api.request('/session-matrix-next/api/bootstrap')
      return true
    } catch {
      return false
    }
  }, 60000, 250)
  line('DSH ready on loopback ' + runtime.dshPort)
}

async function stopDsh() {
  const proc = runtime.dsh
  runtime.dsh = null
  if (proc === null || proc === undefined || proc.exitInfo !== null) return
  proc.child.kill('SIGTERM')
  const exited = await Promise.race([proc.exit.then(() => true), sleep(8000).then(() => false)])
  if (!exited) {
    proc.child.kill('SIGKILL')
    await proc.exit
  }
}

async function cleanup() {
  await stopDsh().catch(() => {})
  if (runtime.model !== null && runtime.model !== undefined && runtime.model.exitInfo === null) {
    runtime.model.child.kill('SIGTERM')
    const exited = await Promise.race([
      runtime.model.exit.then(() => true),
      sleep(5000).then(() => false),
    ])
    if (!exited) {
      runtime.model.child.kill('SIGKILL')
      await runtime.model.exit
    }
  }
  runtime.model = null
  if (!KEEP) rmSync(root, { recursive: true, force: true })
  else line('kept isolated environment at ' + root)
}

function writeEvidence() {
  const generatedAt = new Date().toISOString()
  const failed = evidence.checks.filter(check => !check.passed)
  evidence.generatedAt = generatedAt
  evidence.finishedAt = generatedAt
  evidence.summary = {
    total: evidence.checks.length,
    passed: evidence.checks.length - failed.length,
    failed: failed.length,
  }
  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
}

async function main() {
  const dshHomeEnv = { DSH_HOME: homeDir }
  const version = await run(DSH_BIN, ['--version'], dshHomeEnv)
  const dshVersion = version.stdout.trim() || 'unknown'
  const create = await run(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], dshHomeEnv)
  if (create.code !== 0) throw new Error('failed to create test profile: ' + tail(create.stderr))
  const add = await run(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', 'link:' + REPO_ROOT], dshHomeEnv)
  if (add.code !== 0) throw new Error('failed to add plugin to test profile: ' + tail(add.stderr))
  const profileDir = join(homeDir, 'profiles', PROFILE)
  const packagePath = join(profileDir, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')

  runtime.modelPort = await freePort()
  runtime.dshPort = await freePort()
  while (runtime.dshPort === runtime.modelPort) runtime.dshPort = await freePort()
  const modelLogDir = join(root, 'model-logs')
  mkdirSync(modelLogDir, { recursive: true })
  runtime.model = launch('model', process.execPath, [MODEL_SERVER], {
    ...process.env,
    SMN_M18_MODEL_PORT: String(runtime.modelPort),
    SMN_M18_MODEL_LOG_DIR: modelLogDir,
  })
  await waitFor('scripted model health', async () => {
    if (runtime.model.exitInfo !== null) throw new Error('scripted model exited early: ' + tail(runtime.model.getStderr()))
    try {
      const response = await fetch('http://127.0.0.1:' + runtime.modelPort + '/health')
      return response.ok
    } catch {
      return false
    }
  }, 15000, 200)

  writeFileSync(join(profileDir, 'cordis.patch.yml'), `- id: agent-default-model
  config:
    provider: scripted
    model: scripted-model
- id: llm-pi-ai
  config:
    providers:
      scripted:
        displayName: Scripted Model
        apiKeyEnv: SCRIPTED_API_KEY
        api: openai-completions
        baseURL: http://127.0.0.1:${runtime.modelPort}/v1
        models:
          - id: scripted-model
            name: Scripted Model
            contextWindow: 128000
            maxTokens: 4096
            input: [text]
`)

  await startDsh()

  evidence.environment = {
    node: process.version,
    dsh: dshVersion,
    platform: process.platform,
    arch: process.arch,
    profile: PROFILE,
    scriptedModel: {
      provider: 'scripted',
      model: 'scripted-model',
      transport: 'openai-completions',
      endpoint: 'loopback',
    },
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no launch token or cookie is written to evidence',
    command: 'node tests-e2e/session-workspace-preset/run.mjs',
  }

  const initialBoot = await getAllProjectBootstrap()
  const presets = (initialBoot.agentPresets ?? []).filter(preset => (
    typeof preset.id === 'string' && preset.broken === null
  ))
  const defaultPreset = presets.find(preset => preset.isDefault === true)?.id ?? null
  const candidates = presets.filter(preset => preset.id !== defaultPreset)
  const rolePreset = candidates.find(preset => preset.id === 'minimal')?.id
    ?? candidates.find(preset => preset.id !== 'cordis')?.id
    ?? candidates[0]?.id
    ?? null
  const fallbackPreset = candidates.find(preset => preset.id !== rolePreset && preset.id === 'cordis')?.id
    ?? candidates.find(preset => preset.id !== rolePreset)?.id
    ?? null
  const defaultRoles = (initialBoot.snapshot.project.roleCatalog ?? []).map(role => role.id)
  const fallbackRole = defaultRoles.find(role => !presets.some(preset => preset.id === role)) ?? null
  evidence.presets = {
    available: presets.map(preset => preset.id),
    defaultPreset,
    rolePreset,
    fallbackPreset,
    fallbackRole,
  }
  addCheck('测试 profile 提供可区分的 DSH 预设和角色', {
    hasDefault: typeof defaultPreset === 'string',
    hasRolePreset: typeof rolePreset === 'string',
    hasFallbackPreset: typeof fallbackPreset === 'string',
    distinct: new Set([defaultPreset, rolePreset, fallbackPreset]).size === 3,
    hasFallbackRole: typeof fallbackRole === 'string',
  }, {
    hasDefault: true,
    hasRolePreset: true,
    hasFallbackPreset: true,
    distinct: true,
    hasFallbackRole: true,
  })

  const projectName = '成员工作区验证'
  const autoProjectName = '自动成员工作区验证'
  const project = (await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: projectName, rootPath: workDir }),
  })).project
  const autoProject = (await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: autoProjectName, rootPath: autoDir }),
  })).project
  evidence.projects = { projectId: project.id, autoProjectId: autoProject.id }
  await addRolePresetToProject(project.id, rolePreset)
  await addRolePresetToProject(autoProject.id, rolePreset)

  await submitProjectCommand(project.id, 'policy.update', {
    assignment: { mode: 'manual' },
    sessions: {
      autoCreateSeats: false,
      rotationMode: 'manual',
      allowReplacement: false,
      agentPreset: fallbackPreset,
    },
  }, 'policy1')

  const roleSeat = await submitProjectCommand(project.id, 'seat.create', {
    label: '按角色预设席',
    roles: [rolePreset],
    capacity: { maxRuns: 1 },
  }, 'role-seat')
  const roleSessionId = roleSeat.data.sessionId
  let roleSession = await waitForAgentPreset(roleSessionId, rolePreset)
  addCheck('seat.create 按角色同名预设自动选择，而不是项目策略预设', {
    preset: agentPresetOf(roleSession),
    cwd: roleSession.cwd,
  }, {
    preset: rolePreset,
    cwd: canonical.workDir,
  })

  const firstWorkspace = await workspaceFor(workDir)
  addCheck('seat.create 自动创建并加入项目 DSH 工作区', {
    created: firstWorkspace.created,
    title: firstWorkspace.workspace.title,
    path: firstWorkspace.workspace.path,
    hasSession: firstWorkspace.workspace.sessionIds.includes(roleSessionId),
  }, {
    created: false,
    title: projectName,
    path: canonical.workDir,
    hasSession: true,
  })
  const projectWorkspaceId = firstWorkspace.workspace.workspaceId

  const fallbackSeat = await submitProjectCommand(project.id, 'seat.create', {
    label: '策略兜底预设席',
    roles: [fallbackRole],
    capacity: { maxRuns: 1 },
  }, 'fallback-seat')
  const fallbackSessionId = fallbackSeat.data.sessionId
  await waitForAgentPreset(fallbackSessionId, fallbackPreset)
  addCheck('角色无同名预设时回退到项目策略预设', agentPresetOf(await sessionRecord(fallbackSessionId)), fallbackPreset)

  await submitProjectCommand(project.id, 'policy.update', {
    sessions: { agentPreset: null },
  }, 'policy-null')
  const defaultSeat = await submitProjectCommand(project.id, 'seat.create', {
    label: 'DSH 默认预设席',
    roles: [fallbackRole],
    capacity: { maxRuns: 1 },
  }, 'default-seat')
  const defaultSessionId = defaultSeat.data.sessionId
  await waitForAgentPreset(defaultSessionId, defaultPreset)
  addCheck('角色和策略预设都为空时使用 DSH 默认预设', agentPresetOf(await sessionRecord(defaultSessionId)), defaultPreset)

  const explicitSeat = await submitProjectCommand(project.id, 'seat.create', {
    label: '显式预设席',
    roles: [rolePreset],
    capacity: { maxRuns: 1 },
    agentPreset: fallbackPreset,
  }, 'explicit-seat')
  const explicitSessionId = explicitSeat.data.sessionId
  await waitForAgentPreset(explicitSessionId, fallbackPreset)
  addCheck('显式预设优先于角色同名预设', agentPresetOf(await sessionRecord(explicitSessionId)), fallbackPreset)

  const rotated = await submitProjectCommand(project.id, 'seat.rotate', {
    seatId: roleSeat.data.seatId,
  }, 'rotate-role-seat')
  const rotatedSessionId = rotated.data.sessionId
  await waitForAgentPreset(rotatedSessionId, rolePreset)
  const rotatedBoot = await bootstrapProject(project.id)
  const rotatedSeat = rotatedBoot.snapshot.seats?.[roleSeat.data.seatId]
  addCheck('seat.rotate 继续按席位角色同名预设选择', {
    preset: agentPresetOf(await sessionRecord(rotatedSessionId)),
    historyHasPrevious: (rotatedSeat?.sessionHistory ?? []).some(entry => entry.sessionId === roleSessionId),
  }, {
    preset: rolePreset,
    historyHasPrevious: true,
  })
  const rotateWorkspace = await workspaceFor(workDir)
  addCheck('seat.rotate 的新会话与历史会话都在项目工作区', {
    hasRotated: rotateWorkspace.workspace.sessionIds.includes(rotatedSessionId),
    hasPrevious: rotateWorkspace.workspace.sessionIds.includes(roleSessionId),
  }, {
    hasRotated: true,
    hasPrevious: true,
  })

  const manualSessionId = await newDshSession({ cwd: workDir })
  const manualSeat = await submitProjectCommand(project.id, 'seat.bind', {
    sessionId: manualSessionId,
    label: '手动绑定未归属席',
    roles: [fallbackRole],
    capacity: { maxRuns: 1 },
  }, 'bind-manual')
  const afterManualBind = await workspaceFor(workDir)
  addCheck('绑定既有未归属会话时归入项目工作区', {
    hasManual: afterManualBind.workspace.sessionIds.includes(manualSessionId),
  }, {
    hasManual: true,
  })

  const removedSessionId = await newDshSession({ cwd: workDir })
  const removedSeat = await submitProjectCommand(project.id, 'seat.bind', {
    sessionId: removedSessionId,
    label: '已移除未归属席',
    roles: [fallbackRole],
    capacity: { maxRuns: 1 },
  }, 'bind-removed')
  await submitProjectCommand(project.id, 'seat.unbind', {
    seatId: removedSeat.data.seatId,
    sessionId: removedSessionId,
    reason: 'e2e migration',
  }, 'unbind-removed')

  const otherWorkspace = await workspaceFor(otherDir)
  const otherWorkspaceId = otherWorkspace.workspace.workspaceId
  const otherSessionId = await newDshSession({ workspaceId: otherWorkspaceId })
  await submitProjectCommand(project.id, 'seat.bind', {
    sessionId: otherSessionId,
    label: '其他工作区席',
    roles: [fallbackRole],
    capacity: { maxRuns: 1 },
  }, 'bind-other')
  const otherWorkspaceAfterBind = await workspaceFor(otherDir)
  const projectWorkspaceAfterOther = await workspaceFor(workDir)
  addCheck('已属于其他工作区的成员会话保持不动', {
    otherStillOwns: otherWorkspaceAfterBind.workspace.sessionIds.includes(otherSessionId),
    projectDoesNotOwn: !projectWorkspaceAfterOther.workspace.sessionIds.includes(otherSessionId),
  }, {
    otherStillOwns: true,
    projectDoesNotOwn: true,
  })

  await submitProjectCommand(autoProject.id, 'policy.update', {
    assignment: { mode: 'auto' },
    sessions: {
      autoCreateSeats: true,
      rotationMode: 'manual',
      allowReplacement: false,
      agentPreset: fallbackPreset,
    },
  }, 'policy-auto')
  const autoObjective = await submitProjectCommand(autoProject.id, 'objective.create', {
    title: '自动席位预设目标',
    brief: '',
    risk: 'low',
  }, 'auto-objective')
  const autoItem = await submitProjectCommand(autoProject.id, 'workItem.create', {
    objectiveId: autoObjective.data.objectiveId,
    title: '自动创建前端角色席位',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: rolePreset,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, 'auto-item')
  const autoSeat = await waitFor('auto-created member seat', async () => {
    const boot = await bootstrapProject(autoProject.id)
    return Object.values(boot.snapshot.seats ?? {}).find(seat => (
      seat.label === '自动 · ' + rolePreset && seat.state === 'bound'
    )) ?? null
  }, 30000, 250)
  const autoSeatBoot = await bootstrapProject(autoProject.id)
  const autoSeatCurrent = autoSeatBoot.snapshot.seats?.[autoSeat.id]
  const autoSessionId = autoSeatCurrent?.sessionId
  await waitForAgentPreset(autoSessionId, rolePreset)
  addCheck('自动新增席位使用角色同名预设', {
    label: autoSeatCurrent?.label,
    roles: autoSeatCurrent?.roles,
    preset: agentPresetOf(await sessionRecord(autoSessionId)),
  }, {
    label: '自动 · ' + rolePreset,
    roles: [rolePreset],
    preset: rolePreset,
  })
  const autoWorkspace = await workspaceFor(autoDir)
  addCheck('自动新增席位加入对应项目工作区', {
    created: autoWorkspace.created,
    title: autoWorkspace.workspace.title,
    path: autoWorkspace.workspace.path,
    hasSession: autoWorkspace.workspace.sessionIds.includes(autoSessionId),
  }, {
    created: false,
    title: autoProjectName,
    path: canonical.autoDir,
    hasSession: true,
  })

  try {
    await submitProjectCommand(autoProject.id, 'workItem.cancel', {
      id: autoItem.data.workItemId,
      reason: 'e2e cleanup',
    }, 'cancel-auto-item')
  } catch (error) {
    line('auto work item cancel skipped: ' + (error?.message ?? error))
  }

  const beforeRestartProjectBoot = await bootstrapProject(project.id)
  const beforeRestartAutoBoot = await bootstrapProject(autoProject.id)
  const expectedProjectSessions = collectSeatSessionIds(beforeRestartProjectBoot, new Set([otherSessionId]))
  const expectedAutoSessions = collectSeatSessionIds(beforeRestartAutoBoot)
  const projectWorkspaceBeforeRestart = await workspaceFor(workDir)
  const autoWorkspaceBeforeRestart = await workspaceFor(autoDir)
  addCheck('重启前项目工作区包含全部当前与历史成员会话', {
    projectSessions: sorted(projectWorkspaceBeforeRestart.workspace.sessionIds),
  }, {
    projectSessions: sorted(expectedProjectSessions),
  })
  addCheck('重启前自动席位项目工作区包含全部成员会话', {
    autoSessions: sorted(autoWorkspaceBeforeRestart.workspace.sessionIds),
  }, {
    autoSessions: sorted(expectedAutoSessions),
  })

  const deletedProject = await runtime.api.dshCall('workspace/delete', {
    request: { workspaceId: projectWorkspaceId },
  })
  const deletedAuto = await runtime.api.dshCall('workspace/delete', {
    request: { workspaceId: autoWorkspaceBeforeRestart.workspace.workspaceId },
  })
  addCheck('删除项目工作区以模拟历史未归属状态', {
    projectDeleted: deletedProject.deleted,
    autoDeleted: deletedAuto.deleted,
    deleteResponses: [typeof deletedProject.deleted, typeof deletedAuto.deleted],
  }, {
    projectDeleted: true,
    autoDeleted: true,
    deleteResponses: ['boolean', 'boolean'],
  })

  await stopDsh()
  await startDsh()

  const afterRestartProject = await workspaceFor(workDir)
  const afterRestartAuto = await workspaceFor(autoDir)
  const afterRestartOther = await workspaceFor(otherDir)
  addCheck('重启后按项目目录自动创建带项目标题的工作区', {
    projectCreated: afterRestartProject.created,
    projectTitle: afterRestartProject.workspace.title,
    projectPath: afterRestartProject.workspace.path,
    autoCreated: afterRestartAuto.created,
    autoTitle: afterRestartAuto.workspace.title,
    autoPath: afterRestartAuto.workspace.path,
  }, {
    projectCreated: false,
    projectTitle: projectName,
    projectPath: canonical.workDir,
    autoCreated: false,
    autoTitle: autoProjectName,
    autoPath: canonical.autoDir,
  })
  addCheck('重启后迁移当前与历史未归属成员会话到项目工作区', {
    projectSessions: sorted(afterRestartProject.workspace.sessionIds),
  }, {
    projectSessions: sorted(expectedProjectSessions),
  })
  addCheck('重启后迁移自动成员会话到对应项目工作区', {
    autoSessions: sorted(afterRestartAuto.workspace.sessionIds),
  }, {
    autoSessions: sorted(expectedAutoSessions),
  })
  addCheck('重启后其他工作区会话保持不动', {
    otherStillOwns: afterRestartOther.workspace.sessionIds.includes(otherSessionId),
    projectDoesNotOwn: !afterRestartProject.workspace.sessionIds.includes(otherSessionId),
  }, {
    otherStillOwns: true,
    projectDoesNotOwn: true,
  })

  const bootAfterRestart = await bootstrapProject(project.id)
  const rolePresetSessionAfterRestart = await waitForAgentPreset(roleSessionId, rolePreset)
  const removedSeatAfterRestart = Object.values(bootAfterRestart.snapshot.seats ?? {})
    .find(seat => seat.sessionId === removedSessionId)
  addCheck('重启后席位历史与已移除席位记录仍在，预设保持不变', {
    historySeatPresent: (bootAfterRestart.snapshot.seats?.[roleSeat.data.seatId]?.sessionHistory ?? [])
      .some(entry => entry.sessionId === roleSessionId),
    removedSeatState: removedSeatAfterRestart?.state ?? null,
    preset: agentPresetOf(rolePresetSessionAfterRestart),
  }, {
    historySeatPresent: true,
    removedSeatState: 'removed',
    preset: rolePreset,
  })

  line('role preset=' + rolePreset + ' fallback=' + fallbackPreset + ' default=' + defaultPreset)
  line('project workspace sessions=' + expectedProjectSessions.size + ', auto workspace sessions=' + expectedAutoSessions.size)
}

let exitCode = 0
let failure = null
try {
  await main()
} catch (error) {
  exitCode = 1
  failure = error
  evidence.error = {
    message: error?.message ?? String(error),
    stack: String(error?.stack ?? '').slice(0, 4000),
  }
}
await cleanup()
const failedChecks = evidence.checks.filter(check => !check.passed)
writeEvidence()
if (failedChecks.length > 0) exitCode = 1
if (exitCode === 0) {
  line('all checks passed: ' + evidence.checks.length + '/' + evidence.checks.length)
  line('evidence: ' + OUT_PATH)
} else {
  for (const check of failedChecks) {
    console.error('[workspace-preset] FAIL ' + check.name)
    console.error('  actual=' + JSON.stringify(check.actual))
    console.error('  expected=' + JSON.stringify(check.expected))
  }
  if (failure !== null) {
    console.error('[workspace-preset] ERROR ' + (failure?.stack ?? failure))
  } else if (failedChecks.length === 0) {
    console.error('[workspace-preset] ERROR an unclassified failure occurred')
  }
}
process.exitCode = exitCode
