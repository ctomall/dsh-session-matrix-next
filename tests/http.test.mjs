import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { MatrixNextHttp, API_BASE } from '../host/http.js'
import { PluginError } from '../host/state.js'

class MockResponse {
  constructor() {
    this.status = 0
    this.headers = {}
    this.body = ''
    this.writableEnded = false
  }

  writeHead(status, headers) {
    this.status = status
    this.headers = headers
  }

  end(chunk = '') {
    this.body += String(chunk)
    this.writableEnded = true
  }

  json() {
    return JSON.parse(this.body)
  }
}

function getRequest(path) {
  return { method: 'GET', url: API_BASE + path }
}

function postRequest(path, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))])
  request.method = 'POST'
  request.url = API_BASE + path
  return request
}

function patchRequest(path, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))])
  request.method = 'PATCH'
  request.url = API_BASE + path
  return request
}

function deleteRequest(path) {
  return { method: 'DELETE', url: API_BASE + path }
}

function createHttp(engine, overrides = {}) {
  return new MatrixNextHttp({
    webServer: null,
    store: { snapshot: () => ({ goals: [], tasks: [] }) },
    upgrader: null,
    logger: {},
    version: '0.1.1',
    engine,
    ...overrides,
  })
}

const owner = { principal: { kind: 'owner' } }

test('core routes expose owner-only bootstrap, sessions and commands', async () => {
  const commands = []
  const bootstrapCalls = []
  const engine = {
    async bootstrap(options) {
      bootstrapCalls.push(options ?? null)
      return {
        project: { id: 'project_1', name: '项目' },
        revision: 3,
        lastSeq: 8,
        snapshot: { project: { id: 'project_1', name: '项目' } },
        outbox: [],
        timers: [],
      }
    },
    async listSessions() {
      return { items: [{ sessionId: 'session_1', running: false }] }
    },
    async sessionWork(sessionId) {
      return { bound: false, sessionId, project: { id: 'project_1', name: '项目' } }
    },
    async diagnostics(options) {
      return { revision: 3, filter: options, timeline: [] }
    },
    async submitCommand(command) {
      commands.push(command)
      return { ok: true, operationId: command.operationId, revision: 4, data: {} }
    },
  }
  const http = createHttp(engine)

  const bootstrapResponse = new MockResponse()
  await http.handle(getRequest('/core/bootstrap'), bootstrapResponse, owner)
  assert.equal(bootstrapResponse.status, 200)
  assert.equal(bootstrapResponse.json().data.version, '0.1.1')
  assert.equal(bootstrapResponse.json().data.revision, 3)
  assert.equal(bootstrapCalls[0], null)

  const workbenchResponse = new MockResponse()
  await http.handle(getRequest('/core/bootstrap?view=workbench&itemLimit=50&itemCursor=cursor_1&focusItemId=wi_1'), workbenchResponse, owner)
  assert.equal(workbenchResponse.status, 200)
  assert.deepEqual(bootstrapCalls[1], { view: 'workbench', itemLimit: '50', itemCursor: 'cursor_1', focusItemId: 'wi_1' })

  const sessionsResponse = new MockResponse()
  await http.handle(getRequest('/core/sessions'), sessionsResponse, owner)
  assert.equal(sessionsResponse.status, 200)
  assert.equal(sessionsResponse.json().data.items[0].sessionId, 'session_1')

  const workResponse = new MockResponse()
  await http.handle(getRequest('/core/session-work?sessionId=session_1'), workResponse, owner)
  assert.equal(workResponse.status, 200)
  assert.equal(workResponse.json().data.bound, false)
  assert.equal(workResponse.json().data.sessionId, 'session_1')

  const diagnosticsResponse = new MockResponse()
  await http.handle(getRequest('/core/diagnostics?itemId=workItem_1&limit=20'), diagnosticsResponse, owner)
  assert.equal(diagnosticsResponse.status, 200)
  assert.deepEqual(diagnosticsResponse.json().data.filter, { itemId: 'workItem_1', limit: 20 })

  const diagnosticsAllResponse = new MockResponse()
  await http.handle(getRequest('/core/diagnostics'), diagnosticsAllResponse, owner)
  assert.deepEqual(diagnosticsAllResponse.json().data.filter, { itemId: null })

  const diagnosticsOptionsResponse = new MockResponse()
  await http.handle(getRequest('/core/diagnostics?includeOptions=1'), diagnosticsOptionsResponse, owner)
  assert.deepEqual(diagnosticsOptionsResponse.json().data.filter, { itemId: null, includeOptions: true })

  const command = {
    type: 'objective.create',
    operationId: 'op_1',
    expectedRevision: 3,
    payload: { title: 'Goal' },
  }
  const commandResponse = new MockResponse()
  await http.handle(postRequest('/core/commands', command), commandResponse, owner)
  assert.equal(commandResponse.status, 200)
  assert.equal(commandResponse.json().data.operationId, 'op_1')

  const maintenanceCommand = {
    type: 'retention.refresh',
    operationId: 'op_maintenance',
    expectedRevision: 3,
    payload: {},
  }
  const maintenanceResponse = new MockResponse()
  await http.handle(postRequest('/core/commands', maintenanceCommand), maintenanceResponse, owner)
  assert.equal(maintenanceResponse.status, 200)
  assert.deepEqual(commands, [command, maintenanceCommand])
})

test('core routes keep owner checks and preserve legacy bootstrap', async () => {
  const http = createHttp({
    async bootstrap() {
      return { project: null, revision: 0, lastSeq: 0, snapshot: {}, outbox: [], timers: [] }
    },
    async listSessions() {
      return { items: [] }
    },
    async submitCommand() {
      return { ok: true, data: {} }
    },
  })

  const anonymous = new MockResponse()
  await http.handle(getRequest('/core/bootstrap'), anonymous, null)
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.json().error.code, 'unauthenticated')

  const viewer = new MockResponse()
  await http.handle(getRequest('/core/sessions'), viewer, { principal: { kind: 'share-viewer' } })
  assert.equal(viewer.status, 403)
  assert.equal(viewer.json().error.code, 'owner_required')

  const viewerWork = new MockResponse()
  await http.handle(getRequest('/core/session-work?sessionId=session_1'), viewerWork, { principal: { kind: 'share-viewer' } })
  assert.equal(viewerWork.status, 403)
  assert.equal(viewerWork.json().error.code, 'owner_required')

  const viewerDiagnostics = new MockResponse()
  await http.handle(getRequest('/core/diagnostics'), viewerDiagnostics, { principal: { kind: 'share-viewer' } })
  assert.equal(viewerDiagnostics.status, 403)
  assert.equal(viewerDiagnostics.json().error.code, 'owner_required')

  const legacy = new MockResponse()
  await http.handle(getRequest('/bootstrap'), legacy, owner)
  assert.equal(legacy.status, 200)
  assert.deepEqual(legacy.json().data.state, { goals: [], tasks: [] })
  assert.equal(legacy.json().data.version, '0.1.1')
})

test('schema and read-only errors map to HTTP 409 without changing stored data', async () => {
  const http = createHttp({
    async submitCommand() {
      const error = new Error('数据由更高版本插件写入，当前处于只读模式。')
      error.code = 'schema_too_new'
      error.details = { storedVersion: 4, supportedVersion: 3, reason: 'schema_too_new' }
      throw error
    },
  }, {
    store: {
      snapshot: () => ({ goals: [], tasks: [] }),
      async addGoal() {
        throw new PluginError('schema_too_new', '目标与任务数据由更高版本插件写入，当前处于只读模式。', {
          storedVersion: 2,
          supportedVersion: 1,
        })
      },
    },
  })
  const command = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'objective.create',
    operationId: 'op_schema_new',
    expectedRevision: 1,
    payload: { title: 'Blocked' },
  }), command, owner)
  assert.equal(command.status, 409)
  assert.equal(command.json().error.code, 'schema_too_new')

  const legacy = new MockResponse()
  await http.handle(postRequest('/goals', { title: 'Blocked' }), legacy, owner)
  assert.equal(legacy.status, 409)
  assert.equal(legacy.json().error.code, 'schema_too_new')
})

test('project routes and projectId selection forward to the engine with owner checks', async () => {
  const calls = []
  const engine = {
    async listProjects() {
      return { projects: [{ id: 'project_default', name: '默认项目' }], defaultProjectId: 'project_default', maxProjects: 20 }
    },
    async createProject(input) {
      calls.push({ method: 'createProject', input })
      return { project: { id: 'project_new', name: input.name, rootPath: input.rootPath } }
    },
    async renameProject(projectId, input) {
      calls.push({ method: 'renameProject', projectId, input })
      return { project: { id: projectId, name: input.name }, projects: [] }
    },
    async deleteProject(projectId) {
      calls.push({ method: 'deleteProject', projectId })
      return { deleted: true, projectId, projects: [] }
    },
    async bootstrap(options) {
      calls.push({ method: 'bootstrap', options })
      return { project: { id: 'project_b', name: 'B' }, revision: 2, lastSeq: 2, snapshot: {}, outbox: [], timers: [] }
    },
    async workbenchAll(options) {
      calls.push({ method: 'workbenchAll', options })
      return { projects: [], inbox: [], totals: { projects: 0 } }
    },
    async sessionWork(sessionId, projectId) {
      calls.push({ method: 'sessionWork', sessionId, projectId })
      return { bound: false, project: { id: projectId ?? 'project_default', name: 'B' } }
    },
    async diagnostics(options) {
      calls.push({ method: 'diagnostics', options })
      return { revision: 2, filter: { itemId: null } }
    },
    async submitCommand(command, projectId) {
      calls.push({ method: 'submitCommand', command, projectId })
      return { ok: true, data: {}, revision: 3 }
    },
  }
  const http = createHttp(engine)
  const projects = new MockResponse()
  await http.handle(getRequest('/projects'), projects, owner)
  assert.equal(projects.status, 200)
  assert.equal(projects.json().data.projects[0].id, 'project_default')

  const create = new MockResponse()
  await http.handle(postRequest('/projects', { name: '新项目', rootPath: '/tmp/new' }), create, owner)
  assert.equal(create.status, 200)
  assert.equal(create.json().data.project.id, 'project_new')
  assert.deepEqual(calls[0], { method: 'createProject', input: { name: '新项目', rootPath: '/tmp/new' } })

  const bootstrap = new MockResponse()
  await http.handle(getRequest('/core/bootstrap?view=workbench&itemLimit=50&projectId=project_b'), bootstrap, owner)
  assert.equal(bootstrap.status, 200)
  assert.deepEqual(calls[1], {
    method: 'bootstrap',
    options: { view: 'workbench', itemLimit: '50', projectId: 'project_b' },
  })

  const sessionWork = new MockResponse()
  await http.handle(getRequest('/core/session-work?sessionId=session_1&projectId=project_b'), sessionWork, owner)
  assert.equal(sessionWork.status, 200)
  assert.deepEqual(calls[2], { method: 'sessionWork', sessionId: 'session_1', projectId: 'project_b' })

  const diagnostics = new MockResponse()
  await http.handle(getRequest('/core/diagnostics?limit=20&includeOptions=1&projectId=project_b'), diagnostics, owner)
  assert.equal(diagnostics.status, 200)
  assert.deepEqual(calls[3], {
    method: 'diagnostics',
    options: { itemId: null, limit: 20, includeOptions: true, projectId: 'project_b' },
  })

  const command = {
    type: 'objective.create',
    operationId: 'op_project_b',
    expectedRevision: 2,
    payload: { title: 'B goal' },
  }
  const commandResponse = new MockResponse()
  await http.handle(postRequest('/core/commands?projectId=project_b', command), commandResponse, owner)
  assert.equal(commandResponse.status, 200)
  assert.deepEqual(calls[4], { method: 'submitCommand', command, projectId: 'project_b' })

  const allProjects = new MockResponse()
  await http.handle(getRequest('/core/workbench-all?inboxLimit=5&projectId=project_b'), allProjects, owner)
  assert.equal(allProjects.status, 200)
  assert.deepEqual(calls[5], { method: 'workbenchAll', options: { inboxLimit: '5' } })

  const filteredProjects = new MockResponse()
  await http.handle(getRequest('/core/workbench-all?inboxLimit=5&itemLimit=10&itemScope=pending&itemCursor=cursor_1'), filteredProjects, owner)
  assert.equal(filteredProjects.status, 200)
  assert.deepEqual(calls.at(-1), {
    method: 'workbenchAll',
    options: {
      inboxLimit: '5',
      itemLimit: '10',
      itemScope: 'pending',
      itemCursor: 'cursor_1',
    },
  })

  const renamed = new MockResponse()
  await http.handle(patchRequest('/projects/project_new', { name: '改名项目' }), renamed, owner)
  assert.equal(renamed.status, 200)
  assert.equal(renamed.json().data.project.name, '改名项目')
  assert.deepEqual(calls.at(-1), {
    method: 'renameProject',
    projectId: 'project_new',
    input: { name: '改名项目' },
  })

  const deleted = new MockResponse()
  await http.handle(deleteRequest('/projects/project_new'), deleted, owner)
  assert.equal(deleted.status, 200)
  assert.equal(deleted.json().data.deleted, true)
  assert.deepEqual(calls.at(-1), { method: 'deleteProject', projectId: 'project_new' })

  const anonymous = new MockResponse()
  await http.handle(getRequest('/projects'), anonymous, null)
  assert.equal(anonymous.status, 401)
})

test('project lifecycle errors map to HTTP 404/409/400', async () => {
  const http = createHttp({
    async renameProject(projectId) {
      const error = new Error('in use')
      error.code = projectId === 'missing' ? 'project_not_found' : 'project_in_use'
      error.details = { projectId, reason: 'active_runs', runIds: ['run_1'] }
      throw error
    },
    async deleteProject(projectId) {
      const error = new Error('forbidden')
      if (projectId === 'default') error.code = 'project_delete_forbidden'
      else if (projectId === 'dirdenied') error.code = 'project_directory_failed'
      else error.code = 'read_only'
      error.details = { projectId }
      throw error
    },
  })
  const missing = new MockResponse()
  await http.handle(patchRequest('/projects/missing', { name: 'x' }), missing, owner)
  assert.equal(missing.status, 404)
  assert.equal(missing.json().error.code, 'project_not_found')

  const inUse = new MockResponse()
  await http.handle(patchRequest('/projects/busy', { name: 'x' }), inUse, owner)
  assert.equal(inUse.status, 409)
  assert.equal(inUse.json().error.code, 'project_in_use')
  assert.equal(inUse.json().error.details.reason, 'active_runs')

  const forbidden = new MockResponse()
  await http.handle(deleteRequest('/projects/default'), forbidden, owner)
  assert.equal(forbidden.status, 409)
  assert.equal(forbidden.json().error.code, 'project_delete_forbidden')

  const readOnly = new MockResponse()
  await http.handle(deleteRequest('/projects/locked'), readOnly, owner)
  assert.equal(readOnly.status, 409)
  assert.equal(readOnly.json().error.code, 'read_only')

  const directory = new MockResponse()
  await http.handle(deleteRequest('/projects/dirdenied'), directory, owner)
  assert.equal(directory.status, 400)
  assert.equal(directory.json().error.code, 'project_directory_failed')
})

test('multi-project error codes map to HTTP 404/409/400', async () => {
  const http = createHttp({
    async submitCommand(_command, projectId) {
      const error = new Error('mapped')
      if (projectId === 'missing') error.code = 'project_not_found'
      else if (projectId === 'other') error.code = 'session_bound_elsewhere'
      else error.code = 'project_limit'
      error.details = { projectId }
      throw error
    },
  })
  const missing = new MockResponse()
  await http.handle(postRequest('/core/commands?projectId=missing', {
    type: 'objective.create', operationId: 'op_1', expectedRevision: 1, payload: {},
  }), missing, owner)
  assert.equal(missing.status, 404)
  assert.equal(missing.json().error.code, 'project_not_found')

  const conflict = new MockResponse()
  await http.handle(postRequest('/core/commands?projectId=other', {
    type: 'seat.bind', operationId: 'op_2', expectedRevision: 1, payload: {},
  }), conflict, owner)
  assert.equal(conflict.status, 409)
  assert.equal(conflict.json().error.code, 'session_bound_elsewhere')

  const limit = new MockResponse()
  await http.handle(postRequest('/core/commands?projectId=limit', {
    type: 'objective.create', operationId: 'op_3', expectedRevision: 1, payload: {},
  }), limit, owner)
  assert.equal(limit.status, 400)
  assert.equal(limit.json().error.code, 'project_limit')
})

test('rate-limited commands map to HTTP 429 with Retry-After while reads remain available', async () => {
  const http = createHttp({
    async bootstrap() {
      return { project: { id: 'project_1', name: '项目' }, revision: 3, lastSeq: 8, snapshot: { project: { id: 'project_1', name: '项目' } }, outbox: [], timers: [] }
    },
    async submitCommand() {
      const error = new Error('项目命令提交过于频繁，请稍后重试。')
      error.code = 'rate_limited'
      error.details = { reason: 'command_rate', retryAfterMs: 1500, windowMs: 60000, max: 600 }
      throw error
    },
  })
  const limited = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'policy.update',
    operationId: 'op_rate_limited',
    expectedRevision: 3,
    payload: { review: { maxCycles: 1 } },
  }), limited, owner)
  assert.equal(limited.status, 429)
  assert.equal(limited.json().error.code, 'rate_limited')
  assert.equal(limited.headers['Retry-After'], '2')
  const read = new MockResponse()
  await http.handle(getRequest('/core/bootstrap'), read, owner)
  assert.equal(read.status, 200)
  assert.equal(read.json().data.revision, 3)
})

test('core error responses map command conflicts and unavailable engines', async () => {
  const http = createHttp({
    async bootstrap() {
      return {}
    },
    async listSessions() {
      return { items: [] }
    },
    async submitCommand() {
      const error = new Error('项目 revision 已变化。')
      error.code = 'stale_revision'
      error.details = { expectedRevision: 1, currentRevision: 2 }
      throw error
    },
  })
  const stale = new MockResponse()
  await http.handle(postRequest('/core/commands', { type: 'objective.create', operationId: 'op_2', expectedRevision: 1, payload: {} }), stale, owner)
  assert.equal(stale.status, 409)
  assert.equal(stale.json().error.code, 'stale_revision')
  assert.deepEqual(stale.json().error.details, { expectedRevision: 1, currentRevision: 2 })

  const withoutEngine = createHttp(undefined)
  const unavailable = new MockResponse()
  await withoutEngine.handle(getRequest('/core/bootstrap'), unavailable, owner)
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.json().error.code, 'core_unavailable')
})

test('core error responses map invalid plans to HTTP 400 with issues', async () => {
  const issues = [
    { path: 'items[0].title', code: 'required_field', message: '工作项标题不能为空。' },
    { path: 'items[1].dependencies[0]', code: 'unknown_dependency', message: '依赖不存在：missing' },
  ]
  const http = createHttp({
    async bootstrap() {
      return {}
    },
    async listSessions() {
      return { items: [] }
    },
    async submitCommand() {
      const error = new Error('计划校验失败（2 项）：工作项标题不能为空。')
      error.code = 'invalid_plan'
      error.details = { issues }
      throw error
    },
  })
  const response = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'plan.submit',
    operationId: 'op_plan_bad',
    expectedRevision: 4,
    payload: { objectiveId: 'objective_1', items: [{ key: 'api' }] },
  }), response, owner)
  assert.equal(response.status, 400)
  assert.equal(response.json().error.code, 'invalid_plan')
  assert.deepEqual(response.json().error.details.issues, issues)
})

test('core error responses map seat capacity and role errors', async () => {
  const http = createHttp({
    async bootstrap() {
      return {}
    },
    async listSessions() {
      return { items: [] }
    },
    async submitCommand(command) {
      const capacity = command.payload?.case === 'capacity'
      const error = new Error(capacity ? '席位容量已满。' : '角色不在项目角色目录中。')
      error.code = capacity ? 'capacity_exceeded' : 'role_not_found'
      throw error
    },
  })
  const capacity = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'workItem.assign',
    operationId: 'op_capacity',
    expectedRevision: 2,
    payload: { case: 'capacity' },
  }), capacity, owner)
  assert.equal(capacity.status, 409)
  assert.equal(capacity.json().error.code, 'capacity_exceeded')

  const role = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'seat.bind',
    operationId: 'op_role',
    expectedRevision: 2,
    payload: { case: 'role' },
  }), role, owner)
  assert.equal(role.status, 400)
  assert.equal(role.json().error.code, 'role_not_found')
})

test('dependency cycle conflicts map to HTTP 409 with a stable error code', async () => {
  const http = createHttp({
    async bootstrap() {
      return {}
    },
    async listSessions() {
      return { items: [] }
    },
    async submitCommand() {
      const error = new Error('依赖关系存在环：item_a → item_b → item_a')
      error.code = 'dependency_cycle'
      error.details = { cycle: ['item_a', 'item_b', 'item_a'] }
      throw error
    },
  })
  const response = new MockResponse()
  await http.handle(postRequest('/core/commands', {
    type: 'workItem.dependencies',
    operationId: 'op_dep_cycle',
    expectedRevision: 1,
    payload: { id: 'item_a', dependencies: ['item_b'] },
  }), response, owner)
  assert.equal(response.status, 409)
  assert.equal(response.json().error.code, 'dependency_cycle')
  assert.deepEqual(response.json().error.details.cycle, ['item_a', 'item_b', 'item_a'])
})
