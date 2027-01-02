import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  formatConstraintJson,
  parseConstraintDocument,
  stripConstraintBlock,
  upsertConstraintBlock,
} from '../../host/domain/constraint-file.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const EVIDENCE_DIR = join(HERE, 'evidence')
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PROFILE = 'next-constraints-file'
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const MODEL_SERVER = join(REPO_ROOT, 'tests-e2e/m1-8/model-server.mjs')
const PLAYWRIGHT_BASE = process.env.SMN_CONSTRAINTS_PLAYWRIGHT_BASE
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
const OUT_PATH = OUT_ARG === null
  ? join(EVIDENCE_DIR, 'constraints-file-evidence.json')
  : resolve(process.cwd(), OUT_ARG)

const root = mkdtempSync(join(tmpdir(), 'smn-constraints-file-'))
const homeDir = join(root, 'home')
const projectADir = join(root, 'project-a')
const projectBDir = join(root, 'project-b')
const projectCDir = join(root, 'project-c')
for (const directory of [homeDir, projectADir, projectBDir, projectCDir]) {
  mkdirSync(directory, { recursive: true })
}
const projectA = realpathSync(projectADir)
const projectB = realpathSync(projectBDir)
const projectC = realpathSync(projectCDir)
const originalProse = '# 项目规范\n\n编辑前先阅读本文件。\n'
const initialB = upsertConstraintBlock('# 初始项目规范\n', [
  { id: 'c-initial', type: 'gate', title: '初始门禁', gateStage: 'execution' },
]).text
writeFileSync(join(projectA, 'AGENTS.md'), originalProse, 'utf8')
writeFileSync(join(projectB, 'AGENTS.md'), initialB, 'utf8')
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
  projects: { a: null, b: null, c: null },
}

const evidence = {
  task: 'constraints-file',
  startedAt: new Date().toISOString(),
  generatedAt: null,
  environment: null,
  projects: null,
  checks: [],
  screenshots: [],
  pageErrors: [],
  consoleErrors: [],
}

function line(message) {
  console.log('[constraints-file] ' + message)
}

function tail(text) {
  return String(text ?? '').slice(-4000)
}

function sleep(ms) {
  return new Promise(resolveSleep => setTimeout(resolveSleep, ms))
}

function hash(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex')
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
  return 'constraint_file_' + label + '_' + operationCounter
}

function projectPath(projectId) {
  return '/session-matrix-next/api/core/commands?projectId=' + encodeURIComponent(projectId)
}

async function bootstrapProject(projectId) {
  return runtime.api.request(
    '/session-matrix-next/api/core/bootstrap?projectId=' + encodeURIComponent(projectId),
  )
}

async function statusForProject(projectId, query = '') {
  return runtime.api.request(
    '/session-matrix-next/api/core/constraints-file?projectId=' + encodeURIComponent(projectId) + query,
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

async function rejectingCommand(projectId, type, payload) {
  const view = await bootstrapProject(projectId)
  try {
    await runtime.api.request(projectPath(projectId), {
      method: 'POST',
      body: JSON.stringify({
        type,
        operationId: operationId('reject'),
        expectedRevision: view.revision,
        payload,
      }),
    })
    return { accepted: true, code: null, status: 200 }
  } catch (error) {
    return { accepted: false, code: error.code ?? null, status: error.status ?? null }
  }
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

async function createProject(name, rootPath) {
  const created = await runtime.api.request('/session-matrix-next/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name, rootPath }),
  })
  return created.project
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
    isolation: 'temporary DSH_HOME and temporary project directories; loopback HTTP only; no launch token or cookie is written to evidence',
    command: 'node tests-e2e/constraints-file/run.mjs',
  }

  const createdA = await createProject('约束文件验证 A', projectA)
  const createdB = await createProject('约束文件验证 B', projectB)
  const createdC = await createProject('约束文件验证 C', projectC)
  runtime.projects = { a: createdA.id, b: createdB.id, c: createdC.id }
  evidence.projects = { ...runtime.projects }

  const bootA0 = await bootstrapProject(createdA.id)
  const statusA0 = await statusForProject(createdA.id)
  const bootB0 = await bootstrapProject(createdB.id)
  const statusB0 = await statusForProject(createdB.id)
  const bootC0 = await bootstrapProject(createdC.id)
  const statusC0 = await statusForProject(createdC.id)
  addCheck('项目 AGENTS.md 无约束块时保留文件与聚合并显示 block_missing', {
    status: statusA0.status,
    hasBlock: statusA0.hasBlock,
    constraintCount: bootA0.snapshot.project.constraints.length,
    fileUnchanged: readFileSync(join(projectA, 'AGENTS.md'), 'utf8') === originalProse,
    bootstrapStatus: bootA0.constraintsFile?.status ?? null,
  }, {
    status: 'block_missing',
    hasBlock: false,
    constraintCount: 0,
    fileUnchanged: true,
    bootstrapStatus: 'block_missing',
  })
  addCheck('项目创建时自动读取 AGENTS.md 约束块', {
    status: statusB0.status,
    constraintIds: bootB0.snapshot.project.constraints.map(constraint => constraint.id),
    hashFieldPresent: typeof bootB0.snapshot.project.constraints[0]?.gateStage === 'string',
    fileUnchanged: readFileSync(join(projectB, 'AGENTS.md'), 'utf8') === initialB,
  }, {
    status: 'synced',
    constraintIds: ['c-initial'],
    hashFieldPresent: true,
    fileUnchanged: true,
  })
  addCheck('AGENTS.md 不存在且聚合为空时不自动创建文件', {
    status: statusC0.status,
    exists: statusC0.exists,
    constraintCount: bootC0.snapshot.project.constraints.length,
    fileMissing: !existsSync(join(projectC, 'AGENTS.md')),
  }, {
    status: 'file_missing',
    exists: false,
    constraintCount: 0,
    fileMissing: true,
  })

  const require = createRequire(PLAYWRIGHT_BASE)
  const { chromium } = require('playwright')
  runtime.browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
  runtime.page = await runtime.browser.newPage({ viewport: { width: 1360, height: 920 } })
  const page = runtime.page
  page.on('pageerror', error => { evidence.pageErrors.push(String(error)) })
  page.on('console', message => {
    if (message.type() === 'error') evidence.consoleErrors.push(message.text())
  })

  await page.goto(runtime.origin + '/?token=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  await dismissDialogs(page)
  await page.waitForTimeout(1000)
  const pluginButton = page.getByRole('button', { name: '会话矩阵 Next', exact: true })
  await pluginButton.waitFor({ state: 'visible', timeout: 30000 })
  await pluginButton.click()
  await page.waitForSelector('.smn-v3-workbench, .smn-wb', { timeout: 30000 })
  await page.waitForTimeout(800)
  await dismissDialogs(page)
  await page.locator('#smn-project-select').selectOption(createdA.id)
  await page.waitForFunction(expected => document.querySelector('#smn-project-select')?.value === expected, createdA.id, { timeout: 30000 })
  await page.getByRole('tab', { name: '设置', exact: true }).click()
  await page.locator('.smn-settings-nav-item').filter({ hasText: '项目规约' }).click()
  await page.waitForSelector('.smn-constraint-file-row', { timeout: 30000 })
  const initialRowText = await page.locator('.smn-constraint-file-row').innerText()
  addCheck('项目规约面板显示 AGENTS.md 来源与未配置约束块状态', {
    hasSource: initialRowText.includes('约束来源 AGENTS.md'),
    hasBlockMissing: initialRowText.includes('尚未配置约束块'),
  }, {
    hasSource: true,
    hasBlockMissing: true,
  })

  await page.getByRole('button', { name: '新增约束', exact: true }).click()
  await page.waitForSelector('.smn-constraint-drawer-form:not([hidden])', { timeout: 30000 })
  const drawer = page.locator('.smn-constraint-drawer-form')
  await drawer.getByLabel('约束类型').selectOption('guideline')
  await drawer.getByLabel('约束标题').fill('阅读项目规范')
  await drawer.getByLabel('规范文档路径').fill('AGENTS.md')
  await drawer.getByRole('button', { name: '添加约束', exact: true }).click()
  await page.waitForFunction(() => document.querySelector('.smn-constraint-drawer-form')?.hidden === true, null, { timeout: 30000 })
  const savedA = await waitFor('structured constraint saved to AGENTS.md', async () => {
    const boot = await bootstrapProject(createdA.id)
    const constraint = boot.snapshot.project.constraints.find(entry => entry.title === '阅读项目规范')
    if (constraint === undefined) return null
    const fileText = readFileSync(join(projectA, 'AGENTS.md'), 'utf8')
    if (!fileText.includes('session-matrix:constraints:begin')) return null
    return { boot, constraint, fileText }
  }, 20000, 300)
  const parsedA1 = parseConstraintDocument(savedA.fileText)
  addCheck('结构化表单新增 guideline 写回 AGENTS.md 且自引用哈希按块外正文计算', {
    fileHasBlock: parsedA1.present,
    fileConstraintCount: parsedA1.constraints?.length ?? 0,
    proseRoundTrip: stripConstraintBlock(savedA.fileText) === originalProse,
    docRefPath: savedA.constraint.docRef?.path ?? null,
    docRefHash: savedA.constraint.docRef?.hash ?? null,
    expectedHash: hash(originalProse),
  }, {
    fileHasBlock: true,
    fileConstraintCount: 1,
    proseRoundTrip: true,
    docRefPath: 'AGENTS.md',
    docRefHash: hash(originalProse),
    expectedHash: hash(originalProse),
  })
  await page.waitForFunction(() => document.querySelector('.smn-constraint-file-row')?.textContent?.includes('已同步'), null, { timeout: 20000 })
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.smn-constraint-item')).some(item => item.textContent.includes('阅读项目规范')), null, { timeout: 20000 })
  const syncedRowText = await page.locator('.smn-constraint-file-row').innerText()
  const structuredListText = await page.locator('.smn-constraint').innerText()
  addCheck('面板在写回后显示已同步与新增约束', {
    hasSynced: syncedRowText.includes('已同步'),
    hasConstraint: structuredListText.includes('阅读项目规范'),
    hasDocRef: structuredListText.includes('文档 AGENTS.md'),
  }, {
    hasSynced: true,
    hasConstraint: true,
    hasDocRef: true,
  })
  const blockA1 = await statusForProject(createdA.id, '&includeBlock=1')
  addCheck('约束文件接口支持读取可编辑 JSON 块', {
    hasJsonText: typeof blockA1.jsonText === 'string' && blockA1.jsonText.includes('阅读项目规范'),
    status: blockA1.status,
  }, {
    hasJsonText: true,
    status: 'synced',
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'constraints-file-structured.png') })
  evidence.screenshots.push('constraints-file-structured.png')

  const parsedFileBeforeExternal = parseConstraintDocument(readFileSync(join(projectA, 'AGENTS.md'), 'utf8'))
  const externalText = upsertConstraintBlock(originalProse, [
    ...parsedFileBeforeExternal.constraints,
    { id: 'c-external', type: 'deny', title: '外部禁止', tool: 'bash', pattern: 'rm -rf' },
  ]).text
  writeFileSync(join(projectA, 'AGENTS.md'), externalText, 'utf8')
  const externalSynced = await waitFor('external AGENTS.md edit imported', async () => {
    const boot = await bootstrapProject(createdA.id)
    const constraint = boot.snapshot.project.constraints.find(entry => entry.id === 'c-external')
    if (constraint === undefined) return null
    const status = await statusForProject(createdA.id)
    return status.status === 'synced' ? { boot, constraint, status } : null
  }, 20000, 300)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.smn-constraint-item')).some(item => item.textContent.includes('外部禁止')), null, { timeout: 20000 })
  addCheck('外部修改 AGENTS.md 后自动同步到聚合与面板', {
    status: externalSynced.status.status,
    fileConstraintCount: parseConstraintDocument(readFileSync(join(projectA, 'AGENTS.md'), 'utf8')).constraints.length,
    aggregateCount: externalSynced.boot.snapshot.project.constraints.length,
    hasExternalInPanel: (await page.locator('.smn-constraint').innerText()).includes('外部禁止'),
  }, {
    status: 'synced',
    fileConstraintCount: 2,
    aggregateCount: 2,
    hasExternalInPanel: true,
  })

  await page.getByRole('button', { name: '编辑约束块', exact: true }).click()
  const rawForm = page.locator('.smn-constraint-raw-form')
  await rawForm.waitFor({ state: 'visible', timeout: 30000 })
  await page.waitForFunction(() => {
    const textarea = document.querySelector('.smn-constraint-raw-form textarea')
    return textarea && textarea.value.length > 0
  }, null, { timeout: 20000 })
  const rawTextarea = rawForm.getByLabel('约束块 JSON')
  await rawTextarea.fill('{"constraints":[}')
  await rawForm.getByRole('button', { name: '保存约束块', exact: true }).click()
  await page.waitForFunction(() => {
    const error = document.querySelector('.smn-constraint-raw-form .smn-error')
    return error && error.textContent.includes('JSON 解析失败')
  }, null, { timeout: 10000 })
  addCheck('原文编辑器拒绝非法 JSON 且不改写文件', {
    rawVisible: await rawForm.isVisible(),
    fileUnchanged: readFileSync(join(projectA, 'AGENTS.md'), 'utf8') === externalText,
    errorShown: (await rawForm.locator('.smn-error').innerText()).includes('JSON 解析失败'),
  }, {
    rawVisible: true,
    fileUnchanged: true,
    errorShown: true,
  })

  const rawConstraints = [
    ...parseConstraintDocument(readFileSync(join(projectA, 'AGENTS.md'), 'utf8')).constraints,
    { id: 'c-raw', type: 'gate', title: '原文门禁', gateStage: 'completion' },
  ]
  await rawTextarea.fill(formatConstraintJson(rawConstraints))
  await page.screenshot({ path: join(EVIDENCE_DIR, 'constraints-file-raw-editor.png') })
  evidence.screenshots.push('constraints-file-raw-editor.png')
  await rawForm.getByRole('button', { name: '保存约束块', exact: true }).click()
  await page.waitForFunction(() => {
    const form = document.querySelector('.smn-constraint-raw-form')
    return !form || form.hidden
  }, null, { timeout: 30000 })
  const rawSaved = await waitFor('raw constraint block saved', async () => {
    const boot = await bootstrapProject(createdA.id)
    const constraint = boot.snapshot.project.constraints.find(entry => entry.id === 'c-raw')
    if (constraint === undefined) return null
    const fileText = readFileSync(join(projectA, 'AGENTS.md'), 'utf8')
    const parsed = parseConstraintDocument(fileText)
    if (!parsed.constraints?.some(entry => entry.id === 'c-raw')) return null
    return { boot, constraint, fileText, parsed }
  }, 20000, 300)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.smn-constraint-item')).some(item => item.textContent.includes('原文门禁')), null, { timeout: 20000 })
  addCheck('原文编辑器保存约束块并保留 AGENTS.md 正文', {
    fileHasRaw: rawSaved.parsed.constraints.some(entry => entry.id === 'c-raw'),
    aggregateHasRaw: rawSaved.boot.snapshot.project.constraints.some(entry => entry.id === 'c-raw'),
    proseRoundTrip: stripConstraintBlock(rawSaved.fileText) === originalProse,
    panelHasRaw: (await page.locator('.smn-constraint').innerText()).includes('原文门禁'),
  }, {
    fileHasRaw: true,
    aggregateHasRaw: true,
    proseRoundTrip: true,
    panelHasRaw: true,
  })
  await page.screenshot({ path: join(EVIDENCE_DIR, 'constraints-file-after-raw-save.png') })
  evidence.screenshots.push('constraints-file-after-raw-save.png')

  const legacy = await rejectingCommand(createdA.id, 'constraint.create', {
    constraint: { type: 'gate', title: '旧命令不应写入', gateStage: 'execution' },
  })
  addCheck('约束块为文件来源后旧约束命令被拒绝', legacy, {
    accepted: false,
    code: 'constraint_file_managed',
    status: 409,
  })

  const exportedC = await submitProjectCommand(createdC.id, 'constraint.create', {
    constraint: { type: 'gate', title: '首次导出门禁', gateStage: 'execution' },
  }, 'export')
  const exportedFile = existsSync(join(projectC, 'AGENTS.md')) ? readFileSync(join(projectC, 'AGENTS.md'), 'utf8') : ''
  const exportedParsed = parseConstraintDocument(exportedFile)
  const statusCAfter = await statusForProject(createdC.id)
  addCheck('文件不存在时首次聚合约束自动导出为 AGENTS.md 约束块', {
    writeOk: exportedC.ok === true,
    fileExists: existsSync(join(projectC, 'AGENTS.md')),
    fileConstraintCount: exportedParsed.constraints?.length ?? 0,
    status: statusCAfter.status,
    aggregateHasExport: (await bootstrapProject(createdC.id)).snapshot.project.constraints.some(entry => entry.title === '首次导出门禁'),
  }, {
    writeOk: true,
    fileExists: true,
    fileConstraintCount: 1,
    status: 'synced',
    aggregateHasExport: true,
  })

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
    console.error('[constraints-file] FAIL ' + check.name)
    console.error('  actual=' + JSON.stringify(check.actual))
    console.error('  expected=' + JSON.stringify(check.expected))
  }
  if (failure !== null) {
    console.error('[constraints-file] ERROR ' + (failure?.stack ?? failure))
  } else if (failedChecks.length === 0) {
    console.error('[constraints-file] ERROR an unclassified failure occurred')
  }
}
process.exitCode = exitCode
