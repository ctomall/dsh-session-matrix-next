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
export const ASSIGNMENT_MODES = ['auto', 'manual', 'claim']
export const SESSION_ROTATION_MODES = ['manual', 'perWorkItem', 'perPhase']

export const RETRY_BACKOFF_BASE_MS = 30_000
export const RETRY_BACKOFF_MAX_MS = 300_000
export const RUN_SLA_MS = 10 * 60_000
export const REVIEW_SLA_MS = 20 * 60_000
export const SLA_ESCALATION_DEFAULT_MS = 2 * 60_000
export const DEFAULT_CLAIM_TIMEOUT_MS = 2 * 60_000
export const BUDGET_WARN_RATIO = 0.8
export const AUTO_ENGINE_RETENTION_HOURS = 48
export const AUTO_ENGINE_EVENT_FIELDS = Object.freeze({
  'workItem.assigned': 'assigned',
  'run.reported': 'reported',
  'review.completed': 'reviewed',
})

export const POLICY_LIMITS = Object.freeze({
  reviewMaxCycles: Object.freeze({ min: 1, max: 20 }),
  retryMaxAttempts: Object.freeze({ min: 0, max: 20 }),
  retryBackoffBaseMs: Object.freeze({ min: 1_000, max: 3_600_000 }),
  retryBackoffMaxMs: Object.freeze({ min: 1_000, max: 3_600_000 }),
  retryQuarantineAfterFailures: Object.freeze({ min: 1, max: 20 }),
  retryQuarantineMs: Object.freeze({ min: 1_000, max: 3_600_000 }),
  slaExecuteMs: Object.freeze({ min: 1_000, max: 86_400_000 }),
  slaReviewMs: Object.freeze({ min: 1_000, max: 86_400_000 }),
  slaEscalationMs: Object.freeze({ min: 1_000, max: 86_400_000 }),
  assignmentClaimTimeoutMs: Object.freeze({ min: 1_000, max: 86_400_000 }),
  budgetsProjectDailyTokens: Object.freeze({ min: 0, max: 1_000_000_000 }),
  budgetsProjectDailyWakeups: Object.freeze({ min: 0, max: 1_000_000 }),
  budgetsProjectMaxConcurrentRuns: Object.freeze({ min: 1, max: 100 }),
  budgetsSeatDailyTokens: Object.freeze({ min: 0, max: 1_000_000_000 }),
  budgetsSeatDailyWakeups: Object.freeze({ min: 0, max: 1_000_000 }),
  budgetsContextHighWaterPercent: Object.freeze({ min: 0, max: 100 }),
  sessionContextHighWaterPercent: Object.freeze({ min: 1, max: 100 }),
  retentionEventMaxAgeDays: Object.freeze({ min: 0, max: 3650 }),
  retentionEventMaxEvents: Object.freeze({ min: 0, max: 1_000_000 }),
})

export function createDefaultPolicy() {
  return {
    assignment: { mode: 'auto', claimTimeoutMs: DEFAULT_CLAIM_TIMEOUT_MS },
    review: { maxCycles: 2 },
    retry: {
      maxAttempts: 2,
      backoffBaseMs: RETRY_BACKOFF_BASE_MS,
      backoffMaxMs: RETRY_BACKOFF_MAX_MS,
      quarantineAfterFailures: 3,
      quarantineMs: 300_000,
    },
    sla: {
      executeMs: RUN_SLA_MS,
      reviewMs: REVIEW_SLA_MS,
      escalationMs: SLA_ESCALATION_DEFAULT_MS,
    },
    budgets: {
      project: { dailyTokens: 2_000_000, dailyWakeups: 120, maxConcurrentRuns: 4 },
      seat: { dailyTokens: 500_000, dailyWakeups: 60 },
      contextHighWaterPercent: 80,
    },
    gates: {
      executionRisks: ['high'],
      completionRisks: ['high'],
    },
    retention: {
      eventMaxAgeDays: 30,
      eventMaxEvents: 20_000,
    },
    sessions: {
      autoCreateSeats: false,
      rotationMode: 'manual',
      contextHighWaterPercent: 75,
      allowReplacement: true,
    },
  }
}

/**
 * Read session policy with safe fallbacks for aggregates written before the
 * sessions section existed. Automatic replacement remains off unless the
 * stored policy explicitly enables it.
 */
export function sessionPolicyOf(policy) {
  const raw = policy?.sessions ?? {}
  return {
    autoCreateSeats: raw.autoCreateSeats === true,
    rotationMode: SESSION_ROTATION_MODES.includes(raw.rotationMode) ? raw.rotationMode : 'manual',
    contextHighWaterPercent: Number.isSafeInteger(raw.contextHighWaterPercent)
      ? raw.contextHighWaterPercent
      : 75,
    allowReplacement: raw.allowReplacement === true,
    agentPreset: typeof raw.agentPreset === 'string' && raw.agentPreset.trim().length > 0
      ? raw.agentPreset.trim()
      : null,
  }
}

/**
 * Read SLA policy with safe fallbacks. Aggregates compacted before the
 * escalation delay existed keep loading; the second-stage delay defaults to
 * two minutes until the next policy update.
 */
export function slaPolicyOf(policy) {
  const raw = policy?.sla ?? {}
  return {
    executeMs: Number.isSafeInteger(raw.executeMs) ? raw.executeMs : RUN_SLA_MS,
    reviewMs: Number.isSafeInteger(raw.reviewMs) ? raw.reviewMs : REVIEW_SLA_MS,
    escalationMs: Number.isSafeInteger(raw.escalationMs)
      ? raw.escalationMs
      : SLA_ESCALATION_DEFAULT_MS,
  }
}

/**
 * Read assignment policy with safe defaults for older snapshots and for
 * policies that predate the claim timeout. Claim mode is explicit; anything
 * unknown falls back to automatic assignment.
 */
export function assignmentPolicyOf(policy) {
  const raw = policy?.assignment ?? {}
  return {
    mode: ASSIGNMENT_MODE_SET.has(raw.mode) ? raw.mode : 'auto',
    claimTimeoutMs: Number.isSafeInteger(raw.claimTimeoutMs)
      ? raw.claimTimeoutMs
      : DEFAULT_CLAIM_TIMEOUT_MS,
  }
}

export const EXCEPTION_KINDS = [
  'gate',
  'blocked',
  'retry_exhausted',
  'not_retryable',
  'review_cycles_exhausted',
  'review_run_failed',
  'run_cancelled',
  'gate_rejected',
  'dependency_cancelled',
  'budget',
  'input',
  'sla_escalated',
]

export const EXCEPTION_OPTIONS_BY_KIND = Object.freeze({
  gate: Object.freeze(['approve', 'reject']),
  blocked: Object.freeze(['unblock', 'cancel']),
  retry_exhausted: Object.freeze(['retry', 'cancel']),
  not_retryable: Object.freeze(['retry', 'cancel']),
  review_cycles_exhausted: Object.freeze(['retry_review', 'cancel']),
  review_run_failed: Object.freeze(['retry_review', 'cancel']),
  run_cancelled: Object.freeze(['retry', 'cancel']),
  gate_rejected: Object.freeze(['retry', 'cancel']),
  dependency_cancelled: Object.freeze(['requeue', 'cancel']),
  budget: Object.freeze(['acknowledge']),
  input: Object.freeze(['retry', 'cancel']),
  sla_escalated: Object.freeze(['continue', 'cancel']),
})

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
  maxRevisions: 3,
  maxKeyLength: 80,
  maxTitleLength: 160,
  maxBriefLength: 4000,
  maxAcceptanceCriteria: 10,
  maxAcceptanceCriterionLength: 500,
  maxDependencies: 20,
  maxDependencyLength: 80,
  maxRoleLength: 80,
  maxPhaseLength: 80,
  maxTaskTypeLength: 80,
  maxPaths: 20,
  maxPathLength: 300,
  maxActions: 20,
  maxActionLength: 80,
  maxRequiredCapabilities: 10,
  maxCapabilityLength: 80,
})

const TASK_TYPE_KEYWORD_RULES = Object.freeze([
  ['deploy', ['deploy', 'deployment', 'release', 'rollout', 'publish', '发布', '上线', '部署']],
  ['migrate', ['migrate', 'migration', '迁移']],
  ['fix', ['fix', 'bugfix', 'bug', 'hotfix', '修复', '缺陷', '纠错']],
  ['test', ['test', 'tests', 'testing', 'verify', 'verification', '测试', '验证']],
  ['docs', ['doc', 'docs', 'documentation', 'readme', '文档', '说明']],
  ['refactor', ['refactor', 'refactoring', 'cleanup', '重构', '清理']],
  ['build', ['build', 'compile', '构建', '编译']],
  ['research', ['research', 'investigate', 'analysis', 'analyze', '调研', '分析']],
  ['design', ['design', '设计']],
  ['review', ['review', 'audit', '评审', '审查']],
  ['security', ['security', '安全']],
  ['feature', ['feature', 'implement', 'implementation', '开发', '功能', '实现']],
])

function keywordMatchesText(text, keyword) {
  if (/^[a-z0-9]+$/.test(keyword)) {
    return new RegExp('(^|[^a-z0-9])' + keyword + '([^a-z0-9]|$)').test(text)
  }
  return text.includes(keyword)
}

function inferTaskTypeFromText(text) {
  const value = String(text ?? '').toLowerCase()
  if (value.trim().length === 0) return null
  for (const [taskType, keywords] of TASK_TYPE_KEYWORD_RULES) {
    if (keywords.some(keyword => keywordMatchesText(value, keyword))) return taskType
  }
  return null
}

/**
 * Deterministic task-type inference for work items that do not declare one.
 * The title is inspected before the brief and the keyword table order is the
 * tie-breaker, so the same text always produces the same type. Explicit
 * taskType values are never overridden.
 */
export function inferTaskType(title, brief = '') {
  return inferTaskTypeFromText(title) ?? inferTaskTypeFromText(brief)
}

export function effectiveTaskType(item) {
  const explicit = typeof item?.taskType === 'string' ? item.taskType.trim() : ''
  return explicit.length > 0 ? explicit : inferTaskType(item?.title, item?.brief)
}

function isSafeRelativeProjectPath(value) {
  return !value.startsWith('/')
    && !value.startsWith('\\')
    && !/^[A-Za-z]:/.test(value)
    && !value.split(/[\\/]+/).includes('..')
}

function normalizeWorkItemScopeList(value, label, { maxCount, maxLength, relativePath = false }) {
  assertStringArray(value, label)
  const normalized = value.map(entry => entry.trim())
  assert(normalized.length <= maxCount, 'invalid_payload', label + '最多允许 ' + maxCount + ' 个。')
  assertUniqueStrings(normalized, label)
  for (const entry of normalized) {
    assert(entry.length <= maxLength, 'invalid_payload', label + '的单条内容不能超过 ' + maxLength + ' 个字符。')
    if (relativePath) {
      assert(isSafeRelativeProjectPath(entry), 'invalid_payload', label + '必须是项目内相对路径：' + entry)
    }
  }
  return normalized
}

export function workItemPathsOf(item) {
  return Array.isArray(item?.paths)
    ? item.paths.filter(entry => typeof entry === 'string' && entry.length > 0)
    : []
}

export function workItemActionsOf(item) {
  return Array.isArray(item?.actions)
    ? item.actions.filter(entry => typeof entry === 'string' && entry.length > 0)
    : []
}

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

export const CONSTRAINT_TYPES = Object.freeze(['deny', 'require', 'gate', 'guideline'])
export const CONSTRAINT_ARGUMENTS = Object.freeze(['any', 'path', 'command', 'url', 'text'])
export const CONSTRAINT_GATE_STAGES = Object.freeze(['execution', 'completion'])
export const CONSTRAINT_LIMITS = Object.freeze({
  maxConstraints: 50,
  maxTitleLength: 80,
  maxDescriptionLength: 500,
  maxRoleCount: 20,
  maxScopeValueCount: 20,
  maxScopeValueLength: 300,
  maxToolLength: 100,
  maxPatternLength: 200,
  maxRequiredChecks: 20,
  maxRequiredArtifacts: 20,
  maxRequiredCheckLength: 120,
  maxRequiredArtifactLength: 300,
  maxDocPathLength: 500,
  maxDocHashLength: 128,
  maxConstraintFindings: 50,
  maxConstraintFindingLength: 1000,
})

const PLAN_FIELDS = new Set(['planId', 'objectiveId', 'items', 'planRunId'])
const PLAN_REQUESTED_FIELDS = new Set(['objectiveId', 'planRunId', 'seatId'])
const PLAN_REJECTED_FIELDS = new Set(['planRunId', 'issues'])
const PLAN_ITEM_FIELDS = new Set([
  'key',
  'workItemId',
  'title',
  'brief',
  'acceptanceCriteria',
  'requiredRole',
  'requiredCapabilities',
  'phase',
  'taskType',
  'paths',
  'actions',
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
const REPORT_ARTIFACT_FIELDS = new Set(['path', 'description', 'sha256', 'size'])
const REPORT_CHECK_FIELDS = new Set(['name', 'status', 'detail'])
const REPORT_CHECK_STATUS_SET = new Set(REPORT_CHECK_STATUSES)
const REVIEW_COMPLETED_FIELDS = new Set([
  'workItemId',
  'reviewRunId',
  'verdict',
  'findings',
  'severity',
  'constraintFindings',
  'idempotencyKey',
])
const EXCEPTION_OPENED_FIELDS = new Set([
  'id',
  'kind',
  'workItemId',
  'runId',
  'reason',
  'options',
])
const EXCEPTION_RESOLVED_FIELDS = new Set(['id', 'value', 'reason', 'apply'])

const WORK_ITEM_STATE_SET = new Set(WORK_ITEM_STATES)
const TERMINAL_WORK_ITEM_STATE_SET = new Set(TERMINAL_WORK_ITEM_STATES)
const RUN_STATE_SET = new Set(RUN_STATES)
const TERMINAL_RUN_STATE_SET = new Set(TERMINAL_RUN_STATES)
const RUN_KIND_SET = new Set(RUN_KINDS)
const RISK_LEVEL_SET = new Set(RISK_LEVELS)
const ASSIGNMENT_MODE_SET = new Set(ASSIGNMENT_MODES)
const CONSTRAINT_TYPE_SET = new Set(CONSTRAINT_TYPES)
const CONSTRAINT_ARGUMENT_SET = new Set(CONSTRAINT_ARGUMENTS)
const CONSTRAINT_GATE_STAGE_SET = new Set(CONSTRAINT_GATE_STAGES)
const CONSTRAINT_COMMON_FIELDS = new Set([
  'id',
  'type',
  'title',
  'description',
  'enabled',
  'reviewRequired',
  'scope',
])
const CONSTRAINT_TYPE_FIELDS = {
  deny: new Set(['tool', 'argument', 'pattern']),
  require: new Set(['requiredChecks', 'requiredArtifacts']),
  gate: new Set(['gateStage']),
  guideline: new Set(['docRef']),
}
const WAITING_ON_KIND_SET = new Set(WAITING_ON_KINDS)
const EXCEPTION_KIND_SET = new Set(EXCEPTION_KINDS)
const POLICY_FIELDS = new Set(['assignment', 'review', 'retry', 'sla', 'budgets', 'gates', 'retention', 'sessions'])

const WAITING_KINDS_BY_WORK_ITEM_STATE = {
  open: ['dependency'],
  ready: ['assignment', 'retry'],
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

function activeProjectRunCount(state) {
  let count = 0
  for (const run of Object.values(state.runs ?? {})) {
    if (ACTIVE_RUN_STATES.has(run.state)) count += 1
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
    // Unbound seats remain as audit records but no longer participate in
    // assignment or capability checks, so their historical roles must not
    // block catalog maintenance.
    if (seat.state !== 'bound') continue
    for (const roleId of seat.roles) {
      assert(nextRoles.has(roleId), 'role_in_use', '角色仍被席位使用，不能移除：' + roleId)
    }
  }
  for (const constraint of state.project?.constraints ?? []) {
    for (const roleId of constraint?.scope?.roles ?? []) {
      assert(nextRoles.has(roleId), 'role_in_use', '角色仍被项目约束使用，不能移除：' + roleId)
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

function policyInteger(value, label, limits) {
  assert(Number.isSafeInteger(value), 'invalid_payload', label + ' 必须是整数。')
  assert(
    value >= limits.min && value <= limits.max,
    'invalid_payload',
    label + ' 必须在 ' + limits.min + ' 到 ' + limits.max + ' 之间。',
  )
  return value
}

function policyRiskList(value, label) {
  assert(Array.isArray(value), 'invalid_payload', label + ' 必须是风险级别数组。')
  const result = []
  const seen = new Set()
  for (const risk of value) {
    assert(RISK_LEVEL_SET.has(risk), 'invalid_payload', label + ' 包含无效风险级别：' + String(risk))
    assert(!seen.has(risk), 'invalid_payload', label + ' 不能包含重复风险级别。')
    seen.add(risk)
    result.push(risk)
  }
  return result
}

function parsePolicyPatch(value) {
  assert(isPlainObject(value), 'invalid_payload', '策略必须是对象。')
  for (const field of Object.keys(value)) {
    assert(POLICY_FIELDS.has(field), 'invalid_payload', '策略包含不支持的字段：' + field)
  }
  const patch = {}
  if (Object.hasOwn(value, 'assignment')) {
    assert(isPlainObject(value.assignment), 'invalid_payload', 'assignment 策略必须是对象。')
    assert(Object.keys(value.assignment).length > 0, 'invalid_payload', 'assignment 策略至少需要一个字段。')
    const assignment = {}
    for (const field of Object.keys(value.assignment)) {
      if (field === 'mode') {
        assert(
          ASSIGNMENT_MODE_SET.has(value.assignment.mode),
          'invalid_payload',
          '分派模式必须是 auto / manual / claim。',
        )
        assignment.mode = value.assignment.mode
      } else if (field === 'claimTimeoutMs') {
        assignment.claimTimeoutMs = policyInteger(
          value.assignment.claimTimeoutMs,
          'assignment.claimTimeoutMs',
          POLICY_LIMITS.assignmentClaimTimeoutMs,
        )
      } else {
        assert(false, 'invalid_payload', 'assignment 策略包含不支持的字段：' + field)
      }
    }
    patch.assignment = assignment
  }
  if (Object.hasOwn(value, 'review')) {
    assert(isPlainObject(value.review), 'invalid_payload', 'review 策略必须是对象。')
    assert(Object.keys(value.review).length > 0, 'invalid_payload', 'review 策略至少需要一个字段。')
    for (const field of Object.keys(value.review)) {
      assert(field === 'maxCycles', 'invalid_payload', 'review 策略包含不支持的字段：' + field)
    }
    patch.review = {
      maxCycles: policyInteger(value.review.maxCycles, 'review.maxCycles', POLICY_LIMITS.reviewMaxCycles),
    }
  }
  if (Object.hasOwn(value, 'retry')) {
    assert(isPlainObject(value.retry), 'invalid_payload', 'retry 策略必须是对象。')
    assert(Object.keys(value.retry).length > 0, 'invalid_payload', 'retry 策略至少需要一个字段。')
    const retry = {}
    const fieldSpecs = {
      maxAttempts: ['maxAttempts', POLICY_LIMITS.retryMaxAttempts],
      backoffBaseMs: ['backoffBaseMs', POLICY_LIMITS.retryBackoffBaseMs],
      backoffMaxMs: ['backoffMaxMs', POLICY_LIMITS.retryBackoffMaxMs],
      quarantineAfterFailures: ['quarantineAfterFailures', POLICY_LIMITS.retryQuarantineAfterFailures],
      quarantineMs: ['quarantineMs', POLICY_LIMITS.retryQuarantineMs],
    }
    for (const field of Object.keys(value.retry)) {
      const specification = fieldSpecs[field]
      assert(specification !== undefined, 'invalid_payload', 'retry 策略包含不支持的字段：' + field)
      retry[specification[0]] = policyInteger(value.retry[field], 'retry.' + field, specification[1])
    }
    patch.retry = retry
  }
  if (Object.hasOwn(value, 'sla')) {
    assert(isPlainObject(value.sla), 'invalid_payload', 'sla 策略必须是对象。')
    assert(Object.keys(value.sla).length > 0, 'invalid_payload', 'sla 策略至少需要一个字段。')
    const sla = {}
    const fieldSpecs = {
      executeMs: ['executeMs', POLICY_LIMITS.slaExecuteMs],
      reviewMs: ['reviewMs', POLICY_LIMITS.slaReviewMs],
      escalationMs: ['escalationMs', POLICY_LIMITS.slaEscalationMs],
    }
    for (const field of Object.keys(value.sla)) {
      const specification = fieldSpecs[field]
      assert(specification !== undefined, 'invalid_payload', 'sla 策略包含不支持的字段：' + field)
      sla[specification[0]] = policyInteger(value.sla[field], 'sla.' + field, specification[1])
    }
    patch.sla = sla
  }
  if (Object.hasOwn(value, 'gates')) {
    assert(isPlainObject(value.gates), 'invalid_payload', 'gates 策略必须是对象。')
    assert(Object.keys(value.gates).length > 0, 'invalid_payload', 'gates 策略至少需要一个字段。')
    const gates = {}
    for (const field of Object.keys(value.gates)) {
      if (field === 'executionRisks') {
        gates.executionRisks = policyRiskList(value.gates.executionRisks, 'gates.executionRisks')
      } else if (field === 'completionRisks') {
        gates.completionRisks = policyRiskList(value.gates.completionRisks, 'gates.completionRisks')
      } else {
        assert(false, 'invalid_payload', 'gates 策略包含不支持的字段：' + field)
      }
    }
    patch.gates = gates
  }
  if (Object.hasOwn(value, 'budgets')) {
    assert(isPlainObject(value.budgets), 'invalid_payload', 'budgets 策略必须是对象。')
    assert(Object.keys(value.budgets).length > 0, 'invalid_payload', 'budgets 策略至少需要一个字段。')
    const budgets = {}
    for (const field of Object.keys(value.budgets)) {
      if (field === 'project') {
        const raw = value.budgets.project
        assert(isPlainObject(raw), 'invalid_payload', 'budgets.project 必须是对象。')
        assert(Object.keys(raw).length > 0, 'invalid_payload', 'budgets.project 至少需要一个字段。')
        const project = {}
        const specs = {
          dailyTokens: ['dailyTokens', POLICY_LIMITS.budgetsProjectDailyTokens],
          dailyWakeups: ['dailyWakeups', POLICY_LIMITS.budgetsProjectDailyWakeups],
          maxConcurrentRuns: ['maxConcurrentRuns', POLICY_LIMITS.budgetsProjectMaxConcurrentRuns],
        }
        for (const key of Object.keys(raw)) {
          const specification = specs[key]
          assert(specification !== undefined, 'invalid_payload', 'budgets.project 包含不支持的字段：' + key)
          project[specification[0]] = policyInteger(raw[key], 'budgets.project.' + key, specification[1])
        }
        budgets.project = project
      } else if (field === 'seat') {
        const raw = value.budgets.seat
        assert(isPlainObject(raw), 'invalid_payload', 'budgets.seat 必须是对象。')
        assert(Object.keys(raw).length > 0, 'invalid_payload', 'budgets.seat 至少需要一个字段。')
        const seat = {}
        const specs = {
          dailyTokens: ['dailyTokens', POLICY_LIMITS.budgetsSeatDailyTokens],
          dailyWakeups: ['dailyWakeups', POLICY_LIMITS.budgetsSeatDailyWakeups],
        }
        for (const key of Object.keys(raw)) {
          const specification = specs[key]
          assert(specification !== undefined, 'invalid_payload', 'budgets.seat 包含不支持的字段：' + key)
          seat[specification[0]] = policyInteger(raw[key], 'budgets.seat.' + key, specification[1])
        }
        budgets.seat = seat
      } else if (field === 'contextHighWaterPercent') {
        budgets.contextHighWaterPercent = policyInteger(
          value.budgets.contextHighWaterPercent,
          'budgets.contextHighWaterPercent',
          POLICY_LIMITS.budgetsContextHighWaterPercent,
        )
      } else {
        assert(false, 'invalid_payload', 'budgets 策略包含不支持的字段：' + field)
      }
    }
    patch.budgets = budgets
  }
  if (Object.hasOwn(value, 'retention')) {
    assert(isPlainObject(value.retention), 'invalid_payload', 'retention 策略必须是对象。')
    assert(Object.keys(value.retention).length > 0, 'invalid_payload', 'retention 策略至少需要一个字段。')
    const retention = {}
    const specs = {
      eventMaxAgeDays: POLICY_LIMITS.retentionEventMaxAgeDays,
      eventMaxEvents: POLICY_LIMITS.retentionEventMaxEvents,
    }
    for (const field of Object.keys(value.retention)) {
      const limits = specs[field]
      assert(limits !== undefined, 'invalid_payload', 'retention 策略包含不支持的字段：' + field)
      retention[field] = policyInteger(value.retention[field], 'retention.' + field, limits)
    }
    patch.retention = retention
  }
  if (Object.hasOwn(value, 'sessions')) {
    assert(isPlainObject(value.sessions), 'invalid_payload', 'sessions 策略必须是对象。')
    assert(Object.keys(value.sessions).length > 0, 'invalid_payload', 'sessions 策略至少需要一个字段。')
    const sessions = {}
    for (const field of Object.keys(value.sessions)) {
      if (field === 'autoCreateSeats') {
        assert(typeof value.sessions.autoCreateSeats === 'boolean', 'invalid_payload', 'sessions.autoCreateSeats 必须是布尔值。')
        sessions.autoCreateSeats = value.sessions.autoCreateSeats
      } else if (field === 'allowReplacement') {
        assert(typeof value.sessions.allowReplacement === 'boolean', 'invalid_payload', 'sessions.allowReplacement 必须是布尔值。')
        sessions.allowReplacement = value.sessions.allowReplacement
      } else if (field === 'rotationMode') {
        assert(
          SESSION_ROTATION_MODES.includes(value.sessions.rotationMode),
          'invalid_payload',
          'sessions.rotationMode 必须是 manual / perWorkItem / perPhase。',
        )
        sessions.rotationMode = value.sessions.rotationMode
      } else if (field === 'contextHighWaterPercent') {
        sessions.contextHighWaterPercent = policyInteger(
          value.sessions.contextHighWaterPercent,
          'sessions.contextHighWaterPercent',
          POLICY_LIMITS.sessionContextHighWaterPercent,
        )
      } else if (field === 'agentPreset') {
        const preset = value.sessions.agentPreset
        if (preset === null || preset === '') {
          sessions.agentPreset = null
        } else {
          assert(
            typeof preset === 'string' && preset.trim().length > 0 && preset.length <= 80,
            'invalid_payload',
            'sessions.agentPreset 必须是非空字符串、null，且不超过 80 个字符。',
          )
          sessions.agentPreset = preset.trim()
        }
      } else {
        assert(false, 'invalid_payload', 'sessions 策略包含不支持的字段：' + field)
      }
    }
    patch.sessions = sessions
  }
  return patch
}

function mergePolicyPatch(current, patch) {
  const next = structuredClone(current)
  if (patch.assignment !== undefined) next.assignment = { ...(next.assignment ?? {}), ...patch.assignment }
  if (patch.review !== undefined) next.review = { ...next.review, ...patch.review }
  if (patch.retry !== undefined) next.retry = { ...next.retry, ...patch.retry }
  if (patch.sla !== undefined) next.sla = { ...next.sla, ...patch.sla }
  if (patch.budgets !== undefined) {
    const currentBudgets = next.budgets
    next.budgets = { ...next.budgets, ...patch.budgets }
    if (patch.budgets.project !== undefined) {
      next.budgets.project = { ...currentBudgets.project, ...patch.budgets.project }
    }
    if (patch.budgets.seat !== undefined) {
      next.budgets.seat = { ...currentBudgets.seat, ...patch.budgets.seat }
    }
  }
  if (patch.gates !== undefined) next.gates = { ...next.gates, ...patch.gates }
  if (patch.retention !== undefined) next.retention = { ...next.retention, ...patch.retention }
  if (patch.sessions !== undefined) next.sessions = { ...(next.sessions ?? {}), ...patch.sessions }
  if (
    next.sessions !== undefined
    && next.sessions.rotationMode !== undefined
    && next.sessions.rotationMode !== 'manual'
    && next.sessions.allowReplacement !== true
  ) {
    assert(false, 'invalid_payload', '非手动会话轮换需要允许为已有席位创建替代会话。')
  }
  assert(
    next.retry.backoffMaxMs >= next.retry.backoffBaseMs,
    'invalid_payload',
    'retry.backoffMaxMs 不能小于 retry.backoffBaseMs。',
  )
  return next
}

function riskGateMatches(policyRisks, state, item) {
  if (!Array.isArray(policyRisks) || policyRisks.length === 0) return false
  const blockedRisks = new Set(policyRisks)
  if (typeof item?.risk === 'string' && blockedRisks.has(item.risk)) return true
  const objective = state.objectives?.[item?.objectiveId]
  return typeof objective?.risk === 'string' && blockedRisks.has(objective.risk)
}

export function workItemRequiresExecutionGate(state, item) {
  if (item?.requiresApproval === true) return true
  if (riskGateMatches(state.policy?.gates?.executionRisks, state, item)) return true
  return constraintGateMatches(state, item, 'execution')
}

export function workItemRequiresCompletionGate(state, item) {
  if (item?.requiresApproval === true) return true
  if (riskGateMatches(state.policy?.gates?.completionRisks, state, item)) return true
  return constraintGateMatches(state, item, 'completion')
}

function executionGatePending(state, item) {
  return item?.executionGateResolved !== true && workItemRequiresExecutionGate(state, item)
}

export function planExecutionGates(state) {
  return Object.values(state.workItems)
    .filter(item => (
      item.state === 'ready'
      && item.waitingOn?.kind === 'assignment'
      && executionGatePending(state, item)
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
    .map(item => item.id)
}

function automaticRotationPolicy(state) {
  const sessions = sessionPolicyOf(state.policy)
  if (sessions.allowReplacement !== true || sessions.rotationMode === 'manual') return null
  return sessions
}

function seatRunsInCurrentSession(state, seat) {
  return Object.values(state.runs ?? {}).filter(run => (
    run.seatId === seat.id && run.sessionId === seat.sessionId
  ))
}

function seatHasTerminalRunInCurrentSession(state, seat) {
  return seatRunsInCurrentSession(state, seat).some(run => TERMINAL_RUN_STATE_SET.has(run.state))
}

function seatSessionWorkItemId(state, seat) {
  if (typeof seat?.sessionWorkItemId === 'string' && seat.sessionWorkItemId.length > 0) {
    return seat.sessionWorkItemId
  }
  // Aggregates written before sessionWorkItemId existed can derive the
  // association from the latest run of the current session.
  const runs = seatRunsInCurrentSession(state, seat)
    .filter(run => typeof run.workItemId === 'string' && run.workItemId.length > 0)
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  return runs.length > 0 ? runs[runs.length - 1].workItemId : null
}

function seatContextPressureHigh(state, seat, sessions) {
  const usage = state.budgetUsage?.seats?.[seat.id]
  if (!isPlainObject(usage)) return false
  if (
    !Number.isSafeInteger(usage.pressureTokens)
    || usage.pressureTokens < 0
    || !Number.isSafeInteger(usage.contextWindow)
    || usage.contextWindow <= 0
  ) {
    return false
  }
  return (usage.pressureTokens / usage.contextWindow) * 100 >= sessions.contextHighWaterPercent
}

/**
 * Automatic session rotation gating. A session scoped to one work item must
 * not receive a different work item; perPhase sessions move only when the
 * explicit work-item phase differs (items without a phase keep the earlier
 * run-boundary fallback); context high water stops new assignments until the
 * idle seat has been rotated.
 */
function seatPhaseOf(seat) {
  return typeof seat?.sessionPhase === 'string' && seat.sessionPhase.length > 0
    ? seat.sessionPhase
    : null
}

function itemPhaseOf(item) {
  return typeof item?.phase === 'string' && item.phase.length > 0 ? item.phase : null
}

function seatRotationRequiredForItem(state, seat, item, sessionItemOverride, sessionPhaseOverride) {
  const sessions = automaticRotationPolicy(state)
  if (sessions === null) return false
  if (seatContextPressureHigh(state, seat, sessions)) return true
  if (sessions.rotationMode === 'perPhase') {
    const currentPhase = sessionPhaseOverride === undefined ? seatPhaseOf(seat) : sessionPhaseOverride
    const itemPhase = itemPhaseOf(item)
    if (currentPhase !== null && itemPhase !== null) return itemPhase !== currentPhase
    return seatHasTerminalRunInCurrentSession(state, seat)
  }
  if (sessions.rotationMode === 'perWorkItem') {
    const current = sessionItemOverride === undefined ? seatSessionWorkItemId(state, seat) : sessionItemOverride
    if (current !== null && current !== item.id) return true
  }
  return false
}

/**
 * Rotations the host may perform now. Only idle, non-quarantined seats are
 * eligible; in-flight runs are never migrated. perWorkItem rotates only when
 * another work item needs a fresh session; perPhase rotates when waiting work
 * has a different explicit phase (or a no-phase item follows completed work);
 * context high water rotates idle seats when the policy also allows
 * replacement sessions. Budget exhaustion, pause and read-only writes stop
 * automatic rotation before a session is created.
 */
export function planAutomaticSessionRotations(state) {
  if (state.project?.schedule === 'paused') return []
  if (budgetStatus(state).exhausted) return []
  const sessions = automaticRotationPolicy(state)
  if (sessions === null) return []
  const catalog = roleCatalogOf(state)
  const projectMax = state.policy?.budgets?.project?.maxConcurrentRuns ?? 4
  const canAssignMore = activeProjectRunCount(state) < projectMax
  const readyItems = Object.values(state.workItems ?? {}).filter(item => (
    item.state === 'ready'
    && item.waitingOn?.kind === 'assignment'
    && !executionGatePending(state, item)
  ))
  const reviewItems = Object.values(state.workItems ?? {}).filter(item => (
    item.state === 'review'
    && item.waitingOn?.kind === 'review'
    && (item.waitingOn.refId ?? null) === null
    && (item.reviewerSeatId ?? null) === null
  ))
  const seats = Object.values(state.seats ?? {})
    .filter(seat => (
      seat.state === 'bound'
      && seat.quarantined !== true
      && activeSeatRunCount(state, seat.id) === 0
    ))
    .sort((left, right) => compareStrings(left.id, right.id))
  const plans = []
  for (const seat of seats) {
    if (seatContextPressureHigh(state, seat, sessions)) {
      plans.push({ seatId: seat.id, reason: 'context_high_water', sessionId: seat.sessionId })
      continue
    }
    if (sessions.rotationMode === 'perPhase') {
      if (!canAssignMore) continue
      const current = seatPhaseOf(seat)
      const reviewCapable = seatCapabilitySet(catalog, seat).has('review')
      const needsPhaseRotation = item => {
        const itemPhase = itemPhaseOf(item)
        if (current !== null && itemPhase !== null) return itemPhase !== current
        return seatHasTerminalRunInCurrentSession(state, seat)
      }
      const waitingExecute = readyItems.some(item => (
        seatSupportsWorkItem(catalog, seat, item) && needsPhaseRotation(item)
      ))
      const waitingReview = reviewCapable && reviewItems.some(item => (
        !executeRunSeatIds(state, item).has(seat.id) && needsPhaseRotation(item)
      ))
      if (waitingExecute || waitingReview) {
        plans.push({ seatId: seat.id, reason: 'per_phase', sessionId: seat.sessionId })
      }
      continue
    }
    if (sessions.rotationMode === 'perWorkItem') {
      if (!canAssignMore) continue
      const current = seatSessionWorkItemId(state, seat)
      if (current === null) continue
      const reviewCapable = seatCapabilitySet(catalog, seat).has('review')
      const waitingExecute = readyItems.some(item => (
        item.id !== current && seatSupportsWorkItem(catalog, seat, item)
      ))
      const waitingReview = reviewCapable && reviewItems.some(item => (
        item.id !== current && !executeRunSeatIds(state, item).has(seat.id)
      ))
      if (waitingExecute || waitingReview) {
        plans.push({ seatId: seat.id, reason: 'per_work_item', sessionId: seat.sessionId })
      }
    }
  }
  return plans
}

export function planAutoAssignments(state) {
  if (state.policy?.assignment?.mode !== 'auto') return []
  if (state.project?.schedule === 'paused') return []
  const catalog = roleCatalogOf(state)
  const projectMax = state.policy?.budgets?.project?.maxConcurrentRuns ?? 4
  let activeTotal = activeProjectRunCount(state)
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
    .filter(item => (
      item.state === 'ready'
      && item.waitingOn?.kind === 'assignment'
      && !executionGatePending(state, item)
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  const assignments = []
  const plannedSessionItem = new Map()
  const plannedSessionPhase = new Map()
  for (const item of readyItems) {
    if (activeTotal >= projectMax) break
    let selected = null
    let selectedActive = 0
    let selectedTotal = 0
    for (const seat of Object.values(state.seats)) {
      if (seat.quarantined === true) continue
      if (!seatSupportsWorkItem(catalog, seat, item)) continue
      if (seatRotationRequiredForItem(
        state,
        seat,
        item,
        plannedSessionItem.has(seat.id) ? plannedSessionItem.get(seat.id) : undefined,
        plannedSessionPhase.has(seat.id) ? plannedSessionPhase.get(seat.id) : undefined,
      )) continue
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
    plannedSessionItem.set(selected.id, item.id)
    plannedSessionPhase.set(selected.id, itemPhaseOf(item))
    activeBySeat.set(selected.id, selectedActive + 1)
    totalBySeat.set(selected.id, selectedTotal + 1)
    activeTotal += 1
  }
  return assignments
}

/**
 * Ready work that a bound seat may claim right now in claim mode. The helper
 * mirrors the claim reducer's permission, capacity and pause checks so the
 * Agent list and the command share one eligibility rule.
 */
export function claimableWorkItemsForSeat(state, seat) {
  if (assignmentPolicyOf(state.policy).mode !== 'claim') return []
  if (state.project?.schedule === 'paused') return []
  if (!isPlainObject(seat) || seat.state !== 'bound' || seat.quarantined === true) return []
  const projectMax = state.policy?.budgets?.project?.maxConcurrentRuns ?? 4
  if (activeProjectRunCount(state) >= projectMax) return []
  if (activeSeatRunCount(state, seat.id) >= seat.capacity.maxRuns) return []
  const catalog = roleCatalogOf(state)
  return Object.values(state.workItems ?? {})
    .filter(item => (
      item.state === 'ready'
      && item.waitingOn?.kind === 'assignment'
      && !executionGatePending(state, item)
    ))
    .filter(item => seatSupportsWorkItem(catalog, seat, item))
    .filter(item => !seatRotationRequiredForItem(state, seat, item))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
}

function seatHasPlanCapability(state, seat) {
  return seat.state === 'bound'
    && seat.quarantined !== true
    && seatCapabilitySet(roleCatalogOf(state), seat).has('plan')
}

function planRunCountForSeat(state, seatId) {
  let count = 0
  for (const run of Object.values(state.runs ?? {})) {
    if (run.kind === 'plan' && run.seatId === seatId) count += 1
  }
  return count
}

function chooseCoordinatorSeat(state) {
  const candidates = Object.values(state.seats ?? {})
    .filter(seat => seatHasPlanCapability(state, seat) && activeSeatRunCount(state, seat.id) < seat.capacity.maxRuns)
    .sort((left, right) => (
      compareStrings(left.id, right.id)
    ))
  if (candidates.length === 0) return null
  let selected = null
  let selectedActive = 0
  let selectedTotal = 0
  for (const seat of candidates) {
    const active = activeSeatRunCount(state, seat.id)
    const total = planRunCountForSeat(state, seat.id)
    if (
      selected === null
      || active < selectedActive
      || (active === selectedActive && total < selectedTotal)
    ) {
      selected = seat
      selectedActive = active
      selectedTotal = total
    }
  }
  return selected
}

/**
 * Automatic planning for goals that have no accepted plan, no work items and
 * no plan run yet. A coordinator seat is required. Failed plan runs are not
 * retried automatically; the owner must use the explicit plan.retry command.
 */
export function planAutoPlanRuns(state) {
  if (state.project?.schedule === 'paused') return []
  const projectMax = state.policy?.budgets?.project?.maxConcurrentRuns ?? 4
  let activeTotal = activeProjectRunCount(state)
  if (activeTotal >= projectMax) return []
  const objectivesWithItems = new Set(
    Object.values(state.workItems ?? {}).map(item => item.objectiveId),
  )
  const objectivesWithPlan = new Set(
    Object.values(state.plans ?? {}).map(plan => plan.objectiveId),
  )
  const objectivesWithPlanRun = new Set(
    Object.values(state.runs ?? {})
      .filter(run => run.kind === 'plan' && typeof run.objectiveId === 'string')
      .map(run => run.objectiveId),
  )
  const objectives = Object.values(state.objectives ?? {})
    .filter(objective => (
      !objectivesWithItems.has(objective.id)
      && !objectivesWithPlan.has(objective.id)
      && !objectivesWithPlanRun.has(objective.id)
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  if (objectives.length === 0) return []
  const catalog = roleCatalogOf(state)
  const activeBySeat = new Map()
  const totalPlanBySeat = new Map()
  for (const seat of Object.values(state.seats ?? {})) {
    activeBySeat.set(seat.id, activeSeatRunCount(state, seat.id))
    totalPlanBySeat.set(seat.id, planRunCountForSeat(state, seat.id))
  }
  const seats = Object.values(state.seats ?? {})
    .filter(seat => (
      seat.state === 'bound'
      && seat.quarantined !== true
      && seatCapabilitySet(catalog, seat).has('plan')
    ))
    .sort((left, right) => compareStrings(left.id, right.id))
  const selections = []
  for (const objective of objectives) {
    if (activeTotal >= projectMax) break
    let selected = null
    let selectedActive = 0
    let selectedTotal = 0
    for (const seat of seats) {
      const active = activeBySeat.get(seat.id) ?? 0
      if (active >= seat.capacity.maxRuns) continue
      const total = totalPlanBySeat.get(seat.id) ?? 0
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
    selections.push({ objectiveId: objective.id, seatId: selected.id })
    activeBySeat.set(selected.id, selectedActive + 1)
    totalPlanBySeat.set(selected.id, selectedTotal + 1)
    activeTotal += 1
  }
  return selections
}

/**
 * Bounded auto-seat planning for the opt-in session policy. A plan is only
 * produced when the item is ready for auto-assignment, no bound seat can
 * already handle it by role/capabilities, and a single catalog role covers
 * the requirement. Capacity exhaustion is deliberately not treated as a
 * missing role, and quarantined seats still count as existing members.
 */
export function planAutoSeatCreation(state) {
  const sessions = sessionPolicyOf(state.policy)
  if (!sessions.autoCreateSeats) return []
  if (state.policy?.assignment?.mode !== 'auto') return []
  if (state.project?.schedule === 'paused') return []
  if (budgetStatus(state).exhausted) return []
  const catalog = roleCatalogOf(state)
  const seats = Object.values(state.seats ?? {}).filter(seat => seat.state === 'bound')
  const readyItems = Object.values(state.workItems ?? {})
    .filter(item => (
      item.state === 'ready'
      && item.waitingOn?.kind === 'assignment'
      && !executionGatePending(state, item)
    ))
    .sort((left, right) => (
      compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
      || compareStrings(left.id, right.id)
    ))
  const plans = []
  for (const item of readyItems) {
    if (seats.some(seat => seatSupportsWorkItem(catalog, seat, item))) continue
    const requiredCapabilities = ['execute', ...(item.requiredCapabilities ?? [])]
    const role = catalog.find(candidate => (
      (item.requiredRole === null || item.requiredRole === undefined || candidate.id === item.requiredRole)
      && requiredCapabilities.every(capability => candidate.capabilities.includes(capability))
    ))
    if (role === undefined) continue
    plans.push({ workItemId: item.id, roleId: role.id })
  }
  return plans
}

/**
 * Choose independent review seats for work items that completed execution and
 * are waiting for a reviewer. Execution-mode policy does not gate review
 * selection: the engine always tries to keep the review loop moving.
 */
export function planAutoReviews(state) {
  if (state.project?.schedule === 'paused') return []
  const catalog = roleCatalogOf(state)
  const projectMax = state.policy?.budgets?.project?.maxConcurrentRuns ?? 4
  let activeTotal = activeProjectRunCount(state)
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
  const plannedReviewSessionItem = new Map()
  const plannedReviewSessionPhase = new Map()
  for (const item of reviewItems) {
    if (activeTotal >= projectMax) break
    const executorSeatIds = executeRunSeatIds(state, item)
    let selected = null
    let selectedActive = 0
    let selectedTotal = 0
    for (const seat of Object.values(state.seats)) {
      if (seat.quarantined === true) continue
      if (seat.state !== 'bound') continue
      if (executorSeatIds.has(seat.id)) continue
      if (!seatCapabilitySet(catalog, seat).has('review')) continue
      if (seatRotationRequiredForItem(
        state,
        seat,
        item,
        plannedReviewSessionItem.has(seat.id) ? plannedReviewSessionItem.get(seat.id) : undefined,
        plannedReviewSessionPhase.has(seat.id) ? plannedReviewSessionPhase.get(seat.id) : undefined,
      )) continue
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
    plannedReviewSessionItem.set(selected.id, item.id)
    plannedReviewSessionPhase.set(selected.id, itemPhaseOf(item))
    activeBySeat.set(selected.id, selectedActive + 1)
    totalReviewBySeat.set(selected.id, selectedTotal + 1)
    activeTotal += 1
  }
  return reviews
}

function budgetDayOf(at) {
  return typeof at === 'string' && at.length >= 10 ? at.slice(0, 10) : null
}

function ensureBudgetUsage(state) {
  if (!isPlainObject(state.budgetUsage)) {
    state.budgetUsage = { day: null, project: { tokens: 0, wakeups: 0 }, seats: {} }
  }
  if (!isPlainObject(state.budgetUsage.project)) state.budgetUsage.project = { tokens: 0, wakeups: 0 }
  if (!isPlainObject(state.budgetUsage.seats)) state.budgetUsage.seats = {}
  return state.budgetUsage
}

function ensureBudgetDay(state, at) {
  const usage = ensureBudgetUsage(state)
  const day = budgetDayOf(at)
  if (day === null || usage.day === day) return usage
  usage.day = day
  usage.project = { tokens: 0, wakeups: 0 }
  for (const seatUsage of Object.values(usage.seats)) {
    seatUsage.tokens = 0
    seatUsage.wakeups = 0
    seatUsage.tokenTotal = null
  }
  return usage
}

function ensureBudgetSeat(state, seatId) {
  const usage = ensureBudgetUsage(state)
  let seatUsage = usage.seats[seatId]
  if (!isPlainObject(seatUsage)) {
    seatUsage = {
      tokens: 0,
      wakeups: 0,
      tokenTotal: null,
      pressureTokens: null,
      contextWindow: null,
    }
    usage.seats[seatId] = seatUsage
  }
  return seatUsage
}

function autoEngineHourKey(ms) {
  return new Date(ms).toISOString().slice(0, 13)
}

function ensureAutoEngine(state) {
  if (!isPlainObject(state.autoEngine)) state.autoEngine = { hours: {} }
  if (!isPlainObject(state.autoEngine.hours)) state.autoEngine.hours = {}
  return state.autoEngine
}

/**
 * Record one successful automatic-engine action into its UTC hour bucket.
 * Buckets are persisted in the projection so the six-hour chart and today's
 * counter no longer depend on the bounded diagnostics event window. Only the
 * newest 48 hours are retained; legacy snapshots without `autoEngine` remain
 * readable and the read model falls back to retained events.
 */
function recordAutoEngineEvent(state, event, field) {
  const atMs = Date.parse(event.at)
  if (!Number.isFinite(atMs)) return
  const engine = ensureAutoEngine(state)
  const hourKey = autoEngineHourKey(atMs)
  let bucket = engine.hours[hourKey]
  if (!isPlainObject(bucket)) {
    bucket = engine.hours[hourKey] = { assigned: 0, reported: 0, reviewed: 0 }
  }
  bucket[field] = (Number.isSafeInteger(bucket[field]) ? bucket[field] : 0) + 1
  const cutoffKey = autoEngineHourKey(atMs - (AUTO_ENGINE_RETENTION_HOURS - 1) * 3_600_000)
  for (const key of Object.keys(engine.hours)) {
    if (key < cutoffKey || key > hourKey) delete engine.hours[key]
  }
  const keys = Object.keys(engine.hours).sort()
  while (keys.length > AUTO_ENGINE_RETENTION_HOURS) {
    delete engine.hours[keys.shift()]
  }
}

function budgetScopeLabel(state, scope, seatId) {
  if (scope === 'project') return '项目'
  const seat = state.seats?.[seatId]
  return '席位「' + (seat?.label ?? seatId ?? '未知') + '」'
}

/**
 * Derive the current budget picture from persisted policy, usage and seat
 * projections. Only a violation pauses automatic progress; warnings stay
 * visible to the owner without stopping the project.
 */
export function budgetStatus(state) {
  const budgets = state.policy?.budgets ?? createDefaultPolicy().budgets
  const usage = isPlainObject(state.budgetUsage)
    ? {
        day: state.budgetUsage.day ?? null,
        project: isPlainObject(state.budgetUsage.project)
          ? state.budgetUsage.project
          : { tokens: 0, wakeups: 0 },
        seats: isPlainObject(state.budgetUsage.seats) ? state.budgetUsage.seats : {},
      }
    : { day: null, project: { tokens: 0, wakeups: 0 }, seats: {} }
  const warnings = []
  const violations = []
  const record = (scope, seatId, metric, used, limit) => {
    if (!Number.isSafeInteger(limit) || limit <= 0) return
    const percent = Math.floor((used / limit) * 1000) / 10
    const label = budgetScopeLabel(state, scope, seatId)
    const kind = metric === 'tokens' ? 'Token' : '唤醒'
    if (used >= limit) {
      violations.push({
        scope,
        ...(seatId === undefined ? {} : { seatId }),
        metric,
        used,
        limit,
        percent,
        message: label + '每日 ' + kind + ' 已达上限（' + used + ' / ' + limit + '）',
      })
    } else if (used / limit >= BUDGET_WARN_RATIO) {
      warnings.push({
        scope,
        ...(seatId === undefined ? {} : { seatId }),
        metric,
        used,
        limit,
        percent,
        message: label + '每日 ' + kind + ' 接近上限（' + used + ' / ' + limit + '，' + percent + '%）',
      })
    }
  }
  record('project', undefined, 'tokens', usage.project.tokens, budgets.project.dailyTokens)
  record('project', undefined, 'wakeups', usage.project.wakeups, budgets.project.dailyWakeups)
  for (const seat of Object.values(state.seats ?? {})) {
    if (seat.state !== 'bound') continue
    const seatUsage = usage.seats[seat.id]
    if (seatUsage === undefined) continue
    record('seat', seat.id, 'tokens', seatUsage.tokens, budgets.seat.dailyTokens)
    record('seat', seat.id, 'wakeups', seatUsage.wakeups, budgets.seat.dailyWakeups)
    if (
      budgets.contextHighWaterPercent > 0
      && Number.isSafeInteger(seatUsage.pressureTokens)
      && Number.isSafeInteger(seatUsage.contextWindow)
      && seatUsage.contextWindow > 0
    ) {
      const percent = Math.floor((seatUsage.pressureTokens / seatUsage.contextWindow) * 1000) / 10
      if (percent >= budgets.contextHighWaterPercent) {
        const label = budgetScopeLabel(state, 'seat', seat.id)
        violations.push({
          scope: 'seat',
          seatId: seat.id,
          metric: 'context',
          used: seatUsage.pressureTokens,
          limit: seatUsage.contextWindow,
          percent,
          threshold: budgets.contextHighWaterPercent,
          message: label + '上下文达到高水位（' + percent + '% / 阈值 ' + budgets.contextHighWaterPercent + '%）',
        })
      }
    }
  }
  return {
    day: usage.day,
    exhausted: violations.length > 0,
    warnings,
    violations,
    usage,
    activeRuns: activeProjectRunCount(state),
    maxConcurrentRuns: budgets.project.maxConcurrentRuns,
  }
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
    policy: createDefaultPolicy(),
    objectives: {},
    plans: {},
    seats: {},
    workItems: {},
    runs: {},
    reports: {},
    verdicts: {},
    exceptions: {},
    budgetUsage: { day: null, project: { tokens: 0, wakeups: 0 }, seats: {} },
    autoEngine: { hours: {} },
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

function workItemDependenciesEditable(item) {
  if (!isPlainObject(item) || !Array.isArray(item.runIds) || item.runIds.length > 0) return false
  if (item.state === 'open' && item.waitingOn?.kind === 'dependency') return true
  if (item.state === 'ready' && item.waitingOn?.kind === 'assignment') return true
  return item.state === 'waiting_human'
    && item.waitingOn?.kind === 'gate'
    && item.waitingOn?.reason === 'execution'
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

    if (raw.taskType !== undefined && raw.taskType !== null) {
      if (typeof raw.taskType !== 'string' || raw.taskType.trim().length === 0) {
        add(path + '.taskType', 'invalid_type', '任务类型必须是非空字符串或 null。')
      } else if (raw.taskType.length > PLAN_LIMITS.maxTaskTypeLength) {
        add(path + '.taskType', 'too_long', '任务类型不能超过 ' + PLAN_LIMITS.maxTaskTypeLength + ' 个字符。')
      }
    }

    if (raw.phase !== undefined && raw.phase !== null) {
      if (typeof raw.phase !== 'string' || raw.phase.trim().length === 0) {
        add(path + '.phase', 'invalid_type', '阶段必须是非空字符串或 null。')
      } else if (raw.phase.length > PLAN_LIMITS.maxPhaseLength) {
        add(path + '.phase', 'too_long', '阶段不能超过 ' + PLAN_LIMITS.maxPhaseLength + ' 个字符。')
      }
    }

    for (const [field, label, maxCount, maxLength, relativePath] of [
      ['paths', '涉及路径', PLAN_LIMITS.maxPaths, PLAN_LIMITS.maxPathLength, true],
      ['actions', '涉及动作', PLAN_LIMITS.maxActions, PLAN_LIMITS.maxActionLength, false],
    ]) {
      const rawScope = raw[field]
      if (rawScope === undefined || rawScope === null) continue
      if (!Array.isArray(rawScope)) {
        add(path + '.' + field, 'invalid_type', label + '必须是字符串数组。')
        continue
      }
      if (rawScope.length > maxCount) {
        add(path + '.' + field, 'too_many_' + field, label + '最多允许 ' + maxCount + ' 条。')
        continue
      }
      const seen = new Set()
      rawScope.forEach((entry, entryIndex) => {
        const entryPath = path + '.' + field + '[' + entryIndex + ']'
        if (typeof entry !== 'string' || entry.trim().length === 0) {
          add(entryPath, 'invalid_type', label + '必须是非空字符串。')
          return
        }
        const normalized = entry.trim()
        if (normalized.length > maxLength) {
          add(entryPath, 'too_long', label + '单条内容不能超过 ' + maxLength + ' 个字符。')
          return
        }
        if (relativePath && !isSafeRelativeProjectPath(normalized)) {
          add(entryPath, 'relative_path', label + '必须是项目内相对路径：' + normalized)
          return
        }
        if (seen.has(normalized)) {
          add(entryPath, 'duplicate_' + field, label + '不能重复：' + normalized)
          return
        }
        seen.add(normalized)
      })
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
    const risk = raw.risk ?? 'medium'
    const taskType = typeof raw.taskType === 'string' && raw.taskType.trim().length > 0
      ? raw.taskType.trim()
      : inferTaskType(raw.title, raw.brief ?? '')
    const paths = normalizeWorkItemScopeList(raw.paths ?? [], '涉及路径', {
      maxCount: PLAN_LIMITS.maxPaths,
      maxLength: PLAN_LIMITS.maxPathLength,
      relativePath: true,
    })
    const actions = normalizeWorkItemScopeList(raw.actions ?? [], '涉及动作', {
      maxCount: PLAN_LIMITS.maxActions,
      maxLength: PLAN_LIMITS.maxActionLength,
    })
    const executionGate = dependenciesDone && workItemRequiresExecutionGate(state, {
      objectiveId,
      risk,
      requiresApproval: false,
      requiredRole: raw.requiredRole ?? null,
      taskType,
      paths,
      actions,
    })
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
      phase: typeof raw.phase === 'string' ? raw.phase.trim() : null,
      taskType,
      paths,
      actions,
      dependencies,
      risk,
      requiresApproval: false,
      executionGateResolved: false,
      state: dependenciesDone ? (executionGate ? 'waiting_human' : 'ready') : 'open',
      assigneeSeatId: null,
      reviewerSeatId: null,
      runIds: [],
      retryCount: 0,
      reviewCycles: 0,
      waitingOn: dependenciesDone
        ? (executionGate ? { kind: 'gate', reason: 'execution' } : { kind: 'assignment' })
        : { kind: 'dependency' },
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

export function retryBackoffMs(retryCount, retryPolicy = null) {
  const attempt = Number.isSafeInteger(retryCount) && retryCount > 0 ? retryCount : 1
  const base = Number.isSafeInteger(retryPolicy?.backoffBaseMs)
    ? retryPolicy.backoffBaseMs
    : RETRY_BACKOFF_BASE_MS
  const max = Number.isSafeInteger(retryPolicy?.backoffMaxMs)
    ? retryPolicy.backoffMaxMs
    : RETRY_BACKOFF_MAX_MS
  return Math.min(base * (2 ** (attempt - 1)), max)
}

function moveToReadyForRetry(item, at, runId, dueAt) {
  touchWorkItem(item, at, {
    state: 'ready',
    waitingOn: {
      kind: 'retry',
      reason: 'retry_backoff',
      refId: runId,
      dueAt,
    },
    assigneeSeatId: null,
    reviewerSeatId: null,
  })
}

function moveToReviewRetry(item, at) {
  touchWorkItem(item, at, {
    state: 'review',
    waitingOn: { kind: 'review', reason: 'review_retry', refId: null },
    reviewerSeatId: null,
  })
}

function applyGateDecision(item, decision, at) {
  assert(item.state === 'waiting_human', 'invalid_transition', '工作项当前不在等待人决策。')
  assert(item.waitingOn?.kind === 'gate', 'invalid_transition', '工作项当前没有人工门禁。')
  assert(decision === 'approve' || decision === 'reject', 'invalid_payload', '门禁决定必须是 approve 或 reject。')
  item.executionGateResolved = true
  if (decision === 'reject') {
    moveToWaitingHuman(item, at, { kind: 'input', reason: 'gate_rejected' })
  } else if (item.waitingOn.reason === 'completion') {
    touchWorkItem(item, at, { state: 'done', waitingOn: null })
  } else {
    moveToReady(item, at, 'gate_approved')
  }
}

function cancelWorkItem(item, at, reason) {
  assert(!TERMINAL_WORK_ITEM_STATE_SET.has(item.state), 'invalid_transition', '终态工作项不可改变。')
  touchWorkItem(item, at, {
    state: 'cancelled',
    waitingOn: null,
    assigneeSeatId: null,
    reviewerSeatId: null,
  })
}

function resolveOpenExceptionsForItem(draft, workItemId, at, { value, reason = null, actor = 'owner' } = {}) {
  for (const exception of Object.values(draft.exceptions ?? {})) {
    if (exception.state !== 'open' || exception.workItemId !== workItemId) continue
    exception.state = 'resolved'
    exception.decision = {
      actor,
      value,
      reason,
      at,
    }
    exception.resolvedAt = at
    exception.updatedAt = at
  }
}

function resolveOpenSlaEscalationForRun(draft, run, at) {
  for (const exception of Object.values(draft.exceptions ?? {})) {
    if (exception.state !== 'open' || exception.kind !== 'sla_escalated') continue
    if (exception.runId !== run.id) continue
    exception.state = 'resolved'
    exception.decision = {
      actor: 'system',
      value: 'auto_resolved',
      reason: 'state_changed',
      at,
    }
    exception.resolvedAt = at
    exception.updatedAt = at
  }
}

function requireException(state, id) {
  assertNonEmptyString(id, '异常 ID')
  const exception = state.exceptions?.[id]
  assert(exception !== undefined, 'not_found', '异常记录不存在：' + id)
  return exception
}

function waitingRunId(waiting) {
  return typeof waiting?.refId === 'string' && waiting.refId.length > 0 ? waiting.refId : null
}

/**
 * Derive the single owner-inbox exception a work item currently needs, if any.
 * The Actor uses this to open/close exception records; the invariant checker
 * uses it to reject stale open records.
 */
export function workItemExceptionSpec(state, item) {
  if (!isPlainObject(item)) return null
  const waiting = item.waitingOn
  if (!isPlainObject(waiting)) return null
  if (item.state === 'waiting_human') {
    if (waiting.kind === 'gate') {
      return {
        kind: 'gate',
        runId: waitingRunId(waiting),
        reason: typeof waiting.reason === 'string' && waiting.reason ? waiting.reason : 'gate',
        options: [...EXCEPTION_OPTIONS_BY_KIND.gate],
      }
    }
    if (waiting.kind === 'input') {
      const reason = typeof waiting.reason === 'string' && waiting.reason ? waiting.reason : 'input'
      let kind = 'input'
      if (reason === 'retry_exhausted') kind = 'retry_exhausted'
      else if (reason === 'not_retryable') kind = 'not_retryable'
      else if (reason === 'review_cycles_exhausted') kind = 'review_cycles_exhausted'
      else if (reason === 'review_run_failed') kind = 'review_run_failed'
      else if (reason === 'gate_rejected') kind = 'gate_rejected'
      else if (reason === 'run_cancelled') {
        const run = waiting.refId === null || waiting.refId === undefined ? null : state.runs?.[waiting.refId] ?? null
        kind = run?.kind === 'review' ? 'review_run_failed' : 'run_cancelled'
      }
      return {
        kind,
        runId: waitingRunId(waiting),
        reason,
        options: [...EXCEPTION_OPTIONS_BY_KIND[kind]],
      }
    }
    return null
  }
  if (
    (item.state === 'assigned' || item.state === 'running')
    && waiting.kind === 'run'
    && typeof waiting.refId === 'string'
  ) {
    const run = state.runs?.[waiting.refId]
    if (
      run !== undefined
      && run.kind === 'execute'
      && (run.state === 'delivered' || run.state === 'active')
      && run.reportIdempotencyKey === undefined
      && typeof run.slaEscalatedAt === 'string'
    ) {
      return {
        kind: 'sla_escalated',
        runId: run.id,
        reason: 'execute_sla_escalated',
        options: [...EXCEPTION_OPTIONS_BY_KIND.sla_escalated],
      }
    }
  }
  if (item.state === 'review' && waiting.kind === 'review' && typeof waiting.refId === 'string') {
    const run = state.runs?.[waiting.refId]
    if (
      run !== undefined
      && run.kind === 'review'
      && (run.state === 'delivered' || run.state === 'active')
      && run.reportIdempotencyKey === undefined
      && typeof run.slaEscalatedAt === 'string'
    ) {
      return {
        kind: 'sla_escalated',
        runId: run.id,
        reason: 'review_sla_escalated',
        options: [...EXCEPTION_OPTIONS_BY_KIND.sla_escalated],
      }
    }
  }
  if (item.state === 'blocked' && waiting.kind === 'input') {
    return {
      kind: 'blocked',
      runId: waitingRunId(waiting),
      reason: typeof waiting.reason === 'string' && waiting.reason ? waiting.reason : 'blocked',
      options: [...EXCEPTION_OPTIONS_BY_KIND.blocked],
    }
  }
  if (item.state === 'open' && waiting.kind === 'dependency') {
    const cancelled = (Array.isArray(item.dependencies) ? item.dependencies : []).filter(dependencyId => {
      const dependency = state.workItems?.[dependencyId]
      return dependency?.state === 'cancelled' || dependency?.state === 'superseded'
    })
    if (cancelled.length > 0) {
      return {
        kind: 'dependency_cancelled',
        runId: null,
        reason: 'dependency_cancelled',
        options: [...EXCEPTION_OPTIONS_BY_KIND.dependency_cancelled],
      }
    }
  }
  return null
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

function assignExecutionRun(draft, item, seat, runId, at, {
  idempotencyKey = null,
  claim = false,
} = {}) {
  const attemptNo = workItemRuns(draft, item).filter(run => run.kind === 'execute').length + 1
  const run = {
    id: runId,
    projectId: draft.project.id,
    workItemId: item.id,
    objectiveId: null,
    kind: 'execute',
    seatId: seat.id,
    sessionId: seat.sessionId,
    attemptNo,
    state: 'queued',
    idempotencyKey: idempotencyKey ?? ('execute:' + runId),
    deliveryId: null,
    messageId: null,
    receiptSeq: null,
    constraintsVersion: draft.project.constraintsVersion ?? 0,
    constraintSnapshot: executeConstraintsForItem(draft, item),
    createdAt: at,
    updatedAt: at,
  }
  if (claim) {
    run.claimedAt = at
    run.claimExpiresAt = new Date(
      Date.parse(at) + assignmentPolicyOf(draft.policy).claimTimeoutMs,
    ).toISOString()
  }
  draft.runs[runId] = run
  seat.sessionWorkItemId = item.id
  seat.sessionPhase = itemPhaseOf(item)
  item.runIds.push(runId)
  touchWorkItem(item, at, {
    state: 'assigned',
    assigneeSeatId: seat.id,
    reviewerSeatId: null,
    waitingOn: { kind: 'run', refId: runId },
  })
  return run
}

function applyRunFailure(draft, run, { at, retryable, error }) {
  assert(run.state === 'dispatching' || run.state === 'delivered' || run.state === 'active', 'invalid_transition', '只有已开始投递或正在运行的运行可以失败。')
  run.state = 'failed'
  run.failedAt = at
  run.error = error
  run.updatedAt = at
  if (run.kind === 'execute') {
    const item = requireWorkItem(draft, run.workItemId)
    assert(item.state === 'assigned' || item.state === 'running', 'invalid_transition', '执行运行失败时工作项不在执行中。')
    assert(item.waitingOn?.kind === 'run' && item.waitingOn.refId === run.id, 'invalid_transition', '失败的运行不是工作项当前等待的运行。')
    const maxAttempts = draft.policy.retry.maxAttempts
    if (retryable && item.retryCount < maxAttempts) {
      item.retryCount += 1
      const dueAt = new Date(Date.parse(at) + retryBackoffMs(item.retryCount, draft.policy.retry)).toISOString()
      moveToReadyForRetry(item, at, run.id, dueAt)
    } else {
      moveToWaitingHuman(item, at, {
        kind: 'input',
        reason: retryable ? 'retry_exhausted' : 'not_retryable',
        refId: run.id,
      }, { clearAssignee: true, clearReviewer: true })
    }
  } else if (run.kind === 'review') {
    const item = requireWorkItem(draft, run.workItemId)
    assert(item.state === 'review', 'invalid_transition', '评审运行失败时工作项不在 review。')
    assert(item.waitingOn?.kind === 'review' && item.waitingOn.refId === run.id, 'invalid_transition', '失败的评审运行不是工作项当前等待的运行。')
    moveToWaitingHuman(item, at, {
      kind: 'input',
      reason: 'review_run_failed',
      refId: run.id,
    }, { clearReviewer: true })
  }
  const seat = draft.seats?.[run.seatId]
  if (seat !== undefined) {
    const streak = (Number.isSafeInteger(seat.failureStreak) ? seat.failureStreak : 0) + 1
    seat.failureStreak = streak
    if (seat.quarantined !== true && streak >= draft.policy.retry.quarantineAfterFailures) {
      seat.quarantined = true
      seat.quarantineUntil = new Date(Date.parse(at) + draft.policy.retry.quarantineMs).toISOString()
    }
    seat.updatedAt = at
  }
}

function clearSeatQuarantineForRun(state, runId, at) {
  if (typeof runId !== 'string') return
  const run = state.runs?.[runId]
  const seat = run === undefined ? undefined : state.seats?.[run.seatId]
  if (seat === undefined || seat.quarantined !== true) return
  seat.quarantined = false
  seat.quarantineUntil = null
  seat.failureStreak = 0
  seat.updatedAt = at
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
  const artifact = { path, description }
  if (raw.sha256 !== undefined && raw.sha256 !== null) {
    assert(
      typeof raw.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.sha256),
      'invalid_report_artifact',
      label + '.sha256 必须是 64 位小写十六进制字符串。',
    )
    artifact.sha256 = raw.sha256
  }
  if (raw.size !== undefined && raw.size !== null) {
    assert(
      Number.isSafeInteger(raw.size) && raw.size >= 0,
      'invalid_report_artifact',
      label + '.size 必须是非负整数。',
    )
    artifact.size = raw.size
  }
  return artifact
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
  const rawConstraintFindings = payload.constraintFindings ?? []
  assert(Array.isArray(rawConstraintFindings), 'invalid_payload', '评审 constraintFindings 必须是数组。')
  assert(
    rawConstraintFindings.length <= CONSTRAINT_LIMITS.maxConstraintFindings,
    'invalid_payload',
    '评审约束发现最多允许 ' + CONSTRAINT_LIMITS.maxConstraintFindings + ' 条。',
  )
  const seenConstraintIds = new Set()
  const constraintFindings = rawConstraintFindings.map((raw, index) => {
    assertPlainObject(raw, '评审约束发现[' + index + ']')
    for (const field of Object.keys(raw)) {
      assert(
        field === 'constraintId' || field === 'status' || field === 'finding',
        'invalid_payload',
        '评审约束发现包含不支持的字段：' + field,
      )
    }
    assertNonEmptyString(raw.constraintId, '评审约束 ID')
    assert(!seenConstraintIds.has(raw.constraintId), 'invalid_payload', '评审约束发现不能重复：' + raw.constraintId)
    seenConstraintIds.add(raw.constraintId)
    assert(raw.status === 'pass' || raw.status === 'fail', 'invalid_payload', '评审约束状态必须是 pass 或 fail。')
    assertNonEmptyString(raw.finding, '评审约束发现')
    assert(
      raw.finding.length <= CONSTRAINT_LIMITS.maxConstraintFindingLength,
      'invalid_payload',
      '评审约束发现不能超过 ' + CONSTRAINT_LIMITS.maxConstraintFindingLength + ' 个字符。',
    )
    return {
      constraintId: raw.constraintId,
      status: raw.status,
      finding: raw.finding,
    }
  })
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
    constraintFindings,
    idempotencyKey: payload.idempotencyKey,
  }
}

function constraintRegex(pattern) {
  const source = String(pattern)
    .split('*')
    .map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(source)
}

/**
 * Match a simple wildcard pattern (`*` only) against a value. An empty pattern
 * matches everything. No regular expression syntax is exposed to project data.
 */
export function matchesConstraintPattern(pattern, value) {
  if (typeof pattern !== 'string' || pattern.length === 0) return true
  return constraintRegex(pattern).test(String(value ?? ''))
}

function constraintRolesOf(constraint) {
  const roles = constraint?.scope?.roles
  return Array.isArray(roles) ? roles : []
}

export function constraintAppliesToRoles(constraint, roles) {
  const scopedRoles = constraintRolesOf(constraint)
  if (scopedRoles.length === 0) return true
  const candidates = Array.isArray(roles)
    ? roles
    : (typeof roles === 'string' && roles.length > 0 ? [roles] : [])
  return candidates.some(role => scopedRoles.includes(role))
}

function constraintScopeList(constraint, field) {
  const values = constraint?.scope?.[field]
  return Array.isArray(values) ? values : []
}

function constraintScopeMatches(patterns, candidates) {
  const scoped = Array.isArray(patterns) ? patterns : []
  if (scoped.length === 0) return true
  const values = (Array.isArray(candidates) ? candidates : [candidates])
    .filter(value => typeof value === 'string' && value.length > 0)
  return values.some(value => scoped.some(pattern => matchesConstraintPattern(pattern, value)))
}

function constraintTaskTypesOf(constraint) {
  return constraintScopeList(constraint, 'taskTypes')
}

export function constraintAppliesToTaskTypes(constraint, taskTypes) {
  const scoped = constraintTaskTypesOf(constraint)
  if (scoped.length === 0) return true
  const values = (Array.isArray(taskTypes) ? taskTypes : [taskTypes])
    .filter(value => typeof value === 'string' && value.length > 0)
  return values.some(value => scoped.some(pattern => matchesConstraintPattern(pattern, value)))
}

/**
 * Work-item-level constraint applicability. Role comes from requiredRole and
 * taskTypes from the explicit or inferred taskType. For non-deny constraints
 * paths/actions match the work item's declared paths/actions; deny constraints
 * keep evaluating paths/actions against the guarded tool call itself.
 */
export function constraintAppliesToWorkItem(constraint, item) {
  const role = item?.requiredRole === null || item?.requiredRole === undefined ? [] : [item.requiredRole]
  const taskType = effectiveTaskType(item)
  if (!constraintAppliesToRoles(constraint, role)) return false
  if (!constraintAppliesToTaskTypes(constraint, taskType ?? [])) return false
  if (constraint?.type === 'deny') return true
  const scopedPaths = constraintScopeList(constraint, 'paths')
  if (scopedPaths.length > 0 && !constraintScopeMatches(scopedPaths, workItemPathsOf(item))) return false
  const scopedActions = constraintScopeList(constraint, 'actions')
  if (scopedActions.length > 0 && !constraintScopeMatches(scopedActions, workItemActionsOf(item))) return false
  return true
}

function constraintPathValues(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return []
  const values = []
  const add = value => {
    if (typeof value === 'string' && value.length > 0) values.push(value)
  }
  const addEntries = entries => {
    for (const entry of entries) {
      if (typeof entry === 'string') {
        add(entry)
        continue
      }
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
      for (const key of ['file_path', 'filePath', 'path', 'file', 'target', 'target_file', 'target_path', 'filename']) {
        add(entry[key])
      }
    }
  }
  for (const key of ['file_path', 'filePath', 'path', 'file', 'target', 'target_file', 'target_path', 'filename', 'workdir']) {
    add(args[key])
  }
  for (const key of ['paths', 'files', 'edits', 'changes']) {
    if (!Array.isArray(args[key])) continue
    addEntries(args[key])
  }
  for (const key of ['patch', 'diff']) {
    if (typeof args[key] !== 'string' || args[key].length === 0) continue
    const pattern = /^\*\*\* (?:Add|Update|Delete) File:\s*(.+)$|^--- [ab]\/(.+)$|^\+\+\+ [ab]\/(.+)$/gm
    let match
    while ((match = pattern.exec(args[key])) !== null) {
      add((match[1] ?? match[2] ?? match[3] ?? '').trim())
    }
  }
  return values
}

function constraintActionValues(toolName, args) {
  const values = [toolName]
  if (args !== null && typeof args === 'object' && !Array.isArray(args)) {
    for (const key of ['action', 'mode', 'operation', 'op']) {
      if (typeof args[key] === 'string' && args[key].length > 0) values.push(args[key])
    }
  }
  return values
}

function constraintArgumentTexts(argument, args) {
  if (args === null || args === undefined) return []
  if (typeof args !== 'object' || Array.isArray(args)) {
    return argument === 'any' ? [String(args)] : []
  }
  if (argument === 'any') return [JSON.stringify(args)]
  if (argument === 'path') return constraintPathValues(args)
  const keys = argument === 'command'
    ? ['command', 'cmd']
    : argument === 'url'
      ? ['url', 'uri']
      : ['input', 'content', 'text']
  for (const key of keys) {
    if (typeof args[key] === 'string') return [args[key]]
  }
  return []
}

/**
 * Pure guard decision for deny constraints. It only inspects observable tool
 * names and arguments; the DSH sandbox and approvals remain the real boundary.
 */
export function constraintGuardReason(constraints, roles, toolName, args, taskTypes = []) {
  if (!Array.isArray(constraints) || typeof toolName !== 'string') return undefined
  for (const constraint of constraints) {
    if (constraint?.enabled === false || constraint?.type !== 'deny') continue
    if (!constraintAppliesToRoles(constraint, roles)) continue
    if (!constraintScopeMatches(constraintScopeList(constraint, 'actions'), constraintActionValues(toolName, args))) continue
    if (!constraintScopeMatches(constraintScopeList(constraint, 'paths'), constraintPathValues(args))) continue
    if (!constraintAppliesToTaskTypes(constraint, taskTypes)) continue
    const tool = typeof constraint.tool === 'string' && constraint.tool ? constraint.tool : '*'
    if (tool !== '*' && tool !== toolName) continue
    const texts = constraintArgumentTexts(constraint.argument ?? 'any', args)
    if (texts.length === 0) continue
    if (!texts.some(text => matchesConstraintPattern(constraint.pattern ?? '', text))) continue
    const detail = typeof constraint.description === 'string' && constraint.description.trim().length > 0
      ? '：' + constraint.description.trim()
      : ''
    return '项目约束「' + constraint.title + '」拒绝工具 ' + toolName + detail
  }
  return undefined
}

function normalizeConstraintScopeValues(value, label) {
  if (value === undefined) return []
  assert(Array.isArray(value), 'invalid_payload', label + '必须是数组。')
  assert(
    value.length <= CONSTRAINT_LIMITS.maxScopeValueCount,
    'invalid_payload',
    label + '最多允许 ' + CONSTRAINT_LIMITS.maxScopeValueCount + ' 个。',
  )
  const normalized = []
  for (const item of value) {
    assert(typeof item === 'string' && item.trim().length > 0, 'invalid_payload', label + '必须是非空字符串数组。')
    const text = item.trim()
    assert(
      text.length <= CONSTRAINT_LIMITS.maxScopeValueLength,
      'invalid_payload',
      label + '的单项不能超过 ' + CONSTRAINT_LIMITS.maxScopeValueLength + ' 个字符。',
    )
    assert(!text.includes('\u0000'), 'invalid_payload', label + '不能包含空字符。')
    normalized.push(text)
  }
  assertUniqueStrings(normalized, label)
  return normalized
}

function normalizeConstraint(raw, state, id) {
  assertPlainObject(raw, '项目约束')
  assertNonEmptyString(id, '约束 ID')
  if (raw.id !== undefined && raw.id !== id) {
    assert(false, 'invalid_payload', '约束 ID 与命令 ID 不一致。')
  }
  const type = raw.type
  assert(CONSTRAINT_TYPE_SET.has(type), 'invalid_payload', '约束类型必须是 deny / require / gate / guideline。')
  const allowed = new Set([...CONSTRAINT_COMMON_FIELDS, ...CONSTRAINT_TYPE_FIELDS[type]])
  for (const field of Object.keys(raw)) {
    assert(allowed.has(field), 'invalid_payload', type + ' 约束包含不支持的字段：' + field)
  }
  assertNonEmptyString(raw.title, '约束标题')
  assert(
    raw.title.length <= CONSTRAINT_LIMITS.maxTitleLength,
    'invalid_payload',
    '约束标题不能超过 ' + CONSTRAINT_LIMITS.maxTitleLength + ' 个字符。',
  )
  let description = ''
  if (raw.description !== undefined && raw.description !== null) {
    assert(typeof raw.description === 'string', 'invalid_payload', '约束说明必须是字符串。')
    assert(
      raw.description.length <= CONSTRAINT_LIMITS.maxDescriptionLength,
      'invalid_payload',
      '约束说明不能超过 ' + CONSTRAINT_LIMITS.maxDescriptionLength + ' 个字符。',
    )
    description = raw.description
  }
  assert(typeof (raw.enabled ?? true) === 'boolean', 'invalid_payload', '约束 enabled 必须是布尔值。')
  assert(typeof (raw.reviewRequired ?? false) === 'boolean', 'invalid_payload', '约束 reviewRequired 必须是布尔值。')
  let roles = []
  let paths = []
  let actions = []
  let taskTypes = []
  if (raw.scope !== undefined) {
    assertPlainObject(raw.scope, '约束作用域')
    for (const field of Object.keys(raw.scope)) {
      assert(
        field === 'roles' || field === 'paths' || field === 'actions' || field === 'taskTypes',
        'invalid_payload',
        '约束作用域包含不支持的字段：' + field,
      )
    }
    if (raw.scope.roles !== undefined) {
      assert(Array.isArray(raw.scope.roles), 'invalid_payload', '约束角色必须是数组。')
      assert(
        raw.scope.roles.length <= CONSTRAINT_LIMITS.maxRoleCount,
        'invalid_payload',
        '约束角色最多允许 ' + CONSTRAINT_LIMITS.maxRoleCount + ' 个。',
      )
      assertUniqueStrings(raw.scope.roles, '约束角色')
      for (const roleId of raw.scope.roles) {
        assert(
          typeof roleId === 'string' && roleId.length <= 80 && roleCatalogHasRole(state, roleId),
          'invalid_payload',
          '约束角色不在项目角色目录中：' + String(roleId),
        )
      }
      roles = [...raw.scope.roles]
    }
    paths = normalizeConstraintScopeValues(raw.scope.paths, '约束路径')
    actions = normalizeConstraintScopeValues(raw.scope.actions, '约束动作')
    taskTypes = normalizeConstraintScopeValues(raw.scope.taskTypes, '约束任务类型')
  }
  const constraint = {
    id,
    type,
    title: raw.title.trim(),
    description,
    enabled: raw.enabled ?? true,
    reviewRequired: raw.reviewRequired ?? false,
    scope: { roles, paths, actions, taskTypes },
  }
  if (type === 'deny') {
    const tool = raw.tool ?? '*'
    assert(typeof tool === 'string' && tool.trim().length > 0, 'invalid_payload', 'deny 约束的 tool 必须是非空字符串。')
    assert(tool.length <= CONSTRAINT_LIMITS.maxToolLength, 'invalid_payload', 'deny 约束的 tool 过长。')
    const argument = raw.argument ?? 'any'
    assert(CONSTRAINT_ARGUMENT_SET.has(argument), 'invalid_payload', 'deny 约束的 argument 无效：' + String(argument))
    let pattern = ''
    if (raw.pattern !== undefined && raw.pattern !== null) {
      assert(typeof raw.pattern === 'string', 'invalid_payload', 'deny 约束的 pattern 必须是字符串。')
      assert(
        raw.pattern.length <= CONSTRAINT_LIMITS.maxPatternLength,
        'invalid_payload',
        'deny 约束的 pattern 不能超过 ' + CONSTRAINT_LIMITS.maxPatternLength + ' 个字符。',
      )
      assert(!raw.pattern.includes('\u0000'), 'invalid_payload', 'deny 约束的 pattern 不能包含空字符。')
      pattern = raw.pattern
    }
    constraint.tool = tool.trim()
    constraint.argument = argument
    constraint.pattern = pattern
  } else if (type === 'require') {
    const rawChecks = raw.requiredChecks ?? []
    const rawArtifacts = raw.requiredArtifacts ?? []
    assert(Array.isArray(rawChecks), 'invalid_payload', 'require 约束的 requiredChecks 必须是数组。')
    assert(Array.isArray(rawArtifacts), 'invalid_payload', 'require 约束的 requiredArtifacts 必须是数组。')
    assert(
      rawChecks.length <= CONSTRAINT_LIMITS.maxRequiredChecks,
      'invalid_payload',
      'requiredChecks 最多允许 ' + CONSTRAINT_LIMITS.maxRequiredChecks + ' 条。',
    )
    assert(
      rawArtifacts.length <= CONSTRAINT_LIMITS.maxRequiredArtifacts,
      'invalid_payload',
      'requiredArtifacts 最多允许 ' + CONSTRAINT_LIMITS.maxRequiredArtifacts + ' 条。',
    )
    assert(
      rawChecks.length > 0 || rawArtifacts.length > 0,
      'invalid_payload',
      'require 约束至少需要 requiredChecks 或 requiredArtifacts。',
    )
    assertUniqueStrings(rawChecks, 'requiredChecks')
    assertUniqueStrings(rawArtifacts, 'requiredArtifacts')
    for (const name of rawChecks) {
      assert(
        name.length <= CONSTRAINT_LIMITS.maxRequiredCheckLength,
        'invalid_payload',
        'requiredChecks 的检查项名称过长：' + name,
      )
    }
    for (const path of rawArtifacts) {
      assert(
        path.length <= CONSTRAINT_LIMITS.maxRequiredArtifactLength,
        'invalid_payload',
        'requiredArtifacts 的路径过长：' + path,
      )
      assert(
        !path.startsWith('/') && !path.startsWith('\\') && !/^[A-Za-z]:/.test(path),
        'invalid_payload',
        'requiredArtifacts 必须是相对路径：' + path,
      )
      assert(!path.split(/[\\/]+/).includes('..'), 'invalid_payload', 'requiredArtifacts 不能包含上级目录：' + path)
    }
    constraint.requiredChecks = [...rawChecks]
    constraint.requiredArtifacts = [...rawArtifacts]
  } else if (type === 'gate') {
    const gateStage = raw.gateStage
    assert(CONSTRAINT_GATE_STAGE_SET.has(gateStage), 'invalid_payload', 'gate 约束的 gateStage 必须是 execution 或 completion。')
    constraint.gateStage = gateStage
  } else if (type === 'guideline') {
    let docRef = null
    if (raw.docRef !== undefined && raw.docRef !== null) {
      assertPlainObject(raw.docRef, 'guideline 约束的 docRef')
      for (const field of Object.keys(raw.docRef)) {
        assert(field === 'path' || field === 'hash', 'invalid_payload', 'docRef 包含不支持的字段：' + field)
      }
      assertNonEmptyString(raw.docRef.path, 'docRef.path')
      assert(
        raw.docRef.path.length <= CONSTRAINT_LIMITS.maxDocPathLength,
        'invalid_payload',
        'docRef.path 过长。',
      )
      assert(
        !raw.docRef.path.startsWith('/') && !raw.docRef.path.startsWith('\\') && !/^[A-Za-z]:/.test(raw.docRef.path),
        'invalid_payload',
        'docRef.path 必须是相对路径。',
      )
      assert(
        !raw.docRef.path.split(/[\\/]+/).includes('..'),
        'invalid_payload',
        'docRef.path 不能包含上级目录。',
      )
      let hash = null
      if (raw.docRef.hash !== undefined && raw.docRef.hash !== null) {
        assert(typeof raw.docRef.hash === 'string' && raw.docRef.hash.length > 0, 'invalid_payload', 'docRef.hash 必须是非空字符串。')
        assert(
          raw.docRef.hash.length <= CONSTRAINT_LIMITS.maxDocHashLength,
          'invalid_payload',
          'docRef.hash 过长。',
        )
        hash = raw.docRef.hash
      }
      docRef = { path: raw.docRef.path, hash }
    }
    constraint.docRef = docRef
  }
  return constraint
}

function constraintGateMatches(state, item, stage) {
  return (state.project?.constraints ?? []).some(constraint => (
    constraint?.enabled !== false
    && constraint.type === 'gate'
    && constraint.gateStage === stage
    && constraintAppliesToWorkItem(constraint, item)
  ))
}

function executeConstraintsForItem(state, item) {
  return (state.project?.constraints ?? [])
    .filter(constraint => constraint?.enabled !== false && constraintAppliesToWorkItem(constraint, item))
    .map(constraint => structuredClone(constraint))
}

function reviewConstraintsForItem(state, item) {
  return (state.project?.constraints ?? [])
    .filter(constraint => (
      constraint?.enabled !== false
      && constraintAppliesToWorkItem(constraint, item)
    ))
    .map(constraint => structuredClone(constraint))
}

function validateReportConstraints(run, report) {
  if (report.status !== 'done') return
  for (const constraint of run.constraintSnapshot ?? []) {
    if (constraint?.enabled === false || constraint?.type !== 'require') continue
    for (const name of constraint.requiredChecks ?? []) {
      const check = report.checks.find(entry => entry.name === name)
      if (check === undefined) {
        throw new DomainError(
          'constraint_report_incomplete',
          '完成汇报缺少约束「' + constraint.title + '」要求的检查项：' + name,
        )
      }
      if (check.status !== 'pass') {
        throw new DomainError(
          'constraint_report_incomplete',
          '约束「' + constraint.title + '」要求的检查项未通过：' + name + '（' + check.status + '）',
        )
      }
    }
    for (const pattern of constraint.requiredArtifacts ?? []) {
      if (!report.artifacts.some(artifact => matchesConstraintPattern(pattern, artifact.path))) {
        throw new DomainError(
          'constraint_report_incomplete',
          '完成汇报缺少约束「' + constraint.title + '」要求的成果引用：' + pattern,
        )
      }
    }
  }
}

function validateVerdictConstraints(run, verdict) {
  const snapshot = Array.isArray(run.constraintSnapshot) ? run.constraintSnapshot : []
  const knownIds = new Set(snapshot.map(constraint => constraint.id))
  for (const entry of verdict.constraintFindings ?? []) {
    assert(
      knownIds.has(entry.constraintId),
      'invalid_payload',
      '评审覆盖了不属于该运行约束快照的约束：' + entry.constraintId,
    )
  }
  if (verdict.verdict === 'pass' && (verdict.constraintFindings ?? []).some(entry => entry.status !== 'pass')) {
    throw new DomainError('constraint_review_incomplete', '结论为 pass 时，约束发现不能包含 fail。')
  }
  const required = snapshot.filter(constraint => constraint?.enabled !== false && constraint.reviewRequired === true)
  for (const constraint of required) {
    const entry = (verdict.constraintFindings ?? []).find(item => item.constraintId === constraint.id)
    if (entry === undefined) {
      throw new DomainError(
        'constraint_review_incomplete',
        '评审结论缺少必审约束的逐项发现：' + constraint.title,
      )
    }
  }
}

/**
 * Pure, deterministic reducer for one project's event stream.
 * The event log remains the source of truth; this state is a projection used
 * by the Actor and tests. Applying the same event sequence produces the same
 * projection.
 */
function applyPreparedEvent(draft, event) {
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
      let initialPolicy = createDefaultPolicy()
      if (payload.policy !== undefined) {
        const policyPatch = parsePolicyPatch(payload.policy)
        initialPolicy = mergePolicyPatch(initialPolicy, policyPatch)
      }
      draft.policy = initialPolicy
      draft.project = {
        id: payload.id,
        name: payload.name,
        rootPath,
        roleCatalog,
        constraints: [],
        constraintsVersion: 0,
        schedule: 'running',
        pausedAt: null,
        pausedBy: null,
        pauseReason: null,
        createdAt: event.at,
        updatedAt: event.at,
      }
      draft.budgetUsage = { day: budgetDayOf(event.at), project: { tokens: 0, wakeups: 0 }, seats: {} }
      draft.createdAt = event.at
      break
    }

    case 'project.updated': {
      assert(draft.project !== null, 'project_not_created', '项目尚未创建。')
      for (const field of Object.keys(payload)) {
        assert(field === 'roles' || field === 'name', 'invalid_payload', 'project.updated 包含不支持的字段：' + field)
      }
      assert(
        Object.hasOwn(payload, 'roles') || Object.hasOwn(payload, 'name'),
        'invalid_payload',
        'project.updated 需要 roles 或 name。',
      )
      if (Object.hasOwn(payload, 'roles')) {
        const roleCatalog = normalizeRoleCatalog(payload.roles)
        assertRoleCatalogUpdateSafe(draft, roleCatalog)
        draft.project.roleCatalog = roleCatalog
      }
      if (Object.hasOwn(payload, 'name')) {
        assert(typeof payload.name === 'string', 'invalid_payload', '项目名称必须是文本。')
        const name = payload.name.trim().replace(/\s+/g, ' ')
        assert(name.length > 0, 'invalid_payload', '项目名称不能为空。')
        assert(name.length <= 120, 'invalid_payload', '项目名称不能超过 120 个字符。')
        draft.project.name = name
      }
      draft.project.updatedAt = event.at
      break
    }

    case 'constraint.created': {
      for (const field of Object.keys(payload)) {
        assert(field === 'constraint', 'invalid_payload', 'constraint.created 包含不支持的字段：' + field)
      }
      assertPlainObject(payload.constraint, '项目约束')
      const id = payload.constraint.id
      assertNonEmptyString(id, '约束 ID')
      assert(
        draft.project.constraints.length < CONSTRAINT_LIMITS.maxConstraints,
        'invalid_payload',
        '项目约束最多允许 ' + CONSTRAINT_LIMITS.maxConstraints + ' 条。',
      )
      assert(
        !draft.project.constraints.some(constraint => constraint.id === id),
        'duplicate',
        '约束已存在：' + id,
      )
      draft.project.constraints.push(normalizeConstraint(payload.constraint, draft, id))
      draft.project.constraintsVersion = (Number.isSafeInteger(draft.project.constraintsVersion) ? draft.project.constraintsVersion : 0) + 1
      draft.project.updatedAt = event.at
      break
    }

    case 'constraint.updated': {
      for (const field of Object.keys(payload)) {
        assert(field === 'id' || field === 'constraint', 'invalid_payload', 'constraint.updated 包含不支持的字段：' + field)
      }
      assertNonEmptyString(payload.id, '约束 ID')
      const index = draft.project.constraints.findIndex(constraint => constraint.id === payload.id)
      assert(index >= 0, 'not_found', '约束不存在：' + payload.id)
      assertPlainObject(payload.constraint, '项目约束')
      draft.project.constraints[index] = normalizeConstraint(payload.constraint, draft, payload.id)
      draft.project.constraintsVersion = (Number.isSafeInteger(draft.project.constraintsVersion) ? draft.project.constraintsVersion : 0) + 1
      draft.project.updatedAt = event.at
      break
    }

    case 'constraint.deleted': {
      for (const field of Object.keys(payload)) {
        assert(field === 'id', 'invalid_payload', 'constraint.deleted 包含不支持的字段：' + field)
      }
      assertNonEmptyString(payload.id, '约束 ID')
      const index = draft.project.constraints.findIndex(constraint => constraint.id === payload.id)
      assert(index >= 0, 'not_found', '约束不存在：' + payload.id)
      draft.project.constraints.splice(index, 1)
      draft.project.constraintsVersion = (Number.isSafeInteger(draft.project.constraintsVersion) ? draft.project.constraintsVersion : 0) + 1
      draft.project.updatedAt = event.at
      break
    }

    case 'constraints.replaced': {
      for (const field of Object.keys(payload)) {
        assert(field === 'constraints', 'invalid_payload', 'constraints.replaced 包含不支持的字段：' + field)
      }
      assert(Array.isArray(payload.constraints), 'invalid_payload', 'constraints.replaced 的 constraints 必须是数组。')
      assert(
        payload.constraints.length <= CONSTRAINT_LIMITS.maxConstraints,
        'invalid_payload',
        '项目约束最多允许 ' + CONSTRAINT_LIMITS.maxConstraints + ' 条。',
      )
      const seen = new Set()
      const normalized = payload.constraints.map(raw => {
        assertPlainObject(raw, '项目约束')
        const id = raw.id
        assertNonEmptyString(id, '约束 ID')
        assert(!seen.has(id), 'duplicate', '约束 ID 重复：' + id)
        seen.add(id)
        return normalizeConstraint(raw, draft, id)
      })
      draft.project.constraints = normalized
      draft.project.constraintsVersion = (Number.isSafeInteger(draft.project.constraintsVersion) ? draft.project.constraintsVersion : 0) + 1
      draft.project.updatedAt = event.at
      break
    }

    case 'project.paused': {
      assert(draft.project !== null, 'project_not_created', '项目尚未创建。')
      for (const field of Object.keys(payload)) {
        assert(field === 'reason', 'invalid_payload', 'project.paused 包含不支持的字段：' + field)
      }
      if (payload.reason !== undefined && payload.reason !== null) {
        assert(typeof payload.reason === 'string', 'invalid_payload', 'project.paused 的 reason 必须是字符串或 null。')
      }
      assert(draft.project.schedule === 'running', 'invalid_transition', '项目已经处于暂停状态。')
      draft.project.schedule = 'paused'
      draft.project.pausedAt = event.at
      draft.project.pausedBy = event.actor?.id ?? 'owner'
      draft.project.pauseReason = typeof payload.reason === 'string' && payload.reason.trim().length > 0
        ? payload.reason
        : null
      draft.project.updatedAt = event.at
      break
    }

    case 'project.resumed': {
      assert(draft.project !== null, 'project_not_created', '项目尚未创建。')
      for (const field of Object.keys(payload)) {
        assert(field === 'reason', 'invalid_payload', 'project.resumed 包含不支持的字段：' + field)
      }
      if (payload.reason !== undefined && payload.reason !== null) {
        assert(typeof payload.reason === 'string', 'invalid_payload', 'project.resumed 的 reason 必须是字符串或 null。')
      }
      assert(draft.project.schedule === 'paused', 'invalid_transition', '项目当前没有暂停。')
      draft.project.schedule = 'running'
      draft.project.pausedAt = null
      draft.project.pausedBy = null
      draft.project.pauseReason = null
      draft.project.updatedAt = event.at
      break
    }

    case 'policy.updated': {
      const policyPatch = parsePolicyPatch(payload)
      assert(Object.keys(policyPatch).length > 0, 'invalid_payload', 'policy.updated 至少需要一个策略字段。')
      draft.policy = mergePolicyPatch(draft.policy, policyPatch)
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

    case 'plan.requested': {
      for (const field of Object.keys(payload)) {
        assert(PLAN_REQUESTED_FIELDS.has(field), 'invalid_payload', 'plan.requested 包含不支持的字段：' + field)
      }
      assertNonEmptyString(payload.objectiveId, '目标 ID')
      const objective = draft.objectives[payload.objectiveId]
      assert(objective !== undefined, 'not_found', '目标不存在：' + payload.objectiveId)
      assertNonEmptyString(payload.planRunId, '计划运行 ID')
      assert(draft.runs[payload.planRunId] === undefined, 'duplicate', '运行已存在：' + payload.planRunId)
      assert(
        !Object.values(draft.plans).some(plan => plan.objectiveId === objective.id),
        'invalid_transition',
        '目标已经接受过计划，不能再次启动规划。',
      )
      assert(
        !Object.values(draft.workItems).some(item => item.objectiveId === objective.id),
        'invalid_transition',
        '目标已有工作项，不能启动规划；如需重新规划请先清理工作项。',
      )
      assert(
        !Object.values(draft.runs).some(run => (
          run.kind === 'plan'
          && run.objectiveId === objective.id
          && run.state !== 'failed'
          && run.state !== 'cancelled'
        )),
        'invalid_transition',
        '目标已有进行中的计划运行。',
      )
      let seat = null
      if (payload.seatId === undefined || payload.seatId === null) {
        seat = chooseCoordinatorSeat(draft)
        assert(seat !== null, 'no_plan_seat', '没有可用的协调者席位；请绑定具备 plan 能力的会话或等待席位空闲。')
      } else {
        assertNonEmptyString(payload.seatId, '协调者席位 ID')
        seat = draft.seats[payload.seatId]
        assert(seat !== undefined, 'not_found', '席位不存在：' + payload.seatId)
        assert(seatHasPlanCapability(draft, seat), 'capability_mismatch', '指定席位不具备协调者 plan 能力。')
        assert(
          activeSeatRunCount(draft, seat.id) < seat.capacity.maxRuns,
          'capacity_exceeded',
          '协调者席位容量已满：' + seat.id,
        )
      }
      const attemptNo = Object.values(draft.runs)
        .filter(run => run.kind === 'plan' && run.objectiveId === objective.id).length + 1
      draft.runs[payload.planRunId] = {
        id: payload.planRunId,
        projectId: event.projectId,
        workItemId: null,
        objectiveId: objective.id,
        kind: 'plan',
        seatId: seat.id,
        sessionId: seat.sessionId,
        attemptNo,
        state: 'queued',
        idempotencyKey: 'plan:' + payload.planRunId,
        deliveryId: null,
        messageId: null,
        receiptSeq: null,
        planId: null,
        planRejections: 0,
        lastPlanIssues: [],
        createdAt: event.at,
        updatedAt: event.at,
      }
      objective.updatedAt = event.at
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
      if (payload.planRunId !== undefined && payload.planRunId !== null) {
        assertNonEmptyString(payload.planRunId, '计划运行 ID')
        const run = requireRun(draft, payload.planRunId)
        assert(run.kind === 'plan', 'invalid_transition', '只有计划运行可以通过 planRunId 提交计划。')
        assert(run.objectiveId === payload.objectiveId, 'invalid_payload', '计划运行与目标不一致。')
        assert(
          event.actor?.kind === 'agent' && event.actor.id === run.sessionId,
          'not_your_run',
          '计划运行不属于当前绑定席位。',
        )
        assert(run.state === 'active', 'invalid_transition', '只有 active 计划运行可以提交计划。')
        assert(
          run.planId === undefined || run.planId === null,
          'plan_already_exists',
          '计划运行已经提交过计划。',
        )
        run.state = 'reported'
        run.reportedAt = event.at
        run.planId = result.plan.id
        run.lastPlanIssues = []
        run.updatedAt = event.at
      }
      break
    }

    case 'plan.rejected': {
      for (const field of Object.keys(payload)) {
        assert(PLAN_REJECTED_FIELDS.has(field), 'invalid_payload', 'plan.rejected 包含不支持的字段：' + field)
      }
      assertNonEmptyString(payload.planRunId, '计划运行 ID')
      const run = requireRun(draft, payload.planRunId)
      assert(run.kind === 'plan', 'invalid_transition', '只有计划运行可以记录计划拒绝。')
      assert(
        event.actor?.kind === 'agent' && event.actor.id === run.sessionId,
        'not_your_run',
        '计划运行不属于当前绑定席位。',
      )
      assert(run.state === 'active', 'invalid_transition', '只有 active 计划运行可以记录计划拒绝。')
      assert(
        run.planId === undefined || run.planId === null,
        'plan_already_exists',
        '计划运行已经提交过计划。',
      )
      assert(Array.isArray(payload.issues), 'invalid_payload', '计划拒绝 issues 必须是数组。')
      const issues = payload.issues.slice(0, 20).map(issue => ({
        path: typeof issue?.path === 'string' ? issue.path : '',
        code: typeof issue?.code === 'string' ? issue.code : 'invalid_plan',
        message: typeof issue?.message === 'string' ? issue.message : '计划校验失败。',
      }))
      const rejections = (Number.isSafeInteger(run.planRejections) ? run.planRejections : 0) + 1
      run.planRejections = rejections
      run.lastPlanIssues = issues
      run.updatedAt = event.at
      if (rejections >= PLAN_LIMITS.maxRevisions) {
        run.state = 'failed'
        run.failedAt = event.at
        run.error = {
          code: 'plan_revisions_exhausted',
          message: '计划修订次数已达上限（' + PLAN_LIMITS.maxRevisions + ' 次）。',
        }
      }
      break
    }

    case 'seat.bound': {
      assertNonEmptyString(payload.seatId, '席位 ID')
      assert(draft.seats[payload.seatId] === undefined, 'duplicate', '席位已存在：' + payload.seatId)
      assertNonEmptyString(payload.sessionId, '会话 ID')
      for (const seat of Object.values(draft.seats)) {
        if (seat.state !== 'bound') continue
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
        sessionWorkItemId: null,
        sessionPhase: null,
        failureStreak: 0,
        quarantined: false,
        quarantineUntil: null,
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

    case 'seat.rotated': {
      for (const field of Object.keys(payload)) {
        assert(
          field === 'seatId' || field === 'sessionId' || field === 'fromSessionId' || field === 'reason',
          'invalid_payload',
          'seat.rotated 包含不支持的字段：' + field,
        )
      }
      const seat = requireSeat(draft, payload.seatId)
      assert(seat.state === 'bound', 'invalid_transition', '只有已绑定席位可以换新会话。')
      assertNonEmptyString(payload.sessionId, '新会话 ID')
      assertNonEmptyString(payload.fromSessionId, '原会话 ID')
      assert(payload.reason === null || payload.reason === undefined || typeof payload.reason === 'string', 'invalid_payload', '换新会话原因必须是字符串。')
      assert(
        payload.fromSessionId === seat.sessionId,
        'session_conflict',
        '席位当前会话已变化，请刷新后重试。',
      )
      assert(payload.sessionId !== seat.sessionId, 'invalid_transition', '新会话不能与当前会话相同。')
      for (const other of Object.values(draft.seats)) {
        if (other.id === seat.id) continue
        if (other.state !== 'bound') continue
        assert(
          other.sessionId !== payload.sessionId,
          'seat_conflict',
          '新会话已被其它席位绑定：' + payload.sessionId,
        )
      }
      assert(
        activeSeatRunCount(draft, seat.id) === 0,
        'active_run_exists',
        '席位仍有活动 Run，不能换新会话。',
      )
      const history = Array.isArray(seat.sessionHistory) ? [...seat.sessionHistory] : []
      const pendingItems = Object.values(draft.workItems)
        .filter(item => !TERMINAL_WORK_ITEM_STATE_SET.has(item.state))
        .sort((left, right) => (
          compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
          || compareStrings(left.id, right.id)
        ))
      history.push({
        sessionId: seat.sessionId,
        replacedAt: event.at,
        replacedBy: payload.sessionId,
        reason: typeof payload.reason === 'string' && payload.reason.trim().length > 0 ? payload.reason.trim() : 'manual',
        handoff: {
          constraintsVersion: draft.project.constraintsVersion ?? 0,
          pendingWorkItemIds: pendingItems.slice(0, 20).map(item => item.id),
          pendingWorkItemCount: pendingItems.length,
        },
      })
      seat.sessionId = payload.sessionId
      seat.bindingEpoch = (Number.isSafeInteger(seat.bindingEpoch) ? seat.bindingEpoch : 1) + 1
      seat.sessionHistory = history
      seat.sessionWorkItemId = null
      seat.sessionPhase = null
      const budgetSeat = draft.budgetUsage?.seats?.[seat.id]
      if (isPlainObject(budgetSeat)) budgetSeat.pressureTokens = 0
      seat.rotatedAt = event.at
      seat.updatedAt = event.at
      break
    }

    case 'seat.unbound': {
      for (const field of Object.keys(payload)) {
        assert(
          field === 'seatId' || field === 'sessionId' || field === 'reason',
          'invalid_payload',
          'seat.unbound 包含不支持的字段：' + field,
        )
      }
      const seat = requireSeat(draft, payload.seatId)
      assert(seat.state === 'bound', 'invalid_transition', '只有已绑定席位可以解绑。')
      assertNonEmptyString(payload.sessionId, '当前会话 ID')
      assert(payload.reason === null || payload.reason === undefined || typeof payload.reason === 'string', 'invalid_payload', '解绑原因必须是字符串。')
      assert(
        payload.sessionId === seat.sessionId,
        'session_conflict',
        '席位当前会话已变化，请刷新后重试。',
      )
      assert(
        activeSeatRunCount(draft, seat.id) === 0,
        'active_run_exists',
        '席位仍有活动 Run，不能解绑。',
      )
      const unfinishedItems = Object.values(draft.workItems)
        .filter(item => (
          !TERMINAL_WORK_ITEM_STATE_SET.has(item.state)
          && (item.assigneeSeatId === seat.id || item.reviewerSeatId === seat.id)
        ))
        .sort((left, right) => (
          compareStrings(String(left.createdAt ?? ''), String(right.createdAt ?? ''))
          || compareStrings(left.id, right.id)
        ))
      if (unfinishedItems.length > 0) {
        throw new DomainError(
          'seat_in_use',
          '席位仍有关联的未完成工作项，不能解绑：' + unfinishedItems.map(item => item.id).join(', '),
          { seatId: seat.id, workItemIds: unfinishedItems.map(item => item.id) },
        )
      }
      // Keep the seat record and its session history for audit. Historical
      // runs retain their seat labels, while every active path ignores
      // non-bound seats. Incrementing bindingEpoch mirrors bind/rotate.
      seat.state = 'removed'
      seat.bindingEpoch = (Number.isSafeInteger(seat.bindingEpoch) ? seat.bindingEpoch : 1) + 1
      seat.sessionWorkItemId = null
      seat.sessionPhase = null
      seat.quarantined = false
      seat.quarantineUntil = null
      seat.unboundAt = event.at
      seat.unboundReason = typeof payload.reason === 'string' && payload.reason.trim().length > 0
        ? payload.reason.trim()
        : null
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
      const explicitTaskType = payload.taskType ?? null
      if (explicitTaskType !== null) {
        assertNonEmptyString(explicitTaskType, '任务类型')
        assert(
          explicitTaskType.length <= PLAN_LIMITS.maxTaskTypeLength,
          'invalid_payload',
          '任务类型不能超过 ' + PLAN_LIMITS.maxTaskTypeLength + ' 个字符。',
        )
      }
      const taskType = explicitTaskType === null
        ? inferTaskType(payload.title, brief)
        : explicitTaskType.trim()
      const phase = payload.phase ?? null
      if (phase !== null) {
        assert(typeof phase === 'string' && phase.trim().length > 0, 'invalid_payload', '阶段必须是非空字符串或 null。')
        assert(
          phase.length <= PLAN_LIMITS.maxPhaseLength,
          'invalid_payload',
          '阶段不能超过 ' + PLAN_LIMITS.maxPhaseLength + ' 个字符。',
        )
      }
      const requiredCapabilities = payload.requiredCapabilities ?? []
      assertStringArray(requiredCapabilities, '能力要求')
      assertUniqueStrings(requiredCapabilities, '能力要求')
      assert(requiredCapabilities.length <= PLAN_LIMITS.maxRequiredCapabilities, 'invalid_payload', '能力要求最多允许 ' + PLAN_LIMITS.maxRequiredCapabilities + ' 条。')
      const paths = normalizeWorkItemScopeList(payload.paths ?? [], '涉及路径', {
        maxCount: PLAN_LIMITS.maxPaths,
        maxLength: PLAN_LIMITS.maxPathLength,
        relativePath: true,
      })
      const actions = normalizeWorkItemScopeList(payload.actions ?? [], '涉及动作', {
        maxCount: PLAN_LIMITS.maxActions,
        maxLength: PLAN_LIMITS.maxActionLength,
      })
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
      const executionGate = workItemRequiresExecutionGate(draft, {
        objectiveId: payload.objectiveId,
        risk,
        requiresApproval,
        requiredRole,
        taskType,
        paths,
        actions,
      })
      let state = 'ready'
      let waitingOn = { kind: 'assignment' }
      if (!depsDone) {
        state = 'open'
        waitingOn = { kind: 'dependency' }
      } else if (executionGate) {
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
        phase: phase === null ? null : phase.trim(),
        taskType,
        paths,
        actions,
        dependencies: [...dependencies],
        risk,
        requiresApproval,
        executionGateResolved: false,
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

    case 'workItem.dependenciesUpdated': {
      for (const field of Object.keys(payload)) {
        assert(
          field === 'id' || field === 'dependencies',
          'invalid_payload',
          'workItem.dependenciesUpdated 包含不支持的字段：' + field,
        )
      }
      const item = requireWorkItem(draft, payload.id)
      assert(
        workItemDependenciesEditable(item),
        'invalid_transition',
        '只有尚未开始执行的工作项可以调整依赖。',
      )
      assert(Array.isArray(payload.dependencies), 'invalid_payload', '工作项依赖必须是字符串数组。')
      const dependencies = payload.dependencies
      assert(
        dependencies.length <= PLAN_LIMITS.maxDependencies,
        'invalid_payload',
        '工作项依赖最多允许 ' + PLAN_LIMITS.maxDependencies + ' 条。',
      )
      assertUniqueStrings(dependencies, '依赖')
      for (const dependencyId of dependencies) {
        assert(
          dependencyId.length <= PLAN_LIMITS.maxDependencyLength,
          'invalid_payload',
          '依赖引用不能超过 ' + PLAN_LIMITS.maxDependencyLength + ' 个字符。',
        )
        assert(dependencyId !== item.id, 'invalid_payload', '工作项不能依赖自己。')
        assert(draft.workItems[dependencyId] !== undefined, 'not_found', '依赖的工作项不存在：' + dependencyId)
      }
      const adjacency = new Map()
      for (const [id, entry] of Object.entries(draft.workItems)) {
        adjacency.set(id, new Set(id === item.id ? dependencies : (entry.dependencies ?? [])))
      }
      const cycles = findDependencyCycles(adjacency)
      if (cycles.length > 0) {
        throw new DomainError(
          'dependency_cycle',
          '依赖关系存在环：' + cycles[0].join(' → '),
          { cycle: cycles[0] },
        )
      }
      const dependenciesDone = dependencies.every(dependencyId => (
        draft.workItems[dependencyId]?.state === 'done'
      ))
      let nextState = 'ready'
      let nextWaitingOn = { kind: 'assignment' }
      if (!dependenciesDone) {
        nextState = 'open'
        nextWaitingOn = { kind: 'dependency' }
      } else if (executionGatePending(draft, item)) {
        nextState = 'waiting_human'
        nextWaitingOn = { kind: 'gate', reason: 'execution' }
      }
      touchWorkItem(item, event.at, {
        dependencies: [...dependencies],
        state: nextState,
        waitingOn: nextWaitingOn,
        assigneeSeatId: null,
        reviewerSeatId: null,
      })
      break
    }

    case 'workItem.ready': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'open', 'invalid_transition', '只有 open 工作项可以评估就绪。')
      assert(item.waitingOn?.kind === 'dependency', 'invalid_transition', '工作项当前不在等待依赖。')
      assert(dependenciesSatisfied(draft, item), 'dependencies_unmet', '工作项依赖尚未全部完成。')
      if (workItemRequiresExecutionGate(draft, item)) {
        moveToWaitingHuman(item, event.at, { kind: 'gate', reason: 'execution' })
      } else {
        moveToReady(item, event.at, undefined)
      }
      break
    }

    case 'workItem.gateRequired': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'ready', 'invalid_transition', '只有 ready 工作项可以进入门禁。')
      assert(item.waitingOn?.kind === 'assignment', 'invalid_transition', '工作项当前不在等待分派。')
      assert(workItemRequiresExecutionGate(draft, item), 'invalid_transition', '工作项当前不需要执行门禁。')
      moveToWaitingHuman(item, event.at, { kind: 'gate', reason: 'execution' })
      break
    }

    case 'workItem.assigned': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'ready', 'invalid_transition', '只有 ready 工作项可以分派。')
      assert(item.waitingOn?.kind === 'assignment', 'invalid_transition', '工作项当前不在等待分派。')
      assert(
        !executionGatePending(draft, item),
        'gate_required',
        '工作项需要人工门禁批准后才能分派。',
      )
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
      assert(
        !seatRotationRequiredForItem(draft, seat, item),
        'session_rotation_required',
        '席位当前会话需要先换新后再分派该工作项。',
      )
      assignExecutionRun(draft, item, seat, payload.runId, event.at, {
        idempotencyKey: payload.idempotencyKey ?? null,
      })
      recordAutoEngineEvent(draft, event, 'assigned')
      break
    }

    case 'workItem.claimed': {
      assert(
        assignmentPolicyOf(draft.policy).mode === 'claim',
        'invalid_transition',
        '只有 claim 分派模式可以领取工作项。',
      )
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'ready', 'invalid_transition', '只有 ready 工作项可以领取。')
      assert(item.waitingOn?.kind === 'assignment', 'invalid_transition', '工作项当前不在等待分派。')
      assert(
        !executionGatePending(draft, item),
        'gate_required',
        '工作项需要人工门禁批准后才能领取。',
      )
      assertNonEmptyString(payload.runId, '运行 ID')
      assert(draft.runs[payload.runId] === undefined, 'duplicate', '运行已存在：' + payload.runId)
      const seat = requireSeat(draft, payload.seatId)
      assert(seat.state === 'bound', 'invalid_transition', '席位当前未绑定。')
      assert(
        event.actor?.kind === 'agent' && event.actor.id === seat.sessionId,
        'not_your_seat',
        '工作项只能由领取席位当前绑定的会话发起领取。',
      )
      assert(seat.quarantined !== true, 'invalid_transition', '席位当前处于隔离期，暂不能领取工作项。')
      assert(
        seatSupportsWorkItem(roleCatalogOf(draft), seat, item),
        'capability_mismatch',
        '席位不具备工作项要求的角色或能力。',
      )
      assert(
        activeSeatRunCount(draft, seat.id) < seat.capacity.maxRuns,
        'capacity_exceeded',
        '席位容量已满：' + seat.id,
      )
      const projectMax = draft.policy?.budgets?.project?.maxConcurrentRuns ?? 4
      assert(
        activeProjectRunCount(draft) < projectMax,
        'capacity_exceeded',
        '项目并发已满，暂不能领取工作项。',
      )
      assert(
        draft.project?.schedule !== 'paused',
        'invalid_transition',
        '项目自动推进已暂停，暂不能领取工作项。',
      )
      assert(activeRunsOfKind(draft, item, 'execute').length === 0, 'active_run_exists', '工作项已有未结束的执行运行。')
      assert(
        !seatRotationRequiredForItem(draft, seat, item),
        'session_rotation_required',
        '席位当前会话需要先换新后再领取该工作项。',
      )
      assignExecutionRun(draft, item, seat, payload.runId, event.at, { claim: true })
      break
    }

    case 'workItem.gateResolved': {
      const item = requireWorkItem(draft, payload.id)
      applyGateDecision(item, payload.decision, event.at)
      resolveOpenExceptionsForItem(draft, item.id, event.at, {
        value: payload.decision,
        actor: event.actor?.id ?? 'owner',
      })
      break
    }

    case 'workItem.unblocked': {
      const item = requireWorkItem(draft, payload.id)
      assert(item.state === 'blocked', 'invalid_transition', '只有 blocked 工作项可以解除阻塞。')
      moveToReady(item, event.at, 'unblocked')
      resolveOpenExceptionsForItem(draft, item.id, event.at, {
        value: 'unblock',
        actor: event.actor?.id ?? 'owner',
      })
      break
    }

    case 'workItem.cancelled': {
      const item = requireWorkItem(draft, payload.id)
      const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'cancelled'
      cancelNonTerminalRuns(draft, item, event.at, reason)
      cancelWorkItem(item, event.at, reason)
      resolveOpenExceptionsForItem(draft, item.id, event.at, {
        value: 'cancel',
        reason,
        actor: event.actor?.id ?? 'owner',
      })
      break
    }

    case 'workItem.superseded': {
      const item = requireWorkItem(draft, payload.id)
      assertNonEmptyString(payload.supersededBy, '取代工作项 ID')
      assert(payload.supersededBy !== item.id, 'invalid_payload', '工作项不能取代自己。')
      assert(draft.workItems[payload.supersededBy] !== undefined, 'not_found', '取代工作项不存在：' + payload.supersededBy)
      const reason = typeof payload.reason === 'string' && payload.reason ? payload.reason : 'superseded'
      cancelNonTerminalRuns(draft, item, event.at, reason)
      cancelWorkItem(item, event.at, reason)
      touchWorkItem(item, event.at, { supersededBy: payload.supersededBy })
      resolveOpenExceptionsForItem(draft, item.id, event.at, {
        value: 'superseded',
        reason,
        actor: event.actor?.id ?? 'owner',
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
      ensureBudgetDay(draft, event.at)
      ensureBudgetSeat(draft, run.seatId).wakeups += 1
      draft.budgetUsage.project.wakeups += 1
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

    case 'budget.sampled': {
      for (const field of Object.keys(payload)) {
        assert(field === 'samples', 'invalid_payload', 'budget.sampled 包含不支持的字段：' + field)
      }
      assert(Array.isArray(payload.samples), 'invalid_payload', 'budget.sampled 的 samples 必须是数组。')
      assert(payload.samples.length <= 100, 'invalid_payload', 'budget.sampled 每次最多记录 100 个席位。')
      ensureBudgetDay(draft, event.at)
      for (const sample of payload.samples) {
        assertPlainObject(sample, '预算采样')
        for (const field of Object.keys(sample)) {
          assert(
            field === 'seatId' || field === 'tokenTotal' || field === 'pressureTokens' || field === 'contextWindow',
            'invalid_payload',
            '预算采样包含不支持的字段：' + field,
          )
        }
        assertNonEmptyString(sample.seatId, '席位 ID')
        assert(requireSeat(draft, sample.seatId) !== undefined, 'not_found', '预算采样引用了不存在的席位。')
        const seatUsage = ensureBudgetSeat(draft, sample.seatId)
        if (sample.tokenTotal !== undefined) {
          assert(
            Number.isSafeInteger(sample.tokenTotal) && sample.tokenTotal >= 0,
            'invalid_payload',
            '预算采样的 tokenTotal 必须是非负整数。',
          )
          const previous = Number.isSafeInteger(seatUsage.tokenTotal) ? seatUsage.tokenTotal : null
          const delta = previous === null ? 0 : Math.max(0, sample.tokenTotal - previous)
          seatUsage.tokenTotal = sample.tokenTotal
          seatUsage.tokens += delta
          draft.budgetUsage.project.tokens += delta
        }
        if (sample.pressureTokens !== undefined) {
          assert(
            Number.isSafeInteger(sample.pressureTokens) && sample.pressureTokens >= 0,
            'invalid_payload',
            '预算采样的 pressureTokens 必须是非负整数。',
          )
          seatUsage.pressureTokens = sample.pressureTokens
        }
        if (sample.contextWindow !== undefined) {
          assert(
            Number.isSafeInteger(sample.contextWindow) && sample.contextWindow > 0,
            'invalid_payload',
            '预算采样的 contextWindow 必须是正整数。',
          )
          seatUsage.contextWindow = sample.contextWindow
        }
      }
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
      validateReportConstraints(run, report)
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
      resolveOpenSlaEscalationForRun(draft, run, event.at)
      recordAutoEngineEvent(draft, event, 'reported')
      break
    }

    case 'run.failed': {
      const run = requireRun(draft, payload.runId)
      const error = normalizeFailedError(payload.error)
      applyRunFailure(draft, run, { at: event.at, retryable: payload.retryable !== false, error })
      break
    }

    case 'run.settled': {
      const run = requireRun(draft, payload.runId)
      assert(run.state === 'reported', 'invalid_transition', '只有 reported 运行可以结算。')
      run.state = 'settled'
      run.settledAt = event.at
      run.updatedAt = event.at
      const seat = draft.seats?.[run.seatId]
      if (seat !== undefined) {
        seat.failureStreak = 0
        seat.updatedAt = event.at
      }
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
      assert(
        !seatRotationRequiredForItem(draft, reviewer, item),
        'session_rotation_required',
        '评审席位当前会话需要先换新后再评审该工作项。',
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
        constraintsVersion: draft.project.constraintsVersion ?? 0,
        constraintSnapshot: reviewConstraintsForItem(draft, item),
        createdAt: event.at,
        updatedAt: event.at,
      }
      reviewer.sessionWorkItemId = item.id
      reviewer.sessionPhase = itemPhaseOf(item)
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
      validateVerdictConstraints(run, verdict)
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
        if (workItemRequiresCompletionGate(draft, item)) {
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
      resolveOpenSlaEscalationForRun(draft, run, event.at)
      recordAutoEngineEvent(draft, event, 'reviewed')
      break
    }

    case 'exception.opened': {
      for (const field of Object.keys(payload)) {
        assert(
          EXCEPTION_OPENED_FIELDS.has(field),
          'invalid_payload',
          'exception.opened 包含不支持的字段：' + field,
        )
      }
      assertNonEmptyString(payload.id, '异常 ID')
      assert(draft.exceptions[payload.id] === undefined, 'duplicate', '异常记录已存在：' + payload.id)
      assert(EXCEPTION_KIND_SET.has(payload.kind), 'invalid_payload', '异常 kind 无效：' + payload.kind)
      if (payload.kind === 'budget') {
        assert(
          payload.workItemId === null || payload.workItemId === undefined,
          'invalid_payload',
          '预算异常不能绑定工作项。',
        )
        assert(
          payload.runId === null || payload.runId === undefined,
          'invalid_payload',
          '预算异常不能绑定运行。',
        )
        assertNonEmptyString(payload.reason, '预算异常原因')
        assert(
          Array.isArray(payload.options)
          && payload.options.length === 1
          && payload.options[0] === 'acknowledge',
          'invalid_payload',
          '预算异常的选项必须是 acknowledge。',
        )
        assert(
          !Object.values(draft.exceptions).some(exception => exception.kind === 'budget' && exception.state === 'open'),
          'invalid_transition',
          '项目已经存在未处理的预算异常。',
        )
        draft.exceptions[payload.id] = {
          id: payload.id,
          projectId: event.projectId,
          kind: 'budget',
          workItemId: null,
          runId: null,
          reason: payload.reason,
          options: ['acknowledge'],
          state: 'open',
          decision: null,
          createdAt: event.at,
          updatedAt: event.at,
          resolvedAt: null,
        }
        break
      }
      const item = requireWorkItem(draft, payload.workItemId)
      const spec = workItemExceptionSpec(draft, item)
      assert(spec !== null, 'invalid_transition', '工作项当前不需要进入异常收件箱。')
      assert(payload.kind === spec.kind, 'invalid_payload', '异常 kind 与工作项当前状态不匹配。')
      assert((payload.runId ?? null) === spec.runId, 'invalid_payload', '异常运行引用与工作项当前状态不匹配。')
      assert(payload.reason === spec.reason, 'invalid_payload', '异常原因与工作项当前状态不匹配。')
      assert(Array.isArray(payload.options), 'invalid_payload', '异常选项必须是数组。')
      assert(
        payload.options.length === spec.options.length
        && payload.options.every((option, index) => option === spec.options[index]),
        'invalid_payload',
        '异常选项与异常类型不匹配。',
      )
      assert(
        !Object.values(draft.exceptions).some(exception => exception.state === 'open' && exception.workItemId === item.id),
        'invalid_transition',
        '同一工作项已经存在未处理的异常。',
      )
      draft.exceptions[payload.id] = {
        id: payload.id,
        projectId: event.projectId,
        kind: payload.kind,
        workItemId: item.id,
        runId: spec.runId,
        reason: spec.reason,
        options: [...payload.options],
        state: 'open',
        decision: null,
        createdAt: event.at,
        updatedAt: event.at,
        resolvedAt: null,
      }
      break
    }

    case 'exception.resolved': {
      for (const field of Object.keys(payload)) {
        assert(
          EXCEPTION_RESOLVED_FIELDS.has(field),
          'invalid_payload',
          'exception.resolved 包含不支持的字段：' + field,
        )
      }
      const exception = requireException(draft, payload.id)
      assert(exception.state === 'open', 'invalid_transition', '异常记录已经处理：' + exception.id)
      assertNonEmptyString(payload.value, '异常决定')
      assert(
        payload.apply === undefined || typeof payload.apply === 'boolean',
        'invalid_payload',
        'exception.resolved 的 apply 必须是布尔值。',
      )
      if (payload.reason !== undefined && payload.reason !== null) {
        assert(typeof payload.reason === 'string', 'invalid_payload', '异常决定原因必须是字符串或 null。')
      }
      const apply = payload.apply !== false
      if (!apply) {
        assert(payload.value === 'auto_resolved', 'invalid_payload', '自动关闭异常的 value 必须是 auto_resolved。')
        exception.state = 'resolved'
        exception.decision = {
          actor: 'system',
          value: payload.value,
          reason: payload.reason ?? 'state_changed',
          at: event.at,
        }
        exception.resolvedAt = event.at
        exception.updatedAt = event.at
        break
      }
      assert(exception.options.includes(payload.value), 'invalid_payload', '异常决定不在允许的选项中：' + payload.value)
      if (exception.kind === 'budget') {
        assert(payload.value === 'acknowledge', 'invalid_payload', '预算异常只能确认。')
      } else {
        const item = requireWorkItem(draft, exception.workItemId)
        if (payload.value === 'cancel') {
          cancelNonTerminalRuns(draft, item, event.at, 'exception_cancel')
          cancelWorkItem(item, event.at, 'exception_cancel')
        } else if (exception.kind === 'gate') {
          applyGateDecision(item, payload.value, event.at)
        } else if (exception.kind === 'blocked') {
          assert(payload.value === 'unblock', 'invalid_payload', '阻塞异常只能解除阻塞或取消。')
          assert(item.state === 'blocked', 'invalid_transition', '工作项当前不在阻塞状态。')
          moveToReady(item, event.at, 'unblocked')
        } else if (exception.kind === 'dependency_cancelled') {
          assert(payload.value === 'requeue', 'invalid_payload', '前置项异常只能强制继续或取消。')
          assert(item.state === 'open' && item.waitingOn?.kind === 'dependency', 'invalid_transition', '工作项当前不在等待依赖。')
          moveToReady(item, event.at, 'exception_requeue')
        } else if (exception.kind === 'sla_escalated') {
          assert(payload.value === 'continue', 'invalid_payload', 'SLA 升级异常只能继续等待或取消。')
          const escalatedRun = exception.runId === null || exception.runId === undefined
            ? null
            : draft.runs[exception.runId]
          assert(
            escalatedRun !== undefined && escalatedRun !== null,
            'invalid_transition',
            'SLA 升级异常缺少活动运行。',
          )
          assert(
            typeof escalatedRun.slaEscalatedAt === 'string',
            'invalid_transition',
            '运行当前没有待处理的 SLA 升级。',
          )
          assert(
            item.waitingOn?.refId === escalatedRun.id
              && (
                (escalatedRun.kind === 'execute' && item.waitingOn?.kind === 'run')
                || (escalatedRun.kind === 'review' && item.waitingOn?.kind === 'review')
              ),
            'invalid_transition',
            '工作项当前不在该运行上等待。',
          )
          escalatedRun.slaEscalatedAt = null
          escalatedRun.updatedAt = event.at
        } else if (exception.kind === 'review_cycles_exhausted' || exception.kind === 'review_run_failed') {
          assert(payload.value === 'retry_review', 'invalid_payload', '评审异常只能重新评审或取消。')
          assert(item.state === 'waiting_human' && item.waitingOn?.kind === 'input', 'invalid_transition', '工作项当前不在等待人工输入。')
          clearSeatQuarantineForRun(draft, exception.runId, event.at)
          moveToReviewRetry(item, event.at)
        } else {
          assert(payload.value === 'retry', 'invalid_payload', '运行异常只能重试或取消。')
          assert(item.state === 'waiting_human' && item.waitingOn?.kind === 'input', 'invalid_transition', '工作项当前不在等待人工输入。')
          clearSeatQuarantineForRun(draft, exception.runId, event.at)
          moveToReady(item, event.at, 'exception_retry')
        }
      }
      exception.state = 'resolved'
      exception.decision = {
        actor: event.actor?.id ?? 'owner',
        value: payload.value,
        reason: payload.reason ?? null,
        at: event.at,
      }
      exception.resolvedAt = event.at
      exception.updatedAt = event.at
      break
    }

    case 'timer.fired': {
      assertNonEmptyString(payload.timerId, 'Timer ID')
      assertNonEmptyString(payload.kind, 'Timer kind')
      assertNonEmptyString(payload.refId, 'Timer refId')
      if (payload.kind === 'seat.recover') {
        const seat = draft.seats[payload.refId]
        if (seat === undefined || seat.quarantined !== true) break
        if (typeof payload.untilAt === 'string' && seat.quarantineUntil !== payload.untilAt) break
        seat.quarantined = false
        seat.quarantineUntil = null
        seat.failureStreak = 0
        seat.updatedAt = event.at
        break
      }
      if (payload.kind === 'claim.expire') {
        const run = draft.runs[payload.refId]
        if (run === undefined || run.kind !== 'execute') break
        if (run.state !== 'queued' && run.state !== 'dispatching' && run.state !== 'delivered') break
        if (run.reportIdempotencyKey !== undefined) break
        if (payload.sessionIdle !== true) break
        const item = draft.workItems[run.workItemId]
        if (
          item === undefined
          || item.state !== 'assigned'
          || item.waitingOn?.kind !== 'run'
          || item.waitingOn.refId !== run.id
        ) break
        run.state = 'cancelled'
        run.cancelledAt = event.at
        run.cancellationReason = 'claim_expired'
        run.updatedAt = event.at
        const seat = draft.seats?.[run.seatId]
        if (seat !== undefined && seat.sessionWorkItemId === item.id) {
          seat.sessionWorkItemId = null
          seat.sessionPhase = null
          seat.updatedAt = event.at
        }
        touchWorkItem(item, event.at, {
          state: 'ready',
          waitingOn: { kind: 'assignment' },
          assigneeSeatId: null,
          reviewerSeatId: null,
        })
        break
      }
      const run = draft.runs[payload.refId]
      if (payload.kind === 'run.retry') {
        if (run === undefined || run.kind !== 'execute') break
        const item = draft.workItems[run.workItemId]
        if (
          item === undefined
          || item.state !== 'ready'
          || item.waitingOn?.kind !== 'retry'
          || item.waitingOn.refId !== run.id
        ) break
        moveToReady(item, event.at, 'retry_due')
      } else if (
        payload.kind === 'run.sla'
        || payload.kind === 'review.sla'
        || payload.kind === 'run.sla.escalation'
        || payload.kind === 'review.sla.escalation'
      ) {
        if (run === undefined) break
        const escalation = payload.kind === 'run.sla.escalation' || payload.kind === 'review.sla.escalation'
        const expectedKind = payload.kind === 'run.sla' || payload.kind === 'run.sla.escalation'
          ? 'execute'
          : 'review'
        if (run.kind !== expectedKind) break
        if (run.state !== 'delivered' && run.state !== 'active') break
        if (run.reportIdempotencyKey !== undefined) break
        const item = draft.workItems[run.workItemId]
        if (item === undefined) break
        if (run.kind === 'execute') {
          if (item.state !== 'assigned' && item.state !== 'running') break
          if (item.waitingOn?.kind !== 'run' || item.waitingOn.refId !== run.id) break
        } else {
          if (item.state !== 'review') break
          if (item.waitingOn?.kind !== 'review' || item.waitingOn.refId !== run.id) break
        }
        if (payload.sessionIdle === true) {
          const error = run.kind === 'execute'
            ? { code: 'no_report', message: '执行运行在 SLA 期限内未提交汇报。' }
            : { code: 'no_verdict', message: '评审运行在 SLA 期限内未提交结论。' }
          applyRunFailure(draft, run, { at: event.at, retryable: true, error })
        } else if (escalation) {
          if (run.slaEscalatedAt === undefined || run.slaEscalatedAt === null) {
            run.slaEscalatedAt = event.at
            run.updatedAt = event.at
          }
        } else if (payload.nudged === true) {
          run.slaNudgedAt = event.at
          run.updatedAt = event.at
        }
      }
      break
    }

    case 'timer.reconciled': {
      break
    }

    default:
      fail('unknown_event', '未知事件类型：' + event.type)
  }

}

/**
 * Mutating reducer used by batch replay and by callers that already own a deep
 * clone. It validates the envelope and sequence exactly like applyEvent but
 * leaves the invariant check to the end of the batch. Returns true when the
 * event advanced the state; stale or duplicate events are skipped.
 */
export function applyEventInPlace(state, event) {
  assertEventEnvelope(event)
  if (state.project !== null) {
    assert(event.projectId === state.project.id, 'wrong_project', '事件不属于当前项目。')
  }
  if (event.seq <= state.lastSeq) return false
  assert(event.seq === state.lastSeq + 1, 'sequence_gap', '事件序号必须连续。')
  assert(state.project !== null || event.type === 'project.created', 'project_not_created', '首个事件必须是 project.created。')
  applyPreparedEvent(state, event)
  return true
}

/**
 * Apply one event to a copy of the state. Keeps per-event invariant checking
 * for callers that need a validated single transition.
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
  applyPreparedEvent(draft, event)
  assertProjectInvariants(draft)
  return draft
}

/**
 * Apply a contiguous batch of events to one deep copy of the state and check
 * project invariants once at the end. Use this for replay, recovery and
 * command preparation so a large projection is not cloned per event.
 */
export function applyEvents(state, events) {
  assert(Array.isArray(events), 'invalid_payload', '事件批次必须是数组。')
  if (events.length === 0) return state
  const draft = structuredClone(state)
  const changed = applyEventsInPlace(draft, events)
  return changed ? draft : state
}

/**
 * Mutating batch reducer for states owned by the caller (for example a fresh
 * structuredClone). Invariants are asserted once when at least one event was
 * applied; a thrown error leaves the caller's draft discarded.
 */
export function applyEventsInPlace(state, events) {
  assert(Array.isArray(events), 'invalid_payload', '事件批次必须是数组。')
  let changed = false
  for (const event of events) {
    if (applyEventInPlace(state, event)) changed = true
  }
  if (changed) assertProjectInvariants(state)
  return changed
}

function assertInvariantRiskList(value, label) {
  assert(Array.isArray(value), 'invariant_violation', label + ' 必须是风险级别数组。')
  for (const risk of value) {
    assert(RISK_LEVEL_SET.has(risk), 'invariant_violation', label + ' 包含无效风险级别。')
  }
  assert(new Set(value).size === value.length, 'invariant_violation', label + ' 不能重复。')
}

function assertInvariantPolicyInteger(value, label, limits) {
  assert(
    Number.isSafeInteger(value) && value >= limits.min && value <= limits.max,
    'invariant_violation',
    label + ' 无效。',
  )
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
  assert(
    state.policy.assignment.claimTimeoutMs === undefined
      || (
        Number.isSafeInteger(state.policy.assignment.claimTimeoutMs)
        && state.policy.assignment.claimTimeoutMs >= POLICY_LIMITS.assignmentClaimTimeoutMs.min
        && state.policy.assignment.claimTimeoutMs <= POLICY_LIMITS.assignmentClaimTimeoutMs.max
      ),
    'invariant_violation',
    'assignment.claimTimeoutMs 无效。',
  )
  assert(isPlainObject(state.policy?.review), 'invariant_violation', 'review 策略无效。')
  assertInvariantPolicyInteger(state.policy.review.maxCycles, 'review.maxCycles', POLICY_LIMITS.reviewMaxCycles)
  assert(isPlainObject(state.policy?.retry), 'invariant_violation', 'retry 策略无效。')
  assertInvariantPolicyInteger(state.policy.retry.maxAttempts, 'retry.maxAttempts', POLICY_LIMITS.retryMaxAttempts)
  assertInvariantPolicyInteger(state.policy.retry.backoffBaseMs, 'retry.backoffBaseMs', POLICY_LIMITS.retryBackoffBaseMs)
  assertInvariantPolicyInteger(state.policy.retry.backoffMaxMs, 'retry.backoffMaxMs', POLICY_LIMITS.retryBackoffMaxMs)
  assert(
    state.policy.retry.backoffMaxMs >= state.policy.retry.backoffBaseMs,
    'invariant_violation',
    'retry.backoffMaxMs 不能小于 retry.backoffBaseMs。',
  )
  assertInvariantPolicyInteger(
    state.policy.retry.quarantineAfterFailures,
    'retry.quarantineAfterFailures',
    POLICY_LIMITS.retryQuarantineAfterFailures,
  )
  assertInvariantPolicyInteger(state.policy.retry.quarantineMs, 'retry.quarantineMs', POLICY_LIMITS.retryQuarantineMs)
  assert(isPlainObject(state.policy?.sla), 'invariant_violation', 'sla 策略无效。')
  assertInvariantPolicyInteger(state.policy.sla.executeMs, 'sla.executeMs', POLICY_LIMITS.slaExecuteMs)
  assertInvariantPolicyInteger(state.policy.sla.reviewMs, 'sla.reviewMs', POLICY_LIMITS.slaReviewMs)
  assert(
    state.policy.sla.escalationMs === undefined
      || (
        Number.isSafeInteger(state.policy.sla.escalationMs)
        && state.policy.sla.escalationMs >= POLICY_LIMITS.slaEscalationMs.min
        && state.policy.sla.escalationMs <= POLICY_LIMITS.slaEscalationMs.max
      ),
    'invariant_violation',
    'sla.escalationMs 无效。',
  )
  assert(isPlainObject(state.policy?.gates), 'invariant_violation', 'gates 策略无效。')
  assertInvariantRiskList(state.policy.gates.executionRisks, 'gates.executionRisks')
  assertInvariantRiskList(state.policy.gates.completionRisks, 'gates.completionRisks')
  assert(isPlainObject(state.policy?.budgets), 'invariant_violation', 'budgets 策略无效。')
  assert(isPlainObject(state.policy.budgets.project), 'invariant_violation', 'budgets.project 策略无效。')
  assertInvariantPolicyInteger(
    state.policy.budgets.project.dailyTokens,
    'budgets.project.dailyTokens',
    POLICY_LIMITS.budgetsProjectDailyTokens,
  )
  assertInvariantPolicyInteger(
    state.policy.budgets.project.dailyWakeups,
    'budgets.project.dailyWakeups',
    POLICY_LIMITS.budgetsProjectDailyWakeups,
  )
  assertInvariantPolicyInteger(
    state.policy.budgets.project.maxConcurrentRuns,
    'budgets.project.maxConcurrentRuns',
    POLICY_LIMITS.budgetsProjectMaxConcurrentRuns,
  )
  assert(isPlainObject(state.policy.budgets.seat), 'invariant_violation', 'budgets.seat 策略无效。')
  assertInvariantPolicyInteger(
    state.policy.budgets.seat.dailyTokens,
    'budgets.seat.dailyTokens',
    POLICY_LIMITS.budgetsSeatDailyTokens,
  )
  assertInvariantPolicyInteger(
    state.policy.budgets.seat.dailyWakeups,
    'budgets.seat.dailyWakeups',
    POLICY_LIMITS.budgetsSeatDailyWakeups,
  )
  assertInvariantPolicyInteger(
    state.policy.budgets.contextHighWaterPercent,
    'budgets.contextHighWaterPercent',
    POLICY_LIMITS.budgetsContextHighWaterPercent,
  )
  assert(isPlainObject(state.policy?.retention), 'invariant_violation', 'retention 策略无效。')
  assertInvariantPolicyInteger(
    state.policy.retention.eventMaxAgeDays,
    'retention.eventMaxAgeDays',
    POLICY_LIMITS.retentionEventMaxAgeDays,
  )
  assertInvariantPolicyInteger(
    state.policy.retention.eventMaxEvents,
    'retention.eventMaxEvents',
    POLICY_LIMITS.retentionEventMaxEvents,
  )
  assert(isPlainObject(state.exceptions), 'invariant_violation', '项目 exceptions 必须是对象。')
  if (state.autoEngine !== undefined) {
    assert(isPlainObject(state.autoEngine), 'invariant_violation', '项目 autoEngine 必须是对象。')
    assert(isPlainObject(state.autoEngine.hours), 'invariant_violation', 'autoEngine.hours 必须是对象。')
    const hourKeys = Object.keys(state.autoEngine.hours)
    assert(
      hourKeys.length <= AUTO_ENGINE_RETENTION_HOURS,
      'invariant_violation',
      'autoEngine.hours 最多保留 ' + AUTO_ENGINE_RETENTION_HOURS + ' 个小时桶。',
    )
    for (const key of hourKeys) {
      assert(
        /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(key),
        'invariant_violation',
        'autoEngine 小时桶格式无效：' + key,
      )
      const bucket = state.autoEngine.hours[key]
      assert(isPlainObject(bucket), 'invariant_violation', 'autoEngine 小时桶无效：' + key)
      for (const field of ['assigned', 'reported', 'reviewed']) {
        assert(
          Number.isSafeInteger(bucket[field]) && bucket[field] >= 0,
          'invariant_violation',
          'autoEngine 小时桶计数无效：' + key + '.' + field,
        )
      }
    }
  }
  if (state.project === null) {
    assert(state.lastSeq === 0, 'invariant_violation', '空投影不应有事件序号。')
    return
  }
  assertNonEmptyString(state.project.id, '项目 ID')
  assert(
    state.project.schedule === 'running' || state.project.schedule === 'paused',
    'invariant_violation',
    '项目调度状态无效。',
  )
  assert(isPlainObject(state.budgetUsage), 'invariant_violation', 'budgetUsage 无效。')
  assert(
    typeof state.budgetUsage.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.budgetUsage.day),
    'invariant_violation',
    'budgetUsage.day 无效。',
  )
  assert(
    isPlainObject(state.budgetUsage.project)
    && Number.isSafeInteger(state.budgetUsage.project.tokens) && state.budgetUsage.project.tokens >= 0
    && Number.isSafeInteger(state.budgetUsage.project.wakeups) && state.budgetUsage.project.wakeups >= 0,
    'invariant_violation',
    'budgetUsage.project 无效。',
  )
  assert(isPlainObject(state.budgetUsage.seats), 'invariant_violation', 'budgetUsage.seats 无效。')
  for (const [seatId, seatUsage] of Object.entries(state.budgetUsage.seats)) {
    assert(state.seats[seatId] !== undefined, 'invariant_violation', 'budgetUsage 引用了不存在的席位：' + seatId)
    assert(
      isPlainObject(seatUsage)
      && Number.isSafeInteger(seatUsage.tokens) && seatUsage.tokens >= 0
      && Number.isSafeInteger(seatUsage.wakeups) && seatUsage.wakeups >= 0
      && (seatUsage.tokenTotal === null || (Number.isSafeInteger(seatUsage.tokenTotal) && seatUsage.tokenTotal >= 0))
      && (
        seatUsage.pressureTokens === null
        || (Number.isSafeInteger(seatUsage.pressureTokens) && seatUsage.pressureTokens >= 0)
      )
      && (seatUsage.contextWindow === null || (Number.isSafeInteger(seatUsage.contextWindow) && seatUsage.contextWindow > 0)),
      'invariant_violation',
      'budgetUsage 席位用量无效：' + seatId,
    )
  }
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
  assert(
    Number.isSafeInteger(state.project.constraintsVersion) && state.project.constraintsVersion >= 0,
    'invariant_violation',
    '项目约束版本无效。',
  )
  assert(Array.isArray(state.project.constraints), 'invariant_violation', '项目约束必须是数组。')
  assert(
    state.project.constraints.length <= CONSTRAINT_LIMITS.maxConstraints,
    'invariant_violation',
    '项目约束数量超过上限。',
  )
  const constraintIds = new Set()
  for (const constraint of state.project.constraints) {
    assert(isPlainObject(constraint), 'invariant_violation', '项目约束项必须是对象。')
    assert(
      typeof constraint.id === 'string' && constraint.id.length > 0,
      'invariant_violation',
      '项目约束缺少 ID。',
    )
    assert(!constraintIds.has(constraint.id), 'invariant_violation', '项目约束 ID 重复：' + constraint.id)
    constraintIds.add(constraint.id)
    try {
      normalizeConstraint(constraint, state, constraint.id)
    } catch {
      assert(false, 'invariant_violation', '项目约束内容无效：' + constraint.id)
    }
  }

  for (const [id, seat] of Object.entries(state.seats)) {
    assert(seat.id === id, 'invariant_violation', '席位键与 ID 不一致：' + id)
    assert(
      seat.state === 'bound' || seat.state === 'removed',
      'invariant_violation',
      '席位状态无效：' + id,
    )
    assert(Array.isArray(seat.roles) && seat.roles.length > 0, 'invariant_violation', '席位 roles 无效：' + id)
    assert(new Set(seat.roles).size === seat.roles.length, 'invariant_violation', '席位角色重复：' + id)
    if (seat.state === 'bound') {
      for (const roleId of seat.roles) {
        assert(catalogRoleIds.has(roleId), 'invariant_violation', '席位引用了不存在的角色：' + id + ':' + roleId)
      }
    }
    assert(
      isPlainObject(seat.capacity) && Number.isSafeInteger(seat.capacity.maxRuns) && seat.capacity.maxRuns > 0,
      'invariant_violation',
      '席位容量无效：' + id,
    )
    assert(
      Number.isSafeInteger(seat.failureStreak) && seat.failureStreak >= 0,
      'invariant_violation',
      '席位连续失败计数无效：' + id,
    )
    assert(typeof seat.quarantined === 'boolean', 'invariant_violation', '席位隔离标记无效：' + id)
    if (seat.sessionPhase !== undefined && seat.sessionPhase !== null) {
      assert(
        typeof seat.sessionPhase === 'string' && seat.sessionPhase.length > 0,
        'invariant_violation',
        '席位会话阶段无效：' + id,
      )
    }
    if (seat.quarantined) {
      assert(
        typeof seat.quarantineUntil === 'string' && !Number.isNaN(Date.parse(seat.quarantineUntil)),
        'invariant_violation',
        '隔离席位缺少有效恢复时间：' + id,
      )
    } else {
      assert(
        seat.quarantineUntil === null || seat.quarantineUntil === undefined,
        'invariant_violation',
        '未隔离席位不应有恢复时间：' + id,
      )
    }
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
      if (waiting.kind === 'retry') {
        const retryRun = typeof waiting.refId === 'string' ? state.runs[waiting.refId] : undefined
        assert(retryRun !== undefined, 'invariant_violation', '重试等待引用的运行不存在：' + id)
        assert(retryRun.kind === 'execute' && retryRun.workItemId === item.id, 'invariant_violation', '重试等待必须引用该工作项的执行运行：' + id)
        assert(retryRun.state === 'failed', 'invariant_violation', '重试等待引用的执行运行必须已失败：' + id)
        assert(typeof waiting.dueAt === 'string' && !Number.isNaN(Date.parse(waiting.dueAt)), 'invariant_violation', '重试等待缺少有效的 dueAt：' + id)
      }
    }
    assert(Array.isArray(item.dependencies), 'invariant_violation', '工作项 dependencies 必须是数组。')
    for (const dependencyId of item.dependencies) {
      assert(state.workItems[dependencyId] !== undefined, 'invariant_violation', '工作项依赖不存在：' + dependencyId)
    }
    assert(Array.isArray(item.requiredCapabilities), 'invariant_violation', '工作项 requiredCapabilities 必须是数组：' + id)
    assert(new Set(item.requiredCapabilities).size === item.requiredCapabilities.length, 'invariant_violation', '工作项能力要求重复：' + id)
    if (item.phase !== undefined && item.phase !== null) {
      assert(
        typeof item.phase === 'string'
          && item.phase.trim().length > 0
          && item.phase.length <= PLAN_LIMITS.maxPhaseLength,
        'invariant_violation',
        '工作项阶段字段无效：' + id,
      )
    }
    if (item.paths !== undefined) {
      try {
        normalizeWorkItemScopeList(item.paths, '涉及路径', {
          maxCount: PLAN_LIMITS.maxPaths,
          maxLength: PLAN_LIMITS.maxPathLength,
          relativePath: true,
        })
      } catch {
        assert(false, 'invariant_violation', '工作项涉及路径字段无效：' + id)
      }
    }
    if (item.actions !== undefined) {
      try {
        normalizeWorkItemScopeList(item.actions, '涉及动作', {
          maxCount: PLAN_LIMITS.maxActions,
          maxLength: PLAN_LIMITS.maxActionLength,
        })
      } catch {
        assert(false, 'invariant_violation', '工作项涉及动作字段无效：' + id)
      }
    }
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
    for (const field of ['slaNudgedAt', 'slaEscalatedAt', 'claimedAt', 'claimExpiresAt']) {
      assert(
        run[field] === undefined
          || run[field] === null
          || (typeof run[field] === 'string' && !Number.isNaN(Date.parse(run[field]))),
        'invariant_violation',
        '运行 ' + field + ' 无效：' + id,
      )
    }
    assert(run.kind === 'plan' || run.workItemId !== null, 'invariant_violation', '执行/评审运行必须关联工作项：' + id)
    if (run.kind === 'plan') {
      assert(typeof run.objectiveId === 'string' && Object.hasOwn(state.objectives, run.objectiveId), 'invariant_violation', '计划运行必须关联目标：' + id)
      assert(run.workItemId === null, 'invariant_violation', '计划运行不能关联工作项：' + id)
      assert(
        run.planId === null || run.planId === undefined || Object.hasOwn(state.plans, run.planId),
        'invariant_violation',
        '计划运行引用了不存在的计划：' + id,
      )
      if (run.state === 'reported' || run.state === 'settled') {
        assert(
          typeof run.planId === 'string' && Object.hasOwn(state.plans, run.planId),
          'invariant_violation',
          '已提交的计划运行缺少计划：' + id,
        )
      }
    }
    if (run.workItemId !== null) {
      const item = state.workItems[run.workItemId]
      assert(item !== undefined, 'invariant_violation', '运行引用了不存在的工作项：' + id)
      assert(item.runIds.includes(id), 'invariant_violation', '工作项未登记该运行：' + id)
    }
    if (run.state === 'reported') {
      if (run.kind === 'execute') assert(state.reports[id] !== undefined, 'invariant_violation', '已汇报的执行运行缺少报告：' + id)
      if (run.kind === 'review') assert(state.verdicts[id] !== undefined, 'invariant_violation', '已汇报的评审运行缺少结论：' + id)
      if (run.kind === 'plan') assert(typeof run.planId === 'string' && Object.hasOwn(state.plans, run.planId), 'invariant_violation', '已提交的计划运行缺少计划：' + id)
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

  const openExceptionItems = new Set()
  let openBudgetException = false
  for (const [id, exception] of Object.entries(state.exceptions)) {
    assert(exception.id === id, 'invariant_violation', '异常键与 ID 不一致：' + id)
    assert(exception.projectId === state.project.id, 'invariant_violation', '异常记录不属于当前项目：' + id)
    assert(EXCEPTION_KIND_SET.has(exception.kind), 'invariant_violation', '异常 kind 无效：' + id)
    assert(
      Array.isArray(exception.options)
      && exception.options.length === EXCEPTION_OPTIONS_BY_KIND[exception.kind].length
      && exception.options.every((option, index) => option === EXCEPTION_OPTIONS_BY_KIND[exception.kind][index]),
      'invariant_violation',
      '异常选项无效：' + id,
    )
    assert(typeof exception.reason === 'string' && exception.reason.trim().length > 0, 'invariant_violation', '异常缺少原因：' + id)
    assert(exception.runId === null || (typeof exception.runId === 'string' && exception.runId.length > 0), 'invariant_violation', '异常 runId 无效：' + id)
    if (exception.runId !== null) {
      assert(state.runs[exception.runId] !== undefined, 'invariant_violation', '异常引用了不存在的运行：' + id)
    }
    const isBudget = exception.kind === 'budget'
    if (isBudget) {
      assert(exception.workItemId === null, 'invariant_violation', '预算异常不能绑定工作项：' + id)
      assert(exception.runId === null, 'invariant_violation', '预算异常不能绑定运行：' + id)
    } else {
      assert(typeof exception.workItemId === 'string' && exception.workItemId.length > 0, 'invariant_violation', '异常缺少工作项：' + id)
      const item = state.workItems[exception.workItemId]
      assert(item !== undefined, 'invariant_violation', '异常引用了不存在的工作项：' + id)
    }
    assert(typeof exception.createdAt === 'string' && typeof exception.updatedAt === 'string', 'invariant_violation', '异常时间无效：' + id)
    if (exception.state === 'open') {
      assert(exception.decision === null && (exception.resolvedAt === null || exception.resolvedAt === undefined), 'invariant_violation', '未处理异常不能有决定：' + id)
      if (isBudget) {
        assert(!openBudgetException, 'invariant_violation', '项目存在多个未处理的预算异常。')
        openBudgetException = true
      } else {
        assert(!openExceptionItems.has(exception.workItemId), 'invariant_violation', '同一工作项存在多个未处理异常：' + exception.workItemId)
        openExceptionItems.add(exception.workItemId)
        const item = state.workItems[exception.workItemId]
        const spec = workItemExceptionSpec(state, item)
        assert(spec !== null, 'invariant_violation', '未处理异常对应的工作项不在待处理状态：' + id)
        assert(
          spec.kind === exception.kind
          && spec.runId === exception.runId
          && spec.reason === exception.reason,
          'invariant_violation',
          '未处理异常与工作项当前状态不一致：' + id,
        )
      }
    } else {
      assert(exception.state === 'resolved', 'invariant_violation', '异常状态无效：' + id)
      assert(isPlainObject(exception.decision), 'invariant_violation', '已处理异常缺少决定：' + id)
      assert(
        typeof exception.decision.actor === 'string'
        && typeof exception.decision.value === 'string'
        && (exception.decision.reason === null || typeof exception.decision.reason === 'string')
        && typeof exception.decision.at === 'string',
        'invariant_violation',
        '异常决定结构无效：' + id,
      )
      assert(typeof exception.resolvedAt === 'string', 'invariant_violation', '已处理异常缺少 resolvedAt：' + id)
    }
  }
}

export function replayProject(events) {
  const state = createEmptyState()
  applyEventsInPlace(state, events)
  return state
}
