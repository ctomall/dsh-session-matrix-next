import { CommandError } from './errors.js'

const EVENT_TITLES = Object.freeze({
  'project.created': '项目已创建',
  'project.updated': '角色目录已更新',
  'constraint.created': '约束已添加',
  'constraint.updated': '约束已更新',
  'constraint.deleted': '约束已删除',
  'constraints.replaced': '项目约束已更新',
  'project.paused': '自动推进已暂停',
  'project.resumed': '自动推进已恢复',
  'policy.updated': '调度策略已更新',
  'objective.created': '目标已创建',
  'plan.requested': '协调者开始规划',
  'plan.accepted': '计划已接受',
  'plan.rejected': '计划被拒绝',
  'seat.bound': '席位已绑定',
  'seat.rolesUpdated': '席位已更新',
  'seat.rotated': '席位已换新会话',
  'seat.unbound': '席位已解绑',
  'workItem.created': '工作项已创建',
  'workItem.dependenciesUpdated': '工作项依赖已更新',
  'workItem.ready': '工作项已就绪',
  'workItem.gateRequired': '等待人工门禁',
  'workItem.assigned': '工作项已分派',
  'workItem.claimed': '工作项已被领取',
  'workItem.gateResolved': '门禁已决定',
  'workItem.unblocked': '阻塞已解除',
  'workItem.cancelled': '工作项已取消',
  'workItem.superseded': '工作项已取代',
  'run.dispatching': '开始投递运行',
  'run.delivered': '工作单已投递',
  'budget.sampled': '预算采样',
  'run.activated': '运行已开始',
  'run.reported': '已提交汇报',
  'run.failed': '运行失败',
  'run.settled': '运行已结算',
  'run.cancelled': '运行已取消',
  'review.requested': '已请求评审',
  'review.completed': '评审已完成',
  'exception.opened': '建立异常',
  'exception.resolved': '异常已处理',
  'timer.fired': '定时器已触发',
  'timer.reconciled': '定时器已对账',
})

const CATEGORY_BY_PREFIX = [
  ['project.', 'project'],
  ['constraint.', 'project'],
  ['policy.', 'project'],
  ['objective.', 'plan'],
  ['plan.', 'plan'],
  ['seat.', 'seat'],
  ['workItem.', 'work'],
  ['run.', 'run'],
  ['review.', 'review'],
  ['exception.', 'exception'],
  ['timer.', 'timer'],
  ['budget.', 'budget'],
]

const EXCEPTION_LABELS = Object.freeze({
  gate: '人工门禁',
  blocked: '阻塞汇报',
  retry_exhausted: '重试耗尽',
  not_retryable: '不可重试失败',
  review_cycles_exhausted: '评审轮次耗尽',
  review_run_failed: '评审未完成',
  run_cancelled: '运行已取消',
  gate_rejected: '门禁被拒绝',
  dependency_cancelled: '依赖已取消',
  budget: '预算超限',
  input: '等待输入',
  sla_escalated: 'SLA 升级',
})

const TIMER_LABELS = Object.freeze({
  'run.sla': '执行超时检查',
  'review.sla': '评审超时检查',
  'run.sla.escalation': '执行 SLA 升级',
  'review.sla.escalation': '评审 SLA 升级',
  'claim.expire': '领取超时检查',
  'run.retry': '重试退避',
  'seat.recover': '席位恢复',
})

function truncate(text, max) {
  const value = typeof text === 'string' ? text : text === null || text === undefined ? '' : String(text)
  if (value.length <= max) return value
  return value.slice(0, max - 1) + '…'
}

function asText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function errorText(error, fallback) {
  if (typeof error === 'string' && error.trim().length > 0) return error.trim()
  if (error !== null && typeof error === 'object') {
    if (typeof error.message === 'string' && error.message.trim().length > 0) return error.message.trim()
    if (typeof error.code === 'string' && error.code.trim().length > 0) return error.code.trim()
  }
  return fallback
}

function categoryOf(type) {
  for (const [prefix, category] of CATEGORY_BY_PREFIX) {
    if (type.startsWith(prefix)) return category
  }
  return 'other'
}

function workItemTitle(snapshot, workItemId) {
  if (typeof workItemId !== 'string' || workItemId.length === 0) return ''
  return snapshot.workItems?.[workItemId]?.title ?? ''
}

function seatLabel(snapshot, seatId) {
  if (typeof seatId !== 'string' || seatId.length === 0) return ''
  const seat = snapshot.seats?.[seatId]
  return seat?.label ?? seatId
}

function runFor(snapshot, runId) {
  if (typeof runId !== 'string' || runId.length === 0) return null
  return snapshot.runs?.[runId] ?? null
}

function runLabel(run) {
  if (run === null) return '运行'
  return (run.kind === 'review' ? '评审' : run.kind === 'plan' ? '计划' : '执行')
    + '运行 #' + (run.attemptNo ?? '?')
}

function normalizeRunId(event) {
  const payload = event?.payload ?? {}
  for (const key of ['runId', 'reviewRunId', 'planRunId']) {
    const value = payload[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

function runIdOfEvent(snapshot, event) {
  const explicit = normalizeRunId(event)
  if (explicit !== null) return explicit
  const refId = event?.payload?.refId
  if (typeof refId === 'string' && snapshot.runs?.[refId] !== undefined) return refId
  return null
}

/**
 * Resolve the work item a timeline event belongs to without echoing raw
 * payloads. Events captured before the run projection exists still resolve
 * through payload.id / payload.workItemId.
 */
export function resolveEventWorkItemId(snapshot, event) {
  const payload = event?.payload ?? {}
  if (typeof payload.workItemId === 'string' && payload.workItemId.length > 0) return payload.workItemId
  if (typeof event?.type === 'string' && event.type.startsWith('workItem.')) {
    if (typeof payload.id === 'string' && payload.id.length > 0) return payload.id
  }
  for (const key of ['runId', 'reviewRunId']) {
    const value = payload[key]
    if (typeof value === 'string' && value.length > 0) {
      const run = snapshot.runs?.[value]
      if (typeof run?.workItemId === 'string' && run.workItemId.length > 0) return run.workItemId
    }
  }
  if (typeof payload.refId === 'string' && payload.refId.length > 0) {
    const run = snapshot.runs?.[payload.refId]
    if (typeof run?.workItemId === 'string' && run.workItemId.length > 0) return run.workItemId
  }
  return null
}

function resolveEventObjectiveId(snapshot, event) {
  const payload = event?.payload ?? {}
  if (typeof payload.objectiveId === 'string' && payload.objectiveId.length > 0) return payload.objectiveId
  if (event?.type === 'objective.created' && typeof payload.id === 'string' && payload.id.length > 0) return payload.id
  if (typeof event?.type === 'string' && event.type.startsWith('plan.')) {
    const run = runFor(snapshot, normalizeRunId(event))
    if (typeof run?.objectiveId === 'string' && run.objectiveId.length > 0) return run.objectiveId
  }
  return null
}

function summarizeEvent(snapshot, event) {
  const type = String(event?.type ?? '')
  const payload = event?.payload ?? {}
  const workItemId = resolveEventWorkItemId(snapshot, event)
  const title = workItemTitle(snapshot, workItemId)
  const payloadRun = runFor(snapshot, normalizeRunId(event))
  switch (type) {
    case 'project.created':
      return asText(payload.name) || '默认项目'
    case 'project.paused':
      return asText(payload.reason) ? '原因：' + truncate(asText(payload.reason), 120) : '由 owner 暂停'
    case 'project.resumed':
      return '自动推进恢复'
    case 'project.updated':
      return '项目角色目录已更新'
    case 'constraint.created':
    case 'constraint.updated': {
      const constraint = payload.constraint ?? {}
      const id = asText(constraint.id) || asText(payload.id)
      const kind = asText(constraint.type)
      return [id, kind ? '类型 ' + kind : ''].filter(Boolean).join(' · ') || '项目约束'
    }
    case 'constraint.deleted':
      return asText(payload.id) ? '约束 ' + asText(payload.id) : '项目约束'
    case 'constraints.replaced': {
      const count = Array.isArray(payload.constraints) ? payload.constraints.length : 0
      return '共 ' + count + ' 条约束'
    }
    case 'policy.updated':
      return '调度、评审、重试、SLA、预算或门禁策略已更新'
    case 'objective.created':
      return asText(payload.title)
    case 'plan.requested': {
      const objective = snapshot.objectives?.[payload.objectiveId]
      const seat = seatLabel(snapshot, payload.seatId)
      return [objective?.title ?? '', seat ? '协调者 ' + seat : '等待协调者']
        .filter(Boolean).join(' · ')
    }
    case 'plan.accepted': {
      const count = Array.isArray(payload.items) ? payload.items.length : 0
      return count > 0 ? '计划包含 ' + count + ' 个工作项' : '计划已通过校验'
    }
    case 'plan.rejected': {
      const issues = Array.isArray(payload.issues) ? payload.issues : []
      const first = issues[0]?.message
      return ['计划校验未通过', issues.length > 0 ? issues.length + ' 项问题' : '', asText(first) ? truncate(asText(first), 120) : '']
        .filter(Boolean).join(' · ')
    }
    case 'seat.bound':
      return [asText(payload.label), Array.isArray(payload.roles) ? '角色 ' + payload.roles.join(', ') : '']
        .filter(Boolean).join(' · ')
    case 'seat.rolesUpdated': {
      const seat = snapshot.seats?.[payload.seatId]
      const rolesValue = Array.isArray(payload.roles) ? payload.roles : seat?.roles
      const roles = Array.isArray(rolesValue) ? '角色 ' + rolesValue.join(', ') : ''
      return [seat?.label ?? asText(payload.seatId), roles].filter(Boolean).join(' · ')
    }
    case 'seat.rotated': {
      const seat = snapshot.seats?.[payload.seatId]
      return [seat?.label ?? asText(payload.seatId), '已换新会话'].filter(Boolean).join(' · ')
    }
    case 'seat.unbound': {
      const seat = snapshot.seats?.[payload.seatId]
      return [seat?.label ?? asText(payload.seatId), '已解绑'].filter(Boolean).join(' · ')
    }
    case 'workItem.created':
    case 'workItem.ready':
    case 'workItem.gateRequired':
    case 'workItem.unblocked':
    case 'workItem.superseded':
      return title
    case 'workItem.dependenciesUpdated': {
      const count = Array.isArray(payload.dependencies) ? payload.dependencies.length : 0
      return [title, '依赖 ' + count + ' 项'].filter(Boolean).join(' · ')
    }
    case 'workItem.assigned': {
      const run = runFor(snapshot, payload.runId)
      const label = seatLabel(snapshot, payload.seatId)
      return [title, label ? '分派给 ' + label : '', run === null ? '' : runLabel(run)]
        .filter(Boolean).join(' · ')
    }
    case 'workItem.claimed': {
      const run = runFor(snapshot, payload.runId)
      const label = seatLabel(snapshot, payload.seatId)
      return [title, label ? '由 ' + label + ' 领取' : '', run === null ? '' : runLabel(run)]
        .filter(Boolean).join(' · ')
    }
    case 'workItem.gateResolved': {
      const decision = payload.decision === 'reject' ? '拒绝' : payload.decision === 'approve' ? '批准' : asText(payload.decision)
      return [title, decision ? '决定：' + decision : ''].filter(Boolean).join(' · ')
    }
    case 'workItem.cancelled':
      return [title, asText(payload.reason) ? '原因：' + truncate(asText(payload.reason), 100) : '']
        .filter(Boolean).join(' · ')
    case 'run.dispatching':
    case 'run.delivered':
    case 'run.activated':
    case 'run.settled':
    case 'run.cancelled': {
      const run = runFor(snapshot, payload.runId)
      const step = {
        'run.dispatching': '开始投递',
        'run.delivered': '工作单已投递',
        'run.activated': '运行已开始',
        'run.settled': '已结算',
        'run.cancelled': '已取消',
      }[type] ?? ''
      return [title, runLabel(run), step].filter(Boolean).join(' · ')
    }
    case 'run.reported': {
      const report = payload.report ?? {}
      const status = report.status === 'blocked' ? '阻塞' : report.status === 'done' ? '完成' : asText(report.status)
      return [title, runLabel(payloadRun), status ? '汇报：' + status : '']
        .filter(Boolean).join(' · ')
    }
    case 'run.failed': {
      const message = errorText(payload.error, '')
      return [title, runLabel(payloadRun), message ? '错误：' + truncate(message, 120) : '']
        .filter(Boolean).join(' · ')
    }
    case 'review.requested':
      return [title, '评审席位 ' + seatLabel(snapshot, payload.reviewerSeatId), runLabel(runFor(snapshot, payload.reviewRunId))]
        .filter(Boolean).join(' · ')
    case 'review.completed': {
      const verdict = payload.verdict === 'pass' ? '通过' : payload.verdict === 'fail' ? '驳回' : asText(payload.verdict)
      const findings = Array.isArray(payload.findings) ? payload.findings.length : 0
      return [title, verdict ? '结论：' + verdict : '', findings > 0 ? findings + ' 条发现' : '']
        .filter(Boolean).join(' · ')
    }
    case 'exception.opened': {
      const kind = EXCEPTION_LABELS[payload.kind] ?? asText(payload.kind)
      return [title, kind, asText(payload.reason) ? truncate(asText(payload.reason), 100) : '']
        .filter(Boolean).join(' · ')
    }
    case 'exception.resolved': {
      const decision = asText(payload.value) || asText(payload.decision)
      const auto = payload.apply === false || payload.value === 'auto_resolved'
      return [title, auto ? '自动关闭' : decision ? '决定：' + decision : '', asText(payload.reason) ? truncate(asText(payload.reason), 100) : '']
        .filter(Boolean).join(' · ')
    }
    case 'timer.fired':
      return [TIMER_LABELS[payload.kind] ?? asText(payload.kind), title].filter(Boolean).join(' · ')
    case 'timer.reconciled':
      return '启动或恢复后对账定时器'
    case 'budget.sampled': {
      const count = Array.isArray(payload.samples) ? payload.samples.length : 0
      return '采样 ' + count + ' 个席位'
    }
    default:
      return ''
  }
}

/**
 * Convert one stored event into a bounded, display-safe timeline entry. Raw
 * payloads, session ids and free-form error bodies never leave the Host.
 */
export function describeTimelineEvent(snapshot, event) {
  const type = String(event?.type ?? '')
  const payload = event?.payload ?? {}
  const runId = runIdOfEvent(snapshot, event)
  return {
    seq: event?.seq ?? null,
    at: event?.at ?? null,
    type,
    category: categoryOf(type),
    actorKind: asText(event?.actor?.kind) || 'system',
    title: EVENT_TITLES[type] ?? type,
    summary: summarizeEvent(snapshot, event),
    workItemId: resolveEventWorkItemId(snapshot, event),
    objectiveId: resolveEventObjectiveId(snapshot, event),
    runId,
    exceptionKind: type.startsWith('exception.') && typeof payload.kind === 'string' ? payload.kind : null,
  }
}

function outboxCounts(items) {
  const counts = { total: 0, pending: 0, inflight: 0, done: 0, failed: 0 }
  for (const item of items) {
    if (item?.state in counts) counts[item.state] += 1
    counts.total += 1
  }
  return counts
}

function safeError(source, at, title, message) {
  return {
    source,
    at: typeof at === 'string' ? at : null,
    title,
    message: truncate(asText(message) || '未知错误', 200),
  }
}

function recentErrors(events, outbox) {
  const errors = []
  for (const effect of outbox) {
    if (effect.state !== 'failed') continue
    errors.push({
      ...safeError('outbox', effect.updatedAt ?? effect.nextAttemptAt ?? null, '投递失败', effect.lastError ?? '投递运行已终止。'),
      at: typeof effect.updatedAt === 'string' ? effect.updatedAt : null,
    })
  }
  for (const event of events) {
    if (event.type !== 'run.failed') continue
    errors.push({
      ...safeError('run', event.at ?? null, '运行失败', errorText(event.payload?.error, '运行失败')),
      at: typeof event.at === 'string' ? event.at : null,
    })
  }
  return errors
    .sort((left, right) => String(right.at ?? '').localeCompare(String(left.at ?? '')))
    .slice(0, 5)
}

function scheduleView(snapshot) {
  const project = snapshot.project ?? {}
  const seats = Object.values(snapshot.seats ?? {})
  return {
    state: project.schedule === 'paused' ? 'paused' : 'running',
    pausedAt: project.pausedAt ?? null,
    pauseReason: project.pauseReason ?? null,
    assignmentMode: ['auto', 'manual', 'claim'].includes(snapshot.policy?.assignment?.mode)
      ? snapshot.policy.assignment.mode
      : 'auto',
    quarantinedSeats: seats.filter(seat => seat.state === 'bound' && seat.quarantined === true).length,
  }
}

function timerView(timers, now) {
  const active = timers.filter(timer => timer.firedAt === null || timer.firedAt === undefined)
  const due = active
    .filter(timer => typeof timer.dueAt === 'string' && !Number.isNaN(Date.parse(timer.dueAt)))
    .sort((left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt))
  const nowMs = Date.parse(now)
  return {
    total: timers.length,
    active: active.length,
    fired: timers.length - active.length,
    nextDueAt: due[0]?.dueAt ?? null,
    nextDueKind: due[0]?.kind ?? null,
    overdue: Number.isNaN(nowMs) ? 0 : due.filter(timer => Date.parse(timer.dueAt) < nowMs).length,
  }
}

function parseLimit(limit) {
  if (limit === undefined || limit === null) return 50
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new CommandError('invalid_command', '诊断时间线的 limit 必须是 1 到 100 之间的整数。')
  }
  return limit
}

function parseItemId(itemId) {
  if (itemId === undefined || itemId === null) return null
  if (typeof itemId !== 'string') {
    throw new CommandError('invalid_command', '诊断时间线的 itemId 必须是字符串。')
  }
  const normalized = itemId.trim()
  return normalized.length === 0 ? null : normalized
}

/**
 * Build the read-only diagnostic summary and timeline. The event log is the
 * only source for the timeline; outbox and timer collections contribute
 * aggregate counts and recent errors without exposing delivery payloads.
 */
export function buildDiagnostics(aggregate, { itemId, limit, now = new Date().toISOString(), includeOptions = false } = {}) {
  const snapshot = aggregate.snapshot ?? {}
  const events = Array.isArray(aggregate.events) ? aggregate.events : []
  const outbox = Array.isArray(aggregate.outbox) ? aggregate.outbox : []
  const timers = Array.isArray(aggregate.timers) ? aggregate.timers : []
  const normalizedItemId = parseItemId(itemId)
  const maxEvents = parseLimit(limit)
  if (normalizedItemId !== null && snapshot.workItems?.[normalizedItemId] === undefined) {
    throw new CommandError('not_found', '工作项不存在：' + normalizedItemId)
  }
  const filtered = normalizedItemId === null
    ? events
    : events.filter(event => resolveEventWorkItemId(snapshot, event) === normalizedItemId)
  const timeline = filtered
    .slice(-maxEvents)
    .reverse()
    .map(event => describeTimelineEvent(snapshot, event))
  const failedEffects = outbox
    .filter(effect => effect.state === 'failed')
    .sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')))
  const oldestPending = outbox
    .filter(effect => effect.state === 'pending' || effect.state === 'inflight')
    .map(effect => effect.createdAt ?? effect.updatedAt)
    .filter(value => typeof value === 'string')
    .sort()[0] ?? null
  const workItem = normalizedItemId === null
    ? null
    : {
        id: normalizedItemId,
        title: snapshot.workItems[normalizedItemId].title,
        state: snapshot.workItems[normalizedItemId].state,
      }
  const workItemOptions = includeOptions
    ? Object.values(snapshot.workItems ?? {})
        .sort((left, right) => String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')) || String(left.id ?? '').localeCompare(String(right.id ?? '')))
        .map(item => ({ id: item.id, title: item.title, state: item.state }))
    : undefined
  const retentionSummary = aggregate.retentionSummary ?? {}
  const compactedEvents = Number.isSafeInteger(retentionSummary.compactedEvents) ? retentionSummary.compactedEvents : 0
  const baseSeq = Number.isSafeInteger(aggregate.baseSeq) ? aggregate.baseSeq : 0
  const rawRetention = snapshot.policy?.retention ?? {}
  const retentionPolicy = {
    eventMaxAgeDays: Number.isSafeInteger(rawRetention.eventMaxAgeDays) ? rawRetention.eventMaxAgeDays : 30,
    eventMaxEvents: Number.isSafeInteger(rawRetention.eventMaxEvents) ? rawRetention.eventMaxEvents : 20_000,
  }
  const lastCompaction = aggregate.compaction === null || aggregate.compaction === undefined
    ? null
    : {
        at: aggregate.compaction.at ?? null,
        baseSeq: aggregate.compaction.baseSeq ?? null,
        trigger: aggregate.compaction.trigger ?? null,
        droppedEvents: aggregate.compaction.droppedEvents ?? null,
        droppedFromSeq: aggregate.compaction.droppedFromSeq ?? null,
        droppedToSeq: aggregate.compaction.droppedToSeq ?? null,
        droppedByType: aggregate.compaction.droppedByType ?? {},
      }
  const rebuilt = aggregate.readModel === null || aggregate.readModel === undefined
    ? null
    : {
        lastRebuiltAt: aggregate.readModel.rebuiltAt ?? null,
        baseSeq: aggregate.readModel.baseSeq ?? null,
        eventsReplayed: aggregate.readModel.eventsReplayed ?? null,
        digest: aggregate.readModel.digest ?? null,
        updatedAt: aggregate.readModel.updatedAt ?? null,
      }
  return {
    revision: aggregate.commitSeq,
    lastSeq: aggregate.lastSeq,
    asOf: now,
    project: snapshot.project === null || snapshot.project === undefined
      ? null
      : { id: snapshot.project.id, name: snapshot.project.name },
    workItem,
    schedule: scheduleView(snapshot),
    outbox: {
      ...outboxCounts(outbox),
      oldestPendingAt: oldestPending,
      lastError: failedEffects.length > 0
        ? safeError('outbox', failedEffects[0].updatedAt ?? null, '投递失败', failedEffects[0].lastError ?? '投递运行已终止。')
        : null,
    },
    timers: timerView(timers, now),
    events: {
      total: events.length + compactedEvents,
      retained: events.length,
      compacted: compactedEvents,
      matching: filtered.length,
      timelineShown: timeline.length,
      oldestSeq: events[0]?.seq ?? null,
      newestSeq: events[events.length - 1]?.seq ?? null,
      retentionMode: compactedEvents > 0 || baseSeq > 0 ? 'compacted' : 'full',
      baseSeq,
      compactions: Number.isSafeInteger(retentionSummary.compactions) ? retentionSummary.compactions : 0,
      lastCompactedAt: retentionSummary.lastCompactedAt ?? null,
      compactedByType: retentionSummary.byType ?? {},
    },
    retention: {
      policy: retentionPolicy,
      baseSeq,
      compactedEvents,
      compactions: Number.isSafeInteger(retentionSummary.compactions) ? retentionSummary.compactions : 0,
      lastCompactedAt: retentionSummary.lastCompactedAt ?? null,
      prunedOperations: Number.isSafeInteger(retentionSummary.prunedOperations) ? retentionSummary.prunedOperations : 0,
      lastPrunedAt: retentionSummary.lastPrunedAt ?? null,
      lastCompaction,
    },
    operations: {
      retained: Array.isArray(aggregate.operations) ? aggregate.operations.length : 0,
      pruned: Number.isSafeInteger(retentionSummary.prunedOperations) ? retentionSummary.prunedOperations : 0,
      lastPrunedAt: retentionSummary.lastPrunedAt ?? null,
    },
    readModel: rebuilt,
    recentErrors: recentErrors(events, outbox),
    timeline,
    ...(workItemOptions === undefined ? {} : { workItemOptions }),
  }
}
