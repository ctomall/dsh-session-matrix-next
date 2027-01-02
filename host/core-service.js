import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { CommandError } from './application/errors.js'
import { ProjectActor } from './application/actor.js'
import { CommitStore } from './infra/commit-store.js'
import { openDshTableStorage } from './adapters/storage.js'
import { ConstraintFileAdapter } from './adapters/constraint-file.js'
import {
  SCHEMA_VERSION as PROJECTION_SCHEMA_VERSION,
  AUTO_ENGINE_EVENT_FIELDS,
  PLAN_LIMITS,
  applyEvent,
  assignmentPolicyOf,
  budgetStatus,
  claimableWorkItemsForSeat,
  constraintGuardReason,
  effectiveTaskType,
  matchesConstraintPattern,
  normalizeReport,
  normalizeVerdict,
  planAutomaticSessionRotations,
} from './domain/model.js'
import {
  CONSTRAINT_FILE_NAME,
  assignConstraintIds,
  formatConstraintJson,
  parseConstraintDocument,
  stableConstraintStringify,
  stripConstraintBlock,
  upsertConstraintBlock,
} from './domain/constraint-file.js'
import { LEGACY_STATE_SCHEMA_VERSION } from './infra/data-version.js'
import { buildWorkOrderForRun } from './application/work-order.js'
import { buildSessionWork } from './application/session-work.js'
import { buildDiagnostics } from './application/diagnostics.js'
import {
  buildAutoEngineView,
  buildExceptionContexts,
  buildProjectItemPage,
  buildProjectWorkbenchScope,
  buildWorkbenchView,
} from './application/workbench-view.js'
import { buildMetrics } from './application/metrics.js'
import {
  buildProjectObservabilityRecord,
  parseProjectObservabilityRecord,
  projectObservabilityKey,
} from './application/metrics-persistence.js'

export const CORE_DOMAIN_NAME = 'dsh_session_matrix_next_core'
export const CORE_TABLE_NAME = 'projects'
export const DEFAULT_PROJECT_ID = 'project_default'
export const DEFAULT_PROJECT_NAME = '默认项目'

const AGGREGATE_AUTO_EVENT_TYPES = new Set(Object.keys(AUTO_ENGINE_EVENT_FIELDS))

export const OWNER_COMMAND_TYPES = new Set([
  'project.update',
  'project.pause',
  'project.resume',
  'policy.update',
  'constraint.create',
  'constraint.update',
  'constraint.delete',
  'constraints.replace',
  'objective.create',
  'plan.submit',
  'plan.retry',
  'seat.bind',
  'seat.create',
  'seat.roles',
  'seat.rotate',
  'seat.unbind',
  'workItem.create',
  'workItem.dependencies',
  'workItem.ready',
  'workItem.assign',
  'workItem.gateResolve',
  'workItem.unblock',
  'workItem.cancel',
  'workItem.supersede',
  'exception.resolve',
])

export const OUTBOX_COMMAND_TYPES = new Set([
  'run.dispatching',
  'run.delivered',
  'run.fail',
])

export const AGENT_COMMAND_TYPES = new Set([
  'run.activate',
  'run.report',
  'review.complete',
  'plan.submit',
  'plan.reject',
  'workItem.claim',
])

const LEGACY_CONSTRAINT_COMMAND_TYPES = new Set([
  'constraint.create',
  'constraint.update',
  'constraint.delete',
])

const CONSTRAINT_FILE_WATCH_DEBOUNCE_MS = 250
const CONSTRAINT_FILE_SYNC_MAX_ATTEMPTS = 3

function createConstraintFileState(overrides = {}) {
  return {
    enabled: true,
    path: CONSTRAINT_FILE_NAME,
    available: true,
    exists: false,
    hasBlock: false,
    status: 'unavailable',
    error: null,
    fingerprint: null,
    appliedFingerprint: null,
    lastSyncedAt: null,
    readOnly: false,
    jsonText: null,
    ...overrides,
  }
}

function constraintFileFingerprint(text) {
  return typeof text === 'string'
    ? 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex')
    : null
}

function constraintFileError(error) {
  if (error === null || error === undefined) return null
  if (typeof error === 'string') return { code: 'constraint_file_error', message: error }
  return {
    code: typeof error.code === 'string' && error.code.length > 0 ? error.code : 'constraint_file_error',
    message: typeof error.message === 'string' && error.message.length > 0 ? error.message : String(error),
  }
}

function constraintFileCommandError(error, fallbackCode = 'constraint_file_error') {
  if (error instanceof CommandError) return error
  return new CommandError(
    typeof error?.code === 'string' && error.code.length > 0 ? error.code : fallbackCode,
    error?.message ?? String(error),
  )
}

function constraintReferencesConstraintFile(constraint) {
  if (constraint?.type !== 'guideline') return false
  const rawPath = constraint.docRef?.path
  if (typeof rawPath !== 'string') return false
  const normalized = rawPath.split(/[\\/]+/).filter(part => part.length > 0 && part !== '.').join('/')
  return normalized === CONSTRAINT_FILE_NAME
}

export const TIMER_COMMAND_TYPES = new Set([
  'timer.fire',
  'timer.reconcile',
])

export const BUDGET_COMMAND_TYPES = new Set([
  'budget.sample',
])

export const MAINTENANCE_COMMAND_TYPES = new Set([
  'diagnostics.reconcile',
  'diagnostics.rebuild',
  'retention.refresh',
  'data.rollback',
])

const SEAT_CHANGE_COMMAND_TYPES = new Set(['seat.bind', 'seat.create', 'seat.roles', 'seat.rotate', 'seat.unbind'])
const AGENT_VISIBLE_RUN_STATES = new Set([
  'delivered',
  'active',
  'reported',
  'settled',
  'failed',
  'cancelled',
])

function findBoundSeat(snapshot, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) return null
  return Object.values(snapshot.seats).find(seat => seat.state === 'bound' && seat.sessionId === sessionId) ?? null
}

function requireBoundSeat(snapshot, sessionId) {
  const seat = findBoundSeat(snapshot, sessionId)
  if (seat === null) {
    throw new CommandError('seat_not_bound', '当前会话未绑定会话矩阵席位。')
  }
  return seat
}

function seatView(seat) {
  return {
    id: seat.id,
    label: seat.label,
    roles: [...seat.roles],
  }
}

/**
 * Host-side composition of the core engine for one project. It owns the DSH
 * domain handle and serializes owner commands through one ProjectActor.
 */
export class CoreService {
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
    constraintFileSync = false,
  } = {}) {
    if (storageDomain === null || typeof storageDomain !== 'object' || typeof storageDomain.open !== 'function') {
      throw new TypeError('CoreService 需要 DSH storageDomain 服务。')
    }
    if (sessions === null || typeof sessions !== 'object' || typeof sessions.listSessions !== 'function') {
      throw new TypeError('CoreService 需要会话适配器。')
    }
    if (typeof projectId !== 'string' || projectId.trim().length === 0) {
      throw new TypeError('projectId 必须是非空字符串。')
    }
    if (typeof projectName !== 'string' || projectName.trim().length === 0) {
      throw new TypeError('projectName 必须是非空字符串。')
    }
    if (typeof rootPath !== 'string') throw new TypeError('rootPath 必须是字符串。')
    if (typeof clock !== 'function') throw new TypeError('clock 必须是函数。')
    if (typeof constraintFileSync !== 'boolean') throw new TypeError('constraintFileSync 必须是布尔值。')
    this.storageDomain = storageDomain
    this.sessions = sessions
    this.projectId = projectId
    this.projectName = projectName
    this.rootPath = rootPath
    this.clock = clock
    this.structuredLogger = structuredLogger
    this.notifications = notifications
    this.commandRateLimit = commandRateLimit
    this.maxPendingCommands = maxPendingCommands
    this.globalRateLimiter = globalRateLimiter
    this.pluginVersion = pluginVersion
    this.constraintFileSync = constraintFileSync
    this.constraintFileAdapter = constraintFileSync ? new ConstraintFileAdapter(rootPath) : null
    this.constraintFileQueue = Promise.resolve()
    this.constraintFileWatcher = null
    this.constraintFileTimer = null
    this.constraintFileState = constraintFileSync
      ? createConstraintFileState({ status: 'unavailable', readOnly: true })
      : createConstraintFileState({ status: 'unavailable', readOnly: true, enabled: false })
    this.storageHandle = null
    this.store = null
    this.actor = null
    this.seatChangeListeners = new Set()
    this.agentLocks = new Map()
    this.metricsPersistence = { restored: false, loadedAt: null, lastSavedAt: null, lastError: null }
  }

  async open() {
    if (this.actor !== null) return
    const handle = await openDshTableStorage(this.storageDomain, {
      domainName: CORE_DOMAIN_NAME,
      version: 1,
      tableName: CORE_TABLE_NAME,
    })
    this.storageHandle = handle
    try {
      const store = new CommitStore({
        storage: handle.storage,
        projectId: this.projectId,
        now: this.clock,
        pluginVersion: this.pluginVersion,
      })
      const actor = new ProjectActor({
        store,
        clock: this.clock,
        maxPendingCommands: this.maxPendingCommands,
        commandRateLimit: this.commandRateLimit,
        globalRateLimiter: this.globalRateLimiter,
        notifier: this.notifications,
        structuredLogger: this.structuredLogger,
      })
      this.store = store
      this.actor = actor
      await actor.open()
      try {
        const rawMetrics = await handle.storage.read(projectObservabilityKey(this.projectId))
        const restoredMetrics = parseProjectObservabilityRecord(rawMetrics, this.projectId)
        if (restoredMetrics !== null) {
          actor.restoreRuntimeMetrics(restoredMetrics.actor)
          this.metricsPersistence = {
            restored: true,
            loadedAt: this.clock(),
            lastSavedAt: restoredMetrics.savedAt,
            lastError: null,
          }
        } else {
          this.metricsPersistence = { restored: false, loadedAt: this.clock(), lastSavedAt: null, lastError: null }
        }
      } catch {
        this.metricsPersistence = { restored: false, loadedAt: this.clock(), lastSavedAt: null, lastError: 'read_failed' }
      }
      if (store.readOnly === null && actor.snapshot().project === null) {
        await actor.submit({
          type: 'project.create',
          operationId: 'bootstrap-project',
          expectedRevision: 0,
          payload: { name: this.projectName, rootPath: this.rootPath },
        })
      }
      if (this.constraintFileSync) {
        await this.enqueueConstraintFileOperation(
          () => this.syncConstraintFileUnlocked({ trigger: 'open', initial: true }),
        ).catch(error => {
          this.recordConstraintFileFailure(error)
        })
        await this.startConstraintFileWatcher()
      }
    } catch (error) {
      await this.close().catch(() => {})
      throw error
    }
  }

  async bootstrap(options = {}) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new CommandError('invalid_command', '工作台读取参数必须是对象。')
    }
    if (options.view !== undefined) {
      if (options.view !== 'workbench') {
        throw new CommandError('invalid_command', '未知的工作台视图：' + String(options.view))
      }
      return buildWorkbenchView(this.store.peek(), {
        itemLimit: options.itemLimit,
        itemCursor: options.itemCursor,
        focusItemId: options.focusItemId,
        now: this.clock(),
      })
    }
    const aggregate = this.actor.current()
    return {
      project: aggregate.snapshot.project,
      revision: aggregate.commitSeq,
      lastSeq: aggregate.lastSeq,
      snapshot: aggregate.snapshot,
      outbox: aggregate.outbox,
      timers: aggregate.timers,
      budget: budgetStatus(aggregate.snapshot),
    }
  }

  /**
   * Bounded project counts and open-exception metadata for the hub's
   * all-projects workbench. This is a read-only view: writes still require a
   * project-scoped command after the owner selects that project.
   */
  async workbenchScopeSummary() {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    const aggregate = this.store.peek()
    const now = this.clock()
    const timeline = buildDiagnostics(aggregate, {
      limit: 40,
      now,
    }).timeline
    return {
      ...buildProjectWorkbenchScope(aggregate),
      autoEvents: timeline.filter(event => AGGREGATE_AUTO_EVENT_TYPES.has(event.type)),
      autoEngine: buildAutoEngineView(aggregate, { now }),
    }
  }

  async workbenchItemPage({ limit = 50, after = null, scope = 'active' } = {}) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new CommandError('invalid_command', '全部项目工作项分页 limit 必须是正整数。')
    }
    if (scope !== 'active' && scope !== 'pending' && scope !== 'done') {
      throw new CommandError('invalid_command', '全部项目工作项状态必须是 active / pending / done。')
    }
    return buildProjectItemPage(this.store.peek(), { limit, after, scope })
  }

  /**
   * Lightweight read of automatic session rotations that are safe to perform
   * now. The host uses this from its rotation ticker and after owner commands
   * without cloning the full workbench view.
   */
  async automaticSessionRotationPlan() {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (this.isReadOnly()) return []
    return planAutomaticSessionRotations(this.store.peek().snapshot)
  }

  /**
   * Work-item, dependency and run context for the bounded all-projects inbox
   * rows selected by the hub. Only string exception ids are accepted.
   */
  async workbenchExceptionContext(exceptionIds) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (
      !Array.isArray(exceptionIds)
      || exceptionIds.length > 200
      || exceptionIds.some(id => typeof id !== 'string' || id.trim().length === 0)
    ) {
      throw new CommandError('invalid_command', '全部项目收件箱上下文参数无效。')
    }
    return buildExceptionContexts(this.store.peek(), exceptionIds)
  }

  async listSessions() {
    await this.requireOpen()
    return this.sessions.listSessions()
  }

  /**
   * Owner-only read model for the in-session "工作" view. It deliberately
   * returns only the calling session's seat and work (or the join-form data
   * when unbound) and never exposes other seats or raw event payloads.
   */
  async sessionWork(sessionId) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    return buildSessionWork(this.store.peek(), sessionId)
  }

  /**
   * Owner-only read model for the diagnostic summary and event timeline.
   * Outbox and timer data are reduced to counts and bounded summaries.
   */
  async diagnostics({ itemId = null, limit, includeOptions = false } = {}) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (itemId !== null && itemId !== undefined && typeof itemId !== 'string') {
      throw new CommandError('invalid_command', '诊断时间线的 itemId 必须是字符串。')
    }
    const aggregate = this.store.peek()
    const now = this.clock()
    const diagnostics = buildDiagnostics(aggregate, {
      itemId: itemId ?? null,
      limit,
      now,
      includeOptions: includeOptions === true,
    })
    return {
      ...diagnostics,
      dataVersion: {
        ...this.store.dataVersionInfo(),
        legacyStateSchemaVersion: LEGACY_STATE_SCHEMA_VERSION,
        projectionSchemaVersion: PROJECTION_SCHEMA_VERSION,
      },
      metrics: buildMetrics(aggregate, {
        now,
        runtime: this.actor.runtimeMetrics(),
        logs: this.structuredLogger?.stats?.() ?? null,
        notifications: this.notifications?.stats?.() ?? null,
        globalRateLimit: this.globalRateLimiter?.stats?.(Date.now()) ?? null,
        persistence: {
          project: { ...this.metricsPersistence },
          global: null,
        },
      }),
    }
  }

  metricsPersistenceSummary() {
    return { ...this.metricsPersistence }
  }

  /**
   * Persist cumulative runtime counters under an auxiliary observability key.
   * Read-only aggregates are skipped; failures never affect the committed flow.
   */
  async persistMetrics({ savedAt } = {}) {
    await this.requireOpen()
    if (this.isReadOnly()) {
      return { saved: false, reason: 'read_only', savedAt: null }
    }
    const at = typeof savedAt === 'string' && !Number.isNaN(Date.parse(savedAt)) ? savedAt : this.clock()
    const record = buildProjectObservabilityRecord({
      projectId: this.projectId,
      savedAt: at,
      actor: this.actor.exportRuntimeMetrics(),
    })
    try {
      await this.storageHandle.storage.write(projectObservabilityKey(this.projectId), structuredClone(record))
      this.metricsPersistence = {
        ...this.metricsPersistence,
        lastSavedAt: at,
        lastError: null,
      }
      return { saved: true, savedAt: at }
    } catch {
      this.metricsPersistence = {
        ...this.metricsPersistence,
        lastError: 'write_failed',
      }
      return { saved: false, reason: 'write_failed', savedAt: null }
    }
  }

  /**
   * Validate one guideline docRef against the project directory and fill or
   * verify its SHA-256 digest. AGENTS.md is hashed without its managed
   * constraint block so a document can reference itself without making the
   * hash stale the moment the constraint block is written.
   */
  async prepareConstraintDocRefForConstraint(constraint, {
    aggregate = null,
    constraintFileText = null,
  } = {}) {
    if (constraint === null || typeof constraint !== 'object' || Array.isArray(constraint)) return constraint
    if (constraint.type !== 'guideline') return constraint
    const docRef = constraint.docRef
    if (docRef === undefined || docRef === null) return constraint
    if (typeof docRef !== 'object' || Array.isArray(docRef) || typeof docRef.path !== 'string') return constraint
    const rawPath = docRef.path
    if (
      rawPath.trim().length === 0
      || rawPath.length > 500
      || rawPath.startsWith('/')
      || rawPath.startsWith('\\')
      || /^[A-Za-z]:/.test(rawPath)
      || rawPath.split(/[\\/]+/).includes('..')
    ) {
      // Leave malformed paths to the domain validation so the error shape
      // stays consistent for direct reducer callers.
      return constraint
    }
    const current = aggregate ?? this.actor.current()
    const projectRoot = current.snapshot.project?.rootPath ?? ''
    if (typeof projectRoot !== 'string' || projectRoot.trim().length === 0) {
      throw new CommandError('constraint_doc_unverified', '项目目录为空，无法校验文档引用：' + rawPath, {
        path: rawPath,
      })
    }
    let realRoot
    try {
      realRoot = await realpath(projectRoot)
    } catch {
      throw new CommandError('constraint_doc_unverified', '项目目录不存在，无法校验文档引用：' + rawPath, {
        path: rawPath,
        rootPath: projectRoot,
      })
    }
    const target = resolve(realRoot, rawPath)
    if (target !== realRoot && !target.startsWith(realRoot + sep)) {
      throw new CommandError('invalid_payload', 'docRef.path 必须位于项目目录内：' + rawPath)
    }
    const isConstraintFile = target === join(realRoot, CONSTRAINT_FILE_NAME)
    let bytes
    if (isConstraintFile && typeof constraintFileText === 'string') {
      bytes = Buffer.from(stripConstraintBlock(constraintFileText), 'utf8')
    } else {
      let realTarget
      try {
        realTarget = await realpath(target)
      } catch {
        throw new CommandError('constraint_doc_missing', '文档引用不存在：' + rawPath, { path: rawPath })
      }
      if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
        throw new CommandError('invalid_payload', 'docRef.path 必须位于项目目录内：' + rawPath)
      }
      try {
        const info = await stat(realTarget)
        if (!info.isFile()) throw new Error('not a file')
        bytes = await readFile(realTarget)
      } catch {
        throw new CommandError('constraint_doc_missing', '文档引用不存在或不是文件：' + rawPath, { path: rawPath })
      }
      if (isConstraintFile) {
        bytes = Buffer.from(stripConstraintBlock(bytes.toString('utf8')), 'utf8')
      }
    }
    const actual = createHash('sha256').update(bytes).digest('hex')
    const provided = docRef.hash
    if (provided !== undefined && provided !== null && provided !== '') {
      if (typeof provided !== 'string') {
        throw new CommandError('invalid_payload', 'docRef.hash 必须是 SHA-256 十六进制摘要。')
      }
      let normalized = provided.trim()
      if (normalized.startsWith('sha256:')) normalized = normalized.slice(7)
      if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
        throw new CommandError('invalid_payload', 'docRef.hash 必须是 SHA-256 十六进制摘要（可带 sha256: 前缀）。')
      }
      if (normalized.toLowerCase() !== actual) {
        throw new CommandError('constraint_doc_hash_mismatch', '文档引用哈希不匹配：' + rawPath, {
          path: rawPath,
          provided: 'sha256:' + normalized.toLowerCase(),
          actual: 'sha256:' + actual,
        })
      }
    }
    return {
      ...constraint,
      docRef: { ...docRef, hash: 'sha256:' + actual },
    }
  }

  /**
   * Fill/verify every guideline docRef before a constraint command reaches
   * the pure reducer. The event always records `sha256:<hex>` so the
   * reference is reproducible.
   */
  async prepareConstraintDocRef(command, options = {}) {
    await this.actor.ensureLoaded()
    const aggregate = this.actor.current()
    const payload = command.payload
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return command
    if (command.type === 'constraints.replace') {
      if (!Array.isArray(payload.constraints)) return command
      const constraints = []
      for (const constraint of payload.constraints) {
        constraints.push(await this.prepareConstraintDocRefForConstraint(constraint, {
          aggregate,
          constraintFileText: options.constraintFileText ?? null,
        }))
      }
      return { ...command, payload: { ...payload, constraints } }
    }
    if (command.type !== 'constraint.create' && command.type !== 'constraint.update') return command
    const constraint = payload.constraint
    if (constraint === null || typeof constraint !== 'object' || Array.isArray(constraint)) return command
    const prepared = await this.prepareConstraintDocRefForConstraint(constraint, { aggregate })
    return {
      ...command,
      payload: { ...payload, constraint: prepared },
    }
  }

  setConstraintFileState(patch) {
    this.constraintFileState = { ...this.constraintFileState, ...patch }
    return this.constraintFileState
  }

  recordConstraintFileFailure(error) {
    const detail = constraintFileError(error)
    this.setConstraintFileState({
      ...this.constraintFileState,
      status: 'error',
      error: detail,
      readOnly: true,
    })
    this.structuredLogger?.warn?.('constraint_file', 'constraint_file.operation_failed', {
      projectId: this.projectId,
      code: detail.code,
      reason: detail.message,
    })
    return this.constraintsFileSnapshotUnlocked()
  }

  enqueueConstraintFileOperation(task) {
    const run = this.constraintFileQueue.then(task)
    this.constraintFileQueue = run.catch(() => {})
    return run
  }

  async startConstraintFileWatcher() {
    if (!this.constraintFileSync || this.constraintFileWatcher !== null) return
    const watcher = await this.constraintFileAdapter.watchRoot(
      () => this.scheduleConstraintFileSync('watch'),
      error => {
        this.structuredLogger?.warn?.('constraint_file', 'constraint_file.watch_error', {
          projectId: this.projectId,
          code: error?.code ?? null,
        })
      },
    )
    if (watcher === null) {
      this.structuredLogger?.warn?.('constraint_file', 'constraint_file.watch_unavailable', {
        projectId: this.projectId,
      })
      return
    }
    this.constraintFileWatcher = watcher
  }

  scheduleConstraintFileSync(trigger = 'watch') {
    if (!this.constraintFileSync) return
    if (this.constraintFileTimer !== null) clearTimeout(this.constraintFileTimer)
    const timer = setTimeout(() => {
      this.constraintFileTimer = null
      if (!this.constraintFileSync) return
      this.enqueueConstraintFileOperation(
        () => this.syncConstraintFileUnlocked({ trigger }),
      ).catch(error => {
        this.recordConstraintFileFailure(error)
      })
    }, CONSTRAINT_FILE_WATCH_DEBOUNCE_MS)
    timer.unref?.()
    this.constraintFileTimer = timer
  }

  stopConstraintFileWatcher() {
    if (this.constraintFileTimer !== null) {
      clearTimeout(this.constraintFileTimer)
      this.constraintFileTimer = null
    }
    if (this.constraintFileWatcher !== null) {
      try { this.constraintFileWatcher.close() } catch {}
      this.constraintFileWatcher = null
    }
  }

  constraintsFileSnapshotUnlocked({ includeBlock = false } = {}) {
    const current = this.actor?.current?.() ?? null
    const snapshot = {
      ...this.constraintFileState,
      constraintsVersion: current?.snapshot?.project?.constraintsVersion ?? 0,
      revision: current?.commitSeq ?? null,
    }
    if (!includeBlock) delete snapshot.jsonText
    return snapshot
  }

  async constraintsFileSnapshot({ includeBlock = false, refresh = false } = {}) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (refresh === true && this.constraintFileSync) {
      await this.enqueueConstraintFileOperation(() => this.syncConstraintFileUnlocked({ trigger: 'refresh' }))
    }
    return this.constraintsFileSnapshotUnlocked({ includeBlock: includeBlock === true })
  }

  async normalizeConstraintsForFile(rawConstraints, fileText) {
    const assigned = assignConstraintIds(rawConstraints)
    const prepared = await this.prepareConstraintDocRef(
      { type: 'constraints.replace', payload: { constraints: assigned } },
      { constraintFileText: fileText },
    )
    const snapshot = this.actor.current()
    const after = applyEvent(snapshot.snapshot, {
      projectId: this.projectId,
      seq: snapshot.lastSeq + 1,
      at: this.clock(),
      type: 'constraints.replaced',
      payload: { constraints: prepared.payload.constraints },
    })
    return after.project.constraints
  }

  /**
   * Read AGENTS.md and reconcile it with the aggregate, serialized with all
   * other file operations. A missing file is exported only when the aggregate
   * already has constraints; an existing file without the managed block is
   * left untouched and reported as `block_missing`.
   */
  async syncConstraintFileUnlocked({ trigger = 'manual', initial = false } = {}) {
    if (!this.constraintFileSync) return this.constraintsFileSnapshotUnlocked()
    await this.requireOpen()
    const adapter = this.constraintFileAdapter
    for (let attempt = 0; attempt < CONSTRAINT_FILE_SYNC_MAX_ATTEMPTS; attempt += 1) {
      const read = await adapter.read()
      const now = this.clock()
      const fingerprint = read.exists && typeof read.text === 'string'
        ? constraintFileFingerprint(read.text)
        : null
      const base = {
        available: read.available,
        exists: read.exists,
        fingerprint,
        readOnly: read.readOnly === true,
      }
      if (!read.available) {
        this.setConstraintFileState({
          ...base,
          status: 'unavailable',
          error: constraintFileError(read.error),
          hasBlock: false,
          jsonText: null,
          appliedFingerprint: null,
          readOnly: true,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
      if (read.error !== null && read.error !== undefined) {
        this.setConstraintFileState({
          ...base,
          status: 'error',
          error: constraintFileError(read.error),
          hasBlock: false,
          jsonText: null,
          appliedFingerprint: null,
          readOnly: true,
        })
        this.structuredLogger?.warn?.('constraint_file', 'constraint_file.read_failed', {
          projectId: this.projectId,
          trigger,
          code: read.error.code ?? null,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
      if (this.isReadOnly()) {
        const parsed = read.exists ? parseConstraintDocument(read.text) : null
        this.setConstraintFileState({
          ...base,
          status: 'read_only',
          error: parsed?.error ? { code: 'constraint_file_malformed', message: parsed.error } : null,
          hasBlock: parsed?.present === true,
          jsonText: parsed?.jsonText ?? null,
          readOnly: true,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
      const current = this.actor.current()
      const currentConstraints = current.snapshot.project?.constraints ?? []
      if (!read.exists) {
        if (currentConstraints.length === 0) {
          this.setConstraintFileState({
            ...base,
            status: 'file_missing',
            error: null,
            hasBlock: false,
            jsonText: null,
            appliedFingerprint: null,
          })
          return this.constraintsFileSnapshotUnlocked()
        }
        const selfReference = currentConstraints.find(constraint => (
          constraintReferencesConstraintFile(constraint)
          && typeof constraint.docRef?.hash === 'string'
          && constraint.docRef.hash.length > 0
        ))
        if (selfReference !== undefined) {
          this.setConstraintFileState({
            ...base,
            status: 'error',
            error: {
              code: 'constraint_file_self_reference',
              message: 'AGENTS.md 不存在，但聚合约束「' + selfReference.title
                + '」引用了该文件并保留了哈希；为避免自引用哈希失效，未自动重建文件。请恢复 AGENTS.md，或在“编辑约束块”中移除该文档哈希后保存。',
            },
            hasBlock: false,
            jsonText: null,
            appliedFingerprint: null,
          })
          this.structuredLogger?.warn?.('constraint_file', 'constraint_file.self_reference_export_blocked', {
            projectId: this.projectId,
            trigger,
            constraintId: selfReference.id,
          })
          return this.constraintsFileSnapshotUnlocked()
        }
        try {
          const nextText = upsertConstraintBlock('', currentConstraints).text
          await adapter.write(nextText)
          const writtenFingerprint = constraintFileFingerprint(nextText)
          this.setConstraintFileState({
            ...base,
            exists: true,
            available: true,
            readOnly: false,
            fingerprint: writtenFingerprint,
            appliedFingerprint: writtenFingerprint,
            status: 'synced',
            error: null,
            hasBlock: true,
            jsonText: formatConstraintJson(currentConstraints),
            lastSyncedAt: now,
          })
          this.structuredLogger?.info?.('constraint_file', 'constraint_file.exported', {
            projectId: this.projectId,
            trigger,
            count: currentConstraints.length,
          })
        } catch (error) {
          const detail = constraintFileError(error)
          this.setConstraintFileState({
            ...base,
            status: 'error',
            error: detail,
            hasBlock: false,
            jsonText: null,
            appliedFingerprint: null,
            readOnly: true,
          })
          this.structuredLogger?.warn?.('constraint_file', 'constraint_file.export_failed', {
            projectId: this.projectId,
            trigger,
            code: detail.code,
          })
        }
        return this.constraintsFileSnapshotUnlocked()
      }
      const parsed = parseConstraintDocument(read.text)
      if (!parsed.present) {
        this.setConstraintFileState({
          ...base,
          status: 'block_missing',
          error: null,
          hasBlock: false,
          jsonText: null,
          appliedFingerprint: null,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
      if (parsed.error) {
        this.setConstraintFileState({
          ...base,
          status: 'error',
          error: { code: 'constraint_file_malformed', message: parsed.error },
          hasBlock: true,
          jsonText: parsed.jsonText ?? null,
        })
        this.structuredLogger?.warn?.('constraint_file', 'constraint_file.parse_failed', {
          projectId: this.projectId,
          trigger,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
      try {
        const normalized = await this.normalizeConstraintsForFile(parsed.constraints, read.text)
        const fresh = this.actor.current()
        const freshConstraints = fresh.snapshot.project?.constraints ?? []
        if (stableConstraintStringify(freshConstraints) === stableConstraintStringify(normalized)) {
          const unchanged = this.constraintFileState.status === 'synced'
            && this.constraintFileState.fingerprint === fingerprint
          this.setConstraintFileState({
            ...base,
            status: 'synced',
            error: null,
            hasBlock: true,
            jsonText: formatConstraintJson(normalized),
            fingerprint,
            appliedFingerprint: fingerprint,
            lastSyncedAt: unchanged ? this.constraintFileState.lastSyncedAt : now,
          })
          return this.constraintsFileSnapshotUnlocked()
        }
        if (this.isReadOnly()) {
          this.setConstraintFileState({
            ...base,
            status: 'read_only',
            error: null,
            hasBlock: true,
            jsonText: parsed.jsonText ?? null,
            readOnly: true,
          })
          return this.constraintsFileSnapshotUnlocked()
        }
        await this.actor.submit({
          type: 'constraints.replace',
          operationId: 'constraint-file:' + fingerprint.slice(7) + ':' + fresh.commitSeq,
          expectedRevision: fresh.commitSeq,
          payload: { constraints: normalized },
          actor: { kind: 'system', id: 'constraint-file' },
        })
        this.setConstraintFileState({
          ...base,
          status: 'synced',
          error: null,
          hasBlock: true,
          jsonText: formatConstraintJson(normalized),
          fingerprint,
          appliedFingerprint: fingerprint,
          lastSyncedAt: now,
        })
        this.structuredLogger?.info?.('constraint_file', 'constraint_file.imported', {
          projectId: this.projectId,
          trigger,
          initial,
          count: normalized.length,
        })
        return this.constraintsFileSnapshotUnlocked()
      } catch (error) {
        if (error?.code === 'stale_revision' && attempt + 1 < CONSTRAINT_FILE_SYNC_MAX_ATTEMPTS) {
          continue
        }
        const detail = constraintFileError(error)
        this.setConstraintFileState({
          ...base,
          status: 'error',
          error: detail,
          hasBlock: true,
          jsonText: parsed.jsonText ?? null,
        })
        this.structuredLogger?.warn?.('constraint_file', 'constraint_file.sync_failed', {
          projectId: this.projectId,
          trigger,
          code: detail.code,
          reason: detail.message,
        })
        return this.constraintsFileSnapshotUnlocked()
      }
    }
    return this.constraintsFileSnapshotUnlocked()
  }

  async submitConstraintFileReplace(command) {
    return this.enqueueConstraintFileOperation(async () => {
      await this.requireOpen()
      const operationId = command.operationId
      if (typeof operationId !== 'string' || operationId.trim().length === 0 || operationId.length > 200) {
        return this.actor.submit({ ...command, actor: { kind: 'owner', id: 'owner' } })
      }
      const aggregate = this.actor.current()
      const existing = (aggregate.operations ?? []).find(operation => operation.operationId === operationId)
      if (existing !== undefined) {
        const operationEventIds = new Set(existing.eventIds ?? [])
        const event = (aggregate.events ?? []).find(item => operationEventIds.has(item.id) && item.type === 'constraints.replaced')
        const committedConstraints = event?.payload?.constraints
        return this.actor.submit({
          type: command.type,
          operationId,
          expectedRevision: command.expectedRevision,
          payload: Array.isArray(committedConstraints)
            ? { constraints: committedConstraints }
            : command.payload,
          actor: { kind: 'owner', id: 'owner' },
        })
      }
      if (this.isReadOnly()) {
        throw new CommandError('read_only', '当前项目数据处于只读模式，已拒绝写入。')
      }
      const adapter = this.constraintFileAdapter
      const read = await adapter.read()
      if (!read.available) {
        throw new CommandError(
          read.error?.code ?? 'constraint_file_unavailable',
          read.error?.message ?? '项目目录不可用，无法读写 AGENTS.md。',
        )
      }
      if (read.error !== null && read.error !== undefined) {
        throw new CommandError(read.error.code ?? 'constraint_file_unreadable', read.error.message ?? '无法读取 AGENTS.md。')
      }
      if (read.exists && read.readOnly) {
        throw new CommandError('constraint_file_read_only', 'AGENTS.md 是只读文件，无法在线编辑。')
      }
      const payload = command.payload
      if (
        payload === null
        || typeof payload !== 'object'
        || Array.isArray(payload)
        || !Array.isArray(payload.constraints)
      ) {
        throw new CommandError('invalid_command', 'constraints.replace 的 constraints 必须是数组。')
      }
      const baseText = read.exists ? read.text : ''
      let seed
      try {
        seed = upsertConstraintBlock(baseText, [])
      } catch (error) {
        throw constraintFileCommandError(error, 'constraint_file_malformed')
      }
      const assigned = assignConstraintIds(payload.constraints)
      const prepared = await this.prepareConstraintDocRef(
        { type: 'constraints.replace', payload: { constraints: assigned } },
        { constraintFileText: seed.text },
      )
      const snapshot = this.actor.current()
      const after = applyEvent(snapshot.snapshot, {
        projectId: this.projectId,
        seq: snapshot.lastSeq + 1,
        at: this.clock(),
        type: 'constraints.replaced',
        payload: { constraints: prepared.payload.constraints },
      })
      const normalized = after.project.constraints
      let next
      try {
        next = upsertConstraintBlock(baseText, normalized)
      } catch (error) {
        throw constraintFileCommandError(error, 'constraint_file_malformed')
      }
      try {
        await adapter.write(next.text)
      } catch (error) {
        const detail = constraintFileError(error)
        this.setConstraintFileState({
          ...this.constraintFileState,
          available: true,
          exists: read.exists,
          fingerprint: read.exists ? constraintFileFingerprint(read.text) : null,
          status: 'error',
          error: detail,
          readOnly: true,
        })
        throw constraintFileCommandError(error, 'constraint_file_write_failed')
      }
      try {
        const result = await this.actor.submit({
          type: command.type,
          operationId,
          expectedRevision: command.expectedRevision,
          payload: { constraints: normalized },
          actor: { kind: 'owner', id: 'owner' },
        })
        const fingerprint = constraintFileFingerprint(next.text)
        this.setConstraintFileState({
          enabled: true,
          path: CONSTRAINT_FILE_NAME,
          available: true,
          exists: true,
          hasBlock: true,
          status: 'synced',
          error: null,
          fingerprint,
          appliedFingerprint: fingerprint,
          lastSyncedAt: this.clock(),
          readOnly: false,
          jsonText: formatConstraintJson(normalized),
        })
        return result
      } catch (error) {
        let rollbackError = null
        try {
          if (read.exists) await adapter.write(read.text)
          else await adapter.remove()
        } catch (rollback) {
          rollbackError = rollback
        }
        if (rollbackError !== null) {
          this.setConstraintFileState({
            ...this.constraintFileState,
            status: 'error',
            error: {
              code: 'constraint_file_rollback_failed',
              message: '保存约束失败，且无法恢复 AGENTS.md：' + (rollbackError?.message ?? String(rollbackError)),
            },
            readOnly: true,
          })
          throw new CommandError(
            'constraint_file_rollback_failed',
            '保存约束失败，且无法恢复 AGENTS.md：' + (rollbackError?.message ?? String(rollbackError)),
          )
        }
        await this.syncConstraintFileUnlocked({ trigger: 'save-rollback' }).catch(() => {})
        throw error
      }
    })
  }

  async submitLegacyConstraintFileCommand(command) {
    return this.enqueueConstraintFileOperation(async () => {
      await this.requireOpen()
      const read = await this.constraintFileAdapter.read()
      if (read.available && read.error !== null && read.error !== undefined) {
        throw new CommandError(read.error.code ?? 'constraint_file_unreadable', read.error.message ?? '无法读取 AGENTS.md。')
      }
      if (read.available && read.exists) {
        const parsed = parseConstraintDocument(read.text)
        if (parsed.present) {
          if (parsed.error) {
            throw new CommandError('constraint_file_malformed', parsed.error)
          }
          throw new CommandError(
            'constraint_file_managed',
            'AGENTS.md 约束块是当前项目约束的来源，请通过 constraints.replace 或“项目规约”面板编辑保存。',
          )
        }
      }
      const prepared = await this.prepareConstraintDocRef(command)
      const result = await this.actor.submit({
        ...prepared,
        actor: { kind: 'owner', id: 'owner' },
      })
      await this.syncConstraintFileUnlocked({ trigger: 'legacy-command' }).catch(error => {
        this.recordConstraintFileFailure(error)
      })
      return result
    })
  }

  /**
   * Apply age/count retention and operation-receipt pruning to an idle project.
   * The commit-store queue serializes this with normal commits; nothing is
   * written unless the aggregate actually changed. Background ticks never
   * append events or change run/outbox state.
   */
  async runBackgroundRetention({ now } = {}) {
    await this.requireOpen()
    if (this.isReadOnly()) return { skipped: 'read_only', compacted: false, prunedOperations: 0 }
    const at = typeof now === 'string' && !Number.isNaN(Date.parse(now)) ? now : this.clock()
    return await this.store.compact({ now: at, trigger: 'background' })
  }

  async findDeliveryReceipt(sessionId, requestId) {
    if (typeof this.sessions?.findPromptReceipt !== 'function') return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('findPromptReceipt timeout')), 5000)
    timer.unref?.()
    try {
      return await this.sessions.findPromptReceipt({ sessionId, requestId, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Owner "reconcile deliveries" first performs the local terminal/lease
   * reconciliation, then verifies ambiguous dispatching effects against the
   * DSH session history. A message found there is recorded through the normal
   * idempotent run.delivered command before the outbox effect is marked done.
   */
  async reconcileDeliveries(command) {
    const base = await this.actor.maintain({ ...command, payload: {} })
    if (this.isReadOnly()) return base
    const summary = {
      receiptChecked: 0,
      receiptsFound: 0,
      delivered: 0,
      receiptsUpdated: 0,
      receiptErrors: 0,
    }
    const initial = this.actor.current()
    const pendingEffects = (initial.outbox ?? []).filter(effect => (
      effect?.kind === 'run.deliver'
      && (effect.state === 'pending' || effect.state === 'inflight')
    ))
    for (const candidate of pendingEffects.slice(0, 20)) {
      const aggregate = this.actor.current()
      const effect = (aggregate.outbox ?? []).find(item => item.id === candidate.id)
      if (effect === undefined || (effect.state !== 'pending' && effect.state !== 'inflight')) continue
      const runId = effect.payload?.runId
      const run = typeof runId === 'string' ? aggregate.snapshot?.runs?.[runId] : undefined
      if (run === undefined || run.state !== 'dispatching') continue
      const sessionId = effect.target?.sessionId ?? run.sessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) continue
      summary.receiptChecked += 1
      let receipt = null
      try {
        receipt = await this.findDeliveryReceipt(sessionId, 'smn-deliver:' + effect.id)
      } catch {
        summary.receiptErrors += 1
        continue
      }
      if (receipt === null || receipt === undefined) continue
      summary.receiptsFound += 1
      try {
        // run.delivered derives an Outbox update that requires the effect to be
        // inflight, so a locally requeued pending effect is claimed first.
        const freshEffect = (this.actor.current().outbox ?? []).find(item => item.id === effect.id)
        if (freshEffect?.state === 'pending') {
          await this.updateOutbox([{ id: effect.id, state: 'inflight', leaseUntil: null, lastError: null }])
          summary.receiptsUpdated += 1
        }
        await this.submitInternal({
          type: 'run.delivered',
          operationId: 'reconcile-delivery:' + effect.id,
          payload: {
            runId: run.id,
            deliveryId: effect.id,
            ...(typeof receipt.messageId === 'string' && receipt.messageId.length > 0
              ? { messageId: receipt.messageId }
              : {}),
            ...(Number.isSafeInteger(receipt.seq) ? { receiptSeq: receipt.seq } : {}),
          },
        })
        summary.delivered += 1
      } catch (error) {
        this.structuredLogger?.warn?.('maintenance', 'reconcile.delivery_event_failed', {
          projectId: this.projectId,
          effectId: effect.id,
          runId: run.id,
          code: error?.code ?? null,
          reason: error?.message ?? String(error),
        })
        summary.receiptErrors += 1
        continue
      }
      try {
        const fresh = this.actor.current()
        const current = (fresh.outbox ?? []).find(item => item.id === effect.id)
        if (current !== undefined && (current.state === 'pending' || current.state === 'inflight')) {
          if (current.state === 'pending') {
            await this.updateOutbox([{ id: effect.id, state: 'inflight', leaseUntil: null, lastError: null }])
            summary.receiptsUpdated += 1
          }
          await this.updateOutbox([{ id: effect.id, state: 'done', leaseUntil: null, lastError: null }])
          summary.receiptsUpdated += 1
        }
      } catch (error) {
        this.structuredLogger?.warn?.('maintenance', 'reconcile.effect_update_failed', {
          projectId: this.projectId,
          effectId: effect.id,
          code: error?.code ?? null,
          reason: error?.message ?? String(error),
        })
        summary.receiptErrors += 1
      }
    }
    if (summary.receiptChecked > 0 || summary.receiptErrors > 0) {
      this.structuredLogger?.info?.('maintenance', 'reconcile.receipts', {
        projectId: this.projectId,
        operationId: command.operationId,
        correlationId: command.operationId,
        receiptChecked: summary.receiptChecked,
        receiptsFound: summary.receiptsFound,
        delivered: summary.delivered,
        receiptsUpdated: summary.receiptsUpdated,
        receiptErrors: summary.receiptErrors,
      })
    }
    return {
      ...base,
      ...summary,
      updated: (Number.isSafeInteger(base.updated) ? base.updated : 0) + summary.receiptsUpdated,
    }
  }

  async submitCommand(command) {
    await this.requireOpen()
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', '命令必须是对象。')
    }
    if (!OWNER_COMMAND_TYPES.has(command.type) && !MAINTENANCE_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('not_owner_command', '该命令不能通过 Owner API 调用。')
    }
    if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
      throw new CommandError('invalid_command', 'Owner 命令必须提供 expectedRevision。')
    }
    if (MAINTENANCE_COMMAND_TYPES.has(command.type)) {
      if (typeof command.operationId !== 'string' || command.operationId.trim().length === 0 || command.operationId.length > 200) {
        throw new CommandError('invalid_command', '维护命令必须提供有效的 operationId。')
      }
      if (command.payload !== undefined) {
        if (command.payload === null || typeof command.payload !== 'object' || Array.isArray(command.payload)) {
          throw new CommandError('invalid_command', '维护命令 payload 必须是对象。')
        }
        if (Object.keys(command.payload).length > 0) {
          throw new CommandError('invalid_command', '维护命令不接受 payload 字段。')
        }
      }
      if (command.type === 'diagnostics.reconcile') {
        return await this.reconcileDeliveries({
          type: command.type,
          operationId: command.operationId,
          expectedRevision: command.expectedRevision,
          payload: {},
        })
      }
      return this.actor.maintain({
        type: command.type,
        operationId: command.operationId,
        expectedRevision: command.expectedRevision,
        payload: {},
      })
    }
    if (command.type === 'constraints.replace') {
      if (this.constraintFileSync) return this.submitConstraintFileReplace(command)
      const preparedReplace = await this.prepareConstraintDocRef(command)
      return this.actor.submit({
        ...preparedReplace,
        actor: { kind: 'owner', id: 'owner' },
      })
    }
    if (this.constraintFileSync && LEGACY_CONSTRAINT_COMMAND_TYPES.has(command.type)) {
      return this.submitLegacyConstraintFileCommand(command)
    }
    const prepared = await this.prepareConstraintDocRef(command)
    const result = await this.actor.submit({
      ...prepared,
      actor: { kind: 'owner', id: 'owner' },
    })
    if (SEAT_CHANGE_COMMAND_TYPES.has(prepared.type)) {
      await this.notifySeatChange()
    }
    return result
  }

  async submitInternal(command) {
    await this.requireOpen()
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', '命令必须是对象。')
    }
    if (!OUTBOX_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('invalid_command', '该命令不能通过内部 Outbox 接口调用。')
    }
    return this.actor.submit({
      ...command,
      actor: { kind: 'system', id: 'outbox' },
    })
  }

  async submitTimer(command) {
    await this.requireOpen()
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', 'Timer 命令必须是对象。')
    }
    if (!TIMER_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('invalid_command', '该命令不能通过 Timer 接口调用。')
    }
    return this.actor.submit({
      ...command,
      actor: { kind: 'timer', id: 'timer' },
    })
  }

  async submitBudget(command) {
    await this.requireOpen()
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', '命令必须是对象。')
    }
    if (!BUDGET_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('invalid_command', '该命令不能通过预算监控接口调用。')
    }
    return this.actor.submit({
      ...command,
      actor: { kind: 'system', id: 'budget' },
    })
  }

  async updateOutbox(effectUpdates) {
    await this.requireOpen()
    return this.actor.updateOutbox(effectUpdates)
  }

  /**
   * Subscribe to seat binding/role changes so agent-scoped tools can be added
   * or removed without a separate event stream in the DSH layer.
   */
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
        // A tool registry refresh must never fail an already committed command.
      }
    }
  }

  /**
   * True while the loaded aggregate was written by a newer plugin version or
   * was rolled back to an older record. Background workers use this to avoid
   * retrying writes that the store is guaranteed to reject.
   */
  isReadOnly() {
    return this.store !== null && this.store !== undefined && this.store.readOnly !== null
  }

  /**
   * Resolve the active bound seat for a DSH session synchronously. The plugin
   * only calls this after open(); agent tool installation must be synchronous
   * inside agent/created so the first turn already sees the tool.
   */
  boundSeatForSession(sessionId) {
    if (this.actor === null) return null
    return findBoundSeat(this.actor.snapshot(), sessionId)
  }

  /**
   * Lightweight metadata for the project registry and list endpoints. These
   * helpers read the loaded aggregate directly instead of cloning the whole
   * snapshot through bootstrap().
   */
  projectMeta() {
    if (this.store === null) return null
    const project = this.store.peek().snapshot.project
    if (project === null || project === undefined) return null
    return {
      id: project.id,
      name: project.name,
      rootPath: project.rootPath ?? '',
    }
  }

  projectSummary() {
    if (this.store === null) return null
    const aggregate = this.store.peek()
    return {
      revision: aggregate.commitSeq,
      lastSeq: aggregate.lastSeq,
      schedule: aggregate.snapshot.project?.schedule === 'paused' ? 'paused' : 'running',
      workItemCount: Object.keys(aggregate.snapshot.workItems ?? {}).length,
      project: this.projectMeta(),
    }
  }

  /**
   * Read one committed owner operation without submitting it again. The
   * ProjectHub uses this for host-side idempotency: seat.create/seat.rotate
   * generate a DSH session before the domain command is committed, so a retry
   * must find the committed operation before creating another session.
   * Exposes the operation's event payloads for deterministic replay checks.
   */
  operationRecord(operationId) {
    if (this.actor === null || typeof operationId !== 'string' || operationId.length === 0) return null
    const aggregate = this.actor.current()
    const operation = (aggregate.operations ?? []).find(item => item.operationId === operationId)
    if (operation === undefined) return null
    const eventIds = new Set(Array.isArray(operation.eventIds) ? operation.eventIds : [])
    const events = (aggregate.events ?? [])
      .filter(event => eventIds.has(event.id))
      .map(event => ({ type: event.type, payload: structuredClone(event.payload) }))
    return {
      publicResult: {
        ok: true,
        operationId: operation.operationId,
        type: operation.type,
        revision: operation.commitSeq,
        lastSeq: operation.lastSeq,
        eventIds: [...(operation.eventIds ?? [])],
        data: structuredClone(operation.result),
        replayed: true,
      },
      events,
    }
  }

  boundSeats() {
    if (this.store === null) return []
    return Object.values(this.store.peek().snapshot.seats ?? {})
      .filter(seat => seat.state === 'bound' && typeof seat.sessionId === 'string' && seat.sessionId.length > 0)
      .map(seat => ({ seatId: seat.id, sessionId: seat.sessionId }))
  }

  /**
   * Monotonic DSH tool guard for deny constraints. Only observable tool names
   * and arguments are inspected; the DSH sandbox and approvals remain the
   * underlying security boundary.
   */
  toolGuardDenial(sessionId, execution) {
    if (this.actor === null) return undefined
    const snapshot = this.actor.snapshot()
    const seat = findBoundSeat(snapshot, sessionId)
    if (seat === null) return undefined
    const activeRunStates = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])
    const taskTypes = []
    for (const run of Object.values(snapshot.runs ?? {})) {
      if (run.seatId !== seat.id || run.sessionId !== sessionId) continue
      if (!activeRunStates.has(run.state)) continue
      const item = snapshot.workItems?.[run.workItemId]
      const taskType = effectiveTaskType(item)
      if (typeof taskType === 'string' && taskType.length > 0) taskTypes.push(taskType)
    }
    return constraintGuardReason(
      snapshot.project?.constraints ?? [],
      seat.roles,
      execution?.name,
      execution?.arguments,
      taskTypes,
    )
  }

  async resolveArtifactRoot(sessionId, project) {
    if (typeof project?.rootPath === 'string' && project.rootPath.trim().length > 0) {
      return project.rootPath
    }
    if (typeof this.sessions.projections !== 'function') return null
    try {
      const projection = await this.sessions.projections({ sessionId })
      const workingDirectory = projection?.values?.workingDirectory
      if (typeof workingDirectory === 'string' && workingDirectory.trim().length > 0) {
        return workingDirectory
      }
    } catch {
      // A missing projection only means the host cannot verify file hashes.
    }
    return null
  }

  async prepareReportForConstraints(sessionId, run, report, project) {
    if (report.status !== 'done') return report
    const snapshot = Array.isArray(run.constraintSnapshot) ? run.constraintSnapshot : []
    const requiredPatterns = []
    for (const constraint of snapshot) {
      if (constraint?.enabled === false || constraint?.type !== 'require') continue
      for (const pattern of constraint.requiredArtifacts ?? []) {
        requiredPatterns.push({ pattern, title: constraint.title })
      }
    }
    if (requiredPatterns.length === 0 && report.artifacts.length === 0) return report
    const root = await this.resolveArtifactRoot(sessionId, project)
    if (requiredPatterns.length > 0 && root === null) {
      throw new CommandError(
        'constraint_artifact_unverified',
        '无法确定项目目录，不能验证约束要求的成果文件。',
      )
    }
    if (root === null) return report
    const base = resolve(root)
    const artifacts = []
    for (const artifact of report.artifacts) {
      const next = { ...artifact }
      const target = resolve(base, artifact.path)
      if (target !== base && !target.startsWith(base + sep)) {
        artifacts.push(next)
        continue
      }
      try {
        const info = await stat(target)
        if (info.isFile()) {
          const bytes = await readFile(target)
          next.sha256 = createHash('sha256').update(bytes).digest('hex')
          next.size = bytes.length
        }
      } catch {
        // Non-required artifacts may be references whose file is not materialised.
      }
      artifacts.push(next)
    }
    for (const { pattern } of requiredPatterns) {
      const matched = artifacts.filter(artifact => matchesConstraintPattern(pattern, artifact.path))
      if (matched.length > 0 && matched.every(artifact => typeof artifact.sha256 !== 'string')) {
        throw new CommandError('constraint_artifact_missing', '约束要求的成果文件不存在：' + pattern)
      }
    }
    return { ...report, artifacts }
  }

  async submitAgentCommand(sessionId, command) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new CommandError('invalid_command', 'Agent 命令需要非空的会话 ID。')
    }
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', 'Agent 命令必须是对象。')
    }
    if (!AGENT_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('invalid_command', '该命令不能通过 Agent 接口调用。')
    }
    requireBoundSeat(this.actor.snapshot(), sessionId)
    return this.actor.submit({
      ...command,
      actor: { kind: 'agent', id: sessionId },
    })
  }

  async agentWorkList(sessionId) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    const aggregate = this.actor.current()
    const seat = requireBoundSeat(aggregate.snapshot, sessionId)
    const runs = Object.values(aggregate.snapshot.runs)
      .filter(run => (
        run.seatId === seat.id
        && (run.workItemId !== null || run.kind === 'plan')
        && AGENT_VISIBLE_RUN_STATES.has(run.state)
      ))
      .sort((left, right) => {
        if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1
        return left.id < right.id ? 1 : left.id > right.id ? -1 : 0
      })
      .map(run => {
        const workItem = run.workItemId === null ? null : (aggregate.snapshot.workItems[run.workItemId] ?? null)
        const objective = run.kind === 'plan' ? (aggregate.snapshot.objectives[run.objectiveId] ?? null) : null
        const report = aggregate.snapshot.reports[run.id] ?? null
        const verdict = aggregate.snapshot.verdicts[run.id] ?? null
        return {
          runId: run.id,
          workItemId: run.workItemId,
          objectiveId: run.objectiveId ?? null,
          kind: run.kind,
          state: run.state,
          attemptNo: run.attemptNo,
          title: workItem?.title ?? objective?.title ?? null,
          phase: workItem?.phase ?? null,
          workItemState: workItem?.state ?? null,
          waitingOn: workItem?.waitingOn ?? null,
          deliveryId: run.deliveryId,
          reportStatus: report?.status ?? null,
          verdictResult: verdict?.verdict ?? null,
          reviewCycles: workItem?.reviewCycles ?? null,
          canReport: run.kind === 'execute'
            && report === null
            && (run.state === 'delivered' || run.state === 'active'),
          canSubmitPlan: run.kind === 'plan'
            && (run.planId === undefined || run.planId === null)
            && (run.state === 'delivered' || run.state === 'active'),
          planRejections: run.kind === 'plan' ? (run.planRejections ?? 0) : null,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
        }
      })
    const assignment = assignmentPolicyOf(aggregate.snapshot.policy)
    const available = assignment.mode === 'claim'
      ? claimableWorkItemsForSeat(aggregate.snapshot, seat).map(item => ({
          workItemId: item.id,
          title: item.title,
          objectiveId: item.objectiveId,
          objectiveTitle: aggregate.snapshot.objectives?.[item.objectiveId]?.title ?? null,
          requiredRole: item.requiredRole,
          requiredCapabilities: [...(item.requiredCapabilities ?? [])],
          phase: item.phase ?? null,
          risk: item.risk,
          createdAt: item.createdAt,
        }))
      : []
    return {
      seat: seatView(seat),
      assignmentMode: assignment.mode,
      runs,
      available,
    }
  }

  async agentWorkClaim(sessionId, workItemId) {
    await this.requireOpen()
    if (typeof workItemId !== 'string' || workItemId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_work claim 需要非空的 workItemId。')
    }
    const targetId = workItemId.trim()
    return this.withAgentLock('claim:' + targetId, async () => {
      await this.actor.ensureLoaded()
      const seat = requireBoundSeat(this.actor.current().snapshot, sessionId)
      const result = await this.submitAgentCommand(sessionId, {
        type: 'workItem.claim',
        operationId: 'agent-claim:' + randomUUID(),
        payload: { id: targetId, seatId: seat.id },
      })
      const after = this.actor.current().snapshot
      const runId = typeof result.data?.runId === 'string' ? result.data.runId : null
      const run = runId === null ? null : after.runs[runId] ?? null
      const item = run?.workItemId ? after.workItems[run.workItemId] ?? null : null
      return {
        claimed: true,
        workItemId: targetId,
        runId,
        seat: seatView(seat),
        runState: run?.state ?? null,
        claimExpiresAt: run?.claimExpiresAt ?? null,
        workItem: item === null
          ? null
          : {
              id: item.id,
              title: item.title,
              objectiveId: item.objectiveId,
              requiredRole: item.requiredRole,
              requiredCapabilities: [...(item.requiredCapabilities ?? [])],
              phase: item.phase ?? null,
              risk: item.risk,
              acceptanceCriteria: [...(item.acceptanceCriteria ?? [])],
            },
      }
    })
  }

  async agentWorkRead(sessionId, runId) {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    const aggregate = this.actor.current()
    const seat = requireBoundSeat(aggregate.snapshot, sessionId)
    if (typeof runId !== 'string' || runId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_work read 需要非空的 runId。')
    }
    const targetRunId = runId.trim()
    const run = aggregate.snapshot.runs[targetRunId]
    if (run === undefined) {
      throw new CommandError('not_found', '运行不存在：' + targetRunId)
    }
    if (run.seatId !== seat.id) {
      throw new CommandError('not_your_run', '该运行不属于当前绑定席位。')
    }
    if (!AGENT_VISIBLE_RUN_STATES.has(run.state)) {
      throw new CommandError('run_not_delivered', '该运行尚未投递到当前会话，或不是工作项运行。')
    }
    if (run.kind === 'plan') {
      const objective = aggregate.snapshot.objectives[run.objectiveId]
      if (objective === undefined) {
        throw new CommandError('not_found', '计划运行引用的目标不存在：' + String(run.objectiveId ?? ''))
      }
      const workOrder = buildWorkOrderForRun({
        snapshot: aggregate.snapshot,
        project: aggregate.snapshot.project,
        workItem: null,
        run,
        deliveryId: run.deliveryId,
      })
      return {
        seat: seatView(seat),
        workOrder,
        run: {
          id: run.id,
          state: run.state,
          kind: run.kind,
          attemptNo: run.attemptNo,
          deliveryId: run.deliveryId,
          messageId: run.messageId,
          receiptSeq: run.receiptSeq,
          deliveredAt: run.deliveredAt ?? null,
          startedAt: run.startedAt ?? null,
          reportedAt: run.reportedAt ?? null,
          planId: run.planId ?? null,
          planRejections: run.planRejections ?? 0,
          lastPlanIssues: structuredClone(run.lastPlanIssues ?? []),
          error: run.error ?? null,
        },
        objective: {
          id: objective.id,
          title: objective.title,
          brief: objective.brief,
          risk: objective.risk,
          state: objective.state,
          createdAt: objective.createdAt,
          updatedAt: objective.updatedAt,
        },
        workItem: null,
        report: null,
        verdict: null,
        latestReport: null,
      }
    }
    if (run.workItemId === null) {
      throw new CommandError('run_not_delivered', '该运行尚未投递到当前会话，或不是工作项运行。')
    }
    const workItem = aggregate.snapshot.workItems[run.workItemId]
    if (workItem === undefined) {
      throw new CommandError('not_found', '运行引用的工作项不存在：' + run.workItemId)
    }
    const workOrder = buildWorkOrderForRun({
      snapshot: aggregate.snapshot,
      project: aggregate.snapshot.project,
      workItem,
      run,
      deliveryId: run.deliveryId,
    })
    return {
      seat: seatView(seat),
      workOrder,
      run: {
        id: run.id,
        state: run.state,
        kind: run.kind,
        attemptNo: run.attemptNo,
        deliveryId: run.deliveryId,
        messageId: run.messageId,
        receiptSeq: run.receiptSeq,
        deliveredAt: run.deliveredAt ?? null,
        startedAt: run.startedAt ?? null,
        reportedAt: run.reportedAt ?? null,
        error: run.error ?? null,
      },
      workItem: {
        id: workItem.id,
        objectiveId: workItem.objectiveId,
        title: workItem.title,
        brief: workItem.brief,
        acceptanceCriteria: [...workItem.acceptanceCriteria],
        requiredRole: workItem.requiredRole,
        requiredCapabilities: [...workItem.requiredCapabilities],
        phase: workItem.phase ?? null,
        dependencies: [...workItem.dependencies],
        risk: workItem.risk,
        state: workItem.state,
        waitingOn: workItem.waitingOn,
        requiresApproval: workItem.requiresApproval,
        retryCount: workItem.retryCount,
        reviewCycles: workItem.reviewCycles,
      },
      report: aggregate.snapshot.reports[run.id] ?? null,
      verdict: aggregate.snapshot.verdicts[run.id] ?? null,
      latestReport: workOrder.reportHistory.length > 0
        ? workOrder.reportHistory[workOrder.reportHistory.length - 1]
        : null,
    }
  }

  async agentWorkReport(sessionId, input) {
    await this.requireOpen()
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new CommandError('invalid_command', 'matrix_work report 参数必须是对象。')
    }
    if (typeof input.runId !== 'string' || input.runId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_work report 需要非空的 runId。')
    }
    const runId = input.runId.trim()
    return this.withAgentLock(runId, async () => {
      await this.actor.ensureLoaded()
      const aggregate = this.actor.current()
      const seat = requireBoundSeat(aggregate.snapshot, sessionId)
      const run = aggregate.snapshot.runs[runId]
      if (run === undefined) {
        throw new CommandError('not_found', '运行不存在：' + runId)
      }
      if (run.seatId !== seat.id) {
        throw new CommandError('not_your_run', '该运行不属于当前绑定席位。')
      }
      if (run.kind !== 'execute') {
        throw new CommandError('invalid_command', 'matrix_work report 只接受执行运行；评审请使用 matrix_review，计划请使用 matrix_plan。')
      }
      if (run.workItemId === null || !AGENT_VISIBLE_RUN_STATES.has(run.state)) {
        throw new CommandError('run_not_delivered', '该运行尚未投递到当前会话。')
      }
      const existing = aggregate.snapshot.reports[run.id]
      if (existing !== undefined) {
        return {
          runId: run.id,
          report: existing,
          replayed: true,
          runState: run.state,
        }
      }
      if (run.state !== 'delivered' && run.state !== 'active') {
        throw new CommandError('run_not_active', '只有 delivered 或 active 运行可以提交汇报：' + run.state)
      }
      const report = normalizeReport({
        status: input.status,
        summary: input.summary,
        artifacts: input.artifacts,
        checks: input.checks,
        blockedReason: input.blockedReason,
        idempotencyKey: 'matrix_work:report:' + run.id,
      })
      const preparedReport = await this.prepareReportForConstraints(
        sessionId,
        run,
        report,
        aggregate.snapshot.project,
      )
      if (run.state === 'delivered') {
        await this.submitAgentCommand(sessionId, {
          type: 'run.activate',
          operationId: 'agent-activate:' + run.id,
          payload: { runId: run.id },
        })
      }
      const reportResult = await this.submitAgentCommand(sessionId, {
        type: 'run.report',
        operationId: 'agent-report:' + run.id,
        payload: { runId: run.id, report: preparedReport },
      })
      const after = this.actor.current().snapshot
      const afterItem = after.workItems[run.workItemId]
      return {
        runId: run.id,
        report: after.reports[run.id] ?? null,
        replayed: false,
        runState: after.runs[run.id]?.state ?? null,
        workItemState: afterItem?.state ?? null,
        reviewCycles: afterItem?.reviewCycles ?? null,
        autoSettled: reportResult.data?.autoSettled ?? [],
        autoReviews: reportResult.data?.autoReviews ?? [],
      }
    })
  }

  async agentReview(sessionId, input) {
    await this.requireOpen()
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new CommandError('invalid_command', 'matrix_review 参数必须是对象。')
    }
    if (typeof input.runId !== 'string' || input.runId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_review 需要非空的 runId。')
    }
    const runId = input.runId.trim()
    return this.withAgentLock(runId, async () => {
      await this.actor.ensureLoaded()
      const aggregate = this.actor.current()
      const seat = requireBoundSeat(aggregate.snapshot, sessionId)
      const run = aggregate.snapshot.runs[runId]
      if (run === undefined) {
        throw new CommandError('not_found', '运行不存在：' + runId)
      }
      if (run.seatId !== seat.id) {
        throw new CommandError('not_your_run', '该运行不属于当前绑定席位。')
      }
      if (run.kind !== 'review') {
        throw new CommandError('invalid_command', 'matrix_review 只接受评审运行；执行汇报请使用 matrix_work report。')
      }
      if (run.workItemId === null || !AGENT_VISIBLE_RUN_STATES.has(run.state)) {
        throw new CommandError('run_not_delivered', '该评审运行尚未投递到当前会话。')
      }
      const item = aggregate.snapshot.workItems[run.workItemId]
      const existing = aggregate.snapshot.verdicts[run.id]
      if (existing !== undefined) {
        return {
          runId: run.id,
          verdict: existing,
          replayed: true,
          runState: run.state,
          workItemState: item?.state ?? null,
          reviewCycles: item?.reviewCycles ?? null,
        }
      }
      if (run.state !== 'delivered' && run.state !== 'active') {
        throw new CommandError('run_not_active', '只有 delivered 或 active 评审运行可以提交结论：' + run.state)
      }
      const verdict = normalizeVerdict({
        verdict: input.verdict,
        findings: input.findings,
        severity: input.severity,
        constraintFindings: input.constraintFindings,
        idempotencyKey: 'matrix_review:verdict:' + run.id,
      })
      if (run.state === 'delivered') {
        await this.submitAgentCommand(sessionId, {
          type: 'run.activate',
          operationId: 'agent-activate:' + run.id,
          payload: { runId: run.id },
        })
      }
      const reviewResult = await this.submitAgentCommand(sessionId, {
        type: 'review.complete',
        operationId: 'agent-review:' + run.id,
        payload: {
          workItemId: run.workItemId,
          reviewRunId: run.id,
          ...verdict,
        },
      })
      const after = this.actor.current().snapshot
      const afterItem = after.workItems[run.workItemId]
      return {
        runId: run.id,
        verdict: after.verdicts[run.id] ?? null,
        replayed: false,
        runState: after.runs[run.id]?.state ?? null,
        workItemState: afterItem?.state ?? null,
        reviewCycles: afterItem?.reviewCycles ?? null,
        autoSettled: reviewResult.data?.autoSettled ?? [],
        autoUnlocked: reviewResult.data?.autoUnlocked ?? [],
        autoAssignments: reviewResult.data?.autoAssignments ?? [],
        autoReviews: reviewResult.data?.autoReviews ?? [],
      }
    })
  }

  async agentPlanSubmit(sessionId, input) {
    await this.requireOpen()
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new CommandError('invalid_command', 'matrix_plan 参数必须是对象。')
    }
    if (typeof input.planRunId !== 'string' || input.planRunId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_plan 需要非空的 planRunId。')
    }
    if (typeof input.objectiveId !== 'string' || input.objectiveId.trim().length === 0) {
      throw new CommandError('invalid_command', 'matrix_plan 需要非空的 objectiveId。')
    }
    if (!Array.isArray(input.items)) {
      throw new CommandError('invalid_command', 'matrix_plan 的 items 必须是数组。')
    }
    const planRunId = input.planRunId.trim()
    const objectiveId = input.objectiveId.trim()
    return this.withAgentLock(planRunId, async () => {
      await this.actor.ensureLoaded()
      const aggregate = this.actor.current()
      const snapshot = aggregate.snapshot
      const seat = requireBoundSeat(snapshot, sessionId)
      const run = snapshot.runs[planRunId]
      if (run === undefined) {
        throw new CommandError('not_found', '计划运行不存在：' + planRunId)
      }
      if (run.seatId !== seat.id) {
        throw new CommandError('not_your_run', '该计划运行不属于当前绑定席位。')
      }
      if (run.kind !== 'plan') {
        throw new CommandError('invalid_command', 'matrix_plan 只接受计划运行。')
      }
      if (run.objectiveId !== objectiveId) {
        throw new CommandError('invalid_command', 'matrix_plan 的 objectiveId 与计划运行不一致。')
      }
      if (run.planId) {
        const plan = snapshot.plans[run.planId] ?? null
        return {
          ok: true,
          planRunId,
          objectiveId,
          planId: run.planId,
          plan,
          items: plan?.items ?? [],
          replayed: true,
          runState: run.state,
          planRejections: run.planRejections ?? 0,
        }
      }
      if (run.state === 'failed') {
        return {
          ok: false,
          planRunId,
          objectiveId,
          error: {
            code: run.error?.code ?? 'plan_run_failed',
            message: run.error?.message ?? '计划运行已经失败。',
          },
          retryable: false,
          runState: 'failed',
          planRejections: run.planRejections ?? 0,
          revisionsRemaining: 0,
        }
      }
      if (run.state === 'queued' || run.state === 'dispatching') {
        throw new CommandError('run_not_delivered', '该计划运行尚未投递到当前会话。')
      }
      if (run.state === 'delivered') {
        await this.submitAgentCommand(sessionId, {
          type: 'run.activate',
          operationId: 'agent-activate:' + planRunId,
          payload: { runId: planRunId },
        })
      } else if (run.state !== 'active') {
        throw new CommandError('run_not_active', '只有 delivered 或 active 计划运行可以提交计划：' + run.state)
      }
      try {
        const result = await this.submitAgentCommand(sessionId, {
          type: 'plan.submit',
          operationId: 'agent-plan:' + planRunId,
          payload: {
            planRunId,
            objectiveId,
            items: input.items,
          },
        })
        const after = this.actor.current().snapshot
        const plan = result.data?.planId ? after.plans[result.data.planId] ?? null : null
        const runAfter = after.runs[planRunId]
        return {
          ok: true,
          planRunId,
          objectiveId,
          planId: result.data?.planId ?? null,
          plan,
          items: result.data?.items ?? [],
          replayed: result.replayed === true,
          runState: runAfter?.state ?? null,
          planRejections: runAfter?.planRejections ?? 0,
          autoSettled: result.data?.autoSettled ?? [],
          autoUnlocked: result.data?.autoUnlocked ?? [],
          autoAssignments: result.data?.autoAssignments ?? [],
          autoReviews: result.data?.autoReviews ?? [],
        }
      } catch (error) {
        if (error?.code !== 'invalid_plan' || !Array.isArray(error?.details?.issues)) throw error
        const issues = error.details.issues.slice(0, 20).map(issue => ({
          path: typeof issue?.path === 'string' ? issue.path : '',
          code: typeof issue?.code === 'string' ? issue.code : 'invalid_plan',
          message: typeof issue?.message === 'string' ? issue.message : '计划校验失败。',
        }))
        const beforeReject = this.actor.current().snapshot.runs[planRunId]
        const attempt = (beforeReject?.planRejections ?? 0) + 1
        const rejected = await this.submitAgentCommand(sessionId, {
          type: 'plan.reject',
          operationId: 'agent-plan-reject:' + planRunId + ':' + attempt,
          payload: { planRunId, issues },
        })
        const after = this.actor.current().snapshot
        const runAfter = after.runs[planRunId]
        const planRejections = runAfter?.planRejections ?? attempt
        return {
          ok: false,
          planRunId,
          objectiveId,
          error: {
            code: 'invalid_plan',
            message: error.message,
            issues,
          },
          retryable: runAfter?.state !== 'failed',
          runState: runAfter?.state ?? null,
          planRejections,
          revisionsRemaining: Math.max(0, PLAN_LIMITS.maxRevisions - planRejections),
          autoSettled: rejected.data?.autoSettled ?? [],
        }
      }
    })
  }

  withAgentLock(runId, operation) {
    const previous = this.agentLocks.get(runId) ?? Promise.resolve()
    const run = previous.then(operation, operation)
    const queued = run.catch(() => {})
    this.agentLocks.set(runId, queued)
    return run.finally(() => {
      if (this.agentLocks.get(runId) === queued) {
        this.agentLocks.delete(runId)
      }
    })
  }

  async close() {
    this.stopConstraintFileWatcher()
    await this.constraintFileQueue.catch(() => {})
    const handle = this.storageHandle
    this.storageHandle = null
    this.store = null
    this.actor = null
    this.agentLocks.clear()
    this.seatChangeListeners.clear()
    if (handle !== null) await handle.close()
  }

  async requireOpen() {
    if (this.actor === null) throw new CommandError('core_unavailable', '核心引擎尚未打开。')
  }
}
