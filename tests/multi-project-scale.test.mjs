import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  PROJECT_REGISTRY_FORMAT,
  PROJECT_REGISTRY_KEY,
  ProjectHub,
} from '../host/application/project-hub.js'
import { CORE_DOMAIN_NAME, CORE_TABLE_NAME } from '../host/core-service.js'
import { buildScaleAggregate } from '../tests-support/scale-fixture.mjs'
import { FakeKvTable, FakeSessionAdapter } from '../tests-support/fake-adapters.mjs'

const AT = '2027-02-01T00:00:00.000Z'
const PROJECT_COUNT = 5
const DEFAULT_PROJECT_ID = 'project_scale_0'
const ITEMS_PER_PROJECT = 300
const EVENTS_PER_PROJECT = 1_000
const RETAINED_EVENTS = 500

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

function seedDomain(domain) {
  const table = new FakeKvTable()
  const tables = new Map([[CORE_TABLE_NAME, table]])
  domain.units.set(CORE_DOMAIN_NAME, tables)
  const projects = []
  const projectIds = []
  for (let index = 0; index < PROJECT_COUNT; index += 1) {
    const id = 'project_scale_' + index
    const name = '容量项目 ' + index
    const fixture = buildScaleAggregate({
      projectId: id,
      projectName: name,
      items: ITEMS_PER_PROJECT,
      events: EVENTS_PER_PROJECT,
      eventMaxEvents: RETAINED_EVENTS,
      sessionPrefix: 'session-' + id,
      startedAt: '2027-01-0' + (index + 1) + 'T00:00:00.000Z',
    })
    table.records.set('project/' + id, fixture.aggregate)
    projects.push({
      id,
      name,
      rootPath: fixture.aggregate.snapshot.project.rootPath,
      createdAt: AT,
      updatedAt: AT,
    })
    projectIds.push(id)
  }
  table.records.set(PROJECT_REGISTRY_KEY, {
    format: PROJECT_REGISTRY_FORMAT,
    schemaVersion: 1,
    projects,
    updatedAt: AT,
  })
  return { table, projects, projectIds }
}

async function collectAllPending(hub) {
  const items = []
  let cursor = null
  let pages = 0
  for (;;) {
    pages += 1
    if (pages > 50) throw new Error('全部项目分页超过预期页数。')
    const page = await hub.workbenchAll({
      inboxLimit: 20,
      itemLimit: 200,
      itemScope: 'pending',
      itemCursor: cursor ?? undefined,
    })
    items.push(...page.items)
    if (!page.itemPage.hasMore) {
      assert.equal(page.itemPage.nextCursor, null)
      break
    }
    assert.equal(typeof page.itemPage.nextCursor, 'string')
    cursor = page.itemPage.nextCursor
  }
  return { items, pages }
}

test('multi-project scale fixture opens five projects and paginates 1500 pending items without duplicates', async () => {
  const domain = new PersistentDomain()
  const { projectIds } = seedDomain(domain)
  const sessions = new FakeSessionAdapter()
  const hub = new ProjectHub({
    storageDomain: domain,
    sessions,
    projectId: DEFAULT_PROJECT_ID,
    projectName: '容量项目 0',
    clock: () => AT,
  })
  const openStarted = performance.now()
  await hub.open()
  const openMs = performance.now() - openStarted
  assert.equal(hub.runtimes.size, PROJECT_COUNT)
  assert.equal(hub.registry.projects.length, PROJECT_COUNT)
  assert.ok(openMs < 15_000, '打开 5 个项目耗时过长：' + openMs.toFixed(1) + 'ms')

  const listed = await hub.listProjects()
  assert.equal(listed.projects.length, PROJECT_COUNT)
  for (const project of listed.projects) {
    assert.equal(project.workItemCount, ITEMS_PER_PROJECT)
    assert.equal(project.revision, EVENTS_PER_PROJECT)
  }

  const listedCounts = await hub.workbenchAll({ inboxLimit: 1, itemLimit: 1, itemScope: 'pending' })
  assert.equal(listedCounts.totals.workItems, PROJECT_COUNT * ITEMS_PER_PROJECT)
  assert.equal(listedCounts.itemPage.total, PROJECT_COUNT * ITEMS_PER_PROJECT)

  const started = performance.now()
  const { items, pages } = await collectAllPending(hub)
  const paginateMs = performance.now() - started
  assert.equal(items.length, PROJECT_COUNT * ITEMS_PER_PROJECT)
  assert.equal(pages, 8)
  const keys = items.map(item => item.projectId + ':' + item.id)
  assert.equal(new Set(keys).size, items.length)
  const perProject = new Map(projectIds.map(id => [id, 0]))
  for (const item of items) {
    assert.equal(perProject.has(item.projectId), true)
    perProject.set(item.projectId, perProject.get(item.projectId) + 1)
    assert.equal(typeof item.projectName, 'string')
    assert.equal(item.projectName, '容量项目 ' + projectIds.indexOf(item.projectId))
    assert.equal(item.state, 'ready')
  }
  for (const count of perProject.values()) assert.equal(count, ITEMS_PER_PROJECT)
  assert.ok(paginateMs < 15_000, '分页读取耗时过长：' + paginateMs.toFixed(1) + 'ms')

  // Parallel writes across projects stay isolated: each project bumps only its
  // own revision and keeps its own work items.
  const writeStarted = performance.now()
  const writesPerProject = 10
  const results = await Promise.all(projectIds.map(async projectId => {
    const boot = await hub.bootstrap({ projectId })
    let revision = boot.revision
    for (let index = 0; index < writesPerProject; index += 1) {
      const result = await hub.submitCommand({
        type: 'policy.update',
        operationId: 'scale-policy-' + projectId + '-' + index,
        expectedRevision: revision,
        payload: { assignment: { mode: 'manual' } },
      }, projectId)
      assert.equal(result.revision, revision + 1)
      revision = result.revision
    }
    const after = await hub.bootstrap({ projectId })
    assert.equal(after.revision, boot.revision + writesPerProject)
    assert.equal(after.lastSeq, boot.lastSeq + writesPerProject)
    return { projectId, revision, workItems: Object.keys(after.snapshot.workItems).length }
  }))
  const writeMs = performance.now() - writeStarted
  assert.equal(results.length, PROJECT_COUNT)
  for (const result of results) {
    assert.equal(result.revision, EVENTS_PER_PROJECT + writesPerProject)
    assert.equal(result.workItems, ITEMS_PER_PROJECT)
  }
  const revisions = new Map(results.map(result => [result.projectId, result.revision]))
  for (const projectId of projectIds) {
    const project = (await hub.listProjects()).projects.find(item => item.id === projectId)
    assert.equal(project.revision, revisions.get(projectId))
  }
  assert.ok(writeMs < 10_000, '跨项目并行写入耗时过长：' + writeMs.toFixed(1) + 'ms')

  const afterWrites = await collectAllPending(hub)
  assert.equal(afterWrites.items.length, PROJECT_COUNT * ITEMS_PER_PROJECT)

  const snapshot = {
    openMs: Number(openMs.toFixed(1)),
    pages,
    paginateMs: Number(paginateMs.toFixed(1)),
    writeMs: Number(writeMs.toFixed(1)),
    projects: PROJECT_COUNT,
    items: PROJECT_COUNT * ITEMS_PER_PROJECT,
    eventsPerProject: EVENTS_PER_PROJECT,
    retainedEventsPerProject: RETAINED_EVENTS,
  }
  console.log('[multi-scale]', JSON.stringify(snapshot))
  await hub.close()

  // Reopen the same storage domain and confirm project count, revisions and
  // workbench totals survive the restart.
  const reopened = new ProjectHub({
    storageDomain: domain,
    sessions,
    projectId: DEFAULT_PROJECT_ID,
    projectName: '容量项目 0',
    clock: () => AT,
  })
  await reopened.open()
  const reopenedList = await reopened.listProjects()
  assert.equal(reopenedList.projects.length, PROJECT_COUNT)
  for (const projectId of projectIds) {
    const project = reopenedList.projects.find(item => item.id === projectId)
    assert.equal(project.revision, EVENTS_PER_PROJECT + writesPerProject)
    assert.equal(project.workItemCount, ITEMS_PER_PROJECT)
  }
  const reopenedPage = await reopened.workbenchAll({ inboxLimit: 20, itemLimit: 200, itemScope: 'pending' })
  assert.equal(reopenedPage.itemPage.total, PROJECT_COUNT * ITEMS_PER_PROJECT)
  assert.equal(reopenedPage.itemPage.returned, 200)
  await reopened.close()
})
