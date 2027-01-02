import { CommandError } from './errors.js'

const TERMINAL_WORK_ITEM_STATES = new Set(['done', 'cancelled', 'superseded'])
const ACTIVE_RUN_STATES = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])
const STATE_PRIORITY = {
  running: 0,
  assigned: 1,
  review: 2,
  blocked: 3,
  waiting_human: 4,
  ready: 5,
  open: 6,
}

function compareDesc(left, right) {
  const leftAt = String(left?.createdAt ?? left?.updatedAt ?? '')
  const rightAt = String(right?.createdAt ?? right?.updatedAt ?? '')
  if (leftAt !== rightAt) return leftAt < rightAt ? 1 : -1
  return String(left?.id ?? '') < String(right?.id ?? '') ? 1 : String(left?.id ?? '') > String(right?.id ?? '') ? -1 : 0
}

function shortSessionId(sessionId) {
  return '…' + String(sessionId).slice(-8)
}

function projectView(project) {
  return {
    id: project.id,
    name: project.name,
  }
}

function scheduleView(project, snapshot) {
  return {
    state: project.schedule === 'paused' ? 'paused' : 'running',
    pausedAt: project.pausedAt ?? null,
    pauseReason: project.pauseReason ?? null,
    assignmentMode: snapshot.policy?.assignment?.mode === 'manual' ? 'manual' : 'auto',
  }
}

function roleCatalogView(project) {
  const catalog = Array.isArray(project.roleCatalog) ? project.roleCatalog : []
  return catalog.map(role => ({
    id: role.id,
    capabilities: [...(Array.isArray(role.capabilities) ? role.capabilities : [])],
  }))
}

function defaultRoleId(roles) {
  const executing = roles.find(role => role.capabilities.includes('execute'))
  return (executing ?? roles[0])?.id ?? null
}

function itemRuns(snapshot, item) {
  const runIds = Array.isArray(item.runIds) ? item.runIds : []
  return runIds.map(id => snapshot.runs?.[id]).filter(Boolean)
}

function seatRunsForItem(snapshot, item, seatId) {
  return itemRuns(snapshot, item)
    .filter(run => run.seatId === seatId && run.workItemId === item.id)
    .sort(compareDesc)
}

function currentRunForSeat(snapshot, item, seatId) {
  const runs = seatRunsForItem(snapshot, item, seatId)
  const active = runs.find(run => ACTIVE_RUN_STATES.has(run.state))
  return active ?? runs[0] ?? null
}

function runView(run) {
  if (run === null) return null
  return {
    id: run.id,
    kind: run.kind,
    state: run.state,
    attemptNo: run.attemptNo,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    deliveredAt: run.deliveredAt ?? null,
    startedAt: run.startedAt ?? null,
    reportedAt: run.reportedAt ?? null,
  }
}

/**
 * A seat can only see a deadline that belongs to the thing it is waiting on:
 * a retry backoff, an execute SLA timer, or a review SLA timer. Stale timers
 * for a run that has already reported are ignored even if they have not been
 * fired yet.
 */
function deadlineView(aggregate, item) {
  const waiting = item.waitingOn ?? null
  if (waiting === null || typeof waiting !== 'object') return { deadline: null, deadlineKind: null }
  if (typeof waiting.dueAt === 'string' && waiting.dueAt.length > 0) {
    return { deadline: waiting.dueAt, deadlineKind: waiting.kind === 'retry' ? 'retry' : waiting.kind }
  }
  if (typeof waiting.refId !== 'string' || waiting.refId.length === 0) {
    return { deadline: null, deadlineKind: null }
  }
  const timers = (aggregate.timers ?? [])
    .filter(timer => (
      (timer.firedAt === null || timer.firedAt === undefined)
      && timer.refId === waiting.refId
      && (
        timer.kind === 'run.sla'
        || timer.kind === 'review.sla'
        || timer.kind === 'run.sla.escalation'
        || timer.kind === 'review.sla.escalation'
        || timer.kind === 'claim.expire'
        || timer.kind === 'run.retry'
      )
    ))
    .sort((left, right) => String(left.dueAt).localeCompare(String(right.dueAt)))
  return timers.length > 0
    ? { deadline: timers[0].dueAt, deadlineKind: timers[0].kind }
    : { deadline: null, deadlineKind: null }
}

function latestReportForItem(snapshot, item) {
  const reports = itemRuns(snapshot, item)
    .map(run => snapshot.reports?.[run.id])
    .filter(Boolean)
    .sort(compareDesc)
  if (reports.length === 0) return null
  const report = reports[0]
  return {
    runId: report.runId,
    status: report.status,
    summary: report.summary,
    createdAt: report.createdAt,
  }
}

function currentItemsForSeat(snapshot, seat) {
  return Object.values(snapshot.workItems ?? {})
    .filter(item => {
      if (TERMINAL_WORK_ITEM_STATES.has(item.state)) return false
      if (item.assigneeSeatId === seat.id || item.reviewerSeatId === seat.id) return true
      return itemRuns(snapshot, item).some(run => run.seatId === seat.id && ACTIVE_RUN_STATES.has(run.state))
    })
    .sort((left, right) => {
      const priority = (STATE_PRIORITY[left.state] ?? 99) - (STATE_PRIORITY[right.state] ?? 99)
      if (priority !== 0) return priority
      return compareDesc(left, right)
    })
}

function itemView(aggregate, snapshot, item, seat) {
  const currentRun = currentRunForSeat(snapshot, item, seat.id)
  const { deadline, deadlineKind } = deadlineView(aggregate, item)
  return {
    id: item.id,
    title: item.title,
    state: item.state,
    waitingOn: item.waitingOn ?? null,
    deadline,
    deadlineKind,
    run: runView(currentRun),
    latestReport: latestReportForItem(snapshot, item),
    updatedAt: item.updatedAt,
  }
}

/**
 * Read-only projection for the in-session "工作" view. The project itself is
 * single-project in M2, but the projection still only exposes the calling
 * session's own seat and work; unbound sessions see the join form data without
 * any other seat or event information.
 */
export function buildSessionWork(aggregate, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new CommandError('invalid_command', 'session-work 需要非空的会话 ID。')
  }
  const normalizedSessionId = sessionId.trim()
  const snapshot = aggregate.snapshot ?? {}
  const project = snapshot.project
  if (project === null || project === undefined) {
    throw new CommandError('core_unavailable', '项目尚未创建。')
  }
  const seat = Object.values(snapshot.seats ?? {})
    .find(candidate => candidate.state === 'bound' && candidate.sessionId === normalizedSessionId) ?? null
  if (seat === null) {
    const roles = roleCatalogView(project)
    return {
      bound: false,
      revision: aggregate.commitSeq,
      lastSeq: aggregate.lastSeq,
      project: projectView(project),
      roles,
      defaults: {
        roleId: defaultRoleId(roles),
        label: '会话 ' + shortSessionId(normalizedSessionId),
      },
    }
  }
  const items = currentItemsForSeat(snapshot, seat)
    .map(item => itemView(aggregate, snapshot, item, seat))
  return {
    bound: true,
    revision: aggregate.commitSeq,
    lastSeq: aggregate.lastSeq,
    project: projectView(project),
    schedule: scheduleView(project, snapshot),
    seat: {
      id: seat.id,
      label: seat.label,
      roles: [...seat.roles],
      capacity: { maxRuns: seat.capacity?.maxRuns ?? 1 },
      quarantined: seat.quarantined === true,
      quarantineUntil: seat.quarantineUntil ?? null,
    },
    items,
  }
}
