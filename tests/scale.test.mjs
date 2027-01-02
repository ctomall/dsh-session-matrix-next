import test from 'node:test'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  applyEvent,
  applyEvents,
  createEmptyState,
} from '../host/domain/model.js'
import { recoverProjectAggregate } from '../host/infra/commit-store.js'
import { snapshotDigest } from '../host/infra/retention.js'
import { buildWorkbenchView } from '../host/application/workbench-view.js'
import { buildScaleAggregate } from '../tests-support/scale-fixture.mjs'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

const PROJECT = 'project_tiny'
const AT = '2027-02-01T00:00:00.000Z'

function tinyEvents() {
  const specs = [
    ['project.created', { id: PROJECT, name: '小项目', rootPath: '/tmp/tiny', policy: { assignment: { mode: 'manual' } } }],
    ['objective.created', { id: 'objective_tiny', title: '目标', brief: '', risk: 'low' }],
    ['seat.bound', { seatId: 'seat_tiny', sessionId: 'session-tiny', label: '席位', roles: ['backend'], capacity: { maxRuns: 1 } }],
    ['workItem.created', {
      id: 'wi_tiny_0',
      objectiveId: 'objective_tiny',
      title: '工作项',
      brief: '',
      acceptanceCriteria: ['完成'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }],
  ]
  return specs.map(([type, payload], index) => ({
    id: 'evt_tiny_' + index,
    projectId: PROJECT,
    seq: index + 1,
    type,
    payload,
    actor: { kind: 'owner', id: 'owner' },
    at: AT,
  }))
}

let smallFixture = null
function small() {
  if (smallFixture === null) {
    smallFixture = buildScaleAggregate({
      projectId: 'project_small_scale',
      projectName: '小容量夹具',
      items: 120,
      events: 400,
      eventMaxEvents: 300,
    })
  }
  return smallFixture
}

test('batch event replay matches sequential applyEvent and leaves the input untouched on errors', () => {
  const events = tinyEvents()
  const single = events.reduce((state, event) => applyEvent(state, event), createEmptyState())
  const batch = applyEvents(createEmptyState(), events)
  assert.deepEqual(batch, single)
  assert.equal(batch.lastSeq, events.length)

  const unchanged = applyEvents(batch, [events[0]])
  assert.equal(unchanged, batch)

  const before = applyEvents(createEmptyState(), events)
  const beforeDigest = snapshotDigest(before)
  assert.throws(
    () => applyEvents(before, [{ ...events[1], seq: 99 }]),
    error => error.code === 'sequence_gap',
  )
  assert.equal(snapshotDigest(before), beforeDigest)
})

test('workbench view pages work items with stable cursors, focus and counts', () => {
  const { aggregate } = small()
  const first = buildWorkbenchView(aggregate, { itemLimit: 50 })
  assert.equal(first.page.total, 120)
  assert.equal(first.page.returned, 50)
  assert.equal(first.page.offset, 0)
  assert.equal(first.page.hasMore, true)
  assert.equal(typeof first.page.nextCursor, 'string')
  assert.equal(first.counts.workItems.total, 120)
  assert.equal(first.counts.workItems.byObjective.objective_scale.total, 120)
  assert.equal(first.counts.workItems.byObjective.objective_scale.done, 0)
  assert.equal(first.counts.objectives, 1)
  assert.equal(first.snapshot.objectives.objective_scale.title, '容量与恢复压测目标')
  assert.deepEqual(Object.keys(first.snapshot.workItems), Array.from({ length: 50 }, (_, index) => 'wi_' + String(index).padStart(5, '0')))

  const second = buildWorkbenchView(aggregate, { itemLimit: 50, itemCursor: first.page.nextCursor })
  assert.equal(second.page.offset, 50)
  assert.equal(second.page.returned, 50)
  assert.equal(Object.keys(second.snapshot.workItems)[0], 'wi_00050')
  assert.equal(Object.keys(second.snapshot.workItems)[49], 'wi_00099')
  assert.equal(second.page.hasMore, true)

  const third = buildWorkbenchView(aggregate, { itemLimit: 50, itemCursor: second.page.nextCursor })
  assert.equal(third.page.offset, 100)
  assert.equal(third.page.returned, 20)
  assert.equal(third.page.hasMore, false)
  assert.equal(third.page.nextCursor, null)
  const seen = new Set([
    ...Object.keys(first.snapshot.workItems),
    ...Object.keys(second.snapshot.workItems),
    ...Object.keys(third.snapshot.workItems),
  ])
  assert.equal(seen.size, 120)

  const focused = buildWorkbenchView(aggregate, { itemLimit: 50, focusItemId: 'wi_00070' })
  assert.equal(focused.page.offset, 45)
  assert.equal(focused.page.focusItemId, 'wi_00070')
  assert.equal(Object.keys(focused.snapshot.workItems)[0], 'wi_00045')
  assert.equal(focused.snapshot.workItems.wi_00070.title, '工作项 00070')
  assert.equal(focused.page.total, 120)

  const focusedTail = buildWorkbenchView(aggregate, { itemLimit: 50, focusItemId: 'wi_00119' })
  assert.equal(focusedTail.page.offset, 70)
  assert.equal(focusedTail.page.returned, 50)
  assert.equal(focusedTail.page.hasMore, false)
  assert.equal(focusedTail.snapshot.workItems.wi_00119.title, '工作项 00119')

  const missingFocus = buildWorkbenchView(aggregate, { itemLimit: 50, focusItemId: 'wi_does_not_exist' })
  assert.equal(missingFocus.page.offset, 0)
  assert.equal(missingFocus.page.focusItemId, null)

  const clamped = buildWorkbenchView(aggregate, { itemLimit: 10_000 })
  assert.equal(clamped.page.limit, 200)
  assert.equal(clamped.page.returned, 120)
  assert.equal(clamped.page.hasMore, false)

  assert.throws(
    () => buildWorkbenchView(aggregate, { itemLimit: 0 }),
    error => error.code === 'invalid_command',
  )
  assert.throws(
    () => buildWorkbenchView(aggregate, { itemLimit: 50, itemCursor: 'not-a-cursor' }),
    error => error.code === 'invalid_command',
  )
})

test('workbench view includes related dependency stubs, active runs and open exceptions', () => {
  const { aggregate } = small()
  const clone = structuredClone(aggregate)
  clone.snapshot.workItems.wi_00060.dependencies = ['wi_00000']
  clone.snapshot.runs = {
    run_active: {
      id: 'run_active',
      workItemId: 'wi_00010',
      seatId: 'seat_scale_a',
      kind: 'execute',
      state: 'active',
      createdAt: '2027-02-02T00:00:00.000Z',
      updatedAt: '2027-02-02T00:00:00.000Z',
    },
  }
  clone.snapshot.exceptions = {
    exception_open: {
      id: 'exception_open',
      projectId: clone.projectId,
      kind: 'gate',
      state: 'open',
      workItemId: 'wi_00115',
      runId: null,
      reason: '等待批准',
      options: ['approve', 'reject'],
      createdAt: '2027-02-02T00:00:00.000Z',
      updatedAt: '2027-02-02T00:00:00.000Z',
    },
  }
  const first = buildWorkbenchView(clone, { itemLimit: 50 })
  const second = buildWorkbenchView(clone, { itemLimit: 50, itemCursor: first.page.nextCursor })
  assert.equal(second.snapshot.workItems.wi_00060.dependencies[0], 'wi_00000')
  assert.equal(second.snapshot.relatedWorkItems.wi_00000.title, '工作项 00000')
  assert.equal(second.snapshot.relatedWorkItems.wi_00115.title, '工作项 00115')
  assert.equal(second.snapshot.relatedWorkItems.wi_00010.title, '工作项 00010')
  assert.equal(second.snapshot.exceptions.exception_open.state, 'open')
  assert.equal(second.counts.exceptions.open, 1)
  assert.equal(second.counts.runs.total, 1)
  assert.equal(second.counts.runs.active, 1)
  assert.deepEqual(second.counts.runs.activeBySeat, { seat_scale_a: 1 })
  assert.equal(second.snapshot.runs.run_active.state, 'active')
  assert.equal(second.outbox.length, 0)
})

test('2000 work items and 100k events recover under the capacity budget', () => {
  const startedAt = performance.now()
  const fixture = buildScaleAggregate()
  const buildMs = performance.now() - startedAt
  const { aggregate, meta } = fixture
  assert.equal(meta.items, 2000)
  assert.equal(meta.events, 100_000)
  assert.equal(aggregate.events.length, 20_000)
  assert.equal(aggregate.baseSeq, 80_000)
  assert.equal(aggregate.retentionSummary.compactedEvents, 80_000)
  assert.equal(meta.snapshotBytes < 2 * 1024 * 1024, true)
  assert.equal(meta.persistedBytes < 10 * 1024 * 1024, true)
  assert.equal(meta.retainedEventsBytes < 5 * 1024 * 1024, true)

  const recoveryStarted = performance.now()
  const recovered = recoverProjectAggregate(aggregate)
  const recoveryMs = performance.now() - recoveryStarted
  assert.equal(Object.keys(recovered.snapshot.workItems).length, 2000)
  assert.equal(recovered.events.length, 20_000)
  assert.equal(recovered.baseSeq, 80_000)
  assert.equal(snapshotDigest(recovered.snapshot), snapshotDigest(aggregate.snapshot))
  assert.equal(recoveryMs < 10_000, true, '恢复耗时 ' + recoveryMs + 'ms 超过 10s 目标')

  const view = buildWorkbenchView(aggregate, { itemLimit: 50 })
  const viewBytes = Buffer.byteLength(JSON.stringify(view))
  assert.equal(view.page.total, 2000)
  assert.equal(view.page.returned, 50)
  assert.equal(view.page.hasMore, true)
  assert.equal(viewBytes < 200 * 1024, true, '工作台首屏载荷 ' + viewBytes + ' 字节超过 200KB 目标')
  assert.equal(view.counts.workItems.total, 2000)
  assert.equal(view.counts.workItems.byObjective.objective_scale.total, 2000)
  console.log('[scale] fixture build ' + buildMs.toFixed(0) + 'ms, recovery ' + recoveryMs.toFixed(0) + 'ms, view ' + viewBytes + ' bytes')
})

test('CoreService exposes the bounded workbench view and diagnostics options without changing full bootstrap', async () => {
  const engine = new CoreService({
    storageDomain: new FakeStorageDomain(),
    sessions: new FakeSessionAdapter(),
    projectId: 'project_view',
    projectName: 'View project',
    rootPath: '/tmp/view',
  })
  await engine.open()
  const initial = await engine.bootstrap()
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_view_objective',
    expectedRevision: initial.revision,
    payload: { title: '目标', brief: '', risk: 'low' },
  })
  let revision = objective.revision
  for (let index = 0; index < 3; index += 1) {
    const result = await engine.submitCommand({
      type: 'workItem.create',
      operationId: 'op_view_item_' + index,
      expectedRevision: revision,
      payload: {
        objectiveId: objective.data.objectiveId,
        title: '工作项 ' + index,
        brief: '',
        acceptanceCriteria: ['完成'],
        requiredRole: 'backend',
        dependencies: [],
        risk: 'low',
        requiresApproval: false,
      },
    })
    revision = result.revision
  }
  const full = await engine.bootstrap()
  assert.equal(Object.keys(full.snapshot.workItems).length, 3)
  assert.equal(full.page, undefined)
  assert.equal(full.snapshot.relatedWorkItems, undefined)

  const view = await engine.bootstrap({ view: 'workbench', itemLimit: '2' })
  assert.equal(view.page.total, 3)
  assert.equal(view.page.returned, 2)
  assert.equal(view.page.hasMore, true)
  assert.equal(Object.keys(view.snapshot.workItems).length, 2)
  assert.equal(Object.keys(full.snapshot.workItems).length, 3)
  assert.equal(view.counts.workItems.total, 3)
  assert.equal(view.counts.workItems.byObjective[objective.data.objectiveId].total, 3)

  const next = await engine.bootstrap({ view: 'workbench', itemLimit: '2', itemCursor: view.page.nextCursor })
  assert.equal(next.page.returned, 1)
  assert.equal(next.page.hasMore, false)

  const diagnostics = await engine.diagnostics({ includeOptions: true })
  assert.equal(diagnostics.workItemOptions.length, 3)
  assert.equal(diagnostics.workItemOptions[0].title, '工作项 0')

  await assert.rejects(
    () => engine.bootstrap({ view: 'unknown' }),
    error => error.code === 'invalid_command',
  )
  await assert.rejects(
    () => engine.bootstrap({ view: 'workbench', itemLimit: 0 }),
    error => error.code === 'invalid_command',
  )
})

test('workbench view exposes persisted auto-engine hour buckets with legacy event fallback', () => {
  const projectId = 'project_auto_engine'
  const at = '2027-02-01T00:00:00.000Z'
  const specs = [
    ['project.created', { id: projectId, name: '自动引擎视图', rootPath: '/tmp/auto-view', policy: { assignment: { mode: 'manual' } } }],
    ['objective.created', { id: 'objective_auto', title: '自动引擎目标', brief: '', risk: 'low' }],
    ['seat.bound', { seatId: 'seat_auto', sessionId: 'session-auto', label: '自动引擎席', roles: ['backend'], capacity: { maxRuns: 1 } }],
    ['workItem.created', {
      id: 'wi_auto_0',
      objectiveId: 'objective_auto',
      title: '自动引擎工作项',
      brief: '',
      acceptanceCriteria: ['完成'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }],
    ['workItem.assigned', { id: 'wi_auto_0', runId: 'run_auto_0', seatId: 'seat_auto' }],
  ]
  const events = specs.map(([type, payload], index) => ({
    id: 'evt_auto_' + index,
    projectId,
    seq: index + 1,
    type,
    payload,
    actor: { kind: 'owner', id: 'owner' },
    at,
  }))
  const snapshot = applyEvents(createEmptyState(), events)
  const aggregate = {
    projectId,
    commitSeq: events.length,
    lastSeq: events.length,
    events,
    snapshot,
    outbox: [],
    timers: [],
  }
  const expected = [{
    hour: '2027-02-01T00',
    at: '2027-02-01T00:00:00.000Z',
    assigned: 1,
    reported: 0,
    reviewed: 0,
  }]
  const view = buildWorkbenchView(aggregate, { itemLimit: 50, now: at })
  assert.equal(view.autoEngine.source, 'persisted')
  assert.equal(view.autoEngine.retentionHours, 48)
  assert.deepEqual(view.autoEngine.hours, expected)

  const legacy = structuredClone(aggregate)
  delete legacy.snapshot.autoEngine
  const fallback = buildWorkbenchView(legacy, { itemLimit: 50, now: at })
  assert.equal(fallback.autoEngine.source, 'events')
  assert.equal(fallback.autoEngine.retentionHours, 48)
  assert.deepEqual(fallback.autoEngine.hours, expected)
})
