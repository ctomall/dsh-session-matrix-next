import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEmptyState,
  applyEvent,
  replayProject,
  assertProjectInvariants,
  planAutoAssignments,
  planAutoPlanRuns,
  planAutomaticSessionRotations,
  planAutoReviews,
  planAutoSeatCreation,
  planDependencyUnlocks,
  planExecutionGates,
  budgetStatus,
  workItemRequiresCompletionGate,
  constraintGuardReason,
  constraintAppliesToWorkItem,
  inferTaskType,
  effectiveTaskType,
  assignmentPolicyOf,
  sessionPolicyOf,
  PLAN_LIMITS,
  DomainError,
} from '../host/domain/index.js'

const PROJECT_ID = 'project_1'

class Harness {
  constructor() {
    this.state = createEmptyState()
    this.events = []
    this.nextId = 1
    this.apply('project.created', { id: PROJECT_ID, name: 'Test project', rootPath: '/tmp/test' })
    this.apply('objective.created', {
      id: 'objective_1',
      title: 'Test objective',
      brief: '',
      risk: 'low',
      createdBy: 'owner',
    })
    this.apply('seat.bound', {
      seatId: 'seat_exec',
      sessionId: 'session_exec',
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    })
    this.apply('seat.bound', {
      seatId: 'seat_reviewer',
      sessionId: 'session_reviewer',
      label: 'Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 1 },
    })
  }

  event(type, payload, overrides = {}) {
    const seq = overrides.seq ?? this.state.lastSeq + 1
    return {
      id: 'event_' + this.nextId++,
      projectId: overrides.projectId ?? PROJECT_ID,
      seq,
      type,
      payload,
      actor: overrides.actor ?? { kind: 'owner', id: 'owner' },
      at: overrides.at ?? new Date(Date.UTC(2026, 0, 1) + seq * 1000).toISOString(),
    }
  }

  apply(type, payload, overrides = {}) {
    const event = this.event(type, payload, overrides)
    this.state = applyEvent(this.state, event)
    this.events.push(event)
    return event
  }
}

function throwsCode(fn, code) {
  assert.throws(fn, error => error instanceof DomainError && error.code === code)
}

function addItem(h, id, overrides = {}) {
  h.apply('workItem.created', {
    id,
    objectiveId: 'objective_1',
    title: 'Item ' + id,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: null,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
    parentId: null,
    ...overrides,
  })
  return id
}

function executeToReportDone(h, itemId, runId, {
  summary = 'implemented',
  artifacts = [{ path: 'evidence.txt' }],
  checks = [{ name: 'acceptance', status: 'pass' }],
} = {}) {
  h.apply('workItem.assigned', { id: itemId, runId, seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId })
  h.apply('run.delivered', { runId })
  h.apply('run.activated', { runId })
  h.apply('run.reported', {
    runId,
    report: { status: 'done', summary, artifacts, checks, idempotencyKey: 'report:' + runId },
  })
  h.apply('run.settled', { runId })
}

function reviewToVerdict(h, itemId, reviewRunId, verdict, { reviewerSeatId = 'seat_reviewer', findings = [], severity = null } = {}) {
  h.apply('review.requested', { workItemId: itemId, reviewRunId, reviewerSeatId })
  h.apply('run.dispatching', { runId: reviewRunId })
  h.apply('run.delivered', { runId: reviewRunId })
  h.apply('run.activated', { runId: reviewRunId })
  h.apply('review.completed', {
    workItemId: itemId,
    reviewRunId,
    verdict,
    findings,
    severity,
    idempotencyKey: 'verdict:' + reviewRunId,
  })
  h.apply('run.settled', { runId: reviewRunId })
}

function finishAcceptedItem(h, itemId, runId, reviewRunId) {
  executeToReportDone(h, itemId, runId)
  reviewToVerdict(h, itemId, reviewRunId, 'pass')
}

test('work item lifecycle: execute, report, independent review, done', () => {
  const h = new Harness()
  addItem(h, 'item_1', { requiredRole: 'backend' })
  let item = h.state.workItems.item_1
  assert.equal(item.state, 'ready')
  assert.deepEqual(item.waitingOn, { kind: 'assignment' })

  h.apply('workItem.assigned', { id: 'item_1', runId: 'run_1', seatId: 'seat_exec' })
  item = h.state.workItems.item_1
  assert.equal(item.state, 'assigned')
  assert.deepEqual(item.waitingOn, { kind: 'run', refId: 'run_1' })
  assert.equal(h.state.runs.run_1.state, 'queued')

  h.apply('run.dispatching', { runId: 'run_1' })
  assert.equal(h.state.runs.run_1.state, 'dispatching')
  h.apply('run.delivered', { runId: 'run_1' })
  assert.equal(h.state.runs.run_1.state, 'delivered')
  h.apply('run.activated', { runId: 'run_1' })
  item = h.state.workItems.item_1
  assert.equal(item.state, 'running')
  assert.equal(h.state.runs.run_1.state, 'active')

  h.apply('run.reported', {
    runId: 'run_1',
    report: {
      status: 'done',
      summary: 'implemented',
      artifacts: [{ path: 'src/a.js' }],
      checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
      idempotencyKey: 'report_1',
    },
  })
  item = h.state.workItems.item_1
  assert.equal(item.state, 'review')
  assert.deepEqual(item.waitingOn, { kind: 'review', reason: 'report_done' })
  assert.equal(h.state.runs.run_1.state, 'reported')
  assert.equal(h.state.reports.run_1.status, 'done')
  assert.deepEqual(h.state.reports.run_1.artifacts, [{ path: 'src/a.js', description: '' }])
  assert.deepEqual(h.state.reports.run_1.checks, [{ name: 'tests', status: 'pass', detail: 'pnpm test' }])

  h.apply('run.settled', { runId: 'run_1' })
  h.apply('review.requested', {
    workItemId: 'item_1',
    reviewRunId: 'review_1',
    reviewerSeatId: 'seat_reviewer',
  })
  item = h.state.workItems.item_1
  assert.equal(item.waitingOn.kind, 'review')
  assert.equal(item.waitingOn.refId, 'review_1')
  assert.equal(item.reviewerSeatId, 'seat_reviewer')

  h.apply('run.dispatching', { runId: 'review_1' })
  h.apply('run.delivered', { runId: 'review_1' })
  h.apply('run.activated', { runId: 'review_1' })
  h.apply('review.completed', {
    workItemId: 'item_1',
    reviewRunId: 'review_1',
    verdict: 'pass',
    findings: [],
    severity: null,
    idempotencyKey: 'verdict_1',
  })
  item = h.state.workItems.item_1
  assert.equal(item.state, 'done')
  assert.equal(item.waitingOn, null)
  assert.equal(item.reviewCycles, 1)
  assert.equal(h.state.verdicts.review_1.verdict, 'pass')

  h.apply('run.settled', { runId: 'review_1' })
  assert.equal(h.state.runs.review_1.state, 'settled')
  assert.deepEqual(replayProject(h.events), h.state)

  throwsCode(
    () => applyEvent(h.state, h.event('workItem.cancelled', { id: 'item_1' })),
    'invalid_transition',
  )
})

test('completed reports require artifacts and checks with validated structure', () => {
  const h = new Harness()
  addItem(h, 'item_1')
  h.apply('workItem.assigned', { id: 'item_1', runId: 'run_1', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_1' })
  h.apply('run.delivered', { runId: 'run_1' })
  h.apply('run.activated', { runId: 'run_1' })
  const before = h.state
  const report = (overrides = {}) => ({
    status: 'done',
    summary: 'implemented',
    artifacts: [{ path: 'src/a.js' }],
    checks: [{ name: 'tests', status: 'pass' }],
    idempotencyKey: 'report_1',
    ...overrides,
  })
  const applyReport = overrides => h.apply('run.reported', { runId: 'run_1', report: report(overrides) })

  throwsCode(
    () => applyReport({ artifacts: [] }),
    'report_artifacts_required',
  )
  throwsCode(
    () => applyReport({ checks: [] }),
    'report_checks_required',
  )
  throwsCode(
    () => applyReport({ artifacts: [{ path: '/absolute/report.md' }] }),
    'invalid_report_artifact',
  )
  throwsCode(
    () => applyReport({ artifacts: [{ path: '../outside/report.md' }] }),
    'invalid_report_artifact',
  )
  throwsCode(
    () => applyReport({ artifacts: [{ path: 'src/a.js', description: 42 }] }),
    'invalid_report_artifact',
  )
  throwsCode(
    () => applyReport({ artifacts: [{ path: 'src/a.js' }, { path: 'src/a.js' }] }),
    'duplicate_report_artifact',
  )
  throwsCode(
    () => applyReport({ checks: [{ name: 'tests', status: 'unknown' }] }),
    'invalid_report_check',
  )
  throwsCode(
    () => applyReport({ checks: [{ name: 'tests', status: 'pass' }, { name: 'tests', status: 'pass' }] }),
    'duplicate_report_check',
  )
  throwsCode(
    () => applyReport({ status: 'blocked', blockedReason: '' }),
    'report_blocked_reason_required',
  )
  throwsCode(
    () => applyReport({ extra: 'not allowed' }),
    'invalid_payload',
  )

  assert.equal(h.state.lastSeq, before.lastSeq)
  assert.equal(h.state.reports.run_1, undefined)
  assert.equal(h.state.workItems.item_1.state, 'running')
  assert.equal(h.state.runs.run_1.state, 'active')

  applyReport({
    artifacts: [{ path: 'src/a.js', description: 'implementation' }],
    checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
  })
  assert.equal(h.state.runs.run_1.state, 'reported')
  assert.equal(h.state.workItems.item_1.state, 'review')
  assert.deepEqual(h.state.reports.run_1.artifacts, [
    { path: 'src/a.js', description: 'implementation' },
  ])
  assert.deepEqual(h.state.reports.run_1.checks, [
    { name: 'tests', status: 'pass', detail: 'pnpm test' },
  ])
})

test('duplicate event and duplicate report are idempotent', () => {
  const h = new Harness()
  addItem(h, 'item_1')
  h.apply('workItem.assigned', { id: 'item_1', runId: 'run_1', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_1' })
  h.apply('run.delivered', { runId: 'run_1' })
  h.apply('run.activated', { runId: 'run_1' })

  const reportEvent = h.apply('run.reported', {
    runId: 'run_1',
    report: {
      status: 'done',
      summary: 'done',
      artifacts: [{ path: 'evidence.txt' }],
      checks: [{ name: 'acceptance', status: 'pass' }],
      idempotencyKey: 'report_1',
    },
  })
  const afterReport = h.state
  assert.equal(applyEvent(afterReport, reportEvent), afterReport)

  const duplicateReport = h.event('run.reported', {
    runId: 'run_1',
    report: {
      status: 'done',
      summary: 'done',
      artifacts: [{ path: 'evidence.txt' }],
      checks: [{ name: 'acceptance', status: 'pass' }],
      idempotencyKey: 'report_1',
    },
  })
  const afterDuplicate = applyEvent(afterReport, duplicateReport)
  assert.equal(afterDuplicate.lastSeq, afterReport.lastSeq + 1)
  assert.equal(afterDuplicate.runs.run_1.state, 'reported')
  assert.equal(afterDuplicate.workItems.item_1.state, 'review')
  assert.deepEqual(afterDuplicate.reports.run_1, afterReport.reports.run_1)

  h.state = afterDuplicate
  throwsCode(
    () => applyEvent(h.state, h.event('run.reported', {
      runId: 'run_1',
      report: {
        status: 'done',
        summary: 'changed',
        artifacts: [{ path: 'evidence.txt' }],
        checks: [{ name: 'acceptance', status: 'pass' }],
        idempotencyKey: 'another_key',
      },
    })),
    'invalid_transition',
  )
})

test('dependencies gate readiness and later unlock dependents', () => {
  const h = new Harness()
  addItem(h, 'item_a')
  addItem(h, 'item_b', { dependencies: ['item_a'] })
  let item = h.state.workItems.item_b
  assert.equal(item.state, 'open')
  assert.equal(item.waitingOn.kind, 'dependency')

  throwsCode(
    () => applyEvent(h.state, h.event('workItem.ready', { id: 'item_b' })),
    'dependencies_unmet',
  )

  finishAcceptedItem(h, 'item_a', 'run_a', 'review_a')
  assert.equal(h.state.workItems.item_a.state, 'done')

  h.apply('workItem.ready', { id: 'item_b' })
  item = h.state.workItems.item_b
  assert.equal(item.state, 'ready')
  assert.equal(item.waitingOn.kind, 'assignment')

  addItem(h, 'item_c', { dependencies: ['item_a'] })
  assert.equal(h.state.workItems.item_c.state, 'ready')
})

test('owner dependency edits recompute readiness, reject cycles and only apply to unstarted items', () => {
  const h = new Harness()
  addItem(h, 'item_a')
  addItem(h, 'item_c')
  addItem(h, 'item_b', { dependencies: ['item_a'] })
  addItem(h, 'item_gate', { requiresApproval: true })

  assert.equal(h.state.workItems.item_b.state, 'open')
  assert.equal(h.state.workItems.item_gate.state, 'waiting_human')
  assert.equal(h.state.workItems.item_gate.waitingOn.kind, 'gate')
  const versionBefore = h.state.workItems.item_b.version

  h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: ['item_c'] })
  assert.deepEqual(h.state.workItems.item_b.dependencies, ['item_c'])
  assert.equal(h.state.workItems.item_b.state, 'open')
  assert.equal(h.state.workItems.item_b.waitingOn.kind, 'dependency')
  assert.equal(h.state.workItems.item_b.version, versionBefore + 1)

  h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: [] })
  assert.equal(h.state.workItems.item_b.state, 'ready')
  assert.equal(h.state.workItems.item_b.waitingOn.kind, 'assignment')
  assert.equal(h.state.workItems.item_b.assigneeSeatId, null)

  h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: ['item_a'] })
  assert.equal(h.state.workItems.item_b.state, 'open')

  h.apply('workItem.dependenciesUpdated', { id: 'item_gate', dependencies: ['item_a'] })
  assert.equal(h.state.workItems.item_gate.state, 'open')
  assert.equal(h.state.workItems.item_gate.waitingOn.kind, 'dependency')
  h.apply('workItem.dependenciesUpdated', { id: 'item_gate', dependencies: [] })
  assert.equal(h.state.workItems.item_gate.state, 'waiting_human')
  assert.deepEqual(h.state.workItems.item_gate.waitingOn, { kind: 'gate', reason: 'execution' })

  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: ['item_b'] }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: ['item_a', 'item_a'] }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', { id: 'item_b', dependencies: ['missing'] }),
    'not_found',
  )

  addItem(h, 'item_cycle_a')
  addItem(h, 'item_cycle_b', { dependencies: ['item_cycle_a'] })
  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', {
      id: 'item_cycle_a',
      dependencies: ['item_cycle_b'],
    }),
    'dependency_cycle',
  )
  assert.equal(h.state.workItems.item_cycle_a.dependencies.length, 0)

  addItem(h, 'item_assigned')
  h.apply('workItem.assigned', { id: 'item_assigned', runId: 'run_assigned', seatId: 'seat_exec' })
  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', { id: 'item_assigned', dependencies: ['item_a'] }),
    'invalid_transition',
  )

  addItem(h, 'item_terminal')
  h.apply('workItem.cancelled', { id: 'item_terminal', reason: 'test' })
  throwsCode(
    () => h.apply('workItem.dependenciesUpdated', { id: 'item_terminal', dependencies: [] }),
    'invalid_transition',
  )
})

test('dependency unlock planning follows all prerequisites and later unlock levels', () => {
  const h = new Harness()
  addItem(h, 'dep_a')
  addItem(h, 'other')
  addItem(h, 'child_a', { dependencies: ['dep_a'] })
  addItem(h, 'child_ab', { dependencies: ['dep_a', 'child_a'] })
  addItem(h, 'child_ad', { dependencies: ['dep_a', 'other'] })

  assert.deepEqual(planDependencyUnlocks(h.state), [])
  finishAcceptedItem(h, 'dep_a', 'run_dep_a', 'review_dep_a')
  assert.deepEqual(planDependencyUnlocks(h.state), ['child_a'])

  h.apply('workItem.ready', { id: 'child_a' })
  finishAcceptedItem(h, 'child_a', 'run_child_a', 'review_child_a')
  assert.deepEqual(planDependencyUnlocks(h.state), ['child_ab'])

  finishAcceptedItem(h, 'other', 'run_other', 'review_other')
  assert.deepEqual(planDependencyUnlocks(h.state), ['child_ab', 'child_ad'])
})

test('dependency unlock planning honors execution approval and cancelled prerequisites', () => {
  const h = new Harness()
  addItem(h, 'dep')
  addItem(h, 'gated', { dependencies: ['dep'], requiresApproval: true })
  addItem(h, 'cancelled_dep')
  addItem(h, 'blocked_child', { dependencies: ['cancelled_dep'] })
  h.apply('workItem.cancelled', { id: 'cancelled_dep', reason: 'no longer needed' })

  finishAcceptedItem(h, 'dep', 'run_dep', 'review_dep')
  assert.deepEqual(planDependencyUnlocks(h.state), ['gated'])
  h.apply('workItem.ready', { id: 'gated' })
  assert.equal(h.state.workItems.gated.state, 'waiting_human')
  assert.deepEqual(h.state.workItems.gated.waitingOn, { kind: 'gate', reason: 'execution' })
  assert.deepEqual(planDependencyUnlocks(h.state), [])
  assert.equal(h.state.workItems.blocked_child.state, 'open')
  assert.equal(h.state.workItems.blocked_child.waitingOn.kind, 'dependency')
})

test('assignment enforces roles and review enforces independence', () => {
  const h = new Harness()
  addItem(h, 'item_role', { requiredRole: 'backend' })
  throwsCode(
    () => applyEvent(h.state, h.event('workItem.assigned', {
      id: 'item_role',
      runId: 'run_bad',
      seatId: 'seat_reviewer',
    })),
    'role_mismatch',
  )

  h.apply('workItem.assigned', { id: 'item_role', runId: 'run_1', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_1' })
  h.apply('run.delivered', { runId: 'run_1' })
  h.apply('run.activated', { runId: 'run_1' })
  h.apply('run.reported', {
    runId: 'run_1',
    report: {
      status: 'done',
      summary: 'done',
      artifacts: [{ path: 'src/b.js' }],
      checks: [{ name: 'build', status: 'pass' }],
      idempotencyKey: 'report_1',
    },
  })
  h.apply('run.settled', { runId: 'run_1' })

  throwsCode(
    () => applyEvent(h.state, h.event('review.requested', {
      workItemId: 'item_role',
      reviewRunId: 'review_bad',
      reviewerSeatId: 'seat_exec',
    })),
    'reviewer_not_independent',
  )

  h.apply('review.requested', {
    workItemId: 'item_role',
    reviewRunId: 'review_1',
    reviewerSeatId: 'seat_reviewer',
  })
  assert.equal(h.state.workItems.item_role.reviewerSeatId, 'seat_reviewer')
})

test('execution failures wait for a durable retry backoff and then escalate', () => {
  const h = new Harness()
  addItem(h, 'item_retry')

  const attempt = (runId, activate) => {
    h.apply('workItem.assigned', { id: 'item_retry', runId, seatId: 'seat_exec' })
    h.apply('run.dispatching', { runId })
    h.apply('run.delivered', { runId })
    if (activate) h.apply('run.activated', { runId })
    return h.apply('run.failed', { runId, error: 'boom', retryable: true })
  }

  const first = attempt('run_retry_1', false)
  assert.equal(h.state.workItems.item_retry.state, 'ready')
  assert.equal(h.state.workItems.item_retry.waitingOn.kind, 'retry')
  assert.equal(h.state.workItems.item_retry.waitingOn.refId, 'run_retry_1')
  assert.equal(
    h.state.workItems.item_retry.waitingOn.dueAt,
    new Date(Date.parse(first.at) + 30_000).toISOString(),
  )
  assert.equal(h.state.workItems.item_retry.retryCount, 1)
  assert.equal(h.state.runs.run_retry_1.state, 'failed')
  assert.equal(h.state.runs.run_retry_1.attemptNo, 1)
  h.apply('timer.fired', {
    timerId: 'timer_run_retry_run_retry_1',
    kind: 'run.retry',
    refId: 'run_retry_1',
  })
  assert.equal(h.state.workItems.item_retry.state, 'ready')
  assert.deepEqual(h.state.workItems.item_retry.waitingOn, { kind: 'assignment', reason: 'retry_due' })

  attempt('run_retry_2', false)
  assert.equal(h.state.workItems.item_retry.state, 'ready')
  assert.equal(h.state.workItems.item_retry.waitingOn.kind, 'retry')
  assert.equal(h.state.workItems.item_retry.retryCount, 2)
  h.apply('timer.fired', {
    timerId: 'timer_run_retry_run_retry_2',
    kind: 'run.retry',
    refId: 'run_retry_2',
  })

  attempt('run_retry_3', true)
  assert.equal(h.state.workItems.item_retry.state, 'waiting_human')
  assert.equal(h.state.workItems.item_retry.waitingOn.kind, 'input')
  assert.equal(h.state.workItems.item_retry.waitingOn.reason, 'retry_exhausted')
  assert.equal(h.state.workItems.item_retry.retryCount, 2)
  assert.equal(h.state.runs.run_retry_3.attemptNo, 3)
  assert.equal(h.state.runs.run_retry_3.state, 'failed')
})

test('failed reviews rework until max cycles and then wait for the owner', () => {
  const h = new Harness()
  addItem(h, 'item_cycle')

  executeToReportDone(h, 'item_cycle', 'run_c1')
  reviewToVerdict(h, 'item_cycle', 'review_c1', 'fail')
  let item = h.state.workItems.item_cycle
  assert.equal(item.state, 'ready')
  assert.equal(item.reviewCycles, 1)
  assert.equal(item.waitingOn.kind, 'assignment')
  assert.equal(item.waitingOn.reason, 'rework')

  executeToReportDone(h, 'item_cycle', 'run_c2')
  reviewToVerdict(h, 'item_cycle', 'review_c2', 'fail')
  item = h.state.workItems.item_cycle
  assert.equal(item.state, 'waiting_human')
  assert.equal(item.reviewCycles, 2)
  assert.equal(item.waitingOn.kind, 'input')
  assert.equal(item.waitingOn.reason, 'review_cycles_exhausted')
})

test('approval gates block before execution and before completion', () => {
  const h = new Harness()
  addItem(h, 'item_gate_reject', { requiresApproval: true })
  let item = h.state.workItems.item_gate_reject
  assert.equal(item.state, 'waiting_human')
  assert.equal(item.waitingOn.kind, 'gate')
  assert.equal(item.waitingOn.reason, 'execution')

  h.apply('workItem.gateResolved', { id: 'item_gate_reject', decision: 'reject' })
  item = h.state.workItems.item_gate_reject
  assert.equal(item.state, 'waiting_human')
  assert.equal(item.waitingOn.kind, 'input')
  assert.equal(item.waitingOn.reason, 'gate_rejected')

  addItem(h, 'item_gate_approve', { requiresApproval: true })
  h.apply('workItem.gateResolved', { id: 'item_gate_approve', decision: 'approve' })
  assert.equal(h.state.workItems.item_gate_approve.state, 'ready')
  finishAcceptedItem(h, 'item_gate_approve', 'run_gate', 'review_gate')

  item = h.state.workItems.item_gate_approve
  assert.equal(item.state, 'waiting_human')
  assert.equal(item.waitingOn.kind, 'gate')
  assert.equal(item.waitingOn.reason, 'completion')

  h.apply('workItem.gateResolved', { id: 'item_gate_approve', decision: 'approve' })
  item = h.state.workItems.item_gate_approve
  assert.equal(item.state, 'done')
  assert.equal(item.waitingOn, null)
})

test('blocked reports wait for input and can be resumed', () => {
  const h = new Harness()
  addItem(h, 'item_block')
  h.apply('workItem.assigned', { id: 'item_block', runId: 'run_block', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_block' })
  h.apply('run.delivered', { runId: 'run_block' })
  h.apply('run.activated', { runId: 'run_block' })
  h.apply('run.reported', {
    runId: 'run_block',
    report: {
      status: 'blocked',
      summary: 'need input',
      artifacts: [],
      blockedReason: 'missing data',
      idempotencyKey: 'report_block',
    },
  })

  let item = h.state.workItems.item_block
  assert.equal(item.state, 'blocked')
  assert.equal(item.waitingOn.kind, 'input')
  assert.equal(item.waitingOn.reason, 'missing data')
  assert.equal(item.waitingOn.refId, 'run_block')
  assert.equal(h.state.reports.run_block.status, 'blocked')

  h.apply('run.settled', { runId: 'run_block' })
  h.apply('workItem.unblocked', { id: 'item_block' })
  item = h.state.workItems.item_block
  assert.equal(item.state, 'ready')
  assert.equal(item.waitingOn.kind, 'assignment')
  assert.equal(item.waitingOn.reason, 'unblocked')

  h.apply('workItem.assigned', { id: 'item_block', runId: 'run_block_2', seatId: 'seat_exec' })
  assert.equal(h.state.workItems.item_block.state, 'assigned')
})

test('cancellation stops active runs and terminal states are immutable', () => {
  const h = new Harness()
  addItem(h, 'item_cancel')
  h.apply('workItem.assigned', { id: 'item_cancel', runId: 'run_cancel', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_cancel' })
  h.apply('run.delivered', { runId: 'run_cancel' })
  h.apply('run.activated', { runId: 'run_cancel' })
  h.apply('workItem.cancelled', { id: 'item_cancel', reason: 'stop' })

  const item = h.state.workItems.item_cancel
  assert.equal(item.state, 'cancelled')
  assert.equal(item.waitingOn, null)
  assert.equal(h.state.runs.run_cancel.state, 'cancelled')
  throwsCode(
    () => applyEvent(h.state, h.event('workItem.cancelled', { id: 'item_cancel' })),
    'invalid_transition',
  )

  addItem(h, 'item_invalid')
  h.apply('workItem.assigned', { id: 'item_invalid', runId: 'run_invalid', seatId: 'seat_exec' })
  throwsCode(
    () => applyEvent(h.state, h.event('run.delivered', { runId: 'run_invalid' })),
    'invalid_transition',
  )
})

test('events reject wrong projects, sequence gaps, unknown types and duplicate seats', () => {
  const first = {
    id: 'event_first',
    projectId: PROJECT_ID,
    seq: 1,
    type: 'objective.created',
    payload: { id: 'objective_x', title: 'x' },
    at: '2026-01-01T00:00:00.000Z',
  }
  throwsCode(() => applyEvent(createEmptyState(), first), 'project_not_created')

  const h = new Harness()
  throwsCode(
    () => applyEvent(h.state, h.event('objective.created', { id: 'objective_gap', title: 'gap' }, { seq: h.state.lastSeq + 2 })),
    'sequence_gap',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('objective.created', { id: 'objective_wrong', title: 'wrong' }, { projectId: 'project_other' })),
    'wrong_project',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('not.a.real.event', {})),
    'unknown_event',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('seat.bound', {
      seatId: 'seat_duplicate_session',
      sessionId: 'session_exec',
      roles: ['qa'],
    })),
    'seat_conflict',
  )
})

test('projection invariants reject terminal items with waitingOn', () => {
  const h = new Harness()
  addItem(h, 'item_inv')
  finishAcceptedItem(h, 'item_inv', 'run_inv', 'review_inv')
  assert.equal(h.state.workItems.item_inv.state, 'done')

  const bad = structuredClone(h.state)
  bad.workItems.item_inv.waitingOn = { kind: 'assignment' }
  throwsCode(() => assertProjectInvariants(bad), 'invariant_violation')

  const badRunning = structuredClone(h.state)
  badRunning.workItems.item_inv.state = 'running'
  badRunning.workItems.item_inv.waitingOn = null
  throwsCode(() => assertProjectInvariants(badRunning), 'invariant_violation')
})

function planItem(key, overrides = {}) {
  return {
    key,
    workItemId: 'wi_' + key,
    title: 'Work ' + key,
    brief: '',
    acceptanceCriteria: ['done'],
    requiredRole: null,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    ...overrides,
  }
}

function invalidPlanIssues(h, payload) {
  const before = structuredClone(h.state)
  let issues
  try {
    applyEvent(h.state, h.event('plan.accepted', payload))
    assert.fail('expected invalid_plan')
  } catch (error) {
    assert.ok(error instanceof DomainError)
    assert.equal(error.code, 'invalid_plan')
    issues = error.details.issues
    assert.ok(Array.isArray(issues) && issues.length > 0)
  }
  assert.deepEqual(h.state, before)
  return issues
}

function expectPlanIssue(issues, code, path) {
  assert.ok(
    issues.some(issue => issue.code === code && (path === undefined || issue.path === path)),
    'missing issue ' + code + ' at ' + path + ': ' + JSON.stringify(issues),
  )
}

test('accepted plans create mapped work items, dependencies, readiness and replay', () => {
  const h = new Harness()
  addItem(h, 'item_done', { requiredRole: 'backend' })
  finishAcceptedItem(h, 'item_done', 'run_done', 'review_done')
  addItem(h, 'item_open')

  h.apply('plan.accepted', {
    planId: 'plan_1',
    objectiveId: 'objective_1',
    items: [
      planItem('api', { dependencies: ['item_done'], requiredRole: 'backend', taskType: 'deploy' }),
      planItem('ui', { dependencies: ['api'] }),
      planItem('audit', { dependencies: ['item_open'] }),
      planItem('docs', { requiredRole: 'qa', risk: 'high' }),
    ],
  })

  const state = h.state
  assert.deepEqual(state.plans.plan_1, {
    id: 'plan_1',
    projectId: PROJECT_ID,
    objectiveId: 'objective_1',
    state: 'accepted',
    items: [
      { key: 'api', workItemId: 'wi_api' },
      { key: 'ui', workItemId: 'wi_ui' },
      { key: 'audit', workItemId: 'wi_audit' },
      { key: 'docs', workItemId: 'wi_docs' },
    ],
    createdAt: h.events.at(-1).at,
  })
  assert.deepEqual(state.workItems.wi_api.dependencies, ['item_done'])
  assert.deepEqual(state.workItems.wi_api.waitingOn, { kind: 'assignment' })
  assert.equal(state.workItems.wi_api.state, 'ready')
  assert.deepEqual(state.workItems.wi_api.acceptanceCriteria, ['done'])
  assert.equal(state.workItems.wi_api.requiredRole, 'backend')
  assert.equal(state.workItems.wi_api.taskType, 'deploy')
  assert.equal(state.workItems.wi_ui.taskType, null)
  assert.deepEqual(state.workItems.wi_ui.dependencies, ['wi_api'])
  assert.deepEqual(state.workItems.wi_ui.waitingOn, { kind: 'dependency' })
  assert.equal(state.workItems.wi_ui.state, 'open')
  assert.equal(state.workItems.wi_audit.state, 'open')
  assert.equal(state.workItems.wi_docs.state, 'waiting_human')
  assert.deepEqual(state.workItems.wi_docs.waitingOn, { kind: 'gate', reason: 'execution' })
  assert.equal(state.workItems.wi_docs.risk, 'high')
  for (const id of ['wi_api', 'wi_ui', 'wi_audit', 'wi_docs']) {
    const item = state.workItems[id]
    assert.equal(item.projectId, PROJECT_ID)
    assert.equal(item.objectiveId, 'objective_1')
    assert.equal(item.parentId, null)
    assert.equal(item.createdAt, h.events.at(-1).at)
    assert.equal(item.version, 1)
  }
  assert.deepEqual(replayProject(h.events), state)
  assertProjectInvariants(state)

  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_1',
    objectiveId: 'objective_1',
    items: [planItem('extra')],
  }), 'duplicate_plan', 'planId')
})

test('invalid plans report structural, field, identity and approval issues without changing state', () => {
  const h = new Harness()
  addItem(h, 'existing_item')

  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_empty',
    objectiveId: 'objective_1',
    items: [],
  }), 'empty_items', 'items')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_not_array',
    objectiveId: 'objective_1',
    items: {},
  }), 'invalid_type', 'items')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_too_many',
    objectiveId: 'objective_1',
    items: Array.from({ length: PLAN_LIMITS.maxItems + 1 }, (_, index) => planItem('k' + index)),
  }), 'too_many_items', 'items')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_extra',
    objectiveId: 'objective_1',
    items: [planItem('a')],
    extra: true,
  }), 'unknown_field', 'extra')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: '__proto__',
    objectiveId: 'objective_1',
    items: [planItem('a')],
  }), 'reserved_key', 'planId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_item_extra',
    objectiveId: 'objective_1',
    items: [planItem('a', { id: 'client-supplied' })],
  }), 'unknown_field', 'items[0].id')
  expectPlanIssue(invalidPlanIssues(h, {
    objectiveId: 'objective_1',
    items: [planItem('a')],
  }), 'required_field', 'planId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_no_objective',
    items: [planItem('a')],
  }), 'required_field', 'objectiveId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_item_type',
    objectiveId: 'objective_1',
    items: ['not-an-object'],
  }), 'invalid_type', 'items[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_reserved_key',
    objectiveId: 'objective_1',
    items: [planItem('__proto__')],
  }), 'reserved_key', 'items[0].key')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_reserved_id',
    objectiveId: 'objective_1',
    items: [planItem('a', { workItemId: 'constructor' })],
  }), 'reserved_key', 'items[0].workItemId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_objective',
    objectiveId: 'objective_missing',
    items: [planItem('a')],
  }), 'objective_not_found', 'objectiveId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_no_key',
    objectiveId: 'objective_1',
    items: [planItem('a', { key: '' })],
  }), 'required_field', 'items[0].key')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_no_title',
    objectiveId: 'objective_1',
    items: [planItem('a', { title: '  ' })],
  }), 'required_field', 'items[0].title')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_no_acceptance',
    objectiveId: 'objective_1',
    items: [planItem('a', { acceptanceCriteria: [] })],
  }), 'empty_acceptance_criteria', 'items[0].acceptanceCriteria')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_duplicate_key',
    objectiveId: 'objective_1',
    items: [planItem('a'), planItem('a', { workItemId: 'wi_second' })],
  }), 'duplicate_key', 'items[1].key')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_duplicate_id',
    objectiveId: 'objective_1',
    items: [planItem('a', { workItemId: 'wi_same' }), planItem('b', { workItemId: 'wi_same' })],
  }), 'duplicate_work_item_id', 'items[1].workItemId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_existing_id',
    objectiveId: 'objective_1',
    items: [planItem('a', { workItemId: 'existing_item' })],
  }), 'work_item_id_conflict', 'items[0].workItemId')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_key_existing',
    objectiveId: 'objective_1',
    items: [planItem('existing_item')],
  }), 'key_conflict', 'items[0].key')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_cross_ids',
    objectiveId: 'objective_1',
    items: [planItem('alpha'), planItem('wi_alpha', { workItemId: 'wi_beta' })],
  }), 'key_conflict', 'items[1].key')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_missing_role',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredRole: 'pilot' })],
  }), 'role_not_found', 'items[0].requiredRole')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_bad_risk',
    objectiveId: 'objective_1',
    items: [planItem('a', { risk: 'critical' })],
  }), 'invalid_value', 'items[0].risk')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_long_title',
    objectiveId: 'objective_1',
    items: [planItem('a', { title: 'x'.repeat(PLAN_LIMITS.maxTitleLength + 1) })],
  }), 'too_long', 'items[0].title')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_long_brief',
    objectiveId: 'objective_1',
    items: [planItem('a', { brief: 'x'.repeat(PLAN_LIMITS.maxBriefLength + 1) })],
  }), 'too_long', 'items[0].brief')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_long_criterion',
    objectiveId: 'objective_1',
    items: [planItem('a', { acceptanceCriteria: ['x'.repeat(PLAN_LIMITS.maxAcceptanceCriterionLength + 1)] })],
  }), 'too_long', 'items[0].acceptanceCriteria[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_duplicate_criterion',
    objectiveId: 'objective_1',
    items: [planItem('a', { acceptanceCriteria: ['same', 'same'] })],
  }), 'duplicate_acceptance_criterion', 'items[0].acceptanceCriteria[1]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_bad_dependencies_type',
    objectiveId: 'objective_1',
    items: [planItem('a', { dependencies: 'existing_item' })],
  }), 'invalid_type', 'items[0].dependencies')
})

test('plan dependency validation rejects unknown, self, duplicate and cyclic references', () => {
  const h = new Harness()
  addItem(h, 'existing_item')

  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_unknown_dep',
    objectiveId: 'objective_1',
    items: [planItem('a', { dependencies: ['missing'] })],
  }), 'unknown_dependency', 'items[0].dependencies[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_proto_dep',
    objectiveId: 'objective_1',
    items: [planItem('a', { dependencies: ['__proto__'] })],
  }), 'unknown_dependency', 'items[0].dependencies[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_self_dep',
    objectiveId: 'objective_1',
    items: [planItem('a', { dependencies: ['a'] })],
  }), 'self_dependency', 'items[0].dependencies[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_duplicate_dep',
    objectiveId: 'objective_1',
    items: [planItem('a', { dependencies: ['existing_item', 'existing_item'] })],
  }), 'duplicate_dependency', 'items[0].dependencies[1]')
  const cycleIssues = invalidPlanIssues(h, {
    planId: 'plan_cycle',
    objectiveId: 'objective_1',
    items: [
      planItem('a', { dependencies: ['b'] }),
      planItem('b', { dependencies: ['c'] }),
      planItem('c', { dependencies: ['a'] }),
    ],
  })
  expectPlanIssue(cycleIssues, 'dependency_cycle', 'items')
  assert.ok(cycleIssues.some(issue => issue.code === 'dependency_cycle' && issue.cycle?.length === 4))
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_too_many_deps',
    objectiveId: 'objective_1',
    items: [planItem('a', {
      dependencies: Array.from({ length: PLAN_LIMITS.maxDependencies + 1 }, (_, index) => 'dep_' + index),
    })],
  }), 'too_many_dependencies', 'items[0].dependencies')
})

test('plan schema validates required capabilities and unsatisfiable role combinations', () => {
  const h = new Harness()
  h.apply('project.updated', {
    roles: [...h.state.project.roleCatalog, { id: 'designer', capabilities: ['execute', 'design'] }],
  })

  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_bad_capability',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredCapabilities: ['missing'] })],
  }), 'capability_not_found', 'items[0].requiredCapabilities[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_duplicate_capability',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredCapabilities: ['testing', 'testing'] })],
  }), 'duplicate_required_capability', 'items[0].requiredCapabilities[1]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_many_capabilities',
    objectiveId: 'objective_1',
    items: [planItem('a', {
      requiredCapabilities: Array.from({ length: PLAN_LIMITS.maxRequiredCapabilities + 1 }, (_, index) => 'cap_' + index),
    })],
  }), 'too_many_required_capabilities', 'items[0].requiredCapabilities')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_long_capability',
    objectiveId: 'objective_1',
    items: [planItem('a', {
      requiredCapabilities: ['x'.repeat(PLAN_LIMITS.maxCapabilityLength + 1)],
    })],
  }), 'too_long', 'items[0].requiredCapabilities[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_unsatisfiable_combo',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredRole: 'backend', requiredCapabilities: ['design'] })],
  }), 'unsatisfiable_requirements', 'items[0]')
  expectPlanIssue(invalidPlanIssues(h, {
    planId: 'plan_review_executor',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredRole: 'review' })],
  }), 'unsatisfiable_requirements', 'items[0]')

  h.apply('plan.accepted', {
    planId: 'plan_design',
    objectiveId: 'objective_1',
    items: [
      planItem('design', { requiredCapabilities: ['design'] }),
      planItem('build', { requiredRole: 'backend', requiredCapabilities: ['backend'] }),
    ],
  })
  assert.deepEqual(h.state.workItems.wi_design.requiredCapabilities, ['design'])
  assert.deepEqual(h.state.workItems.wi_build.requiredCapabilities, ['backend'])
  assert.deepEqual(h.state.workItems.wi_build.requiredRole, 'backend')
})

test('project.updated renames a project, preserves roles and validates the name', () => {
  const h = new Harness()
  const roles = structuredClone(h.state.project.roleCatalog)
  h.apply('project.updated', { name: '  重命名   项目  ' })
  assert.equal(h.state.project.name, '重命名 项目')
  assert.deepEqual(h.state.project.roleCatalog, roles)
  h.apply('project.updated', { name: '再次命名', roles })
  assert.equal(h.state.project.name, '再次命名')
  h.apply('project.updated', { roles })
  assert.equal(h.state.project.name, '再次命名')
  throwsCode(() => h.apply('project.updated', {}), 'invalid_payload')
  throwsCode(() => h.apply('project.updated', { name: '' }), 'invalid_payload')
  throwsCode(() => h.apply('project.updated', { name: '   ' }), 'invalid_payload')
  throwsCode(() => h.apply('project.updated', { name: 1 }), 'invalid_payload')
  throwsCode(() => h.apply('project.updated', { name: 'x'.repeat(121) }), 'invalid_payload')
  throwsCode(() => h.apply('project.updated', { name: 'ok', extra: true }), 'invalid_payload')
  assert.deepEqual(replayProject(h.events), h.state)
})

test('project creation can start with a custom role catalog and manual assignment policy', () => {
  const at = '2026-01-01T00:00:00.000Z'
  const state = applyEvent(createEmptyState(), {
    id: 'evt_custom_project',
    projectId: PROJECT_ID,
    seq: 1,
    type: 'project.created',
    payload: {
      id: PROJECT_ID,
      name: 'Custom project',
      rootPath: '/tmp/custom',
      roles: [{ id: 'solo', capabilities: ['execute', 'make'] }],
      policy: { assignment: { mode: 'manual' } },
    },
    actor: { kind: 'owner', id: 'owner' },
    at,
  })
  assert.deepEqual(state.project.roleCatalog, [{ id: 'solo', capabilities: ['execute', 'make'] }])
  assert.equal(state.policy.assignment.mode, 'manual')
  assert.equal(state.policy.review.maxCycles, 2)
  assert.equal(state.policy.retry.maxAttempts, 2)
  assert.equal(state.policy.retry.quarantineAfterFailures, 3)
  assert.equal(state.policy.sla.executeMs, 600_000)
  assert.deepEqual(state.policy.gates, { executionRisks: ['high'], completionRisks: ['high'] })
})

test('project role catalog validates seats and prevents unsafe role or capability removal', () => {
  const h = new Harness()
  assert.deepEqual(
    h.state.project.roleCatalog.map(role => role.id),
    ['backend', 'frontend', 'qa', 'review', 'coordinator', 'member'],
  )
  throwsCode(
    () => h.apply('seat.bound', {
      seatId: 'seat_builder',
      sessionId: 'session_builder',
      roles: ['builder'],
      capacity: { maxRuns: 1 },
    }),
    'role_not_found',
  )

  h.apply('project.updated', {
    roles: [...h.state.project.roleCatalog, { id: 'builder', capabilities: ['execute', 'build'] }],
  })
  h.apply('seat.bound', {
    seatId: 'seat_builder',
    sessionId: 'session_builder',
    roles: ['builder'],
    capacity: { maxRuns: 1 },
  })
  addItem(h, 'item_builder', { requiredRole: 'builder', requiredCapabilities: ['build'] })

  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: structuredClone(h.state.project.roleCatalog).filter(role => role.id !== 'builder'),
    })),
    'role_in_use',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: h.state.project.roleCatalog.map(role => (
        role.id === 'builder'
          ? { ...role, capabilities: role.capabilities.filter(capability => capability !== 'build') }
          : role
      )),
    })),
    'role_catalog_conflict',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: h.state.project.roleCatalog.map(role => ({
        ...role,
        capabilities: role.capabilities.filter(capability => capability !== 'execute'),
      })),
    })),
    'role_catalog_conflict',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: [
        { id: 'dup', capabilities: ['execute'] },
        { id: 'dup', capabilities: ['execute'] },
      ],
    })),
    'invalid_payload',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: [{ id: 'empty', capabilities: [] }],
    })),
    'invalid_payload',
  )
  throwsCode(
    () => applyEvent(h.state, h.event('project.updated', {
      roles: [{ id: 'extra', capabilities: ['execute'], label: 'Extra' }],
    })),
    'invalid_payload',
  )
  assert.equal(h.state.project.roleCatalog.some(role => role.id === 'builder'), true)
})

test('work item role and capability requirements validate against the catalog and seat', () => {
  const h = new Harness()
  h.apply('project.updated', {
    roles: [...h.state.project.roleCatalog, { id: 'designer', capabilities: ['execute', 'design'] }],
  })
  h.apply('seat.bound', {
    seatId: 'seat_designer',
    sessionId: 'session_designer',
    roles: ['designer'],
    capacity: { maxRuns: 1 },
  })
  const base = {
    objectiveId: 'objective_1',
    title: 'Bad item',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: null,
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  }
  throwsCode(
    () => h.apply('workItem.created', { ...base, id: 'item_bad_cap', requiredCapabilities: ['missing'] }),
    'capability_not_found',
  )
  throwsCode(
    () => h.apply('workItem.created', { ...base, id: 'item_bad_role', requiredRole: 'pilot' }),
    'role_not_found',
  )
  throwsCode(
    () => h.apply('workItem.created', {
      ...base,
      id: 'item_bad_combo',
      requiredRole: 'backend',
      requiredCapabilities: ['design'],
    }),
    'unsatisfiable_requirements',
  )
  throwsCode(
    () => h.apply('workItem.created', { ...base, id: 'item_review_role', requiredRole: 'review' }),
    'unsatisfiable_requirements',
  )

  addItem(h, 'item_design', { requiredCapabilities: ['design'] })
  throwsCode(
    () => h.apply('workItem.assigned', {
      id: 'item_design',
      runId: 'run_bad_capability',
      seatId: 'seat_exec',
    }),
    'capability_mismatch',
  )
  h.apply('workItem.assigned', {
    id: 'item_design',
    runId: 'run_design',
    seatId: 'seat_designer',
  })

  addItem(h, 'item_plain')
  throwsCode(
    () => h.apply('workItem.assigned', {
      id: 'item_plain',
      runId: 'run_review_seat',
      seatId: 'seat_reviewer',
    }),
    'capability_mismatch',
  )

  addItem(h, 'item_first', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_first', runId: 'run_first', seatId: 'seat_exec' })
  addItem(h, 'item_second', { requiredRole: 'backend' })
  throwsCode(
    () => h.apply('workItem.assigned', {
      id: 'item_second',
      runId: 'run_second',
      seatId: 'seat_exec',
    }),
    'capacity_exceeded',
  )
  h.apply('run.cancelled', { runId: 'run_first' })
  h.apply('workItem.assigned', { id: 'item_second', runId: 'run_second', seatId: 'seat_exec' })
  assert.equal(h.state.workItems.item_second.state, 'assigned')
})

test('review requests require review capability and available seat capacity', () => {
  const h = new Harness()
  addItem(h, 'item_a')
  executeToReportDone(h, 'item_a', 'run_a')
  addItem(h, 'item_b')
  executeToReportDone(h, 'item_b', 'run_b')
  h.apply('seat.bound', {
    seatId: 'seat_other_exec',
    sessionId: 'session_other_exec',
    roles: ['backend'],
    capacity: { maxRuns: 1 },
  })

  throwsCode(
    () => applyEvent(h.state, h.event('review.requested', {
      workItemId: 'item_a',
      reviewRunId: 'review_bad_capability',
      reviewerSeatId: 'seat_other_exec',
    })),
    'capability_mismatch',
  )
  h.apply('review.requested', {
    workItemId: 'item_a',
    reviewRunId: 'review_a',
    reviewerSeatId: 'seat_reviewer',
  })
  throwsCode(
    () => applyEvent(h.state, h.event('review.requested', {
      workItemId: 'item_b',
      reviewRunId: 'review_b',
      reviewerSeatId: 'seat_reviewer',
    })),
    'capacity_exceeded',
  )
})

test('automatic assignment selects seats by capability, capacity and stable id', () => {
  const h = new Harness()
  h.apply('project.updated', {
    roles: [
      ...h.state.project.roleCatalog,
      { id: 'builder', capabilities: ['execute', 'build'] },
      { id: 'designer', capabilities: ['execute', 'design'] },
    ],
  })
  h.apply('seat.bound', {
    seatId: 'seat_b', sessionId: 'session_b', roles: ['builder'], capacity: { maxRuns: 1 },
  })
  h.apply('seat.bound', {
    seatId: 'seat_a', sessionId: 'session_a', roles: ['builder'], capacity: { maxRuns: 1 },
  })
  h.apply('seat.bound', {
    seatId: 'seat_designer', sessionId: 'session_designer', roles: ['designer'], capacity: { maxRuns: 1 },
  })
  addItem(h, 'item_design', { requiredCapabilities: ['design'] })
  addItem(h, 'item_build_1', { requiredRole: 'builder' })
  addItem(h, 'item_build_2', { requiredRole: 'builder' })
  addItem(h, 'item_build_3', { requiredRole: 'builder' })

  assert.deepEqual(planAutoAssignments(h.state), [
    { workItemId: 'item_design', seatId: 'seat_designer' },
    { workItemId: 'item_build_1', seatId: 'seat_a' },
    { workItemId: 'item_build_2', seatId: 'seat_b' },
  ])
  h.apply('policy.updated', { assignment: { mode: 'manual' } })
  assert.deepEqual(planAutoAssignments(h.state), [])
})

test('automatic assignment prefers lower active load and fewer historical execute runs', () => {
  const h = new Harness()
  h.apply('project.updated', {
    roles: [...h.state.project.roleCatalog, { id: 'builder', capabilities: ['execute', 'build'] }],
  })
  h.apply('seat.bound', {
    seatId: 'seat_a', sessionId: 'session_a', roles: ['builder'], capacity: { maxRuns: 2 },
  })
  h.apply('seat.bound', {
    seatId: 'seat_b', sessionId: 'session_b', roles: ['builder'], capacity: { maxRuns: 2 },
  })
  addItem(h, 'item_active', { requiredRole: 'builder' })
  h.apply('workItem.assigned', { id: 'item_active', runId: 'run_active', seatId: 'seat_a' })
  h.apply('run.dispatching', { runId: 'run_active' })
  h.apply('run.delivered', { runId: 'run_active' })
  h.apply('run.activated', { runId: 'run_active' })
  addItem(h, 'item_next', { requiredRole: 'builder' })
  assert.deepEqual(planAutoAssignments(h.state), [
    { workItemId: 'item_next', seatId: 'seat_b' },
  ])

  const g = new Harness()
  g.apply('project.updated', {
    roles: [...g.state.project.roleCatalog, { id: 'builder', capabilities: ['execute', 'build'] }],
  })
  g.apply('seat.bound', {
    seatId: 'seat_a', sessionId: 'session_a', roles: ['builder'], capacity: { maxRuns: 1 },
  })
  g.apply('seat.bound', {
    seatId: 'seat_b', sessionId: 'session_b', roles: ['builder'], capacity: { maxRuns: 1 },
  })
  addItem(g, 'item_history', { requiredRole: 'builder' })
  g.apply('workItem.assigned', { id: 'item_history', runId: 'run_history', seatId: 'seat_a' })
  g.apply('run.dispatching', { runId: 'run_history' })
  g.apply('run.cancelled', { runId: 'run_history' })
  addItem(g, 'item_after', { requiredRole: 'builder' })
  assert.deepEqual(planAutoAssignments(g.state), [
    { workItemId: 'item_after', seatId: 'seat_b' },
  ])
})

test('auto review selection chooses independent review seats by capability, capacity and stable order', () => {
  const h = new Harness()
  addItem(h, 'item_a')
  addItem(h, 'item_b')
  executeToReportDone(h, 'item_a', 'run_a')
  executeToReportDone(h, 'item_b', 'run_b')

  assert.deepEqual(planAutoReviews(h.state), [
    { workItemId: 'item_a', reviewerSeatId: 'seat_reviewer' },
  ])

  h.apply('seat.bound', {
    seatId: 'seat_reviewer_2',
    sessionId: 'session_reviewer_2',
    label: 'Reviewer 2',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  assert.deepEqual(planAutoReviews(h.state), [
    { workItemId: 'item_a', reviewerSeatId: 'seat_reviewer' },
    { workItemId: 'item_b', reviewerSeatId: 'seat_reviewer_2' },
  ])

  h.apply('review.requested', {
    workItemId: 'item_a',
    reviewRunId: 'review_a',
    reviewerSeatId: 'seat_reviewer',
  })
  assert.deepEqual(planAutoReviews(h.state), [
    { workItemId: 'item_b', reviewerSeatId: 'seat_reviewer_2' },
  ])
})

test('auto review selection excludes an executor seat and waits for a new independent reviewer', () => {
  const h = new Harness()
  h.apply('seat.rolesUpdated', { seatId: 'seat_reviewer', roles: ['backend'] })
  h.apply('seat.rolesUpdated', { seatId: 'seat_exec', roles: ['backend', 'review'] })
  addItem(h, 'item_x')
  executeToReportDone(h, 'item_x', 'run_x')

  assert.deepEqual(planAutoReviews(h.state), [])

  h.apply('seat.bound', {
    seatId: 'seat_new',
    sessionId: 'session_new',
    label: 'New reviewer',
    roles: ['review'],
    capacity: { maxRuns: 1 },
  })
  assert.deepEqual(planAutoReviews(h.state), [
    { workItemId: 'item_x', reviewerSeatId: 'seat_new' },
  ])
})

test('review verdicts validate findings and severity before recording the result', () => {
  const h = new Harness()
  addItem(h, 'item_verdict')
  executeToReportDone(h, 'item_verdict', 'run_verdict')
  h.apply('review.requested', {
    workItemId: 'item_verdict',
    reviewRunId: 'review_verdict',
    reviewerSeatId: 'seat_reviewer',
  })
  h.apply('run.dispatching', { runId: 'review_verdict' })
  h.apply('run.delivered', { runId: 'review_verdict' })
  h.apply('run.activated', { runId: 'review_verdict' })
  const report = {
    workItemId: 'item_verdict',
    reviewRunId: 'review_verdict',
    verdict: 'fail',
    findings: ['tests fail'],
    severity: 'high',
    idempotencyKey: 'verdict_verdict',
  }
  throwsCode(
    () => h.apply('review.completed', { ...report, findings: [123] }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('review.completed', { ...report, findings: [''] }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('review.completed', { ...report, severity: 7 }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('review.completed', { ...report, extra: true }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('review.completed', { ...report, verdict: 'maybe' }),
    'invalid_payload',
  )

  h.apply('review.completed', report)
  assert.equal(h.state.runs.review_verdict.state, 'reported')
  assert.deepEqual(h.state.verdicts.review_verdict.findings, ['tests fail'])
  assert.equal(h.state.verdicts.review_verdict.severity, 'high')
  assert.equal(h.state.workItems.item_verdict.reviewCycles, 1)
  assert.equal(h.state.workItems.item_verdict.state, 'ready')
  h.apply('run.settled', { runId: 'review_verdict' })
  assert.equal(h.state.runs.review_verdict.state, 'settled')
})

test('seat role, capacity and policy updates validate catalog, active work and load', () => {
  const h = new Harness()
  throwsCode(
    () => h.apply('seat.rolesUpdated', { seatId: 'seat_exec', roles: ['builder'] }),
    'role_not_found',
  )
  h.apply('seat.rolesUpdated', { seatId: 'seat_exec', capacity: { maxRuns: 2 } })
  assert.equal(h.state.seats.seat_exec.capacity.maxRuns, 2)
  h.apply('seat.rolesUpdated', { seatId: 'seat_reviewer', roles: ['review', 'qa'] })
  assert.deepEqual(h.state.seats.seat_reviewer.roles, ['review', 'qa'])

  addItem(h, 'item_1', { requiredRole: 'backend' })
  addItem(h, 'item_2', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_1', runId: 'run_1', seatId: 'seat_exec' })
  h.apply('workItem.assigned', { id: 'item_2', runId: 'run_2', seatId: 'seat_exec' })
  throwsCode(
    () => h.apply('seat.rolesUpdated', { seatId: 'seat_exec', capacity: { maxRuns: 1 } }),
    'capacity_below_load',
  )
  throwsCode(
    () => h.apply('seat.rolesUpdated', { seatId: 'seat_exec', roles: ['review'] }),
    'role_in_use',
  )
  throwsCode(
    () => h.apply('seat.rolesUpdated', { seatId: 'seat_exec', roles: ['member'] }),
    'role_in_use',
  )
  throwsCode(
    () => h.apply('policy.updated', { assignment: { mode: 'sometimes' } }),
    'invalid_payload',
  )
  h.apply('policy.updated', { assignment: { mode: 'manual' } })
  assert.equal(h.state.policy.assignment.mode, 'manual')
  h.apply('policy.updated', { assignment: { mode: 'auto' } })
  assert.equal(h.state.policy.assignment.mode, 'auto')
})

test('policy updates expose gates, retry, review and SLA settings with validation and replay', () => {
  const h = new Harness()
  assert.deepEqual(h.state.policy.gates, { executionRisks: ['high'], completionRisks: ['high'] })
  assert.equal(h.state.policy.review.maxCycles, 2)
  assert.equal(h.state.policy.retry.maxAttempts, 2)
  assert.equal(h.state.policy.retry.backoffBaseMs, 30_000)
  assert.equal(h.state.policy.retry.quarantineAfterFailures, 3)
  assert.equal(h.state.policy.sla.executeMs, 600_000)
  assert.equal(h.state.policy.sla.reviewMs, 1_200_000)
  assert.equal(h.state.policy.sla.escalationMs, 120_000)
  assert.deepEqual(h.state.policy.assignment, { mode: 'auto', claimTimeoutMs: 120_000 })
  assert.deepEqual(h.state.policy.sessions, {
    autoCreateSeats: false,
    rotationMode: 'manual',
    contextHighWaterPercent: 75,
    allowReplacement: true,
  })

  h.apply('policy.updated', {
    assignment: { mode: 'claim', claimTimeoutMs: 5_000 },
    review: { maxCycles: 1 },
    retry: {
      maxAttempts: 1,
      backoffBaseMs: 1_000,
      backoffMaxMs: 2_000,
      quarantineAfterFailures: 2,
      quarantineMs: 5_000,
    },
    sla: { executeMs: 2_000, reviewMs: 4_000, escalationMs: 5_000 },
    gates: { executionRisks: [], completionRisks: ['medium', 'high'] },
    sessions: {
      autoCreateSeats: true,
      rotationMode: 'perWorkItem',
      contextHighWaterPercent: 80,
      allowReplacement: true,
    },
  })
  assert.equal(h.state.policy.review.maxCycles, 1)
  assert.deepEqual(h.state.policy.assignment, { mode: 'claim', claimTimeoutMs: 5_000 })
  assert.equal(h.state.policy.retry.maxAttempts, 1)
  assert.equal(h.state.policy.retry.backoffMaxMs, 2_000)
  assert.equal(h.state.policy.retry.quarantineAfterFailures, 2)
  assert.deepEqual(h.state.policy.sla, { executeMs: 2_000, reviewMs: 4_000, escalationMs: 5_000 })
  assert.deepEqual(h.state.policy.gates, { executionRisks: [], completionRisks: ['medium', 'high'] })
  assert.deepEqual(h.state.policy.sessions, {
    autoCreateSeats: true,
    rotationMode: 'perWorkItem',
    contextHighWaterPercent: 80,
    allowReplacement: true,
  })

  for (const payload of [
    { review: { maxCycles: 0 } },
    { retry: { maxAttempts: 21 } },
    { retry: { backoffBaseMs: 900 } },
    { retry: { backoffMaxMs: 900 } },
    { retry: { unknown: 1 } },
    { sla: { executeMs: 999 } },
    { sla: { escalationMs: 999 } },
    { assignment: { mode: 'sometimes' } },
    { assignment: { claimTimeoutMs: 999 } },
    { gates: { executionRisks: ['critical'] } },
    { gates: { completionRisks: ['high', 'high'] } },
    { review: {} },
    { sessions: { rotationMode: 'perWorkItem', allowReplacement: false } },
    { sessions: { autoCreateSeats: 'yes' } },
    { sessions: { contextHighWaterPercent: 0 } },
    { sessions: { rotationMode: 'weekly' } },
    { sessions: {} },
    { sessions: { unknown: true } },
    { unknown: {} },
  ]) {
    throwsCode(() => h.apply('policy.updated', payload), 'invalid_payload')
  }
  assert.deepEqual(replayProject(h.events), h.state)
})

test('risk gates require owner approval before execution and completion unless policy clears them', () => {
  const h = new Harness()
  addItem(h, 'item_high', { requiredRole: 'backend', risk: 'high' })
  let item = h.state.workItems.item_high
  assert.equal(item.state, 'waiting_human')
  assert.deepEqual(item.waitingOn, { kind: 'gate', reason: 'execution' })
  assert.equal(planAutoAssignments(h.state).length, 0)

  h.apply('workItem.gateResolved', { id: 'item_high', decision: 'approve' })
  item = h.state.workItems.item_high
  assert.equal(item.state, 'ready')
  assert.equal(item.executionGateResolved, true)
  assert.deepEqual(planExecutionGates(h.state), [])
  assert.equal(planAutoAssignments(h.state).length, 1)
  executeToReportDone(h, 'item_high', 'run_high')
  reviewToVerdict(h, 'item_high', 'review_high', 'pass')
  item = h.state.workItems.item_high
  assert.equal(item.state, 'waiting_human')
  assert.deepEqual(item.waitingOn, { kind: 'gate', reason: 'completion' })
  h.apply('workItem.gateResolved', { id: 'item_high', decision: 'approve' })
  assert.equal(h.state.workItems.item_high.state, 'done')

  const relaxed = new Harness()
  relaxed.apply('policy.updated', { gates: { executionRisks: [], completionRisks: [] } })
  addItem(relaxed, 'item_medium', { risk: 'medium', requiredRole: 'backend' })
  assert.equal(relaxed.state.workItems.item_medium.state, 'ready')
  addItem(relaxed, 'item_explicit', { risk: 'low', requiresApproval: true })
  assert.equal(relaxed.state.workItems.item_explicit.state, 'waiting_human')
  assert.deepEqual(relaxed.state.workItems.item_explicit.waitingOn, { kind: 'gate', reason: 'execution' })

  const tightened = new Harness()
  addItem(tightened, 'item_medium', { risk: 'medium', requiredRole: 'backend' })
  assert.deepEqual(planExecutionGates(tightened.state), [])
  tightened.apply('policy.updated', { gates: { executionRisks: ['medium'] } })
  assert.deepEqual(planExecutionGates(tightened.state), ['item_medium'])
  tightened.apply('workItem.gateRequired', { id: 'item_medium' })
  assert.equal(tightened.state.workItems.item_medium.state, 'waiting_human')
  assert.deepEqual(tightened.state.workItems.item_medium.waitingOn, { kind: 'gate', reason: 'execution' })
})

test('project pause persists and suppresses automatic planning until resume', () => {
  const h = new Harness()
  addItem(h, 'item_ready', { risk: 'medium', requiredRole: 'backend' })
  assert.equal(planAutoAssignments(h.state).length, 1)
  h.apply('project.paused', { reason: 'maintenance' })
  assert.equal(h.state.project.schedule, 'paused')
  assert.equal(h.state.project.pauseReason, 'maintenance')
  assert.equal(h.state.project.pausedBy, 'owner')
  assert.equal(planAutoAssignments(h.state).length, 0)
  throwsCode(() => h.apply('project.paused', {}), 'invalid_transition')
  h.apply('project.resumed', { reason: 'maintenance done' })
  assert.equal(h.state.project.schedule, 'running')
  assert.equal(h.state.project.pauseReason, null)
  assert.equal(planAutoAssignments(h.state).length, 1)
  throwsCode(() => h.apply('project.resumed', {}), 'invalid_transition')
  assert.deepEqual(replayProject(h.events), h.state)

  const review = new Harness()
  addItem(review, 'item_review', { risk: 'medium', requiredRole: 'backend' })
  executeToReportDone(review, 'item_review', 'run_review')
  assert.equal(planAutoReviews(review.state).length, 1)
  review.apply('project.paused', { reason: 'pause reviews' })
  assert.equal(planAutoReviews(review.state).length, 0)
  review.apply('project.resumed', {})
  assert.equal(planAutoReviews(review.state).length, 1)
})

test('consecutive seat failures quarantine the seat and a seat recovery timer restores it', () => {
  const h = new Harness()
  h.apply('policy.updated', { retry: { quarantineAfterFailures: 2, quarantineMs: 5_000 } })
  addItem(h, 'item_q', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_q', runId: 'run_q1', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_q1' })
  h.apply('run.delivered', { runId: 'run_q1' })
  h.apply('run.failed', { runId: 'run_q1', error: 'boom', retryable: true })
  assert.equal(h.state.seats.seat_exec.failureStreak, 1)
  assert.equal(h.state.seats.seat_exec.quarantined, false)

  h.apply('timer.fired', { timerId: 'timer_retry_q1', kind: 'run.retry', refId: 'run_q1' })
  h.apply('workItem.assigned', { id: 'item_q', runId: 'run_q2', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_q2' })
  h.apply('run.delivered', { runId: 'run_q2' })
  const secondFailure = h.apply('run.failed', { runId: 'run_q2', error: 'boom', retryable: true })
  const seat = h.state.seats.seat_exec
  assert.equal(seat.failureStreak, 2)
  assert.equal(seat.quarantined, true)
  assert.equal(Date.parse(seat.quarantineUntil) - Date.parse(secondFailure.at), 5_000)

  addItem(h, 'item_other', { requiredRole: 'backend' })
  assert.equal(planAutoAssignments(h.state).some(assignment => assignment.seatId === 'seat_exec'), false)
  h.apply('timer.fired', { timerId: 'timer_seat_recover', kind: 'seat.recover', refId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.quarantined, false)
  assert.equal(h.state.seats.seat_exec.quarantineUntil, null)
  assert.equal(h.state.seats.seat_exec.failureStreak, 0)
  assert.equal(planAutoAssignments(h.state).some(assignment => assignment.seatId === 'seat_exec'), true)
  assert.deepEqual(replayProject(h.events), h.state)
})

test('budget policy and usage track project and seat limits, context high water and budget exceptions', () => {
  const h = new Harness()
  assert.deepEqual(h.state.policy.budgets, {
    project: { dailyTokens: 2_000_000, dailyWakeups: 120, maxConcurrentRuns: 4 },
    seat: { dailyTokens: 500_000, dailyWakeups: 60 },
    contextHighWaterPercent: 80,
  })
  h.apply('policy.updated', {
    budgets: {
      project: { dailyTokens: 1000, dailyWakeups: 2, maxConcurrentRuns: 2 },
      seat: { dailyTokens: 500, dailyWakeups: 1 },
      contextHighWaterPercent: 80,
    },
  })
  throwsCode(() => h.apply('policy.updated', { budgets: { project: { maxConcurrentRuns: 0 } } }), 'invalid_payload')
  throwsCode(() => h.apply('policy.updated', { budgets: { contextHighWaterPercent: 101 } }), 'invalid_payload')
  throwsCode(() => h.apply('policy.updated', { budgets: { project: { unknown: 1 } } }), 'invalid_payload')

  addItem(h, 'item_budget')
  h.apply('workItem.assigned', { id: 'item_budget', runId: 'run_budget', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_budget' })
  h.apply('run.delivered', { runId: 'run_budget' })
  assert.equal(h.state.budgetUsage.project.wakeups, 1)
  assert.equal(h.state.budgetUsage.seats.seat_exec.wakeups, 1)
  let status = budgetStatus(h.state)
  assert.equal(status.exhausted, true)
  assert.ok(status.violations.some(item => item.scope === 'seat' && item.metric === 'wakeups'))

  h.apply('budget.sampled', {
    samples: [{ seatId: 'seat_exec', tokenTotal: 600, pressureTokens: 60, contextWindow: 100 }],
  })
  assert.equal(h.state.budgetUsage.project.tokens, 0)
  h.apply('budget.sampled', {
    samples: [{ seatId: 'seat_exec', tokenTotal: 1000, pressureTokens: 75, contextWindow: 100 }],
  })
  assert.equal(h.state.budgetUsage.project.tokens, 400)
  status = budgetStatus(h.state)
  assert.ok(status.warnings.some(item => item.scope === 'seat' && item.metric === 'tokens' && item.percent === 80))

  h.apply('budget.sampled', {
    samples: [{ seatId: 'seat_exec', tokenTotal: 1200, pressureTokens: 85, contextWindow: 100 }],
  })
  assert.equal(h.state.budgetUsage.project.tokens, 600)
  status = budgetStatus(h.state)
  assert.ok(status.violations.some(item => item.metric === 'context'))
  assert.ok(status.violations.some(item => item.scope === 'seat' && item.metric === 'tokens'))
  throwsCode(() => h.apply('budget.sampled', { samples: [{ seatId: 'seat_exec', tokenTotal: -1 }] }), 'invalid_payload')
  throwsCode(() => h.apply('budget.sampled', { samples: [{ seatId: 'seat_exec', unknown: 1 }] }), 'invalid_payload')

  const exceptionId = 'exception_budget'
  h.apply('exception.opened', {
    id: exceptionId,
    kind: 'budget',
    workItemId: null,
    runId: null,
    reason: '预算达到上限',
    options: ['acknowledge'],
  })
  assert.equal(h.state.exceptions[exceptionId].reason, '预算达到上限')
  throwsCode(() => h.apply('exception.opened', {
    id: 'exception_budget_2',
    kind: 'budget',
    workItemId: null,
    runId: null,
    reason: 'again',
    options: ['acknowledge'],
  }), 'invalid_transition')
  h.apply('exception.resolved', { id: exceptionId, value: 'acknowledge', reason: 'owner noted' })
  assert.equal(h.state.exceptions[exceptionId].state, 'resolved')
  assert.equal(h.state.project.schedule, 'running')
  assert.deepEqual(replayProject(h.events), h.state)
})

test('project constraints gate matching roles, guard deny calls and protect referenced roles', () => {
  const h = new Harness()
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_gate_exec',
      type: 'gate',
      title: 'Backend execution approval',
      gateStage: 'execution',
      scope: { roles: ['backend'] },
    },
  })
  assert.equal(h.state.project.constraintsVersion, 1)
  addItem(h, 'item_backend', { requiredRole: 'backend' })
  assert.equal(h.state.workItems.item_backend.state, 'waiting_human')
  assert.deepEqual(h.state.workItems.item_backend.waitingOn, { kind: 'gate', reason: 'execution' })
  addItem(h, 'item_frontend', { requiredRole: 'frontend' })
  assert.equal(h.state.workItems.item_frontend.state, 'ready')

  assert.equal(workItemRequiresCompletionGate(h.state, h.state.workItems.item_backend), false)
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_gate_completion',
      type: 'gate',
      title: 'Backend completion approval',
      gateStage: 'completion',
      scope: { roles: ['backend'] },
    },
  })
  assert.equal(workItemRequiresCompletionGate(h.state, h.state.workItems.item_backend), true)
  assert.equal(workItemRequiresCompletionGate(h.state, h.state.workItems.item_frontend), false)

  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_deny',
      type: 'deny',
      title: 'No secrets writes',
      scope: { roles: ['backend'] },
      tool: 'write',
      argument: 'path',
      pattern: 'secrets/*',
    },
  })
  assert.match(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'secrets/key.txt' }),
    /No secrets writes/,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'src/app.js' }),
    undefined,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['review'], 'write', { file_path: 'secrets/key.txt' }),
    undefined,
  )
  throwsCode(() => h.apply('constraint.created', {
    constraint: { id: 'constraint_bad', type: 'deny', title: 'Bad', tool: 'bash', argument: 'bad' },
  }), 'invalid_payload')
  throwsCode(() => h.apply('constraint.created', {
    constraint: { id: 'constraint_bad_require', type: 'require', title: 'Bad' },
  }), 'invalid_payload')
  throwsCode(() => h.apply('constraint.created', {
    constraint: { id: 'constraint_bad_role', type: 'guideline', title: 'Bad', scope: { roles: ['missing'] } },
  }), 'invalid_payload')

  const withCustom = [...h.state.project.roleCatalog.map(role => structuredClone(role)), {
    id: 'custom',
    capabilities: ['execute', 'custom'],
  }]
  h.apply('project.updated', { roles: withCustom })
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_custom',
      type: 'guideline',
      title: 'Custom role guideline',
      scope: { roles: ['custom'] },
    },
  })
  throwsCode(() => h.apply('project.updated', {
    roles: withCustom.filter(role => role.id !== 'custom'),
  }), 'role_in_use')
  assert.deepEqual(replayProject(h.events), h.state)
})

test('constraint scope supports task types, actions and paths with bounded wildcard matching', () => {
  const h = new Harness()
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_deploy_gate',
      type: 'gate',
      title: 'Deploy execution approval',
      gateStage: 'execution',
      scope: { taskTypes: ['deploy'] },
    },
  })
  addItem(h, 'item_deploy', { requiredRole: 'backend', taskType: 'deploy' })
  addItem(h, 'item_refactor', { requiredRole: 'backend', taskType: 'refactor' })
  addItem(h, 'item_untyped', { requiredRole: 'backend' })
  assert.equal(h.state.workItems.item_deploy.state, 'waiting_human')
  assert.equal(h.state.workItems.item_refactor.state, 'ready')
  assert.equal(h.state.workItems.item_untyped.state, 'ready')

  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_scoped_deny',
      type: 'deny',
      title: 'Scoped deploy deny',
      scope: {
        roles: ['backend'],
        actions: ['write', 'apply_*'],
        paths: ['secrets/*', 'infra/*'],
        taskTypes: ['deploy'],
      },
      tool: '*',
      argument: 'path',
      pattern: '*',
    },
  })
  assert.match(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'secrets/key.txt' }, ['deploy']),
    /Scoped deploy deny/,
  )
  assert.match(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'apply_patch', { file_path: 'infra/db.json' }, ['deploy']),
    /Scoped deploy deny/,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'read', { file_path: 'secrets/key.txt' }, ['deploy']),
    undefined,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'src/app.js' }, ['deploy']),
    undefined,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'secrets/key.txt' }, ['refactor']),
    undefined,
  )
  assert.equal(
    constraintGuardReason(h.state.project.constraints, ['backend'], 'write', { file_path: 'secrets/key.txt' }),
    undefined,
  )
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_guideline_paths',
      type: 'guideline',
      title: 'Path scope on guideline',
      scope: { paths: ['secrets/*'] },
      reviewRequired: true,
      docRef: { path: 'AGENTS.md', hash: null },
    },
  })
  addItem(h, 'item_secret_path', {
    requiredRole: 'backend',
    taskType: 'refactor',
    paths: ['secrets/key.txt'],
    actions: ['write'],
  })
  addItem(h, 'item_public_path', {
    requiredRole: 'backend',
    taskType: 'refactor',
    paths: ['src/app.js'],
    actions: ['read'],
  })
  const guideline = h.state.project.constraints.find(constraint => constraint.id === 'constraint_guideline_paths')
  assert.equal(constraintAppliesToWorkItem(guideline, h.state.workItems.item_secret_path), true)
  assert.equal(constraintAppliesToWorkItem(guideline, h.state.workItems.item_public_path), false)
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_gate_actions',
      type: 'gate',
      title: 'Action scope on gate',
      gateStage: 'execution',
      scope: { actions: ['write'] },
    },
  })
  const actionGate = h.state.project.constraints.find(constraint => constraint.id === 'constraint_gate_actions')
  assert.equal(constraintAppliesToWorkItem(actionGate, h.state.workItems.item_secret_path), true)
  assert.equal(constraintAppliesToWorkItem(actionGate, h.state.workItems.item_public_path), false)
  throwsCode(() => h.apply('constraint.created', {
    constraint: {
      id: 'constraint_bad_scope_types',
      type: 'guideline',
      title: 'Bad task type list',
      scope: { taskTypes: ['deploy', 3] },
    },
  }), 'invalid_payload')
  assert.deepEqual(replayProject(h.events), h.state)
})

test('perWorkItem automatic rotation gates a different work item until the idle seat rotates', () => {
  const h = new Harness()
  h.apply('policy.updated', {
    assignment: { mode: 'manual' },
    sessions: {
      rotationMode: 'perWorkItem',
      allowReplacement: true,
      autoCreateSeats: false,
      contextHighWaterPercent: 75,
    },
  })
  addItem(h, 'item_a', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_a', runId: 'run_a', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionWorkItemId, 'item_a')
  h.apply('workItem.cancelled', { id: 'item_a', reason: 'done for test' })
  addItem(h, 'item_b', { requiredRole: 'backend' })
  assert.throws(
    () => h.apply('workItem.assigned', { id: 'item_b', runId: 'run_b_before', seatId: 'seat_exec' }),
    error => error instanceof DomainError && error.code === 'session_rotation_required',
  )
  assert.deepEqual(planAutomaticSessionRotations(h.state), [{
    seatId: 'seat_exec',
    reason: 'per_work_item',
    sessionId: 'session_exec',
  }])
  h.apply('seat.rotated', {
    seatId: 'seat_exec',
    sessionId: 'session_exec_2',
    fromSessionId: 'session_exec',
    reason: 'per_work_item',
  })
  assert.equal(h.state.seats.seat_exec.sessionWorkItemId, null)
  assert.equal(h.state.seats.seat_exec.bindingEpoch, 2)
  assert.equal(planAutomaticSessionRotations(h.state).length, 0)
  h.apply('workItem.assigned', { id: 'item_b', runId: 'run_b_after', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionWorkItemId, 'item_b')
  assert.deepEqual(replayProject(h.events), h.state)
})

test('perPhase automatic rotation follows explicit work-item phases and context high water respects budget exhaustion', () => {
  const h = new Harness()
  h.apply('policy.updated', {
    assignment: { mode: 'manual' },
    sessions: {
      rotationMode: 'perPhase',
      allowReplacement: true,
      autoCreateSeats: false,
      contextHighWaterPercent: 75,
    },
  })
  addItem(h, 'item_design', { requiredRole: 'backend', phase: 'design' })
  h.apply('workItem.assigned', { id: 'item_design', runId: 'run_design', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionPhase, 'design')
  h.apply('workItem.cancelled', { id: 'item_design', reason: 'phase done' })
  assert.deepEqual(planAutomaticSessionRotations(h.state), [])
  addItem(h, 'item_design_2', { requiredRole: 'backend', phase: 'design' })
  assert.deepEqual(planAutomaticSessionRotations(h.state), [])
  h.apply('workItem.assigned', { id: 'item_design_2', runId: 'run_design_2', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionId, 'session_exec')
  h.apply('workItem.cancelled', { id: 'item_design_2', reason: 'phase done' })
  addItem(h, 'item_impl', { requiredRole: 'backend', phase: 'implement' })
  assert.deepEqual(planAutomaticSessionRotations(h.state).map(plan => [plan.seatId, plan.reason]), [
    ['seat_exec', 'per_phase'],
  ])
  throwsCode(
    () => h.apply('workItem.assigned', { id: 'item_impl', runId: 'run_impl_before', seatId: 'seat_exec' }),
    'session_rotation_required',
  )
  h.apply('seat.rotated', {
    seatId: 'seat_exec',
    sessionId: 'session_exec_2',
    fromSessionId: 'session_exec',
    reason: 'per_phase',
  })
  assert.equal(h.state.seats.seat_exec.sessionPhase, null)
  assert.equal(planAutomaticSessionRotations(h.state).length, 0)
  h.apply('workItem.assigned', { id: 'item_impl', runId: 'run_impl', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionPhase, 'implement')
  h.apply('workItem.cancelled', { id: 'item_impl', reason: 'phase done' })

  // Context high water uses the session threshold while the budget threshold
  // still has headroom. The budget threshold and pause take precedence.
  h.apply('policy.updated', { sessions: { rotationMode: 'perWorkItem' } })
  h.apply('budget.sampled', {
    samples: [{ seatId: 'seat_exec', pressureTokens: 76, contextWindow: 100 }],
  })
  assert.deepEqual(planAutomaticSessionRotations(h.state).map(plan => [plan.seatId, plan.reason]), [
    ['seat_exec', 'context_high_water'],
  ])
  h.apply('seat.rotated', {
    seatId: 'seat_exec',
    sessionId: 'session_exec_3',
    fromSessionId: 'session_exec_2',
    reason: 'context_high_water',
  })
  assert.equal(h.state.budgetUsage.seats.seat_exec.pressureTokens, 0)
  h.apply('budget.sampled', {
    samples: [{ seatId: 'seat_exec', pressureTokens: 80, contextWindow: 100 }],
  })
  assert.equal(planAutomaticSessionRotations(h.state).length, 0)
  h.apply('project.paused', { reason: 'budget' })
  assert.equal(planAutomaticSessionRotations(h.state).length, 0)
  h.apply('project.resumed', {})
  assert.equal(planAutomaticSessionRotations(h.state).length, 0)
  assert.deepEqual(replayProject(h.events), h.state)
})

test('plan auto planning requires a coordinator seat, an empty objective and no existing plan run', () => {
  const h = new Harness()
  assert.deepEqual(planAutoPlanRuns(h.state), [])

  h.apply('seat.bound', {
    seatId: 'seat_coord',
    sessionId: 'session_coord',
    label: 'Coordinator',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  assert.deepEqual(planAutoPlanRuns(h.state), [{ objectiveId: 'objective_1', seatId: 'seat_coord' }])

  h.apply('project.paused', { reason: 'test pause' })
  assert.deepEqual(planAutoPlanRuns(h.state), [])
  h.apply('project.resumed', { reason: 'test resume' })
  assert.deepEqual(planAutoPlanRuns(h.state), [{ objectiveId: 'objective_1', seatId: 'seat_coord' }])

  addItem(h, 'item_existing')
  assert.deepEqual(planAutoPlanRuns(h.state), [])

  const h2 = new Harness()
  h2.apply('seat.bound', {
    seatId: 'seat_coord',
    sessionId: 'session_coord',
    label: 'Coordinator',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  h2.apply('plan.requested', {
    objectiveId: 'objective_1',
    planRunId: 'plan_run_1',
    seatId: 'seat_coord',
  })
  assert.deepEqual(planAutoPlanRuns(h2.state), [])
  h2.apply('objective.created', { id: 'objective_2', title: 'Second goal', brief: '', risk: 'low' })
  assert.deepEqual(planAutoPlanRuns(h2.state), [])
  h2.apply('seat.bound', {
    seatId: 'seat_coord_2',
    sessionId: 'session_coord_2',
    label: 'Coordinator 2',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  assert.deepEqual(planAutoPlanRuns(h2.state), [{ objectiveId: 'objective_2', seatId: 'seat_coord_2' }])
  assert.deepEqual(replayProject(h2.events), h2.state)
})

test('a plan run accepts a coordinator plan and settles after the same command batch', () => {
  const h = new Harness()
  h.apply('seat.bound', {
    seatId: 'seat_coord',
    sessionId: 'session_coord',
    label: 'Coordinator',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  h.apply('plan.requested', {
    objectiveId: 'objective_1',
    planRunId: 'plan_run_1',
    seatId: 'seat_coord',
  })
  assert.equal(h.state.runs.plan_run_1.kind, 'plan')
  assert.equal(h.state.runs.plan_run_1.workItemId, null)
  assert.equal(h.state.runs.plan_run_1.objectiveId, 'objective_1')
  assert.equal(h.state.runs.plan_run_1.state, 'queued')
  throwsCode(
    () => h.apply('plan.requested', {
      objectiveId: 'objective_1',
      planRunId: 'plan_run_2',
      seatId: 'seat_coord',
    }),
    'invalid_transition',
  )
  h.apply('run.dispatching', { runId: 'plan_run_1' })
  h.apply('run.delivered', { runId: 'plan_run_1', deliveryId: 'effect_deliver_plan_run_1' })
  h.apply('run.activated', { runId: 'plan_run_1' })

  h.apply('plan.accepted', {
    planRunId: 'plan_run_1',
    planId: 'plan_1',
    objectiveId: 'objective_1',
    items: [planItem('a', { requiredRole: 'backend', workItemId: 'wi_a' })],
  }, { actor: { kind: 'agent', id: 'session_coord' } })
  assert.equal(h.state.runs.plan_run_1.state, 'reported')
  assert.equal(h.state.runs.plan_run_1.planId, 'plan_1')
  assert.equal(h.state.plans.plan_1.objectiveId, 'objective_1')
  assert.equal(h.state.workItems.wi_a.title, 'Work a')
  assert.equal(h.state.workItems.wi_a.state, 'ready')

  h.apply('run.settled', { runId: 'plan_run_1' })
  assert.equal(h.state.runs.plan_run_1.state, 'settled')
  assertProjectInvariants(h.state)
  assert.deepEqual(replayProject(h.events), h.state)
})

test('rejected plans count revisions, fail at the limit and allow an explicit retry', () => {
  const h = new Harness()
  h.apply('seat.bound', {
    seatId: 'seat_coord',
    sessionId: 'session_coord',
    label: 'Coordinator',
    roles: ['coordinator'],
    capacity: { maxRuns: 1 },
  })
  h.apply('plan.requested', {
    objectiveId: 'objective_1',
    planRunId: 'plan_run_1',
    seatId: 'seat_coord',
  })
  h.apply('run.dispatching', { runId: 'plan_run_1' })
  h.apply('run.delivered', { runId: 'plan_run_1', deliveryId: 'effect_deliver_plan_run_1' })
  h.apply('run.activated', { runId: 'plan_run_1' })
  const issues = [{ path: 'items[0].acceptanceCriteria', code: 'empty_acceptance_criteria', message: '至少一条验收标准' }]
  for (let attempt = 1; attempt < PLAN_LIMITS.maxRevisions; attempt += 1) {
    h.apply('plan.rejected', { planRunId: 'plan_run_1', issues }, { actor: { kind: 'agent', id: 'session_coord' } })
    assert.equal(h.state.runs.plan_run_1.state, 'active')
    assert.equal(h.state.runs.plan_run_1.planRejections, attempt)
  }
  h.apply('plan.rejected', { planRunId: 'plan_run_1', issues }, { actor: { kind: 'agent', id: 'session_coord' } })
  assert.equal(h.state.runs.plan_run_1.state, 'failed')
  assert.equal(h.state.runs.plan_run_1.error.code, 'plan_revisions_exhausted')
  assert.equal(h.state.runs.plan_run_1.planRejections, PLAN_LIMITS.maxRevisions)
  assert.deepEqual(planAutoPlanRuns(h.state), [])

  // The owner retry succeeds after the failed run, without a seatId, by
  // selecting the available coordinator deterministically.
  h.apply('plan.requested', {
    objectiveId: 'objective_1',
    planRunId: 'plan_run_2',
  })
  assert.equal(h.state.runs.plan_run_2.state, 'queued')
  assert.equal(h.state.runs.plan_run_2.attemptNo, 2)
  assert.equal(h.state.runs.plan_run_2.seatId, 'seat_coord')
  assertProjectInvariants(h.state)
  assert.deepEqual(replayProject(h.events), h.state)
})

test('claim mode validates actor, seat, capacity, pause and lease release', () => {
  const h = new Harness()
  addItem(h, 'item_a', { requiredRole: 'backend' })
  addItem(h, 'item_b', { requiredRole: 'backend' })
  h.apply('policy.updated', {
    assignment: { mode: 'claim', claimTimeoutMs: 30_000 },
  })
  assert.deepEqual(planAutoAssignments(h.state), [])

  throwsCode(
    () => h.apply('workItem.claimed', {
      id: 'item_a',
      runId: 'run_wrong_actor',
      seatId: 'seat_exec',
    }, { actor: { kind: 'agent', id: 'session_reviewer' } }),
    'not_your_seat',
  )
  throwsCode(
    () => h.apply('workItem.claimed', {
      id: 'item_a',
      runId: 'run_wrong_role',
      seatId: 'seat_reviewer',
    }, { actor: { kind: 'agent', id: 'session_reviewer' } }),
    'capability_mismatch',
  )

  h.apply('project.paused', { reason: 'claim test' })
  throwsCode(
    () => h.apply('workItem.claimed', {
      id: 'item_a',
      runId: 'run_paused',
      seatId: 'seat_exec',
    }, { actor: { kind: 'agent', id: 'session_exec' } }),
    'invalid_transition',
  )
  h.apply('project.resumed', {})

  const claimed = h.apply('workItem.claimed', {
    id: 'item_a',
    runId: 'run_a',
    seatId: 'seat_exec',
  }, { actor: { kind: 'agent', id: 'session_exec' } })
  assert.equal(h.state.workItems.item_a.state, 'assigned')
  assert.equal(h.state.workItems.item_a.assigneeSeatId, 'seat_exec')
  assert.equal(h.state.runs.run_a.state, 'queued')
  assert.equal(h.state.seats.seat_exec.sessionWorkItemId, 'item_a')
  assert.equal(
    Date.parse(h.state.runs.run_a.claimExpiresAt) - Date.parse(claimed.at),
    30_000,
  )
  assert.deepEqual(planAutoAssignments(h.state), [])

  throwsCode(
    () => h.apply('workItem.claimed', {
      id: 'item_b',
      runId: 'run_b',
      seatId: 'seat_exec',
    }, { actor: { kind: 'agent', id: 'session_exec' } }),
    'capacity_exceeded',
  )

  h.apply('timer.fired', {
    timerId: 'timer_claim_a',
    kind: 'claim.expire',
    refId: 'run_a',
    sessionIdle: false,
  })
  assert.equal(h.state.runs.run_a.state, 'queued')
  h.apply('timer.fired', {
    timerId: 'timer_claim_a',
    kind: 'claim.expire',
    refId: 'run_a',
    sessionIdle: true,
  })
  assert.equal(h.state.runs.run_a.state, 'cancelled')
  assert.equal(h.state.runs.run_a.cancellationReason, 'claim_expired')
  assert.equal(h.state.workItems.item_a.state, 'ready')
  assert.equal(h.state.workItems.item_a.waitingOn.kind, 'assignment')
  assert.equal(h.state.seats.seat_exec.sessionWorkItemId, null)

  h.apply('workItem.claimed', {
    id: 'item_a',
    runId: 'run_a2',
    seatId: 'seat_exec',
  }, { actor: { kind: 'agent', id: 'session_exec' } })
  assert.equal(h.state.runs.run_a2.attemptNo, 2)
  assert.equal(h.state.workItems.item_a.state, 'assigned')

  const concurrency = new Harness()
  addItem(concurrency, 'item_c', { requiredRole: 'backend' })
  addItem(concurrency, 'item_d', { requiredRole: 'backend' })
  concurrency.apply('policy.updated', {
    assignment: { mode: 'claim' },
    budgets: { project: { maxConcurrentRuns: 1 } },
  })
  concurrency.apply('seat.rolesUpdated', {
    seatId: 'seat_exec',
    capacity: { maxRuns: 2 },
  })
  concurrency.apply('workItem.claimed', {
    id: 'item_c',
    runId: 'run_c',
    seatId: 'seat_exec',
  }, { actor: { kind: 'agent', id: 'session_exec' } })
  throwsCode(
    () => concurrency.apply('workItem.claimed', {
      id: 'item_d',
      runId: 'run_d',
      seatId: 'seat_exec',
    }, { actor: { kind: 'agent', id: 'session_exec' } }),
    'capacity_exceeded',
  )

  const auto = new Harness()
  addItem(auto, 'item_e', { requiredRole: 'backend' })
  throwsCode(
    () => auto.apply('workItem.claimed', {
      id: 'item_e',
      runId: 'run_e',
      seatId: 'seat_exec',
    }, { actor: { kind: 'agent', id: 'session_exec' } }),
    'invalid_transition',
  )

  const legacy = new Harness()
  delete legacy.state.policy.assignment.claimTimeoutMs
  assertProjectInvariants(legacy.state)
  assert.deepEqual(assignmentPolicyOf(legacy.state.policy), {
    mode: 'auto',
    claimTimeoutMs: 120_000,
  })
  legacy.apply('policy.updated', { assignment: { mode: 'claim' } })
  assert.deepEqual(assignmentPolicyOf(legacy.state.policy), {
    mode: 'claim',
    claimTimeoutMs: 120_000,
  })
})

test('work item phase is validated on creation and plans and survives replay', () => {
  const h = new Harness()
  addItem(h, 'item_phase', { requiredRole: 'backend', phase: 'design' })
  assert.equal(h.state.workItems.item_phase.phase, 'design')
  throwsCode(
    () => addItem(h, 'item_blank_phase', { phase: '   ' }),
    'invalid_payload',
  )
  throwsCode(
    () => addItem(h, 'item_long_phase', { phase: 'x'.repeat(PLAN_LIMITS.maxPhaseLength + 1) }),
    'invalid_payload',
  )
  const issues = invalidPlanIssues(h, {
    planId: 'plan_bad_phase',
    objectiveId: 'objective_1',
    items: [planItem('bad_phase', { phase: 42 })],
  })
  expectPlanIssue(issues, 'invalid_type', 'items[0].phase')

  const planned = new Harness()
  planned.apply('plan.accepted', {
    planId: 'plan_phase',
    objectiveId: 'objective_1',
    items: [planItem('phase_item', { phase: ' build ' })],
  })
  assert.equal(planned.state.workItems.wi_phase_item.phase, 'build')
  assertProjectInvariants(planned.state)
  assert.deepEqual(replayProject(planned.events), planned.state)
})

test('session policy agent preset is optional and validated during partial updates', () => {
  const h = new Harness()
  assert.equal(sessionPolicyOf(h.state.policy).agentPreset, null)
  h.apply('policy.updated', { sessions: { agentPreset: ' standard ' } })
  assert.equal(h.state.policy.sessions.agentPreset, 'standard')
  assert.equal(sessionPolicyOf(h.state.policy).agentPreset, 'standard')
  throwsCode(
    () => h.apply('policy.updated', { sessions: { agentPreset: 7 } }),
    'invalid_payload',
  )
  throwsCode(
    () => h.apply('policy.updated', { sessions: { agentPreset: 'x'.repeat(81) } }),
    'invalid_payload',
  )
  h.apply('policy.updated', { sessions: { agentPreset: null } })
  assert.equal(h.state.policy.sessions.agentPreset, null)
  const legacy = new Harness()
  delete legacy.state.policy.sessions.agentPreset
  assertProjectInvariants(legacy.state)
  assert.equal(sessionPolicyOf(legacy.state.policy).agentPreset, null)
})

test('automatic seat creation stops at pause, budget exhaustion and replaces only missing roles', () => {
  const h = new Harness()
  addItem(h, 'item_frontend', { requiredRole: 'frontend' })
  h.apply('policy.updated', {
    assignment: { mode: 'auto' },
    sessions: { autoCreateSeats: true },
  })
  assert.deepEqual(planAutoSeatCreation(h.state).map(plan => plan.roleId), ['frontend'])
  h.apply('project.paused', { reason: 'pause boundary' })
  assert.deepEqual(planAutoSeatCreation(h.state), [])
  h.apply('project.resumed', {})
  h.apply('budget.sampled', { samples: [{ seatId: 'seat_exec', tokenTotal: 0 }] })
  h.apply('budget.sampled', { samples: [{ seatId: 'seat_exec', tokenTotal: 2_000_000 }] })
  assert.equal(budgetStatus(h.state).exhausted, true)
  assert.deepEqual(planAutoSeatCreation(h.state), [])
  assert.deepEqual(planAutomaticSessionRotations(h.state), [])
})

test('perPhase rotation falls back to run boundaries for work items without phases', () => {
  const h = new Harness()
  h.apply('policy.updated', {
    assignment: { mode: 'manual' },
    sessions: { rotationMode: 'perPhase', allowReplacement: true },
  })
  addItem(h, 'item_no_phase', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_no_phase', runId: 'run_no_phase', seatId: 'seat_exec' })
  assert.equal(h.state.seats.seat_exec.sessionPhase, null)
  h.apply('workItem.cancelled', { id: 'item_no_phase', reason: 'legacy boundary' })
  addItem(h, 'item_no_phase_2', { requiredRole: 'backend' })
  assert.deepEqual(planAutomaticSessionRotations(h.state).map(plan => [plan.seatId, plan.reason]), [
    ['seat_exec', 'per_phase'],
  ])
})

test('automatic engine persists hourly counters, ignores idempotent replays and prunes old buckets', () => {
  const h = new Harness()
  addItem(h, 'item_1', { requiredRole: 'backend' })
  finishAcceptedItem(h, 'item_1', 'run_1', 'review_1')
  const firstHour = '2026-01-01T00'
  assert.deepEqual(h.state.autoEngine.hours[firstHour], { assigned: 1, reported: 1, reviewed: 1 })

  // Replaying the same report idempotency key advances the log but is a no-op
  // for the counters.
  h.apply('run.reported', {
    runId: 'run_1',
    report: {
      status: 'done',
      summary: 'implemented',
      artifacts: [{ path: 'evidence.txt' }],
      checks: [{ name: 'acceptance', status: 'pass' }],
      idempotencyKey: 'report:run_1',
    },
  })
  assert.deepEqual(h.state.autoEngine.hours[firstHour], { assigned: 1, reported: 1, reviewed: 1 })

  addItem(h, 'item_2', { requiredRole: 'backend' })
  h.apply('workItem.assigned', { id: 'item_2', runId: 'run_2', seatId: 'seat_exec' }, {
    at: '2026-01-03T01:00:00.000Z',
  })
  assert.deepEqual(Object.keys(h.state.autoEngine.hours), ['2026-01-03T01'])
  assert.deepEqual(h.state.autoEngine.hours['2026-01-03T01'], { assigned: 1, reported: 0, reviewed: 0 })
  assertProjectInvariants(h.state)

  const bad = structuredClone(h.state)
  bad.autoEngine.hours['2026-01-03T01'].reviewed = -1
  throwsCode(() => assertProjectInvariants(bad), 'invariant_violation')
})

test('task type inference is deterministic, title-first and never overrides explicit types', () => {
  assert.equal(inferTaskType('Deploy the API to production'), 'deploy')
  assert.equal(inferTaskType('Fix login bug', 'Update docs afterwards'), 'fix')
  assert.equal(inferTaskType('Update docs', 'Migrate the database schema'), 'docs')
  assert.equal(inferTaskType('发布到生产环境'), 'deploy')
  assert.equal(inferTaskType('Refactor module'), 'refactor')
  assert.equal(inferTaskType('Unclear activity'), null)
  assert.equal(effectiveTaskType({ title: 'Deploy release', taskType: 'refactor' }), 'refactor')
  assert.equal(effectiveTaskType({ title: 'Deploy release', brief: '' }), 'deploy')

  const h = new Harness()
  addItem(h, 'item_inferred', { requiredRole: 'backend' })
  addItem(h, 'item_explicit', { requiredRole: 'backend', title: 'Deploy release', taskType: 'refactor' })
  assert.equal(h.state.workItems.item_inferred.taskType, null)
  assert.equal(effectiveTaskType(h.state.workItems.item_inferred), null)

  const inferred = new Harness()
  inferred.apply('workItem.created', {
    id: 'item_deploy',
    objectiveId: 'objective_1',
    title: 'Deploy the API to production',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
    paths: ['src/api/', 'infra/*.yml'],
    actions: ['deploy', 'write'],
  })
  assert.equal(inferred.state.workItems.item_deploy.taskType, 'deploy')
  assert.deepEqual(inferred.state.workItems.item_deploy.paths, ['src/api/', 'infra/*.yml'])
  assert.deepEqual(inferred.state.workItems.item_deploy.actions, ['deploy', 'write'])
  assertProjectInvariants(inferred.state)
})

test('work item paths and actions are validated and scoped constraints respect them', () => {
  const h = new Harness()
  throwsCode(() => addItem(h, 'item_escape', { paths: ['../secrets.txt'] }), 'invalid_payload')
  throwsCode(() => addItem(h, 'item_absolute', { paths: ['/etc/passwd'] }), 'invalid_payload')
  throwsCode(() => addItem(h, 'item_dup', { paths: ['src/a.js', 'src/a.js'] }), 'invalid_payload')
  throwsCode(() => addItem(h, 'item_bad_action', { actions: [''] }), 'invalid_payload')

  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_require_action',
      type: 'require',
      title: 'Write changes require tests',
      scope: { actions: ['write'] },
      requiredChecks: ['tests'],
    },
  })
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_gate_path',
      type: 'gate',
      title: 'Infra changes need approval',
      gateStage: 'execution',
      scope: { paths: ['infra/*'] },
    },
  })
  addItem(h, 'item_infra', { requiredRole: 'backend', paths: ['infra/main.tf'], actions: ['write'] })
  addItem(h, 'item_readme', { requiredRole: 'backend', paths: ['README.md'], actions: ['read'] })
  const requireConstraint = h.state.project.constraints.find(constraint => constraint.id === 'constraint_require_action')
  const gateConstraint = h.state.project.constraints.find(constraint => constraint.id === 'constraint_gate_path')
  assert.equal(constraintAppliesToWorkItem(requireConstraint, h.state.workItems.item_infra), true)
  assert.equal(constraintAppliesToWorkItem(requireConstraint, h.state.workItems.item_readme), false)
  assert.equal(constraintAppliesToWorkItem(gateConstraint, h.state.workItems.item_infra), true)
  assert.equal(constraintAppliesToWorkItem(gateConstraint, h.state.workItems.item_readme), false)
  assert.equal(h.state.workItems.item_infra.state, 'waiting_human')
  assert.equal(h.state.workItems.item_readme.state, 'ready')

  const invalid = structuredClone(h.state)
  invalid.workItems.item_infra.paths = ['../escape']
  throwsCode(() => assertProjectInvariants(invalid), 'invariant_violation')
})

test('deny tool guard matches nested actions, multi-path arguments and patch headers', () => {
  const h = new Harness()
  h.apply('constraint.created', {
    constraint: {
      id: 'constraint_deny_secrets',
      type: 'deny',
      title: 'No secrets writes',
      scope: { roles: ['backend'], actions: ['apply_patch', 'delete'], paths: ['secrets/*'] },
      tool: '*',
      argument: 'path',
      pattern: '*',
    },
  })
  const constraints = h.state.project.constraints
  assert.match(
    constraintGuardReason(constraints, ['backend'], 'apply_patch', {
      patch: '*** Begin Patch\n*** Update File: secrets/key.txt\n@@\n-a\n+b\n*** End Patch',
    }),
    /No secrets writes/,
  )
  assert.match(
    constraintGuardReason(constraints, ['backend'], 'apply_patch', {
      patch: '--- a/secrets/key.txt\n+++ b/secrets/key.txt\n@@\n-a\n+b',
    }),
    /No secrets writes/,
  )
  assert.match(
    constraintGuardReason(constraints, ['backend'], 'edit', {
      action: 'delete',
      files: [{ path: 'README.md' }, { path: 'secrets/key.txt' }],
    }),
    /No secrets writes/,
  )
  assert.equal(
    constraintGuardReason(constraints, ['backend'], 'write', {
      action: 'update',
      file_path: 'secrets/key.txt',
    }),
    undefined,
  )
  assert.equal(
    constraintGuardReason(constraints, ['backend'], 'edit', {
      action: 'delete',
      files: [{ path: 'README.md' }, { path: 'src/app.js' }],
    }),
    undefined,
  )
})
