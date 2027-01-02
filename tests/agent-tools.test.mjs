import test from 'node:test'
import assert from 'node:assert/strict'
import { SeatToolManager } from '../host/application/agent-tools.js'

function makeAgent(id, tools = new Map()) {
  return {
    id,
    tools,
    ctx: {
      tools: {
        register(definition) {
          assert.equal(tools.has(definition.name), false, 'tool already registered: ' + definition.name)
          tools.set(definition.name, definition)
          return () => {
            tools.delete(definition.name)
          }
        },
      },
    },
  }
}

function makeCtx(agents = []) {
  const handlers = new Map()
  return {
    agents,
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, new Set())
      handlers.get(event).add(handler)
      return () => handlers.get(event)?.delete(handler)
    },
    get(name) {
      if (name !== 'agents') return undefined
      return {
        list: () => agents,
        get: id => agents.find(agent => agent.id === id),
      }
    },
    emit(event, payload) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload)
    },
  }
}

function makeCore(bindings = new Map()) {
  const listeners = new Set()
  const calls = []
  return {
    calls,
    setBound(sessionId, seat) {
      if (seat === null) bindings.delete(sessionId)
      else bindings.set(sessionId, seat)
    },
    notify() {
      for (const listener of [...listeners]) listener()
    },
    boundSeatForSession(sessionId) {
      return bindings.get(sessionId) ?? null
    },
    onSeatChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    toolGuardDenial(sessionId, execution) {
      calls.push({ method: 'guard', sessionId, execution })
      return execution?.name === 'bash' ? 'denied by test guard' : undefined
    },
    async agentWorkList(sessionId) {
      calls.push({ method: 'list', sessionId })
      return { seat: { id: 'seat_1', label: 'Executor', roles: ['backend'] }, runs: [] }
    },
    async agentWorkClaim(sessionId, workItemId) {
      calls.push({ method: 'claim', sessionId, workItemId })
      return { claimed: true, workItemId, runId: 'run_claim' }
    },
    async agentWorkRead(sessionId, runId) {
      calls.push({ method: 'read', sessionId, runId })
      return { seat: { id: 'seat_1' }, workOrder: { runId }, run: { id: runId } }
    },
    async agentWorkReport(sessionId, input) {
      calls.push({ method: 'report', sessionId, input })
      return {
        runId: input.runId,
        report: { runId: input.runId, status: input.status, summary: input.summary },
        replayed: false,
      }
    },
    async agentReview(sessionId, input) {
      calls.push({ method: 'review', sessionId, input })
      return {
        runId: input.runId,
        verdict: {
          runId: input.runId,
          verdict: input.verdict,
          findings: input.findings ?? [],
          severity: input.severity ?? null,
        },
        replayed: false,
      }
    },
    async agentPlanSubmit(sessionId, input) {
      calls.push({ method: 'plan', sessionId, input })
      return {
        ok: true,
        planRunId: input.planRunId,
        objectiveId: input.objectiveId,
        planId: 'plan_1',
        items: input.items.map((item, index) => ({ key: item.key, workItemId: 'workItem_' + index })),
        replayed: false,
      }
    },
  }
}

function seat(id, sessionId) {
  return { id, sessionId, label: id, roles: ['backend'], state: 'bound' }
}

test('SeatToolManager installs work, review and plan tools only on bound agents and follows agent and seat changes', async () => {
  const agent1 = makeAgent('session_1')
  const agent2 = makeAgent('session_2')
  const agents = [agent1, agent2]
  const ctx = makeCtx(agents)
  const core = makeCore(new Map([['session_1', seat('seat_1', 'session_1')]]))
  const manager = new SeatToolManager({ ctx, core })

  await manager.start()
  assert.equal(agent1.tools.has('matrix_work'), true)
  assert.equal(agent1.tools.has('matrix_review'), true)
  assert.equal(agent1.tools.has('matrix_plan'), true)
  assert.equal(agent1.tools.size, 3)
  assert.equal(agent2.tools.has('matrix_work'), false)
  assert.equal(agent2.tools.has('matrix_review'), false)
  assert.equal(agent2.tools.has('matrix_plan'), false)

  const tool = agent1.tools.get('matrix_work')
  assert.equal(tool.host, 'independent')
  assert.equal(tool.name, 'matrix_work')
  assert.deepEqual(tool.parameters.required, ['action'])
  assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'claim', 'read', 'report'])
  assert.equal(tool.parameters.properties.workItemId.type, 'string')
  assert.equal(tool.parameters.additionalProperties, false)
  assert.equal(tool.parameters.properties.artifacts.items.additionalProperties, false)
  assert.deepEqual(tool.parameters.properties.checks.items.properties.status.enum, ['pass', 'fail', 'skipped'])
  assert.deepEqual(tool.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])

  const list = await tool.execute({ action: 'list' }, { agent: { id: 'session_1' } })
  assert.equal(list.ok, true)
  assert.equal(list.action, 'list')
  assert.equal(core.calls.at(-1).method, 'list')
  assert.equal(core.calls.at(-1).sessionId, 'session_1')

  const claim = await tool.execute({ action: 'claim', workItemId: 'item_1' }, { agent: { id: 'session_1' } })
  assert.equal(claim.ok, true)
  assert.equal(claim.action, 'claim')
  assert.equal(claim.claimed, true)
  assert.equal(claim.runId, 'run_claim')
  assert.deepEqual(core.calls.at(-1), { method: 'claim', sessionId: 'session_1', workItemId: 'item_1' })

  const read = await tool.execute({ action: 'read', runId: 'run_1' }, { agent: { id: 'session_1' } })
  assert.equal(read.workOrder.runId, 'run_1')
  assert.deepEqual(core.calls.at(-1), { method: 'read', sessionId: 'session_1', runId: 'run_1' })

  const report = await tool.execute({
    action: 'report',
    runId: 'run_1',
    status: 'done',
    summary: 'implemented',
    artifacts: [{ path: 'src/a.js' }],
    checks: [{ name: 'tests', status: 'pass' }],
  }, { agent: { id: 'session_1' } })
  assert.equal(report.ok, true)
  assert.equal(report.action, 'report')
  assert.equal(core.calls.at(-1).method, 'report')
  assert.equal(core.calls.at(-1).sessionId, 'session_1')
  assert.deepEqual(core.calls.at(-1).input, {
    runId: 'run_1',
    status: 'done',
    summary: 'implemented',
    artifacts: [{ path: 'src/a.js' }],
    checks: [{ name: 'tests', status: 'pass' }],
    blockedReason: undefined,
  })
  assert.equal('projectId' in core.calls.at(-1).input, false)
  assert.equal('seatId' in core.calls.at(-1).input, false)

  const planTool = agent1.tools.get('matrix_plan')
  assert.equal(planTool.host, 'independent')
  assert.equal(planTool.name, 'matrix_plan')
  assert.deepEqual(planTool.parameters.required, ['planRunId', 'objectiveId', 'items'])
  assert.deepEqual(planTool.parameters.properties.items.items.required, ['key', 'title', 'acceptanceCriteria'])
  assert.equal(planTool.parameters.properties.items.items.properties.phase.type, 'string')
  assert.equal(planTool.parameters.properties.items.items.additionalProperties, false)
  assert.equal(planTool.parameters.additionalProperties, false)
  assert.deepEqual(planTool.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])

  const planned = await planTool.execute({
    planRunId: 'planRun_1',
    objectiveId: 'objective_1',
    items: [{ key: 'a', title: 'A', acceptanceCriteria: ['done'] }],
  }, { agent: { id: 'session_1' } })
  assert.equal(planned.ok, true)
  assert.equal(planned.planId, 'plan_1')
  assert.equal(core.calls.at(-1).method, 'plan')
  assert.equal(core.calls.at(-1).sessionId, 'session_1')
  assert.deepEqual(core.calls.at(-1).input, {
    planRunId: 'planRun_1',
    objectiveId: 'objective_1',
    items: [{ key: 'a', title: 'A', acceptanceCriteria: ['done'] }],
  })
  assert.equal('projectId' in core.calls.at(-1).input, false)
  assert.equal('seatId' in core.calls.at(-1).input, false)

  const reviewTool = agent1.tools.get('matrix_review')
  assert.equal(reviewTool.host, 'independent')
  assert.equal(reviewTool.name, 'matrix_review')
  assert.deepEqual(reviewTool.parameters.required, ['runId', 'verdict'])
  assert.deepEqual(reviewTool.parameters.properties.verdict.enum, ['pass', 'fail'])
  assert.equal(reviewTool.parameters.properties.findings.items.type, 'string')
  assert.equal(reviewTool.parameters.additionalProperties, false)
  assert.deepEqual(reviewTool.output.render({}, { ok: true }), [{ type: 'text', text: '{"ok":true}' }])

  const review = await reviewTool.execute({
    runId: 'review_1',
    verdict: 'fail',
    findings: ['edge case missing'],
    severity: 'high',
  }, { agent: { id: 'session_1' } })
  assert.equal(review.ok, true)
  assert.equal(core.calls.at(-1).method, 'review')
  assert.equal(core.calls.at(-1).sessionId, 'session_1')
  assert.deepEqual(core.calls.at(-1).input, {
    runId: 'review_1',
    verdict: 'fail',
    findings: ['edge case missing'],
    severity: 'high',
  })
  assert.equal('projectId' in core.calls.at(-1).input, false)
  assert.equal('seatId' in core.calls.at(-1).input, false)

  await assert.rejects(
    () => tool.execute({ action: 'list' }, {}),
    /Agent 会话/,
  )
  await assert.rejects(
    () => reviewTool.execute({ runId: 'review_1', verdict: 'pass' }, {}),
    /Agent 会话/,
  )
  await assert.rejects(
    () => planTool.execute({ planRunId: 'planRun_1', objectiveId: 'objective_1', items: [] }, {}),
    /Agent 会话/,
  )
  await assert.rejects(
    () => tool.execute({ action: 'unknown' }, { agent: { id: 'session_1' } }),
    /未知 matrix_work action/,
  )

  const agent3 = makeAgent('session_3')
  agents.push(agent3)
  core.setBound('session_3', seat('seat_3', 'session_3'))
  ctx.emit('agent/created', { agent: agent3 })
  assert.equal(agent3.tools.has('matrix_work'), true)
  assert.equal(agent3.tools.has('matrix_review'), true)
  assert.equal(agent3.tools.has('matrix_plan'), true)

  agents.splice(agents.indexOf(agent1), 1)
  ctx.emit('agent/disposed', { agent: agent1 })
  assert.equal(agent1.tools.has('matrix_work'), false)
  assert.equal(agent1.tools.has('matrix_review'), false)
  assert.equal(agent1.tools.has('matrix_plan'), false)

  core.setBound('session_2', seat('seat_2', 'session_2'))
  core.notify()
  assert.equal(agent2.tools.has('matrix_work'), true)
  assert.equal(agent2.tools.has('matrix_review'), true)
  assert.equal(agent2.tools.has('matrix_plan'), true)

  core.setBound('session_2', null)
  core.notify()
  assert.equal(agent2.tools.has('matrix_work'), false)
  assert.equal(agent2.tools.has('matrix_review'), false)
  assert.equal(agent2.tools.has('matrix_plan'), false)

  await manager.stop()
  assert.equal(agent3.tools.has('matrix_work'), false)
  assert.equal(agent3.tools.has('matrix_review'), false)
  assert.equal(agent3.tools.has('matrix_plan'), false)
  const agent4 = makeAgent('session_4')
  agents.push(agent4)
  core.setBound('session_4', seat('seat_4', 'session_4'))
  ctx.emit('agent/created', { agent: agent4 })
  core.notify()
  assert.equal(agent4.tools.has('matrix_work'), false)
  assert.equal(agent4.tools.has('matrix_review'), false)
  assert.equal(agent4.tools.has('matrix_plan'), false)
})

test('SeatToolManager keeps existing registrations when the agents service is unavailable during refresh', async () => {
  const agent = makeAgent('session_1')
  const ctx = makeCtx([agent])
  const core = makeCore(new Map([['session_1', seat('seat_1', 'session_1')]]))
  const manager = new SeatToolManager({ ctx, core })
  await manager.start()
  assert.equal(agent.tools.has('matrix_work'), true)
  assert.equal(agent.tools.has('matrix_review'), true)

  const originalGet = ctx.get
  ctx.get = name => (name === 'agents' ? undefined : originalGet(name))
  core.notify()
  assert.equal(agent.tools.has('matrix_work'), true)
  assert.equal(agent.tools.has('matrix_review'), true)

  ctx.get = originalGet
  core.setBound('session_1', null)
  core.notify()
  assert.equal(agent.tools.has('matrix_work'), false)
  assert.equal(agent.tools.has('matrix_review'), false)
  await manager.stop()
})

test('SeatToolManager installs and removes the monotonic deny guard on bound agents', async () => {
  const registrations = new Map()
  const guards = new Set()
  const agent = {
    id: 'session_guard',
    ctx: {
      tools: {
        register(definition) {
          registrations.set(definition.name, definition)
          return () => registrations.delete(definition.name)
        },
        guard(guard) {
          guards.add(guard)
          return () => guards.delete(guard)
        },
      },
    },
  }
  const ctx = makeCtx([agent])
  const core = makeCore(new Map([['session_guard', seat('seat_guard', 'session_guard')]]))
  const manager = new SeatToolManager({ ctx, core })
  await manager.start()
  assert.equal(registrations.has('matrix_work'), true)
  assert.equal(guards.size, 1)
  const guard = [...guards][0]
  assert.equal(guard({ name: 'bash', arguments: { command: 'rm -rf x' } }), 'denied by test guard')
  assert.equal(guard({ name: 'write', arguments: { file_path: 'a.txt' } }), undefined)
  assert.equal(core.calls.filter(call => call.method === 'guard').length, 2)

  await manager.stop()
  assert.equal(registrations.size, 0)
  assert.equal(guards.size, 0)
})
