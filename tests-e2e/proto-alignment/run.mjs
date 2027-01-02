import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const PROBE_ENTRY = join(HERE, 'probe', 'index.js')
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const PROFILE = 'next-proto'
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PLAYWRIGHT_BASE = process.env.SMN_PROTO_PLAYWRIGHT_BASE || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const skipUi = args.includes('--skip-ui')
const outIndex = args.indexOf('--out')
const OUT_PATH = outIndex >= 0 && args[outIndex + 1]
  ? resolve(args[outIndex + 1])
  : join(HERE, 'evidence', 'proto-alignment-evidence.json')

let workDir = null
let homeDir = null
let logDir = null
let shotDir = null
let probePatchPath = null
let probeSessionFile = null
let dshPort = null
let origin = null
let modelServer = null
let dsh = null
let browser = null
let evidence = null

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))
const tail = text => String(text ?? '').slice(-3000)

function check(name, passed, detail = '') {
  const entry = { name, passed: Boolean(passed), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }
  evidence.checks.push(entry)
  console.log('[proto] ' + (entry.passed ? 'pass' : 'FAIL') + ': ' + name + (entry.detail && !entry.passed ? ' :: ' + entry.detail : ''))
}

function runSync(command, commandArgs, options = {}) {
  return spawnSync(command, commandArgs, { encoding: 'utf8', timeout: 240000, maxBuffer: 64 * 1024 * 1024, ...options })
}

function runChecked(command, commandArgs, options = {}) {
  const result = runSync(command, commandArgs, options)
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(command + ' ' + commandArgs.join(' ') + ' failed: ' + tail(result.stderr || result.stdout))
  return result
}

async function waitFor(description, fn, timeoutMs = 60000, intervalMs = 200) {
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

async function waitPortFree(port, timeoutMs = 15000) {
  await waitFor('port ' + port + ' to be free', async () => !(await portListening(port)), timeoutMs, 100)
}

function prepareProfile() {
  runChecked(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  runChecked(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', 'link:' + REPO_ROOT], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  const packagePath = join(homeDir, 'profiles', PROFILE, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
}

function startDsh() {
  return new Promise(async (resolveStart, rejectStart) => {
    try {
      await waitPortFree(dshPort)
      const outStream = createWriteStream(join(logDir, 'dsh.out.log'))
      const errStream = createWriteStream(join(logDir, 'dsh.err.log'))
      const child = spawn(DSH_BIN, [
        '--profile', PROFILE,
        '--patch', probePatchPath,
        '--no-open',
        '--host', '127.0.0.1',
        '--port', String(dshPort),
      ], {
        env: {
          ...process.env,
          DSH_HOME: homeDir,
          SMN_LOG_FILE: join(logDir, 'plugin.log'),
          SMN_PROTO_WORKDIR: workDir,
          SMN_PROTO_SESSION_FILE: probeSessionFile,
          SCRIPTED_API_KEY: 'scripted-key',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => { stdout += chunk; outStream.write(chunk) })
      child.stderr.on('data', chunk => { stderr += chunk; errStream.write(chunk) })
      const exit = new Promise(resolveExit => {
        child.once('error', error => resolveExit({ error }))
        child.once('close', (code, signal) => resolveExit({ code, signal }))
      })
      const launched = { child, exit, exitInfo: null }
      dsh = launched
      exit.then(info => { launched.exitInfo = info })
      try {
        const token = await waitFor('dsh launch token', async () => {
          if (launched.exitInfo) throw new Error('dsh exited early: ' + tail(stderr || stdout))
          const match = stdout.match(/\?token=([^\s]+)/)
          return match ? decodeURIComponent(match[1]) : null
        }, 180000, 250)
        resolveStart(token)
      } catch (error) {
        rejectStart(error)
      }
    } catch (error) {
      rejectStart(error)
    }
  })
}

async function stopDsh() {
  if (!dsh) return
  const current = dsh
  dsh = null
  if (current.exitInfo) return
  try { current.child.kill('SIGTERM') } catch {}
  const closed = await Promise.race([current.exit.then(() => true), sleep(20000).then(() => false)])
  if (!closed) {
    try { current.child.kill('SIGKILL') } catch {}
    await Promise.race([current.exit, sleep(5000)])
  }
  await waitPortFree(dshPort, 15000).catch(() => {})
}

async function stopModelServer() {
  if (!modelServer) return
  const current = modelServer
  modelServer = null
  try { current.kill('SIGTERM') } catch {}
  await Promise.race([new Promise(resolve => current.once('close', resolve)), sleep(3000)])
}

async function connectOwner(token) {
  let lastError = null
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(origin + '/connect?token=' + encodeURIComponent(token) + '&interactions=none', { redirect: 'manual' })
      if (response.status === 302 || response.status === 303) {
        const values = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
        const cookie = values.map(value => value.split(';')[0]).join('; ')
        if (cookie) return cookie
      }
      lastError = new Error('unexpected connect status ' + response.status)
    } catch (error) {
      lastError = error
    }
    await sleep(250)
  }
  throw lastError ?? new Error('owner connect failed')
}

class OwnerApi {
  constructor(ownerOrigin, cookie) {
    this.origin = ownerOrigin
    this.cookie = cookie
  }

  async request(path, { method = 'GET', body, projectId } = {}) {
    let target = path
    if (typeof projectId === 'string' && projectId.length > 0) {
      target += (target.includes('?') ? '&' : '?') + 'projectId=' + encodeURIComponent(projectId)
    }
    const response = await fetch(this.origin + '/session-matrix-next/api' + target, {
      method,
      headers: { cookie: this.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok || json.ok === false) {
      const error = new Error(json?.error?.message ?? ('HTTP ' + response.status))
      error.status = response.status
      error.code = json?.error?.code ?? null
      throw error
    }
    return json.data
  }

  async command(type, operationId, payload, projectId) {
    let lastError = null
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const boot = await this.request('/core/bootstrap', { projectId })
      try {
        return await this.request('/core/commands', {
          method: 'POST',
          body: { type, operationId, expectedRevision: boot.revision, payload },
          projectId,
        })
      } catch (error) {
        if (error?.code !== 'stale_revision') throw error
        lastError = error
        await sleep(100)
      }
    }
    throw lastError ?? new Error('command failed: ' + type)
  }
}

function attachTracking(page) {
  page.on('pageerror', error => evidence.pageErrors.push(String(error?.message ?? error)))
  page.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })
}

async function dismissDialogs(page) {
  for (let round = 0; round < 5; round += 1) {
    let acted = false
    for (const name of ['关闭', '继续']) {
      const button = page.getByRole('button', { name, exact: true })
      if (await button.count() && await button.first().isVisible().catch(() => false)) {
        await button.first().click().catch(() => {})
        await page.waitForTimeout(400)
        acted = true
        break
      }
    }
    if (acted) continue
    if (await page.locator('[role="dialog"]').count()) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(300)
      continue
    }
    break
  }
}

async function openPluginPage(page, token) {
  await page.goto(origin + '/?token=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(2500)
  await dismissDialogs(page)
  const pluginButton = page.getByRole('button', { name: '会话矩阵 Next', exact: true })
  await pluginButton.waitFor({ state: 'visible', timeout: 30000 })
  await pluginButton.click()
  await page.waitForSelector('.smn-v3-workbench, .smn-wb', { timeout: 30000 })
  await page.waitForTimeout(800)
  await dismissDialogs(page)
}

async function openPluginPanel(page) {
  await page.waitForTimeout(2500)
  await dismissDialogs(page)
  const pluginButton = page.getByRole('button', { name: '会话矩阵 Next', exact: true })
  await pluginButton.waitFor({ state: 'visible', timeout: 30000 })
  await pluginButton.click()
}

async function screenshot(page, name) {
  await page.screenshot({ path: join(shotDir, name), fullPage: true })
  evidence.screenshots.push(name)
}

async function seed(api) {
  for (const seat of [
    { sessionId: 'proto-session-backend-1', label: '后端 1', roles: ['backend'] },
    { sessionId: 'proto-session-backend-2', label: '后端 2', roles: ['backend'] },
    { sessionId: 'proto-session-frontend', label: '前端 1', roles: ['frontend'] },
    { sessionId: 'proto-session-review', label: '审查席', roles: ['review'] },
  ]) {
    await api.command('seat.bind', 'proto-seat-' + seat.sessionId, {
      sessionId: seat.sessionId,
      label: seat.label,
      roles: seat.roles,
      capacity: { maxRuns: 1 },
    })
  }
  const objective = await api.command('objective.create', 'proto-objective', {
    title: 'ERP-12 发布验收',
    brief: '从数据模型迁移到发布门禁：6 个工作项，2 层依赖',
    risk: 'medium',
  })
  const objectiveId = objective.data.objectiveId
  const base = await api.command('workItem.create', 'proto-item-base', {
    objectiveId,
    title: '数据模型迁移',
    brief: '',
    acceptanceCriteria: ['数据模型迁移完成并通过评审'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
  })
  const baseId = base.data.workItemId
  const parallelIds = []
  for (const spec of [
    { id: 'proto-item-api', title: '后端接口适配', role: 'backend' },
    { id: 'proto-item-auth', title: '权限模型迁移', role: 'backend' },
    { id: 'proto-item-ui', title: '前端工作台改版', role: 'frontend' },
    { id: 'proto-item-report', title: '结算报表联调', role: 'backend' },
  ]) {
    const created = await api.command('workItem.create', spec.id, {
      objectiveId,
      title: spec.title,
      brief: '',
      acceptanceCriteria: [spec.title + '完成并通过评审'],
      requiredRole: spec.role,
      requiredCapabilities: [],
      dependencies: [baseId],
      risk: 'medium',
      requiresApproval: false,
    })
    parallelIds.push(created.data.workItemId)
  }
  await api.command('workItem.create', 'proto-item-gate', {
    objectiveId,
    title: '发布到生产',
    brief: '',
    acceptanceCriteria: ['发布到生产并确认版本范围'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: parallelIds,
    risk: 'high',
    requiresApproval: true,
  })
  const objective2 = await api.command('objective.create', 'proto-objective-2', {
    title: '导出与备份复核',
    brief: '第二个目标，用于目标列表',
    risk: 'low',
  })
  await api.command('workItem.create', 'proto-item-export', {
    objectiveId: objective2.data.objectiveId,
    title: '导出与备份清单',
    brief: '',
    acceptanceCriteria: ['导出与备份清单完整'],
    requiredRole: 'member',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  // Bind the coordinator last so the two existing objectives already have
  // work items and do not start unnecessary plan runs in this model-free run.
  await api.command('seat.bind', 'proto-seat-proto-session-coordinator', {
    sessionId: 'proto-session-coordinator',
    label: '协调者',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  const boot = await api.request('/core/bootstrap')
  const seats = Object.values(boot.snapshot.seats ?? {})
  const items = Object.values(boot.snapshot.workItems ?? {})
  const baseItem = boot.snapshot.workItems?.[baseId] ?? null
  const assignedSeat = baseItem?.assigneeSeatId ? boot.snapshot.seats?.[baseItem.assigneeSeatId] : null
  return {
    objectiveId,
    itemCount: items.length,
    seatCount: seats.length,
    assignedSeatLabel: assignedSeat?.label ?? null,
    defaultProjectId: boot.snapshot.project?.id ?? 'project_default',
  }
}

async function seedSecondProject(api) {
  const name = '备份复核'
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath: join(workDir, 'backup-project') },
  })
  const projectId = created.project.id
  await api.command('policy.update', 'proto2-policy', { assignment: { mode: 'auto' } }, projectId)
  await api.command('seat.bind', 'proto2-seat', {
    sessionId: 'proto-session-backup',
    label: '备份席',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  }, projectId)
  await api.command('constraint.create', 'proto2-gate', {
    constraint: {
      type: 'gate',
      title: '备份执行确认',
      description: '备份任务执行前需要 owner 批准。',
      scope: { roles: ['backend'] },
      gateStage: 'execution',
    },
  }, projectId)
  const objective = await api.command('objective.create', 'proto2-objective', {
    title: '备份与恢复复核',
    brief: '第二个项目，用于所有项目聚合验证',
    risk: 'low',
  }, projectId)
  const item = await api.command('workItem.create', 'proto2-item', {
    objectiveId: objective.data.objectiveId,
    title: '备份恢复演练',
    brief: '',
    acceptanceCriteria: ['备份恢复演练通过'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, projectId)
  return { projectId, name, objectiveId: objective.data.objectiveId, itemId: item.data.workItemId, itemTitle: '备份恢复演练' }
}

async function verifyAutomaticRotation(api) {
  const name = '自动轮换验证'
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath: join(workDir, 'auto-rotate-project') },
  })
  const projectId = created.project.id
  await api.command('policy.update', 'proto-auto-policy', {
    assignment: { mode: 'manual' },
    sessions: {
      autoCreateSeats: false,
      rotationMode: 'perWorkItem',
      contextHighWaterPercent: 75,
      allowReplacement: true,
    },
  }, projectId)
  const objective = await api.command('objective.create', 'proto-auto-objective', {
    title: '自动轮换验证目标',
    brief: '验证按工作项自动换新会话',
    risk: 'low',
  }, projectId)
  const seat = await api.command('seat.bind', 'proto-auto-seat', {
    sessionId: 'proto-auto-rotate-old',
    label: '自动轮换席',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  }, projectId)
  const seatId = seat.data.seatId
  const first = await api.command('workItem.create', 'proto-auto-item-a', {
    objectiveId: objective.data.objectiveId,
    title: '自动轮换前置项',
    brief: '',
    acceptanceCriteria: ['用于建立当前会话关联'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, projectId)
  const firstId = first.data.workItemId
  await api.command('workItem.assign', 'proto-auto-assign-a', { id: firstId, seatId }, projectId)
  await api.command('workItem.cancel', 'proto-auto-cancel-a', {
    id: firstId,
    reason: '验证阶段边界',
  }, projectId)
  const second = await api.command('workItem.create', 'proto-auto-item-b', {
    objectiveId: objective.data.objectiveId,
    title: '自动轮换后续项',
    brief: '',
    acceptanceCriteria: ['触发按工作项换新会话'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }, projectId)
  const secondId = second.data.workItemId
  const boot = await api.request('/core/bootstrap', { projectId })
  const rotatedSeat = Object.values(boot.snapshot.seats ?? {}).find(entry => entry.id === seatId)
  const secondItem = boot.snapshot.workItems?.[secondId] ?? null
  return {
    projectId,
    name,
    seatId,
    secondItemId: secondId,
    oldSessionId: 'proto-auto-rotate-old',
    autoEngine: boot.snapshot.autoEngine ?? null,
    seat: rotatedSeat === undefined ? null : {
      sessionId: rotatedSeat.sessionId,
      bindingEpoch: rotatedSeat.bindingEpoch,
      sessionWorkItemId: rotatedSeat.sessionWorkItemId,
      sessionHistory: (rotatedSeat.sessionHistory ?? []).map(entry => ({
        sessionId: entry.sessionId,
        replacedBy: entry.replacedBy,
        reason: entry.reason,
      })),
    },
    secondItem: secondItem === null ? null : { state: secondItem.state, assigneeSeatId: secondItem.assigneeSeatId },
  }
}

async function seedPlanProject(api) {
  const name = '规划验证'
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath: join(workDir, 'plan-project') },
  })
  const projectId = created.project.id
  await api.command('policy.update', 'proto-plan-policy', { assignment: { mode: 'manual' } }, projectId)
  await api.command('seat.bind', 'proto-plan-seat', {
    sessionId: 'proto-session-plan-missing',
    label: '规划协调者',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  }, projectId)
  const title = '自动拆解验证'
  const objective = await api.command('objective.create', 'proto-plan-objective', {
    title,
    brief: '验证规划失败与重试界面',
    risk: 'low',
  }, projectId)
  const planned = objective.data.autoPlanRuns?.[0] ?? null
  if (!planned) throw new Error('规划验证项目没有自动启动计划运行')
  const failedRun = await waitFor('规划验证计划运行因假会话失败', async () => {
    const boot = await api.request('/core/bootstrap', { projectId })
    const run = boot.snapshot.runs?.[planned.planRunId]
    if (!run || run.state !== 'failed') return null
    return run
  }, 60000, 300)
  return {
    projectId,
    objectiveId: objective.data.objectiveId,
    planRunId: planned.planRunId,
    title,
    failedCode: failedRun.error?.code ?? null,
  }
}

async function seedOwnerUiProject(api) {
  const name = '编排编辑验证'
  const ownerDocPath = join(workDir, 'owner-ui-project')
  mkdirSync(ownerDocPath, { recursive: true })
  const ownerDocContent = '# 原型项目规范\n\n编辑前先阅读本文件。\n'
  writeFileSync(join(ownerDocPath, 'AGENTS.md'), ownerDocContent, 'utf8')
  const ownerDocHash = 'sha256:' + createHash('sha256').update(ownerDocContent).digest('hex')
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath: ownerDocPath },
  })
  const projectId = created.project.id
  await api.command('policy.update', 'proto-ui-policy', {
    assignment: { mode: 'manual' },
  }, projectId)
  const title = '角色与依赖编辑验证'
  const objective = await api.command('objective.create', 'proto-ui-objective', {
    title,
    brief: '验证角色目录维护与工作项依赖编辑',
    risk: 'low',
  }, projectId)
  const base = {
    objectiveId: objective.data.objectiveId,
    brief: '',
    acceptanceCriteria: ['编辑后流程事实可重放'],
    requiredRole: null,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }
  const aTitle = '依赖编辑前置'
  const bTitle = '依赖编辑待改'
  const cTitle = '依赖编辑替代'
  const a = await api.command('workItem.create', 'proto-ui-item-a', {
    ...base,
    title: aTitle,
  }, projectId)
  const b = await api.command('workItem.create', 'proto-ui-item-b', {
    ...base,
    title: bTitle,
    dependencies: [a.data.workItemId],
  }, projectId)
  const c = await api.command('workItem.create', 'proto-ui-item-c', {
    ...base,
    title: cTitle,
  }, projectId)
  return {
    projectId,
    name,
    objectiveId: objective.data.objectiveId,
    title,
    itemAId: a.data.workItemId,
    itemBId: b.data.workItemId,
    itemCId: c.data.workItemId,
    itemATitle: aTitle,
    itemBTitle: bTitle,
    itemCTitle: cTitle,
    ownerDocHash,
  }
}

async function seedPaginationProject(api) {
  const name = '分页验证'
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath: join(workDir, 'pagination-project') },
  })
  const projectId = created.project.id
  await api.command('policy.update', 'proto-page-policy', { assignment: { mode: 'manual' } }, projectId)
  for (let batch = 0; batch < 8; batch += 1) {
    const objective = await api.command('objective.create', 'proto-page-objective-' + batch, {
      title: '分页验证目标 ' + (batch + 1),
      brief: '用于全部项目工作项分页验证',
      risk: 'low',
    }, projectId)
    const items = Array.from({ length: 20 }, (_, index) => ({
      key: 'page-' + batch + '-' + index,
      title: '分页工作项 ' + (batch + 1) + '-' + (index + 1),
      brief: '',
      acceptanceCriteria: ['用于全部项目工作项分页验证'],
      requiredRole: null,
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
    }))
    await api.command('plan.submit', 'proto-page-plan-' + batch, {
      objectiveId: objective.data.objectiveId,
      items,
    }, projectId)
  }
  return { projectId, name, itemCount: 160 }
}

async function seedLifecycleProject(api) {
  const name = '生命周期验证'
  const rootPath = join(workDir, 'lifecycle-project', 'nested')
  const created = await api.request('/projects', {
    method: 'POST',
    body: { name, rootPath },
  })
  return {
    projectId: created.project.id,
    name,
    rootPath,
    directoryCreated: created.directoryCreated === true,
    directoryExists: existsSync(rootPath),
  }
}

async function main() {
  evidence = {
    startedAt: new Date().toISOString(),
    checks: [],
    summary: null,
    screenshots: [],
    pageErrors: [],
    consoleErrors: [],
    environment: {},
    stages: {},
  }
  workDir = mkdtempSync(join(tmpdir(), 'smn-proto-'))
  homeDir = join(workDir, 'home')
  logDir = join(workDir, 'logs')
  shotDir = join(workDir, 'shots')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  mkdirSync(shotDir, { recursive: true })
  probePatchPath = join(workDir, 'probe.patch.yml')
  probeSessionFile = join(workDir, 'probe-session.json')
  dshPort = await freePort()
  origin = 'http://127.0.0.1:' + dshPort
  evidence.environment = { node: process.version, dsh: DSH_BIN, profile: PROFILE, source: 'link:' + REPO_ROOT, origin, isolation: 'temporary DSH_HOME; no production profile changes' }
  console.log('[proto] workdir ' + workDir)
  prepareProfile()
  const modelPort = await freePort()
  modelServer = spawn(process.execPath, [join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')], {
    env: {
      ...process.env,
      SMN_M18_MODEL_PORT: String(modelPort),
      SMN_M18_MODEL_LOG_DIR: join(logDir, 'model'),
    },
    stdio: 'ignore',
  })
  await waitFor('scripted model server', async () => portListening(modelPort), 15000, 200)
  writeFileSync(
    probePatchPath,
    `- id: agent-default-model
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
        baseURL: http://127.0.0.1:${modelPort}/v1
        models:
          - id: scripted-model
            name: Scripted Model
            contextWindow: 128000
            maxTokens: 4096
            input: [text]
- insert:
    - id: smn-proto-probe
      name: ${JSON.stringify(PROBE_ENTRY)}
`,
  )
  evidence.environment.scriptedModel = { port: modelPort, provider: 'scripted', model: 'scripted-model', loopback: true }
  const token = await startDsh()
  const cookie = await connectOwner(token)
  const api = new OwnerApi(origin, cookie)
  const seeded = await seed(api)
  evidence.stages.seed = seeded
  check('原型验证数据已写入：目标/工作项/席位', seeded.itemCount === 7 && seeded.seatCount === 5, seeded)
  const secondProject = await seedSecondProject(api)
  const crossProjectSeat = await api.command('seat.create', 'proto2-cross-seat', {
    label: '跨项目真实席位',
    roles: ['qa'],
    capacity: { maxRuns: 1 },
  }, secondProject.projectId)
  evidence.stages.crossProjectSeat = {
    projectId: secondProject.projectId,
    projectName: secondProject.name,
    seatId: crossProjectSeat.data.seatId,
    sessionId: crossProjectSeat.data.sessionId,
  }
  let allProjectsApi = null
  try {
    allProjectsApi = await waitFor('全部项目聚合接口包含两个项目的收件箱', async () => {
      const data = await api.request('/core/workbench-all?inboxLimit=20')
      const projectIds = new Set(data.inbox.map(row => row.projectId))
      if (projectIds.size < 2) throw new Error('only ' + projectIds.size + ' project(s) have open exceptions')
      return data
    }, 30000)
  } catch (error) {
    allProjectsApi = await api.request('/core/workbench-all?inboxLimit=20')
    console.log('[proto] aggregate readiness note: ' + (error?.message ?? error))
  }
  evidence.stages.allProjects = {
    secondProject,
    projects: allProjectsApi.projects.map(project => ({ id: project.id, name: project.name, openExceptions: project.openExceptions, stateCounts: project.stateCounts })),
    inbox: allProjectsApi.inbox.map(row => ({ projectId: row.projectId, projectName: row.projectName, id: row.id, kind: row.kind, title: row.workItem?.title ?? null })),
    totals: allProjectsApi.totals,
  }
  check('全部项目聚合接口返回项目计数与带项目标签的收件箱', allProjectsApi.projects.length >= 2
    && allProjectsApi.inbox.length >= 2
    && new Set(allProjectsApi.inbox.map(row => row.projectId)).size >= 2
    && allProjectsApi.inbox.every(row => typeof row.projectName === 'string' && row.projectName.length > 0), evidence.stages.allProjects)
  const autoRotation = await verifyAutomaticRotation(api)
  evidence.stages.autoRotation = autoRotation
  check('按工作项自动轮换：新工作项触发空闲席位换新会话且不自动分派', autoRotation.seat !== null
    && autoRotation.seat.sessionId !== autoRotation.oldSessionId
    && autoRotation.seat.bindingEpoch === 2
    && autoRotation.seat.sessionWorkItemId === null
    && autoRotation.seat.sessionHistory.length === 1
    && autoRotation.seat.sessionHistory[0].sessionId === autoRotation.oldSessionId
    && autoRotation.seat.sessionHistory[0].reason === 'per_work_item'
    && autoRotation.secondItem?.state === 'ready'
    && (autoRotation.secondItem?.assigneeSeatId ?? null) === null, autoRotation)
  const planProject = await seedPlanProject(api)
  evidence.stages.planProject = planProject
  const ownerUiProject = await seedOwnerUiProject(api)
  evidence.stages.ownerUiProject = ownerUiProject
  const paginationProject = await seedPaginationProject(api)
  evidence.stages.paginationProject = paginationProject
  const lifecycleProject = await seedLifecycleProject(api)
  evidence.stages.lifecycleProject = lifecycleProject
  check('项目创建自动创建项目目录', lifecycleProject.directoryCreated === true
    && lifecycleProject.directoryExists === true
    && existsSync(lifecycleProject.rootPath), {
    rootPath: lifecycleProject.rootPath,
    directoryCreated: lifecycleProject.directoryCreated,
  })
  const firstAggregatePage = await api.request('/core/workbench-all?itemScope=pending&itemLimit=5')
  const secondAggregatePage = await api.request(
    '/core/workbench-all?itemScope=pending&itemLimit=5&itemCursor=' + encodeURIComponent(firstAggregatePage.itemPage.nextCursor),
  )
  const firstPageKeys = firstAggregatePage.items.map(item => item.projectId + ':' + item.id)
  const secondPageKeys = secondAggregatePage.items.map(item => item.projectId + ':' + item.id)
  check('全部项目工作项接口按游标分页且跨项目不重复', firstAggregatePage.itemPage.limit === 5
    && firstAggregatePage.itemPage.returned === 5
    && firstAggregatePage.itemPage.total >= 60
    && firstAggregatePage.itemPage.hasMore === true
    && typeof firstAggregatePage.itemPage.nextCursor === 'string'
    && secondAggregatePage.itemPage.scope === 'pending'
    && secondAggregatePage.itemPage.returned === 5
    && firstAggregatePage.items.every(item => typeof item.projectId === 'string' && typeof item.projectName === 'string')
    && secondAggregatePage.items.every(item => typeof item.projectId === 'string' && typeof item.projectName === 'string')
    && secondPageKeys.every(key => !firstPageKeys.includes(key)), {
    total: firstAggregatePage.itemPage.total,
    returned: firstAggregatePage.itemPage.returned,
    first: firstPageKeys,
    second: secondPageKeys,
  })
  check('全部项目聚合接口返回工作项分页、席位、自动引擎与 Token 预算字段', Array.isArray(firstAggregatePage.seats)
    && firstAggregatePage.seats.some(seat => typeof seat.projectName === 'string' && typeof seat.label === 'string'
      && typeof seat.activeRuns === 'number' && typeof seat.currentWorkItemTitle !== 'undefined')
    && Array.isArray(firstAggregatePage.autoEvents)
    && firstAggregatePage.autoEvents.some(event => typeof event.projectName === 'string'
      && ['workItem.assigned', 'run.reported', 'review.completed'].includes(event.type))
    && typeof firstAggregatePage.itemCounts?.pending === 'number'
    && firstAggregatePage.itemCounts.pending >= 60
    && firstAggregatePage.totals?.budget?.dailyTokens > 0
    && firstAggregatePage.totals?.budget?.tokens >= 0
    && firstAggregatePage.totals?.seatsInExecution >= 0
    && firstAggregatePage.totals?.seatsInReview >= 0, {
    seats: firstAggregatePage.seats.length,
    autoEvents: firstAggregatePage.autoEvents.length,
    itemCounts: firstAggregatePage.itemCounts,
    budget: firstAggregatePage.totals?.budget,
  })
  const autoProjectView = await api.request('/core/bootstrap?view=workbench', {
    projectId: autoRotation.projectId,
  })
  const autoProjectHours = Array.isArray(autoProjectView.autoEngine?.hours) ? autoProjectView.autoEngine.hours : []
  const aggregateEngineHours = Array.isArray(firstAggregatePage.autoEngine?.hours) ? firstAggregatePage.autoEngine.hours : []
  check('自动引擎小时桶持久化并在单项目与全部项目接口返回', autoProjectView.autoEngine?.source === 'persisted'
    && autoProjectView.autoEngine?.retentionHours === 48
    && autoProjectHours.some(hour => typeof hour.hour === 'string'
      && typeof hour.at === 'string'
      && hour.assigned >= 1
      && hour.reported >= 0
      && hour.reviewed >= 0)
    && firstAggregatePage.autoEngine?.source === 'persisted'
    && firstAggregatePage.autoEngine?.retentionHours === 48
    && aggregateEngineHours.some(hour => hour.assigned >= 1)
    && firstAggregatePage.projects.every(project => project.autoEngineSource === 'persisted'), {
    projectAutoEngine: autoProjectView.autoEngine,
    aggregateAutoEngine: firstAggregatePage.autoEngine,
  })
  const boot = await api.request('/core/bootstrap')
  evidence.stages.seededState = {
    objectives: Object.values(boot.snapshot.objectives ?? {}).map(objective => objective.title),
    workItems: Object.values(boot.snapshot.workItems ?? {}).map(item => ({ title: item.title, state: item.state })),
    seats: Object.values(boot.snapshot.seats ?? {}).map(seat => seat.label),
  }
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    attachTracking(page)
    await openPluginPage(page, token)
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })
    await page.waitForSelector('.smn-v3-rail', { timeout: 30000 })
    await page.waitForSelector('.smn-v3-all-project-list', { timeout: 30000 })
    await page.waitForFunction(() => (
      document.querySelectorAll('.smn-v3-card[aria-label="全部项目自动引擎"] .smn-v3-bar-seg').length > 0
    ), null, { timeout: 30000 })
    const projectSelect = page.locator('#smn-project-select')
    const tabs = await page.locator('.smn-tabs .smn-tab').allTextContents()
    check('一级页签为 工作台 / 目标 / 团队 / 设置', JSON.stringify(tabs.map(text => text.trim())) === JSON.stringify(['工作台', '目标', '团队', '设置']), tabs)
    const initialScope = await projectSelect.inputValue()
    const aggregateKpiLabels = await page.locator('.smn-v3-kpi-label').allTextContents()
    const aggregateAutoKpiSub = await page.locator('.smn-v3-kpi')
      .filter({ hasText: '今日自动动作' })
      .first()
      .locator('.smn-v3-kpi-sub')
      .textContent()
    const aggregateAutoBars = await page.locator('.smn-v3-card[aria-label="全部项目自动引擎"] .smn-v3-bar-seg').count()
    check('工作台默认范围为全部项目并显示聚合 KPI、自动引擎、席位与预算', initialScope === '__all__'
      && await page.locator('.smn-v3-all-project-list').count() === 1
      && aggregateKpiLabels.some(text => text.includes('今日自动动作'))
      && aggregateKpiLabels.some(text => text.includes('Token 预算'))
      && await page.locator('.smn-v3-card[aria-label="全部项目自动引擎"]').count() === 1
      && await page.locator('.smn-v3-card[aria-label="全部项目在线席位"]').count() === 1
      && (aggregateAutoKpiSub ?? '').includes('评审')
      && aggregateAutoBars > 0, {
      initialScope,
      aggregateKpiLabels,
      aggregateAutoKpiSub,
      aggregateAutoBars,
    })
    await page.getByRole('tab', { name: /待安排/ }).click()
    await page.waitForFunction(() => (
      document.querySelectorAll('.smn-v3-work-list .smn-wb-item').length === 50
    ), null, { timeout: 30000 })
    const initialAggregateItems = await page.locator('.smn-v3-work-list .smn-wb-item').count()
    const aggregateItemTags = await page.locator('.smn-v3-work-list .smn-v3-all-project-tag').allTextContents()
    const loadMoreButton = page.locator('.smn-wb-more button').filter({ hasText: '加载更多工作项' })
    check('全部项目工作项支持状态页签、项目标签与分页', initialAggregateItems === 50
      && aggregateItemTags.length === 50
      && await loadMoreButton.count() === 1, {
      initialAggregateItems,
      tags: aggregateItemTags.length,
    })
    await loadMoreButton.click()
    await page.waitForFunction(() => (
      document.querySelectorAll('.smn-v3-work-list .smn-wb-item').length === 100
      && !document.querySelector('.smn-virtual-list')
    ), null, { timeout: 30000 })
    const aggregateAfterMore = await page.locator('.smn-v3-work-list .smn-wb-item').count()
    const virtualBeforeThreshold = await page.locator('.smn-virtual-list').count()
    check('全部项目工作项“加载更多”追加下一页且未超过阈值时不虚拟化', aggregateAfterMore === 100
      && virtualBeforeThreshold === 0, { aggregateAfterMore, virtualBeforeThreshold })
    await loadMoreButton.click()
    await page.waitForFunction(() => {
      const container = document.querySelector('.smn-virtual-list[data-virtualized="true"]')
      return container !== null && Number(container.getAttribute('data-total')) >= 150
    }, null, { timeout: 30000 })
    const virtualBefore = await page.evaluate(() => {
      const container = document.querySelector('.smn-virtual-list')
      const rendered = Array.from(container.querySelectorAll('.smn-wb-item')).map(el => el.getAttribute('data-work-item-id'))
      return {
        total: Number(container.getAttribute('data-total')),
        renderedCount: rendered.length,
        declaredRendered: Number(container.getAttribute('data-rendered')),
        rowHeight: Number(container.getAttribute('data-row-height')),
        viewportHeight: container.clientHeight,
        firstKey: rendered[0] ?? null,
        lastKey: rendered[rendered.length - 1] ?? null,
      }
    })
    check('全部项目工作项超过 100 项后启用虚拟滚动', virtualBefore.total >= 150
      && virtualBefore.renderedCount < virtualBefore.total
      && virtualBefore.renderedCount === virtualBefore.declaredRendered
      && virtualBefore.renderedCount <= 50
      && virtualBefore.viewportHeight === 480
      && virtualBefore.rowHeight === 96, virtualBefore)
    await page.evaluate(() => {
      const container = document.querySelector('.smn-virtual-list')
      container.scrollTop = container.scrollHeight
    })
    await page.waitForFunction(previousKey => {
      const container = document.querySelector('.smn-virtual-list')
      const first = container?.querySelector('.smn-wb-item')?.getAttribute('data-work-item-id')
      return Boolean(first) && first !== previousKey
    }, virtualBefore.firstKey, { timeout: 30000 })
    const virtualAfter = await page.evaluate(() => {
      const container = document.querySelector('.smn-virtual-list')
      const rendered = Array.from(container.querySelectorAll('.smn-wb-item')).map(el => el.getAttribute('data-work-item-id'))
      return {
        total: Number(container.getAttribute('data-total')),
        renderedCount: rendered.length,
        firstKey: rendered[0] ?? null,
        lastKey: rendered[rendered.length - 1] ?? null,
      }
    })
    check('虚拟滚动后仅更新渲染窗口', virtualAfter.firstKey !== virtualBefore.firstKey
      && virtualAfter.lastKey !== virtualBefore.lastKey
      && virtualAfter.renderedCount === virtualBefore.renderedCount
      && virtualAfter.renderedCount < virtualAfter.total, {
      beforeFirst: virtualBefore.firstKey,
      afterFirst: virtualAfter.firstKey,
      renderedCount: virtualAfter.renderedCount,
    })
    for (const tabName of ['目标', '团队', '设置']) {
      await page.getByRole('tab', { name: tabName, exact: true }).click()
      await page.waitForFunction(() => (
        document.querySelector('#smn-project-select')?.value !== '__all__'
        && document.querySelectorAll('#smn-project-select option[value="__all__"]').length === 0
      ), null, { timeout: 30000 })
    }
    await page.getByRole('tab', { name: '工作台', exact: true }).click()
    await page.waitForFunction(expected => (
      document.querySelector('#smn-project-select')?.value === expected
      && !document.querySelector('.smn-v3-all-project-list')
      && document.querySelectorAll('.smn-v3-work-list .smn-wb-item').length > 0
    ), seeded.defaultProjectId, { timeout: 30000 })
    check('目标/团队/设置强制使用单项目并退出全部项目范围', await projectSelect.inputValue() === seeded.defaultProjectId)
    await projectSelect.selectOption(seeded.defaultProjectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, seeded.defaultProjectId, { timeout: 30000 })
    await page.waitForFunction(() => (
      !document.querySelector('.smn-v3-all-project-list')
      && document.querySelectorAll('.smn-v3-work-list .smn-wb-item').length > 0
    ), null, { timeout: 30000 })
    const kpiCount = await page.locator('.smn-v3-kpi').count()
    check('工作台显示 v3 的 KPI 行、收件箱、工作项与右侧数据列', kpiCount >= 6
      && await page.locator('.smn-v3-rail').count() === 1
      && await page.locator('.smn-v3-work-tabs').count() === 1
      && await page.locator('.smn-wb-inbox').count() === 1, { kpiCount })
    await screenshot(page, 'proto-workbench-desktop.png')

    await page.locator('.smn-wb-item-title.smn-link').first().click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    await page.waitForSelector('.smn-v3-item-page .smn-v3-meta-grid', { timeout: 30000 })
    check('工作台工作项进入独立详情页并显示信息/运行/事件', await page.locator('.smn-v3-item-page .smn-v3-meta-row').count() >= 2
      && await page.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).count() === 1)
    await screenshot(page, 'proto-item-detail-desktop.png')
    await page.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).click()
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })

    const inboxItems = page.locator('.smn-wb-inbox-item')
    if (await inboxItems.count() > 0) {
      await page.locator('.smn-wb-inbox-item button').filter({ hasText: '处理' }).first().click()
      await page.waitForSelector('.smn-inbox-drawer', { timeout: 30000 })
      check('收件箱“处理”打开处理抽屉并显示决策与关联对象', await page.locator('.smn-inbox-drawer').isVisible()
        && await page.locator('.smn-inbox-drawer .smn-v3-drawer-section').count() >= 3
        && await page.locator('.smn-inbox-drawer .smn-v3-drawer-section button').count() >= 1)
      await screenshot(page, 'proto-inbox-drawer-desktop.png')
      await page.locator('.smn-inbox-drawer .smn-v3-drawer-head button').click()
      await page.locator('.smn-wb-inbox-item button').filter({ hasText: '稍后' }).first().click()
      const hiddenAfterLater = await page.locator('.smn-wb-inbox-item').count() === 0
      await page.locator('.smn-v3-work-toolbar button').filter({ hasText: '刷新' }).click()
      await page.waitForSelector('.smn-wb-inbox-item', { timeout: 30000 })
      check('收件箱“稍后”本地隐藏，刷新后重新出现', hiddenAfterLater && await page.locator('.smn-wb-inbox-item').count() > 0)
    }

    await projectSelect.selectOption('__all__')
    await page.waitForSelector('.smn-v3-all-project-list', { timeout: 30000 })
    await page.getByRole('tab', { name: /进行中/ }).click()
    await page.waitForFunction(() => (
      document.querySelector('.smn-v3-work-tab[aria-selected="true"]')?.textContent?.includes('进行中')
      && document.querySelectorAll('.smn-v3-work-list .smn-wb-item').length > 0
    ), null, { timeout: 30000 })
    await page.waitForFunction(() => (
      document.querySelectorAll('.smn-wb-inbox-item .smn-v3-all-project-tag').length >= 2
    ), null, { timeout: 30000 })
    const aggregateRows = await page.locator('.smn-v3-all-project-row').count()
    const aggregateTags = await page.locator('.smn-wb-inbox-item .smn-v3-all-project-tag').allTextContents()
    check('工作台可切换全部项目，显示聚合 KPI、项目状态与带项目标签的收件箱', await page.locator('.smn-v3-kpi').count() >= 6
      && aggregateRows >= 2
      && new Set(aggregateTags.map(text => text.trim())).size >= 2, { aggregateRows, aggregateTags })
    await screenshot(page, 'proto-all-projects-desktop.png')

    const allInboxBefore = await page.locator('.smn-wb-inbox-item').count()
    await page.locator('.smn-wb-inbox-item button').filter({ hasText: '稍后' }).first().click()
    const allInboxAfterLater = await page.locator('.smn-wb-inbox-item').count()
    await page.locator('.smn-wb-inbox .smn-wb-inbox-actions button').filter({ hasText: '刷新' }).click()
    await page.waitForFunction(count => document.querySelectorAll('.smn-wb-inbox-item').length >= count, allInboxBefore, { timeout: 30000 })
    check('全部项目收件箱“稍后”本地隐藏，刷新后重新出现', allInboxAfterLater === allInboxBefore - 1
      && await page.locator('.smn-wb-inbox-item').count() >= allInboxBefore)

    const secondRow = page.locator('.smn-wb-inbox-item').filter({ hasText: secondProject.name }).first()
    await secondRow.getByRole('button', { name: /处理/ }).click()
    await page.waitForSelector('.smn-inbox-drawer', { timeout: 30000 })
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, secondProject.projectId, { timeout: 30000 })
    check('全部项目处理进入对应项目的收件箱抽屉', await page.locator('.smn-inbox-drawer').isVisible()
      && await page.locator('.smn-inbox-drawer').getByText(secondProject.itemTitle, { exact: false }).count() >= 1, { projectId: secondProject.projectId })
    await screenshot(page, 'proto-all-projects-processing.png')
    await page.locator('.smn-inbox-drawer .smn-v3-drawer-head button').click()
    await page.waitForSelector('.smn-inbox-drawer', { state: 'detached', timeout: 30000 })
    const secondWorkTitle = page.locator('.smn-wb-item-title').filter({ hasText: secondProject.itemTitle }).first()
    await secondWorkTitle.waitFor({ state: 'visible', timeout: 30000 })
    await secondWorkTitle.click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    await page.waitForSelector('[data-detail-decision]', { timeout: 30000 })
    check('工作项详情直接展示开放异常与决策动作', await page.locator('[data-detail-decision] .smn-v3-decision-row').count() >= 1
      && await page.locator('[data-detail-decision]').getByRole('button', { name: '批准', exact: true }).count() === 1
      && await page.locator('[data-detail-decision]').getByRole('button', { name: '拒绝', exact: true }).count() === 1)
    await screenshot(page, 'proto-item-decision-desktop.png')
    await page.locator('[data-detail-decision]').getByRole('button', { name: '拒绝', exact: true }).click()
    await page.locator('[data-detail-decision]').getByRole('button', { name: '确认拒绝', exact: true }).click()
    await page.waitForFunction(() => (
      document.querySelector('[data-detail-exception="gate_rejected"]')
      && document.querySelector('.smn-v3-item-page .smn-notice')?.textContent?.includes('已处理：人工门禁 → 拒绝')
    ), null, { timeout: 30000 })
    check('详情页拒绝决策二次确认后刷新状态', await page.locator('.smn-v3-item-page .smn-notice').getByText('已处理：人工门禁 → 拒绝', { exact: false }).count() >= 1
      && await page.locator('[data-detail-decision] [data-detail-exception="gate_rejected"]').getByRole('button', { name: '重试', exact: true }).count() === 1
      && await page.locator('[data-detail-decision] [data-detail-exception="gate_rejected"]').getByRole('button', { name: '取消工作项', exact: true }).count() === 1)
    await page.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).click()
    await page.waitForSelector('.smn-v3-work-tabs', { timeout: 30000 })

    await projectSelect.selectOption(lifecycleProject.projectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, lifecycleProject.projectId, { timeout: 30000 })
    await page.waitForSelector('.smn-v3-work-tabs', { timeout: 30000 })
    await page.getByRole('button', { name: '管理项目', exact: true }).click()
    await page.waitForSelector('.smn-project-manage', { timeout: 30000 })
    const renameInput = page.locator('.smn-project-manage input[aria-label="重命名项目"]')
    const renameInitial = await renameInput.inputValue()
    check('单项目头部提供管理项目入口并预填当前名称', renameInitial === lifecycleProject.name, { renameInitial })
    await renameInput.fill('生命周期已重命名')
    await page.locator('.smn-project-manage').getByRole('button', { name: '保存名称', exact: true }).click()
    await page.waitForFunction(name => {
      const select = document.querySelector('#smn-project-select')
      const option = select ? Array.from(select.options).find(item => item.value === select.value) : null
      return option?.textContent === name
        && !document.querySelector('.smn-project-manage')
        && document.querySelector('.smn-notice')?.textContent?.includes('项目已重命名')
    }, '生命周期已重命名', { timeout: 30000 })
    const renamedBoot = await api.request('/core/bootstrap', { projectId: lifecycleProject.projectId })
    const renamedOptions = (await page.locator('#smn-project-select option').allTextContents()).map(text => text.trim())
    check('项目重命名更新选择器与项目数据且不改变项目 ID', renamedBoot.snapshot.project.name === '生命周期已重命名'
      && renamedBoot.snapshot.project.id === lifecycleProject.projectId
      && renamedOptions.includes('生命周期已重命名'), { renamedOptions })

    await page.getByRole('button', { name: '管理项目', exact: true }).click()
    await page.waitForSelector('.smn-project-manage', { timeout: 30000 })
    await page.locator('.smn-project-manage').getByRole('button', { name: '删除项目', exact: true }).click()
    const deleteHint = await page.locator('.smn-project-manage .smn-project-manage-hint').innerText()
    const confirmDeleteButton = page.locator('.smn-project-manage').getByRole('button', { name: '确认删除', exact: true })
    check('删除项目需要内联二次确认并说明影响范围', deleteHint.includes('不会删除项目目录或 DSH 会话')
      && await confirmDeleteButton.count() === 1, { deleteHint })
    await confirmDeleteButton.click()
    await page.waitForFunction(expected => {
      const select = document.querySelector('#smn-project-select')
      if (!select || select.value !== expected.defaultId) return false
      if (document.querySelector('.smn-project-manage')) return false
      if (Array.from(select.options).some(option => option.value === expected.removedId)) return false
      return document.querySelector('.smn-notice')?.textContent?.includes('项目已删除')
    }, { defaultId: seeded.defaultProjectId, removedId: lifecycleProject.projectId }, { timeout: 30000 })
    const projectsAfterDelete = (await api.request('/projects')).projects
    const optionValuesAfterDelete = (await page.locator('#smn-project-select option').evaluateAll(options => options.map(option => option.value)))
      .filter(value => value !== '__all__')
    check('删除项目后选择器移除该项目并回退到默认项目，目录保留', projectsAfterDelete.every(project => project.id !== lifecycleProject.projectId)
      && optionValuesAfterDelete.includes(lifecycleProject.projectId) === false
      && optionValuesAfterDelete.length === projectsAfterDelete.length
      && await projectSelect.inputValue() === seeded.defaultProjectId
      && existsSync(lifecycleProject.rootPath), {
      projectCount: projectsAfterDelete.length,
      optionValuesAfterDelete,
      directoryExists: existsSync(lifecycleProject.rootPath),
    })
    await projectSelect.selectOption(seeded.defaultProjectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, seeded.defaultProjectId, { timeout: 30000 })
    await page.waitForSelector('.smn-v3-work-tabs', { timeout: 30000 })

    await page.getByRole('tab', { name: '目标', exact: true }).click()
    await page.waitForSelector('.smn-v3-goal-list', { timeout: 30000 })
    await page.locator('.smn-v3-goal-row-title').filter({ hasText: 'ERP-12 发布验收' }).first().click()
    await page.waitForSelector('.smn-v3-flow', { timeout: 30000 })
    await page.waitForTimeout(800)
    const flowNodes = await page.locator('.smn-v3-flow-node').count()
    check('目标流程显示根目标与工作项节点，统计与成员卡可见', flowNodes >= 3
      && await page.locator('.smn-v3-stat').count() === 6
      && await page.locator('.smn-v3-member-card').count() >= 3, { flowNodes })
    await screenshot(page, 'proto-target-flow-desktop.png')
    check('目标流程提供缩放、重置与拖拽平移提示', await page.locator('.smn-v3-flow-controls button').count() === 3
      && await page.locator('.smn-v3-flow-viewport').count() === 1
      && await page.locator('.smn-v3-flow-viewport').getAttribute('aria-label') === '目标流程画布'
      && (await page.locator('.smn-v3-flow-gesture').innerText()).includes('拖动空白处平移画布'))
    const gateNode = page.locator('.smn-v3-flow-node').filter({ hasText: '发布到生产' }).first()
    await gateNode.hover()
    await page.waitForFunction(() => (
      document.querySelector('.smn-v3-flow')?.classList.contains('has-focus')
      && document.querySelectorAll('.smn-v3-flow-node.is-path').length >= 4
      && document.querySelectorAll('.smn-v3-flow-svg path.is-path').length >= 4
    ), null, { timeout: 30000 })
    const highlightNodes = await page.locator('.smn-v3-flow-node.is-path').count()
    const highlightEdges = await page.locator('.smn-v3-flow-svg path.is-path').count()
    check('节点悬停高亮其依赖路径', highlightNodes >= 4 && highlightEdges >= 4, { highlightNodes, highlightEdges })
    await screenshot(page, 'proto-target-flow-highlight.png')
    await page.mouse.move(5, 5)
    await page.getByRole('button', { name: '放大流程', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.smn-v3-flow')?.getAttribute('data-flow-zoom') === '1.1', null, { timeout: 30000 })
    const viewportBox = await page.locator('.smn-v3-flow-viewport').boundingBox()
    await page.mouse.move(viewportBox.x + 10, viewportBox.y + viewportBox.height - 10)
    await page.mouse.down()
    await page.mouse.move(viewportBox.x + 50, viewportBox.y + viewportBox.height - 30, { steps: 6 })
    await page.mouse.up()
    await page.waitForFunction(() => {
      const pan = document.querySelector('.smn-v3-flow')?.getAttribute('data-flow-pan') ?? ''
      return pan !== '0,0' && pan.length > 0
    }, null, { timeout: 30000 })
    const zoomedPan = await page.locator('.smn-v3-flow').evaluate(node => ({
      zoom: node.getAttribute('data-flow-zoom'),
      pan: node.getAttribute('data-flow-pan'),
    }))
    check('目标流程支持缩放与拖拽平移', zoomedPan.zoom === '1.1' && zoomedPan.pan !== '0,0', zoomedPan)

    await page.getByRole('button', { name: '任务树', exact: true }).click()
    await page.waitForSelector('.smn-v3-tree', { timeout: 30000 })
    check('目标页可切换到任务树视图', await page.locator('.smn-v3-tree-row').count() >= 2)
    await screenshot(page, 'proto-target-tree-desktop.png')
    await page.locator('.smn-v3-tree-title.smn-link').first().click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    await page.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).click()
    await page.waitForSelector('.smn-v3-tree', { timeout: 30000 })
    check('从任务树打开详情返回后保留任务树视图', await page.locator('.smn-v3-tree-row').count() >= 2)
    await page.getByRole('button', { name: '流程', exact: true }).click()
    await page.waitForSelector('.smn-v3-flow', { timeout: 30000 })
    const restoredPan = await page.locator('.smn-v3-flow').evaluate(node => ({
      zoom: node.getAttribute('data-flow-zoom'),
      pan: node.getAttribute('data-flow-pan'),
    }))
    check('详情返回后保留流程缩放与平移状态', restoredPan.zoom === zoomedPan.zoom && restoredPan.pan === zoomedPan.pan, { zoomedPan, restoredPan })

    await page.locator('.smn-v3-flow-node[aria-label^="查看工作项"]').first().click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    check('目标流程节点打开独立工作项详情页', await page.locator('.smn-v3-item-page .smn-v3-meta-grid').count() === 1)
    await page.waitForFunction(() => window.location.hash.startsWith('#smn-matrix?') && window.location.hash.includes('item='), null, { timeout: 30000 })
    const detailHash = await page.evaluate(() => window.location.hash)
    const linkedItemId = await page.locator('.smn-v3-item-page').getAttribute('data-work-item-id')
    const detailParams = new URLSearchParams(detailHash.slice('#smn-matrix?'.length))
    check('工作项详情写入可分享深链', detailParams.get('tab') === 'goals'
      && detailParams.get('project') === seeded.defaultProjectId
      && detailParams.get('objective') === seeded.objectiveId
      && detailParams.get('view') === 'flow'
      && detailParams.get('item') === linkedItemId, { detailHash, linkedItemId })
    const deepContext = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      storageState: await page.context().storageState(),
    })
    const deepPage = await deepContext.newPage()
    try {
      await deepPage.goto(page.url(), { waitUntil: 'domcontentloaded', timeout: 60000 })
      await openPluginPanel(deepPage)
      await deepPage.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
      const restoredItemId = await deepPage.locator('.smn-v3-item-page').getAttribute('data-work-item-id')
      await screenshot(deepPage, 'proto-item-deep-link.png')
      await deepPage.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).click()
      await deepPage.waitForSelector('.smn-v3-flow', { timeout: 30000 })
      check('新页面通过深链恢复详情并在返回后回到目标流程', restoredItemId === linkedItemId
        && await deepPage.locator('.smn-v3-target-title').innerText() === 'ERP-12 发布验收'
        && await deepPage.locator('.smn-v3-flow-node').count() >= 3, { restoredItemId, linkedItemId })
    } finally {
      await deepContext.close()
    }
    await page.locator('.smn-v3-item-page').getByRole('button', { name: '返回上一页', exact: true }).click()
    await page.waitForSelector('.smn-v3-flow', { timeout: 30000 })
    const memberCards = page.locator('.smn-v3-member-card')
    if (await memberCards.count() > 0) {
      const targetCard = seeded.assignedSeatLabel
        ? memberCards.filter({ hasText: seeded.assignedSeatLabel }).first()
        : memberCards.first()
      await targetCard.click()
      await page.waitForSelector('.smn-v3-drawer', { timeout: 30000 })
      check('成员卡打开成员工作抽屉并列出该成员工作项', await page.locator('.smn-v3-drawer-section').count() === 4
        && await page.locator('.smn-v3-drawer-item').count() > 0)
      await screenshot(page, 'proto-member-drawer-desktop.png')
      await page.locator('.smn-v3-drawer-foot .smn-btn').last().click()
    }
    await page.getByRole('tab', { name: '团队', exact: true }).click()
    await page.waitForSelector('.smn-v3-team-page', { timeout: 30000 })
    check('团队页显示席位列表、选择会话与绑定表单', await page.locator('.smn-v3-team-row').count() === 5
      && await page.getByRole('button', { name: '选择会话', exact: true }).count() === 1
      && await page.getByRole('button', { name: '绑定席位', exact: true }).count() === 1)
    await screenshot(page, 'proto-team-desktop.png')
    await page.getByRole('button', { name: '选择会话', exact: true }).click()
    await page.waitForSelector('.smn-team-drawer', { timeout: 30000 })
    check('选择会话打开会话抽屉并显示搜索', await page.locator('.smn-team-drawer').isVisible()
      && await page.locator('.smn-team-drawer input[type="search"]').count() === 1)
    const otherProjectItem = page.locator('.smn-v3-drawer-item')
      .filter({ hasText: '已绑定到其他项目：' + secondProject.name }).first()
    await otherProjectItem.waitFor({ state: 'visible', timeout: 30000 })
    check('会话选择器标出并禁用已绑定到其他项目的会话', await otherProjectItem.isDisabled()
      && (await otherProjectItem.innerText()).includes('其他项目'), {
      projectName: secondProject.name,
      sessionId: evidence.stages.crossProjectSeat.sessionId,
    })
    await screenshot(page, 'proto-team-session-picker.png')
    await page.locator('.smn-team-drawer .smn-v3-drawer-head button').click()
    await page.locator('.smn-v3-team-row').first().click()
    await page.waitForSelector('.smn-team-drawer', { timeout: 30000 })
    const editSeatRoleValue = await page.locator('.smn-team-drawer').getByLabel('编辑席位角色').inputValue()
    check('席位行打开席位详情抽屉并可编辑角色/容量', await page.locator('.smn-team-drawer').getByText('完整会话 ID').count() === 1
      && await page.locator('.smn-team-drawer').getByLabel('编辑席位角色').count() === 1
      && await page.locator('.smn-team-drawer').getByRole('button', { name: '保存席位', exact: true }).count() === 1
      && ['后端', '前端', '测试', '评审', '协调者', '成员'].some(label => editSeatRoleValue.includes(label))
      && !/(backend|frontend|qa|review|coordinator|member)/.test(editSeatRoleValue), { editSeatRoleValue })
    await screenshot(page, 'proto-team-seat-detail.png')
    await page.locator('.smn-team-drawer .smn-v3-drawer-head button').click()
    await page.locator('.smn-v3-team-page').getByRole('button', { name: '新建会话', exact: true }).click()
    await page.waitForSelector('.smn-team-drawer', { timeout: 30000 })
    const createSeatRoleDefault = await page.locator('.smn-team-drawer').getByLabel('新会话席位角色').inputValue()
    check('新建会话抽屉显示创建并绑定表单', await page.locator('.smn-team-drawer')
      .getByRole('button', { name: '创建并绑定', exact: true }).count() === 1
      && await page.locator('.smn-team-drawer').getByLabel('新会话标题').count() === 1
      && await page.locator('.smn-team-drawer').getByLabel('新会话 DSH 预设').count() === 1
      && createSeatRoleDefault === '成员', { createSeatRoleDefault })
    await page.locator('.smn-team-drawer').getByLabel('新会话席位名称').fill('新建会话席')
    await page.locator('.smn-team-drawer').getByLabel('新会话席位角色').fill('测试')
    await page.locator('.smn-team-drawer').getByLabel('新会话标题').fill('原型新建会话')
    await screenshot(page, 'proto-team-create-session.png')
    await page.locator('.smn-team-drawer').getByRole('button', { name: '创建并绑定', exact: true }).click()
    const createdSeat = await waitFor('新建会话并绑定席位', async () => {
      const currentBoot = await api.request('/core/bootstrap')
      const seat = Object.values(currentBoot.snapshot.seats ?? {})
        .find(entry => entry.label === '新建会话席' && entry.state === 'bound')
      if (seat === undefined) return null
      const currentSessions = await api.request('/core/sessions')
      const session = currentSessions.items.find(item => item.sessionId === seat.sessionId)
      if (!session || session.archived) return null
      return { seat, session }
    }, 30000, 300)
    await page.waitForFunction(() => document.querySelector('.smn-team-drawer') === null, null, { timeout: 30000 })
    await page.waitForFunction(label => (
      Array.from(document.querySelectorAll('.smn-v3-team-row .smn-v3-team-row-title'))
        .some(node => node.textContent === label)
    ), '新建会话席', { timeout: 30000 })
    check('团队页可新建普通 DSH 会话并立即绑定为席位', createdSeat.seat.state === 'bound'
      && createdSeat.seat.roles.includes('qa')
      && createdSeat.session.matrixBinding?.status === 'bound'
      && createdSeat.session.matrixBinding?.seatId === createdSeat.seat.id
      && createdSeat.session.archived === false
      && createdSeat.session.projections?.values?.title === '原型新建会话', {
      seatId: createdSeat.seat.id,
      sessionId: createdSeat.seat.sessionId,
      title: createdSeat.session.projections?.values?.title ?? null,
    })
    await page.locator('.smn-v3-team-row').filter({ hasText: '新建会话席' }).first().click()
    await page.waitForSelector('.smn-team-drawer', { timeout: 30000 })
    check('席位详情显示新建会话标题', await waitFor('新建会话标题显示在席位详情', async () => (
      await page.locator('.smn-team-drawer').innerText()
    ).includes('原型新建会话'), 30000, 200) === true)
    const unbindButton = page.locator('.smn-team-drawer').getByRole('button', { name: '解绑席位', exact: true })
    check('新建席位详情提供解绑入口', await unbindButton.count() === 1 && !(await unbindButton.isDisabled()))
    await unbindButton.click()
    await page.waitForFunction(() => (
      document.querySelector('.smn-team-drawer')?.textContent?.includes('确认解绑')
    ), null, { timeout: 30000 })
    await screenshot(page, 'proto-team-unbind-confirm.png')
    await page.locator('.smn-team-drawer').getByRole('button', { name: '确认解绑', exact: true }).click()
    const unboundSeat = await waitFor('席位解绑并保留记录', async () => {
      const currentBoot = await api.request('/core/bootstrap')
      const seat = currentBoot.snapshot.seats?.[createdSeat.seat.id]
      if (!seat || seat.state !== 'removed') return null
      const currentSessions = await api.request('/core/sessions')
      const session = currentSessions.items.find(item => item.sessionId === createdSeat.seat.sessionId)
      return { seat, session: session ?? null }
    }, 30000, 300)
    await page.waitForFunction(() => document.querySelector('.smn-team-drawer') === null, null, { timeout: 30000 })
    const teamRowsAfterUnbind = await page.locator('.smn-v3-team-row').allTextContents()
    check('解绑保留席位与会话记录并注销活动绑定', unboundSeat.seat.bindingEpoch === 2
      && typeof unboundSeat.seat.unboundAt === 'string'
      && unboundSeat.session !== null
      && unboundSeat.session.archived === false
      && (unboundSeat.session.matrixBinding ?? null) === null
      && !teamRowsAfterUnbind.some(text => text.includes('新建会话席')), {
      seat: unboundSeat.seat,
      session: unboundSeat.session,
    })
    const bootBeforeRotate = await api.request('/core/bootstrap')
    const activeRunSeatIds = new Set(
      Object.values(bootBeforeRotate.snapshot.runs ?? {})
        .filter(run => ['queued', 'dispatching', 'delivered', 'active', 'reported'].includes(run.state))
        .map(run => run.seatId),
    )
    const idleSeat = Object.values(bootBeforeRotate.snapshot.seats ?? {})
      .find(seat => seat.state === 'bound' && !activeRunSeatIds.has(seat.id))
    await page.locator('.smn-v3-team-row').filter({ hasText: idleSeat.label }).first().click()
    await page.waitForSelector('.smn-team-drawer', { timeout: 30000 })
    await page.locator('.smn-team-drawer').getByRole('button', { name: '换新会话继续', exact: true }).click()
    await page.locator('.smn-team-drawer').getByRole('button', { name: '确认换新会话', exact: true }).click()
    const rotatedSeat = await waitFor('idle seat session rotation', async () => {
      const boot = await api.request('/core/bootstrap')
      const seat = Object.values(boot.snapshot.seats ?? {}).find(entry => entry.id === idleSeat.id)
      if (!seat || seat.sessionId === idleSeat.sessionId) return null
      return seat
    }, 30000, 300)
    await page.waitForFunction(() => document.querySelector('.smn-team-drawer')?.textContent?.includes('历史会话'), null, { timeout: 30000 })
    const rotatedDrawerText = await page.locator('.smn-team-drawer').innerText()
    check('空闲席位可换新会话继续，旧会话进入审计历史', rotatedSeat.sessionId !== idleSeat.sessionId
      && rotatedSeat.bindingEpoch === 2
      && rotatedSeat.sessionHistory?.length === 1
      && rotatedSeat.sessionHistory[0].sessionId === idleSeat.sessionId
      && rotatedSeat.sessionHistory[0].handoff?.constraintsVersion !== undefined
      && rotatedDrawerText.includes('绑定纪元 2')
      && rotatedDrawerText.includes('历史会话'), { seatId: idleSeat.id, oldSessionId: idleSeat.sessionId, newSessionId: rotatedSeat.sessionId })
    await screenshot(page, 'proto-team-rotate-session.png')
    await page.locator('.smn-team-drawer .smn-v3-drawer-head button').click()
    await projectSelect.selectOption(ownerUiProject.projectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, ownerUiProject.projectId, { timeout: 30000 })
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.locator('.smn-settings-nav-item').filter({ hasText: '策略与自动化' }).click()
    await page.waitForSelector('.smn-policy', { timeout: 30000 })
    const sessionPolicyUi = await page.evaluate(() => ({
      autoCreate: Boolean(document.querySelector('input[aria-label="允许自动新增成员席位"]')),
      allowReplacement: Boolean(document.querySelector('input[aria-label="允许为已有席位创建替代会话"]')),
      rotation: document.querySelector('select[aria-label="会话轮换策略"]')?.value ?? '',
      rotationOptions: Array.from(document.querySelectorAll('select[aria-label="会话轮换策略"] option'))
        .map(option => option.value + ':' + String(option.disabled)),
      highWater: document.querySelector('input[aria-label="上下文高水位"]')?.value ?? '',
    }))
    check('策略页显示会话与成员策略字段', sessionPolicyUi.autoCreate
      && sessionPolicyUi.allowReplacement
      && sessionPolicyUi.rotation === 'manual'
      && sessionPolicyUi.rotationOptions.includes('perWorkItem:false')
      && sessionPolicyUi.rotationOptions.includes('perPhase:false')
      && sessionPolicyUi.highWater === '75', sessionPolicyUi)
    await page.locator('.smn-settings-nav-item').filter({ hasText: '项目规约' }).click()
    await page.getByRole('button', { name: '新增约束', exact: true }).click()
    await page.waitForSelector('.smn-constraint-drawer-form:not([hidden])', { timeout: 30000 })
    const constraintDrawer = page.locator('.smn-constraint-drawer-form')
    check('v6 项目规约新增约束使用抽屉', await page.locator('.smn-constraint-drawer-form[role="dialog"]').isVisible())
    await constraintDrawer.getByLabel('约束类型').selectOption('deny')
    const denyScopeFieldsVisible = await constraintDrawer.getByLabel('约束作用域动作').isVisible()
      && await constraintDrawer.getByLabel('约束作用域路径').isVisible()
    await constraintDrawer.getByLabel('约束作用域任务类型').fill('deploy')
    await constraintDrawer.getByLabel('约束作用域动作').fill('write, apply_*')
    await constraintDrawer.getByLabel('约束作用域路径').fill('secrets/*')
    const denyPreview = await constraintDrawer.locator('.smn-constraint-preview').innerText()
    await constraintDrawer.getByLabel('约束类型').selectOption('guideline')
    const guidelineScopeFieldsVisible = await constraintDrawer.getByLabel('约束作用域动作').isVisible()
      && await constraintDrawer.getByLabel('约束作用域路径').isVisible()
    check('非 deny 约束抽屉同样提供动作与路径作用域', guidelineScopeFieldsVisible)
    await constraintDrawer.getByLabel('约束标题').fill('部署规范（验证）')
    await constraintDrawer.getByLabel('约束作用域角色').fill('后端')
    await constraintDrawer.getByLabel('约束作用域任务类型').fill('deploy')
    await constraintDrawer.getByLabel('规范文档路径').fill('AGENTS.md')
    await constraintDrawer.getByLabel('规范文档哈希').fill(ownerUiProject.ownerDocHash)
    const guidePreview = await constraintDrawer.locator('.smn-constraint-preview').innerText()
    check('约束抽屉扩展作用域、生效预览与文档 path/hash', denyScopeFieldsVisible
      && denyPreview.includes('动作 write, apply_*')
      && denyPreview.includes('路径 secrets/*')
      && denyPreview.includes('任务类型 deploy')
      && denyPreview.includes('DSH 工具守卫')
      && guidePreview.includes('角色 后端')
      && guidePreview.includes('文档预览：AGENTS.md')
      && guidePreview.includes('文档哈希：' + ownerUiProject.ownerDocHash)
      && guidePreview.includes('仅提示/评审'), { denyPreview, guidePreview })
    await screenshot(page, 'proto-rule-drawer-desktop.png')
    await constraintDrawer.getByRole('button', { name: '添加约束', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.smn-constraint-drawer-form')?.hidden === true, null, { timeout: 30000 })
    await page.waitForFunction(title => document.querySelector('.smn-constraint-list')?.textContent?.includes(title), '部署规范（验证）', { timeout: 30000 })
    const savedConstraint = (await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId }))
      .snapshot.project.constraints.find(constraint => constraint.title === '部署规范（验证）')
    const constraintListText = await page.locator('.smn-constraint-list').innerText()
    check('约束任务类型与文档引用保存后在项目规约中可见', Boolean(savedConstraint)
      && savedConstraint.scope?.taskTypes?.includes('deploy')
      && savedConstraint.scope?.roles?.includes('backend')
      && savedConstraint.docRef?.path === 'AGENTS.md'
      && savedConstraint.docRef?.hash === ownerUiProject.ownerDocHash
      && constraintListText.includes('任务类型 deploy')
      && constraintListText.includes('文档 AGENTS.md'), { savedConstraint })

    const currentConstraintList = async () => {
      const boot = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      return boot.snapshot.project.constraints
    }
    const appendConstraint = async (operationId, constraint) => {
      const constraints = await currentConstraintList()
      return api.command('constraints.replace', operationId, {
        constraints: [...constraints, constraint],
      }, ownerUiProject.projectId)
    }
    const docRejections = []
    for (const [operationId, docRef] of [
      ['proto-doc-missing', { path: 'MISSING.md' }],
      ['proto-doc-wrong-hash', { path: 'AGENTS.md', hash: 'sha256:' + '0'.repeat(64) }],
    ]) {
      try {
        await appendConstraint(operationId, {
          type: 'guideline',
          title: '文档校验负向 ' + operationId,
          description: '验证文档引用负向路径',
          scope: { roles: ['backend'] },
          docRef,
        })
        docRejections.push({ operationId, code: 'accepted' })
      } catch (error) {
        docRejections.push({ operationId, code: error?.code ?? null })
      }
    }
    check('guideline 文档引用缺失或哈希不匹配时拒绝保存', docRejections.some(row => row.operationId === 'proto-doc-missing' && row.code === 'constraint_doc_missing')
      && docRejections.some(row => row.operationId === 'proto-doc-wrong-hash' && row.code === 'constraint_doc_hash_mismatch')
      && !docRejections.some(row => row.code === 'accepted'), docRejections)
    await appendConstraint('proto-doc-auto-hash', {
      type: 'guideline',
      title: '自动哈希文档（验证）',
      description: '留空哈希时自动计算',
      scope: { roles: ['backend'] },
      docRef: { path: 'AGENTS.md' },
    })
    const ownerBootForDocs = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
    const autoHashConstraint = ownerBootForDocs.snapshot.project.constraints.find(constraint => constraint.title === '自动哈希文档（验证）')
    check('guideline 文档引用留空哈希时自动计算 sha256', autoHashConstraint?.docRef?.path === 'AGENTS.md'
      && autoHashConstraint?.docRef?.hash === ownerUiProject.ownerDocHash, { docRef: autoHashConstraint?.docRef ?? null })
    await appendConstraint('proto-action-gate', {
      type: 'gate',
      title: '部署动作门禁（验证）',
      description: '仅匹配声明 deploy 动作的工作项',
      scope: { roles: ['backend'], actions: ['deploy'] },
      gateStage: 'execution',
    })
    const deployScopeItem = await api.command('workItem.create', 'proto-infer-deploy', {
      objectiveId: ownerUiProject.objectiveId,
      title: 'Deploy payment service to production',
      brief: '',
      acceptanceCriteria: ['部署完成'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
      paths: ['infra/payment.yml'],
      actions: ['deploy'],
    }, ownerUiProject.projectId)
    const readScopeItem = await api.command('workItem.create', 'proto-infer-review', {
      objectiveId: ownerUiProject.objectiveId,
      title: 'Review pull request',
      brief: '',
      acceptanceCriteria: ['评审完成'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
      paths: ['docs/guide.md'],
      actions: ['read'],
    }, ownerUiProject.projectId)
    const ownerBootForScope = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
    const deployScopeState = ownerBootForScope.snapshot.workItems?.[deployScopeItem.data.workItemId]
    const readScopeState = ownerBootForScope.snapshot.workItems?.[readScopeItem.data.workItemId]
    const deployGateException = Object.values(ownerBootForScope.snapshot.exceptions ?? {})
      .find(exception => exception.state === 'open' && exception.workItemId === deployScopeItem.data.workItemId && exception.kind === 'gate')
    check('工作项未填 taskType 时自动推断，并按声明的 actions/paths 命中约束', deployScopeState?.taskType === 'deploy'
      && deployScopeState?.state === 'waiting_human'
      && deployScopeState?.waitingOn?.kind === 'gate'
      && Boolean(deployGateException)
      && readScopeState?.taskType === 'review'
      && readScopeState?.state === 'ready'
      && readScopeState?.waitingOn?.kind === 'assignment', {
      deploy: { taskType: deployScopeState?.taskType ?? null, state: deployScopeState?.state ?? null, waitingOn: deployScopeState?.waitingOn ?? null },
      read: { taskType: readScopeState?.taskType ?? null, state: readScopeState?.state ?? null, waitingOn: readScopeState?.waitingOn ?? null },
      gateException: Boolean(deployGateException),
    })

    await projectSelect.selectOption(planProject.projectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, planProject.projectId, { timeout: 30000 })
    await page.getByRole('tab', { name: '目标', exact: true }).click()
    await page.waitForSelector('.smn-v3-goal-list, .smn-v3-flow', { timeout: 30000 })
    if (await page.locator('.smn-v3-goal-row-title').filter({ hasText: planProject.title }).count() > 0) {
      await page.locator('.smn-v3-goal-row-title').filter({ hasText: planProject.title }).first().click()
    }
    await page.waitForSelector('[data-plan-status="failed"]', { timeout: 30000 })
    const planFailedCard = page.locator('[data-plan-status="failed"]')
    const planFailedText = await planFailedCard.innerText()
    check('规划失败的目标显示失败状态与重试规划入口', planFailedText.includes('规划未完成')
      && await planFailedCard.getByRole('button', { name: '重试规划', exact: true }).count() === 1, planFailedText)
    await screenshot(page, 'proto-plan-failed-desktop.png')
    await planFailedCard.getByRole('button', { name: '重试规划', exact: true }).click()
    const retriedRuns = await waitFor('规划重试创建新的计划运行', async () => {
      const retryBoot = await api.request('/core/bootstrap', { projectId: planProject.projectId })
      const runs = Object.values(retryBoot.snapshot.runs ?? {})
        .filter(run => run.kind === 'plan' && run.objectiveId === planProject.objectiveId)
      return runs.length >= 2 ? runs : null
    }, 30000, 300)
    check('规划失败后可重试并生成新的计划运行', retriedRuns.length >= 2, {
      runs: retriedRuns.map(run => ({ id: run.id, state: run.state, attemptNo: run.attemptNo })),
    })

    await projectSelect.selectOption(ownerUiProject.projectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, ownerUiProject.projectId, { timeout: 30000 })
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.locator('.smn-settings-nav-item').filter({ hasText: '策略与自动化' }).click()
    await page.waitForSelector('.smn-role-catalog', { timeout: 30000 })
    await page.waitForFunction(name => (
      document.querySelector('.smn-settings-nav-sub')?.textContent?.includes(name)
    ), ownerUiProject.name, { timeout: 30000 })
    const escalationSec = await page.locator('.smn-policy input[aria-label="催办后升级"]').inputValue()
    check('设置-策略页显示可配置的 SLA 二次升级延迟', escalationSec === '120', { escalationSec })
    const roleIdInputs = page.locator('.smn-role-row input[aria-label="角色 ID"]')
    await roleIdInputs.first().waitFor({ state: 'visible', timeout: 30000 })
    const originalRoleValues = await roleIdInputs.evaluateAll(inputs => inputs.map(input => input.value))
    const originalCapabilityValues = await page.locator('.smn-role-row input[aria-label="角色能力"]')
      .evaluateAll(inputs => inputs.map(input => input.value))
    const backendIndex = originalRoleValues.indexOf('后端')
    const backendCapabilitiesBefore = backendIndex >= 0
      ? await page.locator('.smn-role-row').nth(backendIndex).locator('input[aria-label="角色能力"]').inputValue()
      : ''
    if (backendIndex < 0 || backendCapabilitiesBefore.length === 0) {
      throw new Error('角色与能力目录编辑器缺少默认 backend 角色')
    }
    const roleNameTexts = await page.locator('.smn-role-row-name').allTextContents()
    const hasChineseRoleNames = ['后端', '前端', '测试', '评审', '协调者', '成员']
      .every(label => roleNameTexts.some(text => text.includes(label)))
    check('设置-策略页显示角色与能力目录编辑器', originalRoleValues.length >= 6
      && backendIndex >= 0
      && backendCapabilitiesBefore.length > 0
      && hasChineseRoleNames, { roles: originalRoleValues, roleNameTexts })
    const expectedRoleIdValues = ['后端', '前端', '测试', '评审', '协调者', '成员']
    check('角色目录以中文显示角色 ID 与能力，保存值仍为内部标识', originalRoleValues.length >= 6
      && expectedRoleIdValues.every(label => originalRoleValues.includes(label))
      && originalRoleValues.every(value => !/[a-z]/i.test(value))
      && originalCapabilityValues.length >= 6
      && originalCapabilityValues.every(value => value.length > 0 && !/[a-z]/i.test(value)), {
      roles: originalRoleValues,
      capabilities: originalCapabilityValues,
    })
    const backendCapabilitiesWithDoc = backendCapabilitiesBefore.includes('文档')
      ? backendCapabilitiesBefore
      : backendCapabilitiesBefore + ', 文档'
    await page.locator('.smn-role-catalog').getByRole('button', { name: '添加角色', exact: true }).click()
    const addedRoleRow = page.locator('.smn-role-row').last()
    await addedRoleRow.locator('input[aria-label="角色 ID"]').fill('auditor')
    await addedRoleRow.locator('input[aria-label="角色能力"]').fill('评审, 测试, 文档')
    await page.locator('.smn-role-row').nth(backendIndex).locator('input[aria-label="角色能力"]').fill(backendCapabilitiesWithDoc)
    await screenshot(page, 'proto-role-catalog-editor.png')
    await page.locator('.smn-role-catalog').getByRole('button', { name: '保存角色目录', exact: true }).click()
    const savedRoleCatalog = await waitFor('角色与能力目录保存', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      const catalog = current.project?.roleCatalog ?? current.snapshot?.project?.roleCatalog ?? []
      const auditor = catalog.find(role => role.id === 'auditor')
      const backend = catalog.find(role => role.id === 'backend')
      if (!auditor || !auditor.capabilities.includes('documentation')) return null
      if (!backend || !backend.capabilities.includes('documentation')) return null
      return catalog
    }, 30000, 300)
    await page.waitForFunction(() => (
      Array.from(document.querySelectorAll('.smn-role-row input[aria-label="角色 ID"]'))
        .some(input => input.value === 'auditor')
    ), null, { timeout: 30000 })
    check('角色目录可添加角色并编辑既有角色能力', savedRoleCatalog.some(role => role.id === 'auditor'
      && role.capabilities.includes('review') && role.capabilities.includes('testing') && role.capabilities.includes('documentation'))
      && savedRoleCatalog.some(role => role.id === 'backend' && role.capabilities.includes('documentation')), {
      roles: savedRoleCatalog.map(role => role.id),
    })
    const roleValuesAfterAdd = await page.locator('.smn-role-row input[aria-label="角色 ID"]')
      .evaluateAll(inputs => inputs.map(input => input.value))
    const backendIndexAfterAdd = roleValuesAfterAdd.indexOf('后端')
    await page.locator('.smn-role-row').nth(backendIndexAfterAdd)
      .locator('input[aria-label="角色能力"]').fill(backendCapabilitiesBefore)
    await page.locator('.smn-role-catalog').getByRole('button', { name: '移除角色 auditor', exact: true }).click()
    await page.locator('.smn-role-catalog').getByRole('button', { name: '保存角色目录', exact: true }).click()
    const restoredRoleCatalog = await waitFor('角色目录移除并恢复', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      const catalog = current.project?.roleCatalog ?? current.snapshot?.project?.roleCatalog ?? []
      if (catalog.some(role => role.id === 'auditor')) return null
      const backend = catalog.find(role => role.id === 'backend')
      if (backend?.capabilities.includes('documentation')) return null
      return catalog
    }, 30000, 300)
    await page.waitForFunction(() => (
      !Array.from(document.querySelectorAll('.smn-role-row input[aria-label="角色 ID"]'))
        .some(input => input.value === 'auditor')
    ), null, { timeout: 30000 })
    check('角色目录可移除未引用角色并恢复既有能力', restoredRoleCatalog.length === originalRoleValues.length
      && restoredRoleCatalog.every(role => role.id !== 'auditor'), {
      roles: restoredRoleCatalog.map(role => role.id),
    })

    const assignmentSelect = page.locator('.smn-policy select[aria-label="分派模式"]')
    const assignmentOptions = await assignmentSelect.locator('option').allTextContents()
    const claimTimeoutSec = await page.locator('.smn-policy input[aria-label="领取超时"]').inputValue()
    check('设置-策略页显示自动/手动/领取分派模式与领取超时', assignmentOptions.includes('自动分派')
      && assignmentOptions.includes('手动分派')
      && assignmentOptions.includes('领取模式（claim）')
      && claimTimeoutSec === '120', { assignmentOptions, claimTimeoutSec })
    const presetOptions = await page.locator('.smn-policy select[aria-label="新会话 DSH 预设"] option').allTextContents()
    const rotationOptions = await page.locator('.smn-policy select[aria-label="会话轮换策略"] option').allTextContents()
    check('设置-策略页显示新会话预设与显式阶段轮换选项', presetOptions.length >= 2
      && presetOptions.some(text => text.includes('DSH 默认预设'))
      && rotationOptions.includes('按阶段（按显式阶段轮换）'), { presetOptions, rotationOptions })
    await assignmentSelect.selectOption('claim')
    await page.locator('.smn-policy').getByRole('button', { name: '保存策略', exact: true }).click()
    const claimModePolicy = await waitFor('切换 claim 分派模式', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      return current.snapshot?.policy?.assignment?.mode === 'claim' ? current : null
    }, 30000, 300)
    await page.getByRole('tab', { name: '工作台', exact: true }).click()
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })
    await page.getByRole('tab', { name: /待安排/ }).click()
    await page.waitForFunction(() => (
      Array.from(document.querySelectorAll('.smn-wb-item-side .smn-wb-hint'))
        .some(node => node.textContent?.includes('领取模式：等待席位领取'))
    ), null, { timeout: 30000 })
    const claimHintVisible = await page.locator('.smn-wb-item-side .smn-wb-hint')
      .filter({ hasText: '领取模式：等待席位领取' }).count() >= 1
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.locator('.smn-settings-nav-item').filter({ hasText: '策略与自动化' }).click()
    await page.waitForSelector('.smn-policy select[aria-label="分派模式"]', { timeout: 30000 })
    await page.locator('.smn-policy select[aria-label="分派模式"]').selectOption('manual')
    await page.locator('.smn-policy').getByRole('button', { name: '保存策略', exact: true }).click()
    const manualRestored = await waitFor('恢复手动分派', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      return current.snapshot?.policy?.assignment?.mode === 'manual' ? current : null
    }, 30000, 300)
    check('领取模式可保存并在工作台提示，随后可恢复手动分派', claimModePolicy.snapshot?.policy?.assignment?.mode === 'claim'
      && claimHintVisible
      && manualRestored.snapshot?.policy?.assignment?.mode === 'manual', {
      claimMode: claimModePolicy.snapshot?.policy?.assignment?.mode,
      claimHintVisible,
      restoredMode: manualRestored.snapshot?.policy?.assignment?.mode,
    })

    await page.locator('.smn-settings-nav-item').filter({ hasText: '诊断' }).click()
    await page.waitForSelector('.smn-diag-metrics', { timeout: 30000 })
    const diagMetricLabels = await page.locator('.smn-metrics-label').allTextContents()
    const desktopNotifyControlVisible = await page.locator('.smn-diag-notify').count() === 1
      && await page.getByRole('button', { name: '启用桌面通知', exact: true }).count() === 1
    check('设置-诊断页显示全局限流/日志持久化指标与桌面通知开关', diagMetricLabels.includes('全局限流')
      && diagMetricLabels.includes('日志与持久化')
      && desktopNotifyControlVisible, { diagMetricLabels, desktopNotifyControlVisible })
    await page.evaluate(() => {
      window.__smnDesktopNotifications = []
      class FakeNotification {
        constructor(title, options) {
          window.__smnDesktopNotifications.push({
            title: String(title ?? ''),
            body: String(options?.body ?? ''),
            tag: String(options?.tag ?? ''),
          })
        }
        close() {}
      }
      FakeNotification.permission = 'granted'
      FakeNotification.requestPermission = async () => 'granted'
      window.Notification = FakeNotification
    })
    await page.getByRole('button', { name: '启用桌面通知', exact: true }).click()
    await page.waitForFunction(() => {
      try { return window.localStorage.getItem('smn-next-desktop-notify') === '1' } catch { return false }
    }, null, { timeout: 10000 })
    await page.getByRole('button', { name: '关闭桌面通知', exact: true }).waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(1200)
    const notifyItem = await api.command('workItem.create', 'proto-notify-item', {
      objectiveId: secondProject.objectiveId,
      title: '桌面通知验证项',
      brief: '敏感说明请勿外发',
      acceptanceCriteria: ['敏感验收标准'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }, secondProject.projectId)
    const desktopNotification = await waitFor('桌面通知推送新开放异常', async () => {
      const list = await page.evaluate(() => window.__smnDesktopNotifications ?? [])
      return list.find(item => String(item.body).includes('桌面通知验证项')) ?? null
    }, 25000, 250)
    check('桌面通知为新开放异常显示最小摘要且不泄露说明/验收', desktopNotification.title === '会话矩阵 · 人工门禁'
      && desktopNotification.body.includes('备份复核')
      && desktopNotification.body.includes('桌面通知验证项')
      && !desktopNotification.body.includes('敏感')
      && typeof desktopNotification.tag === 'string' && desktopNotification.tag.startsWith('smn-exception-'),
    desktopNotification)
    await page.getByRole('button', { name: '关闭桌面通知', exact: true }).click()
    await page.waitForFunction(() => {
      try { return window.localStorage.getItem('smn-next-desktop-notify') === '0' } catch { return false }
    }, null, { timeout: 10000 })
    check('桌面通知可关闭并在本地记住偏好', await page.getByRole('button', { name: '启用桌面通知', exact: true }).count() === 1, {})

    await page.getByRole('tab', { name: '目标', exact: true }).click()
    await page.waitForSelector('.smn-v3-goal-list, .smn-v3-flow', { timeout: 30000 })
    await page.waitForFunction(title => (
      Array.from(document.querySelectorAll('.smn-v3-goal-row-title')).some(node => node.textContent === title)
      || document.querySelector('.smn-v3-target-title')?.textContent === title
    ), ownerUiProject.title, { timeout: 30000 })
    if (await page.locator('.smn-v3-goal-row-title').filter({ hasText: ownerUiProject.title }).count() > 0) {
      await page.locator('.smn-v3-goal-row-title').filter({ hasText: ownerUiProject.title }).first().click()
    }
    await page.waitForSelector('.smn-v3-flow', { timeout: 30000 })
    await page.getByRole('button', { name: '添加工作项', exact: true }).click()
    await page.waitForSelector('.smn-v3-form-card', { timeout: 30000 })
    const workItemForm = page.locator('.smn-v3-form-card')
    const workItemScopeInputsVisible = await workItemForm.getByLabel('涉及路径').isVisible()
      && await workItemForm.getByLabel('涉及动作').isVisible()
    await workItemForm.getByLabel('工作项标题').fill('界面新增部署项')
    await workItemForm.getByLabel('验收标准').fill('路径与动作保存为工作项字段')
    await workItemForm.getByLabel('涉及路径').fill('docs/guide.md')
    await workItemForm.getByLabel('涉及动作').fill('write')
    await workItemForm.getByRole('button', { name: '添加', exact: true }).click()
    const uiCreatedItem = await waitFor('界面新增带涉及路径与动作的工作项', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      const item = Object.values(current.snapshot.workItems ?? {}).find(entry => entry.title === '界面新增部署项')
      return item ?? null
    }, 30000, 300)
    check('新增工作项表单可填写涉及路径与动作，并按标题自动推断任务类型', workItemScopeInputsVisible
      && uiCreatedItem.paths?.[0] === 'docs/guide.md'
      && uiCreatedItem.actions?.[0] === 'write'
      && uiCreatedItem.taskType === 'deploy', {
      workItemScopeInputsVisible,
      paths: uiCreatedItem.paths,
      actions: uiCreatedItem.actions,
      taskType: uiCreatedItem.taskType,
    })
    await page.waitForFunction(() => document.querySelector('.smn-v3-form-card') === null, null, { timeout: 30000 })
    await page.locator('.smn-v3-flow-node').filter({ hasText: ownerUiProject.itemBTitle }).first().click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    await page.waitForSelector('.smn-v3-item-deps', { timeout: 30000 })
    const depSectionBefore = page.locator('.smn-v3-item-deps')
    const editDepsButton = depSectionBefore.getByRole('button', { name: '编辑依赖', exact: true })
    check('工作项详情显示依赖并允许尚未开始的工作项编辑', (await depSectionBefore.innerText()).includes(ownerUiProject.itemATitle)
      && await editDepsButton.count() === 1, { itemId: ownerUiProject.itemBId })
    await editDepsButton.click()
    await page.waitForSelector('.smn-v3-deps-editor', { timeout: 30000 })
    const depsEditor = page.locator('.smn-v3-deps-editor')
    await depsEditor.getByRole('button', { name: '移除前置：' + ownerUiProject.itemATitle, exact: true }).click()
    await depsEditor.getByLabel('添加前置工作项').selectOption(ownerUiProject.itemCId)
    await depsEditor.getByRole('button', { name: '添加', exact: true }).click()
    const selectedDepsText = await depsEditor.locator('.smn-v3-deps-selected').innerText()
    check('依赖编辑可选择替代前置并移除旧依赖', selectedDepsText.includes(ownerUiProject.itemCTitle)
      && !selectedDepsText.includes(ownerUiProject.itemATitle), { itemBId: ownerUiProject.itemBId })
    await screenshot(page, 'proto-dependency-editor.png')
    await depsEditor.getByRole('button', { name: '保存依赖', exact: true }).click()
    const updatedDependencyItem = await waitFor('工作项依赖保存', async () => {
      const current = await api.request('/core/bootstrap', { projectId: ownerUiProject.projectId })
      const item = current.snapshot.workItems?.[ownerUiProject.itemBId]
      if (!item) return null
      return item.dependencies?.length === 1 && item.dependencies[0] === ownerUiProject.itemCId ? item : null
    }, 30000, 300)
    await page.waitForFunction(() => (
      document.querySelector('.smn-v3-item-deps')
      && !document.querySelector('.smn-v3-deps-editor')
    ), null, { timeout: 30000 })
    await page.waitForFunction(() => (
      Array.from(document.querySelectorAll('.smn-notice'))
        .some(node => node.textContent?.includes('工作项依赖已保存'))
    ), null, { timeout: 30000 })
    const depTextAfter = await page.locator('.smn-v3-item-deps').innerText()
    check('工作项详情保存依赖后重新计算并保留审计事件', updatedDependencyItem.state === 'open'
      && depTextAfter.includes(ownerUiProject.itemCTitle)
      && !depTextAfter.includes(ownerUiProject.itemATitle), {
      itemId: ownerUiProject.itemBId,
      dependencies: updatedDependencyItem.dependencies,
      state: updatedDependencyItem.state,
    })
    const dependencyTimeline = await api.request(
      '/core/diagnostics?itemId=' + encodeURIComponent(ownerUiProject.itemBId) + '&limit=40',
      { projectId: ownerUiProject.projectId },
    )
    const dependencyEventVisible = (dependencyTimeline.timeline ?? [])
      .some(entry => entry.type === 'workItem.dependenciesUpdated' || entry.title === '工作项依赖已更新')
    check('依赖编辑写入工作项审计时间线', dependencyEventVisible, {
      itemId: ownerUiProject.itemBId,
      timeline: (dependencyTimeline.timeline ?? []).slice(0, 6).map(entry => ({ type: entry.type, title: entry.title })),
    })

    await projectSelect.selectOption(seeded.defaultProjectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, seeded.defaultProjectId, { timeout: 30000 })
    await page.getByRole('tab', { name: '工作台', exact: true }).click()
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(700)
    const mobileWorkbench = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      tabs: Array.from(document.querySelectorAll('.smn-tabs .smn-tab')).map(tab => tab.textContent.trim()),
      kpis: document.querySelectorAll('.smn-v3-kpi').length,
      railVisible: (() => {
        const rail = document.querySelector('.smn-v3-rail')
        return rail ? rail.getBoundingClientRect().width > 0 : false
      })(),
    }))
    check('390px 工作台无横向溢出、页签保留、仅显示前 4 个 KPI、隐藏右侧数据列', mobileWorkbench.overflow <= 1
      && mobileWorkbench.tabs.length === 4
      && mobileWorkbench.kpis === 6
      && !mobileWorkbench.railVisible, mobileWorkbench)
    await screenshot(page, 'proto-workbench-mobile.png')
    await projectSelect.selectOption(secondProject.projectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, secondProject.projectId, { timeout: 30000 })
    const secondBootBeforeSheet = await api.request('/core/bootstrap', { projectId: secondProject.projectId })
    const sheetException = Object.values(secondBootBeforeSheet.snapshot.exceptions ?? {})
      .find(exception => exception.state === 'open' && exception.workItemId === secondProject.itemId && exception.kind === 'gate_rejected')
    const mobileSecondRow = page.locator('[data-work-item-id="' + secondProject.itemId + '"] .smn-mobile-row')
    await mobileSecondRow.waitFor({ state: 'visible', timeout: 30000 })
    await mobileSecondRow.click()
    await page.waitForSelector('.smn-sheet[role="dialog"]', { timeout: 30000 })
    const mobileSheet = page.locator('.smn-sheet')
    const sheetButtons = mobileSheet.locator('[data-sheet-decision] .smn-v3-card-actions .smn-btn')
    const sheetButtonHeights = await sheetButtons.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))
    const sheetRetry = mobileSheet.getByRole('button', { name: '重试', exact: true })
    check('移动端详情抽屉可直接处理开放异常并提供完整详情入口', Boolean(sheetException)
      && await mobileSheet.locator('[data-sheet-decision]').getAttribute('data-sheet-decision') !== '0'
      && await sheetRetry.count() === 1
      && await mobileSheet.getByRole('button', { name: '取消工作项', exact: true }).count() === 1
      && await mobileSheet.getByRole('button', { name: '查看完整详情', exact: true }).count() === 1
      && sheetButtonHeights.length >= 2
      && sheetButtonHeights.every(height => height >= 44), {
      sheetException: sheetException?.id ?? null,
      sheetButtonHeights,
    })
    await sheetRetry.click()
    await page.waitForFunction(() => {
      const sheet = document.querySelector('.smn-sheet')
      return Boolean(sheet && (sheet.textContent ?? '').includes('已处理：门禁被拒绝 → 重试'))
    }, null, { timeout: 30000 })
    const sheetAfterRetry = await waitFor('移动端抽屉重试后异常与工作项刷新', async () => {
      if (!sheetException) return null
      const current = await api.request('/core/bootstrap', { projectId: secondProject.projectId })
      const resolved = current.snapshot.exceptions?.[sheetException.id]
      return resolved && resolved.state !== 'open'
        ? { exception: resolved, item: current.snapshot.workItems?.[secondProject.itemId] ?? null }
        : null
    }, 30000, 250)
    check('移动端抽屉提交决策后保持打开并刷新异常状态', await page.locator('.smn-sheet[role="dialog"]').count() === 1
      && sheetAfterRetry.exception.decision?.value === 'retry'
      && (await mobileSheet.locator('.smn-notice').innerText()).includes('已处理：门禁被拒绝 → 重试'), {
      exception: { id: sheetAfterRetry.exception.id, state: sheetAfterRetry.exception.state, decision: sheetAfterRetry.exception.decision ?? null },
      itemState: sheetAfterRetry.item?.state ?? null,
      sheetText: (await mobileSheet.innerText()).slice(0, 400),
    })
    await mobileSheet.getByRole('button', { name: '查看完整详情', exact: true }).click()
    await page.waitForSelector('.smn-v3-item-page', { timeout: 30000 })
    const mobileDetailTitle = await page.locator('.smn-v3-item-page .smn-v3-target-title').textContent()
    check('移动端抽屉可进入完整工作项详情页', mobileDetailTitle === secondProject.itemTitle, { mobileDetailTitle })
    await page.getByRole('tab', { name: '工作台', exact: true }).click()
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })
    await projectSelect.selectOption(seeded.defaultProjectId)
    await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, seeded.defaultProjectId, { timeout: 30000 })
    await page.waitForSelector('.smn-v3-kpis', { timeout: 30000 })
    await page.getByRole('tab', { name: '目标', exact: true }).click()
    await page.waitForSelector('.smn-v3-goal-list, .smn-v3-flow', { timeout: 30000 })
    if (await page.locator('.smn-v3-goal-list').count() > 0) {
      await page.locator('.smn-v3-goal-row-title').filter({ hasText: 'ERP-12 发布验收' }).first().click()
      await page.waitForSelector('.smn-v3-flow', { timeout: 30000 })
    }
    await page.waitForTimeout(600)
    const mobileTarget = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      title: document.querySelector('.smn-v3-target-title')?.textContent ?? '',
    }))
    check('390px 目标流程无横向溢出', mobileTarget.overflow <= 1, mobileTarget)
    await screenshot(page, 'proto-target-mobile.png')
    await page.locator('.smn-v3-flow').scrollIntoViewIfNeeded()
    await page.waitForTimeout(400)
    await screenshot(page, 'proto-target-mobile-flow.png')
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.waitForTimeout(500)
    const probeSession = await waitFor('原型会话工作视图 session 就绪', () => {
      if (!existsSync(probeSessionFile)) return null
      const data = JSON.parse(readFileSync(probeSessionFile, 'utf8'))
      if (data.error) throw new Error('proto session probe failed: ' + data.error)
      return data
    }, 30000, 250)
    evidence.stages.probeSession = probeSession
    const workspaceName = probeSession.workspaceTitle || (workDir.split('/').filter(Boolean).pop() ?? '')
    const sessionSearchButton = page.getByRole('button', { name: '搜索会话', exact: true })
    let sessionOpened = false
    if (await sessionSearchButton.count() > 0) {
      await sessionSearchButton.click()
      const sessionSearchInput = page.locator('input[placeholder*="搜索会话"], input[aria-label*="搜索会话"]').first()
      await sessionSearchInput.waitFor({ state: 'visible', timeout: 10000 })
      await sessionSearchInput.fill(probeSession.title)
      const searchResult = page.locator('[role="treeitem"][class*="searchResultRow"]').filter({ hasText: probeSession.title }).first()
      try {
        await searchResult.waitFor({ state: 'visible', timeout: 15000 })
        await searchResult.click()
        sessionOpened = true
      } catch {}
    }
    if (!sessionOpened) {
      const probeWorkspaceRow = page.locator('[role="treeitem"][class*="projectRow"]').filter({ hasText: workspaceName }).first()
      await probeWorkspaceRow.waitFor({ state: 'visible', timeout: 30000 })
      await probeWorkspaceRow.click()
      await page.waitForTimeout(800)
      const sessionRow = page.locator('[role="treeitem"][class*="sessionRow"]').filter({ hasText: probeSession.title }).first()
      await sessionRow.waitFor({ state: 'visible', timeout: 30000 })
      await sessionRow.click()
    }
    await page.waitForTimeout(800)
    const sessionWorkTab = page.getByRole('tab', { name: '工作', exact: true })
    await sessionWorkTab.waitFor({ state: 'visible', timeout: 30000 })
    let sessionWorkRequests = 0
    const sessionWorkListener = request => {
      if (request.url().includes('/core/session-work')) sessionWorkRequests += 1
    }
    page.on('request', sessionWorkListener)
    await sessionWorkTab.click()
    await page.waitForSelector('.smn-root.smn-session[data-session-state="unbound"]', { timeout: 30000 })
    await page.waitForFunction(() => {
      const root = document.querySelector('.smn-root.smn-session')
      return Boolean(root && root.getAttribute('data-last-updated'))
    }, null, { timeout: 30000 })
    const sessionWorkInitialRequests = sessionWorkRequests
    const sessionWorkBeforeBind = await page.locator('.smn-root.smn-session').innerText()
    const sessionWorkAutoAttr = await page.locator('.smn-root.smn-session').getAttribute('data-auto-refresh-ms')
    await api.command('seat.bind', 'proto-session-view-bind', {
      sessionId: probeSession.sessionId,
      label: '会话视图验证席',
      roles: ['qa'],
      capacity: { maxRuns: 1 },
    }, seeded.defaultProjectId)
    await page.waitForSelector('.smn-root.smn-session[data-session-state="bound"]', { timeout: 30000 })
    const sessionWorkBound = await page.locator('.smn-root.smn-session').innerText()
    check('会话内“工作”视图自动刷新并显示外部席位绑定', sessionWorkBeforeBind.includes('此会话尚未加入项目')
      && sessionWorkBound.includes('会话视图验证席')
      && sessionWorkAutoAttr === '5000'
      && sessionWorkRequests > sessionWorkInitialRequests, {
      sessionWorkAutoAttr,
      sessionWorkInitialRequests,
      sessionWorkRequests,
      visibleSeat: sessionWorkBound.includes('会话视图验证席'),
    })
    const conversationTab = page.getByRole('tab', { name: '对话', exact: true })
    if (await conversationTab.count() > 0) await conversationTab.click()
    const sessionWorkRequestsAtLeave = sessionWorkRequests
    await page.waitForTimeout(6500)
    check('离开会话工作视图后停止自动刷新', sessionWorkRequests === sessionWorkRequestsAtLeave, {
      sessionWorkRequestsAtLeave,
      sessionWorkRequests,
    })
    page.off('request', sessionWorkListener)
    await page.close()
    check('页面无 pageerror', evidence.pageErrors.length === 0, evidence.pageErrors)
    evidence.consoleErrors = evidence.consoleErrors.filter(Boolean)
    evidence.expectedConsoleNote = evidence.consoleErrors.length === 0 ? 'none' : 'console errors recorded for inspection'
  }
}

main().then(async () => {
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  await stopModelServer().catch(() => {})
  evidence.summary = {
    total: evidence.checks.length,
    passed: evidence.checks.filter(entry => entry.passed).length,
    failed: evidence.checks.filter(entry => !entry.passed).length,
  }
  evidence.finishedAt = new Date().toISOString()
  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
  console.log('[proto] checks: ' + evidence.summary.passed + '/' + evidence.summary.total + ' passed')
  if (evidence.summary.failed > 0) console.log('[proto] failed: ' + evidence.checks.filter(entry => !entry.passed).map(entry => entry.name).join('; '))
  if (keep) console.log('[proto] kept workdir ' + workDir)
  else rmSync(workDir, { recursive: true, force: true })
  process.exit(evidence.summary.failed > 0 ? 1 : 0)
}).catch(async error => {
  console.error('[proto] verification failed: ' + (error?.stack ?? error))
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  await stopModelServer().catch(() => {})
  if (evidence) {
    evidence.error = String(error?.stack ?? error)
    evidence.summary = {
      total: evidence.checks.length,
      passed: evidence.checks.filter(entry => entry.passed).length,
      failed: evidence.checks.filter(entry => !entry.passed).length + 1,
    }
    mkdirSync(dirname(OUT_PATH), { recursive: true })
    writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
  }
  console.error('[proto] workdir kept for debugging: ' + workDir)
  process.exit(1)
})
