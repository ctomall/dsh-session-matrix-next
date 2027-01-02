import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const EVIDENCE_DIR = join(HERE, 'evidence')
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PROFILE = 'next-quick-create'
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const MODEL_SERVER = join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')
const PLAYWRIGHT_BASE = process.env.SMN_QUICK_CREATE_PLAYWRIGHT_BASE
  || process.env.SMN_PLAYWRIGHT_BASE
  || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'

function readArg(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index !== -1 && typeof process.argv[index + 1] === 'string') return process.argv[index + 1]
  return fallback
}

const KEEP = process.argv.includes('--keep')
const OUT_ARG = readArg('--out', null)
const OUT_PATH = OUT_ARG === null ? join(EVIDENCE_DIR, 'quick-create-evidence.json') : resolve(process.cwd(), OUT_ARG)

const root = mkdtempSync(join(tmpdir(), 'smn-quick-create-'))
const homeDir = join(root, 'home')
const workDir = join(root, 'workspace')
mkdirSync(homeDir, { recursive: true })
mkdirSync(workDir, { recursive: true })
mkdirSync(EVIDENCE_DIR, { recursive: true })

const runtime = {
  model: null,
  dsh: null,
  browser: null,
  api: null,
  origin: null,
  modelPort: 0,
  dshPort: 0,
  projectId: null,
  objectiveId: null,
  sessionId: null,
  workItemId: null,
}

const evidence = {
  task: 'quick-create-input',
  startedAt: new Date().toISOString(),
  generatedAt: null,
  environment: null,
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
}

function line(message) {
  console.log('[quick-create] ' + message)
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
  return 'quick_' + label + '_' + operationCounter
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
    scriptedModel: { provider: 'scripted', model: 'scripted-model', transport: 'openai-completions', endpoint: 'loopback' },
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no launch token or cookie is written to evidence',
    command: 'node tests-e2e/quick-create/run.mjs',
  }

  const createdProject = await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name: '快速创建验证', rootPath: workDir }),
  })
  const project = createdProject.project
  runtime.projectId = project.id
  const objective = await submitProjectCommand(project.id, 'objective.create', {
    title: '快速创建验证目标',
    brief: '',
    risk: 'high',
  }, 'objective')
  runtime.objectiveId = objective.data.objectiveId

  const require = createRequire(PLAYWRIGHT_BASE)
  const { chromium } = require('playwright')
  runtime.browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
  const page = await runtime.browser.newPage({ viewport: { width: 1360, height: 920 } })
  page.on('pageerror', error => {
    evidence.pageErrors.push(String(error))
  })
  page.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })

  await page.goto(runtime.origin + '/?token=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  await dismissDialogs(page)
  await page.waitForTimeout(1000)

  await page.getByRole('button', { name: '添加工作区', exact: true }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: '编辑路径', exact: true }).first().click()
  const pathInput = page.getByRole('textbox', { name: '编辑路径' })
  await pathInput.fill(workDir.endsWith('/') ? workDir : workDir + '/')
  await pathInput.press('Enter')
  await page.waitForTimeout(900)
  await page.getByRole('button', { name: '打开', exact: true }).first().click()
  await page.waitForTimeout(1800)
  const workspaceRow = page.locator('[role="treeitem"]').filter({ hasText: /^workspace/ }).first()
  const newSessionRow = page.locator('[role="treeitem"]').filter({ hasText: /^新会话/ }).first()
  if (await newSessionRow.count()) {
    await newSessionRow.click()
    await page.waitForTimeout(800)
  } else if (await workspaceRow.count()) {
    await workspaceRow.click()
    await page.waitForTimeout(800)
  }

  const editor = page.locator('[contenteditable="true"]').first()
  await editor.waitFor({ state: 'visible', timeout: 15000 })
  await editor.click()
  await page.keyboard.type('快检验证会话')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1200)

  const session = await waitFor('nonblank UI session after first message', async () => {
    const list = await runtime.api.request('/session-matrix-next/api/core/sessions')
    const items = Array.isArray(list.items) ? list.items : []
    const candidates = items.filter(item => (
      String(item.cwd ?? '').replace(/\/$/, '') === workDir.replace(/\/$/, '')
      && item.projections?.values?.sessionListMetadata?.blank === false
    ))
    if (candidates.length === 0) return null
    candidates.sort((left, right) => Number(right.updatedAt ?? 0) - Number(left.updatedAt ?? 0))
    return candidates[0]
  }, 60000, 500)
  runtime.sessionId = session.sessionId

  await page.waitForTimeout(1500)
  addCheck('未绑定项目的会话不显示创建任务按钮', {
    triggerCount: await page.locator('[data-smn-quick-create-trigger]').count(),
  }, {
    triggerCount: 0,
  })

  const bound = await submitProjectCommand(project.id, 'seat.bind', {
    sessionId: session.sessionId,
    label: '主控',
    roles: ['member'],
    capacity: { maxRuns: 1 },
  }, 'bind')
  const sessionWork = await runtime.api.request(
    '/session-matrix-next/api/core/session-work?sessionId=' + encodeURIComponent(session.sessionId),
  )
  addCheck('真实 DSH 会话绑定到主控席位且 session-work 可见', {
    bound: sessionWork.bound,
    projectId: sessionWork.project?.id,
    seatLabel: sessionWork.seat?.label,
    seatId: sessionWork.seat?.id === bound.data.seatId,
  }, {
    bound: true,
    projectId: project.id,
    seatLabel: '主控',
    seatId: true,
  })

  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(3000)
  await dismissDialogs(page)
  await page.waitForTimeout(800)
  const trigger = page.locator('[data-smn-quick-create-trigger]')
  let triggerVisible = false
  try {
    await trigger.first().waitFor({ state: 'visible', timeout: 8000 })
    triggerVisible = true
  } catch {}
  if (!triggerVisible) {
    const title = session.projections?.values?.title ?? ''
    if (title.length > 0) {
      const row = page.locator('[role="treeitem"]').filter({ hasText: title }).first()
      if (await row.count()) {
        await row.click()
        await page.waitForTimeout(900)
      }
    }
  }
  try {
    await trigger.first().waitFor({ state: 'visible', timeout: 5000 })
    triggerVisible = true
  } catch {}
  if (!triggerVisible) {
    await page.screenshot({ path: join(EVIDENCE_DIR, 'quick-create-no-trigger.png') })
    throw new Error('bound session does not show the create-task trigger')
  }

  addCheck('已绑定会话的输入区显示创建任务按钮', {
    triggerCount: await trigger.count(),
    label: (await trigger.first().innerText()).trim(),
    title: await trigger.first().getAttribute('title'),
  }, {
    triggerCount: 1,
    label: '创建任务',
    title: '用当前输入创建会话矩阵任务',
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'quick-create-trigger.png') })
  evidence.screenshots.push('quick-create-trigger.png')

  const editor2 = page.locator('[contenteditable="true"]').first()
  await editor2.click()
  await page.keyboard.type('验证快速创建任务')
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('补充说明：从主控会话创建')
  await page.waitForTimeout(400)
  await trigger.first().click()
  await page.waitForSelector('[data-smn-quick-create-panel]', { timeout: 15000 })
  await page.waitForTimeout(700)

  const panel = page.locator('[data-smn-quick-create-panel]')
  const titleValue = await page.getByLabel('任务标题').inputValue()
  const briefValue = await page.getByLabel('任务说明').inputValue()
  const objectiveText = await page.getByLabel('任务所属目标').locator('option:checked').textContent()
  const panelText = await panel.innerText()
  const createButton = panel.getByRole('button', { name: '创建任务', exact: true })
  const roleOptions = await page.getByLabel('任务执行角色').locator('option').evaluateAll(options => options.map(option => option.value))
  const roleOptionTexts = await page.getByLabel('任务执行角色').locator('option').evaluateAll(options => options.map(option => option.textContent.trim()))
  addCheck('面板预填当前输入并默认选中最新的高风险目标', {
    title: titleValue,
    brief: briefValue,
    objective: objectiveText,
    createDisabled: await createButton.isDisabled(),
    gateHint: panelText.includes('按当前门禁策略，新任务需要在执行前和执行完成后由你审批。'),
  }, {
    title: '验证快速创建任务',
    brief: '补充说明：从主控会话创建',
    objective: '快速创建验证目标 · 高风险',
    createDisabled: true,
    gateHint: true,
  })
  addCheck('执行角色只提供具备 execute 能力的角色并显示中文角色名', {
    values: roleOptions,
    labels: roleOptionTexts,
  }, {
    values: ['', 'backend', 'frontend', 'qa', 'member'],
    labels: ['不限角色', '后端', '前端', '测试', '成员'],
  })
  addCheck('创建任务不会自动发送输入框内容', {
    draftStillPresent: (await editor2.innerText()).includes('补充说明：从主控会话创建'),
  }, {
    draftStillPresent: true,
  })

  await page.getByLabel('任务验收标准').fill('人工验收通过')
  await page.getByLabel('任务执行角色').selectOption('backend')
  await page.waitForTimeout(200)
  addCheck('填写必填验收标准后可以创建任务', {
    createDisabled: await createButton.isDisabled(),
  }, {
    createDisabled: false,
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'quick-create-panel.png') })
  evidence.screenshots.push('quick-create-panel.png')

  await createButton.click()
  await page.waitForSelector('.smn-qc-success', { timeout: 20000 })
  const successText = await page.locator('.smn-qc-success').innerText()
  const boot = await bootstrapProject(project.id)
  const created = Object.values(boot.snapshot.workItems ?? {}).find(item => item.objectiveId === runtime.objectiveId)
  if (created === undefined) throw new Error('work item was not created under the selected objective')
  runtime.workItemId = created.id
  addCheck('面板显示任务创建成功', {
    includesSuccess: successText.includes('任务已创建'),
    hasOpenLink: successText.includes('在目标页查看'),
  }, {
    includesSuccess: true,
    hasOpenLink: true,
  })
  addCheck('创建的工作项持久化了目标、标题、说明、验收标准与角色', {
    objectiveId: created.objectiveId,
    title: created.title,
    brief: created.brief,
    acceptanceCriteria: created.acceptanceCriteria,
    requiredRole: created.requiredRole,
    risk: created.risk,
    requiresApproval: created.requiresApproval,
  }, {
    objectiveId: runtime.objectiveId,
    title: '验证快速创建任务',
    brief: '补充说明：从主控会话创建',
    acceptanceCriteria: ['人工验收通过'],
    requiredRole: 'backend',
    risk: 'medium',
    requiresApproval: false,
  })
  addCheck('高风险目标按门禁进入待人工审批状态', {
    state: created.state,
    waitingOnKind: created.waitingOn?.kind,
  }, {
    state: 'waiting_human',
    waitingOnKind: 'gate',
  })
  addCheck('任务创建后输入框内容保持不变', {
    hasTitle: (await editor2.innerText()).includes('验证快速创建任务'),
    hasBrief: (await editor2.innerText()).includes('补充说明：从主控会话创建'),
  }, {
    hasTitle: true,
    hasBrief: true,
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'quick-create-success.png') })
  evidence.screenshots.push('quick-create-success.png')

  await panel.getByRole('button', { name: '在目标页查看', exact: true }).click()
  await page.waitForTimeout(2500)
  const itemPage = page.locator('.smn-v3-item-page')
  await itemPage.waitFor({ state: 'visible', timeout: 15000 })
  const itemPageText = await itemPage.innerText()
  const hash = await page.evaluate(() => window.location.hash)
  addCheck('创建成功后可跳转到目标页的工作项详情', {
    hashHasItem: hash.includes('item=' + runtime.workItemId),
    pageHasTitle: itemPageText.includes('验证快速创建任务'),
    pageHasGate: itemPageText.includes('人工门禁'),
    pageHasAcceptance: itemPageText.includes('人工验收通过'),
    panelClosed: (await page.locator('[data-smn-quick-create-panel]').count()) === 0,
  }, {
    hashHasItem: true,
    pageHasTitle: true,
    pageHasGate: true,
    pageHasAcceptance: true,
    panelClosed: true,
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'quick-create-detail.png') })
  evidence.screenshots.push('quick-create-detail.png')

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
    console.error('[quick-create] FAIL ' + check.name)
    console.error('  actual=' + JSON.stringify(check.actual))
    console.error('  expected=' + JSON.stringify(check.expected))
  }
  if (failure !== null) {
    console.error('[quick-create] ERROR ' + (failure?.stack ?? failure))
  } else if (failedChecks.length === 0) {
    console.error('[quick-create] ERROR an unclassified failure occurred')
  }
}
process.exitCode = exitCode
