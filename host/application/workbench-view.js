import { CommandError } from './errors.js'
import { budgetStatus } from '../domain/model.js'

export const WORKBENCH_DEFAULT_ITEM_LIMIT = 50
export const WORKBENCH_MAX_ITEM_LIMIT = 200
export const WORKBENCH_RECENT_RUN_LIMIT = 20

const ACTIVE_RUN_STATES = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])

function compareText(left, right) {
  return String(left ?? '').localeCompare(String(right ?? ''))
}

function compareItems(left, right) {
  return compareText(left?.createdAt, right?.createdAt) || compareText(left?.id, right?.id)
}

function sortItems(items) {
  return [...items].sort(compareItems)
}

function parseItemLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return WORKBENCH_DEFAULT_ITEM_LIMIT
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CommandError('invalid_command', '工作台分页参数 itemLimit 必须是正整数。')
  }
  return Math.min(value, WORKBENCH_MAX_ITEM_LIMIT)
}

function encodeCursor(item) {
  return Buffer.from(JSON.stringify([item?.createdAt ?? '', item?.id ?? '']), 'utf8').toString('base64url')
}

function decodeCursor(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string' || raw.length > 1200) {
    throw new CommandError('invalid_command', '工作台分页游标无效。')
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    throw new CommandError('invalid_command', '工作台分页游标无效。')
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string') {
    throw new CommandError('invalid_command', '工作台分页游标无效。')
  }
  return { createdAt: parsed[0], id: parsed[1] }
}

function stubWorkItem(item) {
  return {
    id: item.id,
    title: item.title,
    state: item.state,
    objectiveId: item.objectiveId,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

function minimalRun(run) {
  return {
    id: run.id,
    workItemId: run.workItemId,
    seatId: run.seatId,
    kind: run.kind,
    state: run.state,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  }
}

/**
 * Build a bounded workbench read model from the authoritative projection.
 * The full bootstrap remains available for compatibility and command
 * preparation; this view keeps the first screen under the capacity budget by
 * paging work items while returning the counts needed for progress, state
 * rails and capacity checks.
 */
export function buildWorkbenchView(aggregate, { itemLimit, itemCursor, focusItemId } = {}) {
  const snapshot = aggregate?.snapshot ?? {}
  const limit = parseItemLimit(itemLimit)
  const cursor = decodeCursor(itemCursor)
  const allItems = sortItems(Object.values(snapshot.workItems ?? {}))
  const allRuns = sortItems(Object.values(snapshot.runs ?? {}))
  const runsById = new Map(allRuns.map(run => [run.id, run]))
  const allObjectives = sortItems(Object.values(snapshot.objectives ?? {}))
  const allSeats = sortItems(Object.values(snapshot.seats ?? {}))

  let start = 0
  let focusFound = null
  if (typeof focusItemId === 'string' && focusItemId.length > 0) {
    const index = allItems.findIndex(item => item.id === focusItemId)
    if (index >= 0) {
      // Keep the focused item in the middle of the page when possible and
      // align the final page to the end so a newly created item still shows
      // its surrounding work items.
      start = Math.max(0, Math.min(index - Math.floor(limit / 2), allItems.length - limit))
      focusFound = focusItemId
    }
  } else if (cursor !== null) {
    const index = allItems.findIndex(item => compareItems(item, cursor) > 0)
    start = index < 0 ? allItems.length : index
  }
  const pageItems = allItems.slice(start, start + limit)
  const pageItemIds = new Set(pageItems.map(item => item.id))
  const hasMore = start + pageItems.length < allItems.length
  const nextCursor = hasMore && pageItems.length > 0 ? encodeCursor(pageItems[pageItems.length - 1]) : null

  const openExceptions = Object.values(snapshot.exceptions ?? {})
    .filter(exception => exception.state === 'open')

  const relatedWorkItems = {}
  const addStub = id => {
    if (!id || pageItemIds.has(id) || relatedWorkItems[id]) return
    const item = snapshot.workItems?.[id]
    if (item) relatedWorkItems[id] = stubWorkItem(item)
  }
  for (const item of pageItems) {
    for (const dependencyId of item.dependencies ?? []) addStub(dependencyId)
  }
  for (const exception of openExceptions) addStub(exception.workItemId)

  const includedRuns = new Map()
  const addRun = run => {
    if (run) includedRuns.set(run.id, run)
  }
  for (const item of pageItems) {
    const runIds = item.runIds ?? []
    if (runIds.length > 0) addRun(runsById.get(runIds[runIds.length - 1]))
    for (let index = runIds.length - 1; index >= 0; index -= 1) {
      const run = runsById.get(runIds[index])
      if (run?.kind === 'review') {
        addRun(run)
        break
      }
    }
  }
  for (const run of allRuns) {
    if (ACTIVE_RUN_STATES.has(run.state)) addRun(run)
  }
  for (const exception of openExceptions) {
    if (exception.runId) addRun(runsById.get(exception.runId))
  }
  for (const run of allRuns.slice(-WORKBENCH_RECENT_RUN_LIMIT)) addRun(run)
  const runs = [...includedRuns.values()]
  for (const run of runs) addStub(run.workItemId)

  const verdicts = {}
  for (const run of runs) {
    if (run.kind !== 'review') continue
    const verdict = snapshot.verdicts?.[run.id]
    if (verdict !== undefined) verdicts[run.id] = verdict
  }

  const stateCounts = {}
  for (const item of allItems) stateCounts[item.state] = (stateCounts[item.state] ?? 0) + 1
  const objectiveCounts = {}
  for (const objective of allObjectives) objectiveCounts[objective.id] = { total: 0, done: 0 }
  for (const item of allItems) {
    const bucket = objectiveCounts[item.objectiveId] ?? (objectiveCounts[item.objectiveId] = { total: 0, done: 0 })
    bucket.total += 1
    if (item.state === 'done') bucket.done += 1
  }
  const activeBySeat = {}
  let activeRuns = 0
  for (const run of allRuns) {
    if (!ACTIVE_RUN_STATES.has(run.state)) continue
    activeRuns += 1
    if (run.seatId) activeBySeat[run.seatId] = (activeBySeat[run.seatId] ?? 0) + 1
  }
  const outbox = (aggregate?.outbox ?? []).filter(effect => effect.state === 'pending' || effect.state === 'inflight')
  const outboxStates = { pending: 0, inflight: 0, failed: 0, done: 0, total: (aggregate?.outbox ?? []).length }
  for (const effect of aggregate?.outbox ?? []) {
    if (Object.hasOwn(outboxStates, effect.state)) outboxStates[effect.state] += 1
  }
  const timers = aggregate?.timers ?? []
  const activeTimers = timers.filter(timer => timer.firedAt === null || timer.firedAt === undefined).length

  const viewSnapshot = {
    schemaVersion: snapshot.schemaVersion,
    project: snapshot.project,
    policy: snapshot.policy,
    objectives: Object.fromEntries(allObjectives.map(objective => [objective.id, objective])),
    plans: {},
    seats: Object.fromEntries(allSeats.map(seat => [seat.id, seat])),
    workItems: Object.fromEntries(pageItems.map(item => [item.id, item])),
    relatedWorkItems,
    runs: Object.fromEntries(runs.map(run => [run.id, minimalRun(run)])),
    reports: {},
    verdicts,
    exceptions: Object.fromEntries(openExceptions.map(exception => [exception.id, exception])),
    budgetUsage: snapshot.budgetUsage,
    lastSeq: snapshot.lastSeq,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
  }

  return {
    project: snapshot.project,
    revision: aggregate.commitSeq,
    lastSeq: aggregate.lastSeq,
    snapshot: viewSnapshot,
    outbox,
    timers: [],
    budget: budgetStatus(snapshot),
    page: {
      view: 'workbench',
      limit,
      total: allItems.length,
      returned: pageItems.length,
      offset: start,
      hasMore,
      nextCursor,
      focusItemId: focusFound,
      sort: 'createdAt,id',
    },
    counts: {
      objectives: allObjectives.length,
      workItems: {
        total: allItems.length,
        byState: stateCounts,
        byObjective: objectiveCounts,
      },
      runs: {
        total: allRuns.length,
        active: activeRuns,
        activeBySeat,
        shown: runs.length,
      },
      exceptions: { open: openExceptions.length },
      outbox: outboxStates,
      timers: { total: timers.length, active: activeTimers },
      pendingDelivery: outboxStates.pending + outboxStates.inflight,
    },
  }
}
