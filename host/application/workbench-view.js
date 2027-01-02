import { CommandError } from './errors.js'
import {
  AUTO_ENGINE_EVENT_FIELDS,
  AUTO_ENGINE_RETENTION_HOURS,
  budgetStatus,
  createDefaultPolicy,
} from '../domain/model.js'

export const WORKBENCH_DEFAULT_ITEM_LIMIT = 50
export const WORKBENCH_MAX_ITEM_LIMIT = 200
export const WORKBENCH_RECENT_RUN_LIMIT = 20
export const ALL_PROJECTS_DEFAULT_INBOX_LIMIT = 20
export const ALL_PROJECTS_MAX_INBOX_LIMIT = 50
export const ALL_PROJECTS_DEFAULT_ITEM_LIMIT = 50
export const ALL_PROJECTS_MAX_ITEM_LIMIT = 200
export const ALL_PROJECTS_ITEM_SCOPES = Object.freeze(['active', 'pending', 'done'])
export const ALL_PROJECTS_DEFAULT_SEAT_LIMIT = 50
export const ALL_PROJECTS_DEFAULT_AUTO_EVENT_LIMIT = 100

const ALL_PROJECTS_ITEM_SCOPE_STATES = {
  active: new Set(['assigned', 'running', 'review', 'blocked', 'waiting_human']),
  pending: new Set(['open', 'ready']),
  done: new Set(['done']),
}

const AUTO_ENGINE_HOUR_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}$/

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
    phase: item.phase ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

function minimalRun(run) {
  return {
    id: run.id,
    workItemId: run.workItemId,
    objectiveId: run.objectiveId ?? null,
    seatId: run.seatId,
    kind: run.kind,
    state: run.state,
    claimExpiresAt: run.claimExpiresAt ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  }
}

function stubInboxWorkItem(item) {
  return {
    id: item.id,
    title: item.title,
    state: item.state,
    objectiveId: item.objectiveId,
    requiredRole: item.requiredRole ?? null,
    phase: item.phase ?? null,
    waitingOn: item.waitingOn ?? null,
    dependencies: [...(item.dependencies ?? [])],
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

function stubExceptionRun(run) {
  const error = run?.error !== null && typeof run?.error === 'object'
    ? {
        code: typeof run.error.code === 'string' ? run.error.code : null,
        message: typeof run.error.message === 'string' ? run.error.message : null,
      }
    : null
  return { ...minimalRun(run), error }
}

/**
 * Parse the bounded inbox limit for the cross-project workbench read model.
 * The all-projects view only needs enough inbox rows to answer "what needs
 * me now"; it must never expand into every open exception across projects.
 */
export function parseAggregateInboxLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return ALL_PROJECTS_DEFAULT_INBOX_LIMIT
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CommandError('invalid_command', '全部项目收件箱参数 inboxLimit 必须是正整数。')
  }
  return Math.min(value, ALL_PROJECTS_MAX_INBOX_LIMIT)
}

export function parseAggregateItemLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return ALL_PROJECTS_DEFAULT_ITEM_LIMIT
  const value = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new CommandError('invalid_command', '全部项目工作项参数 itemLimit 必须是正整数。')
  }
  return Math.min(value, ALL_PROJECTS_MAX_ITEM_LIMIT)
}

export function parseAggregateItemScope(raw) {
  if (raw === undefined || raw === null || raw === '') return 'active'
  if (typeof raw !== 'string' || !ALL_PROJECTS_ITEM_SCOPES.includes(raw)) {
    throw new CommandError('invalid_command', '全部项目工作项状态必须是 active / pending / done。')
  }
  return raw
}

export function parseAggregateItemCursor(raw) {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string' || raw.length > 1200) {
    throw new CommandError('invalid_command', '全部项目工作项游标无效。')
  }
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
  } catch {
    throw new CommandError('invalid_command', '全部项目工作项游标无效。')
  }
  if (
    !Array.isArray(parsed)
    || parsed.length !== 3
    || typeof parsed[0] !== 'string'
    || typeof parsed[1] !== 'string'
    || typeof parsed[2] !== 'string'
  ) {
    throw new CommandError('invalid_command', '全部项目工作项游标无效。')
  }
  return { createdAt: parsed[0], id: parsed[1], projectId: parsed[2] }
}

export function encodeAggregateItemCursor(item) {
  return Buffer.from(JSON.stringify([
    item?.createdAt ?? '',
    item?.id ?? '',
    item?.projectId ?? '',
  ]), 'utf8').toString('base64url')
}

function autoEngineHourView(hour, bucket) {
  return {
    hour,
    at: hour + ':00:00.000Z',
    assigned: Number.isSafeInteger(bucket?.assigned) ? bucket.assigned : 0,
    reported: Number.isSafeInteger(bucket?.reported) ? bucket.reported : 0,
    reviewed: Number.isSafeInteger(bucket?.reviewed) ? bucket.reviewed : 0,
  }
}

/**
 * Persistent automatic-engine hourly counters. New projections keep the last
 * 48 UTC hour buckets in `snapshot.autoEngine.hours`; legacy compacted
 * snapshots without that field fall back to counting retained events in the
 * same 48-hour window so the workbench never regresses to an empty chart.
 */
export function buildAutoEngineView(aggregate, { now = new Date().toISOString() } = {}) {
  const snapshot = aggregate?.snapshot ?? {}
  const nowMs = Date.parse(now)
  const currentHourMs = Number.isFinite(nowMs)
    ? Math.floor(nowMs / 3_600_000) * 3_600_000
    : Math.floor(Date.now() / 3_600_000) * 3_600_000
  const cutoffMs = currentHourMs - (AUTO_ENGINE_RETENTION_HOURS - 1) * 3_600_000
  const windowStartKey = new Date(cutoffMs).toISOString().slice(0, 13)
  const windowEndKey = new Date(currentHourMs).toISOString().slice(0, 13)
  const stored = snapshot.autoEngine
  if (stored !== null && typeof stored === 'object' && stored.hours !== null && typeof stored.hours === 'object') {
    const hours = Object.entries(stored.hours)
      .filter(([hour]) => AUTO_ENGINE_HOUR_PATTERN.test(hour) && hour >= windowStartKey && hour <= windowEndKey)
      .map(([hour, bucket]) => autoEngineHourView(hour, bucket))
      .sort((left, right) => left.hour.localeCompare(right.hour))
    return {
      retentionHours: AUTO_ENGINE_RETENTION_HOURS,
      source: 'persisted',
      hours,
    }
  }
  const buckets = new Map()
  for (const event of Array.isArray(aggregate?.events) ? aggregate.events : []) {
    const field = AUTO_ENGINE_EVENT_FIELDS[event?.type]
    if (field === undefined) continue
    const atMs = Date.parse(event?.at)
    if (!Number.isFinite(atMs)) continue
    const hourMs = Math.floor(atMs / 3_600_000) * 3_600_000
    if (hourMs < cutoffMs || hourMs > currentHourMs) continue
    const hour = new Date(hourMs).toISOString().slice(0, 13)
    const bucket = buckets.get(hour) ?? { assigned: 0, reported: 0, reviewed: 0 }
    bucket[field] += 1
    buckets.set(hour, bucket)
  }
  return {
    retentionHours: AUTO_ENGINE_RETENTION_HOURS,
    source: 'events',
    hours: [...buckets.entries()]
      .map(([hour, bucket]) => autoEngineHourView(hour, bucket))
      .sort((left, right) => left.hour.localeCompare(right.hour)),
  }
}

/**
 * Merge per-project automatic-engine hour buckets for the all-projects view.
 * The caller passes each project's `buildAutoEngineView` result; counts are
 * summed by UTC hour and the aggregate source reports whether every project
 * is persisted, all fell back to events, or the set is mixed.
 */
export function mergeAutoEngineViews(views) {
  const list = Array.isArray(views) ? views : []
  const buckets = new Map()
  let persisted = 0
  let events = 0
  for (const view of list) {
    if (view?.source === 'persisted') persisted += 1
    else if (view?.source === 'events') events += 1
    for (const hour of Array.isArray(view?.hours) ? view.hours : []) {
      if (!AUTO_ENGINE_HOUR_PATTERN.test(hour?.hour)) continue
      const bucket = buckets.get(hour.hour) ?? { assigned: 0, reported: 0, reviewed: 0 }
      bucket.assigned += Number.isSafeInteger(hour.assigned) ? hour.assigned : 0
      bucket.reported += Number.isSafeInteger(hour.reported) ? hour.reported : 0
      bucket.reviewed += Number.isSafeInteger(hour.reviewed) ? hour.reviewed : 0
      buckets.set(hour.hour, bucket)
    }
  }
  const total = list.length
  const source = total > 0 && persisted === total
    ? 'persisted'
    : (total > 0 && events === total ? 'events' : 'mixed')
  return {
    retentionHours: AUTO_ENGINE_RETENTION_HOURS,
    source,
    hours: [...buckets.entries()]
      .map(([hour, bucket]) => autoEngineHourView(hour, bucket))
      .sort((left, right) => left.hour.localeCompare(right.hour)),
  }
}

/**
 * Project-scoped counts and open-exception metadata used by the hub to build
 * the read-only all-projects workbench. It deliberately omits work-item pages
 * and raw event payloads; the caller selects the globally bounded inbox rows
 * and then asks for bounded exception context per project.
 */
export function buildProjectWorkbenchScope(aggregate) {
  const snapshot = aggregate?.snapshot ?? {}
  const allItems = Object.values(snapshot.workItems ?? {})
  const allRuns = Object.values(snapshot.runs ?? {})
  const allSeats = Object.values(snapshot.seats ?? {})
  const activeRunBySeat = new Map()
  const activeReviewBySeat = new Map()
  for (const run of allRuns) {
    if (!ACTIVE_RUN_STATES.has(run.state)) continue
    activeRunBySeat.set(run.seatId, (activeRunBySeat.get(run.seatId) ?? 0) + 1)
    if (run.kind === 'review') {
      activeReviewBySeat.set(run.seatId, (activeReviewBySeat.get(run.seatId) ?? 0) + 1)
    }
  }
  const budget = budgetStatus(snapshot)
  const budgets = snapshot.policy?.budgets ?? createDefaultPolicy().budgets
  const projectBudget = budgets.project ?? createDefaultPolicy().budgets.project
  const stateCounts = {}
  for (const item of allItems) stateCounts[item.state] = (stateCounts[item.state] ?? 0) + 1
  const activeStates = new Set(['assigned', 'running', 'review', 'blocked', 'waiting_human'])
  const pendingStates = new Set(['open', 'ready'])
  let activeWorkItems = 0
  let pendingWorkItems = 0
  let doneWorkItems = 0
  for (const item of allItems) {
    if (activeStates.has(item.state)) activeWorkItems += 1
    else if (pendingStates.has(item.state)) pendingWorkItems += 1
    else if (item.state === 'done') doneWorkItems += 1
  }
  return {
    stateCounts,
    workItemCount: allItems.length,
    activeWorkItems,
    pendingWorkItems,
    doneWorkItems,
    activeRuns: allRuns.filter(run => ACTIVE_RUN_STATES.has(run.state)).length,
    seats: allSeats.filter(seat => seat.state !== 'removed').length,
    seatDetails: allSeats
      .filter(seat => seat.state !== 'removed')
      .map(seat => {
        const currentItem = seat.sessionWorkItemId
          ? snapshot.workItems?.[seat.sessionWorkItemId] ?? null
          : null
        return {
          id: seat.id,
          label: seat.label ?? seat.id,
          state: seat.state,
          roles: Array.isArray(seat.roles) ? [...seat.roles] : [],
          capacity: { maxRuns: seat.capacity?.maxRuns ?? 1 },
          quarantined: seat.quarantined === true,
          sessionWorkItemId: seat.sessionWorkItemId ?? null,
          currentWorkItemTitle: currentItem?.title ?? null,
          activeRuns: activeRunBySeat.get(seat.id) ?? 0,
          activeReviewRuns: activeReviewBySeat.get(seat.id) ?? 0,
          bindingEpoch: Number.isSafeInteger(seat.bindingEpoch) ? seat.bindingEpoch : 1,
          createdAt: seat.createdAt ?? null,
        }
      }),
    seatsInExecution: new Set(
      allRuns
        .filter(run => (
          ACTIVE_RUN_STATES.has(run.state)
          && run.kind !== 'review'
          && allSeats.some(seat => seat.id === run.seatId && seat.state !== 'removed')
        ))
        .map(run => run.seatId),
    ).size,
    seatsInReview: new Set(
      allRuns
        .filter(run => (
          ACTIVE_RUN_STATES.has(run.state)
          && run.kind === 'review'
          && allSeats.some(seat => seat.id === run.seatId && seat.state !== 'removed')
        ))
        .map(run => run.seatId),
    ).size,
    budget: {
      day: budget.usage.day ?? null,
      tokens: budget.usage.project.tokens ?? 0,
      dailyTokens: projectBudget.dailyTokens,
      wakeups: budget.usage.project.wakeups ?? 0,
      dailyWakeups: projectBudget.dailyWakeups,
      maxConcurrentRuns: projectBudget.maxConcurrentRuns,
      exhausted: budget.exhausted === true,
      warnings: budget.warnings.length,
      violations: budget.violations.length,
    },
    exceptions: Object.values(snapshot.exceptions ?? {})
      .filter(exception => exception.state === 'open'),
  }
}

function aggregateWorkItemView(snapshot, item) {
  return {
    id: item.id,
    title: item.title,
    state: item.state,
    objectiveId: item.objectiveId,
    objectiveTitle: snapshot.objectives?.[item.objectiveId]?.title ?? null,
    requiredRole: item.requiredRole ?? null,
    requiredCapabilities: Array.isArray(item.requiredCapabilities) ? [...item.requiredCapabilities] : [],
    phase: item.phase ?? null,
    taskType: item.taskType ?? null,
    waitingOn: item.waitingOn ?? null,
    dependencies: Array.isArray(item.dependencies) ? [...item.dependencies] : [],
    assigneeSeatId: item.assigneeSeatId ?? null,
    reviewerSeatId: item.reviewerSeatId ?? null,
    reviewCycles: Number.isSafeInteger(item.reviewCycles) ? item.reviewCycles : 0,
    createdAt: item.createdAt ?? null,
    updatedAt: item.updatedAt ?? null,
  }
}

/**
 * One project's contribution to the bounded all-projects work-item page.
 * The hub requests `limit + 1` rows from every project, merges them in
 * createdAt/id order and keeps one global cursor, so no project's full list
 * is ever returned.
 */
export function buildProjectItemPage(aggregate, { limit = ALL_PROJECTS_DEFAULT_ITEM_LIMIT, after = null, scope = 'active' } = {}) {
  const snapshot = aggregate?.snapshot ?? {}
  const projectId = snapshot.project?.id ?? ''
  const compareAll = (left, right) => (
    compareText(left?.createdAt, right?.createdAt)
    || compareText(left?.id, right?.id)
    || compareText(left?.projectId, right?.projectId)
  )
  const states = ALL_PROJECTS_ITEM_SCOPE_STATES[scope] ?? ALL_PROJECTS_ITEM_SCOPE_STATES.active
  const filtered = Object.values(snapshot.workItems ?? {})
    .filter(item => states.has(item.state))
    .map(item => ({ ...item, projectId: item.projectId ?? projectId }))
    .sort(compareAll)
  let start = 0
  if (after !== null && after !== undefined) {
    const index = filtered.findIndex(item => compareAll(item, after) > 0)
    start = index === -1 ? filtered.length : index
  }
  const page = filtered.slice(start, start + limit)
  return {
    items: page.map(item => aggregateWorkItemView(snapshot, item)),
    hasMore: start + page.length < filtered.length,
    total: filtered.length,
  }
}

/**
 * Bounded context for the selected all-projects inbox rows: the linked work
 * item, its direct dependencies (for dependency-cancelled summaries) and the
 * linked run with only its error message/code. Nothing here is a write path.
 */
export function buildExceptionContexts(aggregate, exceptionIds) {
  const wanted = new Set(Array.isArray(exceptionIds) ? exceptionIds : [])
  const snapshot = aggregate?.snapshot ?? {}
  const result = {}
  for (const exception of Object.values(snapshot.exceptions ?? {})) {
    if (!wanted.has(exception.id) || Object.hasOwn(result, exception.id)) continue
    const item = exception.workItemId ? snapshot.workItems?.[exception.workItemId] ?? null : null
    const run = exception.runId ? snapshot.runs?.[exception.runId] ?? null : null
    result[exception.id] = {
      workItem: item ? stubInboxWorkItem(item) : null,
      dependencies: item
        ? (item.dependencies ?? [])
            .map(id => snapshot.workItems?.[id])
            .filter(Boolean)
            .map(stubInboxWorkItem)
        : [],
      run: run ? stubExceptionRun(run) : null,
    }
  }
  return result
}

/**
 * Build a bounded workbench read model from the authoritative projection.
 * The full bootstrap remains available for compatibility and command
 * preparation; this view keeps the first screen under the capacity budget by
 * paging work items while returning the counts needed for progress, state
 * rails and capacity checks.
 */
export function buildWorkbenchView(aggregate, { itemLimit, itemCursor, focusItemId, now = new Date().toISOString() } = {}) {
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
    autoEngine: buildAutoEngineView(aggregate, { now }),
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
