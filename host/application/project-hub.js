import { randomUUID } from 'node:crypto'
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
import { parseAggregateInboxLimit } from './workbench-view.js'
import { planAutoSeatCreation } from '../domain/model.js'

export const PROJECT_REGISTRY_FORMAT = 'smn-project-registry/1'
export const SESSION_DIRECTORY_FORMAT = 'smn-session-directory/1'
export const PROJECT_REGISTRY_KEY = 'registry/projects'
export const SESSION_DIRECTORY_KEY = 'registry/session-bindings'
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
    pluginVersion = null,
    maxProjects = DEFAULT_MAX_PROJECTS,
    onRuntimeOpened = null,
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
    this.pluginVersion = pluginVersion
    this.maxProjects = maxProjects
    this.onRuntimeOpened = onRuntimeOpened

    this.storageHandle = null
    this.storage = null
    this.sharedDomain = null
    this.runtimes = new Map()
    this.registry = null
    this.directory = { format: SESSION_DIRECTORY_FORMAT, schemaVersion: 1, bindings: {}, updatedAt: null }
    this.registryQueue = Promise.resolve()
    this.bindQueue = Promise.resolve()
    this.provisioning = new Set()
    this.autoRotating = new Set()
    this.seatChangeListeners = new Set()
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
      const registry = await this.readOrCreateRegistry()
      this.registry = registry.registry
      for (const entry of this.registry.projects) {
        await this.openRuntime(entry)
      }
      this.syncRegistryFromRuntimes()
      if (registry.changed || this.registryDirty) await this.persistRegistry()
      this.registryDirty = false
      await this.reconcileDirectory()
    } catch (error) {
      await this.close().catch(() => {})
      throw error
    }
  }

  async close() {
    this.started = false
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
      pluginVersion: this.pluginVersion,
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
    }
  }

  async bootstrap(options = {}) {
    assert(this.storage !== null, 'core_unavailable', '项目 Hub 尚未打开。')
    assert(options !== null && typeof options === 'object' && !Array.isArray(options), 'invalid_command', '工作台读取参数必须是对象。')
    const { projectId, ...rest } = options
    const runtime = this.getRuntime(projectId)
    return runtime.core.bootstrap(rest)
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
    const projects = []
    const allExceptions = []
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
        openExceptions: summary.exceptions.length,
      })
      for (const exception of summary.exceptions) {
        allExceptions.push({ ...exception, projectId: entry.id, projectName: entry.name })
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
    const totals = {
      projects: projects.length,
      workItems: 0,
      stateCounts: {},
      activeWorkItems: 0,
      pendingWorkItems: 0,
      doneWorkItems: 0,
      activeRuns: 0,
      seats: 0,
      openExceptions: allExceptions.length,
      inboxReturned: inbox.length,
      inboxTruncated: allExceptions.length > inbox.length,
    }
    for (const project of projects) {
      totals.workItems += project.workItemCount
      totals.activeWorkItems += project.activeWorkItems
      totals.pendingWorkItems += project.pendingWorkItems
      totals.doneWorkItems += project.doneWorkItems
      totals.activeRuns += project.activeRuns
      totals.seats += project.seats
      for (const [state, count] of Object.entries(project.stateCounts)) {
        totals.stateCounts[state] = (totals.stateCounts[state] ?? 0) + count
      }
    }
    return {
      generatedAt: this.clock(),
      inboxLimit,
      projects,
      inbox,
      totals,
    }
  }

  async listSessions() {
    return this.sessions.listSessions()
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
      hub: {
        projectId: runtime.projectId,
        projectCount: this.registry.projects.length,
        maxProjects: this.maxProjects,
        sessionDirectory: summarizeDirectory(this.directory),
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
   * goes through the normal seat.bind path so the cross-project session
   * directory and auto-assignment stay authoritative.
   */
  async provisionAutoSeats(projectId) {
    if (this.provisioning.has(projectId)) return
    this.provisioning.add(projectId)
    try {
      for (let round = 0; round < 5; round += 1) {
        const runtime = this.getRuntime(projectId)
        const boot = await runtime.core.bootstrap()
        const [plan] = planAutoSeatCreation(boot.snapshot)
        if (plan === undefined) break
        const request = {}
        if (typeof runtime.entry.rootPath === 'string' && runtime.entry.rootPath.trim().length > 0) {
          request.cwd = runtime.entry.rootPath
        }
        let created
        try {
          created = await this.sessions.createSession(request)
        } catch (error) {
          this.structuredLogger?.warn?.('hub', 'auto_seat.session_create_failed', {
            projectId,
            roleId: plan.roleId,
            code: error?.code ?? null,
          })
          break
        }
        if (typeof created?.sessionId !== 'string' || created.sessionId.length === 0) {
          this.structuredLogger?.warn?.('hub', 'auto_seat.invalid_session', { projectId, roleId: plan.roleId })
          break
        }
        const existingLabels = new Set(Object.values(boot.snapshot.seats ?? {}).map(seat => seat.label))
        let label = '自动 · ' + plan.roleId
        let suffix = 2
        while (existingLabels.has(label)) {
          label = '自动 · ' + plan.roleId + ' ' + suffix
          suffix += 1
        }
        const seatId = 'seat_auto_' + randomUUID().replaceAll('-', '').slice(0, 20)
        try {
          await this.submitSeatBind({
            type: 'seat.bind',
            operationId: 'auto-seat:' + randomUUID(),
            expectedRevision: boot.revision,
            payload: {
              seatId,
              sessionId: created.sessionId,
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
          this.structuredLogger?.warn?.('hub', 'auto_seat.bind_failed', {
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
      if (sessionId.length > 0) {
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
      if (sessionId.length > 0 && typeof seatId === 'string' && seatId.length > 0) {
        this.directory.bindings[sessionId] = {
          status: 'bound',
          projectId: runtime.projectId,
          seatId,
          updatedAt: this.clock(),
        }
        try {
          await this.persistDirectory()
        } catch (error) {
          this.structuredLogger?.warn?.('hub', 'directory.persist_failed', {
            projectId: runtime.projectId,
            seatId,
            code: error?.code ?? null,
          })
        }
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
      const seatId = typeof command?.payload?.seatId === 'string' ? command.payload.seatId.trim() : ''
      assert(seatId.length > 0, 'invalid_command', '换新会话需要非空 seatId。')
      assert(
        typeof command.operationId === 'string' && command.operationId.trim().length > 0,
        'invalid_command',
        '换新会话需要 operationId。',
      )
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
      const request = {}
      if (typeof runtime.entry.rootPath === 'string' && runtime.entry.rootPath.trim().length > 0) {
        request.cwd = runtime.entry.rootPath
      }
      let created
      try {
        created = await this.sessions.createSession(request)
      } catch (error) {
        throw new CommandError('session_create_failed', '创建新会话失败：' + (error?.message ?? error), { seatId })
      }
      assert(
        typeof created?.sessionId === 'string' && created.sessionId.length > 0,
        'session_create_failed',
        '创建新会话失败：DSH 未返回会话 ID。',
        { seatId },
      )
      const newSessionId = created.sessionId
      assert(newSessionId !== previousSessionId, 'session_create_failed', '创建新会话失败：返回了当前会话 ID。', { seatId })
      const reason = typeof command.payload?.reason === 'string' && command.payload.reason.trim().length > 0
        ? command.payload.reason.trim()
        : 'manual'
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
        this.structuredLogger?.warn?.('hub', 'seat.rotate.unbound_session', {
          projectId: runtime.projectId,
          seatId,
          sessionId: newSessionId,
          code: error?.code ?? null,
        })
        throw error
      }
      const oldBinding = this.directory.bindings[previousSessionId]
      if (
        oldBinding?.status === 'bound'
        && oldBinding.projectId === runtime.projectId
        && oldBinding.seatId === seatId
      ) {
        delete this.directory.bindings[previousSessionId]
      }
      this.directory.bindings[newSessionId] = {
        status: 'bound',
        projectId: runtime.projectId,
        seatId,
        updatedAt: this.clock(),
      }
      try {
        await this.persistDirectory()
      } catch (error) {
        this.structuredLogger?.warn?.('hub', 'directory.persist_failed', {
          projectId: runtime.projectId,
          seatId,
          code: error?.code ?? null,
        })
      }
      await this.notifySeatChange()
      this.structuredLogger?.info?.('hub', 'seat.rotated', {
        projectId: runtime.projectId,
        seatId,
        previousSessionId,
        sessionId: newSessionId,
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

  async agentReview(sessionId, input) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentReview(sessionId, input)
  }

  async agentPlanSubmit(sessionId, input) {
    const runtime = this.runtimeForSession(sessionId, { strict: true })
    return runtime.core.agentPlanSubmit(sessionId, input)
  }
}
