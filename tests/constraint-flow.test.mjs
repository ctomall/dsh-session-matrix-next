import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

let operationCounter = 0

function nextOperation(prefix) {
  operationCounter += 1
  return 'm23_' + prefix + '_' + operationCounter
}

async function setup({ reviewer = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'smn-m23-'))
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: 'project_m23',
    projectName: 'M2-3 project',
    rootPath: root,
  })
  await engine.open()
  const objective = await submit(engine, 'objective.create', {
    title: 'Constraint goal',
    brief: '',
    risk: 'low',
  })
  const execSession = await sessions.createSession({ cwd: root, agentPreset: 'standard' })
  await submit(engine, 'seat.bind', {
    seatId: 'seat_exec',
    sessionId: execSession.sessionId,
    label: 'Executor',
    roles: ['backend'],
    capacity: { maxRuns: 10 },
  })
  let reviewerSession = null
  if (reviewer) {
    reviewerSession = await sessions.createSession({ cwd: root, agentPreset: 'standard' })
    await submit(engine, 'seat.bind', {
      seatId: 'seat_reviewer',
      sessionId: reviewerSession.sessionId,
      label: 'Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 10 },
    })
  }
  await submit(engine, 'policy.update', {
    budgets: { project: { maxConcurrentRuns: 20 } },
  })
  return {
    root,
    engine,
    sessions,
    execSession,
    reviewerSession,
    objectiveId: objective.data.objectiveId,
  }
}

async function cleanup(context) {
  await context.engine.close().catch(() => {})
  await rm(context.root, { recursive: true, force: true })
}

async function submit(engine, type, payload) {
  const view = await engine.bootstrap()
  return await engine.submitCommand({
    type,
    operationId: nextOperation(type.replaceAll('.', '_')),
    expectedRevision: view.revision,
    payload,
  })
}

async function addConstraint(engine, constraint) {
  const result = await submit(engine, 'constraint.create', { constraint })
  return result.data.constraintId
}

async function createItem(engine, objectiveId, title, overrides = {}) {
  return await submit(engine, 'workItem.create', {
    objectiveId,
    title,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'medium',
    requiresApproval: false,
    ...overrides,
  })
}

async function deliver(engine, runId, receiptSeq) {
  await engine.submitInternal({
    type: 'run.dispatching',
    operationId: nextOperation('dispatch'),
    payload: { runId },
  })
  await engine.submitInternal({
    type: 'run.delivered',
    operationId: nextOperation('delivered'),
    payload: {
      runId,
      deliveryId: 'effect_deliver_' + runId,
      messageId: 'message_' + runId,
      receiptSeq,
    },
  })
}

async function createAndDeliver(engine, objectiveId, title, receiptSeq = 1) {
  const item = await createItem(engine, objectiveId, title)
  const runId = item.data.autoAssignments?.[0]?.runId
  if (runId === undefined) throw new Error('item was not auto assigned')
  await deliver(engine, runId, receiptSeq)
  return { itemId: item.data.workItemId, runId }
}

const reportInput = (runId, overrides = {}) => ({
  runId,
  status: 'done',
  summary: 'implemented',
  artifacts: [{ path: 'dist/report.json', description: 'report' }],
  checks: [{ name: 'tests', status: 'pass', detail: 'pnpm test' }],
  ...overrides,
})

test('constraint CRUD is versioned, owner-only and feeds the deny tool guard', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId } = context
  try {
    const guideline = await addConstraint(engine, {
      type: 'guideline',
      title: 'Follow repository conventions',
      description: 'Read AGENTS.md before editing.',
      scope: { roles: ['backend'] },
      reviewRequired: true,
      docRef: { path: 'AGENTS.md' },
    })
    let view = await engine.bootstrap()
    assert.equal(view.snapshot.project.constraintsVersion, 1)
    assert.equal(view.snapshot.project.constraints.length, 1)
    assert.equal(view.snapshot.project.constraints[0].id, guideline)
    assert.deepEqual(view.snapshot.project.constraints[0].docRef, { path: 'AGENTS.md', hash: null })

    await assert.rejects(
      () => addConstraint(engine, {
        type: 'require',
        title: 'No requirements',
        scope: { roles: ['backend'] },
      }),
      error => error?.code === 'invalid_payload',
    )
    await assert.rejects(
      () => addConstraint(engine, {
        type: 'gate',
        title: 'Bad stage',
        gateStage: 'later',
      }),
      error => error?.code === 'invalid_payload',
    )
    await assert.rejects(
      () => addConstraint(engine, {
        type: 'deny',
        title: 'Bad role',
        scope: { roles: ['not-a-role'] },
        tool: 'bash',
      }),
      error => error?.code === 'invalid_payload',
    )

    const denyId = await addConstraint(engine, {
      type: 'deny',
      title: 'No destructive temp removal',
      description: 'Use a scoped cleanup command.',
      scope: { roles: ['backend'] },
      tool: 'bash',
      argument: 'command',
      pattern: 'rm -rf*',
    })
    view = await engine.bootstrap()
    assert.equal(view.snapshot.project.constraintsVersion, 2)
    const reason = engine.toolGuardDenial(execSession.sessionId, {
      name: 'bash',
      arguments: { command: 'rm -rf tmp/report' },
    })
    assert.match(reason, /No destructive temp removal/)
    assert.equal(engine.toolGuardDenial(execSession.sessionId, {
      name: 'bash',
      arguments: { command: 'git status' },
    }), undefined)
    assert.equal(engine.toolGuardDenial(execSession.sessionId, {
      name: 'write',
      arguments: { file_path: 'tmp/report', content: 'rm -rf' },
    }), undefined)

    await submit(engine, 'constraint.update', {
      id: denyId,
      constraint: {
        type: 'deny',
        title: 'No remove',
        scope: { roles: ['backend'] },
        tool: 'bash',
        argument: 'command',
        pattern: 'rm -rf*',
      },
    })
    await submit(engine, 'constraint.delete', { id: guideline })
    view = await engine.bootstrap()
    assert.equal(view.snapshot.project.constraintsVersion, 4)
    assert.deepEqual(view.snapshot.project.constraints.map(item => item.id), [denyId])
    assert.equal(view.snapshot.project.constraints[0].title, 'No remove')

    const item = await createItem(engine, objectiveId, 'Policy denial item')
    assert.equal(item.data.autoAssignments.length, 1)
    assert.equal(item.data.autoGated, undefined)
    // A deny constraint does not gate the item; it only guards matching tool calls.

    await assert.rejects(
      () => engine.submitAgentCommand(execSession.sessionId, {
        type: 'constraint.create',
        operationId: nextOperation('agent_constraint'),
        payload: { constraint: { type: 'guideline', title: 'agent' } },
      }),
      error => error?.code === 'invalid_command',
    )
    await assert.rejects(
      () => engine.submitInternal({
        type: 'constraint.delete',
        operationId: nextOperation('outbox_constraint'),
        payload: { id: denyId },
      }),
      error => error?.code === 'invalid_command',
    )
    await assert.rejects(
      () => engine.submitTimer({
        type: 'constraint.update',
        operationId: nextOperation('timer_constraint'),
        payload: { id: denyId, constraint: { type: 'guideline', title: 'timer' } },
      }),
      error => error?.code === 'invalid_command',
    )
  } finally {
    await cleanup(context)
  }
})

test('run snapshots keep constraints stable while new runs use the updated version', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId } = context
  try {
    const constraintId = await addConstraint(engine, {
      type: 'guideline',
      title: 'First wording',
      description: 'first',
      scope: { roles: ['backend'] },
      reviewRequired: false,
    })
    const first = await createAndDeliver(engine, objectiveId, 'First snapshot item', 1)
    const oldRead = await engine.agentWorkRead(execSession.sessionId, first.runId)
    assert.equal(oldRead.workOrder.constraintsVersion, 1)
    assert.equal(oldRead.workOrder.constraints.length, 1)
    assert.equal(oldRead.workOrder.constraints[0].title, 'First wording')
    assert.equal(oldRead.workOrder.constraints[0].id, constraintId)

    await submit(engine, 'constraint.update', {
      id: constraintId,
      constraint: {
        type: 'guideline',
        title: 'Second wording',
        description: 'second',
        scope: { roles: ['backend'] },
        reviewRequired: true,
      },
    })
    const afterUpdate = await engine.agentWorkRead(execSession.sessionId, first.runId)
    assert.equal(afterUpdate.workOrder.constraintsVersion, 1)
    assert.equal(afterUpdate.workOrder.constraints[0].title, 'First wording')

    const second = await createAndDeliver(engine, objectiveId, 'Second snapshot item', 2)
    const newRead = await engine.agentWorkRead(execSession.sessionId, second.runId)
    assert.equal(newRead.workOrder.constraintsVersion, 2)
    assert.equal(newRead.workOrder.constraints[0].title, 'Second wording')
    assert.equal(newRead.workOrder.constraints[0].reviewRequired, true)
    const text = JSON.stringify(newRead.workOrder)
    assert.match(text, /Second wording/)
  } finally {
    await cleanup(context)
  }
})

test('taskType scope filters work-order constraints', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId } = context
  try {
    await addConstraint(engine, {
      type: 'guideline',
      title: 'Deploy checklist',
      description: 'Applies only to deploy tasks.',
      scope: { roles: ['backend'], taskTypes: ['deploy'] },
      reviewRequired: false,
    })
    const deploy = await createItem(engine, objectiveId, 'Deploy item', { taskType: 'deploy' })
    const refactor = await createItem(engine, objectiveId, 'Refactor item', { taskType: 'refactor' })
    const untyped = await createItem(engine, objectiveId, 'Untyped item')
    for (const [item, seq] of [[deploy, 1], [refactor, 2], [untyped, 3]]) {
      const runId = item.data.autoAssignments?.[0]?.runId
      assert.ok(runId)
      await deliver(engine, runId, seq)
    }
    const readOf = async item => await engine.agentWorkRead(
      execSession.sessionId,
      item.data.autoAssignments[0].runId,
    )
    const deployRead = await readOf(deploy)
    const refactorRead = await readOf(refactor)
    const untypedRead = await readOf(untyped)
    assert.equal(deployRead.workOrder.constraints.some(constraint => constraint.title === 'Deploy checklist'), true)
    assert.equal(refactorRead.workOrder.constraints.some(constraint => constraint.title === 'Deploy checklist'), false)
    assert.equal(untypedRead.workOrder.constraints.some(constraint => constraint.title === 'Deploy checklist'), false)
    assert.equal(deployRead.workOrder.taskType, 'deploy')
    const view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[deploy.data.workItemId].taskType, 'deploy')
    assert.equal(view.snapshot.workItems[refactor.data.workItemId].taskType, 'refactor')
    assert.equal(view.snapshot.workItems[untyped.data.workItemId].taskType, null)
  } finally {
    await cleanup(context)
  }
})

test('deny scope actions, paths and active task type guard tool calls', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId } = context
  try {
    await addConstraint(engine, {
      type: 'deny',
      title: 'Scoped deploy deny',
      description: 'Only deploy tasks may not write secrets with write/apply tools.',
      scope: {
        roles: ['backend'],
        actions: ['write', 'apply_*'],
        paths: ['secrets/*'],
        taskTypes: ['deploy'],
      },
      tool: '*',
      argument: 'path',
      pattern: '*',
    })
    await createItem(engine, objectiveId, 'Refactor item', { taskType: 'refactor' })
    assert.equal(engine.toolGuardDenial(execSession.sessionId, {
      name: 'write',
      arguments: { file_path: 'secrets/key.txt' },
    }), undefined)
    await createItem(engine, objectiveId, 'Deploy item', { taskType: 'deploy' })
    assert.match(engine.toolGuardDenial(execSession.sessionId, {
      name: 'write',
      arguments: { file_path: 'secrets/key.txt' },
    }), /Scoped deploy deny/)
    assert.match(engine.toolGuardDenial(execSession.sessionId, {
      name: 'apply_patch',
      arguments: { file_path: 'secrets/key.txt' },
    }), /Scoped deploy deny/)
    assert.equal(engine.toolGuardDenial(execSession.sessionId, {
      name: 'read',
      arguments: { file_path: 'secrets/key.txt' },
    }), undefined)
    assert.equal(engine.toolGuardDenial(execSession.sessionId, {
      name: 'write',
      arguments: { file_path: 'src/app.js' },
    }), undefined)
  } finally {
    await cleanup(context)
  }
})

test('require constraints validate checks, artifact patterns, file existence and hashes', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId, root } = context
  try {
    await addConstraint(engine, {
      type: 'require',
      title: 'Acceptance evidence',
      description: 'Tests and report file are required.',
      scope: { roles: ['backend'] },
      requiredChecks: ['tests'],
      requiredArtifacts: ['dist/report.json'],
    })
    await mkdir(join(root, 'dist'), { recursive: true })
    const bytes = '{"ok":true}\n'
    await writeFile(join(root, 'dist', 'report.json'), bytes)

    const good = await createAndDeliver(engine, objectiveId, 'Good report', 1)
    const accepted = await engine.agentWorkReport(execSession.sessionId, reportInput(good.runId))
    assert.equal(accepted.report.status, 'done')
    assert.equal(accepted.report.artifacts[0].sha256, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(accepted.report.artifacts[0].size, Buffer.byteLength(bytes))

    const missingCheck = await createAndDeliver(engine, objectiveId, 'Missing check', 2)
    await assert.rejects(
      () => engine.agentWorkReport(execSession.sessionId, reportInput(missingCheck.runId, {
        checks: [{ name: 'lint', status: 'pass' }],
      })),
      error => error?.code === 'constraint_report_incomplete' && /tests/.test(error.message),
    )
    const viewAfterMissing = await engine.bootstrap()
    assert.equal(viewAfterMissing.snapshot.workItems[missingCheck.itemId].state, 'running')

    const failedCheck = await createAndDeliver(engine, objectiveId, 'Failed check', 3)
    await assert.rejects(
      () => engine.agentWorkReport(execSession.sessionId, reportInput(failedCheck.runId, {
        checks: [{ name: 'tests', status: 'fail' }],
      })),
      error => error?.code === 'constraint_report_incomplete' && /未通过/.test(error.message),
    )

    const missingArtifact = await createAndDeliver(engine, objectiveId, 'Missing artifact', 4)
    await assert.rejects(
      () => engine.agentWorkReport(execSession.sessionId, reportInput(missingArtifact.runId, {
        artifacts: [{ path: 'src/a.js' }],
      })),
      error => error?.code === 'constraint_report_incomplete' && /dist\/report\.json/.test(error.message),
    )

    await rm(join(root, 'dist', 'report.json'))
    const missingFile = await createAndDeliver(engine, objectiveId, 'Missing file', 5)
    await assert.rejects(
      () => engine.agentWorkReport(execSession.sessionId, reportInput(missingFile.runId)),
      error => error?.code === 'constraint_artifact_missing' && /dist\/report\.json/.test(error.message),
    )
    await writeFile(join(root, 'dist', 'report.json'), bytes)

    const blocked = await createAndDeliver(engine, objectiveId, 'Blocked report', 6)
    const blockedResult = await engine.agentWorkReport(execSession.sessionId, {
      runId: blocked.runId,
      status: 'blocked',
      summary: 'waiting for input',
      blockedReason: 'missing external dependency',
    })
    assert.equal(blockedResult.report.status, 'blocked')
    const blockedView = await engine.bootstrap()
    assert.equal(blockedView.snapshot.workItems[blocked.itemId].state, 'blocked')
  } finally {
    await cleanup(context)
  }
})

test('reviewRequired constraints require per-constraint findings and a consistent verdict', async () => {
  const context = await setup({ reviewer: true })
  const { engine, execSession, reviewerSession, objectiveId } = context
  try {
    const constraintId = await addConstraint(engine, {
      type: 'guideline',
      title: 'Review architecture note',
      description: 'Check the architecture note.',
      scope: { roles: ['backend'] },
      reviewRequired: true,
    })
    const run = await createAndDeliver(engine, objectiveId, 'Reviewed item', 1)
    const accepted = await engine.agentWorkReport(execSession.sessionId, reportInput(run.runId))
    assert.equal(accepted.autoReviews.length, 1)
    const reviewRunId = accepted.autoReviews[0].reviewRunId
    await deliver(engine, reviewRunId, 2)

    await assert.rejects(
      () => engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
        findings: ['done'],
      }),
      error => error?.code === 'constraint_review_incomplete' && /Review architecture note/.test(error.message),
    )
    await assert.rejects(
      () => engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
        constraintFindings: [{ constraintId, status: 'fail', finding: 'constraint failed' }],
      }),
      error => error?.code === 'constraint_review_incomplete',
    )
    await assert.rejects(
      () => engine.agentReview(reviewerSession.sessionId, {
        runId: reviewRunId,
        verdict: 'pass',
        constraintFindings: [{ constraintId: 'constraint_unknown', status: 'pass', finding: 'not in snapshot' }],
      }),
      error => error?.code === 'invalid_payload',
    )

    const passed = await engine.agentReview(reviewerSession.sessionId, {
      runId: reviewRunId,
      verdict: 'pass',
      findings: ['done'],
      constraintFindings: [{ constraintId, status: 'pass', finding: 'architecture note followed' }],
    })
    assert.equal(passed.verdict.verdict, 'pass')
    const view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[run.itemId].state, 'done')
    assert.deepEqual(view.snapshot.verdicts[reviewRunId].constraintFindings, [
      { constraintId, status: 'pass', finding: 'architecture note followed' },
    ])
  } finally {
    await cleanup(context)
  }
})

test('a gate constraint opens an owner gate and approval dispatches the item', async () => {
  const context = await setup()
  const { engine, execSession, objectiveId } = context
  try {
    await addConstraint(engine, {
      type: 'gate',
      title: 'Backend execution gate',
      description: 'Backend work needs approval.',
      scope: { roles: ['backend'] },
      gateStage: 'execution',
    })
    const created = await createItem(engine, objectiveId, 'Backend gated item')
    assert.equal(created.data.autoAssignments, undefined)
    assert.equal(created.data.autoExceptionsOpened?.length, 1)
    assert.equal(created.data.autoExceptionsOpened[0].kind, 'gate')
    let view = await engine.bootstrap()
    const item = view.snapshot.workItems[created.data.workItemId]
    assert.equal(item.state, 'waiting_human')
    assert.deepEqual(item.waitingOn, { kind: 'gate', reason: 'execution' })
    const exception = Object.values(view.snapshot.exceptions).find(entry => entry.state === 'open' && entry.workItemId === item.id)
    assert.ok(exception)
    assert.deepEqual(exception.options, ['approve', 'reject'])

    const approved = await submit(engine, 'exception.resolve', {
      id: exception.id,
      decision: 'approve',
      reason: 'approved for execution',
    })
    assert.equal(approved.data.autoAssignments.length, 1)
    assert.equal(approved.data.autoAssignments[0].seatId, 'seat_exec')
    view = await engine.bootstrap()
    assert.equal(view.snapshot.workItems[item.id].state, 'assigned')
    assert.equal(engine.toolGuardDenial(execSession.sessionId, { name: 'bash', arguments: { command: 'ls' } }), undefined)
  } finally {
    await cleanup(context)
  }
})
