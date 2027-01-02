import {
  applyEventsInPlace,
  createEmptyState,
  assertProjectInvariants,
} from '../host/domain/model.js'
import { createEmptyAggregate, recoverProjectAggregate } from '../host/infra/commit-store.js'
import { compactAggregate, snapshotDigest } from '../host/infra/retention.js'

export const SCALE_DEFAULTS = Object.freeze({
  projectId: 'project_scale',
  projectName: '容量压测项目',
  items: 2000,
  events: 100_000,
  eventMaxEvents: 20_000,
  eventMaxAgeDays: 0,
  at: '2027-02-01T00:00:00.000Z',
  sessionPrefix: 'session-scale',
  startedAt: '2027-01-01T00:00:00.000Z',
})

function eventAt(seq) {
  return '2027-02-01T00:00:' + String(Math.floor(seq / 1000) % 60).padStart(2, '0') + '.' + String(seq % 1000).padStart(3, '0') + 'Z'
}

function makeEvent(projectId, seq, type, payload, at) {
  return {
    id: 'evt_scale_' + String(seq).padStart(6, '0'),
    projectId,
    seq,
    type,
    payload,
    actor: { kind: 'owner', id: 'owner' },
    at: at ?? eventAt(seq),
  }
}

/**
 * Build a deterministic capacity fixture through the real domain reducer.
 * The project has `items` work items and `events` accepted events; the last
 * `eventMaxEvents` events are retained and the rest are folded into a signed
 * base snapshot by compactAggregate(), exactly like the M3-1 retention path.
 */
export function buildScaleAggregate(options = {}) {
  const config = { ...SCALE_DEFAULTS, ...options }
  const { projectId, projectName, items, events, eventMaxEvents, eventMaxAgeDays, at, sessionPrefix, startedAt } = config
  if (!Number.isSafeInteger(items) || items < 1) throw new TypeError('items 必须是正整数。')
  if (!Number.isSafeInteger(events) || events < 8) throw new TypeError('events 必须至少为 8。')
  if (!Number.isSafeInteger(eventMaxEvents) || eventMaxEvents < 1 || eventMaxEvents > events) {
    throw new TypeError('eventMaxEvents 必须在 1 与 events 之间。')
  }
  const log = []
  let seq = 0
  const push = (type, payload, eventTime = at) => {
    seq += 1
    const event = makeEvent(projectId, seq, type, payload, eventTime ?? eventAt(seq))
    log.push(event)
    return event
  }
  push('project.created', {
    id: projectId,
    name: projectName,
    rootPath: '/tmp/' + projectId,
    policy: {
      assignment: { mode: 'manual' },
      retention: { eventMaxAgeDays, eventMaxEvents },
    },
  }, startedAt)
  push('objective.created', {
    id: 'objective_scale',
    title: '容量与恢复压测目标',
    brief: '2000 工作项 / 1e5 事件容量基线',
    risk: 'low',
  }, startedAt)
  push('seat.bound', {
    seatId: 'seat_scale_a',
    sessionId: sessionPrefix + '-a',
    label: '席位 A',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  }, startedAt)
  push('seat.bound', {
    seatId: 'seat_scale_b',
    sessionId: sessionPrefix + '-b',
    label: '席位 B',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  }, startedAt)
  for (let index = 0; index < items; index += 1) {
    const id = 'wi_' + String(index).padStart(5, '0')
    push('workItem.created', {
      id,
      objectiveId: 'objective_scale',
      title: '工作项 ' + String(index).padStart(5, '0'),
      brief: '容量压测工作项 ' + index,
      acceptanceCriteria: ['保存并恢复'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }, startedAt)
  }
  let filler = 0
  const minimum = seq
  if (events < minimum) throw new Error('events 太少，无法包含项目、席位与工作项事件。')
  while (seq < events) {
    filler += 1
    push('policy.updated', { review: { maxCycles: filler % 2 === 0 ? 1 : 2 } }, at)
  }

  const baseSeq = events - eventMaxEvents
  const baseState = createEmptyState()
  applyEventsInPlace(baseState, log.slice(0, baseSeq))
  assertProjectInvariants(baseState)
  const finalState = structuredClone(baseState)
  applyEventsInPlace(finalState, log.slice(baseSeq))
  assertProjectInvariants(finalState)

  const draft = createEmptyAggregate(projectId)
  draft.events = log
  draft.snapshot = finalState
  draft.lastSeq = events
  draft.commitSeq = events
  draft.committedAt = at
  const retention = compactAggregate(draft, {
    now: at,
    trigger: 'auto',
    policyRetention: { eventMaxAgeDays, eventMaxEvents },
  })
  if (!retention.compacted) throw new Error('容量夹具没有发生预期压缩。')
  const aggregate = retention.aggregate
  aggregate.snapshot = finalState
  aggregate.commitSeq = events
  aggregate.committedAt = at
  aggregate.readModel = null
  aggregate.outbox = []
  aggregate.timers = []
  aggregate.operations = []

  const recovered = recoverProjectAggregate(aggregate)
  if (snapshotDigest(recovered.snapshot) !== snapshotDigest(finalState)) {
    throw new Error('容量夹具恢复后的投影与预期不一致。')
  }
  return {
    aggregate,
    recovered,
    config,
    meta: {
      items,
      events,
      baseSeq: aggregate.baseSeq,
      retainedEvents: aggregate.events.length,
      compactedEvents: aggregate.retentionSummary?.compactedEvents ?? 0,
      fillerEvents: filler,
      snapshotBytes: Buffer.byteLength(JSON.stringify(aggregate.snapshot)),
      persistedBytes: Buffer.byteLength(JSON.stringify(aggregate)),
      baseSnapshotBytes: Buffer.byteLength(JSON.stringify(aggregate.baseSnapshot)),
      retainedEventsBytes: Buffer.byteLength(JSON.stringify(aggregate.events)),
    },
  }
}

export function buildScaleStorageDocument(aggregate, {
  domainName = 'dsh_session_matrix_next_core',
  tableName = 'projects',
} = {}) {
  return {
    unit: { name: domainName, version: 1 },
    global: null,
    tables: {
      [tableName]: {
        ['project/' + aggregate.projectId]: aggregate,
      },
    },
  }
}
