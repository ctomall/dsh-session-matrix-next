import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { CommandError } from './errors.js'
import {
  CORE_DOMAIN_NAME,
  CORE_TABLE_NAME,
  CoreService,
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECT_NAME,
} from '../core-service.js'
import { openDshTableStorage } from '../adapters/storage.js'
import { stableStringify } from '../infra/retention.js'
import {
  ALL_PROJECTS_DEFAULT_AUTO_EVENT_LIMIT,
  ALL_PROJECTS_DEFAULT_SEAT_LIMIT,
  encodeAggregateItemCursor,
  mergeAutoEngineViews,
  parseAggregateInboxLimit,
  parseAggregateItemCursor,
  parseAggregateItemLimit,
  parseAggregateItemScope,
} from './workbench-view.js'
import { planAutoSeatCreation, sessionPolicyOf } from '../domain/model.js'
import {
  GLOBAL_OBSERVABILITY_KEY,
  buildGlobalObservabilityRecord,
  parseGlobalObservabilityRecord,
  projectObservabilityKey,
} from './metrics-persistence.js'
import { migrationBackupKey, migrationRecordKey } from '../infra/data-migrations.js'

export const PROJECT_REGISTRY_FORMAT = 'smn-project-registry/1'
export const SESSION_DIRECTORY_FORMAT = 'smn-session-directory/1'
export const SESSION_CREATIONS_FORMAT = 'smn-session-creations/1'
export const PROJECT_REGISTRY_KEY = 'registry/projects'
export const SESSION_DIRECTORY_KEY = 'registry/session-bindings'
export const SESSION_CREATIONS_KEY = 'registry/session-creations'
export const DEFAULT_MAX_PROJECTS = 20
export const MAX_PROJECT_NAME_LENGTH = 120

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assert(condition, code, message, details) {
  if (!condition) throw new CommandError(code, message, details)
}

function normalizeProjectEntry(entry, now) {
  assert(isPlainObject(entry), 'invalid_project_registry', '项目注册表条目必须是对象。')
  assert(typeof entry.id === 'string' && entry.id.trim().length > 0, 'invalid_project_registry', '项目注册表条目缺少项目 ID。')
  assert(typeof entry.name === 'string' && entry.name.trim().length > 0, 'invalid_project_registry', '项目注册表条目缺少项目名称。')
  return {
    id: entry.id,
    name: entry.name,
    rootPath: typeof entry.rootPath === 'string' ? entry.rootPath : '',
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : now,
    updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : now,
  }
}

function summarizeDirectory(directory) {
  const bindings = Object.values(directory?.bindings ?? {})
  return {
    bound: bindings.filter(binding => binding.status === 'bound').length,
    conflicts: bindings.filter(binding => binding.status === 'conflict').length,
  }
}

function operationEventPayload(record, eventType) {
  const event = record?.events?.find(item => item.type === eventType)
  return event?.payload ?? null
}

function operationConflict(command, record, detail) {
  return new CommandError('operation_conflict', 'operationId 已被另一条不同的席位命令使用。', {
    operationId: command.operationId,
    type: record?.publicResult?.type ?? null,
    ...detail,
  })
}

function replaySeatCreate(command, record) {
  if (record.publicResult.type !== 'seat.create') {
    throw operationConflict(command, record)
  }
  const payload = operationEventPayload(record, 'seat.bound')
  if (payload !== null) {
    const input = command.payload ?? {}
    const label = typeof input.label === 'string' ? input.label.trim() : input.label
    const roles = Array.isArray(input.roles)
      ? input.roles.map(role => typeof role === 'string' ? role.trim() : role)
      : input.roles
    const maxRuns = input.capacity?.maxRuns ?? 1
    const seatId = typeof input.seatId === 'string' ? input.seatId.trim() : input.seatId
    if (
      payload.label !== label
      || stableStringify(payload.roles) !== stableStringify(roles)
      || (payload.capacity?.maxRuns ?? 1) !== maxRuns
      || (seatId !== undefined && seatId !== payload.seatId)
    ) {
      throw operationConflict(command, record, { seatId: payload.seatId ?? null })
    }
  }
  return record.publicResult
}

function replaySeatRotate(command, record) {
  if (record.publicResult.type !== 'seat.rotate') {
    throw operationConflict(command, record)
  }
  const payload = operationEventPayload(record, 'seat.rotated')
  if (payload !== null) {
    const input = command.payload ?? {}
    const seatId = typeof input.seatId === 'string' ? input.seatId.trim() : input.seatId
    const expectedSessionId = typeof input.expectedSessionId === 'string' && input.expectedSessionId.length > 0
      ? input.expectedSessionId
      : null
    const reason = typeof input.reason === 'string' && input.reason.trim().length > 0
      ? input.reason.trim()
      : 'manual'
    if (
      payload.seatId !== seatId
      || (expectedSessionId !== null && payload.fromSessionId !== expectedSessionId)
      || (payload.reason ?? 'manual') !== reason
    ) {
      throw operationConflict(command, record, { seatId: payload.seatId ?? null })
    }
  }
  return record.publicResult
}

function replaySeatUnbind(command, record) {
  if (record.publicResult.type !== 'seat.unbind') {
    throw operationConflict(command, record)
  }
  const payload = operationEventPayload(record, 'seat.unbound')
  const input = command.payload ?? {}
  const seatId = typeof input.seatId === 'string' ? input.seatId.trim() : input.seatId
  if (payload !== null && payload.seatId !== seatId) {
    throw operationConflict(command, record, { seatId: payload.seatId ?? null })
  }
  return record.publicResult
}

function normalizeSeatCreateInput(snapshot, payload) {
  assert(isPlainObject(payload), 'invalid_payload', 'seat.create 参数必须是对象。')
  assert(payload.sessionId === undefined, 'invalid_payload', 'seat.create 的会话 ID 由 Host 生成，不能由调用方指定。')
  const label = typeof payload.label === 'string' ? payload.label.trim() : ''
  assert(label.length > 0, 'invalid_payload', '席位标签必须是非空字符串。')
  assert(Array.isArray(payload.roles), 'invalid_payload', '席位角色必须是数组。')
  const roles = payload.roles.map(role => typeof role === 'string' ? role.trim() : role)
  assert(roles.length > 0, 'invalid_payload', '席位至少需要一个角色。')
  assert(roles.every(role => typeof role === 'string' && role.length > 0), 'invalid_payload', '席位角色必须是非空字符串。')
  assert(new Set(roles).size === roles.length, 'invalid_payload', '席位角色不能重复。')
  const catalog = new Set((snapshot.project?.roleCatalog ?? []).map(role => role.id))
  for (const role of roles) {
    assert(catalog.has(role), 'role_not_found', '角色不在项目角色目录中：' + role)
  }
  const capacity = payload.capacity ?? { maxRuns: 1 }
  assert(isPlainObject(capacity), 'invalid_payload', '席位容量必须是对象。')
  const maxRuns = capacity.maxRuns ?? 1
  assert(Number.isSafeInteger(maxRuns) && maxRuns > 0, 'invalid_payload', '席位容量 maxRuns 必须是正整数。')
  let title = null
  if (payload.title !== undefined && payload.title !== null) {
    assert(typeof payload.title === 'string', 'invalid_payload', '会话标题必须是字符串或 null。')
    const trimmed = payload.title.trim()
    if (trimmed.length > 0) {
      assert(trimmed.length <= 80, 'invalid_payload', '会话标题不能超过 80 个字符。')
      title = trimmed
    }
  }
  let agentPreset = null
  if (payload.agentPreset !== undefined && payload.agentPreset !== null && payload.agentPreset !== '') {
    assert(typeof payload.agentPreset === 'string', 'invalid_payload', 'DSH 预设必须是非空字符串或 null。')
    const trimmed = payload.agentPreset.trim()
    assert(trimmed.length > 0 && trimmed.length <= 80, 'invalid_payload', 'DSH 预设不能超过 80 个字符。')
    agentPreset = trimmed
  }
  let seatId = null
  if (payload.seatId !== undefined) {
    assert(
      typeof payload.seatId === 'string' && payload.seatId.trim().length > 0,
      'invalid_payload',
      '席位 ID 必须是非空字符串。',
    )
    seatId = payload.seatId.trim()
  }
  return { label, roles, capacity: { maxRuns }, seatId, title, agentPreset }
}

function normalizeRotationMetadata(payload, seat) {
  let title = seat.label + ' · 新会话'
  if (payload?.title !== undefined && payload.title !== null) {
    assert(typeof payload.title === 'string', 'invalid_payload', '会话标题必须是字符串或 null。')
    const trimmed = payload.title.trim()
    assert(trimmed.length <= 80, 'invalid_payload', '会话标题不能超过 80 个字符。')
    if (trimmed.length > 0) title = trimmed
  }
  let agentPreset = null
  if (payload?.agentPreset !== undefined && payload.agentPreset !== null && payload.agentPreset !== '') {
    assert(typeof payload.agentPreset === 'string', 'invalid_payload', 'DSH 预设必须是非空字符串或 null。')
    const trimmed = payload.agentPreset.trim()
    assert(trimmed.length > 0 && trimmed.length <= 80, 'invalid_payload', 'DSH 预设不能超过 80 个字符。')
    agentPreset = trimmed
  }
  return { title, agentPreset }
}

function newSeatId() {
  return 'seat_' + randomUUID().replaceAll('-', '').slice(0, 20)
}

/**
 * Owner of the shared core storage table and all project runtimes.
 *
 * v1 remains a single Host and single owner. Multiple projects can live in the
 * same plugin process: each project keeps its own aggregate, single-writer
 * Actor and worker instances, while this hub owns project creation/routing and
 * the cross-project session binding directory. There is deliberately no
 * cross-project task sharing or global scheduler in v1.
 */
export class ProjectHub {
  constructor({
    storageDomain,
    sessions,
    projectId = DEFAULT_PROJECT_ID,
    projectName = DEFAULT_PROJECT_NAME,
    rootPath = '',
    clock = () => new Date().toISOString(),
    structuredLogger = null,
    notifications = null,
    commandRateLimit = { windowMs: 60_000, max: 600 },
    maxPendingCommands = 64,
    globalRateLimiter = null,
    pluginVersion = null,
    maxProjects = DEFAULT_MAX_PROJECTS,
    onRuntimeOpened = null,
    onRuntimeClosed = null,
    listAgentPresets = null,
    constraintFileSync = false,
  } = {}) {
    if (storageDomain === null || typeof storageDomain !== 'object' || typeof storageDomain.open !== 'function') {
      throw new TypeError('ProjectHub 需要 DSH storageDomain 服务。')
    }
    if (sessions === null || typeof sessions !== 'object' || typeof sessions.listSessions !== 'function') {
      throw new TypeError('ProjectHub 需要会话适配器。')
    }
    if (typeof projectId !== 'string' || projectId.trim().length === 0) {
      throw new TypeError('projectId 必须是非空字符串。')
    }
    if (typeof projectName !== 'string' || projectName.trim().length === 0) {
      throw new TypeError('projectName 必须是非空字符串。')
    }
    if (typeof rootPath !== 'string') throw new TypeError('rootPath 必须是字符串。')
    if (typeof clock !== 'function') throw new TypeError('clock 必须是函数。')
    if (!Number.isSafeInteger(maxProjects) || maxProjects < 1) throw new TypeError('maxProjects 必须是正整数。')
    if (onRuntimeOpened !== null && typeof onRuntimeOpened !== 'function') {
      throw new TypeError('onRuntimeOpened 必须是函数或 null。')
    }
    if (onRuntimeClosed !== null && typeof onRuntimeClosed !== 'function') {
      throw new TypeError('onRuntimeClosed 必须是函数或 null。')
    }
    if (listAgentPresets !== null && typeof listAgentPresets !== 'function') {
      throw new TypeError('listAgentPresets 必须是函数或 null。')
    }
    if (typeof constraintFileSync !== 'boolean') {
      throw new TypeError('constraintFileSync 必须是布尔值。')
    }
    this.storageDomain = storageDomain
    this.sessions = sessions
    this.defaultProjectId = projectId
    this.projectName = projectName
    this.rootPath = rootPath
    this.clock = clock
    this.structuredLogger = structuredLogger
    this.notifications = notifications
    this.commandRateLimit = commandRateLimit
    this.maxPendingCommands = maxPendingCommands
    this.globalRateLimiter = globalRateLimiter
    this.pluginVersion = pluginVersion
    this.maxProjects = maxProjects
    this.onRuntimeOpened = onRuntimeOpened
    this.onRuntimeClosed = onRuntimeClosed
    this.listAgentPresets = listAgentPresets
    this.constraintFileSync = constraintFileSync

    this.storageHandle = null
    this.storage = null
    this.sharedDomain = null
    this.runtimes = new Map()
    this.registry = null
    this.directory = { format: SESSION_DIRECTORY_FORMAT, schemaVersion: 1, bindings: {}, updatedAt: null }
    this.creationJournal = { format: SESSION_CREATIONS_FORMAT, schemaVersion: 1, entries: {}, updatedAt: null }
    this.registryQueue = Promise.resolve()
    this.bindQueue = Promise.resolve()
    this.provisioning = new Set()
    this.autoRotating = new Set()
    this.seatChangeListeners = new Set()
    this.metricsQueue = Promise.resolve()
    this.globalMetricsPersistence = { restored: false, loadedAt: null, lastSavedAt: null, lastError: null }
  }

  async open() {
    if (this.storageHandle !== null) return
    const handle = await openDshTableStorage(this.storageDomain, {
      domainName: CORE_DOMAIN_NAME,
      version: 1,
      tableName: CORE_TABLE_NAME,
    })
    this.storageHandle = handle
    this.storage = handle.storage
    // Project services share the one domain handle the hub opened. Each
    // service gets its own storage port over the same table, but closing a
    // service must not close the hub's domain.
    this.sharedDomain = {
      open: async spec => ({
        name: spec.name,
        table: () => handle.table,
        close: async () => {},
      }),
    }
    try {
      await this.loadGlobalMetricsPersistence()
      const registry = await this.readOrCreateRegistry()
      this.registry = registry.registry
      for (const entry of this.registry.projects) {
        await this.openRuntime(entry)
      }
      this.syncRegistryFromRuntimes()
      if (registry.changed || this.registryDirty) await this.persistRegistry()
      this.registryDirty = false
      await this.reconcileDirectory()
      this.creationJournal = await this.readExistingCreationJournal()
      await this.reconcileSessionCreations()
    } catch (error) {
      await this.close().catch(() => {})
      throw error
    }
  }

  async close() {
    this.started = false
    try { await this.persistMetrics({ trigger: 'close' }) } catch {}
    for (const runtime of this.runtimes.values()) {
      try { runtime.unsubscribeSeatChange?.() } catch {}
      try { await runtime.core.close() } catch {}
    }
    this.runtimes.clear()
    this.seatChangeListeners.clear()
    const handle = this.storageHandle
    this.storageHandle = null
    this.storage = null
    this.sharedDomain = null
    if (handle !== null) await handle.close()
  }

  async loadGlobalMetricsPersistence() {
    const loadedAt = this.clock()
    this.globalMetricsPersistence = { restored: false, loadedAt, lastSavedAt: null, lastError: null }
    try {
      const raw = await this.storage.read(GLOBAL_OBSERVABILITY_KEY)
      const record = parseGlobalObservabilityRecord(raw)
      if (record === null) return
      this.structuredLogger?.restoreStats?.(record.logs)
      this.notifications?.restoreStats?.(record.notifications)
      this.globalRateLimiter?.restoreStats?.(record.globalRateLimit)
      this.globalMetricsPersistence = {
        restored: true,
        loadedAt,
        lastSavedAt: record.savedAt,
        lastError: null,
      }
    } catch {
      this.globalMetricsPersistence = { restored: false, loadedAt, lastSavedAt: null, lastError: 'read_failed' }
    }
  }

  metricsPersistenceSummary() {
    return {
      project: null,
      global: { ...this.globalMetricsPersistence },
    }
  }

  /**
   * Flush cumulative runtime counters (per project) and shared logger,
   * notification and global-rate-limit counters to auxiliary observability
   * keys. Writes are serialized so a periodic flush cannot overwrite newer
   * data with an older snapshot. Failures are captured for diagnostics and
   * never interrupt project commands.
   */
  async persistMetrics({ trigger = 'manual' } = {}) {
    const task = this.metricsQueue.then(async () => {
      if (this.storage === null) {
        return { saved: false, reason: 'not_open', trigger, savedAt: null, projects: [] }
      }
      const savedAt = this.clock()
      const projects = []
      for (const runtime of [...this.runtimes.values()]) {
        let result
        try {
          result = await runtime.core.persistMetrics({ savedAt })
        } catch {
          result = { saved: false, reason: 'persist_failed', savedAt: null }
        }
        projects.push({ projectId: runtime.projectId, ...result })
      }
      const record = buildGlobalObservabilityRecord({
        savedAt,
        logs: this.structuredLogger?.stats?.() ?? null,
        notifications: this.notifications?.stats?.() ?? null,
        globalRateLimit: this.globalRateLimiter?.stats?.() ?? null,
      })
      try {
        await this.storage.write(GLOBAL_OBSERVABILITY_KEY, structuredClone(record))
        this.globalMetricsPersistence = {
          ...this.globalMetricsPersistence,
          lastSavedAt: savedAt,
          lastError: null,
        }
        return { saved: true, trigger, savedAt, projects }
      } catch {
        this.globalMetricsPersistence = {
          ...this.globalMetricsPersistence,
          lastError: 'write_failed',
        }
        return { saved: false, reason: 'write_failed', trigger, savedAt: null, projects }
      }
    })
    this.metricsQueue = task.catch(() => {})
    return task
  }

  async readOrCreateRegistry() {
    const now = this.clock()
    const raw = await this.storage.read(PROJECT_REGISTRY_KEY)
    if (raw === undefined || raw === null) {
      const registry = {
        format: PROJECT_REGISTRY_FORMAT,
        schemaVersion: 1,
        projects: [{
          id: this.defaultProjectId,
          name: this.projectName,
          rootPath: this.rootPath,
          createdAt: now,
          updatedAt: now,
        }],
        updatedAt: now,
      }
      return { registry, changed: true }
    }
    assert(isPlainObject(raw), 'invalid_project_registry', '项目注册表必须是对象。')
    assert(
      raw.format === PROJECT_REGISTRY_FORMAT && raw.schemaVersion <= 1,
      'schema_too_new',
      '项目注册表由更高版本或未知格式写入，当前仅支持 ' + PROJECT_REGISTRY_FORMAT + '。',
    )
    assert(raw.schemaVersion === 1 && Array.isArray(raw.projects), 'invalid_project_registry', '项目注册表格式无效。')
    const projects = []
    const ids = new Set()
    const names = new Set()
    for (const item of raw.projects) {
      const entry = normalizeProjectEntry(item, now)
      assert(!ids.has(entry.id), 'invalid_project_registry', '项目注册表包含重复项目 ID：' + entry.id)
      assert(!names.has(entry.name), 'invalid_project_registry', '项目注册表包含重复项目名称：' + entry.name)
      ids.add(entry.id)
      names.add(entry.name)
      projects.push(entry)
    }
    let changed = false
    if (!projects.some(entry => entry.id === this.defaultProjectId)) {
      projects.unshift({
        id: this.defaultProjectId,
        name: this.projectName,
        rootPath: this.rootPath,
        createdAt: now,
        updatedAt: now,
      })
      changed = true
    }
    return {
      registry: {
        format: PROJECT_REGISTRY_FORMAT,
        schemaVersion: 1,
        projects,
        updatedAt: changed ? now : raw.updatedAt ?? now,
      },
      changed,
    }
  }

  async persistRegistry() {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    this.registry.updatedAt = this.clock()
    await this.storage.write(PROJECT_REGISTRY_KEY, structuredClone(this.registry))
  }

  async openRuntime(entry) {
    const core = new CoreService({
      storageDomain: this.sharedDomain,
      sessions: this.sessions,
      projectId: entry.id,
      projectName: entry.name,
      rootPath: entry.rootPath,
      clock: this.clock,
      structuredLogger: this.structuredLogger,
      notifications: this.notifications,
      commandRateLimit: this.commandRateLimit,
      maxPendingCommands: this.maxPendingCommands,
      globalRateLimiter: this.globalRateLimiter,
      pluginVersion: this.pluginVersion,
      constraintFileSync: this.constraintFileSync,
    })
    await core.open()
    const meta = core.projectMeta()
    if (meta !== null && (entry.name !== meta.name || entry.rootPath !== meta.rootPath)) {
      entry.name = meta.name
      entry.rootPath = meta.rootPath
      entry.updatedAt = this.clock()
      this.registryDirty = true
    }
    const runtime = {
      projectId: entry.id,
      core,
      entry,
      unsubscribeSeatChange: null,
    }
    runtime.unsubscribeSeatChange = core.onSeatChange(() => this.notifySeatChange())
    this.runtimes.set(entry.id, runtime)
    try {
      await this.reconcileSeatWorkspaces(runtime)
      if (this.onRuntimeOpened !== null) await this.onRuntimeOpened(runtime)
    } catch (error) {
      this.runtimes.delete(entry.id)
      try { runtime.unsubscribeSeatChange?.() } catch {}
      await core.close().catch(() => {})
      throw error
    }
    this.structuredLogger?.info?.('hub', 'project.opened', {
      projectId: entry.id,
      projectName: meta?.name ?? entry.name,
      projectCount: this.runtimes.size,
    })
    return runtime
  }

  syncRegistryFromRuntimes() {
    for (const runtime of this.runtimes.values()) {
      const meta = runtime.core.projectMeta()
      if (meta === null) continue
      if (runtime.entry.name !== meta.name || runtime.entry.rootPath !== meta.rootPath) {
        runtime.entry.name = meta.name
        runtime.entry.rootPath = meta.rootPath
        runtime.entry.updatedAt = this.clock()
        this.registryDirty = true
      }
    }
  }

  async readExistingDirectory() {
    const raw = await this.storage.read(SESSION_DIRECTORY_KEY)
    if (raw === undefined || raw === null) return null
    assert(isPlainObject(raw), 'invalid_session_directory', '会话绑定目录必须是对象。')
    assert(
      raw.format === SESSION_DIRECTORY_FORMAT && raw.schemaVersion <= 1,
      'schema_too_new',
      '会话绑定目录由更高版本或未知格式写入，当前仅支持 ' + SESSION_DIRECTORY_FORMAT + '。',
    )
    assert(raw.schemaVersion === 1 && isPlainObject(raw.bindings), 'invalid_session_directory', '会话绑定目录格式无效。')
    return raw
  }

  async reconcileDirectory() {
    const now = this.clock()
    const previous = await this.readExistingDirectory()
    const candidates = new Map()
    for (const runtime of [...this.runtimes.values()].sort((left, right) => left.projectId.localeCompare(right.projectId))) {
      for (const seat of runtime.core.boundSeats()) {
        const list = candidates.get(seat.sessionId) ?? []
        if (!list.some(item => item.projectId === runtime.projectId && item.seatId === seat.seatId)) {
          list.push({ projectId: runtime.projectId, seatId: seat.seatId })
        }
        candidates.set(seat.sessionId, list)
      }
    }
    const bindings = {}
    let conflicts = 0
    for (const sessionId of [...candidates.keys()].sort()) {
      const list = candidates.get(sessionId)
      const previousBinding = previous?.bindings?.[sessionId]
      if (list.length === 1) {
        const [item] = list
        const same = previousBinding?.status === 'bound'
          && previousBinding.projectId === item.projectId
          && previousBinding.seatId === item.seatId
        bindings[sessionId] = {
          status: 'bound',
          projectId: item.projectId,
          seatId: item.seatId,
          updatedAt: same ? previousBinding.updatedAt : now,
        }
      } else {
        conflicts += 1
        bindings[sessionId] = {
          status: 'conflict',
          projects: list,
          updatedAt: now,
        }
      }
    }
    const next = {
      format: SESSION_DIRECTORY_FORMAT,
      schemaVersion: 1,
      bindings,
      updatedAt: now,
    }
    if (previous !== null && stableStringify(previous.bindings) === stableStringify(bindings)) {
      this.directory = previous
    } else {
      this.directory = next
      await this.storage.write(SESSION_DIRECTORY_KEY, structuredClone(next))
    }
    if (conflicts > 0) {
      this.structuredLogger?.warn?.('hub', 'directory.conflict', {
        conflictCount: conflicts,
        directory: {
          bound: Object.values(bindings).filter(binding => binding.status === 'bound').length,
          conflicts,
        },
      })
    }
    return this.directory
  }

  async persistDirectory() {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    await this.storage.write(SESSION_DIRECTORY_KEY, structuredClone(this.directory))
  }

  async readExistingCreationJournal() {
    const raw = await this.storage.read(SESSION_CREATIONS_KEY)
    if (raw === undefined || raw === null) {
      return { format: SESSION_CREATIONS_FORMAT, schemaVersion: 1, entries: {}, updatedAt: this.clock() }
    }
    assert(isPlainObject(raw), 'invalid_session_creations', '会话创建日志必须是对象。')
    assert(
      raw.format === SESSION_CREATIONS_FORMAT && raw.schemaVersion <= 1,
      'schema_too_new',
      '会话创建日志由更高版本或未知格式写入，当前仅支持 ' + SESSION_CREATIONS_FORMAT + '。',
    )
    assert(raw.schemaVersion === 1 && isPlainObject(raw.entries), 'invalid_session_creations', '会话创建日志格式无效。')
    return {
      format: SESSION_CREATIONS_FORMAT,
      schemaVersion: 1,
      entries: structuredClone(raw.entries),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    }
  }

  async persistCreationJournal() {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    this.creationJournal.updatedAt = this.clock()
    await this.storage.write(SESSION_CREATIONS_KEY, structuredClone(this.creationJournal))
  }

  async writeCreationEntry(entry) {
    const previous = this.creationJournal.entries[entry.operationId]
    this.creationJournal.entries[entry.operationId] = { ...entry, updatedAt: this.clock() }
    try {
      await this.persistCreationJournal()
    } catch (error) {
      if (previous === undefined) delete this.creationJournal.entries[entry.operationId]
      else this.creationJournal.entries[entry.operationId] = previous
      throw new CommandError('session_create_failed', '无法记录会话创建意图：' + (error?.message ?? error), {
        operationId: entry.operationId,
        seatId: entry.seatId ?? null,
      })
    }
  }

  async removeCreationEntry(operationId, { persist = true } = {}) {
    if (this.creationJournal.entries[operationId] === undefined) return
    delete this.creationJournal.entries[operationId]
    if (!persist) return
    try {
      await this.persistCreationJournal()
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'session.creation_journal_persist_failed', {
        operationId,
        code: error?.code ?? null,
      })
    }
  }

  creationJournalSummary() {
    const entries = Object.values(this.creationJournal?.entries ?? {})
    return {
      total: entries.length,
      cleanupFailed: entries.filter(entry => (
        entry?.cleanupFailedAt !== undefined && entry?.cleanupFailedAt !== null
      )).length,
    }
  }

  /**
   * Apply the requested DSH session title after creation and before binding.
   * A title rejection leaves an unbound session behind, so it is cleaned up
   * through the same creation journal as any other failed creation.
   */
  async applyCreatedSessionTitle({ operationId, projectId, seatId, sessionId, title, origin }) {
    if (typeof this.sessions.renameSession !== 'function') {
      const cleaned = await this.cleanupCreationEntry(operationId)
      throw new CommandError(
        'session_create_failed',
        '创建新会话失败：当前 DSH 版本不允许设置会话标题。',
        { seatId, sessionId, cleaned },
      )
    }
    try {
      return await this.sessions.renameSession(sessionId, title)
    } catch (error) {
      const cleaned = await this.cleanupCreationEntry(operationId)
      this.structuredLogger?.warn?.('hub', origin + '.session_title_failed', {
        projectId,
        seatId,
        sessionId,
        cleaned,
        code: error?.code ?? null,
      })
      throw new CommandError(
        'session_create_failed',
        '创建新会话后设置标题失败：' + (error?.message ?? error),
        { seatId, sessionId, cleaned },
      )
    }
  }

  /**
   * Remove a session this host created for a seat but could not bind. DSH has
   * no hard delete, so the orphan is archived (stopping any accidental work)
   * and its creation journal entry is kept until archiving succeeds.
   */
  async cleanupCreatedSession(entry) {
    if (typeof entry?.sessionId !== 'string' || entry.sessionId.length === 0) return true
    if (typeof this.sessions.archiveSession !== 'function') {
      this.structuredLogger?.warn?.('hub', 'session.creation_cleanup_unavailable', {
        projectId: entry.projectId ?? null,
        seatId: entry.seatId ?? null,
      })
      return false
    }
    try {
      await this.sessions.archiveSession(entry.sessionId, { stopActivity: true })
    } catch (error) {
      if (error?.code === 'session_not_found') {
        this.structuredLogger?.info?.('hub', 'session.creation_missing', {
          projectId: entry.projectId ?? null,
          seatId: entry.seatId ?? null,
          sessionId: entry.sessionId,
        })
        return true
      }
      this.structuredLogger?.warn?.('hub', 'session.creation_cleanup_failed', {
        projectId: entry.projectId ?? null,
        seatId: entry.seatId ?? null,
        sessionId: entry.sessionId,
        code: error?.code ?? null,
        message: error?.message ?? String(error),
      })
      return false
    }
    this.structuredLogger?.info?.('hub', 'session.creation_cleaned', {
      projectId: entry.projectId ?? null,
      seatId: entry.seatId ?? null,
      sessionId: entry.sessionId,
      origin: entry.origin ?? null,
    })
    return true
  }

  async cleanupCreationEntry(operationId) {
    const entry = this.creationJournal.entries[operationId]
    if (entry === undefined) return true
    const cleaned = await this.cleanupCreatedSession(entry)
    if (!cleaned) {
      this.creationJournal.entries[operationId] = { ...entry, cleanupFailedAt: this.clock() }
      try { await this.persistCreationJournal() } catch {}
      return false
    }
    await this.removeCreationEntry(operationId)
    return true
  }

  /**
   * Recover creation intents left by a crash. A committed seat.create or
   * seat.rotate operation owns its session and the intent is dropped; every
   * other intent is an orphan and is archived. Runs during open() before
   * project workers start.
   */
  async reconcileSessionCreations() {
    const entries = Object.values(this.creationJournal.entries)
    if (entries.length === 0) return
    let changed = false
    for (const entry of entries) {
      const runtime = this.runtimes.get(entry.projectId)
      const record = runtime === undefined ? null : runtime.core.operationRecord(entry.operationId)
      const expectedEventType = entry.operationType === 'seat.rotate' ? 'seat.rotated' : 'seat.bound'
      const event = record?.events?.find(item => item.type === expectedEventType)
      const committed = record !== null
        && record.publicResult.type === entry.operationType
        && (event === undefined || event.payload?.sessionId === entry.sessionId)
      if (committed) {
        delete this.creationJournal.entries[entry.operationId]
        changed = true
        continue
      }
      const cleaned = await this.cleanupCreatedSession(entry)
      if (cleaned) {
        delete this.creationJournal.entries[entry.operationId]
        changed = true
      } else if (entry.cleanupFailedAt === undefined || entry.cleanupFailedAt === null) {
        this.creationJournal.entries[entry.operationId] = { ...entry, cleanupFailedAt: this.clock() }
        changed = true
      }
    }
    if (changed) {
      try {
        await this.persistCreationJournal()
      } catch (error) {
        this.structuredLogger?.warn?.('hub', 'session.creation_reconcile_persist_failed', {
          code: error?.code ?? null,
        })
      }
    }
  }

  /**
   * Build the DSH session.create location for a new member Session. DSH
   * accepts workspaceId or cwd, never both: a resolved project Workspace is
   * preferred, and the legacy cwd form is the explicit fallback when the
   * Workspace service is unavailable or cannot resolve the project directory.
   */
  async sessionCreateLocation(runtime) {
    const rootPath = typeof runtime.entry.rootPath === 'string' ? runtime.entry.rootPath.trim() : ''
    if (rootPath.length === 0) return { request: {}, workspaceId: null }
    if (typeof this.sessions.ensureWorkspace === 'function') {
      try {
        const workspace = await this.sessions.ensureWorkspace(rootPath, runtime.entry.name)
        if (
          workspace !== null
          && workspace !== undefined
          && typeof workspace.id === 'string'
          && workspace.id.length > 0
        ) {
          return { request: { workspaceId: workspace.id }, workspaceId: workspace.id }
        }
      } catch (error) {
        this.structuredLogger?.warn?.('hub', 'seat.workspace_resolve_failed', {
          projectId: runtime.projectId,
          code: error?.code ?? null,
        })
      }
    }
    return { request: { cwd: rootPath }, workspaceId: null }
  }

  logWorkspaceReconciliation(projectId, summary) {
    if (summary === null || summary === undefined) return
    if (Array.isArray(summary.attached) && summary.attached.length > 0) {
      this.structuredLogger?.info?.('hub', 'seat.workspace_sessions_attached', {
        projectId,
        workspaceId: summary.workspaceId ?? null,
        attached: summary.attached.length,
      })
    }
    if (Array.isArray(summary.failed) && summary.failed.length > 0) {
      const codes = [...new Set(
        summary.failed
          .map(item => item?.code)
          .filter(code => typeof code === 'string' && code.length > 0),
      )]
      this.structuredLogger?.warn?.('hub', 'seat.workspace_session_attach_failed', {
        projectId,
        workspaceId: summary.workspaceId ?? null,
        failed: summary.failed.length,
        codes,
      })
    }
  }

  /**
   * Move every current and historical member Session that no DSH Workspace
   * accounts yet into the project's Workspace. Runs while the project runtime
   * opens, before its workers start, and never blocks opening on a failure.
   */
  async reconcileSeatWorkspaces(runtime) {
    if (typeof this.sessions.reconcileSessionWorkspaces !== 'function') return null
    const rootPath = typeof runtime.entry.rootPath === 'string' ? runtime.entry.rootPath.trim() : ''
    if (rootPath.length === 0) return null
    let boot
    try {
      boot = await runtime.core.bootstrap()
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'seat.workspace_reconcile_read_failed', {
        projectId: runtime.projectId,
        code: error?.code ?? null,
      })
      return null
    }
    const sessionIds = []
    for (const seat of Object.values(boot.snapshot.seats ?? {})) {
      if (typeof seat?.sessionId === 'string' && seat.sessionId.length > 0) sessionIds.push(seat.sessionId)
      for (const entry of Array.isArray(seat?.sessionHistory) ? seat.sessionHistory : []) {
        if (typeof entry?.sessionId === 'string' && entry.sessionId.length > 0) sessionIds.push(entry.sessionId)
      }
    }
    if (sessionIds.length === 0) return null
    try {
      const summary = await this.sessions.reconcileSessionWorkspaces({
        rootPath,
        title: runtime.entry.name,
        sessionIds,
      })
      this.logWorkspaceReconciliation(runtime.projectId, summary)
      return summary
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'seat.workspace_reconcile_failed', {
        projectId: runtime.projectId,
        code: error?.code ?? null,
      })
      return null
    }
  }

  /**
   * Attach one newly bound member Session when no Workspace accounts it yet;
   * Sessions already owned by any Workspace are left alone.
   */
  async ensureSeatSessionWorkspace(runtime, sessionId) {
    if (typeof this.sessions.reconcileSessionWorkspaces !== 'function') return null
    const rootPath = typeof runtime.entry.rootPath === 'string' ? runtime.entry.rootPath.trim() : ''
    if (rootPath.length === 0 || typeof sessionId !== 'string' || sessionId.length === 0) return null
    try {
      const summary = await this.sessions.reconcileSessionWorkspaces({
        rootPath,
        title: runtime.entry.name,
        sessionIds: [sessionId],
      })
      this.logWorkspaceReconciliation(runtime.projectId, summary)
      return summary
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'seat.workspace_bind_failed', {
        projectId: runtime.projectId,
        code: error?.code ?? null,
      })
      return null
    }
  }

  /**
   * Make the cross-project session directory match the seat's current bound
   * session. Older bindings of the same seat are removed; a conflicting or
   * other-project binding is never overwritten.
   */
  async syncSeatBinding(projectId, seatId) {
    if (typeof seatId !== 'string' || seatId.length === 0) return null
    const runtime = this.runtimes.get(projectId)
    if (runtime === undefined) return null
    const boot = await runtime.core.bootstrap()
    const seat = boot.snapshot.seats?.[seatId]
    let changed = false
    for (const [sessionId, binding] of Object.entries(this.directory.bindings)) {
      if (
        binding?.status === 'bound'
        && binding.projectId === projectId
        && binding.seatId === seatId
        && !(seat?.state === 'bound' && seat.sessionId === sessionId)
      ) {
        delete this.directory.bindings[sessionId]
        changed = true
      }
    }
    if (seat?.state === 'bound' && typeof seat.sessionId === 'string' && seat.sessionId.length > 0) {
      const existing = this.directory.bindings[seat.sessionId]
      const same = existing?.status === 'bound'
        && existing.projectId === projectId
        && existing.seatId === seatId
      if (!same) {
        if (existing === undefined) {
          this.directory.bindings[seat.sessionId] = {
            status: 'bound',
            projectId,
            seatId,
            updatedAt: this.clock(),
          }
          changed = true
        } else {
          this.structuredLogger?.warn?.('hub', 'directory.sync_skipped', {
            projectId,
            seatId,
            sessionId: seat.sessionId,
            existingStatus: existing.status,
            existingProjectId: existing.projectId ?? null,
          })
        }
      }
    }
    if (changed) {
      this.directory.updatedAt = this.clock()
      try {
        await this.persistDirectory()
      } catch (error) {
        this.structuredLogger?.warn?.('hub', 'directory.persist_failed', {
          projectId,
          seatId,
          code: error?.code ?? null,
        })
      }
    }
    if (seat?.state === 'bound' && typeof seat.sessionId === 'string' && seat.sessionId.length > 0) {
      await this.ensureSeatSessionWorkspace(runtime, seat.sessionId)
    }
    return seat ?? null
  }

  getRuntime(projectId) {
    const id = typeof projectId === 'string' && projectId.trim().length > 0
      ? projectId.trim()
      : this.defaultProjectId
    const runtime = this.runtimes.get(id)
    if (runtime === undefined) {
      throw new CommandError('project_not_found', '项目不存在：' + id, { projectId: id })
    }
    return runtime
  }

  runtimeForSession(sessionId, { strict = false } = {}) {
    const binding = this.directory.bindings[sessionId]
    if (binding === undefined) {
      if (strict) throw new CommandError('seat_not_bound', '当前会话未绑定会话矩阵席位。')
      return null
    }
    if (binding.status === 'conflict') {
      if (strict) {
        throw new CommandError('session_conflict', '当前会话存在跨项目绑定冲突，请先修复会话目录。', {
          sessionId,
          projects: binding.projects,
        })
      }
      return null
    }
    const runtime = this.runtimes.get(binding.projectId)
    if (runtime === undefined) {
      if (strict) throw new CommandError('project_not_found', '项目不存在：' + binding.projectId, { projectId: binding.projectId })
      return null
    }
    return runtime
  }

  onSeatChange(listener) {
    if (typeof listener !== 'function') throw new TypeError('seat change listener 必须是函数。')
    this.seatChangeListeners.add(listener)
    return () => {
      this.seatChangeListeners.delete(listener)
    }
  }

  async notifySeatChange() {
    for (const listener of [...this.seatChangeListeners]) {
      try {
        await listener()
      } catch {
        // Tool installation must never fail an already committed command.
      }
    }
  }

  projectEntry(entry) {
    const runtime = this.runtimes.get(entry.id)
    const summary = runtime?.core.projectSummary() ?? null
    return {
      id: entry.id,
      name: entry.name,
      rootPath: entry.rootPath,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      revision: summary?.revision ?? null,
      lastSeq: summary?.lastSeq ?? null,
      schedule: summary?.schedule ?? null,
      workItemCount: summary?.workItemCount ?? null,
    }
  }

  async listProjects() {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    return {
      projects: this.registry.projects.map(entry => this.projectEntry(entry)),
      defaultProjectId: this.defaultProjectId,
      maxProjects: this.maxProjects,
    }
  }

  createProject(input) {
    const run = this.registryQueue.then(() => this.createProjectInternal(input))
    this.registryQueue = run.catch(() => {})
    return run
  }

  async createProjectInternal(input) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(isPlainObject(input), 'invalid_command', '创建项目参数必须是对象。')
    const unknown = Object.keys(input).filter(key => key !== 'name' && key !== 'rootPath')
    assert(unknown.length === 0, 'invalid_command', '创建项目包含不支持的字段：' + unknown[0])
    const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : ''
    assert(name.length > 0, 'invalid_command', '项目名称不能为空。')
    assert(name.length <= MAX_PROJECT_NAME_LENGTH, 'invalid_command', '项目名称不能超过 ' + MAX_PROJECT_NAME_LENGTH + ' 个字符。')
    const rootPath = input.rootPath === undefined ? '' : input.rootPath
    assert(typeof rootPath === 'string', 'invalid_command', '项目目录必须是文本。')
    assert(this.registry.projects.length < this.maxProjects, 'project_limit', '项目数量已达到上限。', {
      maxProjects: this.maxProjects,
    })
    assert(!this.registry.projects.some(entry => entry.name === name), 'project_name_conflict', '项目名称已存在：' + name, {
      name,
    })
    let directoryCreated = false
    if (rootPath.trim().length > 0) {
      try {
        await mkdir(rootPath, { recursive: true })
        directoryCreated = true
      } catch (error) {
        throw new CommandError('project_directory_failed', '无法创建项目目录：' + (error?.message ?? error), {
          rootPath,
          reason: error?.code ?? 'unknown',
        })
      }
    }
    let id
    do {
      id = 'project_' + randomUUID().replaceAll('-', '').slice(0, 20)
    } while (this.runtimes.has(id) || this.registry.projects.some(entry => entry.id === id))
    const now = this.clock()
    const entry = { id, name, rootPath, createdAt: now, updatedAt: now }
    this.registry.projects.push(entry)
    try {
      await this.persistRegistry()
    } catch (error) {
      this.registry.projects.pop()
      throw error
    }
    try {
      await this.openRuntime(entry)
      this.registryDirty = false
      await this.persistRegistry()
    } catch (error) {
      this.registry.projects = this.registry.projects.filter(item => item.id !== id)
      const runtime = this.runtimes.get(id)
      if (runtime !== undefined) {
        this.runtimes.delete(id)
        try { runtime.unsubscribeSeatChange?.() } catch {}
        await runtime.core.close().catch(() => {})
      }
      await this.persistRegistry().catch(() => {})
      throw error
    }
    this.structuredLogger?.info?.('hub', 'project.created', {
      projectId: entry.id,
      projectName: entry.name,
      projectCount: this.registry.projects.length,
    })
    return {
      project: this.projectEntry(entry),
      projects: this.registry.projects.map(item => this.projectEntry(item)),
      directoryCreated,
      rootPath,
    }
  }

  renameProject(projectId, input) {
    const run = this.registryQueue.then(() => this.renameProjectInternal(projectId, input))
    this.registryQueue = run.catch(() => {})
    return run
  }

  async renameProjectInternal(projectId, input) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(typeof projectId === 'string' && projectId.trim().length > 0, 'invalid_command', '项目 ID 必须是非空文本。')
    assert(isPlainObject(input), 'invalid_command', '重命名项目参数必须是对象。')
    const unknown = Object.keys(input).filter(key => key !== 'name')
    assert(unknown.length === 0, 'invalid_command', '重命名项目包含不支持的字段：' + unknown[0])
    const id = projectId.trim()
    const name = typeof input.name === 'string' ? input.name.trim().replace(/\s+/g, ' ') : ''
    assert(name.length > 0, 'invalid_command', '项目名称不能为空。')
    assert(name.length <= MAX_PROJECT_NAME_LENGTH, 'invalid_command', '项目名称不能超过 ' + MAX_PROJECT_NAME_LENGTH + ' 个字符。')
    const entry = this.registry.projects.find(item => item.id === id)
    assert(entry !== undefined, 'project_not_found', '项目不存在：' + id, { projectId: id })
    assert(
      !this.registry.projects.some(item => item.id !== id && item.name === name),
      'project_name_conflict',
      '项目名称已存在：' + name,
      { name },
    )
    const runtime = this.getRuntime(id)
    assert(
      !runtime.core.isReadOnly(),
      'read_only',
      '项目处于只读模式，不能重命名。',
      { projectId: id, reason: 'read_only' },
    )
    if (entry.name === name) {
      return {
        project: this.projectEntry(entry),
        projects: this.registry.projects.map(item => this.projectEntry(item)),
        renamed: false,
      }
    }
    const previous = { name: entry.name, updatedAt: entry.updatedAt }
    entry.name = name
    entry.updatedAt = this.clock()
    try {
      await this.persistRegistry()
    } catch (error) {
      entry.name = previous.name
      entry.updatedAt = previous.updatedAt
      throw error
    }
    try {
      await this.submitProjectRename(runtime, name)
    } catch (error) {
      entry.name = previous.name
      entry.updatedAt = previous.updatedAt
      await this.persistRegistry().catch(() => {})
      throw error
    }
    this.registryDirty = false
    this.structuredLogger?.info?.('hub', 'project.renamed', {
      projectId: id,
      projectName: name,
      previousName: previous.name,
    })
    return {
      project: this.projectEntry(entry),
      projects: this.registry.projects.map(item => this.projectEntry(item)),
      renamed: true,
    }
  }

  async submitProjectRename(runtime, name) {
    const operationId = 'project-rename:' + randomUUID()
    let lastError = null
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const boot = await runtime.core.bootstrap()
      try {
        return await runtime.core.submitCommand({
          type: 'project.update',
          operationId,
          expectedRevision: boot.revision,
          payload: { name },
        })
      } catch (error) {
        lastError = error
        if (error?.code !== 'stale_revision') throw error
      }
    }
    throw lastError ?? new CommandError('stale_revision', '项目版本已变化，请重试。')
  }

  deleteProject(projectId, input = {}) {
    const run = this.registryQueue.then(() => this.deleteProjectInternal(projectId, input))
    this.registryQueue = run.catch(() => {})
    return run
  }

  async deleteProjectInternal(projectId, input = {}) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(typeof projectId === 'string' && projectId.trim().length > 0, 'invalid_command', '项目 ID 必须是非空文本。')
    assert(isPlainObject(input), 'invalid_command', '删除项目参数必须是对象。')
    const unknown = Object.keys(input)
    assert(unknown.length === 0, 'invalid_command', '删除项目包含不支持的字段：' + unknown[0])
    const id = projectId.trim()
    const entry = this.registry.projects.find(item => item.id === id)
    assert(entry !== undefined, 'project_not_found', '项目不存在：' + id, { projectId: id })
    assert(
      id !== this.defaultProjectId,
      'project_delete_forbidden',
      '默认项目不能删除。',
      { projectId: id, reason: 'default_project' },
    )
    const runtime = this.getRuntime(id)
    assert(
      !runtime.core.isReadOnly(),
      'read_only',
      '项目处于只读模式，不能删除。',
      { projectId: id, reason: 'read_only' },
    )
    const boot = await runtime.core.bootstrap()
    const activeRunStates = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])
    const activeRunIds = Object.values(boot.snapshot?.runs ?? {})
      .filter(run => activeRunStates.has(run.state))
      .map(run => run.id)
    assert(
      activeRunIds.length === 0,
      'project_in_use',
      '项目仍有活动运行，不能删除。',
      { projectId: id, reason: 'active_runs', runIds: activeRunIds },
    )
    const pendingCreations = Object.values(this.creationJournal.entries)
      .filter(item => item?.projectId === id)
      .map(item => item.operationId)
    assert(
      pendingCreations.length === 0,
      'project_in_use',
      '项目仍有未完成的会话创建，不能删除。',
      { projectId: id, reason: 'session_creation_pending', operationIds: pendingCreations },
    )
    const previousProjects = this.registry.projects
    const previousUpdatedAt = this.registry.updatedAt
    this.registry.projects = this.registry.projects.filter(item => item.id !== id)
    try {
      await this.persistRegistry()
    } catch (error) {
      this.registry.projects = previousProjects
      this.registry.updatedAt = previousUpdatedAt
      throw error
    }
    try {
      if (this.onRuntimeClosed !== null) await this.onRuntimeClosed(runtime)
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'project.runtime_close_failed', {
        projectId: id,
        code: error?.code ?? null,
      })
    }
    this.runtimes.delete(id)
    try { runtime.unsubscribeSeatChange?.() } catch {}
    await runtime.core.close().catch(() => {})
    const cleanupKeys = [
      'project/' + id,
      migrationRecordKey(id),
      migrationBackupKey(id),
      projectObservabilityKey(id),
    ]
    const deletedKeys = []
    const failedKeys = []
    for (const key of cleanupKeys) {
      try {
        if (typeof this.storage.delete !== 'function') {
          throw new CommandError('delete_unsupported', '当前存储适配器不支持删除键。')
        }
        await this.storage.delete(key)
        deletedKeys.push(key)
      } catch (error) {
        failedKeys.push({ key, code: error?.code ?? null })
      }
    }
    await this.reconcileDirectory().catch(() => {})
    await this.notifySeatChange()
    this.structuredLogger?.info?.('hub', 'project.deleted', {
      projectId: id,
      projectName: entry.name,
      projectCount: this.registry.projects.length,
      cleanupDeleted: deletedKeys.length,
      cleanupFailed: failedKeys.length,
    })
    return {
      deleted: true,
      projectId: id,
      defaultProjectId: this.defaultProjectId,
      projects: this.registry.projects.map(item => this.projectEntry(item)),
      cleanup: { deletedKeys, failedKeys },
    }
  }

  async agentPresetList() {
    if (this.listAgentPresets === null) return []
    try {
      const presets = await this.listAgentPresets()
      if (!Array.isArray(presets)) return []
      return presets
        .filter(preset => isPlainObject(preset) && typeof preset.id === 'string' && preset.id.length > 0)
        .map(preset => ({
          id: preset.id,
          name: typeof preset.name === 'string' && preset.name.length > 0 ? preset.name : preset.id,
          description: typeof preset.description === 'string' ? preset.description : '',
          isDefault: preset.isDefault === true,
          broken: typeof preset.broken === 'string' && preset.broken.length > 0 ? preset.broken : null,
        }))
    } catch (error) {
      this.structuredLogger?.warn?.('hub', 'agent_presets.read_failed', {
        code: error?.code ?? null,
      })
      return []
    }
  }

  /**
   * Choose the DSH preset for a new member Session. An explicit caller choice
   * wins; otherwise the first role in seat order that has a usable same-named
   * DSH preset (role.id === preset.id) is used. Roles without a match fall back
   * to the project session policy and finally to DSH's default when null.
   */
  async resolveAgentPresetForSeat({ explicit = null, roles = [], policyPreset = null } = {}) {
    const explicitPreset = typeof explicit === 'string' ? explicit.trim() : ''
    if (explicitPreset.length > 0) return explicitPreset
    const presets = await this.agentPresetList()
    for (const role of Array.isArray(roles) ? roles : []) {
      if (typeof role !== 'string' || role.length === 0) continue
      const match = presets.find(preset => preset.id === role && preset.broken === null)
      if (match !== undefined) return match.id
    }
    return typeof policyPreset === 'string' && policyPreset.trim().length > 0
      ? policyPreset.trim()
      : null
  }

  async bootstrap(options = {}) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(options !== null && typeof options === 'object' && !Array.isArray(options), 'invalid_command', '工作台读取参数必须是对象。')
    const { projectId, ...rest } = options
    const runtime = this.getRuntime(projectId)
    const data = await runtime.core.bootstrap(rest)
    const presets = await this.agentPresetList()
    const constraintsFile = await runtime.core.constraintsFileSnapshot()
    return { ...data, agentPresets: presets, constraintsFile }
  }

  async constraintsFileSnapshot(options = {}) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(
      options !== null && typeof options === 'object' && !Array.isArray(options),
      'invalid_command',
      '约束文件读取参数必须是对象。',
    )
    const runtime = this.getRuntime(options.projectId)
    return runtime.core.constraintsFileSnapshot({
      includeBlock: options.includeBlock === true,
      refresh: options.refresh === true,
    })
  }

  /**
   * Read-only all-projects workbench: per-project status counts plus a
   * globally bounded inbox. Each returned row carries its project id/name and
   * bounded item/run context. Writes are intentionally not accepted here;
   * the UI enters the owning project before opening a decision drawer.
   */
  async workbenchAll(options = {}) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(
      options !== null && typeof options === 'object' && !Array.isArray(options),
      'invalid_command',
      '全部项目读取参数必须是对象。',
    )
    const inboxLimit = parseAggregateInboxLimit(options.inboxLimit)
    const itemLimit = parseAggregateItemLimit(options.itemLimit)
    const itemScope = parseAggregateItemScope(options.itemScope)
    const itemCursor = parseAggregateItemCursor(options.itemCursor)
    const projects = []
    const allExceptions = []
    const allAutoEvents = []
    const allSeats = []
    const itemCandidates = []
    const autoEngineViews = []
    for (const entry of this.registry.projects) {
      const runtime = this.getRuntime(entry.id)
      const summary = await runtime.core.workbenchScopeSummary()
      const meta = runtime.core.projectSummary()
      projects.push({
        id: entry.id,
        name: entry.name,
        rootPath: entry.rootPath,
        revision: meta?.revision ?? null,
        schedule: meta?.schedule ?? 'running',
        workItemCount: summary.workItemCount,
        stateCounts: summary.stateCounts,
        activeWorkItems: summary.activeWorkItems,
        pendingWorkItems: summary.pendingWorkItems,
        doneWorkItems: summary.doneWorkItems,
        activeRuns: summary.activeRuns,
        seats: summary.seats,
        seatsInExecution: summary.seatsInExecution ?? 0,
        seatsInReview: summary.seatsInReview ?? 0,
        budget: summary.budget ?? null,
        autoEngineSource: summary.autoEngine?.source ?? null,
        openExceptions: summary.exceptions.length,
      })
      for (const exception of summary.exceptions) {
        allExceptions.push({ ...exception, projectId: entry.id, projectName: entry.name })
      }
      for (const event of summary.autoEvents ?? []) {
        allAutoEvents.push({ ...event, projectId: entry.id, projectName: entry.name })
      }
      for (const seat of summary.seatDetails ?? []) {
        allSeats.push({ ...seat, projectId: entry.id, projectName: entry.name })
      }
      autoEngineViews.push(summary.autoEngine ?? null)
      const page = await runtime.core.workbenchItemPage({
        limit: itemLimit + 1,
        after: itemCursor,
        scope: itemScope,
      })
      for (const item of page.items) {
        itemCandidates.push({ ...item, projectId: entry.id, projectName: entry.name })
      }
    }
    allExceptions.sort((left, right) => (
      String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? ''))
      || String(right.id ?? '').localeCompare(String(left.id ?? ''))
    ))
    const selected = allExceptions.slice(0, inboxLimit)
    const idsByProject = new Map()
    for (const exception of selected) {
      const ids = idsByProject.get(exception.projectId)
      if (ids === undefined) idsByProject.set(exception.projectId, new Set([exception.id]))
      else ids.add(exception.id)
    }
    const contexts = new Map()
    for (const [projectId, ids] of idsByProject) {
      const runtime = this.getRuntime(projectId)
      const data = await runtime.core.workbenchExceptionContext([...ids])
      for (const [exceptionId, context] of Object.entries(data)) {
        contexts.set(projectId + '\u0000' + exceptionId, context)
      }
    }
    const inbox = selected.map(exception => ({
      ...exception,
      ...(contexts.get(exception.projectId + '\u0000' + exception.id) ?? {}),
    }))
    allAutoEvents.sort((left, right) => (
      String(right.at ?? '').localeCompare(String(left.at ?? ''))
      || String(left.projectId ?? '').localeCompare(String(right.projectId ?? ''))
      || (Number(right.seq ?? 0) - Number(left.seq ?? 0))
    ))
    const autoEventsTruncated = allAutoEvents.length > ALL_PROJECTS_DEFAULT_AUTO_EVENT_LIMIT
    const autoEvents = allAutoEvents.slice(0, ALL_PROJECTS_DEFAULT_AUTO_EVENT_LIMIT)
    allSeats.sort((left, right) => (
      (right.activeRuns ?? 0) - (left.activeRuns ?? 0)
      || (right.activeReviewRuns ?? 0) - (left.activeReviewRuns ?? 0)
      || String(left.projectId ?? '').localeCompare(String(right.projectId ?? ''))
      || String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? ''))
      || String(left.label ?? '').localeCompare(String(right.label ?? ''))
    ))
    const seatsTruncated = allSeats.length > ALL_PROJECTS_DEFAULT_SEAT_LIMIT
    const seats = allSeats.slice(0, ALL_PROJECTS_DEFAULT_SEAT_LIMIT)
    itemCandidates.sort((left, right) => (
      String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? ''))
      || String(left.id ?? '').localeCompare(String(right.id ?? ''))
      || String(left.projectId ?? '').localeCompare(String(right.projectId ?? ''))
    ))
    const pageItems = itemCandidates.slice(0, itemLimit)
    const hasMoreItems = itemCandidates.length > itemLimit
    const nextItemCursor = hasMoreItems && pageItems.length > 0
      ? encodeAggregateItemCursor(pageItems[pageItems.length - 1])
      : null
    const totals = {
      projects: projects.length,
      workItems: 0,
      stateCounts: {},
      activeWorkItems: 0,
      pendingWorkItems: 0,
      doneWorkItems: 0,
      activeRuns: 0,
      seats: 0,
      seatsInExecution: 0,
      seatsInReview: 0,
      openExceptions: allExceptions.length,
      inboxReturned: inbox.length,
      inboxTruncated: allExceptions.length > inbox.length,
      seatsReturned: seats.length,
      seatsTruncated,
      autoEventsReturned: autoEvents.length,
      autoEventsTruncated,
      budget: {
        day: null,
        tokens: 0,
        dailyTokens: 0,
        wakeups: 0,
        dailyWakeups: 0,
        exhaustedProjects: 0,
        warningProjects: 0,
        violationProjects: 0,
        projectsWithBudget: 0,
      },
    }
    for (const project of projects) {
      totals.workItems += project.workItemCount
      totals.activeWorkItems += project.activeWorkItems
      totals.pendingWorkItems += project.pendingWorkItems
      totals.doneWorkItems += project.doneWorkItems
      totals.activeRuns += project.activeRuns
      totals.seats += project.seats
      totals.seatsInExecution += project.seatsInExecution
      totals.seatsInReview += project.seatsInReview
      for (const [state, count] of Object.entries(project.stateCounts)) {
        totals.stateCounts[state] = (totals.stateCounts[state] ?? 0) + count
      }
      const budget = project.budget
      if (budget === null || budget === undefined) continue
      if (budget.day !== null && budget.day !== undefined) {
        if (totals.budget.day === null || String(budget.day) > totals.budget.day) totals.budget.day = budget.day
      }
      totals.budget.tokens += budget.tokens ?? 0
      totals.budget.dailyTokens += budget.dailyTokens ?? 0
      totals.budget.wakeups += budget.wakeups ?? 0
      totals.budget.dailyWakeups += budget.dailyWakeups ?? 0
      if (budget.exhausted === true) totals.budget.exhaustedProjects += 1
      if ((budget.warnings ?? 0) > 0) totals.budget.warningProjects += 1
      if ((budget.violations ?? 0) > 0) totals.budget.violationProjects += 1
      if ((budget.dailyTokens ?? 0) > 0) totals.budget.projectsWithBudget += 1
    }
    const itemCounts = {
      active: totals.activeWorkItems,
      pending: totals.pendingWorkItems,
      done: totals.doneWorkItems,
    }
    const autoEngine = mergeAutoEngineViews(autoEngineViews)
    return {
      generatedAt: this.clock(),
      inboxLimit,
      itemLimit,
      itemScope,
      projects,
      inbox,
      items: pageItems,
      itemCounts,
      itemPage: {
        scope: itemScope,
        limit: itemLimit,
        returned: pageItems.length,
        total: itemCounts[itemScope] ?? 0,
        hasMore: hasMoreItems,
        nextCursor: nextItemCursor,
      },
      seats,
      autoEvents,
      autoEngine,
      totals,
    }
  }

  async listSessions() {
    const raw = await this.sessions.listSessions()
    let archivedIds = []
    if (typeof this.sessions.archivedSessionIds === 'function') {
      try {
        archivedIds = await this.sessions.archivedSessionIds()
      } catch (error) {
        this.structuredLogger?.warn?.('hub', 'session.archived_ids_failed', {
          code: error?.code ?? null,
        })
      }
    }
    const archived = new Set(Array.isArray(archivedIds) ? archivedIds : [])
    const projectNames = new Map(this.registry.projects.map(project => [project.id, project.name]))
    const items = (Array.isArray(raw?.items) ? raw.items : []).map(session => {
      const binding = this.directory.bindings?.[session?.sessionId]
      let matrixBinding = null
      if (binding?.status === 'bound') {
        matrixBinding = {
          status: 'bound',
          projectId: binding.projectId,
          projectName: projectNames.get(binding.projectId) ?? binding.projectId,
          seatId: binding.seatId,
        }
      } else if (binding?.status === 'conflict') {
        matrixBinding = {
          status: 'conflict',
          projects: (binding.projects ?? []).map(item => ({
            projectId: item.projectId,
            projectName: projectNames.get(item.projectId) ?? item.projectId,
            seatId: item.seatId,
          })),
        }
      }
      return {
        ...session,
        archived: archived.has(session.sessionId),
        matrixBinding,
      }
    })
    return { ...(raw ?? {}), items }
  }

  async sessionWork(sessionId, projectId) {
    const binding = typeof sessionId === 'string' ? this.directory.bindings[sessionId.trim()] : undefined
    if (binding?.status === 'conflict') {
      throw new CommandError('session_conflict', '当前会话存在跨项目绑定冲突，请先修复会话目录。', {
        sessionId: sessionId.trim(),
        projects: binding.projects,
      })
    }
    const runtime = binding?.status === 'bound'
      ? this.getRuntime(binding.projectId)
      : this.getRuntime(projectId)
    return runtime.core.sessionWork(sessionId)
  }

  async diagnostics(options = {}) {
    assert(options !== null && typeof options === 'object' && !Array.isArray(options), 'invalid_command', '诊断参数必须是对象。')
    const { projectId, ...rest } = options
    const runtime = this.getRuntime(projectId)
    const diagnostics = await runtime.core.diagnostics(rest)
    return {
      ...diagnostics,
      metrics: diagnostics.metrics === undefined || diagnostics.metrics === null
        ? diagnostics.metrics
        : {
            ...diagnostics.metrics,
            persistence: {
              project: diagnostics.metrics.persistence?.project ?? null,
              global: { ...this.globalMetricsPersistence },
            },
          },
      hub: {
        projectId: runtime.projectId,
        projectCount: this.registry.projects.length,
        maxProjects: this.maxProjects,
        sessionDirectory: summarizeDirectory(this.directory),
        sessionCreations: this.creationJournalSummary(),
      },
    }
  }

  async submitCommand(command, projectId) {
    if (command !== null && typeof command === 'object' && command.type === 'seat.bind') {
      return this.submitSeatBind(command, projectId)
    }
    if (command !== null && typeof command === 'object' && command.type === 'seat.rotate') {
      return this.submitSeatRotate(command, projectId)
    }
    if (command !== null && typeof command === 'object' && command.type === 'seat.create') {
      return this.submitSeatCreate(command, projectId)
    }
    if (command !== null && typeof command === 'object' && command.type === 'seat.unbind') {
      return this.submitSeatUnbind(command, projectId)
    }
    const runtime = this.getRuntime(projectId)
    const result = await runtime.core.submitCommand(command)
    await this.provisionAutoSeats(projectId)
    await this.rotateAutomaticSeats(projectId)
    return result
  }

  /**
   * Perform safe automatic session rotations. Only idle seats are selected and
   * each rotation goes through the same seat.rotate command, session directory
   * update and audit history as the manual action. The planned session id is
   * checked again so a concurrent manual rotation cannot be overwritten.
   */
  async rotateAutomaticSeats(projectId, { maxRotations = 5 } = {}) {
    if (this.autoRotating.has(projectId)) return []
    this.autoRotating.add(projectId)
    const rotated = []
    try {
      let retries = 0
      while (rotated.length < maxRotations) {
        const runtime = this.getRuntime(projectId)
        if (typeof runtime.core.isReadOnly === 'function' && runtime.core.isReadOnly()) break
        const plans = await runtime.core.automaticSessionRotationPlan()
        if (plans.length === 0) break
        const target = plans[0]
        const summary = runtime.core.projectSummary()
        if (summary === null || !Number.isSafeInteger(summary.revision)) break
        try {
          await this.submitSeatRotate({
            type: 'seat.rotate',
            operationId: 'auto-rotate:' + randomUUID(),
            expectedRevision: summary.revision,
            payload: {
              seatId: target.seatId,
              reason: target.reason,
              expectedSessionId: target.sessionId,
            },
          }, projectId)
          rotated.push(target)
          retries = 0
        } catch (error) {
          if (
            ['stale_revision', 'session_conflict', 'active_run_exists', 'session_rotation_required'].includes(error?.code)
            && retries < 3
          ) {
            retries += 1
            continue
          }
          this.structuredLogger?.warn?.('hub', 'auto_rotate.failed', {
            projectId,
            seatId: target.seatId,
            reason: target.reason,
            code: error?.code ?? null,
          })
          break
        }
      }
      return rotated
    } finally {
      this.autoRotating.delete(projectId)
    }
  }

  /**
   * Create ordinary top-level sessions as seats only when the opt-in
   * sessions.autoCreateSeats policy allows it and a ready item has no capable
   * member at all (role shortage, not capacity exhaustion). Each created seat
   * goes through the seat.create path so the creation journal, archive
   * compensation, cross-project directory and auto-assignment stay consistent.
   */
  async provisionAutoSeats(projectId) {
    if (this.provisioning.has(projectId)) return
    this.provisioning.add(projectId)
    try {
      for (let round = 0; round < 5; round += 1) {
        const runtime = this.getRuntime(projectId)
        if (typeof runtime.core.isReadOnly === 'function' && runtime.core.isReadOnly()) break
        const boot = await runtime.core.bootstrap()
        const [plan] = planAutoSeatCreation(boot.snapshot)
        if (plan === undefined) break
        const existingLabels = new Set(Object.values(boot.snapshot.seats ?? {}).map(seat => seat.label))
        let label = '自动 · ' + plan.roleId
        let suffix = 2
        while (existingLabels.has(label)) {
          label = '自动 · ' + plan.roleId + ' ' + suffix
          suffix += 1
        }
        const seatId = 'seat_auto_' + randomUUID().replaceAll('-', '').slice(0, 20)
        try {
          await this.submitSeatCreate({
            type: 'seat.create',
            operationId: 'auto-seat:' + randomUUID(),
            expectedRevision: boot.revision,
            payload: {
              seatId,
              label,
              roles: [plan.roleId],
              capacity: { maxRuns: 1 },
            },
          }, projectId)
          this.structuredLogger?.info?.('hub', 'auto_seat.created', {
            projectId,
            seatId,
            roleId: plan.roleId,
            workItemId: plan.workItemId,
          })
        } catch (error) {
          this.structuredLogger?.warn?.('hub', 'auto_seat.create_failed', {
            projectId,
            seatId,
            code: error?.code ?? null,
          })
          break
        }
      }
    } finally {
      this.provisioning.delete(projectId)
    }
  }

  submitSeatBind(command, projectId) {
    const run = this.bindQueue.then(async () => {
      const runtime = this.getRuntime(projectId)
      const sessionId = typeof command?.payload?.sessionId === 'string' ? command.payload.sessionId.trim() : ''
      // A replay of an already committed bind must not fail because the
      // directory moved on (for example after a later rotate/unbind).
      const committed = typeof command?.operationId === 'string'
        ? runtime.core.operationRecord(command.operationId)
        : null
      if (committed === null && sessionId.length > 0) {
        const existing = this.directory.bindings[sessionId]
        if (existing?.status === 'conflict') {
          throw new CommandError('session_conflict', '该会话存在跨项目绑定冲突，请先修复会话目录。', {
            sessionId,
            projects: existing.projects,
          })
        }
        if (existing?.status === 'bound' && existing.projectId !== runtime.projectId) {
          throw new CommandError('session_bound_elsewhere', '该会话已绑定到其他项目：' + existing.projectId, {
            sessionId,
            projectId: existing.projectId,
            seatId: existing.seatId,
          })
        }
      }
      const result = await runtime.core.submitCommand(command)
      const seatId = result?.data?.seatId
      if (typeof seatId === 'string' && seatId.length > 0) {
        await this.syncSeatBinding(runtime.projectId, seatId)
      }
      // CoreService already notified seat listeners before the directory was
      // updated. Notify again so tool installation resolves the new binding.
      await this.notifySeatChange()
      return result
    })
    this.bindQueue = run.catch(() => {})
    return run
  }

  submitSeatRotate(command, projectId) {
    const run = this.bindQueue.then(async () => {
      const runtime = this.getRuntime(projectId)
      assert(
        typeof command.operationId === 'string' && command.operationId.trim().length > 0,
        'invalid_command',
        '换新会话需要 operationId。',
      )
      const committed = runtime.core.operationRecord(command.operationId)
      if (committed !== null) {
        const result = replaySeatRotate(command, committed)
        await this.syncSeatBinding(runtime.projectId, result.data?.seatId)
        await this.notifySeatChange()
        return result
      }
      if (this.creationJournal.entries[command.operationId] !== undefined) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        if (!cleaned) {
          throw new CommandError(
            'session_creation_pending',
            '上一轮换新会话创建的会话尚未清理完成，请稍后重试。',
            { seatId: command.payload?.seatId ?? null },
          )
        }
      }
      const seatId = typeof command?.payload?.seatId === 'string' ? command.payload.seatId.trim() : ''
      assert(seatId.length > 0, 'invalid_command', '换新会话需要非空 seatId。')
      assert(
        Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0,
        'invalid_command',
        '换新会话需要 expectedRevision。',
      )
      const boot = await runtime.core.bootstrap()
      assert(
        command.expectedRevision === boot.revision,
        'stale_revision',
        '项目版本已变化，请刷新后重试。',
        { expectedRevision: command.expectedRevision, actualRevision: boot.revision },
      )
      const seat = boot.snapshot.seats?.[seatId]
      assert(seat !== undefined, 'not_found', '席位不存在：' + seatId, { seatId })
      assert(seat.state === 'bound', 'invalid_transition', '只有已绑定席位可以换新会话。', { seatId })
      const expectedSessionId = typeof command.payload?.expectedSessionId === 'string'
        && command.payload.expectedSessionId.length > 0
        ? command.payload.expectedSessionId
        : null
      assert(
        expectedSessionId === null || seat.sessionId === expectedSessionId,
        'session_conflict',
        '席位当前会话已变化，本次自动轮换已跳过。',
        { seatId },
      )
      const activeRunStates = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])
      const hasActiveRun = snapshot => Object.values(snapshot.runs ?? {}).some(run => (
        run.seatId === seatId && activeRunStates.has(run.state)
      ))
      assert(!hasActiveRun(boot.snapshot), 'active_run_exists', '席位仍有活动 Run，不能换新会话。', { seatId })
      const previousSessionId = seat.sessionId
      const reason = typeof command.payload?.reason === 'string' && command.payload.reason.trim().length > 0
        ? command.payload.reason.trim()
        : 'manual'
      const metadata = normalizeRotationMetadata(command.payload, seat)
      const location = await this.sessionCreateLocation(runtime)
      const request = { ...location.request }
      const agentPreset = await this.resolveAgentPresetForSeat({
        explicit: metadata.agentPreset,
        roles: seat.roles,
        policyPreset: sessionPolicyOf(boot.snapshot.policy).agentPreset,
      })
      if (agentPreset !== null) request.agentPreset = agentPreset
      const reservedSessionId = randomUUID()
      const journalEntry = {
        operationId: command.operationId,
        projectId: runtime.projectId,
        operationType: 'seat.rotate',
        origin: 'rotate',
        seatId,
        sessionId: reservedSessionId,
        previousSessionId,
        title: metadata.title,
        agentPreset: agentPreset ?? null,
        workspaceId: location.workspaceId,
        requestKey: stableStringify({
          seatId,
          expectedSessionId,
          reason,
          title: metadata.title,
          agentPreset: agentPreset ?? null,
          workspaceId: location.workspaceId,
        }),
        createdAt: this.clock(),
      }
      await this.writeCreationEntry(journalEntry)
      let created
      try {
        created = await this.sessions.createSession({ ...request, sessionId: reservedSessionId })
      } catch (error) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        this.structuredLogger?.warn?.('hub', 'seat.rotate.session_create_failed', {
          projectId: runtime.projectId,
          seatId,
          cleaned,
          code: error?.code ?? null,
        })
        throw new CommandError('session_create_failed', '创建新会话失败：' + (error?.message ?? error), { seatId })
      }
      if (typeof created?.sessionId !== 'string' || created.sessionId.length === 0) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        throw new CommandError('session_create_failed', '创建新会话失败：DSH 未返回会话 ID。', {
          seatId,
          cleaned,
        })
      }
      let newSessionId = created.sessionId
      if (newSessionId === previousSessionId) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        throw new CommandError('session_create_failed', '创建新会话失败：返回了当前会话 ID。', {
          seatId,
          cleaned,
        })
      }
      if (newSessionId !== reservedSessionId) {
        try {
          await this.writeCreationEntry({ ...journalEntry, sessionId: newSessionId })
          journalEntry.sessionId = newSessionId
        } catch (error) {
          await this.cleanupCreatedSession({ ...journalEntry, sessionId: newSessionId })
          await this.removeCreationEntry(command.operationId)
          throw error
        }
      }
      await this.applyCreatedSessionTitle({
        operationId: command.operationId,
        projectId: runtime.projectId,
        seatId,
        sessionId: newSessionId,
        title: metadata.title,
        origin: 'seat.rotate',
      })
      let expectedRevision = boot.revision
      let result
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await runtime.core.submitCommand({
              type: 'seat.rotate',
              operationId: command.operationId,
              expectedRevision,
              payload: { seatId, sessionId: newSessionId, fromSessionId: previousSessionId, reason },
            })
            break
          } catch (error) {
            if (error?.code !== 'stale_revision' || attempt >= 2) throw error
            const fresh = await runtime.core.bootstrap()
            const freshSeat = fresh.snapshot.seats?.[seatId]
            if (freshSeat?.state !== 'bound' || freshSeat.sessionId !== previousSessionId) throw error
            if (hasActiveRun(fresh.snapshot)) {
              throw new CommandError('active_run_exists', '席位仍有活动 Run，不能换新会话。', { seatId })
            }
            expectedRevision = fresh.revision
          }
        }
      } catch (error) {
        const record = runtime.core.operationRecord(command.operationId)
        if (record !== null && record.publicResult.type === 'seat.rotate') {
          const event = operationEventPayload(record, 'seat.rotated')
          if (event === null || event.sessionId === newSessionId) {
            await this.removeCreationEntry(command.operationId)
            await this.syncSeatBinding(runtime.projectId, seatId)
            await this.notifySeatChange()
            return record.publicResult
          }
        }
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        this.structuredLogger?.warn?.('hub', 'seat.rotate.unbound_session_cleaned', {
          projectId: runtime.projectId,
          seatId,
          sessionId: newSessionId,
          cleaned,
          code: error?.code ?? null,
        })
        throw error
      }
      await this.removeCreationEntry(command.operationId)
      await this.syncSeatBinding(runtime.projectId, seatId)
      await this.notifySeatChange()
      this.structuredLogger?.info?.('hub', 'seat.rotated', {
        projectId: runtime.projectId,
        seatId,
        previousSessionId,
        sessionId: newSessionId,
        agentPreset: agentPreset ?? null,
        workspaceId: location.workspaceId,
      })
      return result
    })
    this.bindQueue = run.catch(() => {})
    return run
  }

  /**
   * Create an ordinary DSH Session for a new seat and bind it in one owner
   * command. The Host generates the Session id and journals the intent before
   * calling DSH so a failed bind or process crash can archive the orphan.
   */
  submitSeatCreate(command, projectId) {
    const run = this.bindQueue.then(async () => {
      const runtime = this.getRuntime(projectId)
      assert(
        typeof command.operationId === 'string' && command.operationId.trim().length > 0,
        'invalid_command',
        '新建会话需要 operationId。',
      )
      assert(
        Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0,
        'invalid_command',
        '新建会话需要 expectedRevision。',
      )
      const committed = runtime.core.operationRecord(command.operationId)
      if (committed !== null) {
        const result = replaySeatCreate(command, committed)
        await this.syncSeatBinding(runtime.projectId, result.data?.seatId)
        await this.notifySeatChange()
        return result
      }
      if (this.creationJournal.entries[command.operationId] !== undefined) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        if (!cleaned) {
          throw new CommandError(
            'session_creation_pending',
            '上一轮新建会话创建的会话尚未清理完成，请稍后重试。',
            { seatId: command.payload?.seatId ?? null },
          )
        }
      }
      const boot = await runtime.core.bootstrap()
      assert(
        command.expectedRevision === boot.revision,
        'stale_revision',
        '项目版本已变化，请刷新后重试。',
        { expectedRevision: command.expectedRevision, actualRevision: boot.revision },
      )
      const input = normalizeSeatCreateInput(boot.snapshot, command.payload)
      const seatId = input.seatId ?? newSeatId()
      assert(boot.snapshot.seats?.[seatId] === undefined, 'duplicate', '席位已存在：' + seatId, { seatId })
      const title = input.title ?? input.label
      const agentPreset = await this.resolveAgentPresetForSeat({
        explicit: input.agentPreset,
        roles: input.roles,
        policyPreset: sessionPolicyOf(boot.snapshot.policy).agentPreset,
      })
      const location = await this.sessionCreateLocation(runtime)
      const request = { ...location.request }
      if (agentPreset !== null) request.agentPreset = agentPreset
      const reservedSessionId = randomUUID()
      const journalEntry = {
        operationId: command.operationId,
        projectId: runtime.projectId,
        operationType: 'seat.create',
        origin: 'seat.create',
        seatId,
        sessionId: reservedSessionId,
        title,
        agentPreset,
        workspaceId: location.workspaceId,
        requestKey: stableStringify({
          seatId: input.seatId ?? null,
          label: input.label,
          roles: input.roles,
          capacity: input.capacity,
          title,
          agentPreset,
          workspaceId: location.workspaceId,
        }),
        createdAt: this.clock(),
      }
      await this.writeCreationEntry(journalEntry)
      let created
      try {
        created = await this.sessions.createSession({ ...request, sessionId: reservedSessionId })
      } catch (error) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        this.structuredLogger?.warn?.('hub', 'seat.create.session_create_failed', {
          projectId: runtime.projectId,
          seatId,
          cleaned,
          code: error?.code ?? null,
        })
        throw new CommandError('session_create_failed', '创建新会话失败：' + (error?.message ?? error), { seatId })
      }
      if (typeof created?.sessionId !== 'string' || created.sessionId.length === 0) {
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        throw new CommandError('session_create_failed', '创建新会话失败：DSH 未返回会话 ID。', {
          seatId,
          cleaned,
        })
      }
      let newSessionId = created.sessionId
      if (newSessionId !== reservedSessionId) {
        try {
          await this.writeCreationEntry({ ...journalEntry, sessionId: newSessionId })
          journalEntry.sessionId = newSessionId
        } catch (error) {
          await this.cleanupCreatedSession({ ...journalEntry, sessionId: newSessionId })
          await this.removeCreationEntry(command.operationId)
          throw error
        }
      }
      await this.applyCreatedSessionTitle({
        operationId: command.operationId,
        projectId: runtime.projectId,
        seatId,
        sessionId: newSessionId,
        title,
        origin: 'seat.create',
      })
      const payload = {
        seatId,
        sessionId: newSessionId,
        label: input.label,
        roles: input.roles,
        capacity: input.capacity,
      }
      let expectedRevision = boot.revision
      let result
      try {
        for (let attempt = 0; ; attempt += 1) {
          try {
            result = await runtime.core.submitCommand({
              type: 'seat.create',
              operationId: command.operationId,
              expectedRevision,
              payload,
            })
            break
          } catch (error) {
            if (error?.code !== 'stale_revision' || attempt >= 2) throw error
            const fresh = await runtime.core.bootstrap()
            assert(fresh.snapshot.seats?.[seatId] === undefined, 'duplicate', '席位已存在：' + seatId, { seatId })
            expectedRevision = fresh.revision
          }
        }
      } catch (error) {
        const record = runtime.core.operationRecord(command.operationId)
        if (record !== null && record.publicResult.type === 'seat.create') {
          const event = operationEventPayload(record, 'seat.bound')
          if (event === null || event.sessionId === newSessionId) {
            await this.removeCreationEntry(command.operationId)
            await this.syncSeatBinding(runtime.projectId, seatId)
            await this.notifySeatChange()
            return record.publicResult
          }
        }
        const cleaned = await this.cleanupCreationEntry(command.operationId)
        this.structuredLogger?.warn?.('hub', 'seat.create.unbound_session_cleaned', {
          projectId: runtime.projectId,
          seatId,
          sessionId: newSessionId,
          cleaned,
          code: error?.code ?? null,
        })
        throw error
      }
      await this.removeCreationEntry(command.operationId)
      await this.syncSeatBinding(runtime.projectId, seatId)
      await this.notifySeatChange()
      this.structuredLogger?.info?.('hub', 'seat.created', {
        projectId: runtime.projectId,
        seatId,
        sessionId: newSessionId,
        agentPreset: agentPreset ?? null,
        workspaceId: location.workspaceId,
      })
      return result
    })
    this.bindQueue = run.catch(() => {})
    return run
  }

  submitSeatUnbind(command, projectId) {
    const run = this.bindQueue.then(async () => {
      const runtime = this.getRuntime(projectId)
      assert(
        typeof command.operationId === 'string' && command.operationId.trim().length > 0,
        'invalid_command',
        '解绑席位需要 operationId。',
      )
      assert(
        Number.isSafeInteger(command.expectedRevision) && command.expectedRevision >= 0,
        'invalid_command',
        '解绑席位需要 expectedRevision。',
      )
      const committed = runtime.core.operationRecord(command.operationId)
      if (committed !== null) {
        const result = replaySeatUnbind(command, committed)
        await this.syncSeatBinding(runtime.projectId, result.data?.seatId)
        await this.notifySeatChange()
        return result
      }
      const seatId = typeof command?.payload?.seatId === 'string' ? command.payload.seatId.trim() : ''
      assert(seatId.length > 0, 'invalid_command', '解绑席位需要非空 seatId。')
      const boot = await runtime.core.bootstrap()
      assert(
        command.expectedRevision === boot.revision,
        'stale_revision',
        '项目版本已变化，请刷新后重试。',
        { expectedRevision: command.expectedRevision, actualRevision: boot.revision },
      )
      const seat = boot.snapshot.seats?.[seatId]
      assert(seat !== undefined, 'not_found', '席位不存在：' + seatId, { seatId })
      assert(seat.state === 'bound', 'invalid_transition', '只有已绑定席位可以解绑。', { seatId })
      const expectedSessionId = typeof command.payload?.sessionId === 'string'
        && command.payload.sessionId.length > 0
        ? command.payload.sessionId
        : null
      assert(
        expectedSessionId === null || seat.sessionId === expectedSessionId,
        'session_conflict',
        '席位当前会话已变化，请刷新后重试。',
        { seatId },
      )
      const reason = typeof command.payload?.reason === 'string' && command.payload.reason.trim().length > 0
        ? command.payload.reason.trim()
        : null
      const result = await runtime.core.submitCommand({
        type: 'seat.unbind',
        operationId: command.operationId,
        expectedRevision: command.expectedRevision,
        payload: { seatId, sessionId: seat.sessionId, reason },
      })
      await this.syncSeatBinding(runtime.projectId, seatId)
      await this.notifySeatChange()
      this.structuredLogger?.info?.('hub', 'seat.unbound', {
        projectId: runtime.projectId,
        seatId,
        sessionId: seat.sessionId,
      })
      return result
    })
    this.bindQueue = run.catch(() => {})
    return run
  }

  sessionDirectory() {
    return structuredClone(this.directory)
  }

  boundSeatForSession(sessionId) {
    const runtime = this.runtimeForSession(sessionId)
    if (runtime === null) return null
    return runtime.core.boundSeatForSession(sessionId)
  }

  toolGuardDenial(sessionId, execution) {
    const runtime = this.runtimeForSession(sessionId)
    if (runtime === null) return undefined
    return runtime.core.toolGuardDenial(sessionId, execution)
  }

  async agentWorkList(sessionId) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentWorkList(sessionId)
  }

  async agentWorkRead(sessionId, runId) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentWorkRead(sessionId, runId)
  }

  async agentWorkReport(sessionId, input) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentWorkReport(sessionId, input)
  }

  async agentWorkClaim(sessionId, workItemId) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentWorkClaim(sessionId, workItemId)
  }

  async agentReview(sessionId, input) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentReview(sessionId, input)
  }

  async agentPlanSubmit(sessionId, input) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentPlanSubmit(sessionId, input)
  }
}
