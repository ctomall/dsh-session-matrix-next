import { budgetStatus } from '../domain/model.js'

const ACTIVE_RUN_STATES = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])

export function summarizeAges(ages) {
  if (!Array.isArray(ages) || ages.length === 0) {
    return { count: 0, avgMs: null, p95Ms: null, maxMs: null }
  }
  const sorted = [...ages].sort((left, right) => left - right)
  const total = sorted.reduce((sum, value) => sum + value, 0)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return {
    count: sorted.length,
    avgMs: Math.round(total / sorted.length),
    p95Ms: sorted[Math.max(0, index)],
    maxMs: sorted[sorted.length - 1],
  }
}

function timestampMs(value) {
  if (typeof value !== 'string') return Number.NaN
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : Number.NaN
}

function ageSince(value, nowMs) {
  const at = timestampMs(value)
  if (!Number.isFinite(at)) return null
  return Math.max(0, nowMs - at)
}

/**
 * Read-only operational metrics derived from the authoritative projection and
 * bounded runtime counters. The result contains counts and durations only; it
 * never includes report bodies, Agent messages, or event payloads.
 */
export function buildMetrics(aggregate, {
  now = new Date().toISOString(),
  runtime = null,
  logs = null,
  notifications = null,
  globalRateLimit = null,
  persistence = null,
} = {}) {
  const snapshot = aggregate?.snapshot ?? {}
  const nowMs = Number.isFinite(Date.parse(now)) ? Date.parse(now) : Date.now()
  const workItems = Object.values(snapshot.workItems ?? {})
  const runs = Object.values(snapshot.runs ?? {})
  const exceptions = Object.values(snapshot.exceptions ?? {})
  const verdicts = Object.values(snapshot.verdicts ?? {})
  const outbox = Array.isArray(aggregate?.outbox) ? aggregate.outbox : []
  const timers = Array.isArray(aggregate?.timers) ? aggregate.timers : []
  const events = Array.isArray(aggregate?.events) ? aggregate.events : []
  const retentionSummary = aggregate?.retentionSummary ?? {}

  const workItemStates = {}
  let readyUnassigned = 0
  const readyAges = []
  let retryAttempts = 0
  let retryItems = 0
  let reviewCycles = 0
  for (const item of workItems) {
    const state = String(item.state)
    workItemStates[state] = (workItemStates[state] ?? 0) + 1
    if (state === 'ready' && item.waitingOn?.kind === 'assignment') {
      readyUnassigned += 1
      const age = ageSince(item.updatedAt ?? item.createdAt, nowMs)
      if (age !== null) readyAges.push(age)
    }
    if (Number.isSafeInteger(item.retryCount) && item.retryCount > 0) {
      retryAttempts += item.retryCount
      retryItems += 1
    }
    if (Number.isSafeInteger(item.reviewCycles) && item.reviewCycles > 0) {
      reviewCycles += item.reviewCycles
    }
  }

  const runStates = {}
  const runDurations = []
  let deliveredWithReceipt = 0
  let deliveredWithoutReceipt = 0
  for (const run of runs) {
    const state = String(run.state)
    runStates[state] = (runStates[state] ?? 0) + 1
    if (state === 'delivered' || state === 'active' || state === 'reported' || state === 'settled') {
      if (run.receiptSeq !== null && run.receiptSeq !== undefined) deliveredWithReceipt += 1
      else deliveredWithoutReceipt += 1
    }
    if (state === 'queued') continue
    const startedAt = timestampMs(run.startedAt ?? run.createdAt)
    if (!Number.isFinite(startedAt)) continue
    const finishedCandidate = timestampMs(run.settledAt ?? run.failedAt ?? run.cancelledAt)
    const finishedAt = Number.isFinite(finishedCandidate) ? finishedCandidate : nowMs
    runDurations.push(Math.max(0, finishedAt - startedAt))
  }

  const exceptionKinds = {}
  let openExceptions = 0
  for (const exception of exceptions) {
    const kind = String(exception.kind)
    exceptionKinds[kind] = (exceptionKinds[kind] ?? 0) + 1
    if (exception.state === 'open') openExceptions += 1
  }

  const outboxStates = { pending: 0, inflight: 0, done: 0, failed: 0 }
  let oldestPendingAt = null
  let oldestPendingAgeMs = null
  for (const effect of outbox) {
    if (Object.hasOwn(outboxStates, effect.state)) outboxStates[effect.state] += 1
    if (effect.state !== 'pending' && effect.state !== 'inflight') continue
    const createdAt = typeof effect.createdAt === 'string' ? effect.createdAt : null
    if (createdAt !== null && (oldestPendingAt === null || createdAt < oldestPendingAt)) oldestPendingAt = createdAt
  }
  if (oldestPendingAt !== null) oldestPendingAgeMs = ageSince(oldestPendingAt, nowMs)

  let activeTimers = 0
  let overdueTimers = 0
  let nextDueAt = null
  let maxOverdueMs = 0
  for (const timer of timers) {
    if (timer.firedAt !== null && timer.firedAt !== undefined) continue
    activeTimers += 1
    const due = timestampMs(timer.dueAt)
    if (!Number.isFinite(due)) continue
    if (nextDueAt === null || timer.dueAt < nextDueAt) nextDueAt = timer.dueAt
    if (due < nowMs) {
      overdueTimers += 1
      maxOverdueMs = Math.max(maxOverdueMs, nowMs - due)
    }
  }

  const failVerdicts = verdicts.filter(verdict => verdict?.verdict === 'fail').length
  const passVerdicts = verdicts.filter(verdict => verdict?.verdict === 'pass').length
  const budget = budgetStatus(snapshot)
  const compactedEvents = Number.isSafeInteger(retentionSummary.compactedEvents) ? retentionSummary.compactedEvents : 0
  const baseSeq = Number.isSafeInteger(aggregate?.baseSeq) ? aggregate.baseSeq : 0
  const projectBudgets = snapshot.policy?.budgets?.project ?? {}
  const seatBudgets = snapshot.policy?.budgets?.seat ?? {}
  const actor = runtime === null || runtime === undefined
    ? { queueDepth: 0, maxQueueDepth: 0, processed: 0, failed: 0, recent: { count: 0, avgMs: null, p95Ms: null, maxMs: null } }
    : runtime

  return {
    asOf: now,
    revision: aggregate?.commitSeq ?? 0,
    lastSeq: aggregate?.lastSeq ?? 0,
    workItems: {
      total: workItems.length,
      byState: workItemStates,
      readyUnassigned: {
        count: readyUnassigned,
        ...summarizeAges(readyAges),
      },
      retryAttempts,
      retryItems,
      reviewCycles,
    },
    runs: {
      total: runs.length,
      active: runs.filter(run => ACTIVE_RUN_STATES.has(run.state)).length,
      byState: runStates,
      duration: summarizeAges(runDurations),
      receipt: {
        deliveredWithReceipt,
        deliveredWithoutReceipt,
      },
    },
    reviews: {
      verdicts: verdicts.length,
      passed: passVerdicts,
      failed: failVerdicts,
    },
    exceptions: {
      total: exceptions.length,
      open: openExceptions,
      byKind: exceptionKinds,
    },
    outbox: {
      total: outbox.length,
      ...outboxStates,
      oldestPendingAt,
      oldestPendingAgeMs,
    },
    timers: {
      total: timers.length,
      active: activeTimers,
      overdue: overdueTimers,
      maxOverdueMs: overdueTimers > 0 ? maxOverdueMs : null,
      nextDueAt,
    },
    budget: {
      day: budget.day,
      exhausted: budget.exhausted,
      warnings: budget.warnings.length,
      violations: budget.violations.length,
      usage: {
        projectTokens: budget.usage?.project?.tokens ?? 0,
        projectWakeups: budget.usage?.project?.wakeups ?? 0,
        activeRuns: budget.activeRuns ?? 0,
        seats: budget.usage?.seats ?? {},
      },
      limits: {
        projectDailyTokens: projectBudgets.dailyTokens ?? 0,
        projectDailyWakeups: projectBudgets.dailyWakeups ?? 0,
        projectMaxConcurrentRuns: projectBudgets.maxConcurrentRuns ?? budget.maxConcurrentRuns ?? 0,
        seatDailyTokens: seatBudgets.dailyTokens ?? 0,
        seatDailyWakeups: seatBudgets.dailyWakeups ?? 0,
        contextHighWaterPercent: snapshot.policy?.budgets?.contextHighWaterPercent ?? 0,
      },
    },
    events: {
      total: events.length + compactedEvents,
      retained: events.length,
      compacted: compactedEvents,
      baseSeq,
      compactions: Number.isSafeInteger(retentionSummary.compactions) ? retentionSummary.compactions : 0,
      lastCompactedAt: retentionSummary.lastCompactedAt ?? null,
    },
    actor: {
      queueDepth: actor.queueDepth ?? 0,
      maxQueueDepth: actor.maxQueueDepth ?? 0,
      processed: actor.processed ?? 0,
      failed: actor.failed ?? 0,
      recent: actor.recent ?? { count: 0, avgMs: null, p95Ms: null, maxMs: null },
    },
    logs: logs ?? { buffered: 0, byLevel: {} },
    notifications: notifications ?? { enabled: false, configured: false, channel: null, queued: 0, delivered: 0, failed: 0, dropped: 0 },
    globalRateLimit: globalRateLimit ?? {
      enabled: false,
      windowMs: null,
      max: 0,
      used: 0,
      remaining: null,
      resetAt: null,
      allowed: 0,
      rejected: 0,
      lastRejectedAt: null,
      lastRejectedReason: null,
    },
    persistence: persistence ?? {
      project: { restored: false, loadedAt: null, lastSavedAt: null, lastError: null },
      global: null,
    },
  }
}
