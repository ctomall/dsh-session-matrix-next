import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreService } from '../host/core-service.js'
import { ProjectHub, SESSION_DIRECTORY_KEY } from '../host/application/project-hub.js'
import { migrationBackupKey, migrationRecordKey } from '../host/infra/data-migrations.js'
import { projectObservabilityKey } from '../host/application/metrics-persistence.js'
import { FakeKvTable, FakeSessionAdapter } from '../tests-support/fake-adapters.mjs'

const NOW = '2027-04-01T00:00:00.000Z'
let operationCounter = 0

class PersistentDomain {
  constructor() {
    this.units = new Map()
    this.opened = 0
  }

  async open(spec) {
    this.opened += 1
    let tables = this.units.get(spec.name)
    if (tables === undefined) {
      tables = new Map()
      this.units.set(spec.name, tables)
    }
    for (const tableName of Object.keys(spec.tables ?? {})) {
      if (!tables.has(tableName)) tables.set(tableName, new FakeKvTable())
    }
    return {
      name: spec.name,
      table(name) {
        const table = tables.get(name)
        if (table === undefined) throw new Error('table 不存在：' + name)
        return table
      },
      close: async () => {},
    }
  }

  table(domainName, tableName) {
    return this.units.get(domainName)?.get(tableName)
  }
}

class WorkspaceSessionAdapter extends FakeSessionAdapter {
  constructor() {
    super()
    this.workspaces = new Map()
    this.workspaceCreates = []
    this.attachRecords = []
    this.workspaceFailure = null
    this.reconcileEnabled = true
  }

  async ensureWorkspace(rootPath, title) {
    if (this.workspaceFailure !== null) throw this.workspaceFailure
    let workspace = this.workspaces.get(rootPath)
    if (workspace === undefined) {
      workspace = {
        id: 'workspace_' + (this.workspaces.size + 1),
        rootPath,
        title: title ?? null,
        sessionIds: [],
      }
      this.workspaces.set(rootPath, workspace)
      this.workspaceCreates.push({ rootPath, title: title ?? null })
    }
    return workspace
  }

  async createSession(request = {}) {
    const created = await super.createSession(request)
    if (typeof request.workspaceId === 'string') {
      const workspace = [...this.workspaces.values()].find(item => item.id === request.workspaceId)
      if (workspace === undefined) {
        const error = new Error('workspace not found: ' + request.workspaceId)
        error.code = 'workspace/not-found'
        throw error
      }
      if (!workspace.sessionIds.includes(created.sessionId)) {
        workspace.sessionIds.push(created.sessionId)
      }
    }
    return created
  }

  async reconcileSessionWorkspaces({ rootPath, title, sessionIds } = {}) {
    if (!this.reconcileEnabled) {
      return { available: false, workspaceId: null, attached: [], alreadyAccounted: [], failed: [] }
    }
    const unique = [...new Set(
      (Array.isArray(sessionIds) ? sessionIds : [])
        .filter(sessionId => typeof sessionId === 'string' && sessionId.length > 0),
    )]
    const ownerOf = sessionId => [...this.workspaces.values()]
      .find(workspace => workspace.sessionIds.includes(sessionId)) ?? null
    const alreadyAccounted = unique.filter(sessionId => ownerOf(sessionId) !== null)
    const unaccounted = unique.filter(sessionId => ownerOf(sessionId) === null)
    if (unaccounted.length === 0) {
      return { available: true, workspaceId: null, attached: [], alreadyAccounted, failed: [] }
    }
    const workspace = await this.ensureWorkspace(rootPath, title)
    const attached = []
    const failed = []
    for (const sessionId of unaccounted) {
      if (ownerOf(sessionId) !== null) {
        alreadyAccounted.push(sessionId)
        continue
      }
      if (!this.sessions.has(sessionId)) {
        failed.push({ sessionId, code: 'session_not_found' })
        continue
      }
      workspace.sessionIds.push(sessionId)
      attached.push(sessionId)
      this.attachRecords.push({ workspaceId: workspace.id, sessionId })
    }
    return { available: true, workspaceId: workspace.id, attached, alreadyAccounted, failed }
  }
}

function makeHub(domain, options = {}) {
  const sessions = new FakeSessionAdapter()
  const hub = new ProjectHub({
    storageDomain: domain,
    sessions,
    clock: () => NOW,
    structuredLogger: null,
    ...options,
  })
  return { hub, sessions }
}

async function command(hub, projectId, type, payload) {
  const boot = await hub.bootstrap({ projectId })
  const result = await hub.submitCommand({
    type,
    operationId: 'hub_op_' + (++operationCounter),
    expectedRevision: boot.revision,
    payload,
  }, projectId)
  return { result, boot }
}

async function createProjectFixture(hub, name, rootPath) {
  const created = await hub.createProject({ name, rootPath })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '目标 ' + name,
    brief: '',
    risk: 'low',
  })
  const objectiveId = objective.result.data.objectiveId
  const item = await command(hub, projectId, 'workItem.create', {
    objectiveId,
    title: '工作项 ' + name,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const itemId = item.result.data.workItemId
  const seat = await command(hub, projectId, 'seat.bind', {
    sessionId: 'session_' + name,
    label: '席位 ' + name,
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const seatId = seat.result.data.seatId
  const assigned = await command(hub, projectId, 'workItem.assign', { id: itemId, seatId })
  const runId = assigned.result.data.runId
  const runtime = hub.runtimes.get(projectId)
  for (const type of ['run.dispatching', 'run.delivered']) {
    await runtime.core.submitInternal({
      type,
      operationId: 'internal_' + (++operationCounter),
      payload: { runId },
    })
  }
  return { projectId, objectiveId, itemId, seatId, runId, sessionId: 'session_' + name }
}

async function createGatedProjectFixture(hub, name, rootPath) {
  const created = await hub.createProject({ name, rootPath })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', { assignment: { mode: 'auto' } })
  await command(hub, projectId, 'seat.bind', {
    sessionId: 'session_' + name,
    label: '席位 ' + name,
    roles: ['backend'],
    capacity: { maxRuns: 2 },
  })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '目标 ' + name,
    brief: '',
    risk: 'low',
  })
  const objectiveId = objective.result.data.objectiveId
  await command(hub, projectId, 'constraint.create', {
    constraint: {
      type: 'gate',
      title: '执行前确认 ' + name,
      description: '聚合测试需要一个人工门禁。',
      scope: { roles: ['backend'] },
      gateStage: 'execution',
    },
  })
  const item = await command(hub, projectId, 'workItem.create', {
    objectiveId,
    title: '门禁工作项 ' + name,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const itemId = item.result.data.workItemId
  const boot = await hub.bootstrap({ projectId })
  const exception = Object.values(boot.snapshot.exceptions).find(entry => (
    entry.state === 'open' && entry.workItemId === itemId
  ))
  assert.ok(exception, 'expected a gate exception for ' + name)
  return { projectId, objectiveId, itemId, exceptionId: exception.id, sessionId: 'session_' + name }
}

test('ProjectHub all-projects workbench aggregates counts and a bounded inbox with project tags', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const a = await createGatedProjectFixture(hub, '聚合A', '/tmp/aggregate-a')
  const b = await createGatedProjectFixture(hub, '聚合B', '/tmp/aggregate-b')

  const all = await hub.workbenchAll({})
  assert.equal(all.inboxLimit, 20)
  assert.equal(all.projects.length, 3)
  assert.equal(all.totals.projects, 3)
  assert.equal(all.totals.openExceptions, 2)
  assert.equal(all.totals.inboxReturned, 2)
  assert.equal(all.totals.inboxTruncated, false)
  assert.equal(all.totals.stateCounts.waiting_human, 2)
  assert.equal(all.totals.workItems, 2)
  assert.equal(all.inbox.length, 2)
  assert.deepEqual(new Set(all.inbox.map(row => row.projectId)), new Set([a.projectId, b.projectId]))
  assert.deepEqual(new Set(all.inbox.map(row => row.projectName)), new Set(['聚合A', '聚合B']))
  for (const row of all.inbox) {
    assert.equal(row.state, 'open')
    assert.ok(row.workItem)
    assert.ok(row.workItem.title.includes('门禁工作项'))
    assert.equal(row.workItem.state, 'waiting_human')
    assert.ok(row.workItem.requiredRole === 'backend')
    assert.ok(Array.isArray(row.dependencies))
  }
  const projectA = all.projects.find(project => project.id === a.projectId)
  assert.equal(projectA.stateCounts.waiting_human, 1)
  assert.equal(projectA.openExceptions, 1)
  assert.equal(projectA.seats, 1)
  assert.equal(projectA.revision > 0, true)

  const limited = await hub.workbenchAll({ inboxLimit: '1' })
  assert.equal(limited.inboxLimit, 1)
  assert.equal(limited.inbox.length, 1)
  assert.equal(limited.totals.openExceptions, 2)
  assert.equal(limited.totals.inboxTruncated, true)
  await assert.rejects(
    () => hub.workbenchAll({ inboxLimit: 0 }),
    error => error?.code === 'invalid_command',
  )
})

test('ProjectHub all-projects workbench rejects non-object options', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  await assert.rejects(
    () => hub.workbenchAll(null),
    error => error?.code === 'invalid_command',
  )
})

test('ProjectHub auto-creates a missing-role seat only when session policy allows it', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  const created = await hub.createProject({ name: '自动席位项目', rootPath: '/tmp/auto-seat' })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', {
    assignment: { mode: 'auto' },
    sessions: { autoCreateSeats: true, agentPreset: 'standard' },
  })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '自动席位目标',
    brief: '',
    risk: 'low',
  })
  const item = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '自动分派工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const itemId = item.result.data.workItemId
  const boot = await hub.bootstrap({ projectId })
  const seats = Object.values(boot.snapshot.seats ?? {})
  assert.equal(seats.length, 1)
  assert.equal(seats[0].label, '自动 · backend')
  assert.deepEqual(seats[0].roles, ['backend'])
  assert.equal(boot.snapshot.workItems[itemId].state, 'assigned')
  assert.equal(boot.snapshot.workItems[itemId].assigneeSeatId, seats[0].id)
  assert.equal(sessions.calls.some(call => call.method === 'createSession'), true)
  assert.equal(
    sessions.calls.some(call => call.method === 'createSession' && call.request.agentPreset === 'standard'),
    true,
  )
  assert.equal(
    sessions.calls.some(call => call.method === 'renameSession'
      && call.sessionId === seats[0].sessionId
      && call.title === '自动 · backend'),
    true,
  )
  assert.equal(sessions.sessions.get(seats[0].sessionId).agentPreset, 'standard')
  assert.equal(sessions.sessions.get(seats[0].sessionId).title, '自动 · backend')
  const listedAuto = await hub.listSessions()
  assert.equal(
    listedAuto.items.find(session => session.sessionId === seats[0].sessionId)?.projections?.values?.title,
    '自动 · backend',
  )
  const binding = hub.sessionDirectory().bindings[seats[0].sessionId]
  assert.equal(binding.status, 'bound')
  assert.equal(binding.projectId, projectId)
  assert.equal(binding.seatId, seats[0].id)

  const off = await hub.createProject({ name: '自动席位关闭项目', rootPath: '/tmp/auto-seat-off' })
  const offObjective = await command(hub, off.project.id, 'objective.create', {
    title: '关闭自动席位目标',
    brief: '',
    risk: 'low',
  })
  await command(hub, off.project.id, 'workItem.create', {
    objectiveId: offObjective.result.data.objectiveId,
    title: '等待人工席位',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const offBoot = await hub.bootstrap({ projectId: off.project.id })
  assert.equal(Object.values(offBoot.snapshot.seats ?? {}).length, 0)
  assert.equal(Object.values(offBoot.snapshot.workItems).some(entry => entry.state === 'ready'), true)
})

test('ProjectHub rotates an idle seat onto a new DSH session and keeps audit history', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  const created = await hub.createProject({ name: '轮换项目', rootPath: '/tmp/rotating' })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '轮换目标',
    brief: '',
    risk: 'low',
  })
  const seatResult = await command(hub, projectId, 'seat.bind', {
    sessionId: 'session_old_rotate',
    label: '轮换席',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const seatId = seatResult.result.data.seatId
  const itemResult = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '待开始工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const itemId = itemResult.result.data.workItemId
  const boot = await hub.bootstrap({ projectId })
  const createdBefore = sessions.calls.filter(call => call.method === 'createSession').length
  const rotated = await hub.submitCommand({
    type: 'seat.rotate',
    operationId: 'rotate_idle_1',
    expectedRevision: boot.revision,
    payload: { seatId, reason: '交接测试' },
  }, projectId)
  assert.equal(rotated.data.previousSessionId, 'session_old_rotate')
  const after = await hub.bootstrap({ projectId })
  const seat = after.snapshot.seats[seatId]
  assert.notEqual(seat.sessionId, 'session_old_rotate')
  assert.equal(seat.bindingEpoch, 2)
  assert.equal(seat.sessionHistory.length, 1)
  assert.equal(seat.sessionHistory[0].sessionId, 'session_old_rotate')
  assert.equal(seat.sessionHistory[0].replacedBy, seat.sessionId)
  assert.equal(seat.sessionHistory[0].reason, '交接测试')
  assert.equal(seat.sessionHistory[0].handoff.pendingWorkItemIds.includes(itemId), true)
  assert.equal(seat.sessionHistory[0].handoff.constraintsVersion, after.snapshot.project.constraintsVersion)
  assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createdBefore + 1)
  const directory = hub.sessionDirectory().bindings
  assert.equal(directory.session_old_rotate, undefined)
  assert.equal(directory[seat.sessionId].seatId, seatId)
  assert.equal(directory[seat.sessionId].projectId, projectId)
  assert.equal(hub.boundSeatForSession('session_old_rotate'), null)
  assert.equal(hub.boundSeatForSession(seat.sessionId).id, seatId)

  const busy = await createProjectFixture(hub, '轮换忙项目', '/tmp/rotating-busy')
  const busyBoot = await hub.bootstrap({ projectId: busy.projectId })
  const callsBeforeBusy = sessions.calls.filter(call => call.method === 'createSession').length
  await assert.rejects(
    () => hub.submitCommand({
      type: 'seat.rotate',
      operationId: 'rotate_busy_1',
      expectedRevision: busyBoot.revision,
      payload: { seatId: busy.seatId },
    }, busy.projectId),
    error => error?.code === 'active_run_exists',
  )
  assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, callsBeforeBusy)
})

test('ProjectHub automatically rotates an idle perWorkItem seat before a different work item is dispatched', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  const created = await hub.createProject({ name: '自动轮换项目', rootPath: '/tmp/auto-rotate' })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', {
    assignment: { mode: 'auto' },
    sessions: {
      rotationMode: 'perWorkItem',
      allowReplacement: true,
      autoCreateSeats: false,
      contextHighWaterPercent: 75,
    },
  })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '自动轮换目标',
    brief: '',
    risk: 'low',
  })
  const seat = await command(hub, projectId, 'seat.bind', {
    sessionId: 'session_per_item_old',
    label: '按项轮换席',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const seatId = seat.result.data.seatId
  const first = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '第一个工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const firstId = first.result.data.workItemId
  let boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.workItems[firstId].state, 'assigned')
  assert.equal(boot.snapshot.seats[seatId].sessionWorkItemId, firstId)
  await command(hub, projectId, 'workItem.cancel', { id: firstId, reason: 'test boundary' })
  boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.seats[seatId].sessionId, 'session_per_item_old')
  const createdBefore = sessions.calls.filter(call => call.method === 'createSession').length
  const second = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '第二个工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  const secondId = second.result.data.workItemId
  boot = await hub.bootstrap({ projectId })
  const rotatedSeat = boot.snapshot.seats[seatId]
  assert.notEqual(rotatedSeat.sessionId, 'session_per_item_old')
  assert.equal(rotatedSeat.sessionHistory.length, 1)
  assert.equal(rotatedSeat.sessionHistory[0].reason, 'per_work_item')
  assert.equal(rotatedSeat.sessionHistory[0].sessionId, 'session_per_item_old')
  assert.equal(rotatedSeat.sessionWorkItemId, secondId)
  assert.equal(boot.snapshot.workItems[secondId].state, 'assigned')
  assert.equal(boot.snapshot.workItems[secondId].assigneeSeatId, seatId)
  assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createdBefore + 1)
  const directory = hub.sessionDirectory().bindings
  assert.equal(directory.session_per_item_old, undefined)
  assert.equal(directory[rotatedSeat.sessionId].seatId, seatId)
})

test('ProjectHub auto-rotates perPhase on explicit phase changes and context high-water idle seats', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const created = await hub.createProject({ name: '阶段轮换项目', rootPath: '/tmp/auto-phase' })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', {
    assignment: { mode: 'manual' },
    sessions: {
      rotationMode: 'perPhase',
      allowReplacement: true,
      autoCreateSeats: false,
      contextHighWaterPercent: 75,
    },
  })
  const objective = await command(hub, projectId, 'objective.create', {
    title: '阶段轮换目标',
    brief: '',
    risk: 'low',
  })
  const seat = await command(hub, projectId, 'seat.bind', {
    sessionId: 'session_phase_old',
    label: '按阶段轮换席',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })
  const seatId = seat.result.data.seatId
  const design = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '阶段设计工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    phase: 'design',
    risk: 'low',
    requiresApproval: false,
  })
  const designId = design.result.data.workItemId
  await command(hub, projectId, 'workItem.assign', { id: designId, seatId })
  let boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.seats[seatId].sessionId, 'session_phase_old')
  assert.equal(boot.snapshot.seats[seatId].sessionPhase, 'design')
  await command(hub, projectId, 'workItem.cancel', { id: designId, reason: 'phase boundary' })
  boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.seats[seatId].sessionId, 'session_phase_old')

  const implement = await command(hub, projectId, 'workItem.create', {
    objectiveId: objective.result.data.objectiveId,
    title: '阶段实现工作项',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    phase: 'implement',
    risk: 'low',
    requiresApproval: false,
  })
  const implementId = implement.result.data.workItemId
  boot = await hub.bootstrap({ projectId })
  const phaseSeat = boot.snapshot.seats[seatId]
  assert.notEqual(phaseSeat.sessionId, 'session_phase_old')
  assert.equal(phaseSeat.sessionHistory[0].reason, 'per_phase')
  assert.equal(phaseSeat.sessionWorkItemId, null)
  assert.equal(phaseSeat.sessionPhase, null)
  await command(hub, projectId, 'workItem.assign', { id: implementId, seatId })
  boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.seats[seatId].sessionPhase, 'implement')
  await command(hub, projectId, 'workItem.cancel', { id: implementId, reason: 'phase boundary' })

  await command(hub, projectId, 'policy.update', {
    sessions: { rotationMode: 'perWorkItem' },
  })
  const runtime = hub.runtimes.get(projectId)
  boot = await hub.bootstrap({ projectId })
  const sample = await runtime.core.submitBudget({
    type: 'budget.sample',
    operationId: 'phase_context_sample_1',
    expectedRevision: boot.revision,
    payload: { samples: [{ seatId, pressureTokens: 76, contextWindow: 100 }] },
  })
  assert.equal(sample.ok, true)
  boot = await hub.bootstrap({ projectId })
  assert.equal(boot.snapshot.project.schedule, 'running')
  const rotated = await hub.rotateAutomaticSeats(projectId)
  assert.equal(rotated.length, 1)
  assert.equal(rotated[0].reason, 'context_high_water')
  boot = await hub.bootstrap({ projectId })
  const highWaterSeat = boot.snapshot.seats[seatId]
  assert.equal(highWaterSeat.sessionHistory.length, 2)
  assert.equal(highWaterSeat.sessionHistory[1].reason, 'context_high_water')
  assert.equal(highWaterSeat.sessionWorkItemId, null)
  assert.equal(highWaterSeat.sessionPhase, null)
  assert.equal(boot.budget.usage.seats[seatId].pressureTokens, 0)
})

test('ProjectHub creates projects with independent aggregates, revisions and workers state', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  let listed = await hub.listProjects()
  assert.equal(listed.projects.length, 1)
  assert.equal(listed.projects[0].id, 'project_default')
  assert.equal(listed.projects[0].schedule, 'running')

  const a = await createProjectFixture(hub, '项目A', '/tmp/a')
  const b = await createProjectFixture(hub, '项目B', '/tmp/b')
  listed = await hub.listProjects()
  assert.equal(listed.projects.length, 3)
  assert.equal(listed.projects.some(project => project.id === a.projectId && project.workItemCount === 1), true)
  assert.equal(listed.projects.some(project => project.id === b.projectId && project.workItemCount === 1), true)

  await command(hub, a.projectId, 'project.pause', { reason: 'only A' })
  await command(hub, a.projectId, 'policy.update', { review: { maxCycles: 4 } })
  const bootA = await hub.bootstrap({ projectId: a.projectId })
  const bootB = await hub.bootstrap({ projectId: b.projectId })
  const bootDefault = await hub.bootstrap()
  assert.equal(bootA.snapshot.project.schedule, 'paused')
  assert.equal(bootA.snapshot.policy.review.maxCycles, 4)
  assert.equal(bootB.snapshot.project.schedule, 'running')
  assert.equal(bootB.snapshot.policy.review.maxCycles, 2)
  assert.equal(bootDefault.snapshot.project.schedule, 'running')
  assert.equal(Object.keys(bootA.snapshot.objectives).length, 1)
  assert.equal(Object.keys(bootB.snapshot.objectives).length, 1)
  assert.equal(Object.keys(bootA.snapshot.workItems).length, 1)
  assert.equal(Object.keys(bootB.snapshot.workItems).length, 1)
  assert.notEqual(Object.keys(bootA.snapshot.objectives)[0], Object.keys(bootB.snapshot.objectives)[0])

  await assert.rejects(
    () => hub.bootstrap({ projectId: 'project_missing' }),
    error => error.code === 'project_not_found',
  )
  await assert.rejects(
    () => hub.submitCommand({
      type: 'project.resume',
      operationId: 'missing_project_op',
      expectedRevision: 1,
      payload: {},
    }, 'project_missing'),
    error => error.code === 'project_not_found',
  )
  await hub.close()
})

test('concurrent commands in two projects do not block or mutate each other', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const a = await hub.createProject({ name: '并发 A', rootPath: '/tmp/a' })
  const b = await hub.createProject({ name: '并发 B', rootPath: '/tmp/b' })
  const projectA = a.project.id
  const projectB = b.project.id
  const baseA = (await hub.bootstrap({ projectId: projectA })).revision
  const baseB = (await hub.bootstrap({ projectId: projectB })).revision
  const commandsA = []
  const commandsB = []
  for (let index = 0; index < 20; index += 1) {
    commandsA.push(hub.submitCommand({
      type: 'objective.create',
      operationId: 'concurrent_a_' + index,
      expectedRevision: baseA + index,
      payload: { title: 'A-' + index, brief: '', risk: 'low' },
    }, projectA))
    commandsB.push(hub.submitCommand({
      type: 'objective.create',
      operationId: 'concurrent_b_' + index,
      expectedRevision: baseB + index,
      payload: { title: 'B-' + index, brief: '', risk: 'low' },
    }, projectB))
  }
  const resultsA = await Promise.all(commandsA)
  const resultsB = await Promise.all(commandsB)
  assert.equal(resultsA.every(result => result.ok === true), true)
  assert.equal(resultsB.every(result => result.ok === true), true)
  const bootA = await hub.bootstrap({ projectId: projectA })
  const bootB = await hub.bootstrap({ projectId: projectB })
  assert.equal(bootA.revision, baseA + 20)
  assert.equal(bootB.revision, baseB + 20)
  assert.equal(Object.values(bootA.snapshot.objectives).filter(item => item.title.startsWith('A-')).length, 20)
  assert.equal(Object.values(bootA.snapshot.objectives).filter(item => item.title.startsWith('B-')).length, 0)
  assert.equal(Object.values(bootB.snapshot.objectives).filter(item => item.title.startsWith('B-')).length, 20)
  assert.equal(Object.values(bootB.snapshot.objectives).filter(item => item.title.startsWith('A-')).length, 0)
  assert.equal(bootA.lastSeq, baseA + 20)
  assert.equal(bootB.lastSeq, baseB + 20)
  await hub.close()
})

test('session bindings are unique across projects, including concurrent bind attempts', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const a = await hub.createProject({ name: '绑定 A', rootPath: '/tmp/a' })
  const b = await hub.createProject({ name: '绑定 B', rootPath: '/tmp/b' })
  const projectA = a.project.id
  const projectB = b.project.id
  const baseA = await hub.bootstrap({ projectId: projectA })
  const baseB = await hub.bootstrap({ projectId: projectB })
  const [first, second] = await Promise.allSettled([
    hub.submitCommand({
      type: 'seat.bind',
      operationId: 'bind_same_session_a',
      expectedRevision: baseA.revision,
      payload: { sessionId: 'session_contested', label: 'A', roles: ['backend'], capacity: { maxRuns: 1 } },
    }, projectA),
    hub.submitCommand({
      type: 'seat.bind',
      operationId: 'bind_same_session_b',
      expectedRevision: baseB.revision,
      payload: { sessionId: 'session_contested', label: 'B', roles: ['backend'], capacity: { maxRuns: 1 } },
    }, projectB),
  ])
  const fulfilled = [first, second].filter(result => result.status === 'fulfilled')
  const rejected = [first, second].filter(result => result.status === 'rejected')
  assert.equal(fulfilled.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason.code, 'session_bound_elsewhere')
  const owner = first.status === 'fulfilled' ? projectA : projectB
  const other = owner === projectA ? projectB : projectA
  const winnerSeat = fulfilled[0].value.data.seatId
  const directory = hub.sessionDirectory()
  assert.deepEqual(directory.bindings.session_contested, {
    status: 'bound',
    projectId: owner,
    seatId: winnerSeat,
    updatedAt: NOW,
  })
  const ownerBoot = await hub.bootstrap({ projectId: owner })
  const otherBoot = await hub.bootstrap({ projectId: other })
  assert.equal(ownerBoot.snapshot.seats[winnerSeat].sessionId, 'session_contested')
  assert.equal(Object.keys(otherBoot.snapshot.seats).length, 0)

  await assert.rejects(
    () => hub.submitCommand({
      type: 'seat.bind',
      operationId: 'bind_conflict_later',
      expectedRevision: otherBoot.revision,
      payload: { sessionId: 'session_contested', label: 'B2', roles: ['backend'], capacity: { maxRuns: 1 } },
    }, other),
    error => error.code === 'session_bound_elsewhere'
      && error.details.projectId === owner
      && error.details.seatId === winnerSeat,
  )
  await hub.close()
})

test('agent tool facade routes by the bound session and never exposes another project run', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const a = await createProjectFixture(hub, '路由A', '/tmp/a')
  const b = await createProjectFixture(hub, '路由B', '/tmp/b')
  const listA = await hub.agentWorkList(a.sessionId)
  const listB = await hub.agentWorkList(b.sessionId)
  assert.equal(listA.runs.length, 1)
  assert.equal(listB.runs.length, 1)
  assert.equal(listA.runs[0].runId, a.runId)
  assert.equal(listB.runs[0].runId, b.runId)
  assert.equal(hub.boundSeatForSession(a.sessionId).id, a.seatId)
  assert.equal(hub.boundSeatForSession(b.sessionId).projectId, b.projectId)
  assert.equal(hub.boundSeatForSession('session_unbound'), null)

  const readA = await hub.agentWorkRead(a.sessionId, a.runId)
  assert.equal(readA.run.id, a.runId)
  await assert.rejects(
    () => hub.agentWorkRead(a.sessionId, b.runId),
    error => error.code === 'not_found',
  )
  await assert.rejects(
    () => hub.agentWorkList('session_unbound'),
    error => error.code === 'seat_not_bound',
  )
  await assert.rejects(
    () => hub.agentReview(a.sessionId, { runId: b.runId, verdict: 'pass', findings: [] }),
    error => error.code === 'not_found',
  )
  assert.equal(hub.toolGuardDenial('session_unbound', { name: 'bash', arguments: {} }), undefined)
  const sessionA = await hub.sessionWork(a.sessionId)
  const sessionB = await hub.sessionWork(b.sessionId)
  const unbound = await hub.sessionWork('session_unbound', b.projectId)
  assert.equal(sessionA.project.id, a.projectId)
  assert.equal(sessionB.project.id, b.projectId)
  assert.equal(sessionA.bound, true)
  assert.equal(sessionB.bound, true)
  assert.equal(unbound.bound, false)
  assert.equal(unbound.project.id, b.projectId)
  await hub.close()
})

test('project registry, session directory and tool routing survive a hub restart', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const a = await createProjectFixture(hub, '重启A', '/tmp/a')
  const b = await createProjectFixture(hub, '重启B', '/tmp/b')
  await hub.close()

  const { hub: restarted } = makeHub(domain)
  await restarted.open()
  const listed = await restarted.listProjects()
  assert.equal(listed.projects.length, 3)
  assert.equal(listed.projects.some(project => project.id === a.projectId && project.schedule === 'running'), true)
  assert.equal(listed.projects.some(project => project.id === b.projectId && project.workItemCount === 1), true)
  const directory = restarted.sessionDirectory()
  assert.equal(directory.bindings[a.sessionId].projectId, a.projectId)
  assert.equal(directory.bindings[b.sessionId].projectId, b.projectId)
  assert.equal((await restarted.agentWorkList(a.sessionId)).runs[0].runId, a.runId)
  assert.equal((await restarted.agentWorkList(b.sessionId)).runs[0].runId, b.runId)
  const bootA = await restarted.bootstrap({ projectId: a.projectId })
  const bootB = await restarted.bootstrap({ projectId: b.projectId })
  await assert.rejects(
    () => restarted.submitCommand({
      type: 'seat.bind',
      operationId: 'bind_after_restart_conflict',
      expectedRevision: bootB.revision,
      payload: { sessionId: a.sessionId, label: '冲突', roles: ['backend'], capacity: { maxRuns: 1 } },
    }, b.projectId),
    error => error.code === 'session_bound_elsewhere',
  )
  assert.equal((await restarted.bootstrap({ projectId: a.projectId })).revision, bootA.revision)
  await restarted.close()

  const table = domain.table('dsh_session_matrix_next_core', 'projects')
  assert.equal(table.records.has(SESSION_DIRECTORY_KEY), true)
  assert.equal(table.records.get('registry/projects').projects.length, 3)
})

test('existing default-project data without a registry is adopted and its seats enter the directory', async () => {
  const domain = new PersistentDomain()
  const sessions = new FakeSessionAdapter()
  const core = new CoreService({
    storageDomain: domain,
    sessions,
    clock: () => NOW,
  })
  await core.open()
  const boot = await core.bootstrap()
  await core.submitCommand({
    type: 'seat.bind',
    operationId: 'legacy_default_bind',
    expectedRevision: boot.revision,
    payload: { sessionId: 'session_legacy', label: '旧席位', roles: ['backend'], capacity: { maxRuns: 1 } },
  })
  await core.close()

  const { hub } = makeHub(domain)
  await hub.open()
  const listed = await hub.listProjects()
  assert.equal(listed.projects.length, 1)
  assert.equal(listed.projects[0].id, 'project_default')
  assert.equal(hub.sessionDirectory().bindings.session_legacy.projectId, 'project_default')
  assert.equal(hub.boundSeatForSession('session_legacy').id.length > 0, true)
  await hub.close()
})

test('project creation enforces name, field and count limits and compensates failures', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain, { maxProjects: 2 })
  await hub.open()
  await assert.rejects(
    () => hub.createProject({ name: '   ' }),
    error => error.code === 'invalid_command',
  )
  await assert.rejects(
    () => hub.createProject({ name: '重复', rootPath: '/tmp/x', extra: true }),
    error => error.code === 'invalid_command',
  )
  await assert.rejects(
    () => hub.createProject({ name: '默认项目' }),
    error => error.code === 'project_name_conflict',
  )
  const created = await hub.createProject({ name: '新项目', rootPath: '/tmp/new' })
  assert.equal(created.project.name, '新项目')
  assert.equal(created.project.rootPath, '/tmp/new')
  const boot = await hub.bootstrap({ projectId: created.project.id })
  assert.equal(boot.snapshot.project.name, '新项目')
  assert.equal(boot.snapshot.project.rootPath, '/tmp/new')
  await assert.rejects(
    () => hub.createProject({ name: '超限项目' }),
    error => error.code === 'project_limit' && error.details.maxProjects === 2,
  )
  assert.equal((await hub.listProjects()).projects.length, 2)
  await hub.close()
})

test('agent plan submission routes to the project bound to the coordinator session', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  try {
    const created = await hub.createProject({ name: '规划路由', rootPath: '/tmp/plan-route' })
    const projectId = created.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    await command(hub, projectId, 'seat.bind', {
      sessionId: 'session_plan_coord',
      label: 'Coordinator',
      roles: ['coordinator'],
      capacity: { maxRuns: 1 },
    })
    const objective = await command(hub, projectId, 'objective.create', {
      title: 'Plan route goal',
      brief: '',
      risk: 'low',
    })
    const planned = objective.result.data.autoPlanRuns?.[0]
    assert.ok(planned)
    const runtime = hub.runtimes.get(projectId)
    await runtime.core.submitInternal({
      type: 'run.dispatching',
      operationId: 'plan_route_dispatch_' + planned.planRunId,
      payload: { runId: planned.planRunId },
    })
    await runtime.core.submitInternal({
      type: 'run.delivered',
      operationId: 'plan_route_deliver_' + planned.planRunId,
      payload: { runId: planned.planRunId, deliveryId: 'effect_deliver_' + planned.planRunId },
    })
    const input = {
      planRunId: planned.planRunId,
      objectiveId: objective.result.data.objectiveId,
      items: [{
        key: 'routed',
        title: 'Routed item',
        brief: '',
        acceptanceCriteria: ['routed acceptance'],
        requiredRole: null,
        requiredCapabilities: [],
        dependencies: [],
        risk: 'low',
      }],
    }
    const result = await hub.agentPlanSubmit('session_plan_coord', input)
    assert.equal(result.ok, true)
    assert.equal(result.runState, 'settled')
    const boot = await hub.bootstrap({ projectId })
    const plan = boot.snapshot.plans[result.planId]
    assert.equal(plan.objectiveId, input.objectiveId)
    assert.equal(boot.snapshot.runs[planned.planRunId].state, 'settled')
    await assert.rejects(
      () => hub.agentPlanSubmit('session_unbound', input),
      error => error.code === 'seat_not_bound',
    )
  } finally {
    await hub.close()
  }
})

test('ProjectHub creates and unbinds a seat session while keeping audit history and cross-project listing', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  try {
    const created = await hub.createProject({ name: '生命周期项目', rootPath: '/tmp/seat-life' })
    const projectId = created.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const boot = await hub.bootstrap({ projectId })
    const createdCallsBefore = sessions.calls.filter(call => call.method === 'createSession').length
    const result = await hub.submitCommand({
      type: 'seat.create',
      operationId: 'seat_create_life_1',
      expectedRevision: boot.revision,
      payload: { label: '新建席位', roles: ['member'], capacity: { maxRuns: 1 } },
    }, projectId)
    assert.equal(result.type, 'seat.create')
    const seatId = result.data.seatId
    const sessionId = result.data.sessionId
    assert.equal(typeof seatId, 'string')
    assert.equal(typeof sessionId, 'string')
    assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createdCallsBefore + 1)
    const after = await hub.bootstrap({ projectId })
    assert.equal(after.snapshot.seats[seatId].state, 'bound')
    assert.equal(after.snapshot.seats[seatId].sessionId, sessionId)
    assert.equal(after.snapshot.seats[seatId].bindingEpoch, 1)
    assert.equal(hub.sessionDirectory().bindings[sessionId].seatId, seatId)
    assert.equal(hub.creationJournalSummary().total, 0)
    const listed = await hub.listSessions()
    const item = listed.items.find(session => session.sessionId === sessionId)
    assert.ok(item)
    assert.equal(item.archived, false)
    assert.equal(item.matrixBinding.status, 'bound')
    assert.equal(item.matrixBinding.projectId, projectId)
    assert.equal(item.matrixBinding.projectName, '生命周期项目')
    assert.equal(item.matrixBinding.seatId, seatId)

    const replay = await hub.submitCommand({
      type: 'seat.create',
      operationId: 'seat_create_life_1',
      expectedRevision: 0,
      payload: { label: '新建席位', roles: ['member'], capacity: { maxRuns: 1 } },
    }, projectId)
    assert.equal(replay.replayed, true)
    assert.equal(replay.data.seatId, seatId)
    assert.equal(replay.data.sessionId, sessionId)
    assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createdCallsBefore + 1)
    await assert.rejects(
      () => hub.submitCommand({
        type: 'seat.create',
        operationId: 'seat_create_life_1',
        expectedRevision: after.revision,
        payload: { label: '不同标签', roles: ['member'], capacity: { maxRuns: 1 } },
      }, projectId),
      error => error.code === 'operation_conflict',
    )
    assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createdCallsBefore + 1)

    const unbindBoot = await hub.bootstrap({ projectId })
    const unbound = await hub.submitCommand({
      type: 'seat.unbind',
      operationId: 'seat_unbind_life_1',
      expectedRevision: unbindBoot.revision,
      payload: { seatId, sessionId, reason: '生命周期测试' },
    }, projectId)
    assert.equal(unbound.data.seatId, seatId)
    const afterUnbind = await hub.bootstrap({ projectId })
    const removedSeat = afterUnbind.snapshot.seats[seatId]
    assert.equal(removedSeat.state, 'removed')
    assert.equal(removedSeat.bindingEpoch, 2)
    assert.equal(removedSeat.unboundReason, '生命周期测试')
    assert.equal(removedSeat.sessionId, sessionId)
    assert.equal(hub.sessionDirectory().bindings[sessionId], undefined)
    assert.equal(hub.boundSeatForSession(sessionId), null)
    assert.equal(sessions.archivedIds.has(sessionId), false)
    assert.equal(sessions.sessions.has(sessionId), true)
    const listedAfter = await hub.listSessions()
    assert.equal(listedAfter.items.find(session => session.sessionId === sessionId).matrixBinding, null)
    const sessionWork = await hub.sessionWork(sessionId, projectId)
    assert.equal(sessionWork.bound, false)

    const unbindReplay = await hub.submitCommand({
      type: 'seat.unbind',
      operationId: 'seat_unbind_life_1',
      expectedRevision: 0,
      payload: { seatId },
    }, projectId)
    assert.equal(unbindReplay.replayed, true)
    assert.equal(unbindReplay.data.seatId, seatId)

    const rebound = await command(hub, projectId, 'seat.bind', {
      sessionId,
      label: '重新绑定席位',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    assert.notEqual(rebound.result.data.seatId, seatId)
    assert.equal(hub.boundSeatForSession(sessionId).id, rebound.result.data.seatId)
    assert.equal(hub.sessionDirectory().bindings[sessionId].seatId, rebound.result.data.seatId)
  } finally {
    await hub.close()
  }
})

test('ProjectHub archives a newly created seat session when the bind command fails', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  try {
    const created = await hub.createProject({ name: '创建失败清理', rootPath: '/tmp/create-cleanup' })
    const projectId = created.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const boot = await hub.bootstrap({ projectId })
    const runtime = hub.runtimes.get(projectId)
    const original = runtime.core.submitCommand.bind(runtime.core)
    runtime.core.submitCommand = async command => {
      if (command.type === 'seat.create') {
        throw Object.assign(new Error('forced seat create failure'), { code: 'invalid_transition' })
      }
      return original(command)
    }
    const before = new Set(sessions.sessions.keys())
    try {
      await assert.rejects(
        () => hub.submitCommand({
          type: 'seat.create',
          operationId: 'seat_create_fail_1',
          expectedRevision: boot.revision,
          payload: { label: '失败席位', roles: ['member'], capacity: { maxRuns: 1 } },
        }, projectId),
        error => error.code === 'invalid_transition',
      )
    } finally {
      runtime.core.submitCommand = original
    }
    const added = [...sessions.sessions.keys()].filter(id => !before.has(id))
    assert.equal(added.length, 1)
    assert.equal(sessions.archivedIds.has(added[0]), true)
    assert.equal(hub.creationJournalSummary().total, 0)
    const after = await hub.bootstrap({ projectId })
    assert.equal(Object.values(after.snapshot.seats).some(seat => seat.label === '失败席位'), false)
    assert.equal(Object.values(hub.sessionDirectory().bindings).some(binding => binding.projectId === projectId), false)
    const listed = await hub.listSessions()
    assert.equal(listed.items.find(session => session.sessionId === added[0]).archived, true)
  } finally {
    await hub.close()
  }
})

test('ProjectHub archives the replacement session when seat.rotate fails after creating it', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  try {
    const created = await hub.createProject({ name: '轮换失败清理', rootPath: '/tmp/rotate-cleanup' })
    const projectId = created.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const seatResult = await command(hub, projectId, 'seat.create', {
      label: '轮换清理席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const seatId = seatResult.result.data.seatId
    const oldSessionId = seatResult.result.data.sessionId
    const boot = await hub.bootstrap({ projectId })
    const runtime = hub.runtimes.get(projectId)
    const original = runtime.core.submitCommand.bind(runtime.core)
    runtime.core.submitCommand = async command => {
      if (command.type === 'seat.rotate') {
        throw Object.assign(new Error('forced seat rotate failure'), { code: 'invalid_transition' })
      }
      return original(command)
    }
    const before = new Set(sessions.sessions.keys())
    try {
      await assert.rejects(
        () => hub.submitCommand({
          type: 'seat.rotate',
          operationId: 'rotate_fail_cleanup_1',
          expectedRevision: boot.revision,
          payload: { seatId },
        }, projectId),
        error => error.code === 'invalid_transition',
      )
    } finally {
      runtime.core.submitCommand = original
    }
    const added = [...sessions.sessions.keys()].filter(id => !before.has(id))
    assert.equal(added.length, 1)
    assert.equal(sessions.archivedIds.has(added[0]), true)
    assert.equal(hub.creationJournalSummary().total, 0)
    const after = await hub.bootstrap({ projectId })
    assert.equal(after.snapshot.seats[seatId].sessionId, oldSessionId)
    assert.equal(hub.sessionDirectory().bindings[oldSessionId].seatId, seatId)
    const listed = await hub.listSessions()
    assert.equal(listed.items.find(session => session.sessionId === oldSessionId).archived, false)
  } finally {
    await hub.close()
  }
})

test('ProjectHub startup archives orphan creation intents but keeps committed seat sessions', async () => {
  const domain = new PersistentDomain()
  const sessions = new FakeSessionAdapter()
  const hub = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
  await hub.open()
  const created = await hub.createProject({ name: '孤儿清理', rootPath: '/tmp/orphan-cleanup' })
  const projectId = created.project.id
  await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
  const boot = await hub.bootstrap({ projectId })
  const seatResult = await hub.submitCommand({
    type: 'seat.create',
    operationId: 'seat_create_orphan_committed_1',
    expectedRevision: boot.revision,
    payload: { label: '正式席位', roles: ['member'], capacity: { maxRuns: 1 } },
  }, projectId)
  const seatId = seatResult.data.seatId
  const committedSessionId = seatResult.data.sessionId
  const orphan = await sessions.createSession({ sessionId: 'orphan_crash_session', cwd: '/tmp/orphan-cleanup' })
  await hub.writeCreationEntry({
    operationId: 'orphan_create_crash_1',
    projectId,
    operationType: 'seat.create',
    origin: 'seat.create',
    seatId: 'seat_orphan',
    sessionId: orphan.sessionId,
    createdAt: NOW,
  })
  await hub.writeCreationEntry({
    operationId: 'seat_create_orphan_committed_1',
    projectId,
    operationType: 'seat.create',
    origin: 'seat.create',
    seatId,
    sessionId: committedSessionId,
    createdAt: NOW,
  })
  await hub.close()

  const restarted = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
  await restarted.open()
  try {
    assert.equal(sessions.archivedIds.has('orphan_crash_session'), true)
    assert.equal(sessions.archivedIds.has(committedSessionId), false)
    assert.equal(restarted.creationJournalSummary().total, 0)
    const after = await restarted.bootstrap({ projectId })
    assert.equal(after.snapshot.seats[seatId].state, 'bound')
    assert.equal(after.snapshot.seats[seatId].sessionId, committedSessionId)
    assert.equal(restarted.sessionDirectory().bindings[committedSessionId].seatId, seatId)
  } finally {
    await restarted.close()
  }
})

test('ProjectHub rejects unbinding active seats and releases role-catalog use after unbind', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  try {
    const created = await hub.createProject({ name: '解绑安全', rootPath: '/tmp/unbind-safe' })
    const projectId = created.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const seatResult = await command(hub, projectId, 'seat.create', {
      label: '安全席位',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const seatId = seatResult.result.data.seatId
    const sessionId = seatResult.result.data.sessionId
    await assert.rejects(
      () => command(hub, projectId, 'project.update', { roles: [{ id: 'backend', capabilities: ['execute'] }] }),
      error => error.code === 'role_in_use',
    )
    const objective = await command(hub, projectId, 'objective.create', {
      title: '安全目标',
      brief: '',
      risk: 'low',
    })
    const item = await command(hub, projectId, 'workItem.create', {
      objectiveId: objective.result.data.objectiveId,
      title: '安全项',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: null,
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    })
    const itemId = item.result.data.workItemId
    await command(hub, projectId, 'workItem.assign', { id: itemId, seatId })
    const busyBoot = await hub.bootstrap({ projectId })
    await assert.rejects(
      () => hub.submitCommand({
        type: 'seat.unbind',
        operationId: 'unbind_active_seat_1',
        expectedRevision: busyBoot.revision,
        payload: { seatId, sessionId },
      }, projectId),
      error => error.code === 'active_run_exists',
    )
    await command(hub, projectId, 'workItem.cancel', { id: itemId, reason: '测试解绑' })
    const idleBoot = await hub.bootstrap({ projectId })
    await hub.submitCommand({
      type: 'seat.unbind',
      operationId: 'unbind_active_seat_1',
      expectedRevision: idleBoot.revision,
      payload: { seatId, sessionId },
    }, projectId)
    const after = await hub.bootstrap({ projectId })
    assert.equal(after.snapshot.seats[seatId].state, 'removed')
    await command(hub, projectId, 'project.update', { roles: [{ id: 'backend', capabilities: ['execute'] }] })
    const rolesBoot = await hub.bootstrap({ projectId })
    assert.deepEqual(rolesBoot.snapshot.project.roleCatalog.map(role => role.id), ['backend'])
  } finally {
    await hub.close()
  }
})

test('ProjectHub creates and rotates titled sessions with a preset and archives failed title sessions', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  try {
    const project = await hub.createProject({ name: '会话标题项目', rootPath: '/tmp/session-title' })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const created = await command(hub, projectId, 'seat.create', {
      label: 'Reviewer seat',
      roles: ['member'],
      capacity: { maxRuns: 1 },
      title: 'Policy Reviewer',
      agentPreset: 'standard',
    })
    const seatId = created.result.data.seatId
    const sessionId = created.result.data.sessionId
    const createCall = sessions.calls.filter(call => call.method === 'createSession').at(-1)
    assert.equal(createCall.request.agentPreset, 'standard')
    const renamed = sessions.calls.filter(call => call.method === 'renameSession').at(-1)
    assert.equal(renamed.sessionId, sessionId)
    assert.equal(renamed.title, 'Policy Reviewer')
    let listed = await hub.listSessions()
    assert.equal(
      listed.items.find(item => item.sessionId === sessionId)?.projections?.values?.title,
      'Policy Reviewer',
    )

    const rotateBoot = await hub.bootstrap({ projectId })
    const rotated = await hub.submitCommand({
      type: 'seat.rotate',
      operationId: 'rotate_title_ok_1',
      expectedRevision: rotateBoot.revision,
      payload: { seatId, title: 'Policy Reviewer 2', agentPreset: 'cordis' },
    }, projectId)
    const rotatedSessionId = rotated.data.sessionId
    assert.notEqual(rotatedSessionId, sessionId)
    const rotateCreateCall = sessions.calls.filter(call => call.method === 'createSession').at(-1)
    assert.equal(rotateCreateCall.request.agentPreset, 'cordis')
    const rotateRename = sessions.calls.filter(call => call.method === 'renameSession').at(-1)
    assert.equal(rotateRename.sessionId, rotatedSessionId)
    assert.equal(rotateRename.title, 'Policy Reviewer 2')
    listed = await hub.listSessions()
    assert.equal(
      listed.items.find(item => item.sessionId === rotatedSessionId)?.projections?.values?.title,
      'Policy Reviewer 2',
    )
    assert.equal(sessions.archivedIds.has(sessionId), false)

    const originalRename = sessions.renameSession.bind(sessions)
    sessions.renameSession = async () => {
      const error = new Error('title rejected by DSH')
      error.code = 'session/title-invalid'
      throw error
    }
    try {
      const boot = await hub.bootstrap({ projectId })
      const before = new Set(sessions.sessions.keys())
      await assert.rejects(
        () => hub.submitCommand({
          type: 'seat.create',
          operationId: 'seat_title_fail_1',
          expectedRevision: boot.revision,
          payload: { label: 'Bad title seat', roles: ['member'], title: '\u200b' },
        }, projectId),
        error => error.code === 'session_create_failed',
      )
      const added = [...sessions.sessions.keys()].filter(id => !before.has(id))
      assert.equal(added.length, 1)
      assert.equal(sessions.archivedIds.has(added[0]), true)
      assert.equal(hub.creationJournalSummary().total, 0)
      const afterFail = await hub.bootstrap({ projectId })
      assert.equal(Object.values(afterFail.snapshot.seats).some(seat => seat.label === 'Bad title seat'), false)

      const rotateFailBoot = await hub.bootstrap({ projectId })
      const beforeRotate = new Set(sessions.sessions.keys())
      await assert.rejects(
        () => hub.submitCommand({
          type: 'seat.rotate',
          operationId: 'rotate_title_fail_1',
          expectedRevision: rotateFailBoot.revision,
          payload: { seatId, title: '\u200b' },
        }, projectId),
        error => error.code === 'session_create_failed',
      )
      const addedRotate = [...sessions.sessions.keys()].filter(id => !beforeRotate.has(id))
      assert.equal(addedRotate.length, 1)
      assert.equal(sessions.archivedIds.has(addedRotate[0]), true)
      assert.equal(hub.creationJournalSummary().total, 0)
      const afterRotateFail = await hub.bootstrap({ projectId })
      assert.equal(afterRotateFail.snapshot.seats[seatId].sessionId, rotatedSessionId)
      assert.equal(afterRotateFail.snapshot.seats[seatId].sessionHistory.length, 1)
    } finally {
      sessions.renameSession = originalRename
    }
  } finally {
    await hub.close()
  }
})

test('ProjectHub skips automatic seat creation while read-only and resumes after the guard clears', async () => {
  const domain = new PersistentDomain()
  const { hub, sessions } = makeHub(domain)
  await hub.open()
  try {
    const project = await hub.createProject({ name: '只读自动席位项目', rootPath: '/tmp/auto-seat-readonly' })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', {
      assignment: { mode: 'manual' },
      sessions: { autoCreateSeats: true },
    })
    const objective = await command(hub, projectId, 'objective.create', {
      title: '只读目标',
      brief: '',
      risk: 'low',
    })
    await command(hub, projectId, 'workItem.create', {
      objectiveId: objective.result.data.objectiveId,
      title: '等待前端席位',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'frontend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    })
    const runtime = hub.runtimes.get(projectId)
    const originalIsReadOnly = runtime.core.isReadOnly.bind(runtime.core)
    const createsBefore = sessions.calls.filter(call => call.method === 'createSession').length
    runtime.core.isReadOnly = () => true
    try {
      await command(hub, projectId, 'policy.update', { assignment: { mode: 'auto' } })
    } finally {
      runtime.core.isReadOnly = originalIsReadOnly
    }
    let boot = await hub.bootstrap({ projectId })
    assert.equal(Object.values(boot.snapshot.seats ?? {}).length, 0)
    assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createsBefore)
    await hub.provisionAutoSeats(projectId)
    boot = await hub.bootstrap({ projectId })
    assert.equal(Object.values(boot.snapshot.seats ?? {}).length, 1)
    assert.equal(sessions.calls.filter(call => call.method === 'createSession').length, createsBefore + 1)
  } finally {
    await hub.close()
  }
})

test('ProjectHub all-projects workbench paginates work items across projects with a stable cursor', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const projectA = await hub.createProject({ name: '分页A', rootPath: '/tmp/all-pages-a' })
  const projectB = await hub.createProject({ name: '分页B', rootPath: '/tmp/all-pages-b' })
  for (const [projectId, ids] of [[projectA.project.id, ['aa', 'shared']], [projectB.project.id, ['bb', 'shared']]]) {
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const objective = await command(hub, projectId, 'objective.create', {
      title: '分页目标 ' + projectId,
      brief: '',
      risk: 'low',
    })
    for (const id of ids) {
      await command(hub, projectId, 'workItem.create', {
        id,
        objectiveId: objective.result.data.objectiveId,
        title: '分页工作项 ' + id,
        brief: '',
        acceptanceCriteria: ['acceptance'],
        requiredRole: 'backend',
        requiredCapabilities: [],
        dependencies: [],
        risk: 'low',
        requiresApproval: false,
      })
    }
  }
  const first = await hub.workbenchAll({ itemScope: 'pending', itemLimit: 2 })
  assert.equal(first.itemScope, 'pending')
  assert.equal(first.itemPage.limit, 2)
  assert.equal(first.itemPage.total, 4)
  assert.equal(first.itemCounts.pending, 4)
  assert.equal(first.itemPage.returned, 2)
  assert.equal(first.itemPage.hasMore, true)
  assert.equal(typeof first.itemPage.nextCursor, 'string')
  assert.deepEqual(first.items.map(item => item.id), ['aa', 'bb'])
  assert.equal(first.items[0].projectName, '分页A')
  assert.equal(first.items[1].projectName, '分页B')
  assert.equal(first.items[0].phase, null)
  assert.equal(first.items[0].objectiveTitle.startsWith('分页目标'), true)

  const second = await hub.workbenchAll({
    itemScope: 'pending',
    itemLimit: 2,
    itemCursor: first.itemPage.nextCursor,
  })
  assert.equal(second.itemPage.total, 4)
  assert.equal(second.itemPage.hasMore, false)
  assert.equal(second.itemPage.returned, 2)
  assert.equal(second.itemPage.nextCursor, null)
  const allKeys = [...first.items, ...second.items]
    .map(item => item.projectName + ':' + item.id)
    .sort()
  assert.deepEqual(allKeys, ['分页A:aa', '分页A:shared', '分页B:bb', '分页B:shared'])

  const active = await hub.workbenchAll({ itemScope: 'active' })
  assert.equal(active.items.length, 0)
  assert.equal(active.itemPage.total, 0)
  await assert.rejects(() => hub.workbenchAll({ itemLimit: 0 }), error => error?.code === 'invalid_command')
  await assert.rejects(() => hub.workbenchAll({ itemScope: 'unknown' }), error => error?.code === 'invalid_command')
  await assert.rejects(() => hub.workbenchAll({ itemCursor: 'not-a-cursor' }), error => error?.code === 'invalid_command')
})

test('ProjectHub all-projects workbench exposes seat details, auto events and budget aggregates', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const fixture = await createProjectFixture(hub, '指标项目', '/tmp/all-metrics')
  const all = await hub.workbenchAll({})
  const project = all.projects.find(entry => entry.id === fixture.projectId)
  assert.equal(project.seats, 1)
  assert.equal(project.seatsInExecution, 1)
  assert.equal(project.seatsInReview, 0)
  assert.equal(project.budget.exhausted, false)
  assert.ok(project.budget.dailyTokens > 0)
  assert.equal(project.budget.tokens, 0)
  assert.equal(project.autoEngineSource, 'persisted')
  const seat = all.seats.find(entry => entry.projectId === fixture.projectId)
  assert.ok(seat)
  assert.equal(seat.label, '席位 指标项目')
  assert.equal(seat.activeRuns, 1)
  assert.equal(seat.activeReviewRuns, 0)
  assert.equal(seat.currentWorkItemTitle, '工作项 指标项目')
  assert.deepEqual(seat.roles, ['backend'])
  assert.equal(all.projects.length, 2)
  assert.equal(all.totals.seats, 1)
  assert.equal(all.totals.seatsInExecution, 1)
  assert.equal(all.totals.seatsTruncated, false)
  assert.ok(all.autoEvents.some(event => (
    event.projectId === fixture.projectId
    && event.projectName === '指标项目'
    && event.type === 'workItem.assigned'
  )))
  assert.equal(all.totals.autoEventsReturned, all.autoEvents.length)
  assert.ok(all.totals.budget.dailyTokens > 0)
  assert.equal(all.totals.budget.tokens, 0)
  assert.equal(all.totals.budget.exhaustedProjects, 0)
  assert.equal(all.autoEngine.source, 'persisted')
  assert.equal(all.autoEngine.retentionHours, 48)
  assert.ok(all.autoEngine.hours.some(bucket => bucket.assigned > 0))
  assert.ok(all.projects.every(entry => entry.autoEngineSource === 'persisted'))
})


test('project creation creates its directory and rename/delete persist with cleanup and restart', async () => {
  const domain = new PersistentDomain()
  const closed = []
  const { hub } = makeHub(domain, { onRuntimeClosed: async runtime => { closed.push(runtime.projectId) } })
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-project-lifecycle-'))
  const root = join(base, 'nested', 'project')
  try {
    const created = await hub.createProject({ name: '生命周期 A', rootPath: root })
    assert.equal(created.directoryCreated, true)
    assert.equal((await stat(root)).isDirectory(), true)
    const projectId = created.project.id

    const renamed = await hub.renameProject(projectId, { name: '  生命周期   B  ' })
    assert.equal(renamed.renamed, true)
    assert.equal(renamed.project.name, '生命周期 B')
    const boot = await hub.bootstrap({ projectId })
    assert.equal(boot.snapshot.project.name, '生命周期 B')
    assert.ok(boot.revision > created.project.revision)

    await assert.rejects(
      () => hub.renameProject(projectId, { name: '默认项目' }),
      error => error.code === 'project_name_conflict',
    )
    await assert.rejects(
      () => hub.renameProject(projectId, { name: '   ' }),
      error => error.code === 'invalid_command',
    )
    await assert.rejects(
      () => hub.renameProject(projectId, { name: 'ok', extra: true }),
      error => error.code === 'invalid_command',
    )
    await assert.rejects(
      () => hub.renameProject('project_missing', { name: '不存在' }),
      error => error.code === 'project_not_found',
    )
    await assert.rejects(
      () => hub.deleteProject('project_default'),
      error => error.code === 'project_delete_forbidden' && error.details.reason === 'default_project',
    )
    const same = await hub.renameProject(projectId, { name: '生命周期 B' })
    assert.equal(same.renamed, false)

    // A bound seat enters the session directory; deletion removes that binding.
    await command(hub, projectId, 'seat.bind', {
      sessionId: 'session_lifecycle',
      label: '生命周期席位',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(hub.sessionDirectory().bindings.session_lifecycle.projectId, projectId)

    // Auxiliary keys are written so deletion can prove they are cleaned up.
    const table = domain.table('dsh_session_matrix_next_core', 'projects')
    table.records.set(migrationRecordKey(projectId), { format: 'smn-data-migration/1' })
    table.records.set(migrationBackupKey(projectId), { format: 'smn-migration-backup/1' })
    table.records.set(projectObservabilityKey(projectId), { format: 'smn-observability/1' })

    const deleted = await hub.deleteProject(projectId)
    assert.equal(deleted.deleted, true)
    assert.equal(deleted.projects.some(project => project.id === projectId), false)
    assert.deepEqual(closed, [projectId])
    assert.equal(deleted.cleanup.failedKeys.length, 0)
    assert.deepEqual(deleted.cleanup.deletedKeys.includes('project/' + projectId), true)
    assert.equal(table.records.has('project/' + projectId), false)
    assert.equal(table.records.has(migrationRecordKey(projectId)), false)
    assert.equal(table.records.has(migrationBackupKey(projectId)), false)
    assert.equal(table.records.has(projectObservabilityKey(projectId)), false)
    assert.equal(hub.sessionDirectory().bindings.session_lifecycle, undefined)
    await assert.rejects(() => hub.bootstrap({ projectId }), error => error.code === 'project_not_found')
    await assert.rejects(
      () => hub.submitCommand({
        type: 'policy.update',
        operationId: 'after_delete',
        expectedRevision: 1,
        payload: { assignment: { mode: 'manual' } },
      }, projectId),
      error => error.code === 'project_not_found',
    )
    await hub.close()

    const { hub: restarted } = makeHub(domain)
    await restarted.open()
    const listed = await restarted.listProjects()
    assert.equal(listed.projects.length, 1)
    assert.equal(listed.projects[0].id, 'project_default')
    const defaultBoot = await restarted.bootstrap()
    assert.equal(defaultBoot.snapshot.project.id, 'project_default')
    await restarted.close()
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('project deletion refuses active runs and pending session creations, and rename/delete refuse read-only projects', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const active = await createProjectFixture(hub, '活动项目', '/tmp/lifecycle-active')
  await assert.rejects(
    () => hub.deleteProject(active.projectId),
    error => error.code === 'project_in_use'
      && error.details.reason === 'active_runs'
      && error.details.runIds.includes(active.runId),
  )
  const pending = await hub.createProject({ name: '创建中项目', rootPath: '/tmp/lifecycle-pending' })
  const pendingId = pending.project.id
  hub.creationJournal.entries.op_pending = {
    operationId: 'op_pending',
    projectId: pendingId,
    seatId: 'seat_pending',
    sessionId: 'session_pending',
  }
  await assert.rejects(
    () => hub.deleteProject(pendingId),
    error => error.code === 'project_in_use'
      && error.details.reason === 'session_creation_pending'
      && error.details.operationIds.includes('op_pending'),
  )
  delete hub.creationJournal.entries.op_pending
  await assert.rejects(
    () => hub.deleteProject(pendingId, { force: true }),
    error => error.code === 'invalid_command',
  )

  const readOnly = await hub.createProject({ name: '只读项目', rootPath: '/tmp/lifecycle-readonly' })
  const readOnlyId = readOnly.project.id
  await hub.close()
  const table = domain.table('dsh_session_matrix_next_core', 'projects')
  const aggregate = table.records.get('project/' + readOnlyId)
  aggregate.schemaVersion = 4
  table.records.set('project/' + readOnlyId, aggregate)
  const { hub: reopened } = makeHub(domain)
  await reopened.open()
  await assert.rejects(
    () => reopened.renameProject(readOnlyId, { name: '只读改名' }),
    error => error.code === 'read_only' && error.details.reason === 'read_only',
  )
  await assert.rejects(
    () => reopened.deleteProject(readOnlyId),
    error => error.code === 'read_only' && error.details.reason === 'read_only',
  )
  const still = await reopened.listProjects()
  assert.equal(still.projects.some(project => project.id === readOnlyId && project.name === '只读项目'), true)
  await reopened.close()
})

test('project creation reports directory creation failures without registering the project', async () => {
  const domain = new PersistentDomain()
  const { hub } = makeHub(domain)
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-project-dirfail-'))
  const blocker = join(base, 'not-a-directory')
  await writeFile(blocker, 'x')
  try {
    await assert.rejects(
      () => hub.createProject({ name: '目录失败项目', rootPath: join(blocker, 'child') }),
      error => error.code === 'project_directory_failed'
        && error.details.rootPath === join(blocker, 'child')
        && typeof error.details.reason === 'string',
    )
    assert.equal((await hub.listProjects()).projects.length, 1)
  } finally {
    await rm(base, { recursive: true, force: true })
    await hub.close()
  }
})

test('ProjectHub creates and rotates sessions in the project workspace and attaches newly bound ungrouped sessions', async () => {
  const domain = new PersistentDomain()
  const sessions = new WorkspaceSessionAdapter()
  const hub = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-workspace-hub-'))
  try {
    const project = await hub.createProject({ name: '工作区项目', rootPath: base })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const created = await command(hub, projectId, 'seat.create', {
      label: '工作区席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const seatId = created.result.data.seatId
    const workspace = sessions.workspaces.get(base)
    assert.ok(workspace)
    assert.equal(workspace.title, '工作区项目')
    const createCall = sessions.calls.filter(call => call.method === 'createSession').at(-1)
    assert.equal(createCall.request.workspaceId, workspace.id)
    assert.equal(createCall.request.cwd, undefined)
    assert.equal(workspace.sessionIds.includes(created.result.data.sessionId), true)

    const rotateBoot = await hub.bootstrap({ projectId })
    const rotated = await hub.submitCommand({
      type: 'seat.rotate',
      operationId: 'workspace_rotate_1',
      expectedRevision: rotateBoot.revision,
      payload: { seatId },
    }, projectId)
    const rotateCall = sessions.calls.filter(call => call.method === 'createSession').at(-1)
    assert.equal(rotateCall.request.workspaceId, workspace.id)
    assert.equal(rotateCall.request.cwd, undefined)
    assert.equal(workspace.sessionIds.includes(rotated.data.sessionId), true)

    const ungroupedId = 'ungrouped_bind_session'
    await sessions.createSession({ sessionId: ungroupedId, cwd: base })
    const bound = await command(hub, projectId, 'seat.bind', {
      sessionId: ungroupedId,
      label: '手动绑定席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(typeof bound.result.data.seatId, 'string')
    assert.equal(workspace.sessionIds.includes(ungroupedId), true)
    assert.equal(
      sessions.attachRecords.some(record => record.workspaceId === workspace.id && record.sessionId === ungroupedId),
      true,
    )
  } finally {
    await hub.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('ProjectHub falls back to cwd when workspace resolution fails', async () => {
  const domain = new PersistentDomain()
  const sessions = new WorkspaceSessionAdapter()
  const hub = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-workspace-fallback-'))
  try {
    const project = await hub.createProject({ name: '工作区回退项目', rootPath: base })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    sessions.workspaceFailure = Object.assign(new Error('workspace unavailable'), {
      code: 'workspace/create-failed',
    })
    const created = await command(hub, projectId, 'seat.create', {
      label: '回退席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const createCall = sessions.calls.filter(call => call.method === 'createSession').at(-1)
    assert.equal(created.result.data.seatId.length > 0, true)
    assert.equal(createCall.request.cwd, base)
    assert.equal(createCall.request.workspaceId, undefined)
    assert.equal(sessions.workspaces.has(base), false)
  } finally {
    await hub.close()
    await rm(base, { recursive: true, force: true })
  }
})

test('ProjectHub chooses member presets by role, then policy, then DSH default', async () => {
  const domain = new PersistentDomain()
  const sessions = new WorkspaceSessionAdapter()
  const presets = [
    { id: 'frontend', name: '前端 UI', isDefault: false },
    { id: 'backend', name: '后端', isDefault: false },
    { id: 'standard', name: 'standard', isDefault: false },
    { id: 'qa', name: '代码审查/QA', isDefault: false, broken: 'broken preset' },
    { id: 'cordis', name: 'cordis', isDefault: true },
  ]
  const hub = new ProjectHub({
    storageDomain: domain,
    sessions,
    clock: () => NOW,
    listAgentPresets: async () => presets,
  })
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-preset-role-'))
  const autoBase = await mkdtemp(join(tmpdir(), 'smn-preset-auto-'))
  try {
    const project = await hub.createProject({ name: '预设角色项目', rootPath: base })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', {
      assignment: { mode: 'manual' },
      sessions: { agentPreset: 'standard' },
    })
    const byRole = await command(hub, projectId, 'seat.create', {
      label: '前端角色席',
      roles: ['frontend'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'frontend',
    )
    await command(hub, projectId, 'seat.create', {
      label: '显式预设席',
      roles: ['frontend'],
      capacity: { maxRuns: 1 },
      agentPreset: 'standard',
    })
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'standard',
    )
    await command(hub, projectId, 'seat.create', {
      label: '兜底预设席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'standard',
    )
    await command(hub, projectId, 'seat.create', {
      label: '损坏预设席',
      roles: ['qa'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'standard',
    )
    await command(hub, projectId, 'policy.update', { sessions: { agentPreset: null } })
    await command(hub, projectId, 'seat.create', {
      label: '默认预设席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      undefined,
    )
    const rotateBoot = await hub.bootstrap({ projectId })
    await hub.submitCommand({
      type: 'seat.rotate',
      operationId: 'preset_rotate_role_1',
      expectedRevision: rotateBoot.revision,
      payload: { seatId: byRole.result.data.seatId },
    }, projectId)
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'frontend',
    )

    const autoProject = await hub.createProject({ name: '自动预设项目', rootPath: autoBase })
    const autoProjectId = autoProject.project.id
    await command(hub, autoProjectId, 'policy.update', {
      assignment: { mode: 'auto' },
      sessions: { autoCreateSeats: true, agentPreset: 'standard' },
    })
    const objective = await command(hub, autoProjectId, 'objective.create', {
      title: '自动前端目标',
      brief: '',
      risk: 'low',
    })
    await command(hub, autoProjectId, 'workItem.create', {
      objectiveId: objective.result.data.objectiveId,
      title: '自动分派前端工作项',
      brief: '',
      acceptanceCriteria: ['acceptance'],
      requiredRole: 'frontend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    })
    const autoBoot = await hub.bootstrap({ projectId: autoProjectId })
    const autoSeat = Object.values(autoBoot.snapshot.seats ?? {}).find(seat => seat.label === '自动 · frontend')
    assert.ok(autoSeat)
    assert.deepEqual(autoSeat.roles, ['frontend'])
    assert.equal(
      sessions.calls.filter(call => call.method === 'createSession').at(-1).request.agentPreset,
      'frontend',
    )
  } finally {
    await hub.close()
    await rm(base, { recursive: true, force: true })
    await rm(autoBase, { recursive: true, force: true })
  }
})

test('ProjectHub migrates current and historical ungrouped member sessions when a project runtime opens', async () => {
  const domain = new PersistentDomain()
  const sessions = new WorkspaceSessionAdapter()
  sessions.reconcileEnabled = false
  const hub = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
  await hub.open()
  const base = await mkdtemp(join(tmpdir(), 'smn-workspace-migrate-'))
  const otherBase = await mkdtemp(join(tmpdir(), 'smn-workspace-other-'))
  let reopened = null
  try {
    const project = await hub.createProject({ name: '迁移项目', rootPath: base })
    const projectId = project.project.id
    await command(hub, projectId, 'policy.update', { assignment: { mode: 'manual' } })
    const ungroupedCurrent = 'ungrouped_current_1'
    const ungroupedHistory = 'ungrouped_history_1'
    const ungroupedRemoved = 'ungrouped_removed_1'
    const ownedElsewhere = 'owned_elsewhere_1'
    for (const sessionId of [ungroupedCurrent, ungroupedHistory, ungroupedRemoved]) {
      await sessions.createSession({ sessionId, cwd: base })
    }
    const otherWorkspace = await sessions.ensureWorkspace(otherBase, '其他项目')
    await sessions.createSession({ sessionId: ownedElsewhere, workspaceId: otherWorkspace.id })

    await command(hub, projectId, 'seat.bind', {
      sessionId: ungroupedCurrent,
      label: '当前未归属席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const historySeat = await command(hub, projectId, 'seat.bind', {
      sessionId: ungroupedHistory,
      label: '历史未归属席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const rotateBoot = await hub.bootstrap({ projectId })
    const rotated = await hub.submitCommand({
      type: 'seat.rotate',
      operationId: 'migration_rotate_1',
      expectedRevision: rotateBoot.revision,
      payload: { seatId: historySeat.result.data.seatId },
    }, projectId)
    const removedSeat = await command(hub, projectId, 'seat.bind', {
      sessionId: ungroupedRemoved,
      label: '已移除未归属席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })
    const unbindBoot = await hub.bootstrap({ projectId })
    await hub.submitCommand({
      type: 'seat.unbind',
      operationId: 'migration_unbind_1',
      expectedRevision: unbindBoot.revision,
      payload: { seatId: removedSeat.result.data.seatId },
    }, projectId)
    await command(hub, projectId, 'seat.bind', {
      sessionId: ownedElsewhere,
      label: '他项工作区席',
      roles: ['member'],
      capacity: { maxRuns: 1 },
    })

    const workspaceBefore = sessions.workspaces.get(base)
    assert.ok(workspaceBefore)
    assert.equal(workspaceBefore.sessionIds.includes(rotated.data.sessionId), true)
    for (const sessionId of [ungroupedCurrent, ungroupedHistory, ungroupedRemoved]) {
      assert.equal(workspaceBefore.sessionIds.includes(sessionId), false)
    }
    assert.equal(otherWorkspace.sessionIds.includes(ownedElsewhere), true)

    await hub.close()
    sessions.reconcileEnabled = true
    sessions.attachRecords = []
    reopened = new ProjectHub({ storageDomain: domain, sessions, clock: () => NOW })
    await reopened.open()
    const workspaceAfter = sessions.workspaces.get(base)
    for (const sessionId of [ungroupedCurrent, ungroupedHistory, ungroupedRemoved]) {
      assert.equal(workspaceAfter.sessionIds.includes(sessionId), true)
    }
    assert.equal(workspaceAfter.sessionIds.includes(rotated.data.sessionId), true)
    assert.equal(workspaceAfter.sessionIds.includes(ownedElsewhere), false)
    assert.equal(otherWorkspace.sessionIds.includes(ownedElsewhere), true)
    assert.deepEqual(
      new Set(sessions.attachRecords.map(record => record.sessionId)),
      new Set([ungroupedCurrent, ungroupedHistory, ungroupedRemoved]),
    )
  } finally {
    if (reopened !== null) await reopened.close().catch(() => {})
    await hub.close().catch(() => {})
    await rm(base, { recursive: true, force: true })
    await rm(otherBase, { recursive: true, force: true })
  }
})
