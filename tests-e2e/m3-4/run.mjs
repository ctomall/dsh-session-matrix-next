import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const OLD_COMMIT = process.env.SMN_M34_OLD_COMMIT || 'c2b52a9'
const PROFILE = 'next-m34'
const PROJECT_ID = 'project_default'
const PLUGIN_NAME = 'dsh-session-matrix-next'
const PLAYWRIGHT_BASE = process.env.SMN_M34_PLAYWRIGHT_BASE || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const skipUi = args.includes('--skip-ui')
const outIndex = args.indexOf('--out')
const OUT_PATH = outIndex >= 0 && args[outIndex + 1]
  ? resolve(args[outIndex + 1])
  : join(HERE, 'evidence', 'm3-4-upgrade-evidence.json')

let workDir = null
let homeDir = null
let logDir = null
let shotDir = null
let oldPluginDir = null
let coreStoragePath = null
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
  console.log('[m3-4] ' + (entry.passed ? 'pass' : 'FAIL') + ': ' + name + (entry.detail && !entry.passed ? ' :: ' + entry.detail : ''))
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
  evidence.finishedAt = new Date().toISOString()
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
  const result = spawnSync(command, commandArgs, {
    encoding: 'utf8',
    timeout: 240000,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(command + ' ' + commandArgs.join(' ') + ' failed: ' + tail(result.stderr || result.stdout))
  }
  return result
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

function makeOldCheckout() {
  oldPluginDir = join(workDir, 'old-plugin')
  mkdirSync(oldPluginDir, { recursive: true })
  const archive = spawnSync('git', ['-C', REPO_ROOT, 'archive', OLD_COMMIT], { maxBuffer: 200 * 1024 * 1024 })
  if (archive.error) throw archive.error
  if (archive.status !== 0) throw new Error('git archive failed for ' + OLD_COMMIT + ': ' + tail(archive.stderr))
  const tar = spawnSync('tar', ['-x', '-C', oldPluginDir], { input: archive.stdout })
  if (tar.error) throw tar.error
  if (tar.status !== 0) throw new Error('tar failed: ' + tail(tar.stderr))
  symlinkSync(join(REPO_ROOT, 'node_modules'), join(oldPluginDir, 'node_modules'), 'dir')
  return { dir: oldPluginDir, commit: OLD_COMMIT }
}

function createProfile() {
  runSync(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  switchPlugin(oldPluginDir)
  const packagePath = join(homeDir, 'profiles', PROFILE, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
}

function switchPlugin(targetDir) {
  const result = runSync(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', 'link:' + targetDir], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  const linkPath = join(homeDir, 'profiles', PROFILE, 'node_modules', PLUGIN_NAME)
  const real = realpathSync(linkPath)
  if (resolve(real) !== resolve(targetDir)) {
    throw new Error('profile plugin link points to ' + real + ', expected ' + targetDir)
  }
  return { output: tail(result.stdout + result.stderr), link: real }
}

function startDsh() {
  return new Promise(async (resolveStart, rejectStart) => {
    try {
      await waitPortFree(dshPort)
      const outPath = join(logDir, 'dsh-' + Date.now() + '.out.log')
      const errPath = join(logDir, 'dsh-' + Date.now() + '.err.log')
      const outStream = createWriteStream(outPath)
      const errStream = createWriteStream(errPath)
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
        outPath,
        errPath,
        exit,
        exitInfo: null,
        startedAt: Date.now(),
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

  async request(path, { method = 'GET', body } = {}) {
    const response = await fetch(this.origin + '/session-matrix-next/api' + path, {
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
}

async function waitForCore(api) {
  return await waitFor('plugin core bootstrap', async () => {
    try {
      const boot = await api.request('/core/bootstrap')
      return boot && boot.snapshot ? boot : null
    } catch (error) {
      if (error.code === 'not_found' || error.status === 404) return null
      throw error
    }
  }, 60000, 500)
}

// Startup reconciliation can append one timer.reconciled audit event while the
// Owner API is already reachable. Retry the same operation id with the fresh
// revision, matching the panel's stale-revision retry behavior.
async function writeWithRevisionRetry(ownerApi, makeBody) {
  let lastError = null
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const boot = await ownerApi.request('/core/bootstrap')
    try {
      return await ownerApi.request('/core/commands', {
        method: 'POST',
        body: makeBody(boot.revision),
      })
    } catch (error) {
      if (error.code !== 'stale_revision') throw error
      lastError = error
      await sleep(150)
    }
  }
  throw lastError ?? new Error('writeWithRevisionRetry exhausted')
}

function summarizeBootstrap(boot) {
  const snapshot = boot.snapshot
  const items = {}
  for (const [id, item] of Object.entries(snapshot.workItems ?? {})) {
    items[id] = {
      title: item.title,
      state: item.state,
      requiresApproval: item.requiresApproval ?? false,
      risk: item.risk ?? null,
    }
  }
  const exceptions = Object.values(snapshot.exceptions ?? {})
    .map(exception => ({
      id: exception.id,
      kind: exception.kind,
      state: exception.state,
      reason: exception.reason ?? null,
      workItemId: exception.workItemId ?? null,
    }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)))
  return {
    revision: boot.revision,
    lastSeq: boot.lastSeq,
    schedule: snapshot.project?.schedule ?? null,
    pauseReason: snapshot.project?.pauseReason ?? null,
    policy: {
      assignment: snapshot.policy?.assignment ?? null,
      review: snapshot.policy?.review ?? null,
      retry: snapshot.policy?.retry ?? null,
      budgets: snapshot.policy?.budgets ?? null,
      gates: snapshot.policy?.gates ?? null,
      retention: snapshot.policy?.retention ?? null,
    },
    objectives: Object.values(snapshot.objectives ?? {})
      .map(objective => ({ id: objective.id, title: objective.title }))
      .sort((left, right) => String(left.id).localeCompare(String(right.id))),
    items,
    exceptions,
  }
}

function stateOnly(summary) {
  const { revision, lastSeq, ...rest } = summary
  // New optional policy fields are backfilled with defaults when an older
  // projection is loaded. Compare the effective assignment lease setting so
  // the migration/preservation checks keep their original scope.
  if (rest.policy?.assignment) {
    return {
      ...rest,
      policy: {
        ...rest.policy,
        assignment: {
          ...rest.policy.assignment,
          claimTimeoutMs: rest.policy.assignment.claimTimeoutMs ?? 120_000,
        },
      },
    }
  }
  return rest
}

function coreFile() {
  return JSON.parse(readFileSync(coreStoragePath, 'utf8'))
}

function projectRecord(document = coreFile()) {
  return document?.tables?.projects?.['project/' + PROJECT_ID]
}

function migrationRecord(document = coreFile()) {
  return document?.tables?.projects?.['data-migration/' + PROJECT_ID]
}

function migrationBackup(document = coreFile()) {
  return document?.tables?.projects?.['data-migration-backup/' + PROJECT_ID]
}

function writeCoreDocument(document) {
  writeFileSync(coreStoragePath, JSON.stringify(document, null, 2) + '\n')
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
  await page.waitForTimeout(1200)
  await dismissDialogs(page)
}

async function openDiagnostics(page) {
  await page.getByRole('tab', { name: '设置', exact: true }).click()
  await page.waitForSelector('.smn-settings-wrap', { timeout: 20000 })
  await page.waitForTimeout(800)
  const segment = page.locator('.smn-settings-segment', { hasText: '诊断' })
  const navItem = page.locator('.smn-settings-nav-item', { hasText: '诊断' })
  if (await segment.isVisible().catch(() => false)) await segment.click()
  else await navItem.click()
  await page.waitForSelector('.smn-diag-data-version-title', { timeout: 30000 })
  await page.waitForTimeout(500)
}

async function readDiagnosticsUi(page) {
  return await page.evaluate(() => {
    const version = document.querySelector('.smn-diag-data-version-title')
    const help = document.querySelector('.smn-diag-data-version .smn-diagnostic-sub')
    const actions = Array.from(document.querySelectorAll('button[aria-label^="执行："]')).map(button => button.getAttribute('aria-label'))
    return {
      version: version ? version.textContent.replace(/\s+/g, ' ').trim() : null,
      help: help ? help.textContent.replace(/\s+/g, ' ').trim() : null,
      actions,
      tabs: Array.from(document.querySelectorAll('.smn-tabs .smn-tab')).map(tab => tab.textContent.trim()),
      settingsSegments: Array.from(document.querySelectorAll('.smn-settings-segment')).map(tab => tab.textContent.trim()),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }
  })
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
  workDir = mkdtempSync(join(tmpdir(), 'smn-m34-'))
  homeDir = join(workDir, 'home')
  logDir = join(workDir, 'logs')
  shotDir = join(workDir, 'shots')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  mkdirSync(shotDir, { recursive: true })
  coreStoragePath = join(homeDir, 'storages', 'dsh_session_matrix_next_core.json')
  dshPort = await freePort()
  origin = 'http://127.0.0.1:' + dshPort
  evidence.environment = {
    node: process.version,
    dsh: DSH_BIN,
    oldCommit: OLD_COMMIT,
    repo: REPO_ROOT,
    profile: PROFILE,
    origin,
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no launch tokens or cookies are written to evidence',
    note: 'Upgrade is simulated by relinking the profile plugin to the previous/current checkout and restarting DSH; GitHub release update is covered by M3-6.',
  }
  console.log('[m3-4] workdir ' + workDir)

  const oldCheckout = makeOldCheckout()
  createProfile()
  const { token: oldToken } = await startDsh()
  let cookie = await connectOwner(oldToken)
  let api = new OwnerApi(origin, cookie)
  let boot = await waitForCore(api)
  let revision = boot.revision
  async function submit(ownerApi, type, operationId, payload) {
    const result = await ownerApi.request('/core/commands', {
      method: 'POST',
      body: { type, operationId, expectedRevision: revision, payload },
    })
    revision = result.revision
    return result
  }

  // Stage 1: previous plugin release creates v2 data.
  let result = await submit(api, 'policy.update', 'm34-policy', {
    assignment: { mode: 'manual' },
    review: { maxCycles: 5 },
    retry: { maxAttempts: 4, backoffBaseMs: 2000, backoffMaxMs: 30000, quarantineAfterFailures: 4, quarantineMs: 60000 },
    budgets: {
      project: { dailyTokens: 123456, dailyWakeups: 7, maxConcurrentRuns: 2 },
      seat: { dailyTokens: 111, dailyWakeups: 3 },
      contextHighWaterPercent: 70,
    },
    gates: { executionRisks: ['high', 'medium'], completionRisks: ['high'] },
    retention: { eventMaxAgeDays: 14, eventMaxEvents: 500 },
  })
  const objective = await submit(api, 'objective.create', 'm34-objective', {
    title: 'M3-4 升级验证目标',
    brief: '',
    risk: 'low',
  })
  const objectiveId = objective.data.objectiveId
  await submit(api, 'workItem.create', 'm34-item-ready', {
    objectiveId,
    title: 'M3-4 就绪工作项',
    brief: '升级后应保留',
    acceptanceCriteria: ['升级后保留'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const gated = await submit(api, 'workItem.create', 'm34-item-gate', {
    objectiveId,
    title: 'M3-4 门禁工作项',
    brief: '升级后应保持等待人工',
    acceptanceCriteria: ['升级后保留门禁'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: true,
  })
  await submit(api, 'project.pause', 'm34-pause', { reason: 'M3-4 升级演练暂停' })
  const oldBoot = await api.request('/core/bootstrap')
  const oldSummary = summarizeBootstrap(oldBoot)
  evidence.stages.old = {
    revision: oldBoot.revision,
    lastSeq: oldBoot.lastSeq,
    summary: oldSummary,
    gatedResult: { workItemId: gated.data.workItemId, autoExceptionsOpened: gated.data.autoExceptionsOpened?.length ?? 0 },
  }
  check('旧版本插件建立了暂停、策略与门禁数据', oldSummary.schedule === 'paused'
    && oldSummary.items[Object.keys(oldSummary.items).find(id => oldSummary.items[id].title === 'M3-4 门禁工作项')]?.state === 'waiting_human'
    && oldSummary.exceptions.some(exception => exception.kind === 'gate' && exception.state === 'open'), oldSummary)
  check('旧版本策略已写入（评审/重试/预算/门禁/保留）', oldSummary.policy.review?.maxCycles === 5
    && oldSummary.policy.retry?.maxAttempts === 4
    && oldSummary.policy.budgets?.project?.dailyTokens === 123456
    && oldSummary.policy.retention?.eventMaxEvents === 500, oldSummary.policy)
  await sleep(300)
  let document = coreFile()
  let stored = projectRecord(document)
  check('旧版本存储为聚合 v2 且事件尚无 schemaVersion', stored?.schemaVersion === 2
    && stored?.eventSchemaVersion === undefined
    && stored?.events?.length > 0
    && stored.events.every(event => event.schemaVersion === undefined), {
    schemaVersion: stored?.schemaVersion,
    eventSchemaVersion: stored?.eventSchemaVersion,
    events: stored?.events?.length,
    firstEventKeys: Object.keys(stored?.events?.[0] ?? {}),
  })
  check('升级前不存在迁移记录或备份', migrationRecord(document) === undefined && migrationBackup(document) === undefined)
  evidence.stages.old.storage = {
    schemaVersion: stored?.schemaVersion,
    eventSchemaVersion: stored?.eventSchemaVersion ?? null,
    events: stored?.events?.length ?? 0,
    hasMigrationRecord: migrationRecord(document) !== undefined,
    hasMigrationBackup: migrationBackup(document) !== undefined,
  }
  const oldStorageFile = join(workDir, 'old-core.json')
  writeFileSync(oldStorageFile, JSON.stringify(document, null, 2))
  await stopDsh()

  // Stage 2: current working tree opens the old profile data and migrates v2 -> v3.
  const switchNew = switchPlugin(REPO_ROOT)
  evidence.stages.upgrade = { switchLog: switchNew.output }
  const { token: newToken } = await startDsh()
  cookie = await connectOwner(newToken)
  api = new OwnerApi(origin, cookie)
  boot = await waitForCore(api)
  const newSummary = summarizeBootstrap(boot)
  checkEqual('升级后项目状态（暂停/策略/工作项/异常/目标）保持不变', stateOnly(newSummary), stateOnly(oldSummary))
  check('升级后 revision 与 lastSeq 不倒退', newSummary.revision >= oldSummary.revision && newSummary.lastSeq >= oldSummary.lastSeq, {
    old: { revision: oldSummary.revision, lastSeq: oldSummary.lastSeq },
    new: { revision: newSummary.revision, lastSeq: newSummary.lastSeq },
  })
  const diagnostics = await api.request('/core/diagnostics?limit=100&includeOptions=1')
  const dataVersion = diagnostics.dataVersion
  check('诊断返回迁移后的数据版本 v3', dataVersion?.aggregateSchemaVersion === 3
    && dataVersion?.storedAggregateVersion === 3
    && dataVersion?.mode === 'read_write'
    && dataVersion?.migration?.status === 'complete'
    && dataVersion?.migration?.fromVersion === 2
    && dataVersion?.migration?.toVersion === 3
    && dataVersion?.backupAvailable === true
    && dataVersion?.rollback?.available === true, dataVersion)
  check('诊断包含旧目标状态版本与投影版本', dataVersion?.legacyStateSchemaVersion === 1 && dataVersion?.projectionSchemaVersion === 1, dataVersion)
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  const backup = migrationBackup(document)
  const record = migrationRecord(document)
  const oldEventCount = evidence.stages.old.storage.events
  const oldEvents = stored?.events?.slice(0, oldEventCount) ?? []
  const newEvents = stored?.events?.slice(oldEventCount) ?? []
  check('存储聚合迁移到 v3，旧事件保留且新事件带 eventSchemaVersion', stored?.schemaVersion === 3
    && stored?.eventSchemaVersion === 1
    && oldEvents.length === oldEventCount
    && oldEvents.every(event => event.schemaVersion === undefined)
    && newEvents.every(event => event.schemaVersion === 1), {
    schemaVersion: stored?.schemaVersion,
    eventSchemaVersion: stored?.eventSchemaVersion,
    oldEventVersions: oldEvents.map(event => event.schemaVersion ?? null),
    newEventVersions: newEvents.map(event => event.schemaVersion ?? null),
  })
  check('迁移前备份保留原 v2 聚合', backup?.format === 'smn-migration-backup/1'
    && backup?.raw?.schemaVersion === 2
    && backup?.raw?.eventSchemaVersion === undefined
    && backup?.raw?.snapshot?.project?.schedule === 'paused'
    && backup?.raw?.snapshot?.runs !== undefined, {
    format: backup?.format,
    rawVersion: backup?.raw?.schemaVersion,
    rawSchedule: backup?.raw?.snapshot?.project?.schedule,
  })
  check('迁移记录完整且备份摘要有效', record?.format === 'smn-data-migration/1'
    && record?.status === 'complete'
    && record?.fromVersion === 2
    && record?.toVersion === 3
    && Array.isArray(record?.steps)
    && record.steps.some(step => step.step === 'aggregate.v2-to-v3')
    && record?.backup?.digest === backup?.digest, {
    status: record?.status,
    steps: record?.steps?.map(step => step.step),
    digestMatches: record?.backup?.digest === backup?.digest,
  })
  evidence.stages.upgrade = {
    ...evidence.stages.upgrade,
    revision: boot.revision,
    lastSeq: boot.lastSeq,
    dataVersion,
    storage: {
      schemaVersion: stored?.schemaVersion,
      eventSchemaVersion: stored?.eventSchemaVersion,
      backupVersion: backup?.raw?.schemaVersion,
      migrationStatus: record?.status,
    },
  }

  // UI: diagnostics data version block and conditional rollback action.
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    attachPageTracking(desktop)
    await openPluginPage(desktop, newToken)
    await openDiagnostics(desktop)
    const desktopUi = await readDiagnosticsUi(desktop)
    check('桌面诊断页显示数据版本 v3 与可回滚状态且一级页签为四个', desktopUi.version?.includes('聚合 v3')
      && desktopUi.version?.includes('读写')
      && desktopUi.actions.includes('执行：回滚迁移')
      && desktopUi.tabs.length === 4
      && desktopUi.tabs.join('|') === '工作台|目标|团队|设置'
      && desktopUi.settingsSegments.length === 3, desktopUi)
    const desktopShot = join(shotDir, 'settings-m3-4-data-version.png')
    await desktop.locator('.smn-diag-data-version').scrollIntoViewIfNeeded()
    await desktop.waitForTimeout(300)
    await desktop.screenshot({ path: desktopShot })
    evidence.screenshots.push('settings-m3-4-data-version.png')

    await desktop.setViewportSize({ width: 390, height: 844 })
    await desktop.waitForTimeout(600)
    const mobileUi = await readDiagnosticsUi(desktop)
    check('390px 诊断页显示数据版本且无横向溢出', Boolean(mobileUi.version?.includes('聚合 v3')) && mobileUi.overflow <= 0, mobileUi)
    const mobileShot = join(shotDir, 'settings-m3-4-data-version-mobile.png')
    await desktop.locator('.smn-diag-data-version').scrollIntoViewIfNeeded()
    await desktop.waitForTimeout(300)
    await desktop.screenshot({ path: mobileShot })
    evidence.screenshots.push('settings-m3-4-data-version-mobile.png')
    await desktop.setViewportSize({ width: 1440, height: 900 })
    await desktop.waitForTimeout(600)

    // Roll back through the existing diagnostics page action.
    const rollbackButton = desktop.getByRole('button', { name: '执行：回滚迁移', exact: true })
    await rollbackButton.click()
    await desktop.waitForSelector('.smn-diag-confirm', { timeout: 10000 })
    await desktop.getByRole('button', { name: '确认执行', exact: true }).click()
    await desktop.waitForFunction(() => document.querySelector('.smn-diagnostics-notice')?.textContent?.includes('迁移已回滚'), null, { timeout: 30000 })
    await desktop.waitForFunction(() => document.querySelector('.smn-diag-data-version-title')?.textContent?.includes('只读'), null, { timeout: 30000 })
    await desktop.waitForFunction(() => !Array.from(document.querySelectorAll('button')).some(button => button.getAttribute('aria-label') === '执行：回滚迁移'), null, { timeout: 30000 })
    const rolledBackUi = await readDiagnosticsUi(desktop)
    check('诊断页回滚后显示存储 v2 与只读并移除回滚入口', rolledBackUi.version?.includes('存储 v2')
      && rolledBackUi.version?.includes('只读')
      && rolledBackUi.help?.includes('已回滚迁移')
      && !rolledBackUi.actions.includes('执行：回滚迁移'), rolledBackUi)
    const rollbackShot = join(shotDir, 'settings-m3-4-rollback.png')
    await desktop.locator('.smn-diag-data-version').scrollIntoViewIfNeeded()
    await desktop.waitForTimeout(300)
    await desktop.screenshot({ path: rollbackShot })
    evidence.screenshots.push('settings-m3-4-rollback.png')
    await desktop.close()
    await browser.close()
    browser = null
    check('页面无 pageerror', evidence.pageErrors.length === 0, evidence.pageErrors)
    check('页面无 console error', evidence.consoleErrors.length === 0, evidence.consoleErrors)
  }
  if (skipUi) {
    const beforeRollback = await api.request('/core/bootstrap')
    const rollbackResult = await api.request('/core/commands', {
      method: 'POST',
      body: {
        type: 'data.rollback',
        operationId: 'm34-rollback-api',
        expectedRevision: beforeRollback.revision,
        payload: {},
      },
    })
    check('API 维护命令 data.rollback 可回滚迁移', rollbackResult.rolledBack === true
      && rollbackResult.readOnly === true
      && rollbackResult.toVersion === 2, rollbackResult)
  }

  // After rollback the current plugin must reject writes while reads stay available.
  await sleep(300)
  const afterRollbackBoot = await api.request('/core/bootstrap')
  const afterRollbackDiagnostics = await api.request('/core/diagnostics')
  const rollbackInfo = afterRollbackDiagnostics.dataVersion
  check('回滚后诊断进入只读并保留 v2 状态', rollbackInfo?.mode === 'read_only'
    && rollbackInfo?.readOnlyReason === 'rolled_back'
    && rollbackInfo?.storedAggregateVersion === 2
    && rollbackInfo?.migration?.status === 'rolled_back'
    && rollbackInfo?.rollback?.available === false, rollbackInfo)
  const rollbackWriteError = await api.request('/core/commands', {
    method: 'POST',
    body: {
      type: 'objective.create',
      operationId: 'm34-after-rollback-write',
      expectedRevision: afterRollbackBoot.revision,
      payload: { title: '回滚后不应写入', brief: '', risk: 'low' },
    },
  }).then(() => null, error => error)
  check('回滚后当前版本拒绝写入（HTTP 409 read_only）', rollbackWriteError?.status === 409 && rollbackWriteError?.code === 'read_only', {
    status: rollbackWriteError?.status,
    code: rollbackWriteError?.code,
    message: rollbackWriteError?.message,
  })
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  check('回滚后存储记录恢复为原始 v2 且状态未变', stored?.schemaVersion === 2
    && stored?.eventSchemaVersion === undefined
    && stored?.lastSeq === afterRollbackBoot.lastSeq
    && migrationRecord(document)?.status === 'rolled_back', {
    schemaVersion: stored?.schemaVersion,
    eventSchemaVersion: stored?.eventSchemaVersion ?? null,
    migrationStatus: migrationRecord(document)?.status,
  })
  evidence.stages.rollback = {
    revision: afterRollbackBoot.revision,
    lastSeq: afterRollbackBoot.lastSeq,
    dataVersion: rollbackInfo,
    writeStatus: rollbackWriteError?.status ?? 200,
    writeCode: rollbackWriteError?.code ?? null,
    storageVersion: stored?.schemaVersion,
  }
  await stopDsh()

  // Stage 3: roll back the plugin to the previous checkout and prove it can read and write the restored v2 data.
  switchPlugin(oldPluginDir)
  const { token: oldToken2 } = await startDsh()
  cookie = await connectOwner(oldToken2)
  api = new OwnerApi(origin, cookie)
  const oldAgainBoot = await waitForCore(api)
  const oldAgainSummary = summarizeBootstrap(oldAgainBoot)
  checkEqual('回滚到上一版本插件后状态保持', stateOnly(oldAgainSummary), stateOnly(oldSummary))
  revision = oldAgainBoot.revision
  const oldWrite = await writeWithRevisionRetry(api, expectedRevision => ({
    type: 'objective.create',
    operationId: 'm34-old-plugin-write',
    expectedRevision,
    payload: { title: '旧版本回滚后写入', brief: '', risk: 'low' },
  }))
  const oldWriteRevision = oldWrite.revision
  revision = oldWrite.revision
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  check('回滚后的旧版本插件可写入 v2 数据', oldWriteRevision > oldAgainBoot.revision
    && stored?.schemaVersion === 2
    && Object.values(stored?.snapshot?.objectives ?? {}).some(objective => objective.title === '旧版本回滚后写入')
    && stored?.events?.at(-1)?.schemaVersion === undefined, {
    writeRevision: oldWrite.revision,
    schemaVersion: stored?.schemaVersion,
    objectives: Object.values(stored?.snapshot?.objectives ?? {}).map(objective => objective.title),
  })
  evidence.stages.oldRollback = {
    revision: oldWrite.revision,
    schemaVersion: stored?.schemaVersion,
    eventSchemaVersion: stored?.eventSchemaVersion ?? null,
    lastEventHasSchemaVersion: stored?.events?.at(-1)?.schemaVersion !== undefined,
  }
  await stopDsh()

  // Stage 4: upgrade again; the new version re-migrates the old-plugin-modified data.
  switchPlugin(REPO_ROOT)
  const { token: newToken2 } = await startDsh()
  cookie = await connectOwner(newToken2)
  api = new OwnerApi(origin, cookie)
  const reBoot = await waitForCore(api)
  const reSummary = summarizeBootstrap(reBoot)
  check('再次升级后回滚期间写入的目标保留', reSummary.objectives.some(objective => objective.title === '旧版本回滚后写入')
    && reSummary.schedule === 'paused'
    && reSummary.exceptions.length === oldSummary.exceptions.length, {
    objectives: reSummary.objectives,
    schedule: reSummary.schedule,
    exceptions: reSummary.exceptions.length,
  })
  const reDiagnostics = await api.request('/core/diagnostics')
  check('再次升级重新迁移 v2 → v3 并生成新备份', reDiagnostics.dataVersion?.storedAggregateVersion === 3
    && reDiagnostics.dataVersion?.migration?.status === 'complete'
    && reDiagnostics.dataVersion?.migration?.fromVersion === 2
    && reDiagnostics.dataVersion?.backupAvailable === true, reDiagnostics.dataVersion)
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  const reBackup = migrationBackup(document)
  check('再次升级的备份包含旧版本插件写入', reBackup?.raw?.schemaVersion === 2
    && Object.values(reBackup?.raw?.snapshot?.objectives ?? {}).some(objective => objective.title === '旧版本回滚后写入')
    && stored?.schemaVersion === 3, {
    backupVersion: reBackup?.raw?.schemaVersion,
    backupObjectiveTitles: Object.values(reBackup?.raw?.snapshot?.objectives ?? {}).map(objective => objective.title),
    schemaVersion: stored?.schemaVersion,
  })
  revision = reBoot.revision
  const newWrite = await writeWithRevisionRetry(api, expectedRevision => ({
    type: 'objective.create',
    operationId: 'm34-new-plugin-write',
    expectedRevision,
    payload: { title: '升级后继续写入', brief: '', risk: 'low' },
  }))
  revision = newWrite.revision
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  check('再次升级后的新版本写入使用显式事件 schemaVersion', stored?.schemaVersion === 3
    && stored?.events?.at(-1)?.schemaVersion === 1
    && Object.values(stored?.snapshot?.objectives ?? {}).some(objective => objective.title === '升级后继续写入'), {
    schemaVersion: stored?.schemaVersion,
    lastEventSchemaVersion: stored?.events?.at(-1)?.schemaVersion ?? null,
  })
  evidence.stages.reupgrade = {
    revision: newWrite.revision,
    lastSeq: reBoot.lastSeq,
    dataVersion: reDiagnostics.dataVersion,
    objectives: reSummary.objectives.map(objective => objective.title),
  }
  await stopDsh()

  // Stage 5: data written by a hypothetical newer plugin version is read-only.
  document = coreFile()
  stored = projectRecord(document)
  const future = structuredClone(stored)
  future.schemaVersion = 4
  document.tables.projects['project/' + PROJECT_ID] = future
  writeCoreDocument(document)
  switchPlugin(REPO_ROOT)
  const { token: futureToken } = await startDsh()
  cookie = await connectOwner(futureToken)
  api = new OwnerApi(origin, cookie)
  const futureBoot = await waitForCore(api)
  const futureDiagnostics = await api.request('/core/diagnostics')
  const futureInfo = futureDiagnostics.dataVersion
  check('更高版本数据（v4）以只读加载且可读取', futureInfo?.mode === 'read_only'
    && futureInfo?.readOnlyReason === 'schema_too_new'
    && futureInfo?.storedAggregateVersion === 4
    && futureInfo?.aggregateSchemaVersion === 3
    && futureBoot.snapshot?.project?.name === '默认项目', futureInfo)
  const futureWriteError = await api.request('/core/commands', {
    method: 'POST',
    body: {
      type: 'objective.create',
      operationId: 'm34-future-write',
      expectedRevision: futureBoot.revision,
      payload: { title: '更高版本数据不应写入', brief: '', risk: 'low' },
    },
  }).then(() => null, error => error)
  check('更高版本数据拒绝写入（HTTP 409 schema_too_new）且存储版本保持 v4', futureWriteError?.status === 409
    && futureWriteError?.code === 'schema_too_new', {
    status: futureWriteError?.status,
    code: futureWriteError?.code,
    message: futureWriteError?.message,
  })
  await sleep(300)
  document = coreFile()
  stored = projectRecord(document)
  check('只读模式不会改写更高版本聚合', stored?.schemaVersion === 4 && stored?.lastSeq === futureBoot.lastSeq, {
    schemaVersion: stored?.schemaVersion,
    lastSeq: stored?.lastSeq,
    expectedLastSeq: futureBoot.lastSeq,
  })
  const pluginLog = existsSync(join(logDir, 'plugin.log')) ? readFileSync(join(logDir, 'plugin.log'), 'utf8') : ''
  const timerFailures = pluginLog.split('\n').filter(line => line.includes('timer tick failed'))
  check('只读/回滚模式后台定时器不再重复写入并报错', timerFailures.length === 0, timerFailures.slice(-5))
  evidence.stages.newerSchema = {
    revision: futureBoot.revision,
    lastSeq: futureBoot.lastSeq,
    dataVersion: futureInfo,
    writeStatus: futureWriteError?.status ?? 200,
    writeCode: futureWriteError?.code ?? null,
    storageVersion: stored?.schemaVersion,
    timerFailureCount: timerFailures.length,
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
  console.log('[m3-4] checks: ' + evidence.summary.passed + '/' + evidence.summary.total + ' passed')
  if (evidence.summary.failed > 0) {
    console.log('[m3-4] failed: ' + evidence.checks.filter(entry => !entry.passed).map(entry => entry.name).join('; '))
  }
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  if (keep) {
    console.log('[m3-4] kept workdir ' + workDir)
  } else {
    rmSync(workDir, { recursive: true, force: true })
  }
  process.exit(evidence.summary.failed > 0 ? 1 : 0)
}).catch(async error => {
  console.error('[m3-4] verification failed: ' + (error?.stack ?? error))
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
  console.error('[m3-4] workdir kept for debugging: ' + workDir)
  process.exit(1)
})
