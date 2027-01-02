import { PluginError } from './state.js'
import { describeError } from './infra/structured-log.js'

export const API_BASE = '/session-matrix-next/api'
const MAX_JSON_BYTES = 256 * 1024

const CORE_CONFLICT_CODES = new Set([
  'stale_revision',
  'operation_conflict',
  'invalid_transition',
  'dependencies_unmet',
  'dependency_cycle',
  'active_run_exists',
  'duplicate',
  'duplicate_project',
  'seat_conflict',
  'sequence_gap',
  'duplicate_operation',
  'project_not_created',
  'duplicate_event_id',
  'duplicate_effect',
  'duplicate_timer',
  'capacity_exceeded',
  'capacity_below_load',
  'role_in_use',
  'role_catalog_conflict',
  'schema_too_new',
  'read_only',
  'rollback_unavailable',
  'session_bound_elsewhere',
  'session_conflict',
  'session_creation_pending',
  'seat_in_use',
  'project_name_conflict',
  'project_in_use',
  'project_delete_forbidden',
  'no_plan_seat',
  'plan_already_exists',
  'constraint_file_read_only',
  'constraint_file_managed',
])

const CORE_BAD_REQUEST_CODES = new Set([
  'unknown_command',
  'invalid_command',
  'invalid_payload',
  'invalid_plan',
  'role_not_found',
  'capability_not_found',
  'capability_mismatch',
  'unsatisfiable_requirements',
  'wrong_project',
  'role_mismatch',
  'reviewer_not_independent',
  'constraint_report_incomplete',
  'constraint_review_incomplete',
  'constraint_artifact_missing',
  'constraint_artifact_unverified',
  'constraint_doc_missing',
  'constraint_doc_unverified',
  'constraint_doc_hash_mismatch',
  'invalid_event',
  'empty_commit',
  'project_limit',
  'project_directory_failed',
  'constraint_file_malformed',
  'constraint_file_symlink',
  'constraint_file_not_file',
  'constraint_file_unreadable',
])

const CORE_NOT_FOUND_CODES = new Set(['not_found', 'project_not_found'])
const CORE_SERVER_CODES = new Set([
  'invariant_violation',
  'operation_missing',
  'invalid_aggregate',
  'constraint_file_write_failed',
  'constraint_file_rollback_failed',
])

function sendJson(response, status, body, extraHeaders = {}) {
  if (response.writableEnded) return
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  response.end(JSON.stringify(body))
}

function errorHeaders(error) {
  if (error?.code !== 'rate_limited') return {}
  const retryAfterMs = Number(error?.details?.retryAfterMs)
  if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0) return {}
  return { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
}

function statusFor(error) {
  if (error instanceof PluginError) {
    if (['invalid_request', 'goal_limit', 'task_limit'].includes(error.code)) return 400
    if (['goal_not_found', 'task_not_found'].includes(error.code)) return 404
    if (['update_in_progress', 'upgrade_not_available', 'upgrade_unavailable', 'schema_too_new'].includes(error.code)) return 409
    if (error.code.startsWith('update_manifest_')) return 502
    return 400
  }
  const code = typeof error?.code === 'string' ? error.code : ''
  if (code === 'not_owner_command') return 403
  if (code === 'rate_limited') return 429
  if (code === 'core_unavailable') return 503
  if (code === 'constraint_file_unavailable') return 503
  if (CORE_NOT_FOUND_CODES.has(code)) return 404
  if (CORE_CONFLICT_CODES.has(code)) return 409
  if (CORE_BAD_REQUEST_CODES.has(code)) return 400
  if (CORE_SERVER_CODES.has(code)) return 500
  return 500
}

function errorBody(error) {
  const code = typeof error?.code === 'string' ? error.code : 'internal_error'
  const detail = { code, message: error?.message ?? String(error) }
  if (error?.details !== undefined) detail.details = error.details
  return { ok: false, error: detail }
}

function projectIdParam(url) {
  const raw = url.searchParams.get('projectId')
  if (raw === null || raw.trim().length === 0) return null
  return raw.trim()
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    request.on('data', chunk => {
      bytes += chunk.length
      if (bytes > MAX_JSON_BYTES) {
        reject(new PluginError('invalid_request', '请求体过大。'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (!chunks.length) { resolve({}); return }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
      catch { reject(new PluginError('invalid_request', '请求体不是有效 JSON。')) }
    })
    request.on('error', reject)
  })
}

export class MatrixNextHttp {
  constructor({ webServer, store, upgrader, logger, structuredLogger = null, version, engine = null }) {
    this.webServer = webServer
    this.store = store
    this.upgrader = upgrader
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.version = version
    this.engine = engine
    this.disposeRoute = null
  }

  install() {
    this.disposeRoute = this.webServer.register({
      kind: 'prefix',
      path: API_BASE,
      handler: (request, response, peer) => {
        void this.handle(request, response, peer).catch(error => {
          this.logger?.warn?.('session-matrix-next: API request failed', error)
          const detail = describeError(error)
          this.structuredLogger?.emit('error', 'http', 'api.error', {
            ...detail,
            correlationId: error?.details?.operationId ?? null,
            status: statusFor(error),
          })
          sendJson(response, statusFor(error), errorBody(error), errorHeaders(error))
        })
      },
    })
  }

  dispose() {
    try { this.disposeRoute?.() } catch {}
    this.disposeRoute = null
  }

  isOwner(peer) {
    return peer?.principal?.kind === 'owner'
  }

  async handle(request, response, peer) {
    if (!this.isOwner(peer)) {
      sendJson(response, peer ? 403 : 401, {
        ok: false,
        error: { code: peer ? 'owner_required' : 'unauthenticated', message: 'Session Matrix Next API 仅 owner 可访问。' },
      })
      return
    }

    const url = new URL(request.url ?? '/', 'http://dsh.invalid')
    let path = url.pathname
    if (path === API_BASE) path = '/'
    else if (path.startsWith(API_BASE + '/')) path = path.slice(API_BASE.length)
    else {
      sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '未知接口。' } })
      return
    }

    try {
      if (request.method === 'GET' && path === '/bootstrap') {
        sendJson(response, 200, {
          ok: true,
          data: {
            state: this.store.snapshot(),
            ...(typeof this.store.dataVersionInfo === 'function' ? { dataVersion: this.store.dataVersionInfo() } : {}),
            version: this.version,
          },
        })
        return
      }
      if (request.method === 'POST' && path === '/goals') {
        const { state, goal } = await this.store.addGoal(await readJson(request))
        sendJson(response, 200, { ok: true, data: { state, goal } })
        return
      }
      if (request.method === 'POST' && path === '/tasks') {
        const { state, task } = await this.store.addTask(await readJson(request))
        sendJson(response, 200, { ok: true, data: { state, task } })
        return
      }
      if (request.method === 'POST' && path === '/tasks/status') {
        const { state, task } = await this.store.setTaskStatus(await readJson(request))
        sendJson(response, 200, { ok: true, data: { state, task } })
        return
      }
      if (path.startsWith('/core/')) {
        if (this.engine === null) {
          sendJson(response, 503, {
            ok: false,
            error: { code: 'core_unavailable', message: '核心引擎当前不可用。' },
          })
          return
        }
        if (request.method === 'GET' && path === '/core/bootstrap') {
          const view = url.searchParams.get('view')
          const itemLimit = url.searchParams.get('itemLimit')
          const itemCursor = url.searchParams.get('itemCursor')
          const focusItemId = url.searchParams.get('focusItemId')
          const projectId = projectIdParam(url)
          const hasQuery = view !== null || itemLimit !== null || itemCursor !== null || focusItemId !== null || projectId !== null
          const options = {}
          if (view !== null && view !== '') options.view = view
          if (itemLimit !== null && itemLimit !== '') options.itemLimit = itemLimit
          if (itemCursor !== null && itemCursor !== '') options.itemCursor = itemCursor
          if (focusItemId !== null && focusItemId !== '') options.focusItemId = focusItemId
          if (projectId !== null) options.projectId = projectId
          const data = hasQuery
            ? await this.engine.bootstrap(options)
            : await this.engine.bootstrap()
          sendJson(response, 200, { ok: true, data: { ...data, version: this.version } })
          return
        }
        if (request.method === 'GET' && path === '/core/constraints-file') {
          if (typeof this.engine.constraintsFileSnapshot !== 'function') {
            sendJson(response, 503, {
              ok: false,
              error: { code: 'core_unavailable', message: '当前核心引擎不支持约束文件读取。' },
            })
            return
          }
          const projectId = projectIdParam(url)
          const includeBlock = url.searchParams.get('includeBlock') === '1'
          const refresh = url.searchParams.get('refresh') === '1'
          const options = { includeBlock, refresh }
          if (projectId !== null) options.projectId = projectId
          const data = await this.engine.constraintsFileSnapshot(options)
          sendJson(response, 200, { ok: true, data: { ...data, version: this.version } })
          return
        }
        if (request.method === 'GET' && path === '/core/workbench-all') {
          if (typeof this.engine.workbenchAll !== 'function') {
            sendJson(response, 503, {
              ok: false,
              error: { code: 'core_unavailable', message: '当前核心引擎不支持全部项目聚合。' },
            })
            return
          }
          const rawLimit = url.searchParams.get('inboxLimit')
          const rawItemLimit = url.searchParams.get('itemLimit')
          const itemCursor = url.searchParams.get('itemCursor')
          const itemScope = url.searchParams.get('itemScope')
          const options = {}
          if (rawLimit !== null && rawLimit !== '') options.inboxLimit = rawLimit
          if (rawItemLimit !== null && rawItemLimit !== '') options.itemLimit = rawItemLimit
          if (itemCursor !== null && itemCursor !== '') options.itemCursor = itemCursor
          if (itemScope !== null && itemScope !== '') options.itemScope = itemScope
          const data = await this.engine.workbenchAll(
            options,
          )
          sendJson(response, 200, { ok: true, data: { ...data, version: this.version } })
          return
        }
        if (request.method === 'GET' && path === '/core/sessions') {
          sendJson(response, 200, { ok: true, data: await this.engine.listSessions() })
          return
        }
        if (request.method === 'GET' && path === '/core/session-work') {
          const sessionId = url.searchParams.get('sessionId') ?? ''
          const projectId = projectIdParam(url)
          const data = projectId === null
            ? await this.engine.sessionWork(sessionId)
            : await this.engine.sessionWork(sessionId, projectId)
          sendJson(response, 200, { ok: true, data })
          return
        }
        if (request.method === 'GET' && path === '/core/diagnostics') {
          const itemId = url.searchParams.get('itemId')
          const rawLimit = url.searchParams.get('limit')
          const includeOptions = url.searchParams.get('includeOptions') === '1'
          const projectId = projectIdParam(url)
          const options = {
            itemId: itemId === null || itemId === '' ? null : itemId,
            limit: rawLimit === null || rawLimit === '' ? undefined : Number(rawLimit),
            ...(includeOptions ? { includeOptions: true } : {}),
          }
          if (projectId !== null) options.projectId = projectId
          const data = await this.engine.diagnostics(options)
          sendJson(response, 200, { ok: true, data })
          return
        }
        if (request.method === 'POST' && path === '/core/commands') {
          const command = await readJson(request)
          const projectId = projectIdParam(url)
          const data = projectId === null
            ? await this.engine.submitCommand(command)
            : await this.engine.submitCommand(command, projectId)
          sendJson(response, 200, { ok: true, data })
          return
        }
      }
      if (path === '/projects' || path.startsWith('/projects/')) {
        if (this.engine === null) {
          sendJson(response, 503, {
            ok: false,
            error: { code: 'core_unavailable', message: '核心引擎当前不可用。' },
          })
          return
        }
        if (path === '/projects') {
          if (request.method === 'GET' && typeof this.engine.listProjects === 'function') {
            sendJson(response, 200, { ok: true, data: await this.engine.listProjects() })
            return
          }
          if (request.method === 'POST' && typeof this.engine.createProject === 'function') {
            sendJson(response, 200, { ok: true, data: await this.engine.createProject(await readJson(request)) })
            return
          }
        } else {
          const match = /^\/projects\/([^/]+)$/.exec(path)
          if (match !== null) {
            const projectId = decodeURIComponent(match[1])
            if (request.method === 'PATCH' && typeof this.engine.renameProject === 'function') {
              sendJson(response, 200, {
                ok: true,
                data: await this.engine.renameProject(projectId, await readJson(request)),
              })
              return
            }
            if (request.method === 'DELETE' && typeof this.engine.deleteProject === 'function') {
              sendJson(response, 200, {
                ok: true,
                data: await this.engine.deleteProject(projectId),
              })
              return
            }
          }
        }
      }
      if (request.method === 'GET' && path === '/update') {
        const force = url.searchParams.get('force') === '1'
        sendJson(response, 200, { ok: true, data: await this.upgrader.status({ force }) })
        return
      }
      if (request.method === 'POST' && path === '/update/apply') {
        sendJson(response, 200, { ok: true, data: await this.upgrader.startUpdate() })
        return
      }
      sendJson(response, 404, { ok: false, error: { code: 'not_found', message: '未知接口。' } })
    } catch (error) {
      const detail = describeError(error)
      const status = statusFor(error)
      this.structuredLogger?.emit(status >= 500 ? 'error' : 'warn', 'http', 'api.error', {
        ...detail,
        method: request.method ?? null,
        path,
        status,
        correlationId: error?.details?.operationId ?? null,
      })
      sendJson(response, status, errorBody(error), errorHeaders(error))
    }
  }
}
