import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const PROFILE = 'next-m35'
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PLAYWRIGHT_BASE = process.env.SMN_M35_PLAYWRIGHT_BASE || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const skipUi = args.includes('--skip-ui')
const outIndex = args.indexOf('--out')
const OUT_PATH = outIndex >= 0 && args[outIndex + 1]
  ? resolve(args[outIndex + 1])
  : join(HERE, 'evidence', 'm3-5-multiproject-evidence.json')

let workDir = null
let homeDir = null
let logDir = null
let shotDir = null
let dshPort = null
let origin = null
let dsh = null
let browser = null
let evidence = null

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))
const tail = text => String(text ?? '').slice(-2000)

function check(name, passed, detail = '') {
  const entry = {
    name,
    passed: Boolean(passed),
    detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
  }
  evidence.checks.push(entry)
  console.log('[m3-5] ' + (entry.passed ? 'pass' : 'FAIL') + ': ' + name + (entry.detail && !entry.passed ? ' :: ' + entry.detail : ''))
  return entry.passed
}

function checkEqual(name, actual, expected) {
  let passed = true
  try {
    assert.deepEqual(actual, expected)
  } catch {
    passed = false
  }
  return check(name, passed, passed ? '' : { actual, expected })
}

function writeEvidence() {
  evidence.generatedAt = new Date().toISOString()
  mkdirSync(dirname(OUT_PATH), { recursive: true })
  writeFileSync(OUT_PATH, JSON.stringify(evidence, null, 2) + '\n')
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

function runSync(command, commandArgs, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
    let output = ''
    let errorOutput = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { output += chunk })
    child.stderr?.on('data', chunk => { errorOutput += chunk })
    const timeout = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      rejectRun(new Error('command timed out: ' + command + ' ' + commandArgs.join(' ')))
    }, 240000)
    child.once('error', error => {
      clearTimeout(timeout)
      rejectRun(error)
    })
    child.once('close', code => {
      clearTimeout(timeout)
      if (code !== 0) rejectRun(new Error(command + ' ' + commandArgs.join(' ') + ' failed: ' + tail(errorOutput || output)))
      else resolveRun({ stdout: output, stderr: errorOutput, code })
    })
  })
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

async function prepareProfile() {
  await runSync(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  await runSync(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', 'link:' + REPO_ROOT], {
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
      const stamp = Date.now()
      const outStream = createWriteStream(join(logDir, 'dsh-' + stamp + '.out.log'))
      const errStream = createWriteStream(join(logDir, 'dsh-' + stamp + '.err.log'))
      const child = spawn(DSH_BIN, [
        '--profile', PROFILE,
        '--no-open',
        '--host', '127.0.0.1',
        '--port', String(dshPort),
      ], {
        env: { ...process.env, DSH_HOME: homeDir, SMN_LOG_FILE: join(logDir, 'plugin.log') },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => {
        stdout += chunk
        outStream.write(chunk)
      })
      child.stderr.on('data', chunk => {
        stderr += chunk
        errStream.write(chunk)
      })
      const exit = new Promise(resolveExit => {
        child.once('error', error => resolveExit({ error }))
        child.once('close', (code, signal) => resolveExit({ code, signal }))
      })
      const launched = {
        child,
        exit,
        exitInfo: null,
        getStdout: () => stdout,
        getStderr: () => stderr,
      }
      dsh = launched
      exit.then(info => { launched.exitInfo = info })
      try {
        const token = await waitFor('dsh launch token', async () => {
          if (launched.exitInfo) throw new Error('dsh exited early: ' + tail(stderr || stdout))
          const match = stdout.match(/\?token=([^\s]+)/)
          return match ? decodeURIComponent(match[1]) : null
        }, 180000, 250)
        resolveStart({ token, child })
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
  const closed = await Promise.race([
    current.exit.then(() => true),
    sleep(20000).then(() => false),
  ])
  if (!closed) {
    try { current.child.kill('SIGKILL') } catch {}
    await Promise.race([current.exit, sleep(5000)])
  }
  await waitPortFree(dshPort, 15000).catch(() => {})
}

async function connectOwner(token) {
  let lastError = null
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(origin + '/connect?token=' + encodeURIComponent(token) + '&interactions=none', {
        redirect: 'manual',
      })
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
      headers: {
        cookie: this.cookie,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const json = await response.json().catch(() => ({}))
    if (!response.ok || json.ok === false) {
      const error = new Error(json?.error?.message ?? ('HTTP ' + response.status))
      error.status = response.status
      error.code = json?.error?.code ?? null
      error.details = json?.error?.details
      throw error
    }
    return json.data
  }

  async command(projectId, type, operationId, payload) {
    const boot = await this.request('/core/bootstrap', { projectId })
    return await this.request('/core/commands', {
      method: 'POST',
      projectId,
      body: { type, operationId, expectedRevision: boot.revision, payload },
    })
  }
}

async function waitForCore(api, projectId) {
  return await waitFor('plugin core bootstrap', async () => {
    try {
      const boot = await api.request('/core/bootstrap', { projectId })
      return boot && boot.snapshot ? boot : null
    } catch (error) {
      if (error.code === 'not_found' || error.code === 'project_not_found' || error.status === 404) return null
      throw error
    }
  }, 60000, 500)
}

function summarizeBootstrap(boot) {
  const snapshot = boot.snapshot ?? {}
  return {
    revision: boot.revision,
    lastSeq: boot.lastSeq,
    name: snapshot.project?.name ?? null,
    schedule: snapshot.project?.schedule ?? null,
    reviewMaxCycles: snapshot.policy?.review?.maxCycles ?? null,
    objectives: Object.values(snapshot.objectives ?? {})
      .map(objective => objective.title)
      .sort(),
    workItems: Object.values(snapshot.workItems ?? {}).map(item => item.title).sort(),
    seats: Object.values(snapshot.seats ?? {}).map(seat => seat.sessionId).sort(),
  }
}

function attachPageTracking(page) {
  page.on('pageerror', error => evidence.pageErrors.push(String(error?.message ?? error)))
  page.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })
}

async function dismissDialogs(page) {
  for (let round = 0; round < 6; round += 1) {
    let acted = false
    for (const name of ['关闭', '继续']) {
      const button = page.getByRole('button', { name, exact: true })
      if (await button.count()) {
        const visible = await button.first().isVisible().catch(() => false)
        if (visible) {
          await button.first().click().catch(() => {})
          await page.waitForTimeout(500)
          acted = true
          break
        }
      }
    }
    if (acted) continue
    if (await page.locator('[role="dialog"]').count()) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(400)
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
  await page.waitForSelector('.smn-v3-workbench, .smn-wb-overview', { timeout: 30000 })
  await page.waitForSelector('#smn-project-select', { timeout: 30000 })
  await page.waitForTimeout(800)
  await dismissDialogs(page)
}

async function main() {
  evidence = {
    generatedAt: new Date().toISOString(),
    startedAt: new Date().toISOString(),
    checks: [],
    summary: null,
    environment: {},
    stages: {},
    screenshots: [],
    pageErrors: [],
    consoleErrors: [],
    error: null,
  }
  workDir = mkdtempSync(join(tmpdir(), 'smn-m35-'))
  homeDir = join(workDir, 'home')
  logDir = join(workDir, 'logs')
  shotDir = join(workDir, 'shots')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  mkdirSync(shotDir, { recursive: true })
  dshPort = await freePort()
  origin = 'http://127.0.0.1:' + dshPort
  evidence.environment = {
    node: process.version,
    dsh: DSH_BIN,
    repo: REPO_ROOT,
    profile: PROFILE,
    origin,
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no launch tokens or cookies are written to evidence',
    shape: 'single Host, single owner, multiple projects with per-project Actor/workers and one cross-project session binding directory',
  }
  console.log('[m3-5] workdir ' + workDir)
  await prepareProfile()
  const { token } = await startDsh()
  let cookie = await connectOwner(token)
  let api = new OwnerApi(origin, cookie)
  let uiProject = null
  await waitForCore(api)

  let projects = await api.request('/projects')
  check('初始只有一个默认项目', projects.projects.length === 1
    && projects.projects[0].id === projects.defaultProjectId
    && projects.maxProjects >= 2, projects)
  const defaultProjectId = projects.defaultProjectId

  const createdA = await api.request('/projects', {
    method: 'POST',
    body: { name: 'M3-5 项目甲', rootPath: '/tmp/m35-a' },
  })
  const createdB = await api.request('/projects', {
    method: 'POST',
    body: { name: 'M3-5 项目乙', rootPath: '/tmp/m35-b' },
  })
  const projectA = createdA.project.id
  const projectB = createdB.project.id
  check('可创建两个独立项目并返回列表', projectA !== projectB
    && projectA !== defaultProjectId
    && projectB !== defaultProjectId
    && createdA.projects.length === 2
    && createdB.projects.length === 3
    && createdB.projects.some(project => project.id === projectA && project.name === 'M3-5 项目甲')
    && createdB.projects.some(project => project.id === projectB && project.name === 'M3-5 项目乙'), {
    projectA,
    projectB,
    names: createdA.projects.map(project => project.name),
  })

  // Independent setup for A and B.
  await api.command(projectA, 'policy.update', 'm35-a-policy', {
    assignment: { mode: 'manual' },
    review: { maxCycles: 3 },
  })
  const objectiveA = await api.command(projectA, 'objective.create', 'm35-a-objective', {
    title: 'M3-5 项目甲目标',
    brief: '',
    risk: 'low',
  })
  await api.command(projectA, 'workItem.create', 'm35-a-item', {
    objectiveId: objectiveA.data.objectiveId,
    title: 'M3-5 项目甲工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  await api.command(projectA, 'seat.bind', 'm35-a-seat', {
    sessionId: 'm35-session-a',
    label: '甲席位',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  await api.command(projectA, 'project.pause', 'm35-a-pause', { reason: '仅项目甲暂停' })

  await api.command(projectB, 'policy.update', 'm35-b-policy', {
    assignment: { mode: 'manual' },
  })
  const objectiveB = await api.command(projectB, 'objective.create', 'm35-b-objective', {
    title: 'M3-5 项目乙目标',
    brief: '',
    risk: 'low',
  })
  await api.command(projectB, 'workItem.create', 'm35-b-item', {
    objectiveId: objectiveB.data.objectiveId,
    title: 'M3-5 项目乙工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  await api.command(projectB, 'seat.bind', 'm35-b-seat', {
    sessionId: 'm35-session-b',
    label: '乙席位',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })

  const bootA0 = await api.request('/core/bootstrap', { projectId: projectA })
  const bootB0 = await api.request('/core/bootstrap', { projectId: projectB })
  const summaryA0 = summarizeBootstrap(bootA0)
  const summaryB0 = summarizeBootstrap(bootB0)
  check('项目 A/B 的策略、暂停与工作项互相独立', summaryA0.schedule === 'paused'
    && summaryB0.schedule === 'running'
    && summaryA0.reviewMaxCycles === 3
    && summaryB0.reviewMaxCycles === 2
    && summaryA0.objectives.join('|') === 'M3-5 项目甲目标'
    && summaryB0.objectives.join('|') === 'M3-5 项目乙目标'
    && summaryA0.workItems.join('|') === 'M3-5 项目甲工作项'
    && summaryB0.workItems.join('|') === 'M3-5 项目乙工作项', { a: summaryA0, b: summaryB0 })

  const crossBind = await api.request('/core/commands', {
    method: 'POST',
    projectId: projectB,
    body: {
      type: 'seat.bind',
      operationId: 'm35-cross-bind',
      expectedRevision: bootB0.revision,
      payload: { sessionId: 'm35-session-a', label: '冲突席位', roles: ['backend'], capacity: { maxRuns: 1 } },
    },
  }).then(() => null, error => error)
  const bootBAfterReject = await api.request('/core/bootstrap', { projectId: projectB })
  check('同一会话跨项目绑定被拒绝且项目 B 不变', crossBind?.status === 409
    && crossBind?.code === 'session_bound_elsewhere'
    && crossBind?.details?.projectId === projectA
    && bootBAfterReject.revision === bootB0.revision
    && Object.keys(bootBAfterReject.snapshot.seats).length === 1, {
    status: crossBind?.status,
    code: crossBind?.code,
    details: crossBind?.details,
    revision: bootBAfterReject.revision,
  })

  const missing = await api.request('/core/bootstrap', { projectId: 'project_missing' })
    .then(() => null, error => error)
  check('不存在的项目返回 404 project_not_found', missing?.status === 404 && missing?.code === 'project_not_found', {
    status: missing?.status,
    code: missing?.code,
  })

  // Parallel loops in two projects: verify independent revisions and no cross writes.
  const loopCount = 50
  const baseA = bootA0.revision
  const baseB = bootB0.revision
  async function loop(projectId, label) {
    for (let index = 0; index < loopCount; index += 1) {
      const current = await api.request('/core/bootstrap', { projectId })
      await api.request('/core/commands', {
        method: 'POST',
        projectId,
        body: {
          type: 'objective.create',
          operationId: 'm35-loop-' + label + '-' + index,
          expectedRevision: current.revision,
          payload: { title: label + ' 循环 ' + index, brief: '', risk: 'low' },
        },
      })
    }
  }
  await Promise.all([loop(projectA, '甲'), loop(projectB, '乙')])
  const loopBootA = await api.request('/core/bootstrap', { projectId: projectA })
  const loopBootB = await api.request('/core/bootstrap', { projectId: projectB })
  const titlesA = Object.values(loopBootA.snapshot.objectives).map(objective => objective.title)
  const titlesB = Object.values(loopBootB.snapshot.objectives).map(objective => objective.title)
  check('两个项目并行各 50 次写入，revision 独立且无交叉数据', loopBootA.revision === baseA + loopCount
    && loopBootB.revision === baseB + loopCount
    && loopBootA.lastSeq === baseA + loopCount
    && loopBootB.lastSeq === baseB + loopCount
    && titlesA.filter(title => title.startsWith('甲 循环 ')).length === loopCount
    && titlesB.filter(title => title.startsWith('乙 循环 ')).length === loopCount
    && titlesA.every(title => !title.startsWith('乙 '))
    && titlesB.every(title => !title.startsWith('甲 ')), {
    baseA,
    baseB,
    revisionA: loopBootA.revision,
    revisionB: loopBootB.revision,
    lastSeqA: loopBootA.lastSeq,
    lastSeqB: loopBootB.lastSeq,
    objectiveCountA: titlesA.length,
    objectiveCountB: titlesB.length,
  })
  evidence.stages.concurrent = {
    loopPerProject: loopCount,
    baseA,
    baseB,
    revisionA: loopBootA.revision,
    revisionB: loopBootB.revision,
    lastSeqA: loopBootA.lastSeq,
    lastSeqB: loopBootB.lastSeq,
    objectiveCountA: titlesA.length,
    objectiveCountB: titlesB.length,
  }

  const diagnosticsA = await api.request('/core/diagnostics', { projectId: projectA })
  const diagnosticsB = await api.request('/core/diagnostics', { projectId: projectB })
  check('诊断按项目返回并包含 Hub 目录摘要', diagnosticsA.hub?.projectId === projectA
    && diagnosticsB.hub?.projectId === projectB
    && diagnosticsA.hub?.projectCount === 3
    && diagnosticsA.hub?.sessionDirectory?.bound === 2
    && diagnosticsA.hub?.sessionDirectory?.conflicts === 0, {
    hubA: diagnosticsA.hub,
    hubB: diagnosticsB.hub,
  })

  // UI: project selector, switch, isolation, create, settings and mobile.
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    attachPageTracking(page)
    await openPluginPage(page, token)
    const options = await page.locator('#smn-project-select option').evaluateAll(nodes => nodes.map(node => ({ value: node.value, label: node.textContent.trim() })))
    check('页头项目选择器列出全部项目、默认项目、甲、乙', options.length === 4
      && options.some(option => option.value === '__all__' && option.label === '全部项目')
      && options.some(option => option.value === defaultProjectId)
      && options.some(option => option.value === projectA && option.label === 'M3-5 项目甲')
      && options.some(option => option.value === projectB && option.label === 'M3-5 项目乙'), options)

    await page.locator('#smn-project-select').selectOption(projectA)
    await page.getByRole('tab', { name: '设置', exact: true }).click()
    await page.waitForFunction(projectName => document.querySelector('.smn-settings-nav-sub')?.textContent?.includes(projectName), 'M3-5 项目甲')
    const settingsA = await page.evaluate(() => ({
      sub: document.querySelector('.smn-settings-nav-sub')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      pausedText: document.body.textContent.includes('已暂停'),
    }))
    check('切换到项目甲后设置页显示项目甲且为暂停状态', settingsA.sub.includes('M3-5 项目甲') && settingsA.pausedText, settingsA)
    const settingsShot = join(shotDir, 'settings-m3-5-projects.png')
    await page.screenshot({ path: settingsShot })
    evidence.screenshots.push('settings-m3-5-projects.png')

    await page.getByRole('tab', { name: '工作台', exact: true }).click()
    await page.waitForFunction(() => document.querySelector('.smn-v3-workbench, .smn-wb-overview') !== null)
    await page.locator('.smn-v3-work-tab').filter({ hasText: '待安排' }).click()
    await page.waitForFunction(() => document.body.textContent.includes('M3-5 项目甲目标'))
    const workbenchA = await page.evaluate(() => ({
      hasA: document.body.textContent.includes('M3-5 项目甲目标'),
      hasB: document.body.textContent.includes('M3-5 项目乙目标'),
    }))
    check('工作台只显示项目甲的目标', workbenchA.hasA && !workbenchA.hasB, workbenchA)
    const workbenchShot = join(shotDir, 'workbench-m3-5-projects.png')
    await page.screenshot({ path: workbenchShot })
    evidence.screenshots.push('workbench-m3-5-projects.png')

    await page.locator('#smn-project-select').selectOption(projectB)
    await page.waitForFunction(() => document.querySelector('.smn-v3-workbench, .smn-wb-overview') !== null)
    await page.locator('.smn-v3-work-tab').filter({ hasText: '待安排' }).click()
    await page.waitForFunction(() => document.body.textContent.includes('M3-5 项目乙目标'))
    const workbenchB = await page.evaluate(() => ({
      hasA: document.body.textContent.includes('M3-5 项目甲目标'),
      hasB: document.body.textContent.includes('M3-5 项目乙目标'),
      selected: document.querySelector('#smn-project-select')?.value ?? '',
    }))
    check('切换到项目乙后只显示项目乙且选择器值正确', workbenchB.hasB && !workbenchB.hasA && workbenchB.selected === projectB, workbenchB)

    await page.getByRole('button', { name: '新建项目', exact: true }).click()
    await page.getByLabel('新项目名称').fill('M3-5 界面项目')
    await page.getByLabel('新项目目录').fill('/tmp/m35-ui')
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    const afterCreate = await waitFor('UI-created project to appear', async () => {
      const listed = await api.request('/projects')
      const found = listed.projects.find(project => project.name === 'M3-5 界面项目')
      if (!found) return null
      const selected = await page.locator('#smn-project-select').inputValue()
      return selected === found.id ? { listed, project: found } : null
    }, 30000, 300)
    uiProject = afterCreate.project
    await page.waitForFunction(() => document.querySelector('.smn-v3-workbench, .smn-wb-overview') !== null)
    check('通过既有页头新建项目并自动切换到新项目', afterCreate.listed.projects.length === 4
      && uiProject.rootPath === '/tmp/m35-ui'
      && uiProject.revision >= 1, {
    project: uiProject,
    count: afterCreate.listed.projects.length,
  })
    evidence.stages.ui = {
      options,
      workbenchA,
      workbenchB,
      createdProjectId: uiProject.id,
      createdProjectName: uiProject.name,
    }

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(600)
    const mobile = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      selectVisible: (() => {
        const select = document.querySelector('#smn-project-select')
        if (!select) return false
        const rect = select.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.height >= 44
      })(),
      selectValue: document.querySelector('#smn-project-select')?.value ?? '',
    }))
    check('390px 页头项目选择器可见（44px）且无横向溢出', mobile.overflow <= 0 && mobile.selectVisible && mobile.selectValue === uiProject.id, mobile)
    const mobileShot = join(shotDir, 'workbench-m3-5-projects-mobile.png')
    await page.screenshot({ path: mobileShot })
    evidence.screenshots.push('workbench-m3-5-projects-mobile.png')
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.close()
    await browser.close()
    browser = null
    check('页面无 pageerror', evidence.pageErrors.length === 0, evidence.pageErrors)
    check('页面无 console error', evidence.consoleErrors.length === 0, evidence.consoleErrors)
  }
  if (skipUi) {
    const createdByApi = await api.request('/projects', {
      method: 'POST',
      body: { name: 'M3-5 界面项目', rootPath: '/tmp/m35-ui' },
    })
    uiProject = createdByApi.project
    evidence.stages.ui = { skipped: true, createdProjectId: uiProject.id, createdProjectName: uiProject.name }
  }

  // Session-work routing via API: bound session resolves its project, unbound uses requested project.
  const boundWork = await api.request('/core/session-work?sessionId=m35-session-a')
  const unboundWork = await api.request('/core/session-work?sessionId=m35-unbound&projectId=' + encodeURIComponent(projectB))
  const crossWork = await api.request('/core/session-work?sessionId=m35-session-a&projectId=' + encodeURIComponent(projectB))
  check('session-work 按绑定的项目解析，未绑定会话按所选项目显示加入表单', boundWork.bound === true
    && boundWork.project?.id === projectA
    && unboundWork.bound === false
    && unboundWork.project?.id === projectB
    && crossWork.bound === true
    && crossWork.project?.id === projectA, {
    bound: boundWork.project?.id,
    unbound: unboundWork.project?.id,
    cross: crossWork.project?.id,
  })

  // Restart and verify persistence, project list, directory, uniqueness and routing.
  await stopDsh()
  const { token: token2 } = await startDsh()
  cookie = await connectOwner(token2)
  api = new OwnerApi(origin, cookie)
  await waitForCore(api)
  const restartedProjects = await api.request('/projects')
  check('重启后四个项目仍存在', restartedProjects.projects.length === 4
    && restartedProjects.projects.some(project => project.id === projectA && project.name === 'M3-5 项目甲')
    && restartedProjects.projects.some(project => project.id === projectB && project.name === 'M3-5 项目乙')
    && restartedProjects.projects.some(project => project.id === uiProject?.id && project.name === 'M3-5 界面项目'), {
    names: restartedProjects.projects.map(project => project.name),
  })
  const restartedBootA = await api.request('/core/bootstrap', { projectId: projectA })
  const restartedBootB = await api.request('/core/bootstrap', { projectId: projectB })
  const restartedSummaryA = summarizeBootstrap(restartedBootA)
  const restartedSummaryB = summarizeBootstrap(restartedBootB)
  check('重启后甲/乙独立状态、策略与数据保持', restartedSummaryA.schedule === 'paused'
    && restartedSummaryB.schedule === 'running'
    && restartedSummaryA.reviewMaxCycles === 3
    && restartedSummaryB.reviewMaxCycles === 2
    && restartedSummaryA.objectives.length === loopCount + 1
    && restartedSummaryB.objectives.length === loopCount + 1
    && restartedSummaryA.workItems.join('|') === 'M3-5 项目甲工作项'
    && restartedSummaryB.workItems.join('|') === 'M3-5 项目乙工作项', {
    a: restartedSummaryA,
    b: restartedSummaryB,
  })
  const restartedBound = await api.request('/core/session-work?sessionId=m35-session-a')
  const restartedUnbound = await api.request('/core/session-work?sessionId=m35-unbound&projectId=' + encodeURIComponent(projectA))
  check('重启后会话目录与 session-work 路由保持', restartedBound.bound === true
    && restartedBound.project?.id === projectA
    && restartedUnbound.bound === false
    && restartedUnbound.project?.id === projectA, {
    bound: restartedBound.project?.id,
    unboundProject: restartedUnbound.project?.id,
  })
  const restartedConflict = await api.request('/core/commands', {
    method: 'POST',
    projectId: projectB,
    body: {
      type: 'seat.bind',
      operationId: 'm35-restart-conflict',
      expectedRevision: restartedBootB.revision,
      payload: { sessionId: 'm35-session-a', label: '重启后冲突', roles: ['backend'], capacity: { maxRuns: 1 } },
    },
  }).then(() => null, error => error)
  check('重启后同一会话跨项目绑定仍被拒绝', restartedConflict?.status === 409
    && restartedConflict?.code === 'session_bound_elsewhere', {
    status: restartedConflict?.status,
    code: restartedConflict?.code,
  })
  const restartedDiagnostics = await api.request('/core/diagnostics', { projectId: projectA })
  check('重启后 Hub 诊断仍显示 4 个项目与 2 个会话绑定', restartedDiagnostics.hub?.projectCount === 4
    && restartedDiagnostics.hub?.sessionDirectory?.bound === 2
    && restartedDiagnostics.hub?.sessionDirectory?.conflicts === 0, restartedDiagnostics.hub)
  evidence.stages.restart = {
    projects: restartedProjects.projects.map(project => ({ id: project.id, name: project.name })),
    a: { revision: restartedBootA.revision, lastSeq: restartedBootA.lastSeq, schedule: restartedSummaryA.schedule, objectives: restartedSummaryA.objectives.length },
    b: { revision: restartedBootB.revision, lastSeq: restartedBootB.lastSeq, schedule: restartedSummaryB.schedule, objectives: restartedSummaryB.objectives.length },
    hub: restartedDiagnostics.hub,
  }
  await stopDsh()
}

main().then(async () => {
  evidence.summary = {
    total: evidence.checks.length,
    passed: evidence.checks.filter(entry => entry.passed).length,
    failed: evidence.checks.filter(entry => !entry.passed).length,
  }
  writeEvidence()
  console.log('[m3-5] checks: ' + evidence.summary.passed + '/' + evidence.summary.total + ' passed')
  if (evidence.summary.failed > 0) {
    console.log('[m3-5] failed: ' + evidence.checks.filter(entry => !entry.passed).map(entry => entry.name).join('; '))
  }
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  if (keep) console.log('[m3-5] kept workdir ' + workDir)
  else rmSync(workDir, { recursive: true, force: true })
  process.exit(evidence.summary.failed > 0 ? 1 : 0)
}).catch(async error => {
  console.error('[m3-5] verification failed: ' + (error?.stack ?? error))
  if (evidence) {
    evidence.error = String(error?.stack ?? error)
    evidence.summary = {
      total: evidence.checks.length,
      passed: evidence.checks.filter(entry => entry.passed).length,
      failed: evidence.checks.filter(entry => !entry.passed).length + 1,
    }
    writeEvidence()
  }
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  console.error('[m3-5] workdir kept for debugging: ' + workDir)
  process.exit(1)
})
