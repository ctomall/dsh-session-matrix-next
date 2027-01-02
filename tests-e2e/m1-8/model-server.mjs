import http from 'node:http'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const PORT = Number(process.env.SMN_M18_MODEL_PORT || 45180)
const LOG_DIR = process.env.SMN_M18_MODEL_LOG_DIR || '/tmp/smn-m18-model-logs'
const LOG_BODIES = process.env.SMN_M18_LOG_REQUEST_BODIES === '1'

mkdirSync(LOG_DIR, { recursive: true })

let sequence = 0
const state = {
  mode: 'baseline',
  holdUsed: false,
  held: null,
  requests: 0,
  lastDecision: null,
  workOrders: [],
  errors: [],
  promptTokens: 120,
  negativeReportRemaining: 0,
  rejectedReports: [],
}

function log(entry) {
  appendFileSync(join(LOG_DIR, 'events.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part
      if (part && typeof part.text === 'string') return part.text
      return ''
    }).join('\n')
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text
  return ''
}

function findLatestWorkOrder(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user') continue
    const text = textOf(message.content)
    const isPlanOrder = text.includes('[Session Matrix 计划工作单]')
    if (!text.includes('[Session Matrix 工作单]') && !isPlanOrder) continue
    const match = (pattern) => {
      const result = text.match(pattern)
      return result ? result[1].trim() : null
    }
    const runId = match(/^runId:\s*(\S+)/m)
    if (!runId) continue
    return {
      index,
      runId,
      kind: match(/^kind:\s*(\S+)/m),
      expectedTool: match(/^expectedTool:\s*(\S+)/m),
      workItemId: match(/^workItemId:\s*(\S+)/m),
      objectiveId: match(/^objectiveId:\s*(\S+)/m),
      title: match(/^title:\s*(.+)$/m) ?? match(/^objectiveTitle:\s*(.+)$/m),
      isPlanOrder,
    }
  }
  return null
}

function toolNames(body) {
  if (!Array.isArray(body?.tools)) return []
  return body.tools.map(tool => tool?.function?.name ?? tool?.name).filter(name => typeof name === 'string')
}

function parseToolCall(toolCall) {
  const name = toolCall?.function?.name ?? null
  if (typeof name !== 'string') return null
  let args = {}
  try {
    args = JSON.parse(toolCall.function.arguments ?? '{}')
  } catch {
    args = {}
  }
  return { id: toolCall.id, name, args }
}

function toolCallsIn(messages) {
  const calls = []
  for (const message of messages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.tool_calls)) continue
    for (const toolCall of message.tool_calls) {
      const parsed = parseToolCall(toolCall)
      if (parsed) calls.push(parsed)
    }
  }
  return calls
}

function toolResultsIn(messages) {
  const results = new Map()
  for (const message of messages) {
    if (message?.role !== 'tool' || typeof message.tool_call_id !== 'string') continue
    results.set(message.tool_call_id, textOf(message.content))
  }
  return results
}

function reportRejectionsIn(messages) {
  const calls = toolCallsIn(messages)
  const results = toolResultsIn(messages)
  const rejected = []
  for (const call of calls) {
    if (call.name !== 'matrix_work' || call.args?.action !== 'report') continue
    const result = results.get(call.id)
    if (typeof result !== 'string') continue
    if (isSuccessfulToolResult(result, call.args?.runId)) continue
    rejected.push({
      runId: typeof call.args?.runId === 'string' ? call.args.runId : null,
      callId: call.id,
      text: result.slice(0, 800),
    })
  }
  return rejected
}

function isSuccessfulToolResult(text, runId) {
  if (typeof text !== 'string') return false
  if (!text.includes(runId)) return false
  return /"ok"\s*:\s*true/.test(text)
}

function decisionFor(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const names = toolNames(body)
  const workOrder = findLatestWorkOrder(messages)
  if (workOrder === null) {
    return { kind: 'text', text: 'Scripted model: no work order in this request.' }
  }
  const finalTool = workOrder.expectedTool ?? (workOrder.kind === 'review' ? 'matrix_review' : 'matrix_work')
  if (!names.includes(finalTool) || !names.includes('matrix_work')) {
    return { kind: 'text', text: 'Scripted model: this request does not expose the Session Matrix tools.' }
  }
  const calls = toolCallsIn(messages)
  const results = toolResultsIn(messages)
  const finalCalls = calls.filter(call => (
    call.name === finalTool
    && (finalTool === 'matrix_plan'
      ? call.args?.planRunId === workOrder.runId && call.args?.objectiveId === workOrder.objectiveId
      : call.args?.runId === workOrder.runId
        && (finalTool !== 'matrix_work' || call.args?.action === 'report'))
  ))
  if (finalCalls.some(call => isSuccessfulToolResult(results.get(call.id), workOrder.runId))) {
    return { kind: 'text', text: 'Scripted model: the result is already recorded.' }
  }
  const readCall = calls.find(call => (
    call.name === 'matrix_work'
    && call.args?.action === 'read'
    && call.args?.runId === workOrder.runId
  ))
  if (!readCall) {
    return {
      kind: 'tool',
      final: false,
      tool: 'matrix_work',
      args: { action: 'read', runId: workOrder.runId },
      workOrder,
    }
  }
  if (finalTool === 'matrix_plan') {
    return {
      kind: 'tool',
      final: true,
      tool: 'matrix_plan',
      args: {
        planRunId: workOrder.runId,
        objectiveId: workOrder.objectiveId,
        items: [{
          key: 'scripted-plan-item',
          title: 'Implement ' + (workOrder.title ?? 'the objective'),
          brief: 'Created by the scripted coordinator through matrix_plan.',
          acceptanceCriteria: ['scripted plan item is created'],
          requiredRole: 'backend',
          dependencies: [],
          risk: 'low',
        }],
      },
      workOrder,
    }
  }
  if (finalTool === 'matrix_review') {
    return {
      kind: 'tool',
      final: true,
      tool: 'matrix_review',
      args: {
        runId: workOrder.runId,
        verdict: 'pass',
        findings: ['Scripted model reviewed the report and acceptance criteria'],
        severity: 'low',
      },
      workOrder,
    }
  }
  const omitEvidence = state.negativeReportRemaining > 0
  if (omitEvidence) state.negativeReportRemaining -= 1
  return {
    kind: 'tool',
    final: true,
    tool: 'matrix_work',
    args: {
      action: 'report',
      runId: workOrder.runId,
      status: 'done',
      summary: 'Scripted model completed: ' + (workOrder.title ?? workOrder.workItemId ?? workOrder.runId),
      artifacts: [{ path: 'e2e/scripted-evidence.md', description: 'deterministic scripted model output' }],
      checks: omitEvidence
        ? [{ name: 'scripted-other', status: 'pass', detail: 'negative report missing the required check name' }]
        : [{ name: 'scripted-e2e', status: 'pass', detail: 'model-driven tool call through real DSH' }],
    },
    workOrder,
  }
}

function chunk(id, model, created, delta, finishReason = null) {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

function usageChunk(id, model, created) {
  return {
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [],
    usage: {
      prompt_tokens: state.promptTokens,
      completion_tokens: 24,
      total_tokens: state.promptTokens + 24,
    },
  }
}

function toolCallDelta(toolName, args, callId) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [{
      index: 0,
      id: callId,
      type: 'function',
      function: { name: toolName, arguments: JSON.stringify(args) },
    }],
  }
}

function writeSse(res, id, model, created, decision, partialOnly = false) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  const send = (value) => {
    if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(value) + '\n\n')
  }
  if (decision.kind === 'tool') {
    send(chunk(id, model, created, toolCallDelta(decision.tool, decision.args, 'call_' + sequence)))
    if (partialOnly) return
    send(chunk(id, model, created, {}, 'tool_calls'))
  } else {
    send(chunk(id, model, created, { role: 'assistant', content: decision.text }))
    if (partialOnly) return
    send(chunk(id, model, created, {}, 'stop'))
  }
  send(usageChunk(id, model, created))
  if (!res.destroyed && !res.writableEnded) res.write('data: [DONE]\n\n')
  if (!res.destroyed && !res.writableEnded) res.end()
}

async function readBody(req) {
  const chunks = []
  for await (const chunkData of req) chunks.push(chunkData)
  return Buffer.concat(chunks).toString('utf8')
}

function waitForDisconnect(req, res, timeoutMs) {
  return new Promise(resolve => {
    let done = false
    const finish = (reason) => {
      if (done) return
      done = true
      clearTimeout(timer)
      res.off('close', onClose)
      req.socket?.off('close', onClose)
      resolve(reason)
    }
    const onClose = () => finish('closed')
    const timer = setTimeout(() => finish('timeout'), timeoutMs)
    res.on('close', onClose)
    req.socket?.on('close', onClose)
  })
}

async function handleChat(req, res, body) {
  sequence += 1
  state.requests += 1
  const messages = Array.isArray(body?.messages) ? body.messages : []
  for (const rejection of reportRejectionsIn(messages)) {
    if (!state.rejectedReports.some(item => item.callId === rejection.callId)) {
      state.rejectedReports.push(rejection)
    }
  }
  const workOrder = findLatestWorkOrder(messages)
  const decision = decisionFor(body)
  const model = typeof body?.model === 'string' ? body.model : 'scripted-model'
  const id = 'chatcmpl_scripted_' + sequence
  const created = Math.floor(Date.now() / 1000)
  const summary = {
    request: sequence,
    model,
    stream: body?.stream === true,
    toolCount: toolNames(body).length,
    lastRole: messages[messages.length - 1]?.role ?? null,
    workOrder: workOrder ? { runId: workOrder.runId, kind: workOrder.kind, expectedTool: workOrder.expectedTool } : null,
    decision: { kind: decision.kind, tool: decision.tool ?? null, final: decision.final ?? null },
    hold: null,
  }
  state.lastDecision = summary.decision
  if (workOrder) {
    if (!state.workOrders.some(item => item.runId === workOrder.runId)) {
      state.workOrders.push({
        runId: workOrder.runId,
        kind: workOrder.kind,
        expectedTool: workOrder.expectedTool,
      })
    }
  }
  if (LOG_BODIES) {
    try {
      appendFileSync(
        join(LOG_DIR, 'request-' + sequence + '.json'),
        JSON.stringify(body, null, 2),
      )
    } catch (error) {
      state.errors.push('log: ' + String(error))
    }
  }

  const holdMode = state.mode !== 'baseline' && state.holdUsed === false && decision.kind === 'tool'
  const shouldHold = holdMode && (
    (state.mode === 'hold-work-order-response' && !decision.final)
    || (state.mode === 'hold-final-tool-response' && decision.final === true)
  )
  if (shouldHold) {
    state.holdUsed = true
    const held = {
      mode: state.mode,
      runId: decision.workOrder.runId,
      tool: decision.tool,
      final: decision.final,
      at: new Date().toISOString(),
    }
    state.held = held
    summary.hold = held
    log({ event: 'hold-start', request: sequence, held, decision: summary.decision })
    if (state.mode === 'hold-final-tool-response') {
      writeSse(res, id, model, created, decision, true)
      if (!res.destroyed) await waitForDisconnect(req, res, 120000)
    } else {
      const reason = await waitForDisconnect(req, res, 120000)
      summary.holdEnd = reason
      log({ event: 'hold-end', request: sequence, reason })
      if (reason === 'timeout' && !res.destroyed && !res.writableEnded) {
        writeSse(res, id, model, created, decision, false)
      }
    }
    log({ event: 'summary', ...summary, held: state.held })
    return
  }

  if (body?.stream === true) {
    writeSse(res, id, model, created, decision, false)
  } else {
    const message = decision.kind === 'tool'
      ? {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_' + sequence,
            type: 'function',
            function: { name: decision.tool, arguments: JSON.stringify(decision.args) },
          }],
        }
      : { role: 'assistant', content: decision.text }
    const bodyOut = {
      id,
      object: 'chat.completion',
      created,
      model,
      choices: [{
        index: 0,
        message,
        finish_reason: decision.kind === 'tool' ? 'tool_calls' : 'stop',
      }],
      usage: {
        prompt_tokens: state.promptTokens,
        completion_tokens: 24,
        total_tokens: state.promptTokens + 24,
      },
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(bodyOut))
  }
  log({ event: 'summary', ...summary })
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, requests: state.requests }))
      return
    }
    if (req.method === 'GET' && url.pathname === '/control') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(state))
      return
    }
    if (req.method === 'POST' && url.pathname === '/control') {
      const raw = await readBody(req)
      const input = raw ? JSON.parse(raw) : {}
      if (typeof input.mode === 'string') state.mode = input.mode
      if (Number.isSafeInteger(input.promptTokens) && input.promptTokens > 0) {
        state.promptTokens = input.promptTokens
      }
      if (Number.isSafeInteger(input.negativeReportRemaining) && input.negativeReportRemaining >= 0) {
        state.negativeReportRemaining = input.negativeReportRemaining
      }
      if (input.resetRejections === true) state.rejectedReports = []
      if (input.resetHold === true) {
        state.holdUsed = false
        state.held = null
      }
      if (input.resetAll === true) {
        state.requests = 0
        state.workOrders = []
        state.errors = []
        state.lastDecision = null
        state.promptTokens = 120
        state.negativeReportRemaining = 0
        state.rejectedReports = []
      }
      log({ event: 'control', input, state: { mode: state.mode, holdUsed: state.holdUsed, held: state.held } })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(state))
      return
    }
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        object: 'list',
        data: [{ id: 'scripted-model', object: 'model', created: 0, owned_by: 'scripted' }],
      }))
      return
    }
    if (req.method === 'POST' && (url.pathname === '/v1/chat/completions' || url.pathname === '/chat/completions')) {
      const raw = await readBody(req)
      let body
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'invalid JSON' } }))
        return
      }
      await handleChat(req, res, body)
      return
    }
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found: ' + req.method + ' ' + url.pathname } }))
  } catch (error) {
    state.errors.push(String(error?.stack ?? error))
    log({ event: 'error', message: String(error?.stack ?? error) })
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: String(error?.message ?? error) } }))
    } else if (!res.destroyed && !res.writableEnded) {
      res.end()
    }
  }
})

server.listen(PORT, '127.0.0.1', () => {
  log({ event: 'listen', port: PORT })
  console.log('[scripted-model] listening on http://127.0.0.1:' + PORT + '/v1')
})
