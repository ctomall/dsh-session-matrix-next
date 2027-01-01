import { performance } from 'node:perf_hooks'
import { CommitStore } from '../../host/infra/commit-store.js'
import { ProjectActor } from '../../host/application/actor.js'
import { snapshotDigest } from '../../host/infra/retention.js'
import { AtomicFileStorage } from '../../tests-support/atomic-file-storage.mjs'

const FIXED_NOW = '2027-02-02T00:00:00.000Z'
const options = JSON.parse(process.argv[2] ?? '{}')
if (typeof options.file !== 'string' || options.file.length === 0) {
  throw new Error('m3-2 crash child requires options.file')
}

function makeActor(crashAt = null) {
  const storage = new AtomicFileStorage({
    file: options.file,
    crashAt,
    marker: crashAt === null ? null : (options.marker ?? null),
  })
  const store = new CommitStore({
    storage,
    projectId: options.projectId,
    now: () => FIXED_NOW,
  })
  return new ProjectActor({ store, clock: () => FIXED_NOW })
}

function command() {
  return {
    type: 'workItem.create',
    operationId: options.operationId,
    expectedRevision: options.baseRevision,
    payload: {
      id: options.itemId,
      objectiveId: options.objectiveId,
      title: options.title ?? '容量崩溃演练工作项',
      brief: '在 2000 工作项 / 100k 事件聚合上验证提交原子性',
      acceptanceCriteria: ['提交或恢复后事实一致'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    },
  }
}

function summarize(aggregate) {
  const events = aggregate.events ?? []
  let contiguous = events.length > 0 && events[0].seq === (aggregate.baseSeq ?? 0) + 1
  for (let index = 1; index < events.length && contiguous; index += 1) {
    if (events[index].seq !== events[index - 1].seq + 1) contiguous = false
  }
  const operations = aggregate.operations ?? []
  const matching = operations.filter(operation => operation.operationId === options.operationId)
  return {
    commitSeq: aggregate.commitSeq,
    lastSeq: aggregate.lastSeq,
    baseSeq: aggregate.baseSeq ?? 0,
    retainedEvents: events.length,
    compactedEvents: aggregate.retentionSummary?.compactedEvents ?? 0,
    compactions: aggregate.retentionSummary?.compactions ?? 0,
    items: Object.keys(aggregate.snapshot.workItems ?? {}).length,
    newItemExists: aggregate.snapshot.workItems?.[options.itemId] !== undefined,
    operationPresent: matching.length > 0,
    operationCount: matching.length,
    contiguousEvents: contiguous,
    firstEventSeq: events[0]?.seq ?? null,
    lastEventSeq: events[events.length - 1]?.seq ?? null,
    baseSnapshotDigestOk: (aggregate.baseSeq ?? 0) === 0
      ? true
      : aggregate.baseSnapshotHash === snapshotDigest(aggregate.baseSnapshot),
    snapshotDigest: snapshotDigest(aggregate.snapshot),
    outbox: aggregate.outbox?.length ?? 0,
    timers: aggregate.timers?.length ?? 0,
  }
}

function output(value) {
  process.stdout.write(JSON.stringify(value) + '\n')
}

async function main() {
  if (options.scenario === 'crash') {
    const actor = makeActor(options.crashAt ?? null)
    const openStarted = performance.now()
    await actor.open()
    const openMs = Math.round(performance.now() - openStarted)
    await actor.submit(command())
    output({ scenario: 'crash', completed: true, openMs })
    return
  }
  if (options.scenario === 'retry') {
    const actor = makeActor()
    const openStarted = performance.now()
    await actor.open()
    const openMs = Math.round(performance.now() - openStarted)
    const before = summarize(actor.store.peek())
    const retryStarted = performance.now()
    const result = await actor.submit(command())
    const retryMs = Math.round(performance.now() - retryStarted)
    const after = summarize(actor.store.peek())
    output({
      scenario: 'retry',
      openMs,
      retryMs,
      result: {
        operationId: result.operationId,
        revision: result.revision,
        lastSeq: result.lastSeq,
        replayed: result.replayed,
        eventIds: result.eventIds,
      },
      before,
      after,
    })
    return
  }
  if (options.scenario === 'memory') {
    const actor = makeActor()
    const openStarted = performance.now()
    await actor.open()
    const openMs = Math.round(performance.now() - openStarted)
    if (typeof global.gc === 'function') global.gc()
    const memory = process.memoryUsage()
    output({
      scenario: 'memory',
      openMs,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      rss: memory.rss,
      external: memory.external,
      items: Object.keys(actor.store.peek().snapshot.workItems ?? {}).length,
      retainedEvents: actor.store.peek().events.length,
      baseSeq: actor.store.peek().baseSeq,
    })
    return
  }
  throw new Error('unknown scenario: ' + String(options.scenario))
}

await main()
