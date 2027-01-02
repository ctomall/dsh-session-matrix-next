import test from 'node:test'
import assert from 'node:assert/strict'
import { DshTableStorage, openDshTableStorage } from '../host/adapters/storage.js'
import { DshSessionAdapter } from '../host/adapters/sessions.js'
import { DshToolsAdapter } from '../host/adapters/tools.js'
import { DshTokenMeterAdapter } from '../host/adapters/token-meter.js'
import { CommitStore } from '../host/infra/commit-store.js'
import { ProjectActor } from '../host/application/actor.js'
import {
  FakeKvTable,
  FakeSessionAdapter,
  FakeToolsAdapter,
  FakeTokenMeterAdapter,
} from '../tests-support/fake-adapters.mjs'

test('DshTableStorage delegates to a DSH KV table and clones values', async () => {
  const table = new FakeKvTable()
  const storage = new DshTableStorage(table)
  const value = { projectId: 'project_1', nested: { count: 1 } }
  await storage.write('project/project_1', value)
  value.nested.count = 2

  const first = await storage.read('project/project_1')
  assert.deepEqual(first, { projectId: 'project_1', nested: { count: 1 } })
  first.nested.count = 9
  assert.deepEqual(await storage.read('project/project_1'), {
    projectId: 'project_1',
    nested: { count: 1 },
  })
  assert.equal(await storage.read('project/missing'), undefined)
  assert.equal(table.puts, 1)
})

test('openDshTableStorage opens a DSH domain/table and returns a commit storage port', async () => {
  const table = new FakeKvTable()
  let spec
  let closed = false
  const domain = {
    table(name) {
      assert.equal(name, 'projects')
      return table
    },
    async close() {
      closed = true
    },
  }
  const storageDomain = {
    async open(input) {
      spec = input
      return domain
    },
  }

  const opened = await openDshTableStorage(storageDomain, {
    domainName: 'matrix_core',
    version: 1,
    tableName: 'projects',
    layout: 'per-record',
  })
  assert.equal(spec.name, 'matrix_core')
  assert.equal(spec.version, 1)
  assert.equal(spec.layout, 'per-record')
  assert.ok(spec.tables.projects)
  assert.ok(spec.tables.projects.valueSchema)
  assert.ok(opened.storage instanceof DshTableStorage)

  await opened.storage.write('project/project_1', { revision: 1 })
  assert.deepEqual(await opened.storage.read('project/project_1'), { revision: 1 })
  await opened.close()
  assert.equal(closed, true)

  await assert.rejects(() => openDshTableStorage(storageDomain, {}), /domainName/)
})

test('ProjectActor commits and recovers through the DSH table storage adapter', async () => {
  const table = new FakeKvTable()
  const storage = new DshTableStorage(table)
  const projectId = 'project_1'
  const now = '2026-03-01T00:00:00.000Z'
  const store = new CommitStore({ storage, projectId, now: () => now })
  const actor = new ProjectActor({ store, clock: () => now })

  await actor.submit({
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    payload: { name: 'Project', rootPath: '/tmp/project' },
  })
  const objective = await actor.submit({
    type: 'objective.create',
    operationId: 'op_objective',
    expectedRevision: 1,
    payload: { title: 'Goal', brief: '', risk: 'low' },
  })
  assert.equal(objective.revision, 2)

  const stored = table.get('project/' + projectId)
  assert.equal(stored.snapshot.project.id, projectId)
  assert.equal(stored.commitSeq, 2)
  assert.equal(stored.operations.some(operation => operation.operationId === 'op_objective'), true)

  const reopenedStore = new CommitStore({
    storage: new DshTableStorage(table),
    projectId,
    now: () => now,
  })
  const recovered = await reopenedStore.open()
  assert.equal(recovered.commitSeq, 2)
  assert.equal(recovered.snapshot.objectives[objective.data.objectiveId].title, 'Goal')
})

test('DshSessionAdapter maps DSH sessionController requests and signals', async () => {
  const calls = { create: [], rename: [], prompt: [], resumeQueue: [], state: [], wait: [], cancel: [], list: [], events: [] }
  const controller = {
    async create(request) {
      calls.create.push(request)
      return { sessionId: 'session_1', ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}) }
    },
    async rename(request) {
      calls.rename.push(request)
      return { title: request.title, seq: 2 }
    },
    async prompt(request, signal) {
      calls.prompt.push({ request, signal })
      return { accepted: true }
    },
    async resumeQueue(request) {
      calls.resumeQueue.push(request)
      return { accepted: true }
    },
    async state(request, signal) {
      calls.state.push({ request, signal })
      return { cursor: 1, active: true, running: false, queue: null, pendingInput: [] }
    },
    async wait(request, signal) {
      calls.wait.push({ request, signal })
      return { reason: 'idle', state: { cursor: 1, active: true, running: false, queue: null, pendingInput: [] }, output: { records: [], truncated: false } }
    },
    async cancel(request) {
      calls.cancel.push(request)
      return { accepted: true }
    },
    async list(request, signal) {
      calls.list.push({ request, signal })
      return { items: [] }
    },
    async events(request, signal) {
      calls.events.push({ request, signal })
      return {
        cursor: 1,
        records: [{
          type: 'event',
          event: {
            type: 'agent/inbox/spliced',
            seq: 1,
            data: { inserted: [{ id: 'message_1', source: { kind: 'user', rpcId: 'req_history' } }] },
          },
        }],
        hasMore: false,
      }
    },
  }
  const adapter = new DshSessionAdapter(controller)
  const abort = new AbortController()

  const created = await adapter.createSession({
    cwd: '/tmp/project',
    workspaceId: 'workspace_1',
    sessionId: undefined,
    agentPreset: 'standard',
    ignored: 'not-forwarded',
  })
  assert.deepEqual(created, { sessionId: 'session_1', agentPreset: 'standard' })
  assert.deepEqual(calls.create[0], {
    cwd: '/tmp/project',
    workspaceId: 'workspace_1',
    agentPreset: 'standard',
  })
  const renamed = await adapter.renameSession('session_1', 'Policy Reviewer')
  assert.deepEqual(renamed, { title: 'Policy Reviewer', seq: 2 })
  assert.deepEqual(calls.rename, [{ sessionId: 'session_1', title: 'Policy Reviewer' }])

  const prompt = await adapter.promptText({
    sessionId: 'session_1',
    text: '请处理这个工作项',
    mode: 'steer',
    requestId: 'req_1',
    clientTimeZone: 'Asia/Shanghai',
    signal: abort.signal,
  })
  assert.deepEqual(prompt, { accepted: true })
  assert.deepEqual(calls.prompt[0].request, {
    requestId: 'req_1',
    sessionId: 'session_1',
    mode: 'steer',
    content: [{ type: 'text', text: '请处理这个工作项' }],
    clientTimeZone: 'Asia/Shanghai',
  })
  assert.equal(calls.prompt[0].signal, abort.signal)

  await adapter.state('session_1')
  assert.deepEqual(calls.state[0].request, { sessionId: 'session_1' })
  assert.ok(calls.state[0].signal instanceof AbortSignal)

  const waited = await adapter.wait({
    sessionId: 'session_1',
    timeoutMs: 1000,
    afterSeq: 2,
    maxMessages: 5,
  })
  assert.equal(waited.reason, 'idle')
  assert.deepEqual(calls.wait[0].request, {
    sessionId: 'session_1',
    timeoutMs: 1000,
    afterSeq: 2,
    maxMessages: 5,
  })
  assert.ok(calls.wait[0].signal instanceof AbortSignal)

  await adapter.resumeQueue('session_1')
  await adapter.cancel('session_1')
  assert.deepEqual(calls.resumeQueue[0], { sessionId: 'session_1' })
  assert.deepEqual(calls.cancel[0], { sessionId: 'session_1' })

  const receipt = await adapter.findPromptReceipt({ sessionId: 'session_1', requestId: 'req_history' })
  assert.deepEqual(receipt, {
    found: true,
    messageId: 'message_1',
    seq: 1,
    eventType: 'agent/inbox/spliced',
  })
  assert.deepEqual(calls.events[0].request, {
    address: { kind: 'session', sessionId: 'session_1' },
    maxMessages: 200,
  })
  assert.ok(calls.events[0].signal instanceof AbortSignal)
  assert.equal(await adapter.findPromptReceipt({ sessionId: 'session_1', requestId: 'req_missing' }), null)

  const listed = await adapter.listSessions()
  assert.deepEqual(listed, { items: [] })
  assert.deepEqual(calls.list[0].request, {})
  assert.ok(calls.list[0].signal instanceof AbortSignal)

  await assert.rejects(
    () => adapter.promptText({ sessionId: 'session_1', text: 'x', mode: 'bad' }),
    /mode/,
  )
})

test('FakeSessionAdapter provides a controllable session port for tests', async () => {
  const fake = new FakeSessionAdapter()
  const created = await fake.createSession({ agentPreset: 'standard' })
  assert.match(created.sessionId, /^session_/)
  assert.equal(created.agentPreset, 'standard')

  await fake.promptText({ sessionId: created.sessionId, text: 'work', requestId: 'req_1' })
  assert.equal((await fake.state(created.sessionId)).running, true)
  assert.equal((await fake.wait({ sessionId: created.sessionId })).reason, 'timeout')

  fake.finishTurn(created.sessionId)
  const idle = await fake.wait({ sessionId: created.sessionId })
  assert.equal(idle.reason, 'idle')

  fake.setState(created.sessionId, { pendingInput: ['approval'] })
  assert.equal((await fake.wait({ sessionId: created.sessionId })).reason, 'input-required')
  await fake.cancel(created.sessionId)
  assert.equal((await fake.state(created.sessionId)).running, false)
  assert.equal((await fake.listSessions()).items.length, 1)
  assert.equal(fake.calls.some(call => call.method === 'promptText'), true)
})

test('DshSessionAdapter reconciles user/message receipts across history pages', async () => {
  const calls = []
  const noop = async () => ({})
  const controller = {
    create: noop,
    prompt: noop,
    resumeQueue: noop,
    state: noop,
    wait: noop,
    cancel: noop,
    list: noop,
    async events(request) {
      calls.push(request)
      if (request.beforeSeq === undefined) {
        return {
          cursor: 10,
          records: [
            { type: 'event', event: { type: 'turn/start', seq: 7, data: { turn: 1 } } },
            { type: 'event', event: { type: 'turn/end', seq: 5, data: { turn: 1 } } },
          ],
          hasMore: true,
        }
      }
      return {
        cursor: 10,
        records: [{
          type: 'event',
          event: {
            type: 'user/message',
            seq: 3,
            data: {
              id: 'message_older',
              role: 'user',
              content: [{ type: 'text', text: 'older work order' }],
              source: { kind: 'user', rpcId: 'req_older' },
            },
          },
        }],
        hasMore: false,
      }
    },
  }
  const adapter = new DshSessionAdapter(controller)
  const receipt = await adapter.findPromptReceipt({
    sessionId: 'session_1',
    requestId: 'req_older',
    maxMessages: 50,
    maxPages: 2,
  })
  assert.deepEqual(receipt, {
    found: true,
    messageId: 'message_older',
    seq: 3,
    eventType: 'user/message',
  })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].beforeSeq, undefined)
  assert.equal(calls[1].beforeSeq, 5)
  assert.equal(calls[0].address.kind, 'session')
  assert.equal(calls[0].address.sessionId, 'session_1')
})

test('DshToolsAdapter delegates scoped tools service methods and disposers', () => {
  const calls = []
  const tools = {
    register(tool) {
      calls.push(['register', tool])
      return () => calls.push(['dispose-register'])
    },
    restrict(filter) {
      calls.push(['restrict', filter])
      return () => calls.push(['dispose-restrict'])
    },
    guard(guard) {
      calls.push(['guard', guard])
      return () => calls.push(['dispose-guard'])
    },
  }
  const adapter = new DshToolsAdapter(tools)
  const tool = { name: 'matrix_test' }
  const filter = { deny: ['matrix_test'] }
  const guard = () => undefined

  const disposeRegister = adapter.register(tool)
  const disposeRestrict = adapter.restrict(filter)
  const disposeGuard = adapter.guard(guard)
  disposeRegister()
  disposeRestrict()
  disposeGuard()

  assert.deepEqual(calls.map(entry => entry[0]), [
    'register',
    'restrict',
    'guard',
    'dispose-register',
    'dispose-restrict',
    'dispose-guard',
  ])
  assert.equal(calls[0][1], tool)
  assert.equal(calls[1][1], filter)
  assert.equal(calls[2][1], guard)
})

test('FakeToolsAdapter tracks and disposes registrations, restrictions and guards', () => {
  const fake = new FakeToolsAdapter()
  const tool = { name: 'matrix_test' }
  const filter = { deny: ['x'] }
  const guard = () => undefined

  const disposeRegister = fake.register(tool)
  assert.equal(fake.registered.get('matrix_test'), tool)
  disposeRegister()
  assert.equal(fake.registered.has('matrix_test'), false)

  const disposeRestrict = fake.restrict(filter)
  assert.deepEqual(fake.restrictions, [filter])
  disposeRestrict()
  assert.deepEqual(fake.restrictions, [])

  const disposeGuard = fake.guard(guard)
  assert.deepEqual(fake.guards, [guard])
  disposeGuard()
  assert.deepEqual(fake.guards, [])
})

test('token meter adapters expose pressure without inventing absent fields', () => {
  const session = { id: 'session_1' }
  const calls = []
  const meter = {
    contextPressure(input) {
      calls.push(input)
      return { pressureTokens: 128000, contextWindow: 256000 }
    },
  }
  const adapter = new DshTokenMeterAdapter(meter)
  assert.deepEqual(adapter.contextPressure(session), {
    pressureTokens: 128000,
    contextWindow: 256000,
  })
  assert.equal(calls[0], session)

  const fake = new FakeTokenMeterAdapter({ pressureTokens: 900, contextWindow: 1000 })
  assert.deepEqual(fake.contextPressure(session), { pressureTokens: 900, contextWindow: 1000 })
  const empty = new FakeTokenMeterAdapter()
  assert.deepEqual(empty.contextPressure(session), {})
})

test('DshSessionAdapter reads passive projections and tolerates a controller without them', async () => {
  const makeController = (extra = {}) => ({
    async create() { return { sessionId: 'session_1' } },
    async prompt() { return { accepted: true } },
    async resumeQueue() { return { accepted: true } },
    async state() { return { cursor: 0, active: true, running: false, queue: null, pendingInput: [] } },
    async wait() { return { reason: 'idle', state: {}, output: { records: [], truncated: false } } },
    async cancel() { return { accepted: true } },
    async list() { return { items: [] } },
    async events() { return { cursor: 0, records: [], hasMore: false } },
    ...extra,
  })
  const calls = []
  const controller = makeController({
    async projections(request, signal) {
      calls.push({ request, signal })
      return { kind: 'sequenced', values: { tokenUsage: { totals: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 } } } }
    },
  })
  const adapter = new DshSessionAdapter(controller)
  const abort = new AbortController()
  const projection = await adapter.projections({ sessionId: 'session_1', signal: abort.signal })
  assert.equal(projection.kind, 'sequenced')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].request, { sessionId: 'session_1' })
  assert.equal(calls[0].signal, abort.signal)

  const older = new DshSessionAdapter(makeController())
  assert.equal(await older.projections({ sessionId: 'session_1' }), null)
  await assert.rejects(
    () => older.renameSession('session_1', 'Still titled'),
    error => error.code === 'session_title_unavailable',
  )
})

test('DshSessionAdapter archives sessions through the optional workspace service', async () => {
  const noop = async () => ({})
  const controller = {
    create: noop,
    prompt: noop,
    resumeQueue: noop,
    state: noop,
    wait: noop,
    cancel: noop,
    list: noop,
    events: noop,
  }
  const calls = []
  const registry = {
    archivedSessionIds: ['session_archived'],
    async archiveSession(sessionId, options) {
      calls.push({ sessionId, options })
      if (sessionId === 'session_missing') {
        const error = new Error('missing session')
        error.name = 'WorkspaceUnknownSessionError'
        throw error
      }
    },
  }
  const adapter = new DshSessionAdapter(controller, { workspaceRegistry: registry })
  assert.deepEqual(await adapter.archivedSessionIds(), ['session_archived'])
  const archived = await adapter.archiveSession('session_1', { stopActivity: true })
  assert.deepEqual(archived, { archived: true, via: 'workspaceRegistry' })
  assert.deepEqual(calls[0], { sessionId: 'session_1', options: { stopActivity: true } })
  await assert.rejects(
    () => adapter.archiveSession('session_missing'),
    error => error.code === 'session_not_found',
  )
  const bare = new DshSessionAdapter(controller)
  assert.deepEqual(await bare.archivedSessionIds(), [])
  await assert.rejects(
    () => bare.archiveSession('session_1'),
    error => error.code === 'session_archive_unavailable',
  )
})

test('DshSessionAdapter resolves or creates workspaces and migrates only unowned sessions', async () => {
  const noop = async () => ({})
  const controller = {
    create: noop,
    prompt: noop,
    resumeQueue: noop,
    state: noop,
    wait: noop,
    cancel: noop,
    list: noop,
    events: noop,
  }
  const workspaces = new Map()
  const createCalls = []
  const attachCalls = []
  const registry = {
    async resolveByPath(path) {
      return workspaces.get(path)
    },
    async create(path, title) {
      createCalls.push({ path, title })
      const sessionIds = []
      const workspace = {
        id: 'workspace_' + (workspaces.size + 1),
        title: title ?? null,
        sessionIds,
        async attachSession(sessionId) {
          if (sessionId === 'session_missing') {
            const error = new Error('missing session')
            error.name = 'WorkspaceUnknownSessionError'
            throw error
          }
          attachCalls.push({ workspaceId: workspace.id, sessionId })
          if (!sessionIds.includes(sessionId)) sessionIds.push(sessionId)
        },
      }
      workspaces.set(path, workspace)
      return workspace
    },
    resolveBySession(sessionId) {
      return [...workspaces.values()].find(workspace => workspace.sessionIds.includes(sessionId))
    },
  }
  const adapter = new DshSessionAdapter(controller, { workspaceRegistry: registry })

  const existing = await registry.create('/tmp/existing', 'Existing')
  createCalls.length = 0
  assert.equal((await adapter.ensureWorkspace('/tmp/existing', 'Ignored')).id, existing.id)
  assert.equal(createCalls.length, 0)

  const projectWorkspace = await adapter.ensureWorkspace('/tmp/project', ' Project ')
  assert.equal(projectWorkspace.id, 'workspace_2')
  assert.deepEqual(createCalls, [{ path: '/tmp/project', title: 'Project' }])

  const other = await registry.create('/tmp/other', 'Other')
  other.sessionIds.push('session_owned')
  const summary = await adapter.reconcileSessionWorkspaces({
    rootPath: '/tmp/project',
    title: 'Project',
    sessionIds: ['session_a', 'session_owned', 'session_a', 'session_missing', ''],
  })
  assert.equal(summary.available, true)
  assert.equal(summary.workspaceId, projectWorkspace.id)
  assert.deepEqual(summary.alreadyAccounted, ['session_owned'])
  assert.deepEqual(summary.attached, ['session_a'])
  assert.deepEqual(
    summary.failed.map(item => [item.sessionId, item.code]),
    [['session_missing', 'WorkspaceUnknownSessionError']],
  )
  assert.deepEqual(projectWorkspace.sessionIds, ['session_a'])
  assert.deepEqual(other.sessionIds, ['session_owned'])
  assert.deepEqual(attachCalls, [{ workspaceId: 'workspace_2', sessionId: 'session_a' }])

  const createCount = createCalls.length
  const alreadyOwned = await adapter.reconcileSessionWorkspaces({
    rootPath: '/tmp/project',
    title: 'Project',
    sessionIds: ['session_a', 'session_owned'],
  })
  assert.equal(alreadyOwned.workspaceId, null)
  assert.equal(createCalls.length, createCount)

  const bare = new DshSessionAdapter(controller)
  assert.equal(await bare.ensureWorkspace('/tmp/project', 'Project'), null)
  assert.deepEqual(
    await bare.reconcileSessionWorkspaces({ rootPath: '/tmp/project', sessionIds: ['session_a'] }),
    { available: false, workspaceId: null, attached: [], alreadyAccounted: [], failed: [] },
  )
})
