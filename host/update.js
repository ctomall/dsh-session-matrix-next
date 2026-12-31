import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { PluginError } from './state.js'

const PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

export const PACKAGE_NAME = PACKAGE.name
export const CURRENT_VERSION = PACKAGE.version
export const REPOSITORY = 'ctomall/dsh-session-matrix-next'
export const DEFAULT_MANIFEST_URL = 'https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json'

function versionParts(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

export function compareVersions(left, right) {
  const a = versionParts(left)
  const b = versionParts(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1
  }
  if (!a.pre.length && !b.pre.length) return 0
  if (!a.pre.length) return 1
  if (!b.pre.length) return -1
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.pre[index]
    const y = b.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const numericX = /^\d+$/.test(x)
    const numericY = /^\d+$/.test(y)
    if (numericX && numericY) return Number(x) > Number(y) ? 1 : -1
    if (numericX !== numericY) return numericX ? -1 : 1
    return x > y ? 1 : -1
  }
  return 0
}

export function isNewerVersion(candidate, current) {
  return versionParts(candidate) != null && versionParts(current) != null && compareVersions(candidate, current) > 0
}

function publicLatest(manifest) {
  if (!manifest) return null
  return {
    version: manifest.version,
    commit: manifest.commit,
    publishedAt: manifest.publishedAt ?? null,
  }
}

function errorInfo(error, fallbackCode) {
  if (error instanceof PluginError) return { code: error.code, message: error.message }
  return { code: fallbackCode, message: error?.message ?? String(error) }
}

export class UpdateManager {
  constructor({
    getPluginManager,
    currentVersion = CURRENT_VERSION,
    manifestUrl = process.env.SESSION_MATRIX_NEXT_UPDATE_URL || DEFAULT_MANIFEST_URL,
    fetchImpl = fetch,
  }) {
    this.getPluginManager = getPluginManager
    this.currentVersion = currentVersion
    this.manifestUrl = manifestUrl
    this.fetchImpl = fetchImpl
    this.cachedManifest = null
    this.cachedAt = 0
    this.inFlight = null
    this.lastUpdate = null
  }

  manager() {
    let manager = null
    try { manager = this.getPluginManager?.() ?? null } catch {}
    if (!manager) throw new PluginError('upgrade_unavailable', 'DSH pluginManager 服务不可用。')
    return manager
  }

  async installedBundle() {
    const manager = this.manager()
    if (typeof manager.listBundles !== 'function') {
      throw new PluginError('upgrade_unavailable', 'DSH pluginManager 不支持读取插件包。')
    }
    let bundles
    try { bundles = await manager.listBundles({ names: [PACKAGE_NAME] }) }
    catch (error) { throw new PluginError('upgrade_unavailable', '无法读取当前插件包：' + (error?.message ?? error)) }
    const bundle = Array.isArray(bundles) ? bundles.find(item => item?.name === PACKAGE_NAME) : null
    if (!bundle) throw new PluginError('upgrade_unavailable', '没有找到当前插件包 ' + PACKAGE_NAME + '。')
    return bundle
  }

  async fetchManifest(force = false) {
    if (!force && this.cachedManifest && Date.now() - this.cachedAt < 60_000) {
      return this.cachedManifest
    }
    let response
    try {
      response = await this.fetchImpl(this.manifestUrl, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      })
    } catch (error) {
      throw new PluginError('update_manifest_unreachable', '无法访问 GitHub 发布清单：' + (error?.message ?? error))
    }
    if (!response.ok) {
      throw new PluginError('update_manifest_unavailable', 'GitHub 发布清单不可用（HTTP ' + response.status + '）。')
    }
    let manifest
    try { manifest = await response.json() }
    catch { throw new PluginError('update_manifest_invalid', 'GitHub 发布清单不是有效 JSON。') }
    if (!manifest || typeof manifest !== 'object' || manifest.name !== PACKAGE_NAME) {
      throw new PluginError('update_manifest_invalid', '发布清单的包名与当前插件不一致。')
    }
    if (versionParts(manifest.version) == null) {
      throw new PluginError('update_manifest_invalid', '发布清单缺少有效版本号。')
    }
    if (typeof manifest.commit !== 'string' || !/^[0-9a-f]{40}$/i.test(manifest.commit)) {
      throw new PluginError('update_manifest_invalid', '发布清单缺少固定的 Git commit。')
    }
    const normalized = {
      name: PACKAGE_NAME,
      version: manifest.version,
      commit: manifest.commit.toLowerCase(),
      publishedAt: manifest.publishedAt ?? null,
    }
    this.cachedManifest = normalized
    this.cachedAt = Date.now()
    return normalized
  }

  async check({ force = false } = {}) {
    const bundle = await this.installedBundle()
    const currentVersion = bundle.version ?? this.currentVersion
    let latest = null
    try {
      latest = await this.fetchManifest(force)
    } catch (error) {
      return {
        currentVersion,
        latest: null,
        available: false,
        updateSupported: bundle.update === 'git',
        source: bundle.update ?? null,
        checkedAt: new Date().toISOString(),
        error: errorInfo(error, 'update_manifest_error'),
        inFlight: this.inFlight,
        lastUpdate: this.lastUpdate,
      }
    }
    const updateSupported = bundle.update === 'git'
    const available = updateSupported && isNewerVersion(latest.version, currentVersion)
    return {
      currentVersion,
      latest: publicLatest(latest),
      available,
      updateSupported,
      source: bundle.update ?? null,
      checkedAt: new Date().toISOString(),
      error: null,
      inFlight: this.inFlight,
      lastUpdate: this.lastUpdate,
    }
  }

  async status(options = {}) {
    return this.check(options)
  }

  async startUpdate() {
    if (this.inFlight) throw new PluginError('update_in_progress', '已有升级正在进行。')
    const status = await this.check({ force: true })
    if (status.error) throw new PluginError(status.error.code, status.error.message)
    if (!status.updateSupported) {
      throw new PluginError('upgrade_unavailable', '当前插件不是 GitHub Git 安装，无法使用一键升级。')
    }
    if (!status.available || !status.latest) {
      throw new PluginError('upgrade_not_available', '当前没有可安装的新版本。')
    }
    const latest = status.latest
    const spec = 'git+https://github.com/' + REPOSITORY + '.git#' + latest.commit
    const requestId = 'smn-update-' + Date.now() + '-' + randomUUID().replaceAll('-', '').slice(0, 16)
    const startedAt = new Date().toISOString()
    this.inFlight = { requestId, targetVersion: latest.version, startedAt }

    setImmediate(async () => {
      let result
      try {
        const manager = this.manager()
        result = await manager.updateBundle(PACKAGE_NAME, latest.version, { spec, requestId })
      } catch (error) {
        result = { error }
      }
      const application = result?.result?.application ?? (result?.error ? 'failed' : 'unknown')
      const error = result?.error
        ? errorInfo(result.error, 'update_failed')
        : result?.result?.error
          ? { code: result.result.error.code ?? 'update_failed', message: result.result.error.diagnostic ?? result.result.error.code ?? '升级失败' }
          : null
      this.lastUpdate = {
        status: ['applied', 'restart-required', 'cancelled', 'overridden'].includes(application) ? application : 'failed',
        targetVersion: latest.version,
        startedAt,
        finishedAt: new Date().toISOString(),
        error,
      }
      this.inFlight = null
    })

    return {
      ...status,
      inFlight: this.inFlight,
      lastUpdate: this.lastUpdate,
    }
  }
}
