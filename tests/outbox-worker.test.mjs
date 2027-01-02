import test from 'node:test'
import assert from 'node:assert/strict'
import { CoreService } from '../host/core-service.js'
import { OutboxWorker } from '../host/application/outbox-worker.js'
import { TimerManager } from '../host/application/timer-manager.js'
import {
  buildWorkOrder,
  buildWorkOrderForRun,
  buildWorkOrderText,
  renderWorkOrderText,
} from '../host/application/work-order.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

async function setup({ manual = false } = {}) {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_outbox',
    projectName: 'Outbox project',
    rootPath: '/tmp/outbox-project',
  })
  await engine.open()
  let view = await engine.bootstrap()
  const session = await sessions.createSession({ cwd: '/tmp/outbox-project', agentPreset: 'standard' })
  const objective = await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_outbox_objective',
    expectedRevision: view.revision,
    payload: { title: 'Outbox goal', brief: '', risk: 'low' },
  })
  const seat = await engine.submitCommand({
    type: 'seat.bind',
    operationId: 'op_outbox_seat',
    expectedRevision: objective.revision,
    payload: {
      seatId: 'seat_exec',
      sessionId: session.sessionId,
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    },
  })
  const mode = manual
    ? await engine.submitCommand({
        type: 'policy.update',
        operationId: 'op_outbox_manual',
        expectedRevision: seat.revision,
        payload: { assignment: { mode: 'manual' } },
      })
    : seat
  const item = await engine.submitCommand({
    type: 'workItem.create',
    operationId: 'op_outbox_item',
    expectedRevision: mode.revision,
    payload: {
      objectiveId: objective.data.objectiveId,
      title: 'Deliverable item',
      brief: 'Work from the session matrix outbox.',
      acceptanceCriteria: ['acceptance evidence', 'clear report'],
      requiredRole: 'backend',
      requiredCapabilities: [],
      dependencies: [],
      risk: 'medium',
      requiresApproval: false,
    },
  })
  let assignment
  if (manual) {
    assignment = await engine.submitCommand({
      type: 'workItem.assign',
      operationId: 'op_outbox_assign',
      expectedRevision: item.revision,
      payload: { id: item.data.workItemId, seatId: 'seat_exec' },
    })
  } else {
    assignment = { data: item.data.autoAssignments[0] }
  }
  view = await engine.bootstrap()
  const runId = assignment.data.runId
  const effect = view.outbox.find(entry => entry.payload?.runId === runId)
  assert.ok(effect)
  return { storageDomain, sessions, engine, session, objective, seat, item, view, runId, effect }
}

test('OutboxWorker delivers a queued run, records a receipt and does not duplicate', async () => {
  const context = await setup()
  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    intervalMs: 20,
    promptTimeoutMs: 500,
  })
  assert.equal(context.effect.state, 'pending')
  assert.equal(context.effect.attempts, 0)

  const processed = await worker.tick()
  assert.equal(processed, 1)
  assert.equal(worker.lastError, null)
  const prompts = context.sessions.calls.filter(call => call.method === 'promptText')
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].sessionId, context.session.sessionId)
  assert.equal(prompts[0].mode, 'queue')
  assert.equal(prompts[0].requestId, 'smn-deliver:' + context.effect.id)
  assert.match(prompts[0].text, /\[Session Matrix 工作单\]/)
  assert.match(prompts[0].text, /workItemId: /)
  assert.match(prompts[0].text, /acceptanceCriteria:/)
  assert.match(prompts[0].text, /acceptance evidence/)
  assert.match(prompts[0].text, /expectedTool: matrix_work/)

  let view = await context.engine.bootstrap()
  let effect = view.outbox.find(entry => entry.id === context.effect.id)
  assert.equal(effect.state, 'done')
  assert.equal(effect.attempts, 1)
  assert.equal(effect.leaseUntil, null)
  let run = view.snapshot.runs[context.runId]
  assert.equal(run.state, 'delivered')
  assert.equal(run.deliveryId, context.effect.id)
  assert.equal(run.messageId, 'message_1')
  assert.equal(run.receiptSeq, 1)
  assert.equal(view.snapshot.workItems[context.item.data.workItemId].state, 'assigned')

  assert.equal(await worker.tick(), 0)
  assert.equal(context.sessions.calls.filter(call => call.method === 'promptText').length, 1)
  view = await context.engine.bootstrap()
  effect = view.outbox.find(entry => entry.id === context.effect.id)
  run = view.snapshot.runs[context.runId]
  assert.equal(effect.state, 'done')
  assert.equal(run.state, 'delivered')
})

test('OutboxWorker reconciles an in-flight delivery from session history without prompting again', async () => {
  const context = await setup()
  await context.engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'simulate_claim_before_crash',
    payload: { runId: context.runId, leaseMs: 5000 },
  })
  const requestId = 'smn-deliver:' + context.effect.id
  await context.sessions.promptText({
    sessionId: context.session.sessionId,
    text: 'already accepted before local receipt',
    mode: 'queue',
    requestId,
  })
  const promptsBefore = context.sessions.calls.filter(call => call.method === 'promptText').length
  assert.equal(promptsBefore, 1)

  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    promptTimeoutMs: 500,
  })
  assert.equal(await worker.tick(), 1)
  assert.equal(context.sessions.calls.filter(call => call.method === 'promptText').length, promptsBefore)
  let view = await context.engine.bootstrap()
  const effect = view.outbox.find(entry => entry.id === context.effect.id)
  const run = view.snapshot.runs[context.runId]
  assert.equal(effect.state, 'done')
  assert.equal(run.state, 'delivered')
  assert.equal(run.messageId, 'message_1')
  assert.equal(run.receiptSeq, 1)
})

test('OutboxWorker redelivers an in-flight effect with the same request id when history has no receipt', async () => {
  const context = await setup()
  await context.engine.submitInternal({
    type: 'run.dispatching',
    operationId: 'simulate_claim_before_prompt',
    payload: { runId: context.runId, leaseMs: 5000 },
  })
  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    promptTimeoutMs: 500,
  })
  assert.equal(await worker.tick(), 1)
  const prompts = context.sessions.calls.filter(call => call.method === 'promptText')
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].requestId, 'smn-deliver:' + context.effect.id)
  const view = await context.engine.bootstrap()
  const effect = view.outbox.find(entry => entry.id === context.effect.id)
  assert.equal(effect.state, 'done')
  assert.equal(effect.attempts, 2)
  assert.equal(view.snapshot.runs[context.runId].state, 'delivered')
})

test('OutboxWorker records a delivery failure, waits for backoff and manual mode leaves the retry unassigned', async () => {
  const context = await setup({ manual: true })
  context.sessions.promptText = async () => {
    const error = new Error('session busy')
    error.code = 'session/agent-busy'
    throw error
  }
  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    promptTimeoutMs: 500,
  })
  assert.equal(await worker.tick(), 1)
  assert.equal(worker.lastError, null)
  let view = await context.engine.bootstrap()
  const effect = view.outbox.find(entry => entry.id === context.effect.id)
  const run = view.snapshot.runs[context.runId]
  assert.equal(effect.state, 'failed')
  assert.match(effect.lastError, /session busy/)
  assert.equal(run.state, 'failed')
  assert.equal(run.error.code, 'session/agent-busy')
  const item = view.snapshot.workItems[context.item.data.workItemId]
  assert.equal(item.state, 'ready')
  assert.equal(item.waitingOn.kind, 'retry')
  assert.equal(item.waitingOn.refId, context.runId)
  assert.equal(item.retryCount, 1)
  assert.equal(view.timers.some(timer => timer.kind === 'run.retry' && timer.refId === context.runId), true)

  const timers = new TimerManager({
    core: context.engine,
    sessions: context.sessions,
    clock: () => '2099-01-01T00:00:00.000Z',
    promptTimeoutMs: 500,
  })
  assert.equal(await timers.tick(), 1)
  view = await context.engine.bootstrap()
  const retried = view.snapshot.workItems[context.item.data.workItemId]
  assert.equal(retried.state, 'ready')
  assert.equal(retried.waitingOn.kind, 'assignment')
  assert.equal(Object.values(view.snapshot.runs).length, 1)
})

test('OutboxWorker retries a retryable failure after the backoff timer fires in auto mode', async () => {
  const context = await setup()
  const originalPrompt = context.sessions.promptText.bind(context.sessions)
  let promptAttempts = 0
  context.sessions.promptText = async request => {
    promptAttempts += 1
    if (promptAttempts === 1) {
      const error = new Error('temporary delivery failure')
      error.code = 'session/agent-busy'
      throw error
    }
    return await originalPrompt(request)
  }
  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    promptTimeoutMs: 500,
  })
  assert.equal(await worker.tick(), 1)
  assert.equal(promptAttempts, 1)
  let view = await context.engine.bootstrap()
  const waiting = view.snapshot.workItems[context.item.data.workItemId]
  assert.equal(waiting.state, 'ready')
  assert.equal(waiting.waitingOn.kind, 'retry')
  assert.equal(waiting.waitingOn.refId, context.runId)
  assert.equal(view.timers.some(timer => timer.kind === 'run.retry' && timer.refId === context.runId), true)

  const timers = new TimerManager({
    core: context.engine,
    sessions: context.sessions,
    clock: () => '2099-01-01T00:00:00.000Z',
    promptTimeoutMs: 500,
  })
  assert.equal(await timers.tick(), 1)
  assert.equal(await worker.tick(), 1)
  assert.equal(promptAttempts, 2)
  view = await context.engine.bootstrap()
  const runs = Object.values(view.snapshot.runs).sort((left, right) => left.attemptNo - right.attemptNo)
  assert.equal(runs.length, 2)
  assert.equal(runs[0].state, 'failed')
  assert.equal(runs[0].error.code, 'session/agent-busy')
  assert.equal(runs[1].state, 'delivered')
  assert.equal(runs[1].attemptNo, 2)
  const oldEffect = view.outbox.find(effect => effect.id === context.effect.id)
  const newEffect = view.outbox.find(effect => effect.payload?.runId === runs[1].id)
  assert.equal(oldEffect.state, 'failed')
  assert.match(oldEffect.lastError, /temporary delivery failure/)
  assert.equal(newEffect.state, 'done')
  assert.equal(newEffect.attempts, 1)
  const item = view.snapshot.workItems[context.item.data.workItemId]
  assert.equal(item.state, 'assigned')
  assert.equal(item.assigneeSeatId, 'seat_exec')
  assert.equal(item.retryCount, 1)
})

test('OutboxWorker can be started and stopped and delivers automatically', async () => {
  const context = await setup()
  const worker = new OutboxWorker({
    core: context.engine,
    sessions: context.sessions,
    intervalMs: 10,
    promptTimeoutMs: 500,
  })
  worker.start()
  try {
    const deadline = Date.now() + 2000
    let state = 'pending'
    while (Date.now() < deadline) {
      const view = await context.engine.bootstrap()
      state = view.outbox.find(entry => entry.id === context.effect.id).state
      if (state === 'done') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(state, 'done')
  } finally {
    await worker.stop()
  }
})

test('work order text includes identifiers, criteria and a bounded brief', () => {
  const text = buildWorkOrderText({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Build the thing',
      brief: 'x'.repeat(5000),
      acceptanceCriteria: ['first check', 'second check'],
      requiredRole: 'backend',
      requiredCapabilities: ['build'],
    },
    run: { id: 'run_1', kind: 'execute' },
    deliveryId: 'effect_deliver_run_1',
  })
  assert.match(text, /projectId: project_1/)
  assert.match(text, /workItemId: item_1/)
  assert.match(text, /runId: run_1/)
  assert.match(text, /deliveryId: effect_deliver_run_1/)
  assert.match(text, /expectedTool: matrix_work/)
  assert.match(text, /acceptanceCriteria:\n- first check\n- second check/)
  assert.match(text, /requiredCapabilities: build/)
  assert.match(text, /…/)
  assert.equal(text.includes('x'.repeat(1201)), false)
  const review = buildWorkOrderText({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Review the thing',
      brief: '',
      acceptanceCriteria: ['first check'],
    },
    run: { id: 'run_review', kind: 'review' },
    deliveryId: 'effect_deliver_run_review',
  })
  assert.match(review, /expectedTool: matrix_review/)
})

test('structured work orders keep the full payload separate from the bounded message', () => {
  const workOrder = buildWorkOrder({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Build the thing',
      brief: 'x'.repeat(5000),
      acceptanceCriteria: ['first check', 'second check'],
      requiredRole: 'backend',
      requiredCapabilities: ['build'],
    },
    run: { id: 'run_1', kind: 'execute' },
    deliveryId: 'effect_deliver_run_1',
  })
  assert.deepEqual(workOrder, {
    projectId: 'project_1',
    objectiveId: 'objective_1',
    workItemId: 'item_1',
    runId: 'run_1',
    deliveryId: 'effect_deliver_run_1',
    kind: 'execute',
    title: 'Build the thing',
    brief: 'x'.repeat(5000),
    acceptanceCriteria: ['first check', 'second check'],
    artifacts: [],
    reportHistory: [],
    reviewHistory: [],
    dependencies: [],
    constraints: [],
    constraintsVersion: 0,
    budget: null,
    deadline: null,
    expectedToolProtocol: 'matrix_work',
    requiredRole: 'backend',
    phase: null,
    taskType: 'build',
    paths: [],
    actions: [],
    requiredCapabilities: ['build'],
  })
  const text = renderWorkOrderText(workOrder)
  assert.match(text, /expectedTool: matrix_work/)
  assert.match(text, /完成汇报必须填写 summary、至少 1 条 artifacts\[\] 与至少 1 条 checks\[\]/)
  assert.match(text, /status=blocked 与 blockedReason/)
  assert.equal(text.includes('x'.repeat(1201)), false)

  const review = buildWorkOrder({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Review the thing',
      brief: '',
      acceptanceCriteria: ['first check'],
    },
    run: { id: 'run_review', kind: 'review' },
    deliveryId: 'effect_deliver_run_review',
  })
  assert.equal(review.expectedToolProtocol, 'matrix_review')
  const plan = buildWorkOrder({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Plan the thing',
      brief: '',
      acceptanceCriteria: ['first check'],
    },
    run: { id: 'run_plan', kind: 'plan' },
    deliveryId: 'effect_deliver_run_plan',
  })
  assert.equal(plan.expectedToolProtocol, 'matrix_plan')
})

test('work orders render constraint ids, requirements and review-required instructions', () => {
  const workOrder = buildWorkOrder({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Constrained work',
      brief: '',
      acceptanceCriteria: ['first check'],
      requiredRole: 'backend',
    },
    run: { id: 'run_1', kind: 'execute' },
    constraints: [
      {
        id: 'constraint_deny',
        type: 'deny',
        title: 'No temp deletes',
        tool: 'bash',
        argument: 'command',
        pattern: 'rm -rf*',
      },
      {
        id: 'constraint_require',
        type: 'require',
        title: 'Evidence',
        requiredChecks: ['tests'],
        requiredArtifacts: ['dist/report.json'],
      },
      {
        id: 'constraint_guide',
        type: 'guideline',
        title: 'Conventions',
        description: 'Read AGENTS.md.',
        reviewRequired: true,
        docRef: { path: 'AGENTS.md' },
      },
    ],
    constraintsVersion: 5,
  })
  const text = renderWorkOrderText(workOrder)
  assert.match(text, /constraintsVersion: 5/)
  assert.match(text, /\[deny\] id=constraint_deny No temp deletes tool=bash argument=command pattern=rm -rf\*/)
  assert.match(text, /\[require\] id=constraint_require Evidence requiredChecks: tests requiredArtifacts: dist\/report\.json/)
  assert.match(text, /\[guideline\] id=constraint_guide Conventions \(评审必审\) docRef=AGENTS\.md/)
  assert.match(text, /require 约束要求的检查项必须为 pass/)

  const review = buildWorkOrder({
    project: { id: 'project_1' },
    workItem: {
      id: 'item_1',
      objectiveId: 'objective_1',
      title: 'Constrained review',
      brief: '',
      acceptanceCriteria: ['first check'],
      requiredRole: 'backend',
    },
    run: { id: 'run_review', kind: 'review' },
    constraints: [{
      id: 'constraint_guide',
      type: 'guideline',
      title: 'Conventions',
      reviewRequired: true,
    }],
    constraintsVersion: 6,
  })
  const reviewText = renderWorkOrderText(review)
  assert.match(reviewText, /\[guideline\] id=constraint_guide Conventions \(评审必审\)/)
  assert.match(reviewText, /constraintFindings\[\] 中给出 constraintId/)
})

test('review and rework work orders carry the report and prior findings', () => {
  const snapshot = {
    runs: {
      run_exec: { id: 'run_exec', workItemId: 'item_1', kind: 'execute', createdAt: '2026-03-01T00:00:01.000Z' },
      run_review: { id: 'run_review', workItemId: 'item_1', kind: 'review', createdAt: '2026-03-01T00:00:02.000Z' },
    },
    reports: {
      run_exec: {
        runId: 'run_exec',
        status: 'done',
        summary: 'first implementation',
        artifacts: [{ path: 'src/a.js', description: 'implementation' }],
        checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
        blockedReason: null,
        idempotencyKey: 'report:run_exec',
        createdAt: '2026-03-01T00:00:01.500Z',
      },
    },
    verdicts: {
      run_review: {
        runId: 'run_review',
        verdict: 'fail',
        findings: ['missing edge case', 'tests fail'],
        severity: 'medium',
        idempotencyKey: 'verdict:run_review',
        createdAt: '2026-03-01T00:00:02.500Z',
      },
    },
  }
  const baseItem = {
    id: 'item_1',
    objectiveId: 'objective_1',
    title: 'Build the thing',
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: ['build'],
    runIds: ['run_exec', 'run_review'],
  }
  const reviewOrder = buildWorkOrderForRun({
    snapshot,
    project: { id: 'project_1' },
    workItem: baseItem,
    run: { id: 'run_review', kind: 'review' },
    deliveryId: 'effect_deliver_run_review',
  })
  assert.equal(reviewOrder.expectedToolProtocol, 'matrix_review')
  assert.deepEqual(reviewOrder.artifacts, [{ path: 'src/a.js', description: 'implementation' }])
  assert.equal(reviewOrder.reportHistory.length, 1)
  assert.equal(reviewOrder.reviewHistory.length, 1)
  const reviewText = renderWorkOrderText(reviewOrder)
  assert.match(reviewText, /reportSummary: first implementation/)
  assert.match(reviewText, /reportArtifacts:\n- src\/a\.js — implementation/)
  assert.match(reviewText, /reportChecks: tests:pass/)
  assert.match(reviewText, /reviewHistory:\n- fail \(medium\): missing edge case; tests fail/)
  assert.match(reviewText, /使用 matrix_work action=read/)
  assert.match(reviewText, /matrix_review 提交 verdict=pass\/fail/)

  const reworkOrder = buildWorkOrderForRun({
    snapshot,
    project: { id: 'project_1' },
    workItem: {
      ...baseItem,
      runIds: ['run_exec', 'run_review', 'run_rework'],
    },
    run: { id: 'run_rework', kind: 'execute' },
    deliveryId: 'effect_deliver_run_rework',
  })
  assert.equal(reworkOrder.expectedToolProtocol, 'matrix_work')
  assert.deepEqual(reworkOrder.artifacts, [{ path: 'src/a.js', description: 'implementation' }])
  assert.equal(reworkOrder.reportHistory.length, 1)
  assert.equal(reworkOrder.reviewHistory.length, 1)
  const reworkText = renderWorkOrderText(reworkOrder)
  assert.match(reworkText, /本次为评审驳回后的返工/)
  assert.match(reworkText, /reviewHistory:\n- fail \(medium\): missing edge case; tests fail/)
  assert.match(reworkText, /reportSummary: first implementation/)
})

test('successor work orders carry completed dependency reports and artifacts', () => {
  const snapshot = {
    workItems: {
      item_dep: {
        id: 'item_dep',
        title: 'Build API',
        state: 'done',
        dependencies: [],
        runIds: ['run_dep'],
      },
      item_child: {
        id: 'item_child',
        title: 'Use API',
        state: 'assigned',
        dependencies: ['item_dep'],
        runIds: [],
      },
    },
    runs: {
      run_dep: {
        id: 'run_dep',
        workItemId: 'item_dep',
        kind: 'execute',
        createdAt: '2026-03-01T00:00:01.000Z',
      },
    },
    reports: {
      run_dep: {
        runId: 'run_dep',
        status: 'done',
        summary: 'API ready for consumers',
        artifacts: [{ path: 'src/api.js', description: 'API implementation' }],
        checks: [{ name: 'tests', status: 'pass' }],
        blockedReason: null,
        idempotencyKey: 'report:run_dep',
        createdAt: '2026-03-01T00:00:01.500Z',
      },
    },
  }
  const workOrder = buildWorkOrderForRun({
    snapshot,
    project: { id: 'project_1' },
    workItem: {
      ...snapshot.workItems.item_child,
      objectiveId: 'objective_1',
      brief: '',
      acceptanceCriteria: ['uses the API'],
      requiredRole: 'backend',
      requiredCapabilities: ['build'],
    },
    run: { id: 'run_child', kind: 'execute' },
    deliveryId: 'effect_deliver_run_child',
  })
  assert.equal(workOrder.dependencies.length, 1)
  assert.equal(workOrder.dependencies[0].workItemId, 'item_dep')
  assert.equal(workOrder.dependencies[0].title, 'Build API')
  assert.equal(workOrder.dependencies[0].state, 'done')
  assert.equal(workOrder.dependencies[0].latestReport.summary, 'API ready for consumers')
  assert.deepEqual(workOrder.dependencies[0].latestReport.artifacts, [
    { path: 'src/api.js', description: 'API implementation' },
  ])
  const text = renderWorkOrderText(workOrder)
  assert.match(text, /dependencies:\n- Build API \[done\] — API ready for consumers \(成果: src\/api\.js\)/)
  assert.match(text, /使用 matrix_work action=read/)
})

test('OutboxWorker delivers a coordinator plan work order without requiring a work item', async () => {
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_plan_outbox',
    projectName: 'Plan outbox project',
    rootPath: '/tmp/plan-outbox-project',
  })
  await engine.open()
  try {
    let view = await engine.bootstrap()
    const session = await sessions.createSession({ cwd: '/tmp/plan-outbox-project', agentPreset: 'standard' })
    const seat = await engine.submitCommand({
      type: 'seat.bind',
      operationId: 'op_plan_outbox_seat',
      expectedRevision: view.revision,
      payload: {
        seatId: 'seat_coord',
        sessionId: session.sessionId,
        label: 'Coordinator',
        roles: ['coordinator'],
        capacity: { maxRuns: 1 },
      },
    })
    const objective = await engine.submitCommand({
      type: 'objective.create',
      operationId: 'op_plan_outbox_objective',
      expectedRevision: seat.revision,
      payload: { title: 'Plan outbox goal', brief: 'Coordinate this goal', risk: 'medium' },
    })
    const planned = objective.data.autoPlanRuns?.[0]
    assert.ok(planned)
    const worker = new OutboxWorker({
      core: engine,
      sessions,
      intervalMs: 20,
      promptTimeoutMs: 500,
    })
    assert.equal(await worker.tick(), 1)
    const prompt = sessions.calls.find(call => call.method === 'promptText')
    assert.ok(prompt)
    assert.equal(prompt.sessionId, session.sessionId)
    assert.match(prompt.text, /\[Session Matrix 计划工作单\]/)
    assert.match(prompt.text, /expectedTool: matrix_plan/)
    assert.match(prompt.text, new RegExp('planRunId: ' + planned.planRunId))
    assert.match(prompt.text, /objectiveTitle: Plan outbox goal/)
    assert.match(prompt.text, /roleCatalog:/)
    assert.match(prompt.text, /coordinator \(plan, coordination\)/)
    assert.match(prompt.text, /revisionsRemaining: 3/)

    view = await engine.bootstrap()
    const run = view.snapshot.runs[planned.planRunId]
    assert.equal(run.state, 'delivered')
    assert.equal(run.workItemId, null)
    const effect = view.outbox.find(entry => entry.payload?.runId === planned.planRunId)
    assert.equal(effect.state, 'done')
  } finally {
    await engine.close()
  }
})
