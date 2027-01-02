import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const DSH_BIN = process.env.DSH_BIN || '/data/dsh/bin/dsh'
const PROFILE = 'next-m36'
const PLUGIN_NAME = 'dsh-session-matrix-next'
const REPO = 'ctomall/dsh-session-matrix-next'
const V010 = '3d0322f7ca950b453f037090f84697bf49ebb413'
const V011 = 'b595db8a80981c7fe5c4c2a88912f752a4d7d41b'
const V020 = '3580ef345bf31d608322381dd38add1ec50d3fb6'
const CANDIDATE_VERSION = '0.2.1-m36.1'
const CANDIDATE_BRANCH = 'm36-release-candidate'
const PLAYWRIGHT_BASE = process.env.SMN_M36_PLAYWRIGHT_BASE || '/data/.dsh/profiles/web/node_modules/'
const CHROMIUM = process.env.PLAYWRIGHT_CHROMIUM || '/home/llama/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome'
const PRODUCTION_PROFILE_PACKAGE = '/data/.dsh/profiles/web/package.json'
const args = process.argv.slice(2)
const keep = args.includes('--keep')
const skipUi = args.includes('--skip-ui')
const outIndex = args.indexOf('--out')
const OUT_PATH = outIndex >= 0 && args[outIndex + 1]
  ? resolve(args[outIndex + 1])
  : join(HERE, 'evidence', 'm3-6-release-rollback-evidence.json')

let workDir = null
let homeDir = null
let logDir = null
let shotDir = null
let dshPort = null
let origin = null
let dsh = null
let browser = null
let manifestServer = null
let manifestUrl = null
let candidateWorktree = null
let candidateSha = null
let candidatePushed = false
let evidence = null
let mainCommit = null
let prodHashBefore = null

const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms))
const tail = text => String(text ?? '').slice(-3000)

function check(name, passed, detail = '') {
  const entry = {
    name,
    passed: Boolean(passed),
    detail: typeof detail === 'string' ? detail : JSON.stringify(detail),
  }
  evidence.checks.push(entry)
  console.log('[m3-6] ' + (entry.passed ? 'pass' : 'FAIL') + ': ' + name + (entry.detail && !entry.passed ? ' :: ' + entry.detail : ''))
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
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  })
  return result
}

function runChecked(command, commandArgs, options = {}) {
  const result = runSync(command, commandArgs, options)
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(command + ' ' + commandArgs.join(' ') + ' failed: ' + tail(result.stderr || result.stdout))
  }
  return result
}

function gh(argsList) {
  return runSync('gh', argsList, { cwd: REPO_ROOT, timeout: 120000 })
}

function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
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

function profilePackage() {
  return JSON.parse(readFileSync(join(homeDir, 'profiles', PROFILE, 'package.json'), 'utf8'))
}

function profileDependency() {
  return profilePackage().dependencies?.[PLUGIN_NAME] ?? null
}

function ensureBundle() {
  const packagePath = join(homeDir, 'profiles', PROFILE, 'package.json')
  const pkg = profilePackage()
  pkg.dsh ??= {}
  pkg.dsh.profile ??= {}
  pkg.dsh.profile.bundles ??= []
  if (!pkg.dsh.profile.bundles.includes(PLUGIN_NAME)) pkg.dsh.profile.bundles.push(PLUGIN_NAME)
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
}

function installPlugin(spec) {
  runChecked(DSH_BIN, ['plugin', '--profile', PROFILE, 'add', spec], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  ensureBundle()
  return { spec, dependency: profileDependency() }
}

function installFromGithub(commit) {
  return installPlugin('github:' + REPO + '#' + commit)
}

function prepareProfile() {
  runChecked(DSH_BIN, ['--profile', PROFILE, '--from-default-profile', 'web', '--help'], {
    env: { ...process.env, DSH_HOME: homeDir },
  })
  return installFromGithub(V010)
}

function disableHmr() {
  const patchPath = join(homeDir, 'profiles', PROFILE, 'cordis.patch.yml')
  const existing = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  writeFileSync(
    patchPath,
    existing + (existing.length > 0 && !existing.endsWith('\n') ? '\n' : '') + '- id: hmr\n  disabled: true\n',
  )
}

function createCandidateCommit() {
  candidateWorktree = join(workDir, 'candidate-worktree')
  runChecked('git', ['-C', REPO_ROOT, 'worktree', 'add', '--detach', candidateWorktree, mainCommit])
  const packagePath = join(candidateWorktree, 'package.json')
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'))
  pkg.version = CANDIDATE_VERSION
  writeFileSync(packagePath, JSON.stringify(pkg, null, 2) + '\n')
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'M3-6 Release Drill',
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'm36-drill@local',
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || process.env.GIT_AUTHOR_NAME || 'M3-6 Release Drill',
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || process.env.GIT_AUTHOR_EMAIL || 'm36-drill@local',
  }
  runChecked('git', ['-C', candidateWorktree, 'commit', '-am', 'Bump version for M3-6 release rehearsal'], { env: gitEnv })
  candidateSha = runChecked('git', ['-C', candidateWorktree, 'rev-parse', 'HEAD']).stdout.trim()
  runChecked('git', ['-C', candidateWorktree, 'push', 'origin', 'HEAD:refs/heads/' + CANDIDATE_BRANCH], { timeout: 180000 })
  candidatePushed = true
  const remote = runChecked('git', ['-C', REPO_ROOT, 'ls-remote', '--heads', 'origin', CANDIDATE_BRANCH]).stdout.trim()
  if (!remote.includes(candidateSha)) throw new Error('candidate branch ref does not match candidate commit')
  return { commit: candidateSha, branch: CANDIDATE_BRANCH, version: CANDIDATE_VERSION, remote }
}

async function cleanupCandidate() {
  const result = { remoteBranchDeleted: false, worktreeRemoved: false, errors: [] }
  if (candidatePushed) {
    const deletion = runSync('git', ['-C', REPO_ROOT, 'push', 'origin', '--delete', CANDIDATE_BRANCH], { timeout: 120000 })
    if (deletion.status === 0) result.remoteBranchDeleted = true
    else result.errors.push('delete branch: ' + tail(deletion.stderr || deletion.stdout))
    candidatePushed = false
  }
  if (candidateWorktree) {
    const removal = runSync('git', ['-C', REPO_ROOT, 'worktree', 'remove', '--force', candidateWorktree], { timeout: 60000 })
    if (removal.status === 0) result.worktreeRemoved = true
    else result.errors.push('remove worktree: ' + tail(removal.stderr || removal.stdout))
    runSync('git', ['-C', REPO_ROOT, 'worktree', 'prune'], { timeout: 60000 })
    candidateWorktree = null
  }
  return result
}

function startManifestServer(manifest) {
  return new Promise((resolveStart, rejectStart) => {
    const server = http.createServer((request, response) => {
      if (request.url === '/latest.json') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(manifest, null, 2) + '\n')
        return
      }
      if (request.url === '/health') {
        response.writeHead(200, { 'content-type': 'text/plain' })
        response.end('ok')
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain' })
      response.end('not found')
    })
    server.once('error', rejectStart)
    server.listen(0, '127.0.0.1', () => {
      manifestServer = server
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      manifestUrl = 'http://127.0.0.1:' + port + '/latest.json'
      resolveStart(manifestUrl)
    })
  })
}

function stopManifestServer() {
  return new Promise(resolveStop => {
    if (manifestServer === null) return resolveStop()
    const server = manifestServer
    manifestServer = null
    server.close(() => resolveStop())
  })
}

function startDsh(extraEnv = {}) {
  return new Promise(async (resolveStart, rejectStart) => {
    try {
      await waitPortFree(dshPort)
      const stamp = Date.now()
      const outStream = createWriteStream(join(logDir, 'dsh-' + stamp + '.out.log'))
      const errStream = createWriteStream(join(logDir, 'dsh-' + stamp + '.err.log'))
      const env = { ...process.env, DSH_HOME: homeDir, SMN_LOG_FILE: join(logDir, 'plugin.log'), ...extraEnv }
      if (!('SESSION_MATRIX_NEXT_UPDATE_URL' in extraEnv)) delete env.SESSION_MATRIX_NEXT_UPDATE_URL
      const child = spawn(DSH_BIN, [
        '--profile', PROFILE,
        '--no-open',
        '--host', '127.0.0.1',
        '--port', String(dshPort),
      ], {
        env,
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

  async coreCommand(projectId, type, operationId, payload) {
    const boot = await this.request('/core/bootstrap', { projectId })
    return await this.request('/core/commands', {
      method: 'POST',
      projectId,
      body: { type, operationId, expectedRevision: boot.revision, payload },
    })
  }
}

async function pluginVersion(api) {
  const boot = await api.request('/bootstrap')
  return boot?.version ?? null
}

async function waitForPluginVersion(api, expected, timeoutMs = 120000) {
  return await waitFor('plugin version ' + expected, async () => {
    try {
      const version = await pluginVersion(api)
      return version === expected ? version : null
    } catch (error) {
      if ([404, 502, 503].includes(error.status)) return null
      throw error
    }
  }, timeoutMs, 500)
}

async function waitForUpdateDone(api, targetVersion, timeoutMs = 150000) {
  let lastStatus = null
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const version = await pluginVersion(api)
      if (version === targetVersion) return { status: 'applied', version }
    } catch (error) {
      if (![404, 502, 503].includes(error.status)) throw error
    }
    try {
      const update = await api.request('/update?force=1')
      lastStatus = update?.lastUpdate?.status ?? null
      if (lastStatus === 'failed') {
        throw new Error('plugin update failed: ' + JSON.stringify(update.lastUpdate))
      }
      if (lastStatus === 'restart-required') {
        return { status: 'restart-required', lastUpdate: update.lastUpdate }
      }
    } catch (error) {
      if (![404, 502, 503].includes(error.status)) throw error
    }
    await sleep(500)
  }
  throw new Error('Timed out waiting for update to ' + targetVersion + ' (last status ' + lastStatus + ')')
}

async function triggerUpdateViaUi(page, api, targetVersion, triggerName) {
  let trigger = 'ui'
  try {
    const button = page.getByRole('button', { name: '一键升级', exact: true })
    await button.waitFor({ state: 'visible', timeout: 30000 })
    await button.click()
  } catch {
    trigger = 'api-fallback'
    await api.request('/update/apply', { method: 'POST' })
  }
  const result = await waitForUpdateDone(api, targetVersion)
  return { trigger, triggerName, ...result }
}

async function reconnectAfterRestart(apiHolder, extraEnv = {}) {
  await stopDsh()
  const { token } = await startDsh(extraEnv)
  const cookie = await connectOwner(token)
  apiHolder.api = new OwnerApi(origin, cookie)
  apiHolder.token = token
  return apiHolder.api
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

async function openPluginPage(page, token, { legacy = false } = {}) {
  await page.goto(origin + '/?token=' + encodeURIComponent(token), { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(2500)
  await dismissDialogs(page)
  const pluginButton = page.getByRole('button', { name: '会话矩阵 Next', exact: true })
  await pluginButton.waitFor({ state: 'visible', timeout: 30000 })
  await pluginButton.click()
  if (legacy) {
    await page.waitForSelector('.smn-root', { timeout: 30000 })
  } else {
    await page.waitForSelector('.smn-v3-workbench, .smn-wb-overview', { timeout: 30000 })
    await page.waitForSelector('#smn-project-select', { timeout: 30000 })
  }
  await page.waitForTimeout(800)
  await dismissDialogs(page)
}

async function readTagList() {
  const result = runChecked('git', ['-C', REPO_ROOT, 'ls-remote', '--tags', 'origin'])
  const tags = new Set()
  for (const line of result.stdout.split('\n')) {
    const match = /refs\/tags\/(.+?)(?:\^\{\})?$/.exec(line.trim())
    if (match) tags.add(match[1])
  }
  return [...tags].sort()
}

function readReleaseList() {
  const result = gh(['release', 'list', '--repo', REPO, '--limit', '20', '--json', 'tagName,isDraft,isPrerelease,publishedAt'])
  if (result.status !== 0) throw new Error('gh release list failed: ' + tail(result.stderr))
  return JSON.parse(result.stdout)
}

async function releaseChecks(manifest) {
  const checks = {}
  const existing = gh(['release', 'view', 'v0.2.0', '--repo', REPO, '--json', 'tagName,isDraft,isPrerelease,url'])
  checks.existingRelease = {
    exitCode: existing.status,
    json: existing.status === 0 ? JSON.parse(existing.stdout) : null,
    stderr: tail(existing.stderr),
  }
  const candidateTag = gh(['release', 'view', 'v' + CANDIDATE_VERSION, '--repo', REPO, '--json', 'tagName'])
  checks.candidateReleaseAbsent = {
    exitCode: candidateTag.status,
    stderr: tail(candidateTag.stderr || candidateTag.stdout),
  }
  const releases = readReleaseList()
  checks.releases = releases
  checks.releaseTags = releases.map(item => item.tagName).sort()
  checks.tags = await readTagList()
  const runList = gh(['run', 'list', '--repo', REPO, '--workflow', 'release.yml', '--branch', 'main', '--limit', '1', '--json', 'databaseId,conclusion,headSha,displayTitle,status'])
  checks.latestReleaseWorkflowRun = null
  checks.workflowSkipLog = null
  if (runList.status === 0) {
    try {
      const runs = JSON.parse(runList.stdout)
      const latest = runs[0] ?? null
      checks.latestReleaseWorkflowRun = latest
      if (latest?.databaseId) {
        const log = gh(['run', 'view', String(latest.databaseId), '--repo', REPO, '--log'])
        const lines = (log.stdout || '').split('\n').filter(line => /already exists|nothing to publish|Create GitHub release|Build update manifest/i.test(line))
        checks.workflowSkipLog = lines.slice(-6).map(line => line.replace(/\u001b\[[0-9;]*m/g, '').slice(-240))
      }
    } catch (error) {
      checks.workflowLogError = String(error?.message ?? error)
    }
  }
  checks.workflowRunListExit = runList.status
  checks.manifest = manifest
  return checks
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
    cleanup: null,
    error: null,
  }
  mainCommit = runChecked('git', ['-C', REPO_ROOT, 'rev-parse', 'HEAD']).stdout.trim()
  prodHashBefore = sha256File(PRODUCTION_PROFILE_PACKAGE)
  workDir = mkdtempSync(join(tmpdir(), 'smn-m36-'))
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
    mainCommit,
    releaseV010: V010,
    releaseV011: V011,
    releaseV020: V020,
    candidateVersion: CANDIDATE_VERSION,
    candidateBranch: CANDIDATE_BRANCH,
    isolation: 'temporary DSH_HOME under the OS temporary directory; loopback HTTP only; no launch tokens or cookies are written to evidence',
    productionProfilePolicy: 'not modified; only its package.json hash was read before and after the drill',
    noPublicReleasePolicy: 'per the standing instruction, no new GitHub Release or tag was created; the release workflow create branch was rehearsed without calling release create',
  }
  console.log('[m3-6] workdir ' + workDir)
  const releasesBefore = readReleaseList()
  const tagsBefore = await readTagList()
  evidence.releasesBefore = releasesBefore
  evidence.tagsBefore = tagsBefore
  check('演练前公开 Release 仍为 v0.1.0/v0.1.1/v0.2.0', releasesBefore.map(item => item.tagName).sort().join(',') === 'v0.1.0,v0.1.1,v0.2.0'
    && tagsBefore.join(',') === 'v0.1.0,v0.1.1,v0.2.0', { releases: releasesBefore, tags: tagsBefore })

  const candidate = createCandidateCommit()
  evidence.candidate = candidate
  const manifest = {
    name: PLUGIN_NAME,
    version: CANDIDATE_VERSION,
    commit: candidateSha,
    publishedAt: new Date().toISOString(),
  }
  const manifestPath = join(workDir, 'dist', 'latest.json')
  mkdirSync(dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
  const dryRunManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  check('发布演练生成的 latest.json 字段、版本与固定 commit 合法', dryRunManifest.name === PLUGIN_NAME
    && dryRunManifest.version === CANDIDATE_VERSION
    && /^[0-9a-f]{40}$/i.test(dryRunManifest.commit)
    && dryRunManifest.commit === candidateSha
    && !Number.isNaN(Date.parse(dryRunManifest.publishedAt)), dryRunManifest)

  const profileInstall0 = prepareProfile()
  check('从 GitHub 固定 commit 安装 v0.1.0', profileInstall0.dependency === 'github:' + REPO + '#' + V010, profileInstall0)

  // Stage 1: public Release v0.1.0 -> real GitHub manifest -> v0.2.0.
  let { token } = await startDsh()
  let cookie = await connectOwner(token)
  const apiHolder = { api: new OwnerApi(origin, cookie), token }
  let api = apiHolder.api
  let boot = await api.request('/bootstrap')
  check('固定 commit 安装后加载 v0.1.0', boot.version === '0.1.0', { version: boot.version })
  const update010 = await api.request('/update?force=1')
  check('真实 GitHub latest.json 报告 v0.2.0 可升级且来源为 Git', update010.latest?.version === '0.2.0'
    && update010.available === true
    && update010.updateSupported === true
    && update010.error === null, update010)
  const goalResult = await api.request('/goals', {
    method: 'POST',
    body: { title: 'M3-6 升级保留目标', note: '跨发布升级与回滚保留' },
  })
  const legacyGoalId = goalResult.goal?.id
  await api.request('/tasks', {
    method: 'POST',
    body: { goalId: legacyGoalId, title: 'M3-6 升级保留任务' },
  })
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser = await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const oldPage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    attachPageTracking(oldPage)
    await openPluginPage(oldPage, token, { legacy: true })
    await oldPage.getByRole('button', { name: '一键升级', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
    await oldPage.screenshot({ path: join(shotDir, 'release-m3-6-update-available.png') })
    evidence.screenshots.push('release-m3-6-update-available.png')
    let result
    try {
      result = await triggerUpdateViaUi(oldPage, api, '0.2.0', 'v0.1.0-v0.2.0')
    } catch (error) {
      evidence.pageErrors.push('ui update trigger failed: ' + String(error?.message ?? error))
      result = { trigger: 'api-fallback', triggerName: 'v0.1.0-v0.2.0', ...(await (async () => {
        await api.request('/update/apply', { method: 'POST' })
        return await waitForUpdateDone(api, '0.2.0')
      })()) }
    }
    evidence.stages.updateFromRelease = result
    if (result.status === 'restart-required') {
      api = await reconnectAfterRestart(apiHolder)
      await waitForPluginVersion(api, '0.2.0')
    } else {
      await waitForPluginVersion(api, '0.2.0')
    }
    await oldPage.close()
  } else {
    await api.request('/update/apply', { method: 'POST' })
    const result = await waitForUpdateDone(api, '0.2.0')
    evidence.stages.updateFromRelease = { trigger: 'api', triggerName: 'v0.1.0-v0.2.0', ...result }
    if (result.status === 'restart-required') {
      api = await reconnectAfterRestart(apiHolder)
      await waitForPluginVersion(api, '0.2.0')
    }
  }
  boot = await api.request('/bootstrap')
  const legacyGoalTitles = Object.values(boot.state?.goals ?? {}).map(goal => goal.title)
  const legacyTaskTitles = Object.values(boot.state?.tasks ?? {}).map(task => task.title)
  check('真实 GitHub 一键升级到 v0.2.0 且固定 commit、目标与任务保留', boot.version === '0.2.0'
    && profileDependency()?.includes(V020) === true
    && legacyGoalTitles.includes('M3-6 升级保留目标')
    && legacyTaskTitles.includes('M3-6 升级保留任务'), {
    version: boot.version,
    dependency: profileDependency(),
    goals: legacyGoalTitles,
    tasks: legacyTaskTitles,
  })
  evidence.stages.releaseUpdate = {
    version: boot.version,
    dependency: profileDependency(),
    goalTitles: legacyGoalTitles,
    taskTitles: legacyTaskTitles,
  }
  await stopDsh()

  // Stage 2: install current main fixed commit, verify M3 features and create core data.
  const installMain = installFromGithub(mainCommit)
  check('从 GitHub 固定 commit 安装当前 main', installMain.dependency === 'github:' + REPO + '#' + mainCommit, installMain)
  ;({ token } = await startDsh())
  cookie = await connectOwner(token)
  apiHolder.api = new OwnerApi(origin, cookie)
  apiHolder.token = token
  api = apiHolder.api
  boot = await api.request('/bootstrap')
  const projectsMain = await api.request('/projects')
  const diagnosticsMain = await api.request('/core/diagnostics')
  check('当前 main 固定 commit 加载：多项目接口与数据版本 v3 存在', boot.version === '0.2.0'
    && Array.isArray(projectsMain.projects)
    && projectsMain.projects.length >= 1
    && diagnosticsMain.dataVersion?.aggregateSchemaVersion === 3
    && diagnosticsMain.dataVersion?.mode === 'read_write', {
    version: boot.version,
    projects: projectsMain.projects.length,
    dataVersion: diagnosticsMain.dataVersion,
  })
  const createdProject = await api.request('/projects', {
    method: 'POST',
    body: { name: 'M3-6 回滚保留项目', rootPath: '/tmp/m36-project' },
  })
  const projectId = createdProject.project.id
  await api.coreCommand(projectId, 'objective.create', 'm36-objective', {
    title: 'M3-6 回滚保留目标',
    brief: '',
    risk: 'low',
  })
  const bootProject = await api.request('/core/bootstrap', { projectId })
  check('当前 main 可创建项目与目标并保留旧目标/任务', createdProject.project.name === 'M3-6 回滚保留项目'
    && Object.values(bootProject.snapshot.objectives).some(objective => objective.title === 'M3-6 回滚保留目标')
    && Object.values(boot.state?.goals ?? {}).some(goal => goal.title === 'M3-6 升级保留目标'), {
    projectId,
    projectName: createdProject.project.name,
    objectiveTitles: Object.values(bootProject.snapshot.objectives).map(objective => objective.title),
  })
  const updateMain = await api.request('/update?force=1')
  check('main 固定 commit 对真实 GitHub 清单显示已是最新（v0.2.0）', updateMain.latest?.version === '0.2.0'
    && updateMain.available === false
    && updateMain.updateSupported === true, updateMain)
  evidence.stages.mainInstall = {
    version: boot.version,
    dependency: profileDependency(),
    projectId,
    projectName: createdProject.project.name,
    dataVersion: diagnosticsMain.dataVersion,
    projectCount: projectsMain.projects.length,
    realGitHubUpdate: {
      latest: updateMain.latest,
      available: updateMain.available,
      updateSupported: updateMain.updateSupported,
    },
  }
  await stopDsh()

  // Stage 3: current main -> candidate version bump via local manifest and real GitHub commit.
  // This stage starts DSH with the hmr plugin disabled so the real plugin manager
  // exercises the restart-required update branch instead of live HMR application.
  disableHmr()
  await startManifestServer(manifest)
  evidence.manifestUrl = manifestUrl
  ;({ token } = await startDsh({ SESSION_MATRIX_NEXT_UPDATE_URL: manifestUrl }))
  cookie = await connectOwner(token)
  apiHolder.api = new OwnerApi(origin, cookie)
  apiHolder.token = token
  api = apiHolder.api
  const candidateStatus = await api.request('/update?force=1')
  check('本地演练清单声明下一版本候选与固定 commit', candidateStatus.latest?.version === CANDIDATE_VERSION
    && candidateStatus.latest?.commit === candidateSha
    && candidateStatus.available === true
    && candidateStatus.updateSupported === true, candidateStatus)
  let uiResult
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser ??= await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const modernPage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    attachPageTracking(modernPage)
    await openPluginPage(modernPage, token)
    await modernPage.getByRole('button', { name: '一键升级', exact: true }).waitFor({ state: 'visible', timeout: 30000 })
    await modernPage.screenshot({ path: join(shotDir, 'release-m3-6-current-update-available.png') })
    evidence.screenshots.push('release-m3-6-current-update-available.png')
    uiResult = await triggerUpdateViaUi(modernPage, api, CANDIDATE_VERSION, 'v0.2.0-candidate')
    evidence.stages.updateToCandidate = uiResult
    if (uiResult.status === 'restart-required') {
      api = await reconnectAfterRestart(apiHolder, { SESSION_MATRIX_NEXT_UPDATE_URL: manifestUrl })
      await waitForPluginVersion(api, CANDIDATE_VERSION)
    } else {
      await waitForPluginVersion(api, CANDIDATE_VERSION)
    }
    await modernPage.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
    await modernPage.close()
  } else {
    await api.request('/update/apply', { method: 'POST' })
    uiResult = await waitForUpdateDone(api, CANDIDATE_VERSION)
    evidence.stages.updateToCandidate = { trigger: 'api', ...uiResult }
    if (uiResult.status === 'restart-required') {
      api = await reconnectAfterRestart(apiHolder, { SESSION_MATRIX_NEXT_UPDATE_URL: manifestUrl })
      await waitForPluginVersion(api, CANDIDATE_VERSION)
    }
  }
  check('无 HMR 的 profile 下候选升级返回 restart-required 并在重启后生效', uiResult.status === 'restart-required'
    && uiResult.lastUpdate?.status === 'restart-required', uiResult)
  const bootCandidate = await api.request('/core/bootstrap', { projectId })
  const projectsCandidate = await api.request('/projects')
  const diagnosticsCandidate = await api.request('/core/diagnostics')
  check('当前 main 一键升级到候选版本且固定 commit、项目/目标/旧数据保留', bootCandidate.version === CANDIDATE_VERSION
    && profileDependency()?.includes(candidateSha) === true
    && Object.values(bootCandidate.snapshot.objectives).some(objective => objective.title === 'M3-6 回滚保留目标')
    && Object.values(projectsCandidate.projects).some(project => project.id === projectId && project.name === 'M3-6 回滚保留项目')
    && diagnosticsCandidate.dataVersion?.aggregateSchemaVersion === 3
    && Object.values((await api.request('/bootstrap')).state?.goals ?? {}).some(goal => goal.title === 'M3-6 升级保留目标'), {
    version: bootCandidate.version,
    dependency: profileDependency(),
    projects: projectsCandidate.projects.map(project => project.name),
    dataVersion: diagnosticsCandidate.dataVersion,
  })
  evidence.stages.candidate = {
    version: bootCandidate.version,
    dependency: profileDependency(),
    projects: projectsCandidate.projects.map(project => ({ id: project.id, name: project.name })),
    dataVersion: diagnosticsCandidate.dataVersion,
    trigger: uiResult?.trigger ?? 'api',
  }
  await stopDsh()

  // Stage 4: roll back the plugin to the public v0.1.1 release commit.
  const rollbackInstall = installFromGithub(V011)
  check('回滚安装到公开 Release v0.1.1 的固定 commit', rollbackInstall.dependency === 'github:' + REPO + '#' + V011, rollbackInstall)
  ;({ token } = await startDsh())
  cookie = await connectOwner(token)
  apiHolder.api = new OwnerApi(origin, cookie)
  apiHolder.token = token
  api = apiHolder.api
  boot = await api.request('/bootstrap')
  const legacyAfterRollback = {
    goals: Object.values(boot.state?.goals ?? {}).map(goal => goal.title),
    tasks: Object.values(boot.state?.tasks ?? {}).map(task => task.title),
  }
  const oldProjects = await api.request('/projects').then(() => null, error => error)
  const coreFilePath = join(homeDir, 'storages', 'dsh_session_matrix_next_core.json')
  const coreBeforeReinstall = JSON.parse(readFileSync(coreFilePath, 'utf8'))
  const coreRecord = coreBeforeReinstall?.tables?.projects?.['project/' + projectId]
  check('回滚到 v0.1.1 后旧目标/任务保留且当前核心数据文件未被删除', boot.version === '0.1.1'
    && legacyAfterRollback.goals.includes('M3-6 升级保留目标')
    && legacyAfterRollback.tasks.includes('M3-6 升级保留任务')
    && oldProjects?.status === 404
    && coreRecord?.schemaVersion === 3
    && Object.values(coreRecord?.snapshot?.objectives ?? {}).some(objective => objective.title === 'M3-6 回滚保留目标'), {
    version: boot.version,
    oldProjectsStatus: oldProjects?.status ?? null,
    legacy: legacyAfterRollback,
    coreSchemaVersion: coreRecord?.schemaVersion,
  })
  evidence.stages.rollback = {
    version: boot.version,
    dependency: profileDependency(),
    legacy: legacyAfterRollback,
    oldProjectsStatus: oldProjects?.status ?? null,
    coreSchemaVersion: coreRecord?.schemaVersion,
  }
  await stopDsh()

  // Stage 5: reinstall current main fixed commit and verify rollback did not lose data.
  installFromGithub(mainCommit)
  ;({ token } = await startDsh())
  cookie = await connectOwner(token)
  apiHolder.api = new OwnerApi(origin, cookie)
  apiHolder.token = token
  api = apiHolder.api
  const bootRecovered = await api.request('/core/bootstrap', { projectId })
  const projectsRecovered = await api.request('/projects')
  const diagnosticsRecovered = await api.request('/core/diagnostics')
  const legacyRecovered = await api.request('/bootstrap')
  const recoveredProject = projectsRecovered.projects.find(project => project.id === projectId)
  check('重装当前 main 后项目、目标、旧目标/任务与数据版本保持', bootRecovered.version === '0.2.0'
    && recoveredProject?.name === 'M3-6 回滚保留项目'
    && Object.values(bootRecovered.snapshot.objectives).some(objective => objective.title === 'M3-6 回滚保留目标')
    && Object.values(legacyRecovered.state?.goals ?? {}).some(goal => goal.title === 'M3-6 升级保留目标')
    && diagnosticsRecovered.dataVersion?.aggregateSchemaVersion === 3
    && diagnosticsRecovered.hub?.projectCount >= 2, {
    version: bootRecovered.version,
    project: recoveredProject,
    objectives: Object.values(bootRecovered.snapshot.objectives).map(objective => objective.title),
    goals: Object.values(legacyRecovered.state?.goals ?? {}).map(goal => goal.title),
    dataVersion: diagnosticsRecovered.dataVersion,
    hub: diagnosticsRecovered.hub,
  })
  if (!skipUi) {
    const require = createRequire(PLAYWRIGHT_BASE)
    const { chromium } = require('playwright')
    browser ??= await chromium.launch({ headless: true, executablePath: CHROMIUM })
    const recoveredPage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    attachPageTracking(recoveredPage)
    await openPluginPage(recoveredPage, token)
    await recoveredPage.locator('#smn-project-select').selectOption(projectId)
    await recoveredPage.getByRole('tab', { name: '目标', exact: true }).click()
    await recoveredPage.waitForFunction(() => document.body.textContent.includes('M3-6 回滚保留目标'), null, { timeout: 30000 })
    await recoveredPage.waitForFunction(() => {
      const title = document.querySelector('.smn-update-title')?.textContent ?? ''
      return title.includes('已是最新版本') || title.includes('GitHub 上有新版本') || title.includes('当前安装方式不支持一键升级')
    }, null, { timeout: 30000 })
    await recoveredPage.waitForFunction(() => document.querySelector('.smn-loading') === null, null, { timeout: 30000 })
    await recoveredPage.waitForTimeout(900)
    await recoveredPage.screenshot({ path: join(shotDir, 'release-m3-6-after-rollback.png') })
    evidence.screenshots.push('release-m3-6-after-rollback.png')
    await recoveredPage.close()
  }
  evidence.stages.recovered = {
    version: bootRecovered.version,
    dependency: profileDependency(),
    projectId,
    projectName: recoveredProject?.name ?? null,
    dataVersion: diagnosticsRecovered.dataVersion,
    hub: diagnosticsRecovered.hub,
  }
  const updateRecovered = await api.request('/update?force=1')
  check('重装当前 main 后真实 GitHub 清单仍为 v0.2.0（无新 Release）', updateRecovered.latest?.version === '0.2.0'
    && updateRecovered.available === false
    && updateRecovered.updateSupported === true, updateRecovered)
  await stopDsh()

  // Stage 6: release rehearsal checks without creating a Release.
  const releaseChecksResult = await releaseChecks(dryRunManifest)
  evidence.releaseChecks = releaseChecksResult
  check('发布演练：v0.2.0 Release 存在、候选 tag 不存在（未执行 release create）', releaseChecksResult.existingRelease.exitCode === 0
    && releaseChecksResult.candidateReleaseAbsent.exitCode !== 0, {
    existing: releaseChecksResult.existingRelease,
    candidate: releaseChecksResult.candidateReleaseAbsent,
  })
  check('发布演练：仓库仍只有 v0.1.0/v0.1.1/v0.2.0 三个 Release 与 tag', releaseChecksResult.releaseTags.join(',') === 'v0.1.0,v0.1.1,v0.2.0'
    && releaseChecksResult.tags.join(',') === 'v0.1.0,v0.1.1,v0.2.0', {
    releases: releaseChecksResult.releaseTags,
    tags: releaseChecksResult.tags,
  })
  check('发布工作流既有 Release 分支成功跳过（未创建新 Release）', releaseChecksResult.latestReleaseWorkflowRun?.conclusion === 'success'
    && (releaseChecksResult.workflowSkipLog ?? []).some(line => /already exists|nothing to publish/i.test(line)), {
    run: releaseChecksResult.latestReleaseWorkflowRun,
    log: releaseChecksResult.workflowSkipLog,
  })

  const prodHashAfter = sha256File(PRODUCTION_PROFILE_PACKAGE)
  check('生产 profile 未被改动', prodHashBefore === prodHashAfter, { before: prodHashBefore, after: prodHashAfter })
  evidence.productionProfile = { path: PRODUCTION_PROFILE_PACKAGE, sha256Before: prodHashBefore, sha256After: prodHashAfter, unchanged: prodHashBefore === prodHashAfter }
  evidence.stages.releaseRehearsal = {
    candidateTag: 'v' + CANDIDATE_VERSION,
    candidateReleaseAbsent: releaseChecksResult.candidateReleaseAbsent.exitCode !== 0,
    manifestPath,
    manifest: dryRunManifest,
    releaseTags: releaseChecksResult.releaseTags,
    mainPackageVersion: JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version,
  }
  if (browser) {
    await browser.close().catch(() => {})
    browser = null
  }
  const cleanup = await cleanupCandidate()
  await stopManifestServer()
  const branchAfter = runSync('git', ['-C', REPO_ROOT, 'ls-remote', '--heads', 'origin', CANDIDATE_BRANCH])
  evidence.cleanup = {
    ...cleanup,
    remoteBranchAbsent: branchAfter.status === 0 && branchAfter.stdout.trim().length === 0,
    manifestServerStopped: manifestServer === null,
  }
  check('临时候选分支已删除且本地 worktree 已清理', cleanup.remoteBranchDeleted
    && cleanup.worktreeRemoved
    && evidence.cleanup.remoteBranchAbsent, evidence.cleanup)
  if (evidence.pageErrors.length > 0) {
    check('页面无 pageerror', false, evidence.pageErrors)
  } else {
    check('页面无 pageerror', true)
  }
  evidence.consoleErrors = evidence.consoleErrors.filter(Boolean)
  evidence.expectedConsoleNote = evidence.consoleErrors.length === 0
    ? 'none'
    : 'console errors were recorded for inspection; replacements can briefly remove the plugin route'
}

main().then(async () => {
  if (!evidence.cleanup) {
    try {
      evidence.cleanup = { ...(await cleanupCandidate()), manifestServerStopped: manifestServer === null }
    } catch (error) {
      evidence.cleanup = { error: String(error?.message ?? error) }
    }
  }
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  await stopManifestServer().catch(() => {})
  evidence.summary = {
    total: evidence.checks.length,
    passed: evidence.checks.filter(entry => entry.passed).length,
    failed: evidence.checks.filter(entry => !entry.passed).length,
  }
  writeEvidence()
  console.log('[m3-6] checks: ' + evidence.summary.passed + '/' + evidence.summary.total + ' passed')
  if (evidence.summary.failed > 0) {
    console.log('[m3-6] failed: ' + evidence.checks.filter(entry => !entry.passed).map(entry => entry.name).join('; '))
  }
  if (keep) console.log('[m3-6] kept workdir ' + workDir)
  else rmSync(workDir, { recursive: true, force: true })
  process.exit(evidence.summary.failed > 0 ? 1 : 0)
}).catch(async error => {
  console.error('[m3-6] verification failed: ' + (error?.stack ?? error))
  let cleanup = null
  try { cleanup = await cleanupCandidate() } catch (cleanupError) { cleanup = { error: String(cleanupError?.message ?? cleanupError) } }
  if (browser) await browser.close().catch(() => {})
  await stopDsh().catch(() => {})
  await stopManifestServer().catch(() => {})
  if (evidence) {
    evidence.error = String(error?.stack ?? error)
    evidence.cleanup = cleanup
    evidence.summary = {
      total: evidence.checks.length,
      passed: evidence.checks.filter(entry => entry.passed).length,
      failed: evidence.checks.filter(entry => !entry.passed).length + 1,
    }
    writeEvidence()
  }
  console.error('[m3-6] workdir kept for debugging: ' + workDir)
  process.exit(1)
})
