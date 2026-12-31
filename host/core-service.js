import { CommandError } from './application/errors.js'
import { ProjectActor } from './application/actor.js'
import { CommitStore } from './infra/commit-store.js'
import { openDshTableStorage } from './adapters/storage.js'

export const CORE_DOMAIN_NAME = 'dsh_session_matrix_next_core'
export const CORE_TABLE_NAME = 'projects'
export const DEFAULT_PROJECT_ID = 'project_default'
export const DEFAULT_PROJECT_NAME = '默认项目'

export const OWNER_COMMAND_TYPES = new Set([
  'project.update',
  'policy.update',
  'objective.create',
  'plan.submit',
  'seat.bind',
  'seat.roles',
  'workItem.create',
  'workItem.ready',
  'workItem.assign',
  'workItem.gateResolve',
  'workItem.unblock',
  'workItem.cancel',
  'workItem.supersede',
])

export const OUTBOX_COMMAND_TYPES = new Set([
  'run.dispatching',
  'run.delivered',
  'run.fail',
])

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
    this.storageDomain = storageDomain
    this.sessions = sessions
    this.projectId = projectId
    this.projectName = projectName
    this.rootPath = rootPath
    this.storageHandle = null
    this.store = null
    this.actor = null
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
      const store = new CommitStore({ storage: handle.storage, projectId: this.projectId })
      const actor = new ProjectActor({ store })
      this.store = store
      this.actor = actor
      await actor.open()
      if (actor.snapshot().project === null) {
        await actor.submit({
          type: 'project.create',
          operationId: 'bootstrap-project',
          expectedRevision: 0,
          payload: { name: this.projectName, rootPath: this.rootPath },
        })
      }
    } catch (error) {
      await this.close().catch(() => {})
      throw error
    }
  }

  async bootstrap() {
    await this.requireOpen()
    await this.actor.ensureLoaded()
    const aggregate = this.actor.current()
    return {
      project: aggregate.snapshot.project,
      revision: aggregate.commitSeq,
      lastSeq: aggregate.lastSeq,
      snapshot: aggregate.snapshot,
      outbox: aggregate.outbox,
      timers: aggregate.timers,
    }
  }

  async listSessions() {
    await this.requireOpen()
    return this.sessions.listSessions()
  }

  async submitCommand(command) {
    await this.requireOpen()
    if (command === null || typeof command !== 'object' || Array.isArray(command)) {
      throw new CommandError('invalid_command', '命令必须是对象。')
    }
    if (!OWNER_COMMAND_TYPES.has(command.type)) {
      throw new CommandError('not_owner_command', '该命令不能通过 Owner API 调用。')
    }
    if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
      throw new CommandError('invalid_command', 'Owner 命令必须提供 expectedRevision。')
    }
    return this.actor.submit({
      ...command,
      actor: { kind: 'owner', id: 'owner' },
    })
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

  async updateOutbox(effectUpdates) {
    await this.requireOpen()
    return this.actor.updateOutbox(effectUpdates)
  }

  async close() {
    const handle = this.storageHandle
    this.storageHandle = null
    this.store = null
    this.actor = null
    if (handle !== null) await handle.close()
  }

  async requireOpen() {
    if (this.actor === null) throw new CommandError('core_unavailable', '核心引擎尚未打开。')
  }
}
