import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createEmptyState,
  applyEvent,
  replayProject,
  assertProjectInvariants,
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
      actor: { kind: 'owner', id: 'owner' },
      at: new Date(Date.UTC(2026, 0, 1) + seq * 1000).toISOString(),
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
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
    parentId: null,
    ...overrides,
  })
  return id
}

function executeToReportDone(h, itemId, runId, { summary = 'implemented', artifacts = [] } = {}) {
  h.apply('workItem.assigned', { id: itemId, runId, seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId })
  h.apply('run.delivered', { runId })
  h.apply('run.activated', { runId })
  h.apply('run.reported', {
    runId,
    report: { status: 'done', summary, artifacts, idempotencyKey: 'report:' + runId },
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
      idempotencyKey: 'report_1',
    },
  })
  item = h.state.workItems.item_1
  assert.equal(item.state, 'review')
  assert.deepEqual(item.waitingOn, { kind: 'review', reason: 'report_done' })
  assert.equal(h.state.runs.run_1.state, 'reported')
  assert.equal(h.state.reports.run_1.status, 'done')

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

test('duplicate event and duplicate report are idempotent', () => {
  const h = new Harness()
  addItem(h, 'item_1')
  h.apply('workItem.assigned', { id: 'item_1', runId: 'run_1', seatId: 'seat_exec' })
  h.apply('run.dispatching', { runId: 'run_1' })
  h.apply('run.delivered', { runId: 'run_1' })
  h.apply('run.activated', { runId: 'run_1' })

  const reportEvent = h.apply('run.reported', {
    runId: 'run_1',
    report: { status: 'done', summary: 'done', artifacts: [], idempotencyKey: 'report_1' },
  })
  const afterReport = h.state
  assert.equal(applyEvent(afterReport, reportEvent), afterReport)

  const duplicateReport = h.event('run.reported', {
    runId: 'run_1',
    report: { status: 'done', summary: 'done', artifacts: [], idempotencyKey: 'report_1' },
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
      report: { status: 'done', summary: 'changed', artifacts: [], idempotencyKey: 'another_key' },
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
    report: { status: 'done', summary: 'done', artifacts: [], idempotencyKey: 'report_1' },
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

test('execution failures retry until the policy limit and then escalate', () => {
  const h = new Harness()
  addItem(h, 'item_retry')

  const attempt = (runId, activate) => {
    h.apply('workItem.assigned', { id: 'item_retry', runId, seatId: 'seat_exec' })
    h.apply('run.dispatching', { runId })
    h.apply('run.delivered', { runId })
    if (activate) h.apply('run.activated', { runId })
    h.apply('run.failed', { runId, error: 'boom', retryable: true })
  }

  attempt('run_retry_1', false)
  assert.equal(h.state.workItems.item_retry.state, 'ready')
  assert.deepEqual(h.state.workItems.item_retry.waitingOn, { kind: 'assignment', reason: 'retry' })
  assert.equal(h.state.workItems.item_retry.retryCount, 1)
  assert.equal(h.state.runs.run_retry_1.state, 'failed')
  assert.equal(h.state.runs.run_retry_1.attemptNo, 1)

  attempt('run_retry_2', false)
  assert.equal(h.state.workItems.item_retry.state, 'ready')
  assert.equal(h.state.workItems.item_retry.retryCount, 2)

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
