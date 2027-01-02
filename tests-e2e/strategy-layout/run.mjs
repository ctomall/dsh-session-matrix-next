import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const EVIDENCE_DIR = join(HERE, 'evidence')
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PROFILE = 'next-strategy-layout'
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const MODEL_SERVER = join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')
const PLAYWRIGHT_BASE = process.env.SMN_STRATEGY_PLAYWRIGHT_BASE
  || process.env.SMN_PLAYWRIGHT_BASE
  || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM
  || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'
const OUT_PATH = join(EVIDENCE_DIR, 'strategy-layout-evidence.json')

const root = mkdtempSync(join(tmpdir(), 'smn-strategy-layout-'))
const homeDir = join(root, 'home')
const projectDir = join(root, 'project')
for (const directory of [homeDir, projectDir]) mkdirSync(directory, { recursive: true })
const projectRoot = realpathSync(projectDir)
mkdirSync(EVIDENCE_DIR, { recursive: true })

const runtime = {
  model: null,
  dsh: null,
  browser: null,
  page: null,
  api: null,
  origin: null,
  modelPort: 0,
  dshPort: 0,
}

const evidence = {
  task: 'strategy-layout',
  startedAt: new Date().toISOString(),
  generatedAt: null,
  environment: null,
  projectId: null,
  layouts: {},
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
}

function line(message) {
  console.log('[strategy-layout] ' + message)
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

async function waitFor(description, fn, timeoutMs = 30000, intervalMs = 250) {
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
}

let operationCounter = 0
function operationId(label) {
  operationCounter += 1
  return 'strategy_layout_' + label + '_' + operationCounter
}

function projectPath(projectId) {
  return '/session-matrix-next/api/core/commands?projectId=' + encodeURIComponent(projectId)
}

async function bootstrapProject(projectId) {
  return runtime.api.request(
    '/session-matrix-next/api/core/bootstrap?projectId=' + encodeURIComponent(projectId),
  )
}

async function submitProjectCommand(projectId, type, payload, label) {
  const operation = operationId(label)
  let lastError = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const view = await bootstrapProject(projectId)
    try {
      return await runtime.api.request(projectPath(projectId), {
        method: 'POST',
        body: JSON.stringify({
          type,
          operationId: operation,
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
  throw lastError ?? new Error('project command failed: ' + type)
}

async function dismissDialogs(page) {
  for (let round = 0; round < 6; round += 1) {
    let acted = false
    for (const name of ['继续', '关闭']) {
      const button = page.getByRole('button', { name, exact: true })
      if (await button.count() && await button.first().isVisible().catch(() => false)) {
        await button.first().click().catch(() => {})
        await page.waitForTimeout(600)
        acted = true
        break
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

async function cleanup() {
  if (runtime.browser !== null) {
    await runtime.browser.close().catch(() => {})
    runtime.browser = null
  }
  for (const proc of [runtime.dsh, runtime.model]) {
    if (proc === null || proc === undefined) continue
    if (proc.exitInfo !== null) continue
    try {
      proc.child.kill('SIGTERM')
      const exited = await Promise.race([proc.exit.then(() => true), sleep(5000).then(() => false)])
      if (!exited) proc.child.kill('SIGKILL')
    } catch {}
  }
  runtime.dsh = null
  runtime.model = null
  rmSync(root, { recursive: true, force: true })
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

async function createProject(name, rootPath) {
  const created = await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name, rootPath }),
  })
  return created.project
}

async function openPluginPage(page, token) {
  await page.goto(runtime.origin + '/?token=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  await dismissDialogs(page)
  const pluginButton = page.getByRole('button', { name: '会话矩阵 Next', exact: true })
  await pluginButton.waitFor({ state: 'visible', timeout: 30000 })
  await pluginButton.click()
  await page.waitForSelector('.smn-v3-workbench, .smn-wb', { timeout: 30000 })
  await page.waitForTimeout(800)
  await dismissDialogs(page)
}

async function openStrategyPage(page, token, projectId) {
  await openPluginPage(page, token)
  await page.locator('#smn-project-select').selectOption(projectId)
  await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, projectId, { timeout: 30000 })
  await page.getByRole('tab', { name: '设置', exact: true }).click()
  if (await page.locator('.smn-settings-nav').isVisible().catch(() => false)) {
    await page.locator('.smn-settings-nav-item').filter({ hasText: '策略与自动化' }).click()
  } else {
    await page.locator('.smn-settings-segment').filter({ hasText: '策略与自动化' }).click()
  }
  await page.waitForSelector('#smn-settings-panel-strategy .smn-policy', { timeout: 30000 })
  await page.waitForSelector('.smn-budget-table', { timeout: 30000 })
  await page.waitForTimeout(1000)
  await scrollToTop(page)
}

async function measureLayout(page) {
  return page.evaluate(() => {
    const q = selector => document.querySelector(selector)
    const qa = selector => Array.from(document.querySelectorAll(selector))
    const box = element => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        top: Math.round(rect.top),
        left: Math.round(rect.left),
      }
    }
    const gridColumnCount = element => {
      if (!element) return 0
      const value = getComputedStyle(element).gridTemplateColumns
      return value && value !== 'none' ? value.split(' ').filter(Boolean).length : 0
    }
    const isVisible = element => Boolean(element && element.offsetParent !== null)
    const root = q('.smn-root')
    const main = q('.smn-settings-main')
    const panel = q('#smn-settings-panel-strategy')
    const policy = q('.smn-policy')
    const rows = qa('.smn-policy-row')
    const lastRow = rows[rows.length - 1]
    const sessions = lastRow ? lastRow.querySelector('.smn-policy-group') : null
    const budgetUsage = q('.smn-budget-usage')
    const budgetTable = q('.smn-budget-table')
    const budgetTableHead = q('.smn-budget-table-head')
    const seatRows = qa('.smn-budget-seat-row')
    const roleList = q('.smn-role-list')
    const roleRows = qa('.smn-role-row')
    const roleRowHeads = qa('.smn-role-row-head')
    const removeButton = q('.smn-role-row-head .smn-btn')
    const firstTwoRoleTops = roleRows.slice(0, 2).map(row => Math.round(row.getBoundingClientRect().top))
    const firstTwoRoleLefts = roleRows.slice(0, 2).map(row => Math.round(row.getBoundingClientRect().left))
    const policyInput = q('.smn-policy input[aria-label="允许自动新增成员席位"]')
    const budgetInput = q('.smn-budget input[aria-label="上下文高水位"]')
    const roleIdInput = q('.smn-role-catalog input[aria-label="角色 ID"]')
    const rootScrollWidth = root?.scrollWidth ?? 0
    const rootClientWidth = root?.clientWidth ?? 0
    const mainScrollWidth = main?.scrollWidth ?? 0
    const mainClientWidth = main?.clientWidth ?? 0
    const panelScrollWidth = panel?.scrollWidth ?? 0
    const panelClientWidth = panel?.clientWidth ?? 0
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      overflow: {
        document: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        root: rootScrollWidth > rootClientWidth + 1,
        main: mainScrollWidth > mainClientWidth + 1,
        panel: panelScrollWidth > panelClientWidth + 1,
        sizes: {
          document: [document.documentElement.scrollWidth, document.documentElement.clientWidth],
          root: [rootScrollWidth, rootClientWidth],
          main: [mainScrollWidth, mainClientWidth],
          panel: [panelScrollWidth, panelClientWidth],
        },
      },
      navigation: {
        navVisible: isVisible(q('.smn-settings-nav')),
        segmentsVisible: isVisible(q('.smn-settings-segments')),
        activeSegment: q('.smn-settings-segment[aria-selected="true"]')?.textContent.trim() ?? null,
      },
      copy: {
        strategyDesc: q('.smn-settings-desc')?.textContent.trim() ?? null,
      },
      policy: {
        height: box(policy)?.height ?? null,
        rowCount: rows.length,
        rowColumns: rows.map(row => gridColumnCount(row)),
        rowChildCounts: rows.map(row => row.children.length),
        sessionWidth: sessions ? Math.round(sessions.getBoundingClientRect().width) : null,
        sessionRowWidth: lastRow ? Math.round(lastRow.getBoundingClientRect().width) : null,
        visibleInputs: qa('.smn-policy input, .smn-policy select').filter(isVisible).length,
        checkboxLabel: q('.smn-policy label.smn-policy-check')?.textContent.trim() ?? null,
      },
      budget: {
        usageHeight: box(budgetUsage)?.height ?? null,
        tableExists: Boolean(budgetTable),
        tableAriaLabel: budgetTable?.getAttribute('aria-label') ?? null,
        tableHeadDisplay: budgetTableHead ? getComputedStyle(budgetTableHead).display : null,
        headColumns: qa('.smn-budget-table-head > span').length,
        seatRowCount: seatRows.length,
        seatRowColumnCounts: seatRows.map(row => gridColumnCount(row)),
        seatRowCellCounts: seatRows.map(row => row.children.length),
        seatNames: seatRows.map(row => row.querySelector('.smn-budget-seat-name')?.textContent.trim() ?? null),
        cellLabelDisplay: seatRows[0]?.querySelector('.smn-budget-cell-label')
          ? getComputedStyle(seatRows[0].querySelector('.smn-budget-cell-label')).display
          : null,
        contextHighWaterVisible: isVisible(budgetInput),
      },
      roles: {
        gridColumns: roleList ? getComputedStyle(roleList).gridTemplateColumns : null,
        gridColumnCount: gridColumnCount(roleList),
        count: roleRows.length,
        cardWidths: roleRows.slice(0, 2).map(row => Math.round(row.getBoundingClientRect().width)),
        firstTwoTops: firstTwoRoleTops,
        firstTwoLefts: firstTwoRoleLefts,
        headCount: roleRowHeads.length,
        removeButtonWidth: removeButton ? Math.round(removeButton.getBoundingClientRect().width) : null,
        firstCardWidth: roleRows[0] ? Math.round(roleRows[0].getBoundingClientRect().width) : null,
        roleIdInputVisible: isVisible(roleIdInput),
        roleIdValues: qa('.smn-role-catalog input[aria-label="角色 ID"]').map(input => input.value),
        capabilityValues: qa('.smn-role-catalog input[aria-label="角色能力"]').map(input => input.value),
        idTagCount: qa('.smn-role-id-tag').length,
      },
      heights: {
        policy: box(policy)?.height ?? null,
        budget: box(q('.smn-budget'))?.height ?? null,
        roles: box(q('.smn-role-catalog'))?.height ?? null,
        mainScrollHeight: main?.scrollHeight ?? null,
      },
      rootScrollHeight: root?.scrollHeight ?? null,
    }
  })
}

async function screenshot(page, name, options = {}) {
  await page.screenshot({ path: join(EVIDENCE_DIR, name), ...options })
  evidence.screenshots.push(name)
}

async function scrollToTop(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0)
    document.scrollingElement.scrollTop = 0
    for (const element of document.querySelectorAll('.smn-root')) element.scrollTop = 0
  })
  await page.waitForTimeout(300)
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
    if (runtime.dsh.exitInfo !== null) throw new Error('DSH exited early: ' + tail(runtime.dsh.getStderr() || runtime.dsh.getStdout()))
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

  evidence.environment = {
    node: process.version,
    dsh: dshVersion,
    platform: process.platform,
    arch: process.arch,
    profile: PROFILE,
    isolation: 'temporary DSH_HOME and project directory; loopback HTTP only; no launch token or cookie is written to evidence',
    command: 'node tests-e2e/strategy-layout/run.mjs',
  }

  const project = await createProject('策略与自动化排版验证', projectRoot)
  evidence.projectId = project.id
  for (const seat of [
    { sessionId: 'layout-session-backend-1', label: '后端 1', roles: ['backend'] },
    { sessionId: 'layout-session-backend-2', label: '后端 2', roles: ['backend'] },
    { sessionId: 'layout-session-frontend-1', label: '前端 1', roles: ['frontend'] },
    { sessionId: 'layout-session-review-1', label: '评审 1', roles: ['review'] },
    { sessionId: 'layout-session-coordinator-1', label: '协调者', roles: ['coordinator'] },
  ]) {
    await submitProjectCommand(project.id, 'seat.bind', {
      sessionId: seat.sessionId,
      label: seat.label,
      roles: seat.roles,
      capacity: { maxRuns: 1 },
    }, 'seat-' + seat.sessionId)
  }
  const seeded = await bootstrapProject(project.id)
  addCheck('隔离项目已绑定 5 个席位并保留 6 个默认角色', {
    seatCount: Object.values(seeded.snapshot.seats ?? {}).filter(seat => seat.state !== 'removed').length,
    roleCount: (seeded.snapshot.project.roleCatalog ?? []).length,
  }, {
    seatCount: 5,
    roleCount: 6,
  })

  const require = createRequire(PLAYWRIGHT_BASE)
  const { chromium } = require('playwright')
  runtime.browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
  runtime.page = await runtime.browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const page = runtime.page
  page.on('pageerror', error => { evidence.pageErrors.push(String(error)) })
  page.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })

  await openStrategyPage(page, token, project.id)
  await scrollToTop(page)

  const desktop = await measureLayout(page)
  evidence.layouts.desktop1440 = desktop
  addCheck('1440 宽调度策略为三组双列加整行会话与成员', {
    rowCount: desktop.policy.rowCount,
    rowColumns: desktop.policy.rowColumns,
    rowChildCounts: desktop.policy.rowChildCounts,
    sessionRowFullWidth: Math.abs(desktop.policy.sessionRowWidth - desktop.policy.sessionWidth) <= 2,
  }, {
    rowCount: 4,
    rowColumns: [2, 2, 2, 1],
    rowChildCounts: [2, 2, 2, 1],
    sessionRowFullWidth: true,
  })
  addCheck('1440 宽页面无横向溢出', desktop.overflow, {
    document: false,
    root: false,
    main: false,
    panel: false,
    sizes: desktop.overflow.sizes,
  })
  addCheck('1440 宽角色目录为两列卡片且移除按钮不拉满卡片', {
    gridColumnCount: desktop.roles.gridColumnCount,
    firstTwoSameRow: desktop.roles.firstTwoTops[0] === desktop.roles.firstTwoTops[1]
      && desktop.roles.firstTwoLefts[0] !== desktop.roles.firstTwoLefts[1],
    removeButtonNotFullWidth: desktop.roles.removeButtonWidth < desktop.roles.firstCardWidth * 0.5,
    cardCount: desktop.roles.count,
  }, {
    gridColumnCount: 2,
    firstTwoSameRow: true,
    removeButtonNotFullWidth: true,
    cardCount: 6,
  })
  addCheck('1440 宽角色目录以中文显示角色 ID 与能力', {
    roleIdValues: desktop.roles.roleIdValues,
    capabilityValues: desktop.roles.capabilityValues,
    idTagCount: desktop.roles.idTagCount,
  }, {
    roleIdValues: ['后端', '前端', '测试', '评审', '协调者', '成员'],
    capabilityValues: [
      '执行, 实现, 后端, 测试',
      '执行, 实现, 前端, 测试',
      '执行, 质量保障, 测试',
      '评审, 测试',
      '规划, 协调',
      '执行, 实现',
    ],
    idTagCount: 0,
  })
  addCheck('1440 宽预算用量为带列头的席位表格', {
    tableExists: desktop.budget.tableExists,
    tableAriaLabel: desktop.budget.tableAriaLabel,
    headColumns: desktop.budget.headColumns,
    seatRowCount: desktop.budget.seatRowCount,
    seatRowCellCounts: desktop.budget.seatRowCellCounts,
    seatNames: desktop.budget.seatNames,
  }, {
    tableExists: true,
    tableAriaLabel: '席位预算用量',
    headColumns: 4,
    seatRowCount: 5,
    seatRowCellCounts: [4, 4, 4, 4, 4],
    seatNames: ['后端 1', '后端 2', '前端 1', '评审 1', '协调者'],
  })
  addCheck('1440 宽策略页关键字段仍可见', {
    policyInputs: desktop.policy.visibleInputs > 0,
    budgetHighWaterVisible: desktop.budget.contextHighWaterVisible,
    roleIdInputVisible: desktop.roles.roleIdInputVisible,
  }, {
    policyInputs: true,
    budgetHighWaterVisible: true,
    roleIdInputVisible: true,
  })

  const policyCheckbox = page.locator('.smn-policy input[aria-label="允许自动新增成员席位"]')
  const beforeCheckbox = await policyCheckbox.isChecked()
  await policyCheckbox.click()
  const afterCheckbox = await policyCheckbox.isChecked()
  await policyCheckbox.click()
  const restoredCheckbox = await policyCheckbox.isChecked()
  addCheck('策略页“允许自动新增成员席位”仍可切换并恢复', {
    beforeCheckbox,
    afterCheckbox,
    restoredCheckbox,
  }, {
    beforeCheckbox,
    afterCheckbox: !beforeCheckbox,
    restoredCheckbox: beforeCheckbox,
  })

  await scrollToTop(page)
  await screenshot(page, 'strategy-layout-desktop.png')
  const tallHeight = Math.min(Math.max(desktop.rootScrollHeight + 120, 1600), 4200)
  await page.setViewportSize({ width: 1440, height: tallHeight })
  await page.waitForTimeout(700)
  await scrollToTop(page)
  await screenshot(page, 'strategy-layout-desktop-full.png')
  await page.locator('.smn-settings').screenshot({
    path: join(EVIDENCE_DIR, 'strategy-layout-settings.png'),
  })
  evidence.screenshots.push('strategy-layout-settings.png')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.waitForTimeout(500)

  for (const viewport of [
    { key: 'tablet768', width: 768, height: 900 },
    { key: 'mobile640', width: 640, height: 900 },
    { key: 'mobile390', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    await page.waitForTimeout(800)
    const layout = await measureLayout(page)
    evidence.layouts[viewport.key] = layout
    addCheck(viewport.width + ' 宽页面无横向溢出且策略行转为单列', {
      overflow: layout.overflow,
      rowColumns: layout.policy.rowColumns,
      navVisible: layout.navigation.navVisible,
      activeSegment: layout.navigation.activeSegment,
    }, {
      overflow: {
        document: false,
        root: false,
        main: false,
        panel: false,
        sizes: layout.overflow.sizes,
      },
      rowColumns: [1, 1, 1, 1],
      navVisible: false,
      activeSegment: '策略与自动化',
    })
    addCheck(viewport.width + ' 宽角色与预算布局按断点收敛', {
      roleColumnCount: layout.roles.gridColumnCount,
      roleCardsStacked: layout.roles.firstTwoTops[1] > layout.roles.firstTwoTops[0],
      removeButtonNotFullWidth: layout.roles.removeButtonWidth < layout.roles.firstCardWidth * 0.5,
      budgetHeadDisplay: layout.budget.tableHeadDisplay,
      budgetSeatRowColumns: layout.budget.seatRowColumnCounts,
      budgetCellLabelDisplay: layout.budget.cellLabelDisplay,
    }, {
      roleColumnCount: viewport.width <= 640 ? 1 : 2,
      roleCardsStacked: viewport.width <= 640,
      removeButtonNotFullWidth: true,
      budgetHeadDisplay: viewport.width <= 640 ? 'none' : 'grid',
      budgetSeatRowColumns: Array(layout.budget.seatRowCount).fill(viewport.width <= 640 ? 1 : 4),
      budgetCellLabelDisplay: viewport.width <= 640 ? 'block' : 'none',
    })
    if (viewport.key === 'mobile390') {
      await scrollToTop(page)
      await screenshot(page, 'strategy-layout-mobile.png')
      await page.locator('.smn-budget-usage').scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
      await screenshot(page, 'strategy-layout-mobile-budget.png')
      await page.locator('.smn-role-catalog').scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
      await screenshot(page, 'strategy-layout-mobile-roles.png')
      await scrollToTop(page)
    }
    if (viewport.key === 'mobile640') {
      await scrollToTop(page)
      await screenshot(page, 'strategy-layout-640.png')
    }
  }

  const darkContext = await runtime.browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark',
  })
  const darkPage = await darkContext.newPage()
  darkPage.on('pageerror', error => { evidence.pageErrors.push(String(error)) })
  darkPage.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })
  await openStrategyPage(darkPage, token, project.id)
  await scrollToTop(darkPage)
  const dark = await measureLayout(darkPage)
  evidence.layouts.desktopDark1440 = dark
  addCheck('1440 宽暗色主题布局与浅色一致且无横向溢出', {
    overflow: dark.overflow,
    rowColumns: dark.policy.rowColumns,
    roleColumnCount: dark.roles.gridColumnCount,
    tableHeadColumns: dark.budget.headColumns,
  }, {
    overflow: {
      document: false,
      root: false,
      main: false,
      panel: false,
      sizes: dark.overflow.sizes,
    },
    rowColumns: [2, 2, 2, 1],
    roleColumnCount: 2,
    tableHeadColumns: 4,
  })
  await screenshot(darkPage, 'strategy-layout-dark.png')
  await darkContext.close()

  addCheck('页面无 pageerror', evidence.pageErrors, [])
  addCheck('页面无 console error', evidence.consoleErrors, [])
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
    console.error('[strategy-layout] FAIL ' + check.name)
    console.error('  actual=' + JSON.stringify(check.actual))
    console.error('  expected=' + JSON.stringify(check.expected))
  }
  if (failure !== null) {
    console.error('[strategy-layout] ERROR ' + (failure?.stack ?? failure))
  } else if (failedChecks.length === 0) {
    console.error('[strategy-layout] ERROR an unclassified failure occurred')
  }
}
process.exitCode = exitCode
