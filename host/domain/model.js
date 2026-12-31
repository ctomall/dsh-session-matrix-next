import { DomainError } from './errors.js'

export const SCHEMA_VERSION = 1

export const WORK_ITEM_STATES = [
  'open',
  'ready',
  'assigned',
  'running',
  'review',
  'blocked',
  'waiting_human',
  'done',
  'cancelled',
  'superseded',
]

export const TERMINAL_WORK_ITEM_STATES = ['done', 'cancelled', 'superseded']

export const WAITING_ON_KINDS = [
  'dependency',
  'gate',
  'assignment',
  'run',
  'review',
  'input',
  'retry',
  'paused',
]

export const RUN_STATES = [
  'queued',
  'dispatching',
  'delivered',
  'active',
  'reported',
  'settled',
  'failed',
  'cancelled',
]

export const TERMINAL_RUN_STATES = ['settled', 'failed', 'cancelled']
export const RUN_KINDS = ['execute', 'review', 'plan']
export const RISK_LEVELS = ['low', 'medium', 'high']
export const ASSIGNMENT_MODES = ['auto', 'manual']

export const DEFAULT_ROLE_CATALOG = Object.freeze([
  Object.freeze({ id: 'backend', capabilities: Object.freeze(['execute', 'implementation', 'backend', 'testing']) }),
  Object.freeze({ id: 'frontend', capabilities: Object.freeze(['execute', 'implementation', 'frontend', 'testing']) }),
  Object.freeze({ id: 'qa', capabilities: Object.freeze(['execute', 'qa', 'testing']) }),
  Object.freeze({ id: 'review', capabilities: Object.freeze(['review', 'testing']) }),
  Object.freeze({ id: 'coordinator', capabilities: Object.freeze(['plan', 'coordination']) }),
  Object.freeze({ id: 'member', capabilities: Object.freeze(['execute', 'implementation']) }),
])

export const ROLE_CATALOG_LIMITS = Object.freeze({
  maxRoles: 32,
  maxRoleIdLength: 80,
  maxCapabilitiesPerRole: 20,
  maxCapabilityLength: 80,
})

export const PLAN_LIMITS = Object.freeze({
  maxItems: 20,
  maxKeyLength: 80,
  maxTitleLength: 160,
  maxBriefLength: 4000,
  maxAcceptanceCriteria: 10,
  maxAcceptanceCriterionLength: 500,
  maxDependencies: 20,
  maxDependencyLength: 80,
  maxRoleLength: 80,
  maxRequiredCapabilities: 10,
  maxCapabilityLength: 80,
})

export const REPORT_CHECK_STATUSES = Object.freeze(['pass', 'fail', 'skipped'])

export const REPORT_LIMITS = Object.freeze({
  maxSummaryLength: 4000,
  maxArtifacts: 20,
  maxArtifactPathLength: 500,
  maxArtifactDescriptionLength: 500,
  maxChecks: 20,
  maxCheckNameLength: 120,
  maxCheckDetailLength: 1000,
  maxBlockedReasonLength: 2000,
  maxIdempotencyKeyLength: 200,
})

export const REVIEW_LIMITS = Object.freeze({
  maxFindings: 20,
  maxFindingLength: 1000,
  maxSeverityLength: 80,
  maxIdempotencyKeyLength: 200,
})

const PLAN_FIELDS = new Set(['planId', 'objectiveId', 'items'])
const PLAN_ITEM_FIELDS = new Set([
  'key',
  'workItemId',
  'title',
  'brief',
  'acceptanceCriteria',
  'requiredRole',
  'requiredCapabilities',
  'dependencies',
  'risk',
])
const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const ROLE_FIELDS = new Set(['id', 'capabilities'])
const REPORT_FIELDS = new Set([
  'status',
  'summary',
  'artifacts',
  'checks',
  'blockedReason',
  'idempotencyKey',
])
const REPORT_ARTIFACT_FIELDS = new Set(['path', 'description'])
const REPORT_CHECK_FIELDS = new Set(['name', 'status', 'detail'])
const REPORT_CHECK_STATUS_SET = new Set(REPORT_CHECK_STATUSES)
const REVIEW_COMPLETED_FIELDS = new Set([
  'workItemId',
  'reviewRunId',
  'verdict',
  'findings',
  'severity',
  'idempotencyKey',
])

const WORK_ITEM_STATE_SET = new Set(WORK_ITEM_STATES)
const TERMINAL_WORK_ITEM_STATE_SET = new Set(TERMINAL_WORK_ITEM_STATES)
const RUN_STATE_SET = new Set(RUN_STATES)
const TERMINAL_RUN_STATE_SET = new Set(TERMINAL_RUN_STATES)
const RUN_KIND_SET = new Set(RUN_KINDS)
const RISK_LEVEL_SET = new Set(RISK_LEVELS)
const ASSIGNMENT_MODE_SET = new Set(ASSIGNMENT_MODES)
const WAITING_ON_KIND_SET = new Set(WAITING_ON_KINDS)

const WAITING_KINDS_BY_WORK_ITEM_STATE = {
  open: ['dependency'],
  ready: ['assignment'],
  assigned: ['run'],
  running: ['run'],
  review: ['review'],
  blocked: ['input'],
  waiting_human: ['gate', 'input'],
}

const ACTIVE_RUN_STATES = new Set(RUN_STATES.filter(state => !TERMINAL_RUN_STATE_SET.has(state)))

function fail(code, message) {
  throw new DomainError(code, message)
}

function assert(condition, code, message) {
  if (!condition) fail(code, message)
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function assertNonEmptyString(value, label) {
  assert(typeof value === 'string' && value.trim().length > 0, 'invalid_payload', label + ' 必须是非空字符串。')
}

function assertString(value, label) {
  assert(typeof value === 'string', 'invalid_payload', label + ' 必须是字符串。')
}

function assertStringArray(value, label, { allowEmpty = true } = {}) {
  assert(Array.isArray(value), 'invalid_payload', label + ' 必须是数组。')
  if (!allowEmpty) assert(value.length > 0, 'invalid_payload', label + ' 不能为空。')
  for (const entry of value) assertNonEmptyString(entry, label + ' 的每一项')
}

function assertUniqueStrings(value, label) {
  assertStringArray(value, label)
  assert(new Set(value).size === value.length, 'invalid_payload', label + ' 不能包含重复项。')
}

function assertPlainObject(value, label) {
  assert(isPlainObject(value), 'invalid_payload', label + ' 必须是对象。')
}

function cloneDefaultRoleCatalog() {
  return DEFAULT_ROLE_CATALOG.map(role => ({ id: role.id, capabilities: [...role.capabilities] }))
}

function normalizeRoleCatalog(value) {
  assert(Array.isArray(value), 'invalid_payload', '角色目录必须是数组。')
  assert(
    value.length > 0 && value.length <= ROLE_CATALOG_LIMITS.maxRoles,
    'invalid_payload',
    '角色目录必须包含 1–' + ROLE_CATALOG_LIMITS.maxRoles + ' 个角色。',
  )
  const seenRoles = new Set()
  return value.map((raw, index) => {
    const path = 'roles[' + index + ']'
    assert(isPlainObject(raw), 'invalid_payload', path + ' 必须是对象。')
    for (const field of Object.keys(raw)) {
      assert(ROLE_FIELDS.has(field), 'invalid_payload', path + ' 包含未知字段：' + field)
    }
    assert(typeof raw.id === 'string' && raw.id.trim().length > 0, 'invalid_payload', path + '.id 必须是非空字符串。')
    assert(raw.id.length <= ROLE_CATALOG_LIMITS.maxRoleIdLength, 'invalid_payload', path + '.id 不能超过 ' + ROLE_CATALOG_LIMITS.maxRoleIdLength + ' 个字符。')
    assert(!RESERVED_OBJECT_KEYS.has(raw.id), 'invalid_payload', path + '.id 不能使用保留名称：' + raw.id)
    assert(!seenRoles.has(raw.id), 'invalid_payload', '角色 ID 重复：' + raw.id)
    seenRoles.add(raw.id)
    assert(Array.isArray(raw.capabilities), 'invalid_payload', path + '.capabilities 必须是数组。')
    assert(
      raw.capabilities.length > 0 && raw.capabilities.length <= ROLE_CATALOG_LIMITS.maxCapabilitiesPerRole,
      'invalid_payload',
      path + '.capabilities 必须包含 1–' + ROLE_CATALOG_LIMITS.maxCapabilitiesPerRole + ' 项。',
    )
    const seenCapabilities = new Set()
    for (const capability of raw.capabilities) {
      assert(typeof capability === 'string' && capability.trim().length > 0, 'invalid_payload', path + '.capabilities 的每一项必须是非空字符串。')
      assert(capability.length <= ROLE_CATALOG_LIMITS.maxCapabilityLength, 'invalid_payload', path + '.capabilities 的每项不能超过 ' + ROLE_CATALOG_LIMITS.maxCapabilityLength + ' 个字符。')
      assert(!seenCapabilities.has(capability), 'invalid_payload', path + '.capabilities 不能包含重复项：' + capability)
      seenCapabilities.add(capability)
    }
    return { id: raw.id, capabilities: [...raw.capabilities] }
  })
}

function roleCatalogOf(state) {
  return state.project?.roleCatalog ?? []
}

function roleById(catalog, roleId) {
  return catalog.find(role => role.id === roleId) ?? null
}

function roleCatalogHasRole(state, roleId) {
  return roleById(roleCatalogOf(state), roleId) !== null
}

function roleCatalogCapabilitySet(catalog) {
  const capabilities = new Set()
  for (const role of catalog) {
    for (const capability of role.capabilities) capabilities.add(capability)
  }
  return capabilities
}

function seatCapabilitySet(catalog, seat) {
  const capabilities = new Set()
  for (const roleId of seat.roles) {
    const role = roleById(catalog, roleId)
    if (role === null) continue
    for (const capability of role.capabilities) capabilities.add(capability)
  }
  return capabilities
}

function seatSupportsWorkItem(catalog, seat, item) {
  if (seat.state !== 'bound') return false
  if (item.requiredRole !== null && !seat.roles.includes(item.requiredRole)) return false
  const capabilities = seatCapabilitySet(catalog, seat)
  if (!capabilities.has('execute')) return false
  for (const capability of item.requiredCapabilities ?? []) {
    if (!capabilities.has(capability)) return false
  }
  return true
}

function roleCatalogSupportsWorkItem(catalog, item) {
  const requiredCapabilities = ['execute', ...(item.requiredCapabilities ?? [])]
  return catalog.some(role => (
    (item.requiredRole === null || role.id === item.requiredRole)
    && requiredCapabilities.every(capability => role.capabilities.includes(capability))
  ))
}

function activeSeatRunCount(state, seatId) {
  let count = 0
  for (const run of Object.values(state.runs)) {
    if (run.seatId === seatId && ACTIVE_RUN_STATES.has(run.state)) count += 1
  }
  return count
}

function compareStrings(left, right) {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function assertRoleCatalogUpdateSafe(state, nextCatalog) {
  const nextRoles = new Set(nextCatalog.map(role => role.id))
  for (const seat of Object.values(state.seats)) {
    for (const roleId of seat.roles) {
      assert(nextRoles.has(roleId), 'role_in_use', '角色仍被席位使用，不能移除：' + roleId)
    }
  }
  for (const item of Object.values(state.workItems)) {
    if (TERMINAL_WORK_ITEM_STATE_SET.has(item.state)) continue
    assert(
      roleCatalogSupportsWorkItem(nextCatalog, item),
      'role_catalog_conflict',
      '新的角色目录会使未完成工作项无法分派：' + item.id,
    )
    if (item.assigneeSeatId !== null) {
      const seat = state.seats[item.assigneeSeatId]
      if (seat !== undefined) {
        assert(
          seatSupportsWorkItem(nextCatalog, seat, item),
          'role_catalog_conflict',
          '新的角色目录会使已分派工作项与席位不匹配：' + item.id,
        )
      }
    }
    if (item.reviewerSeatId !== null) {
      const seat = state.seats[item.reviewerSeatId]
      if (seat !== undefined) {
        assert(
          seatCapabilitySet(nextCatalog, seat).has('review'),
          'role_catalog_conflict',
          '新的角色目录会使评审席位缺少 review 能力：' + item.id,
        )
      }
    }
  }
}

function parsePolicyPatch(value) {
  assert(isPlainObject(value), 'invalid_payload', '策略必须是对象。')
  for (const field of Object.keys(value)) {
    assert(field === 'assignment', 'invalid_payload', '策略包含不支持的字段：' + field)
  }
  const patch = {}
  if (Object.hasOwn(value, 'assignment')) {
    assert(isPlainObject(value.assignment), 'invalid_payload', 'assignment 策略必须是对象。')
    for (const field of Object.keys(value.assignment)) {
      assert(field === 'mode', 'invalid_payload', 'assignment 策略包含不支持的字段：' + field)
    }
    assert(ASSIGNMENT_MODE_SET.has(value.assignment.mode), 'invalid_payload', '自动分派模式必须是 auto 或 manual。')
    patch.assignment = { mode: value.assignment.mode }
  }
  return patch
}

export function planAutoAssignments(state) {
  if (state.policy?.assignment?.mode !== 'auto') return []
  const catalog = roleCatalogOf(state)
  const activeBySeat = new Map()
  const totalBySeat = new Map()
  for (const seat of Object.values(state.seats)) {
    activeBySeat.set(seat.id, 0)
    totalBySeat.set(seat.id, 0)
  }
  for (const run of Object.values(state.runs)) {
    if (!activeBySeat.has(run.seatId)) continue
    if (ACTIVE_RUN_STATES.has(run.state)) {
      activeBySeat.set(run.seatId, activeBySeat.get(run.seatId) + 1)
    }
    if (run.kind === 'execute') {
      totalBySeat.set(run.seatId, totalBySeat.get(run.seatId) + 1)
    }
  }
  const readyItems = Object.values(state.workItems)
    .filter(item => item.state === 'ready' && item.waitingOn?.kind === 'assignment')
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  const assignments = []
  for (const item of readyItems) {
    let selected = null
    let selectedActive = 0
    let selectedTotal = 0
    for (const seat of Object.values(state.seats)) {
      if (!seatSupportsWorkItem(catalog, seat, item)) continue
      const active = activeBySeat.get(seat.id) ?? 0
      if (active >= seat.capacity.maxRuns) continue
      const total = totalBySeat.get(seat.id) ?? 0
      if (
        selected === null
        || active < selectedActive
        || (active === selectedActive && total < selectedTotal)
        || (active === selectedActive && total === selectedTotal && compareStrings(seat.id, selected.id) < 0)
      ) {
        selected = seat
        selectedActive = active
        selectedTotal = total
      }
    }
    if (selected === null) continue
    assignments.push({ workItemId: item.id, seatId: selected.id })
    activeBySeat.set(selected.id, selectedActive + 1)
    totalBySeat.set(selected.id, selectedTotal + 1)
  }
  return assignments
}

/**
 * Choose independent review seats for work items that completed execution and
 * are waiting for a reviewer. Execution-mode policy does not gate review
 * selection: the engine always tries to keep the review loop moving.
 */
export function planAutoReviews(state) {
  const catalog = roleCatalogOf(state)
  const activeBySeat = new Map()
  const totalReviewBySeat = new Map()
  for (const seat of Object.values(state.seats)) {
    activeBySeat.set(seat.id, 0)
    totalReviewBySeat.set(seat.id, 0)
  }
  for (const run of Object.values(state.runs)) {
    if (!activeBySeat.has(run.seatId)) continue
    if (ACTIVE_RUN_STATES.has(run.state)) {
      activeBySeat.set(run.seatId, activeBySeat.get(run.seatId) + 1)
    }
    if (run.kind === 'review') {
      totalReviewBySeat.set(run.seatId, totalReviewBySeat.get(run.seatId) + 1)
    }
  }
  const reviewItems = Object.values(state.workItems)
    .filter(item => (
      item.state === 'review'
      && item.waitingOn?.kind === 'review'
      && (item.waitingOn.refId ?? null) === null
      && (item.reviewerSeatId ?? null) === null
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  const reviews = []
  for (const item of reviewItems) {
    const executorSeatIds = executeRunSeatIds(state, item)
    let selected = null
    let selectedActive = 0
    let selectedTotal = 0
    for (const seat of Object.values(state.seats)) {
      if (seat.state !== 'bound') continue
      if (executorSeatIds.has(seat.id)) continue
      if (!seatCapabilitySet(catalog, seat).has('review')) continue
      const active = activeBySeat.get(seat.id) ?? 0
      if (active >= seat.capacity.maxRuns) continue
      const total = totalReviewBySeat.get(seat.id) ?? 0
      if (
        selected === null
        || active < selectedActive
        || (active === selectedActive && total < selectedTotal)
        || (active === selectedActive && total === selectedTotal && compareStrings(seat.id, selected.id) < 0)
      ) {
        selected = seat
        selectedActive = active
        selectedTotal = total
      }
    }
    if (selected === null) continue
    reviews.push({ workItemId: item.id, reviewerSeatId: selected.id })
    activeBySeat.set(selected.id, selectedActive + 1)
    totalReviewBySeat.set(selected.id, selectedTotal + 1)
  }
  return reviews
}

/**
 * Return the open dependency-gated work items whose prerequisites are all
 * done, in stable creation order. The Actor emits workItem.ready for each
 * before planning execution assignments.
 */
export function planDependencyUnlocks(state) {
  return Object.values(state.workItems)
    .filter(item => (
      item.state === 'open'
      && item.waitingOn?.kind === 'dependency'
      && dependenciesSatisfied(state, item)
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
    .map(item => item.id)
}

function assertEventEnvelope(event) {
  assertPlainObject(event, '事件')
  assertNonEmptyString(event.projectId, '事件的 projectId')
  assert(typeof event.type === 'string' && event.type.length > 0, 'invalid_event', '事件 type 必须是非空字符串。')
  assert(Number.isSafeInteger(event.seq) && event.seq > 0, 'invalid_event', '事件 seq 必须是正整数。')
  assertNonEmptyString(event.at, '事件 at')
  assertPlainObject(event.payload, '事件 payload')
  if (event.id !== undefined) assertNonEmptyString(event.id, '事件 id')
  if (event.actor !== undefined) {
    assertPlainObject(event.actor, '事件 actor')
    assertNonEmptyString(event.actor.kind, '事件 actor.kind')
    assertNonEmptyString(event.actor.id, '事件 actor.id')
  }
}

export function createEmptyState() {
  return {
    schemaVersion: SCHEMA_VERSION,
    project: null,
    policy: {
      assignment: { mode: 'auto' },
      review: { maxCycles: 2 },
      retry: { maxAttempts: 2 },
    },
    objectives: {},
    plans: {},
    seats: {},
    workItems: {},
    runs: {},
    reports: {},
    verdicts: {},
    lastSeq: 0,
    createdAt: null,
    updatedAt: null,
  }
}

function requireWorkItem(state, id) {
  assertNonEmptyString(id, '工作项 ID')
  const item = state.workItems[id]
  assert(item !== undefined, 'not_found', '工作项不存在：' + id)
  return item
}

function requireRun(state, id) {
  assertNonEmptyString(id, '运行 ID')
  const run = state.runs[id]
  assert(run !== undefined, 'not_found', '运行不存在：' + id)
  return run
}

function requireSeat(state, id) {
  assertNonEmptyString(id, '席位 ID')
  const seat = state.seats[id]
  assert(seat !== undefined, 'not_found', '席位不存在：' + id)
  return seat
}

function workItemRuns(state, item) {
  return item.runIds.map(id => state.runs[id]).filter(Boolean)
}

function activeRunsOfKind(state, item, kind) {
  return workItemRuns(state, item).filter(run => run.kind === kind && ACTIVE_RUN_STATES.has(run.state))
}

function executeRunSeatIds(state, item) {
  return new Set(workItemRuns(state, item).filter(run => run.kind === 'execute').map(run => run.seatId))
}

function dependenciesSatisfied(state, item) {
  return item.dependencies.every(dependencyId => state.workItems[dependencyId]?.state === 'done')
}

function planIssue(path, code, message, extra = {}) {
  return { path, code, message, ...extra }
}

function findDependencyCycles(adjacency) {
  const color = new Map()
  const stack = []
  const cycles = []
  const seen = new Set()
  function visit(node) {
    color.set(node, 1)
    stack.push(node)
    for (const next of adjacency.get(node) ?? []) {
      const nextColor = color.get(next) ?? 0
      if (nextColor === 0) {
        visit(next)
      } else if (nextColor === 1) {
        const start = stack.indexOf(next)
        const cycle = stack.slice(start)
        const key = [...cycle].sort().join('\u0000')
        if (!seen.has(key)) {
          seen.add(key)
          cycles.push([...cycle, next])
        }
      }
    }
    stack.pop()
    color.set(node, 2)
  }
  for (const node of adjacency.keys()) {
    if (!color.has(node)) visit(node)
  }
  return cycles
}

function validatePlanAccepted(state, payload, { projectId, at }) {
  const issues = []
  const add = (path, code, message, extra) => issues.push(planIssue(path, code, message, extra))
  if (!isPlainObject(payload)) {
    add('', 'invalid_type', '计划必须是对象。')
    return { issues, plan: null, workItems: [] }
  }
  for (const field of Object.keys(payload)) {
    if (!PLAN_FIELDS.has(field)) add(field, 'unknown_field', '计划包含未知字段：' + field)
  }

  const planId = payload.planId
  if (typeof planId !== 'string' || planId.trim().length === 0) {
    add('planId', 'required_field', '计划 ID 不能为空。')
  } else if (RESERVED_OBJECT_KEYS.has(planId)) {
    add('planId', 'reserved_key', '计划 ID 不能使用保留名称：' + planId)
  } else if (Object.hasOwn(state.plans, planId)) {
    add('planId', 'duplicate_plan', '计划 ID 已存在：' + planId)
  }

  const objectiveId = payload.objectiveId
  if (typeof objectiveId !== 'string' || objectiveId.trim().length === 0) {
    add('objectiveId', 'required_field', '目标 ID 不能为空。')
  } else if (!Object.hasOwn(state.objectives, objectiveId)) {
    add('objectiveId', 'objective_not_found', '目标不存在：' + objectiveId)
  }

  const items = payload.items
  if (!Array.isArray(items)) {
    add('items', 'invalid_type', '计划 items 必须是数组。')
    return { issues, plan: null, workItems: [] }
  }
  if (items.length === 0) {
    add('items', 'empty_items', '计划至少需要一个工作项。')
    return { issues, plan: null, workItems: [] }
  }
  if (items.length > PLAN_LIMITS.maxItems) {
    add('items', 'too_many_items', '计划最多允许 ' + PLAN_LIMITS.maxItems + ' 个工作项。')
    return { issues, plan: null, workItems: [] }
  }

  const roleCatalog = roleCatalogOf(state)
  const catalogCapabilities = roleCatalogCapabilitySet(roleCatalog)

  const entries = []
  const seenKeys = new Set()
  const seenIds = new Set()
  const byKey = new Map()

  for (let index = 0; index < items.length; index += 1) {
    const raw = items[index]
    const path = 'items[' + index + ']'
    if (!isPlainObject(raw)) {
      add(path, 'invalid_type', '工作项必须是对象。')
      continue
    }
    for (const field of Object.keys(raw)) {
      if (!PLAN_ITEM_FIELDS.has(field)) add(path + '.' + field, 'unknown_field', '工作项包含未知字段：' + field)
    }

    let key = null
    if (typeof raw.key !== 'string' || raw.key.trim().length === 0) {
      add(path + '.key', 'required_field', '工作项 key 不能为空。')
    } else if (raw.key.length > PLAN_LIMITS.maxKeyLength) {
      add(path + '.key', 'too_long', '工作项 key 不能超过 ' + PLAN_LIMITS.maxKeyLength + ' 个字符。')
    } else if (RESERVED_OBJECT_KEYS.has(raw.key)) {
      add(path + '.key', 'reserved_key', '工作项 key 不能使用保留名称：' + raw.key)
    } else if (seenKeys.has(raw.key)) {
      add(path + '.key', 'duplicate_key', '同一计划中的 key 不能重复：' + raw.key)
    } else {
      seenKeys.add(raw.key)
      if (Object.hasOwn(state.workItems, raw.key)) {
        add(path + '.key', 'key_conflict', '工作项 key 不能与已有工作项 ID 相同：' + raw.key)
      }
      key = raw.key
    }

    let workItemId = null
    if (typeof raw.workItemId !== 'string' || raw.workItemId.trim().length === 0) {
      add(path + '.workItemId', 'required_field', '工作项 ID 不能为空。')
    } else if (RESERVED_OBJECT_KEYS.has(raw.workItemId)) {
      add(path + '.workItemId', 'reserved_key', '工作项 ID 不能使用保留名称：' + raw.workItemId)
    } else if (seenIds.has(raw.workItemId)) {
      add(path + '.workItemId', 'duplicate_work_item_id', '同一计划中的 workItemId 不能重复：' + raw.workItemId)
    } else if (Object.hasOwn(state.workItems, raw.workItemId)) {
      add(path + '.workItemId', 'work_item_id_conflict', '工作项 ID 已存在：' + raw.workItemId)
    } else {
      seenIds.add(raw.workItemId)
      workItemId = raw.workItemId
    }

    if (typeof raw.title !== 'string' || raw.title.trim().length === 0) {
      add(path + '.title', 'required_field', '工作项标题不能为空。')
    } else if (raw.title.length > PLAN_LIMITS.maxTitleLength) {
      add(path + '.title', 'too_long', '工作项标题不能超过 ' + PLAN_LIMITS.maxTitleLength + ' 个字符。')
    }

    const brief = raw.brief ?? ''
    if (typeof brief !== 'string') {
      add(path + '.brief', 'invalid_type', '工作项说明必须是字符串。')
    } else if (brief.length > PLAN_LIMITS.maxBriefLength) {
      add(path + '.brief', 'too_long', '工作项说明不能超过 ' + PLAN_LIMITS.maxBriefLength + ' 个字符。')
    }

    if (!Array.isArray(raw.acceptanceCriteria)) {
      add(path + '.acceptanceCriteria', 'invalid_type', '验收标准必须是字符串数组。')
    } else if (raw.acceptanceCriteria.length === 0) {
      add(path + '.acceptanceCriteria', 'empty_acceptance_criteria', '至少需要一条验收标准。')
    } else if (raw.acceptanceCriteria.length > PLAN_LIMITS.maxAcceptanceCriteria) {
      add(path + '.acceptanceCriteria', 'too_many_acceptance_criteria', '验收标准最多允许 ' + PLAN_LIMITS.maxAcceptanceCriteria + ' 条。')
    } else {
      const seenCriteria = new Set()
      raw.acceptanceCriteria.forEach((criterion, criterionIndex) => {
        const criterionPath = path + '.acceptanceCriteria[' + criterionIndex + ']'
        if (typeof criterion !== 'string') {
          add(criterionPath, 'invalid_type', '验收标准必须是字符串。')
          return
        }
        if (criterion.trim().length === 0) {
          add(criterionPath, 'required_field', '验收标准不能为空。')
          return
        }
        if (criterion.length > PLAN_LIMITS.maxAcceptanceCriterionLength) {
          add(criterionPath, 'too_long', '单条验收标准不能超过 ' + PLAN_LIMITS.maxAcceptanceCriterionLength + ' 个字符。')
        }
        if (seenCriteria.has(criterion)) {
          add(criterionPath, 'duplicate_acceptance_criterion', '验收标准不能重复：' + criterion)
        }
        seenCriteria.add(criterion)
      })
    }

    const requiredRole = raw.requiredRole ?? null
    let roleValid = true
    if (requiredRole !== null) {
      if (typeof requiredRole !== 'string' || requiredRole.trim().length === 0) {
        add(path + '.requiredRole', 'invalid_type', '负责角色必须是非空字符串或 null。')
        roleValid = false
      } else if (requiredRole.length > PLAN_LIMITS.maxRoleLength) {
        add(path + '.requiredRole', 'too_long', '负责角色不能超过 ' + PLAN_LIMITS.maxRoleLength + ' 个字符。')
        roleValid = false
      } else if (roleById(roleCatalog, requiredRole) === null) {
        add(path + '.requiredRole', 'role_not_found', '角色不在项目角色目录中：' + requiredRole)
        roleValid = false
      }
    }

    const requiredCapabilities = []
    let capabilitiesValid = true
    if (raw.requiredCapabilities !== undefined && raw.requiredCapabilities !== null) {
      if (!Array.isArray(raw.requiredCapabilities)) {
        add(path + '.requiredCapabilities', 'invalid_type', '能力要求必须是字符串数组。')
        capabilitiesValid = false
      } else if (raw.requiredCapabilities.length > PLAN_LIMITS.maxRequiredCapabilities) {
        add(path + '.requiredCapabilities', 'too_many_required_capabilities', '能力要求最多允许 ' + PLAN_LIMITS.maxRequiredCapabilities + ' 条。')
        capabilitiesValid = false
      } else {
        const seenCapabilities = new Set()
        raw.requiredCapabilities.forEach((capability, capabilityIndex) => {
          const capabilityPath = path + '.requiredCapabilities[' + capabilityIndex + ']'
          if (typeof capability !== 'string' || capability.trim().length === 0) {
            add(capabilityPath, 'invalid_type', '能力要求必须是非空字符串。')
            capabilitiesValid = false
            return
          }
          if (capability.length > PLAN_LIMITS.maxCapabilityLength) {
            add(capabilityPath, 'too_long', '能力名称不能超过 ' + PLAN_LIMITS.maxCapabilityLength + ' 个字符。')
            capabilitiesValid = false
            return
          }
          if (seenCapabilities.has(capability)) {
            add(capabilityPath, 'duplicate_required_capability', '能力要求不能重复：' + capability)
            capabilitiesValid = false
            return
          }
          seenCapabilities.add(capability)
          if (!catalogCapabilities.has(capability)) {
            add(capabilityPath, 'capability_not_found', '能力不在项目角色目录中：' + capability)
            capabilitiesValid = false
            return
          }
          requiredCapabilities.push(capability)
        })
      }
    }
    if (roleValid && capabilitiesValid && !roleCatalogSupportsWorkItem(roleCatalog, { requiredRole, requiredCapabilities })) {
      add(path, 'unsatisfiable_requirements', '没有角色同时满足该工作项的角色和能力要求。')
    }

    const risk = raw.risk ?? 'medium'
    if (!RISK_LEVEL_SET.has(risk)) {
      add(path + '.risk', 'invalid_value', '工作项风险级别必须是 low、medium 或 high。')
    }

    const dependencyRefs = []
    if (raw.dependencies !== undefined && raw.dependencies !== null) {
      if (!Array.isArray(raw.dependencies)) {
        add(path + '.dependencies', 'invalid_type', '工作项依赖必须是字符串数组。')
      } else if (raw.dependencies.length > PLAN_LIMITS.maxDependencies) {
        add(path + '.dependencies', 'too_many_dependencies', '工作项依赖最多允许 ' + PLAN_LIMITS.maxDependencies + ' 条。')
      } else {
        const seenDependencies = new Set()
        raw.dependencies.forEach((dependency, dependencyIndex) => {
          const dependencyPath = path + '.dependencies[' + dependencyIndex + ']'
          if (typeof dependency !== 'string' || dependency.trim().length === 0) {
            add(dependencyPath, 'invalid_type', '依赖必须是非空字符串。')
            return
          }
          if (dependency.length > PLAN_LIMITS.maxDependencyLength) {
            add(dependencyPath, 'too_long', '依赖引用不能超过 ' + PLAN_LIMITS.maxDependencyLength + ' 个字符。')
            return
          }
          if (seenDependencies.has(dependency)) {
            add(dependencyPath, 'duplicate_dependency', '同一工作项的依赖不能重复：' + dependency)
            return
          }
          seenDependencies.add(dependency)
          dependencyRefs.push(dependency)
        })
      }
    }

    if (key !== null && workItemId !== null) {
      if (!byKey.has(key)) byKey.set(key, workItemId)
      entries.push({
        index,
        path,
        key,
        workItemId,
        raw,
        requiredCapabilities: [...requiredCapabilities],
        dependencyRefs,
        resolvedDependencies: [],
      })
    }
  }

  for (const entry of entries) {
    if (seenIds.has(entry.key)) {
      add(entry.path + '.key', 'key_conflict', '工作项 key 与本次计划生成的工作项 ID 冲突：' + entry.key)
    }
  }

  for (const entry of entries) {
    entry.dependencyRefs.forEach((dependency, dependencyIndex) => {
      const dependencyPath = entry.path + '.dependencies[' + dependencyIndex + ']'
      if (dependency === entry.key) {
        add(dependencyPath, 'self_dependency', '工作项不能依赖自己。')
        return
      }
      let target
      if (byKey.has(dependency)) target = byKey.get(dependency)
      else if (Object.hasOwn(state.workItems, dependency)) target = dependency
      else {
        add(dependencyPath, 'unknown_dependency', '依赖不存在：' + dependency)
        return
      }
      if (entry.resolvedDependencies.includes(target)) {
        add(dependencyPath, 'duplicate_dependency', '依赖解析后重复：' + dependency)
        return
      }
      entry.resolvedDependencies.push(target)
    })
  }

  if (entries.length === items.length) {
    const adjacency = new Map()
    for (const entry of entries) adjacency.set(entry.key, new Set())
    for (const entry of entries) {
      for (const dependency of entry.dependencyRefs) {
        if (dependency !== entry.key && byKey.has(dependency)) {
          adjacency.get(entry.key).add(dependency)
        }
      }
    }
    for (const cycle of findDependencyCycles(adjacency)) {
      add('items', 'dependency_cycle', '依赖关系存在环：' + cycle.join(' → '), { cycle })
    }
  }

  if (issues.length > 0) return { issues, plan: null, workItems: [] }

  const newIds = new Set(entries.map(entry => entry.workItemId))
  const workItems = entries.map(entry => {
    const dependencies = [...entry.resolvedDependencies]
    const dependenciesDone = dependencies.every(dependencyId => (
      !newIds.has(dependencyId)
      && Object.hasOwn(state.workItems, dependencyId)
      && state.workItems[dependencyId].state === 'done'
    ))
    const raw = entry.raw
    return {
      id: entry.workItemId,
      projectId,
      objectiveId,
      parentId: null,
      title: raw.title,
      brief: raw.brief ?? '',
      acceptanceCriteria: [...raw.acceptanceCriteria],
      requiredRole: raw.requiredRole ?? null,
      requiredCapabilities: [...entry.requiredCapabilities],
      dependencies,
      risk: raw.risk ?? 'medium',
      requiresApproval: false,
      state: dependenciesDone ? 'ready' : 'open',
      assigneeSeatId: null,
      reviewerSeatId: null,
      runIds: [],
      retryCount: 0,
      reviewCycles: 0,
      waitingOn: dependenciesDone ? { kind: 'assignment' } : { kind: 'dependency' },
      supersededBy: null,
      version: 1,
      createdAt: at,
      updatedAt: at,
    }
  })

  return {
    issues: [],
    plan: {
      id: planId,
      projectId,
      objectiveId,
      state: 'accepted',
      items: entries.map(entry => ({ key: entry.key, workItemId: entry.workItemId })),
      createdAt: at,
    },
    workItems,
  }
}

function touchWorkItem(item, at, changes) {
  Object.assign(item, changes, { updatedAt: at })
  item.version = (item.version ?? 0) + 1
}

function moveToReady(item, at, reason) {
  touchWorkItem(item, at, {
    state: 'ready',
    waitingOn: { kind: 'assignment', ...(reason === undefined ? {} : { reason }) },
    assigneeSeatId: null,
    reviewerSeatId: null,
  })
}

function moveToWaitingHuman(item, at, waitingOn, { clearAssignee = false, clearReviewer = false } = {}) {
  touchWorkItem(item, at, {
    state: 'waiting_human',
    waitingOn,
    ...(clearAssignee ? { assigneeSeatId: null } : {}),
    ...(clearReviewer ? { reviewerSeatId: null } : {}),
  })
}

function cancelNonTerminalRuns(state, item, at, reason) {
  for (const run of workItemRuns(state, item)) {
    if (TERMINAL_RUN_STATE_SET.has(run.state) || run.state === 'reported') continue
    run.state = 'cancelled'
    run.cancelledAt = at
    run.cancellationReason = reason
    run.updatedAt = at
  }
}

function normalizeFailedError(error) {
  if (typeof error === 'string' && error.trim()) return { code: 'run_failed', message: error }
  if (isPlainObject(error) && typeof error.message === 'string') {
    return {
      code: typeof error.code === 'string' && error.code ? error.code : 'run_failed',
      message: error.message,
    }
  }
  return { code: 'run_failed', message: '运行失败。' }
}

function normalizeReportArtifact(raw, index) {
  const label = '汇报成果引用[' + index + ']'
  assert(
    isPlainObject(raw),
    'invalid_report_artifact',
    label + ' 必须是对象，结构为 { path, description? }。',
  )
  for (const field of Object.keys(raw)) {
    assert(
      REPORT_ARTIFACT_FIELDS.has(field),
      'invalid_report_artifact',
      label + ' 包含不支持的字段：' + field,
    )
  }
  assert(
    typeof raw.path === 'string' && raw.path.trim().length > 0,
    'invalid_report_artifact',
    label + '.path 必须是非空字符串。',
  )
  const path = raw.path.trim()
  assert(
    path.length <= REPORT_LIMITS.maxArtifactPathLength,
    'invalid_report_artifact',
    label + '.path 不能超过 ' + REPORT_LIMITS.maxArtifactPathLength + ' 个字符。',
  )
  assert(
    !path.includes('\u0000'),
    'invalid_report_artifact',
    label + '.path 不能包含空字符。',
  )
  assert(
    !path.startsWith('/') && !path.startsWith('\\') && !/^[A-Za-z]:/.test(path),
    'invalid_report_artifact',
    label + '.path 必须是项目目录内的相对路径：' + path,
  )
  assert(
    !path.split(/[\\/]+/).includes('..'),
    'invalid_report_artifact',
    label + '.path 不能包含上级目录：' + path,
  )
  let description = ''
  if (raw.description !== undefined && raw.description !== null) {
    assert(
      typeof raw.description === 'string',
      'invalid_report_artifact',
      label + '.description 必须是字符串。',
    )
    assert(
      raw.description.length <= REPORT_LIMITS.maxArtifactDescriptionLength,
      'invalid_report_artifact',
      label + '.description 不能超过 ' + REPORT_LIMITS.maxArtifactDescriptionLength + ' 个字符。',
    )
    description = raw.description
  }
  return { path, description }
}

function normalizeReportCheck(raw, index) {
  const label = '汇报检查项[' + index + ']'
  assert(
    isPlainObject(raw),
    'invalid_report_check',
    label + ' 必须是对象，结构为 { name, status, detail? }。',
  )
  for (const field of Object.keys(raw)) {
    assert(
      REPORT_CHECK_FIELDS.has(field),
      'invalid_report_check',
      label + ' 包含不支持的字段：' + field,
    )
  }
  assert(
    typeof raw.name === 'string' && raw.name.trim().length > 0,
    'invalid_report_check',
    label + '.name 必须是非空字符串。',
  )
  const name = raw.name.trim()
  assert(
    name.length <= REPORT_LIMITS.maxCheckNameLength,
    'invalid_report_check',
    label + '.name 不能超过 ' + REPORT_LIMITS.maxCheckNameLength + ' 个字符。',
  )
  assert(
    REPORT_CHECK_STATUS_SET.has(raw.status),
    'invalid_report_check',
    label + '.status 必须是 ' + REPORT_CHECK_STATUSES.join(' / ') + '。',
  )
  let detail = ''
  if (raw.detail !== undefined && raw.detail !== null) {
    assert(
      typeof raw.detail === 'string',
      'invalid_report_check',
      label + '.detail 必须是字符串。',
    )
    assert(
      raw.detail.length <= REPORT_LIMITS.maxCheckDetailLength,
      'invalid_report_check',
      label + '.detail 不能超过 ' + REPORT_LIMITS.maxCheckDetailLength + ' 个字符。',
    )
    detail = raw.detail
  }
  return { name, status: raw.status, detail }
}

/**
 * Normalize and validate a structured report. M1 requires a completed report
 * to carry both evidence references and explicit checks; a blocked report must
 * explain what input is missing.
 */
export function normalizeReport(payload) {
  assertPlainObject(payload, '汇报')
  for (const field of Object.keys(payload)) {
    assert(REPORT_FIELDS.has(field), 'invalid_payload', '汇报包含不支持的字段：' + field)
  }
  assert(payload.status === 'done' || payload.status === 'blocked', 'invalid_payload', '汇报状态必须是 done 或 blocked。')
  assertNonEmptyString(payload.summary, '汇报摘要')
  assert(
    payload.summary.length <= REPORT_LIMITS.maxSummaryLength,
    'invalid_payload',
    '汇报摘要不能超过 ' + REPORT_LIMITS.maxSummaryLength + ' 个字符。',
  )
  assertNonEmptyString(payload.idempotencyKey, '汇报幂等键')
  assert(
    payload.idempotencyKey.length <= REPORT_LIMITS.maxIdempotencyKeyLength,
    'invalid_payload',
    '汇报幂等键不能超过 ' + REPORT_LIMITS.maxIdempotencyKeyLength + ' 个字符。',
  )

  const rawArtifacts = payload.artifacts ?? []
  assert(Array.isArray(rawArtifacts), 'invalid_payload', '汇报的 artifacts 必须是数组。')
  assert(
    rawArtifacts.length <= REPORT_LIMITS.maxArtifacts,
    'invalid_payload',
    '汇报成果引用最多允许 ' + REPORT_LIMITS.maxArtifacts + ' 条。',
  )
  const artifacts = rawArtifacts.map((artifact, index) => normalizeReportArtifact(artifact, index))
  const artifactPaths = new Set()
  for (const artifact of artifacts) {
    assert(
      !artifactPaths.has(artifact.path),
      'duplicate_report_artifact',
      '汇报成果引用路径重复：' + artifact.path,
    )
    artifactPaths.add(artifact.path)
  }

  const rawChecks = payload.checks ?? []
  assert(Array.isArray(rawChecks), 'invalid_payload', '汇报的 checks 必须是数组。')
  assert(
    rawChecks.length <= REPORT_LIMITS.maxChecks,
    'invalid_payload',
    '汇报检查项最多允许 ' + REPORT_LIMITS.maxChecks + ' 条。',
  )
  const checks = rawChecks.map((check, index) => normalizeReportCheck(check, index))
  const checkNames = new Set()
  for (const check of checks) {
    assert(
      !checkNames.has(check.name),
      'duplicate_report_check',
      '汇报检查项名称重复：' + check.name,
    )
    checkNames.add(check.name)
  }

  let blockedReason = null
  if (payload.status === 'blocked') {
    assert(
      typeof payload.blockedReason === 'string' && payload.blockedReason.trim().length > 0,
      'report_blocked_reason_required',
      '阻塞汇报必须填写 blockedReason。',
    )
    assert(
      payload.blockedReason.length <= REPORT_LIMITS.maxBlockedReasonLength,
      'invalid_payload',
      '阻塞原因不能超过 ' + REPORT_LIMITS.maxBlockedReasonLength + ' 个字符。',
    )
    blockedReason = payload.blockedReason
  } else if (payload.blockedReason !== undefined && payload.blockedReason !== null) {
    assert(
      typeof payload.blockedReason === 'string',
      'invalid_payload',
      '阻塞原因必须是字符串。',
    )
    assert(
      payload.blockedReason.length <= REPORT_LIMITS.maxBlockedReasonLength,
      'invalid_payload',
      '阻塞原因不能超过 ' + REPORT_LIMITS.maxBlockedReasonLength + ' 个字符。',
    )
    blockedReason = payload.blockedReason || null
  }

  if (payload.status === 'done') {
    assert(artifacts.length > 0, 'report_artifacts_required', '完成汇报必须至少包含 1 条成果引用 artifacts。')
    assert(checks.length > 0, 'report_checks_required', '完成汇报必须至少包含 1 条检查项 checks。')
  }

  return {
    status: payload.status,
    summary: payload.summary,
    artifacts,
    checks,
    blockedReason,
    idempotencyKey: payload.idempotencyKey,
  }
}

export function normalizeVerdict(payload) {
  assert(payload.verdict === 'pass' || payload.verdict === 'fail', 'invalid_payload', '评审结论必须是 pass 或 fail。')
  const rawFindings = payload.findings ?? []
  assert(Array.isArray(rawFindings), 'invalid_payload', '评审 findings 必须是数组。')
  assert(
    rawFindings.length <= REVIEW_LIMITS.maxFindings,
    'invalid_payload',
    '评审发现最多允许 ' + REVIEW_LIMITS.maxFindings + ' 条。',
  )
  const findings = rawFindings.map((finding, index) => {
    assert(
      typeof finding === 'string' && finding.trim().length > 0,
      'invalid_payload',
      '评审发现[' + index + '] 必须是非空字符串。',
    )
    assert(
      finding.length <= REVIEW_LIMITS.maxFindingLength,
      'invalid_payload',
      '评审发现[' + index + '] 不能超过 ' + REVIEW_LIMITS.maxFindingLength + ' 个字符。',
    )
    return finding
  })
  let severity = null
  if (payload.severity !== undefined && payload.severity !== null) {
    assert(
      typeof payload.severity === 'string' && payload.severity.trim().length > 0,
      'invalid_payload',
      '评审严重度必须是非空字符串。',
    )
    assert(
      payload.severity.length <= REVIEW_LIMITS.maxSeverityLength,
      'invalid_payload',
      '评审严重度不能超过 ' + REVIEW_LIMITS.maxSeverityLength + ' 个字符。',
    )
    severity = payload.severity
  }
  assertNonEmptyString(payload.idempotencyKey, '评审幂等键')
  assert(
    payload.idempotencyKey.length <= REVIEW_LIMITS.maxIdempotencyKeyLength,
    'invalid_payload',
    '评审幂等键不能超过 ' + REVIEW_LIMITS.maxIdempotencyKeyLength + ' 个字符。',
  )
  return {
    verdict: payload.verdict,
    findings,
    severity,
    idempotencyKey: payload.idempotencyKey,
  }
}

/**
 * Pure, deterministic reducer for one project's event stream.
 * The event log remains the source of truth; this state is a projection used
 * by the Actor and tests. Applying the same event sequence produces the same
 * projection.
 */
export function applyEvent(state, event) {
  assertEventEnvelope(event)
  if (state.project !== null) {
    assert(event.projectId === state.project.id, 'wrong_project', '事件不属于当前项目。')
  }
  if (event.seq <= state.lastSeq) return state
  assert(event.seq === state.lastSeq + 1, 'sequence_gap', '事件序号必须连续。')
  assert(state.project !== null || event.type === 'project.created', 'project_not_created', '首个事件必须是 project.created。')

  const draft = structuredClone(state)
  draft.lastSeq = event.seq
  draft.updatedAt = event.at
  const payload = event.payload

  switch (event.type) {
    case 'project.created': {
      assert(draft.project === null, 'duplicate_project', '当前项目已经创建。')
      assertNonEmptyString(payload.id, '项目 ID')
      assert(event.projectId === payload.id, 'invalid_payload', 'project.created 的 projectId 必须与项目 ID 一致。')
      assertNonEmptyString(payload.name, '项目名称')
      const rootPath = payload.rootPath ?? ''
      assertString(rootPath, '项目目录')
      const roleCatalog = payload.roles === undefined ? cloneDefaultRoleCatalog() : normalizeRoleCatalog(payload.roles)
      if (payload.policy !== undefined) {
        const policyPatch = parsePolicyPatch(payload.policy)
        if (policyPatch.assignment !== undefined) draft.policy.assignment = policyPatch.assignment
      }
      draft.project = {
        id: payload.id,
        name: payload.name,
        rootPath,
        roleCatalog,
        schedule: 'running',
        createdAt: event.at,
        updatedAt: event.at,
      }
      draft.createdAt = event.at
      break
    }

    case 'project.updated': {
      assert(draft.project !== null, 'project_not_created', '项目尚未创建。')
      for (const field of Object.keys(payload)) {
        assert(field === 'roles', 'invalid_payload', 'project.updated 包含不支持的字段：' + field)
      }
      assert(Object.hasOwn(payload, 'roles'), 'invalid_payload', 'project.updated 需要 roles。')
      const roleCatalog = normalizeRoleCatalog(payload.roles)
      assertRoleCatalogUpdateSafe(draft, roleCatalog)
      draft.project.roleCatalog = roleCatalog
      draft.project.updatedAt = event.at
      break
    }

    case 'policy.updated': {
      const policyPatch = parsePolicyPatch(payload)
      assert(policyPatch.assignment !== undefined, 'invalid_payload', 'policy.updated 需要 assignment 策略。')
      draft.policy.assignment = policyPatch.assignment
      break
    }

    case 'objective.created': {
      assertNonEmptyString(payload.id, '目标 ID')
      assert(draft.objectives[payload.id] === undefined, 'duplicate', '目标已存在：' + payload.id)
      assertNonEmptyString(payload.title, '目标标题')
      const brief = payload.brief ?? ''
      assertString(brief, '目标说明')
      const risk = payload.risk ?? 'medium'
      assert(RISK_LEVEL_SET.has(risk), 'invalid_payload', '目标风险级别无效。')
      const createdBy = payload.createdBy ?? 'owner'
      assertNonEmptyString(createdBy, '目标创建者')
      draft.objectives[payload.id] = {
        id: payload.id,
        projectId: event.projectId,
        title: payload.title,
        brief,
        risk,
        createdBy,
        state: 'open',
        createdAt: event.at,
        updatedAt: event.at,
      }
      break
    }

    case 'plan.accepted': {
      const result = validatePlanAccepted(draft, payload, { projectId: event.projectId, at: event.at })
      if (result.issues.length > 0) {
        throw new DomainError(
          'invalid_plan',
          '计划校验失败（' + result.issues.length + ' 项）：' + result.issues[0].message,
          { issues: result.issues },
        )
      }
      draft.plans[result.plan.id] = result.plan
      for (const workItem of result.workItems) draft.workItems[workItem.id] = workItem
      break
    }

    case 'seat.bound': {
      assertNonEmptyString(payload.seatId, '席位 ID')
      assert(draft.seats[payload.seatId] === undefined, 'duplicate', '席位已存在：' + payload.seatId)
      assertNonEmptyString(payload.sessionId, '会话 ID')
      for (const seat of Object.values(draft.seats)) {
        assert(seat.sessionId !== payload.sessionId, 'seat_conflict', '一个会话不能同时绑定多个席位。')
      }
      const label = payload.label ?? payload.seatId
      assertNonEmptyString(label, '席位标签')
      assertStringArray(payload.roles, '席位角色', { allowEmpty: false })
      assertUniqueStrings(payload.roles, '席位角色')
      for (const roleId of payload.roles) {
        assert(roleCatalogHasRole(draft, roleId), 'role_not_found', '角色不在项目角色目录中：' + roleId)
      }
      assertPlainObject(payload.capacity ?? { maxRuns: 1 }, '席位容量')
      const maxRuns = payload.capacity?.maxRuns ?? 1
      assert(Number.isSafeInteger(maxRuns) && maxRuns > 0, 'invalid_payload', '席位容量 maxRuns 必须是正整数。')
      draft.seats[payload.seatId] = {
        id: payload.seatId,
        projectId: event.projectId,
        sessionId: payload.sessionId,
        label,
        roles: [...payload.roles],
        capacity: { maxRuns },
        state: 'bound',
        bindingEpoch: 1,
        createdAt: event.at,
        updatedAt: event.at,
      }
      break
    }

    case 'seat.rolesUpdated': {
      const seat = requireSeat(draft, payload.seatId)
      assert(seat.state === 'bound', 'invalid_transition', '只有已绑定席位可以更新角色或容量。')
      for (const field of Object.keys(payload)) {
        assert(
          field === 'seatId' || field === 'roles' || field === 'capacity',
          'invalid_payload',
          'seat.rolesUpdated 包含不支持的字段：' + field,
        )
      }
      assert(
        Object.hasOwn(payload, 'roles') || Object.hasOwn(payload, 'capacity'),
        'invalid_payload',
        'seat.rolesUpdated 需要至少更新 roles 或 capacity。',
      )
      const nextRoles = [...seat.roles]
      if (Object.hasOwn(payload, 'roles')) {
        assertStringArray(payload.roles, '席位角色', { allowEmpty: false })
        assertUniqueStrings(payload.roles, '席位角色')
        for (const roleId of payload.roles) {
          assert(roleCatalogHasRole(draft, roleId), 'role_not_found', '角色不在项目角色目录中：' + roleId)
        }
        nextRoles.splice(0, nextRoles.length, ...payload.roles)
      }
      const nextMaxRuns = Object.hasOwn(payload, 'capacity') ? payload.capacity?.maxRuns ?? 1 : seat.capacity.maxRuns
      if (Object.hasOwn(payload, 'capacity')) {
        assertPlainObject(payload.capacity, '席位容量')
        assert(Number.isSafeInteger(nextMaxRuns) && nextMaxRuns > 0, 'invalid_payload', '席位容量 maxRuns 必须是正整数。')
      }
      const activeRuns = activeSeatRunCount(draft, seat.id)
      assert(nextMaxRuns >= activeRuns, 'capacity_below_load', '席位容量不能小于当前活动运行数。')
      const nextSeat = { ...seat, roles: nextRoles, capacity: { maxRuns: nextMaxRuns } }
      const catalog = roleCatalogOf(draft)
      for (const item of Object.values(draft.workItems)) {
        if (TERMINAL_WORK_ITEM_STATE_SET.has(item.state)) continue
        if (item.assigneeSeatId === seat.id) {
          assert(seatSupportsWorkItem(catalog, nextSeat, item), 'role_in_use', '席位当前有依赖这些角色的未完成工作项：' + item.id)
        }
        if (item.reviewerSeatId === seat.id) {
          assert(seatCapabilitySet(catalog, nextSeat).has('review'), 'role_in_use', '席位当前有未完成评审，不能移除 review 能力：' + item.id)
        }
      }
      seat.roles = nextRoles
      seat.capacity = { maxRuns: nextMaxRuns }
      seat.updatedAt = event.at
      break
    }

    case 'workItem.created': {
      assertNonEmptyString(payload.id, '工作项 ID')
      assert(draft.workItems[payload.id] === undefined, 'duplicate', '工作项已存在：' + payload.id)
      assertNonEmptyString(payload.objectiveId, '目标 ID')
      assert(draft.objectives[payload.objectiveId] !== undefined, 'not_found', '工作项引用的目标不存在。')
      assertNonEmptyString(payload.title, '工作项标题')
      const brief = payload.brief ?? ''
      assertString(brief, '工作项说明')
      assertStringArray(payload.acceptanceCriteria, '验收标准', { allowEmpty: false })
      assertUniqueStrings(payload.acceptanceCriteria, '验收标准')
      const requiredRole = payload.requiredRole ?? null
      if (requiredRole !== null) assertNonEmptyString(requiredRole, '负责角色')
      const requiredCapabilities = payload.requiredCapabilities ?? []
      assertStringArray(requiredCapabilities, '能力要求')
      assertUniqueStrings(requiredCapabilities, '能力要求')
      assert(requiredCapabilities.length <= PLAN_LIMITS.maxRequiredCapabilities, 'invalid_payload', '能力要求最多允许 ' + PLAN_LIMITS.maxRequiredCapabilities + ' 条。')
      const catalog = roleCatalogOf(draft)
      const catalogCapabilities = roleCatalogCapabilitySet(catalog)
      for (const capability of requiredCapabilities) {
        assert(capability.length <= PLAN_LIMITS.maxCapabilityLength, 'invalid_payload', '能力名称不能超过 ' + PLAN_LIMITS.maxCapabilityLength + ' 个字符。')
        assert(catalogCapabilities.has(capability), 'capability_not_found', '能力不在项目角色目录中：' + capability)
      }
      if (requiredRole !== null) {
        assert(roleById(catalog, requiredRole) !== null, 'role_not_found', '角色不在项目角色目录中：' + requiredRole)
      }
      assert(
        roleCatalogSupportsWorkItem(catalog, { requiredRole, requiredCapabilities }),
        'unsatisfiable_requirements',
        '没有角色同时满足该工作项的角色和能力要求。',
      )
      const dependencies = payload.dependencies ?? []
      assertUniqueStrings(dependencies, '依赖')
      for (const dependencyId of dependencies) {
        assert(dependencyId !== payload.id, 'invalid_payload', '工作项不能依赖自己。')
        assert(draft.workItems[dependencyId] !== undefined, 'not_found', '依赖的工作项不存在：' + dependencyId)
      }
      const risk = payload.risk ?? 'medium'
      assert(RISK_LEVEL_SET.has(risk), 'invalid_payload', '工作项风险级别无效。')
      const requiresApproval = payload.requiresApproval ?? false
      assert(typeof requiresApproval === 'boolean', 'invalid_payload', 'requiresApproval 必须是布尔值。')
      const parentId = payload.parentId ?? null
      if (parentId !== null) {
        assertNonEmptyString(parentId, '父工作项 ID')
        assert(parentId !== payload.id, 'invalid_payload', '工作项不能以自己为父项。')
        assert(draft.workItems[parentId] !== undefined, 'not_found', '父工作项不存在：' + parentId)
      }

      const depsDone = dependencies.every(dependencyId => draft.workItems[dependencyId].state === 'done')
      let state = 'ready'
      let waitingOn = { kind: 'assignment' }
      if (!depsDone) {
        state = 'open'
        waitingOn = { kind: 'dependency' }
      } else if (requiresApproval) {
        state = 'waiting_human'
        waitingOn = { kind: 'gate', reason: 'execution' }
      }

      draft.workItems[payload.id] = {
        id: payload.id,
        projectId: event.projectId,
        objectiveId: payload.objectiveId,
        parentId,
        title: payload.title,
        brief,
        acceptanceCriteria: [...payload.acceptanceCriteria],
        requiredRole,
        requiredCapabilities: [...requiredCapabilities],
        dependencies: [...dependencies],
        risk,
        requiresApproval,
        state,
        assigneeSeatId: null,
        reviewerSeatId: null,
        runIds: [],
        retryCount: 0,
        reviewCycles: 0,
        waitingOn,
        supersededBy: null,
        version: 1,
        createdAt: event.at,
        updatedAt: event.at,
      }
      break
    }

    case 'workItem.ready': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'open', 'invalid_transition', '只有 open 工作项可以评估就绪。')
      assert(item.waitingOn?.kind === 'dependency', 'invalid_transition', '工作项当前不在等待依赖。')
      assert(dependenciesSatisfied(draft, item), 'dependencies_unmet', '工作项依赖尚未全部完成。')
      if (item.requiresApproval) {
        moveToWaitingHuman(item, event.at, { kind: 'gate', reason: 'execution' })
      } else {
        moveToReady(item, event.at, undefined)
      }
      break
    }

    case 'workItem.assigned': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'ready', 'invalid_transition', '只有 ready 工作项可以分派。')
      assert(item.waitingOn?.kind === 'assignment', 'invalid_transition', '工作项当前不在等待分派。')
      assertNonEmptyString(payload.runId, '运行 ID')
      assert(draft.runs[payload.runId] === undefined, 'duplicate', '运行已存在：' + payload.runId)
      const seat = requireSeat(draft, payload.seatId)
      assert(seat.state === 'bound', 'invalid_transition', '席位当前未绑定。')
      if (item.requiredRole !== null) {
        assert(seat.roles.includes(item.requiredRole), 'role_mismatch', '席位不具备工作项要求的角色。')
      }
      assert(
        seatSupportsWorkItem(roleCatalogOf(draft), seat, item),
        'capability_mismatch',
        '席位不具备工作项要求的能力。',
      )
      assert(
        activeSeatRunCount(draft, seat.id) < seat.capacity.maxRuns,
        'capacity_exceeded',
        '席位容量已满：' + seat.id,
      )
      assert(activeRunsOfKind(draft, item, 'execute').length === 0, 'active_run_exists', '工作项已有未结束的执行运行。')
      const attemptNo = workItemRuns(draft, item).filter(run => run.kind === 'execute').length + 1
      draft.runs[payload.runId] = {
        id: payload.runId,
        projectId: event.projectId,
        workItemId: item.id,
        objectiveId: null,
        kind: 'execute',
        seatId: seat.id,
        sessionId: seat.sessionId,
        attemptNo,
        state: 'queued',
        idempotencyKey: payload.idempotencyKey ?? ('execute:' + payload.runId),
        deliveryId: null,
        messageId: null,
        receiptSeq: null,
        createdAt: event.at,
        updatedAt: event.at,
      }
      item.runIds.push(payload.runId)
      touchWorkItem(item, event.at, {
        state: 'assigned',
        assigneeSeatId: seat.id,
        reviewerSeatId: null,
        waitingOn: { kind: 'run', refId: payload.runId },
      })
      break
    }

    case 'workItem.gateResolved': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'waiting_human', 'invalid_transition', '工作项当前不在等待人决策。')
      assert(item.waitingOn?.kind === 'gate', 'invalid_transition', '工作项当前没有人工门禁。')
      assert(payload.decision === 'approve' || payload.decision === 'reject', 'invalid_payload', '门禁决定必须是 approve 或 reject。')
      if (payload.decision === 'reject') {
        moveToWaitingHuman(item, event.at, { kind: 'input', reason: 'gate_rejected' })
      } else if (item.waitingOn.reason === 'completion') {
        touchWorkItem(item, event.at, { state: 'done', waitingOn: null })
      } else {
        moveToReady(item, event.at, 'gate_approved')
      }
      break
    }

    case 'workItem.unblocked': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'blocked', 'invalid_transition', '只有 blocked 工作项可以解除阻塞。')
      moveToReady(item, event.at, 'unblocked')
      break
    }

    case 'workItem.cancelled': {
      const item = requireWorkItem(draft, payload.id)
      assert(!TERMINAL_WORK_ITEM_STATE_SET.has(item.state), 'invalid_transition', '终态工作项不可改变。')
      const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'cancelled'
      cancelNonTerminalRuns(draft, item, event.at, reason)
      touchWorkItem(item, event.at, {
        state: 'cancelled',
        waitingOn: null,
        assigneeSeatId: null,
        reviewerSeatId: null,
      })
      break
    }

    case 'workItem.superseded': {
      const item = requireWorkItem(draft, payload.id)
      assert(!TERMINAL_WORK_ITEM_STATE_SET.has(item.state), 'invalid_transition', '终态工作项不可改变。')
      assertNonEmptyString(payload.supersededBy, '取代工作项 ID')
      assert(payload.supersededBy !== item.id, 'invalid_payload', '工作项不能取代自己。')
      assert(draft.workItems[payload.supersededBy] !== undefined, 'not_found', '取代工作项不存在。')
      const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'superseded'
      cancelNonTerminalRuns(draft, item, event.at, reason)
      touchWorkItem(item, event.at, {
        state: 'superseded',
        waitingOn: null,
        supersededBy: payload.supersededBy,
        assigneeSeatId: null,
        reviewerSeatId: null,
      })
      break
    }

    case 'run.dispatching': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'queued', 'invalid_transition', '只有 queued 运行可以开始投递。')
      run.state = 'dispatching'
      run.dispatchStartedAt = event.at
      run.updatedAt = event.at
      break
    }

    case 'run.delivered': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'dispatching', 'invalid_transition', '只有 dispatching 运行可以标记已投递。')
      run.state = 'delivered'
      run.deliveredAt = event.at
      if (payload.deliveryId !== undefined && payload.deliveryId !== null) {
        assertNonEmptyString(payload.deliveryId, '投递 ID')
        run.deliveryId = payload.deliveryId
      }
      if (payload.messageId !== undefined && payload.messageId !== null) {
        assertNonEmptyString(payload.messageId, '消息 ID')
        run.messageId = payload.messageId
      }
      if (payload.receiptSeq !== undefined && payload.receiptSeq !== null) {
        assert(
          Number.isSafeInteger(payload.receiptSeq) && payload.receiptSeq >= 0,
          'invalid_payload',
          '回执序号必须是非负整数。',
        )
        run.receiptSeq = payload.receiptSeq
      }
      run.updatedAt = event.at
      break
    }

    case 'run.activated': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'delivered', 'invalid_transition', '只有 delivered 运行可以激活。')
      run.state = 'active'
      run.startedAt = event.at
      run.updatedAt = event.at
      if (run.kind === 'execute') {
        const item = requireWorkItem(draft, run.workItemId)
        assert(item.state === 'assigned', 'invalid_transition', '执行运行激活时对应工作项不在 assigned。')
        assert(item.waitingOn?.kind === 'run' && item.waitingOn.refId === run.id, 'invalid_transition', '执行运行不是工作项当前等待的运行。')
        touchWorkItem(item, event.at, {
          state: 'running',
          waitingOn: { kind: 'run', refId: run.id },
        })
      } else if (run.kind === 'review') {
        const item = requireWorkItem(draft, run.workItemId)
        assert(item.state === 'review', 'invalid_transition', '评审运行激活时对应工作项不在 review。')
        assert(item.waitingOn?.kind === 'review' && item.waitingOn.refId === run.id, 'invalid_transition', '评审运行不是工作项当前等待的运行。')
      }
      break
    }

    case 'run.reported': {
      const run = requireRun(draft, payload.runId)
      assert(run.kind === 'execute', 'invalid_transition', '只有执行运行通过 run.reported 提交汇报。')
      const report = normalizeReport(payload.report)
      if (run.reportIdempotencyKey === report.idempotencyKey) break
      assert(run.state === 'active', 'invalid_transition', '只有 active 运行可以提交汇报。')
      assert(run.reportIdempotencyKey === undefined, 'report_already_exists', '运行已经提交过汇报。')
      const item = requireWorkItem(draft, run.workItemId)
      assert(item.state === 'running', 'invalid_transition', '汇报时工作项不在 running。')
      assert(item.waitingOn?.kind === 'run' && item.waitingOn.refId === run.id, 'invalid_transition', '汇报的运行不是工作项当前等待的运行。')
      run.state = 'reported'
      run.reportedAt = event.at
      run.reportIdempotencyKey = report.idempotencyKey
      run.updatedAt = event.at
      draft.reports[run.id] = {
        runId: run.id,
        ...report,
        createdAt: event.at,
      }
      if (report.status === 'done') {
        touchWorkItem(item, event.at, {
          state: 'review',
          waitingOn: { kind: 'review', reason: 'report_done' },
          reviewerSeatId: null,
        })
      } else {
        touchWorkItem(item, event.at, {
          state: 'blocked',
          waitingOn: { kind: 'input', reason: report.blockedReason ?? 'blocked', refId: run.id },
        })
      }
      break
    }

    case 'run.failed': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'dispatching' || run.state === 'delivered' || run.state === 'active', 'invalid_transition', '只有已开始投递或正在运行的运行可以失败。')
      const error = normalizeFailedError(payload.error)
      run.state = 'failed'
      run.failedAt = event.at
      run.error = error
      run.updatedAt = event.at
      if (run.kind === 'execute') {
        const item = requireWorkItem(draft, run.workItemId)
        assert(item.state === 'assigned' || item.state === 'running', 'invalid_transition', '执行运行失败时工作项不在执行中。')
        assert(item.waitingOn?.kind === 'run' && item.waitingOn.refId === run.id, 'invalid_transition', '失败的运行不是工作项当前等待的运行。')
        const retryable = payload.retryable !== false
        const maxAttempts = draft.policy.retry.maxAttempts
        if (retryable && item.retryCount < maxAttempts) {
          item.retryCount += 1
          moveToReady(item, event.at, 'retry')
        } else {
          moveToWaitingHuman(item, event.at, {
            kind: 'input',
            reason: retryable ? 'retry_exhausted' : 'not_retryable',
            refId: run.id,
          }, { clearAssignee: true, clearReviewer: true })
        }
      } else if (run.kind === 'review') {
        const item = requireWorkItem(draft, run.workItemId)
        assert(item.state === 'review', 'invalid_transition', '评审运行失败时工作项不在 review。')
        assert(item.waitingOn?.kind === 'review' && item.waitingOn.refId === run.id, 'invalid_transition', '失败的评审运行不是工作项当前等待的运行。')
        moveToWaitingHuman(item, event.at, {
          kind: 'input',
          reason: 'review_run_failed',
          refId: run.id,
        }, { clearReviewer: true })
      }
      break
    }

    case 'run.settled': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'reported', 'invalid_transition', '只有 reported 运行可以结算。')
      run.state = 'settled'
      run.settledAt = event.at
      run.updatedAt = event.at
      break
    }

    case 'run.cancelled': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'queued' || run.state === 'dispatching' || run.state === 'delivered' || run.state === 'active', 'invalid_transition', '只有未结束的运行可以取消。')
      run.state = 'cancelled'
      run.cancelledAt = event.at
      run.cancellationReason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'cancelled'
      run.updatedAt = event.at
      if (run.workItemId !== null) {
        const item = requireWorkItem(draft, run.workItemId)
        if (!TERMINAL_WORK_ITEM_STATE_SET.has(item.state) && item.waitingOn?.refId === run.id) {
          moveToWaitingHuman(item, event.at, {
            kind: 'input',
            reason: 'run_cancelled',
            refId: run.id,
          }, { clearAssignee: run.kind === 'execute', clearReviewer: run.kind === 'review' })
        }
      }
      break
    }

    case 'review.requested': {
      const item = requireWorkItem(draft, payload.workItemId)
      assert(item.state === 'review', 'invalid_transition', '只有 review 工作项可以请求评审。')
      assert(item.waitingOn?.kind === 'review' && (item.waitingOn.refId ?? null) === null, 'invalid_transition', '工作项当前不在等待选择评审席位。')
      assertNonEmptyString(payload.reviewRunId, '评审运行 ID')
      assert(draft.runs[payload.reviewRunId] === undefined, 'duplicate', '评审运行已存在：' + payload.reviewRunId)
      const reviewer = requireSeat(draft, payload.reviewerSeatId)
      assert(reviewer.state === 'bound', 'invalid_transition', '评审席位当前未绑定。')
      assert(activeRunsOfKind(draft, item, 'review').length === 0, 'active_run_exists', '工作项已有未结束的评审运行。')
      assert(activeRunsOfKind(draft, item, 'execute').length === 0, 'active_run_exists', '执行汇报尚未结算，暂不能创建评审运行。')
      const executorSeatIds = executeRunSeatIds(draft, item)
      assert(!executorSeatIds.has(reviewer.id), 'reviewer_not_independent', '评审席位不能是执行过该工作项的席位。')
      assert(seatCapabilitySet(roleCatalogOf(draft), reviewer).has('review'), 'capability_mismatch', '评审席位缺少 review 能力。')
      assert(
        activeSeatRunCount(draft, reviewer.id) < reviewer.capacity.maxRuns,
        'capacity_exceeded',
        '评审席位容量已满：' + reviewer.id,
      )
      const attemptNo = workItemRuns(draft, item).filter(run => run.kind === 'review').length + 1
      draft.runs[payload.reviewRunId] = {
        id: payload.reviewRunId,
        projectId: event.projectId,
        workItemId: item.id,
        objectiveId: null,
        kind: 'review',
        seatId: reviewer.id,
        sessionId: reviewer.sessionId,
        attemptNo,
        state: 'queued',
        idempotencyKey: 'review:' + payload.reviewRunId,
        deliveryId: null,
        messageId: null,
        receiptSeq: null,
        createdAt: event.at,
        updatedAt: event.at,
      }
      item.runIds.push(payload.reviewRunId)
      touchWorkItem(item, event.at, {
        reviewerSeatId: reviewer.id,
        waitingOn: { kind: 'review', refId: payload.reviewRunId, reason: 'review_requested' },
      })
      break
    }

    case 'review.completed': {
      for (const field of Object.keys(payload)) {
        assert(
          REVIEW_COMPLETED_FIELDS.has(field),
          'invalid_payload',
          'review.completed 包含不支持的字段：' + field,
        )
      }
      const item = requireWorkItem(draft, payload.workItemId)
      assert(item.state === 'review', 'invalid_transition', '只有 review 工作项可以提交评审结论。')
      const run = requireRun(draft, payload.reviewRunId)
      assert(run.kind === 'review', 'invalid_transition', '评审结论必须关联评审运行。')
      assert(run.workItemId === item.id, 'invalid_payload', '评审运行与工作项不匹配。')
      const verdict = normalizeVerdict(payload)
      if (run.reportIdempotencyKey === verdict.idempotencyKey) break
      assert(run.state === 'active', 'invalid_transition', '只有 active 评审运行可以提交结论。')
      assert(run.reportIdempotencyKey === undefined, 'verdict_already_exists', '评审运行已经提交过结论。')
      assert(item.reviewerSeatId === run.seatId, 'invalid_transition', '评审运行不是工作项当前指定的评审席位。')
      assert(!executeRunSeatIds(draft, item).has(run.seatId), 'reviewer_not_independent', '评审席位不能是执行过该工作项的席位。')
      run.state = 'reported'
      run.reportedAt = event.at
      run.reportIdempotencyKey = verdict.idempotencyKey
      run.updatedAt = event.at
      draft.verdicts[run.id] = {
        runId: run.id,
        ...verdict,
        createdAt: event.at,
      }
      item.reviewCycles += 1
      if (verdict.verdict === 'pass') {
        if (item.requiresApproval) {
          moveToWaitingHuman(item, event.at, { kind: 'gate', reason: 'completion' })
        } else {
          touchWorkItem(item, event.at, { state: 'done', waitingOn: null })
        }
      } else if (item.reviewCycles < draft.policy.review.maxCycles) {
        moveToReady(item, event.at, 'rework')
      } else {
        moveToWaitingHuman(item, event.at, {
          kind: 'input',
          reason: 'review_cycles_exhausted',
          refId: run.id,
        }, { clearAssignee: true, clearReviewer: true })
      }
      break
    }

    default:
      fail('unknown_event', '未知事件类型：' + event.type)
  }

  assertProjectInvariants(draft)
  return draft
}

export function assertProjectInvariants(state) {
  assertPlainObject(state, '项目投影')
  assert(state.schemaVersion === SCHEMA_VERSION, 'invariant_violation', '项目投影版本不匹配。')
  assert(Number.isSafeInteger(state.lastSeq) && state.lastSeq >= 0, 'invariant_violation', 'lastSeq 无效。')
  assert(
    isPlainObject(state.policy?.assignment) && ASSIGNMENT_MODE_SET.has(state.policy.assignment.mode),
    'invariant_violation',
    '自动分派策略无效。',
  )
  if (state.project === null) {
    assert(state.lastSeq === 0, 'invariant_violation', '空投影不应有事件序号。')
    return
  }
  assertNonEmptyString(state.project.id, '项目 ID')
  assert(Array.isArray(state.project.roleCatalog), 'invariant_violation', '项目角色目录必须是数组。')
  const catalogRoleIds = new Set()
  for (const role of state.project.roleCatalog) {
    assert(isPlainObject(role), 'invariant_violation', '角色目录项必须是对象。')
    assert(typeof role.id === 'string' && role.id.trim().length > 0, 'invariant_violation', '角色目录项缺少 id。')
    assert(!catalogRoleIds.has(role.id), 'invariant_violation', '角色目录存在重复角色：' + role.id)
    catalogRoleIds.add(role.id)
    assert(Array.isArray(role.capabilities) && role.capabilities.length > 0, 'invariant_violation', '角色能力目录无效：' + role.id)
    assert(new Set(role.capabilities).size === role.capabilities.length, 'invariant_violation', '角色能力重复：' + role.id)
    for (const capability of role.capabilities) {
      assert(typeof capability === 'string' && capability.length > 0, 'invariant_violation', '角色能力名称无效：' + role.id)
    }
  }

  for (const [id, seat] of Object.entries(state.seats)) {
    assert(seat.id === id, 'invariant_violation', '席位键与 ID 不一致：' + id)
    assert(Array.isArray(seat.roles) && seat.roles.length > 0, 'invariant_violation', '席位 roles 无效：' + id)
    assert(new Set(seat.roles).size === seat.roles.length, 'invariant_violation', '席位角色重复：' + id)
    for (const roleId of seat.roles) {
      assert(catalogRoleIds.has(roleId), 'invariant_violation', '席位引用了不存在的角色：' + id + ':' + roleId)
    }
    assert(
      isPlainObject(seat.capacity) && Number.isSafeInteger(seat.capacity.maxRuns) && seat.capacity.maxRuns > 0,
      'invariant_violation',
      '席位容量无效：' + id,
    )
  }

  for (const [id, plan] of Object.entries(state.plans)) {
    assert(plan.id === id, 'invariant_violation', '计划键与 ID 不一致：' + id)
    assert(plan.projectId === state.project.id, 'invariant_violation', '计划不属于当前项目：' + id)
    assert(plan.state === 'accepted', 'invariant_violation', '计划状态无效：' + id)
    assert(Object.hasOwn(state.objectives, plan.objectiveId), 'invariant_violation', '计划引用的目标不存在：' + id)
    assert(Array.isArray(plan.items), 'invariant_violation', '计划 items 必须是数组：' + id)
    const keys = new Set()
    const workItemIds = new Set()
    for (const entry of plan.items) {
      assert(isPlainObject(entry), 'invariant_violation', '计划条目必须是对象：' + id)
      assert(typeof entry.key === 'string' && entry.key.length > 0, 'invariant_violation', '计划条目缺少 key：' + id)
      assert(typeof entry.workItemId === 'string' && entry.workItemId.length > 0, 'invariant_violation', '计划条目缺少 workItemId：' + id)
      assert(!keys.has(entry.key), 'invariant_violation', '计划条目 key 重复：' + id + ':' + entry.key)
      assert(!workItemIds.has(entry.workItemId), 'invariant_violation', '计划条目 workItemId 重复：' + id + ':' + entry.workItemId)
      keys.add(entry.key)
      workItemIds.add(entry.workItemId)
      assert(Object.hasOwn(state.workItems, entry.workItemId), 'invariant_violation', '计划引用的工作项不存在：' + entry.workItemId)
      const workItem = state.workItems[entry.workItemId]
      assert(workItem.objectiveId === plan.objectiveId, 'invariant_violation', '计划工作项目标不一致：' + entry.workItemId)
    }
  }

  for (const [id, item] of Object.entries(state.workItems)) {
    assert(item.id === id, 'invariant_violation', '工作项键与 ID 不一致：' + id)
    assert(WORK_ITEM_STATE_SET.has(item.state), 'invariant_violation', '工作项状态无效：' + id)
    const waiting = item.waitingOn
    if (TERMINAL_WORK_ITEM_STATE_SET.has(item.state)) {
      assert(waiting === null, 'invariant_violation', '终态工作项不能有 waitingOn：' + id)
    } else {
      assert(isPlainObject(waiting), 'invariant_violation', '非终态工作项必须有 waitingOn：' + id)
      assert(WAITING_ON_KIND_SET.has(waiting.kind), 'invariant_violation', '工作项 waitingOn.kind 无效：' + id)
      const allowed = WAITING_KINDS_BY_WORK_ITEM_STATE[item.state] ?? []
      assert(allowed.includes(waiting.kind), 'invariant_violation', '工作项状态与 waitingOn.kind 不匹配：' + id)
    }
    assert(Array.isArray(item.dependencies), 'invariant_violation', '工作项 dependencies 必须是数组。')
    for (const dependencyId of item.dependencies) {
      assert(state.workItems[dependencyId] !== undefined, 'invariant_violation', '工作项依赖不存在：' + dependencyId)
    }
    assert(Array.isArray(item.requiredCapabilities), 'invariant_violation', '工作项 requiredCapabilities 必须是数组：' + id)
    assert(new Set(item.requiredCapabilities).size === item.requiredCapabilities.length, 'invariant_violation', '工作项能力要求重复：' + id)
    if (!TERMINAL_WORK_ITEM_STATE_SET.has(item.state)) {
      assert(
        roleCatalogSupportsWorkItem(state.project.roleCatalog, item),
        'invariant_violation',
        '未完成工作项的角色和能力要求无法由角色目录满足：' + id,
      )
      if (item.assigneeSeatId !== null) {
        const seat = state.seats[item.assigneeSeatId]
        assert(seat !== undefined, 'invariant_violation', '工作项分派席位不存在：' + id)
        assert(
          seatSupportsWorkItem(state.project.roleCatalog, seat, item),
          'invariant_violation',
          '工作项分派席位不再满足要求：' + id,
        )
      }
      if (item.reviewerSeatId !== null) {
        const seat = state.seats[item.reviewerSeatId]
        assert(seat !== undefined, 'invariant_violation', '工作项评审席位不存在：' + id)
        assert(
          seatCapabilitySet(state.project.roleCatalog, seat).has('review'),
          'invariant_violation',
          '工作项评审席位缺少 review 能力：' + id,
        )
      }
    }
    assert(Array.isArray(item.runIds), 'invariant_violation', '工作项 runIds 必须是数组。')
    assert(new Set(item.runIds).size === item.runIds.length, 'invariant_violation', '工作项 runIds 重复：' + id)
    for (const runId of item.runIds) {
      const run = state.runs[runId]
      assert(run !== undefined, 'invariant_violation', '工作项引用了不存在的运行：' + runId)
      assert(run.workItemId === item.id, 'invariant_violation', '运行与工作项归属不一致：' + runId)
    }
    assert(activeRunsOfKind(state, item, 'execute').length <= 1, 'invariant_violation', '一个工作项存在多个未结束执行运行：' + id)
    assert(activeRunsOfKind(state, item, 'review').length <= 1, 'invariant_violation', '一个工作项存在多个未结束评审运行：' + id)
    if (item.state === 'assigned' || item.state === 'running') {
      const active = activeRunsOfKind(state, item, 'execute')
      assert(active.length === 1, 'invariant_violation', '执行中的工作项必须恰好有一个未结束执行运行：' + id)
      assert(item.waitingOn.refId === active[0].id, 'invariant_violation', '工作项等待的运行与当前执行运行不一致：' + id)
    }
  }

  for (const [id, run] of Object.entries(state.runs)) {
    assert(run.id === id, 'invariant_violation', '运行键与 ID 不一致：' + id)
    assert(RUN_KIND_SET.has(run.kind), 'invariant_violation', '运行类型无效：' + id)
    assert(RUN_STATE_SET.has(run.state), 'invariant_violation', '运行状态无效：' + id)
    assert(run.deliveryId === null || (typeof run.deliveryId === 'string' && run.deliveryId.length > 0), 'invariant_violation', '运行 deliveryId 无效：' + id)
    assert(run.messageId === null || (typeof run.messageId === 'string' && run.messageId.length > 0), 'invariant_violation', '运行 messageId 无效：' + id)
    assert(run.receiptSeq === null || (Number.isSafeInteger(run.receiptSeq) && run.receiptSeq >= 0), 'invariant_violation', '运行 receiptSeq 无效：' + id)
    assert(run.kind === 'plan' || run.workItemId !== null, 'invariant_violation', '执行/评审运行必须关联工作项：' + id)
    if (run.workItemId !== null) {
      const item = state.workItems[run.workItemId]
      assert(item !== undefined, 'invariant_violation', '运行引用了不存在的工作项：' + id)
      assert(item.runIds.includes(id), 'invariant_violation', '工作项未登记该运行：' + id)
    }
    if (run.state === 'reported') {
      if (run.kind === 'execute') assert(state.reports[id] !== undefined, 'invariant_violation', '已汇报的执行运行缺少报告：' + id)
      if (run.kind === 'review') assert(state.verdicts[id] !== undefined, 'invariant_violation', '已汇报的评审运行缺少结论：' + id)
    }
  }

  for (const [runId, report] of Object.entries(state.reports)) {
    const run = state.runs[runId]
    assert(run !== undefined, 'invariant_violation', '报告引用了不存在的运行：' + runId)
    assert(run.kind === 'execute', 'invariant_violation', '只有执行运行可以有报告：' + runId)
    assert(report.runId === runId, 'invariant_violation', '报告 runId 不一致：' + runId)
    assert(run.state === 'reported' || run.state === 'settled', 'invariant_violation', '报告对应运行状态无效：' + runId)
    assert(report.status === 'done' || report.status === 'blocked', 'invariant_violation', '报告状态无效：' + runId)
    assert(typeof report.summary === 'string' && report.summary.trim().length > 0, 'invariant_violation', '报告缺少摘要：' + runId)
    assert(Array.isArray(report.artifacts), 'invariant_violation', '报告 artifacts 必须是数组：' + runId)
    assert(Array.isArray(report.checks), 'invariant_violation', '报告 checks 必须是数组：' + runId)
    if (report.status === 'done') {
      assert(report.artifacts.length > 0, 'invariant_violation', '完成报告缺少成果引用：' + runId)
      assert(report.checks.length > 0, 'invariant_violation', '完成报告缺少检查项：' + runId)
    } else {
      assert(
        typeof report.blockedReason === 'string' && report.blockedReason.trim().length > 0,
        'invariant_violation',
        '阻塞报告缺少阻塞原因：' + runId,
      )
    }
  }

  for (const [runId, verdict] of Object.entries(state.verdicts)) {
    const run = state.runs[runId]
    assert(run !== undefined, 'invariant_violation', '评审结论引用了不存在的运行：' + runId)
    assert(run.kind === 'review', 'invariant_violation', '只有评审运行可以有结论：' + runId)
    assert(verdict.runId === runId, 'invariant_violation', '评审结论 runId 不一致：' + runId)
    assert(run.state === 'reported' || run.state === 'settled', 'invariant_violation', '评审结论对应运行状态无效：' + runId)
    assert(verdict.verdict === 'pass' || verdict.verdict === 'fail', 'invariant_violation', '评审结论值无效：' + runId)
    assert(Array.isArray(verdict.findings), 'invariant_violation', '评审 findings 必须是数组：' + runId)
    for (const finding of verdict.findings) {
      assert(
        typeof finding === 'string' && finding.trim().length > 0,
        'invariant_violation',
        '评审发现必须是非空字符串：' + runId,
      )
    }
    assert(
      verdict.severity === null || (typeof verdict.severity === 'string' && verdict.severity.length > 0),
      'invariant_violation',
      '评审严重度无效：' + runId,
    )
  }
}

export function replayProject(events) {
  let state = createEmptyState()
  for (const event of events) state = applyEvent(state, event)
  return state
}
