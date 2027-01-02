import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitStore } from '../host/infra/commit-store.js'
import { ProjectActor } from '../host/application/actor.js'
import { CoreService } from '../host/core-service.js'
import { buildMetrics } from '../host/application/metrics.js'
import { createStructuredLogger, createFileLogSink, describeError } from '../host/infra/structured-log.js'
import {
  NotificationDispatcher,
  buildExceptionNotification,
  readNotificationConfig,
} from '../host/application/notifications.js'
import { createDefaultPolicy } from '../host/domain/model.js'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'

const NOW = '2027-02-02T00:00:00.000Z'
const PROJECT_ID = 'project_obs'

class MemoryStorage {
  constructor() {
    this.value = undefined
  }

  async read() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  async write(_key, value) {
    this.value = structuredClone(value)
  }
}

function makeActor(options = {}) {
  const storage = new MemoryStorage()
  const store = new CommitStore({ storage, projectId: PROJECT_ID, now: () => NOW })
  const actor = new ProjectActor({ store, clock: () => NOW, ...options })
  return { storage, store, actor }
}

function command(type, operationId, payload, expectedRevision) {
  return {
    type,
    operationId,
    ...(expectedRevision === undefined ? {} : { expectedRevision }),
    payload,
  }
}

test('buildMetrics derives state, age, run, outbox, timer, budget and runtime counters', () => {
  const policy = createDefaultPolicy()
  policy.assignment = { ...policy.assignment, mode: 'manual' }
  const aggregate = {
    commitSeq: 12,
    lastSeq: 20,
    baseSeq: 7,
    events: [{ id: 'evt_1' }, { id: 'evt_2' }, { id: 'evt_3' }, { id: 'evt_4' }],
    retentionSummary: { compactions: 2, compactedEvents: 10, byType: {}, lastCompactedAt: '2027-02-01T23:00:00.000Z' },
    snapshot: {
      project: { id: PROJECT_ID, name: '指标项目' },
      policy,
      seats: {
        seat_a: { id: 'seat_a', state: 'bound', createdAt: NOW, updatedAt: NOW },
      },
      workItems: {
        w_ready: {
          id: 'w_ready',
          state: 'ready',
          waitingOn: { kind: 'assignment' },
          retryCount: 2,
          reviewCycles: 1,
          createdAt: '2027-02-01T23:59:30.000Z',
          updatedAt: '2027-02-01T23:59:30.000Z',
        },
        w_running: {
          id: 'w_running',
          state: 'running',
          waitingOn: { kind: 'run', refId: 'run_1' },
          retryCount: 0,
          reviewCycles: 0,
          createdAt: '2027-02-01T23:59:00.000Z',
          updatedAt: '2027-02-01T23:59:00.000Z',
        },
        w_done: {
          id: 'w_done',
          state: 'done',
          waitingOn: null,
          retryCount: 0,
          reviewCycles: 0,
          createdAt: '2027-02-01T23:50:00.000Z',
          updatedAt: '2027-02-01T23:55:00.000Z',
        },
      },
      runs: {
        run_1: {
          id: 'run_1',
          workItemId: 'w_ready',
          seatId: 'seat_a',
          kind: 'execute',
          state: 'delivered',
          attemptNo: 2,
          receiptSeq: 5,
          createdAt: '2027-02-01T23:58:00.000Z',
          updatedAt: '2027-02-01T23:58:00.000Z',
        },
        run_2: {
          id: 'run_2',
          workItemId: 'w_running',
          seatId: 'seat_a',
          kind: 'execute',
          state: 'failed',
          attemptNo: 1,
          createdAt: '2027-02-01T23:59:00.000Z',
          failedAt: '2027-02-01T23:59:30.000Z',
          updatedAt: '2027-02-01T23:59:30.000Z',
        },
      },
      verdicts: {
        review_1: { verdict: 'pass' },
        review_2: { verdict: 'fail' },
      },
      exceptions: {
        exception_1: { id: 'exception_1', kind: 'gate', state: 'open', workItemId: 'w_ready' },
        exception_2: { id: 'exception_2', kind: 'blocked', state: 'resolved', workItemId: 'w_running' },
      },
      budgetUsage: {
        day: '2027-02-02',
        project: { tokens: 1234, wakeups: 5 },
        seats: { seat_a: { tokens: 100, wakeups: 1 } },
      },
    },
    outbox: [
      { id: 'eff_1', state: 'pending', createdAt: '2027-02-01T23:59:00.000Z' },
      { id: 'eff_2', state: 'inflight', createdAt: '2027-02-01T23:59:40.000Z' },
      { id: 'eff_3', state: 'failed', createdAt: '2027-02-01T23:00:00.000Z' },
      { id: 'eff_4', state: 'done', createdAt: '2027-02-01T23:00:00.000Z' },
    ],
    timers: [
      { id: 'tmr_1', kind: 'run.sla', dueAt: '2027-02-01T23:59:30.000Z', firedAt: null },
      { id: 'tmr_2', kind: 'run.retry', dueAt: '2027-02-02T00:05:00.000Z', firedAt: null },
      { id: 'tmr_3', kind: 'seat.recover', dueAt: '2027-02-01T23:00:00.000Z', firedAt: '2027-02-01T23:00:01.000Z' },
    ],
  }
  const metrics = buildMetrics(aggregate, {
    now: NOW,
    runtime: { queueDepth: 2, maxQueueDepth: 5, processed: 10, failed: 1, recent: { count: 5, avgMs: 12, p95Ms: 20, maxMs: 25 } },
    logs: { buffered: 3, total: 5, byLevel: { info: 4, warn: 1, error: 0 } },
    notifications: { enabled: true, configured: true, channel: 'webhook', queued: 2, delivered: 1, failed: 1, dropped: 0 },
  })
  assert.equal(metrics.workItems.total, 3)
  assert.deepEqual(metrics.workItems.byState, { ready: 1, running: 1, done: 1 })
  assert.equal(metrics.workItems.readyUnassigned.count, 1)
  assert.equal(metrics.workItems.readyUnassigned.maxMs, 30_000)
  assert.equal(metrics.workItems.readyUnassigned.p95Ms, 30_000)
  assert.equal(metrics.workItems.retryAttempts, 2)
  assert.equal(metrics.workItems.retryItems, 1)
  assert.equal(metrics.workItems.reviewCycles, 1)
  assert.equal(metrics.runs.total, 2)
  assert.equal(metrics.runs.active, 1)
  assert.deepEqual(metrics.runs.byState, { delivered: 1, failed: 1 })
  assert.equal(metrics.runs.receipt.deliveredWithReceipt, 1)
  assert.equal(metrics.runs.receipt.deliveredWithoutReceipt, 0)
  assert.equal(metrics.runs.duration.count, 2)
  assert.equal(metrics.runs.duration.maxMs, 120_000)
  assert.equal(metrics.reviews.verdicts, 2)
  assert.equal(metrics.reviews.passed, 1)
  assert.equal(metrics.reviews.failed, 1)
  assert.equal(metrics.exceptions.total, 2)
  assert.equal(metrics.exceptions.open, 1)
  assert.deepEqual(metrics.exceptions.byKind, { gate: 1, blocked: 1 })
  assert.equal(metrics.outbox.total, 4)
  assert.equal(metrics.outbox.pending, 1)
  assert.equal(metrics.outbox.inflight, 1)
  assert.equal(metrics.outbox.done, 1)
  assert.equal(metrics.outbox.failed, 1)
  assert.equal(metrics.outbox.oldestPendingAgeMs, 60_000)
  assert.equal(metrics.timers.total, 3)
  assert.equal(metrics.timers.active, 2)
  assert.equal(metrics.timers.overdue, 1)
  assert.equal(metrics.timers.maxOverdueMs, 30_000)
  assert.equal(metrics.timers.nextDueAt, '2027-02-01T23:59:30.000Z')
  assert.equal(metrics.budget.day, '2027-02-02')
  assert.equal(metrics.budget.usage.projectTokens, 1234)
  assert.equal(metrics.budget.usage.projectWakeups, 5)
  assert.equal(metrics.actor.queueDepth, 2)
  assert.equal(metrics.actor.maxQueueDepth, 5)
  assert.equal(metrics.actor.recent.p95Ms, 20)
  assert.equal(metrics.logs.buffered, 3)
  assert.equal(metrics.notifications.delivered, 1)
  assert.equal(metrics.events.total, 14)
  assert.equal(metrics.events.retained, 4)
  assert.equal(metrics.events.compacted, 10)
  assert.equal(metrics.events.baseSeq, 7)
  assert.equal(metrics.events.compactions, 2)
  assert.equal(JSON.stringify(metrics).includes('brief'), false)
  assert.equal(JSON.stringify(metrics).includes('report'), false)
})

test('structured logger writes bounded JSON lines, strips sensitive fields and keeps a recent buffer', () => {
  const lines = []
  const sink = {
    info: line => lines.push({ level: 'info', line }),
    warn: line => lines.push({ level: 'warn', line }),
    error: line => lines.push({ level: 'error', line }),
  }
  const logger = createStructuredLogger({ sink, clock: () => NOW, bufferSize: 2 })
  const record = logger.info('actor', 'command.committed', {
    projectId: PROJECT_ID,
    operationId: 'op_1',
    eventId: 'evt_1',
    actor: { kind: 'owner', id: 'owner' },
    reason: 'x'.repeat(500) + '\nsecond line',
    payload: { title: 'must not leak' },
    report: { summary: 'must not leak' },
    nested: { deeper: { value: 1 } },
    event: 'override-attempt',
  })
  logger.warn('outbox', 'delivery.failed', { effectId: 'eff_1', reason: 'retry' })
  logger.error('http', 'api.error', { code: 'internal', reason: 'boom' })

  assert.equal(lines.length, 3)
  assert.equal(record.component, 'actor')
  assert.equal(record.event, 'command.committed')
  assert.equal(record.projectId, PROJECT_ID)
  assert.equal(record.actor.kind, 'owner')
  assert.equal(record.reason.length <= 240, true)
  assert.equal(record.reason.endsWith('…'), true)
  assert.equal(record.reason.includes('\n'), false)
  assert.equal(record.payload, undefined)
  assert.equal(record.report, undefined)
  assert.equal(record.nested, undefined)
  assert.equal(record.event, 'command.committed')
  const second = JSON.parse(lines[1].line)
  assert.equal(second.level, 'warn')
  assert.equal(second.component, 'outbox')
  assert.equal(second.effectId, 'eff_1')
  assert.equal(lines.every(item => typeof item.line === 'string' && JSON.parse(item.line).ts === NOW), true)
  assert.equal(JSON.stringify(record).includes('must not leak'), false)
  assert.equal(logger.recent(10).length, 2)
  assert.deepEqual(logger.stats(), { buffered: 2, total: 3, byLevel: { debug: 0, info: 1, warn: 1, error: 1 }, sink: null })
  const failure = Object.assign(new Error('secret body ' + 'z'.repeat(400)), { code: 'delivery_failed' })
  const detail = describeError(failure)
  assert.equal(detail.code, 'delivery_failed')
  assert.equal(detail.reason.includes('stack'), false)
  assert.equal(detail.reason.length <= 240, true)
})

test('structured log file sink appends JSON lines and creates its directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smn-log-'))
  try {
    const file = join(dir, 'logs', 'ops.jsonl')
    const sink = createFileLogSink(file)
    assert.ok(sink)
    sink.write('{"event":"one"}')
    sink.write('{"event":"two"}')
    assert.equal(await readFile(file, 'utf8'), '{"event":"one"}\n{"event":"two"}\n')
    const logger = createStructuredLogger({
      sink: { info: line => sink.write(line), warn: line => sink.write(line), error: line => sink.write(line) },
      clock: () => NOW,
    })
    logger.info('actor', 'command.committed', { operationId: 'op_file', payload: { hidden: true } })
    const records = (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    assert.equal(records.length, 3)
    assert.equal(records[2].operationId, 'op_file')
    assert.equal(records[2].payload, undefined)
    assert.equal(createFileLogSink(''), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('optional notifications are disabled by default, send minimal webhook summaries and never throw into the flow', async () => {
  const aggregate = {
    projectId: PROJECT_ID,
    commitSeq: 7,
    snapshot: {
      project: { name: '通知项目' },
      workItems: {
        wi_1: {
          id: 'wi_1',
          title: '需要审批的工作项',
          brief: '敏感说明',
          acceptanceCriteria: ['敏感验收'],
        },
      },
    },
  }
  const event = {
    type: 'exception.opened',
    at: NOW,
    payload: {
      id: 'exception_1',
      kind: 'gate',
      workItemId: 'wi_1',
      runId: null,
      reason: '等待 owner 批准执行',
      options: ['approve', 'reject'],
    },
  }
  const notification = buildExceptionNotification(aggregate, event)
  assert.equal(notification.kind, 'gate')
  assert.equal(notification.workItemId, 'wi_1')
  assert.equal(notification.exceptionId, 'exception_1')
  assert.equal(notification.summary.includes('人工门禁'), true)
  assert.equal(notification.summary.includes('需要审批的工作项'), true)
  assert.equal(JSON.stringify(notification).includes('敏感说明'), false)
  assert.equal(JSON.stringify(notification).includes('敏感验收'), false)
  assert.equal(Object.hasOwn(notification, 'payload'), false)
  assert.equal(Object.hasOwn(notification, 'report'), false)
  const slaEscalationNotification = buildExceptionNotification(aggregate, {
    ...event,
    payload: {
      ...event.payload,
      kind: 'sla_escalated',
      reason: 'execute_sla_escalated',
      options: ['continue', 'cancel'],
    },
  })
  assert.equal(slaEscalationNotification.kind, 'sla_escalated')
  assert.equal(slaEscalationNotification.summary.includes('SLA 升级'), true)
  assert.equal(slaEscalationNotification.summary.includes('execute_sla_escalated'), true)
  assert.deepEqual(readNotificationConfig({ SMN_NOTIFY_WEBHOOK_URL: ' http://127.0.0.1:9/hook ', SMN_NOTIFY_TIMEOUT_MS: '500' }), {
    url: 'http://127.0.0.1:9/hook',
    imChat: '',
    timeoutMs: 500,
    maxQueue: 50,
    maxAttempts: 3,
    retryBaseMs: 1000,
    retryMaxMs: 30_000,
  })
  assert.deepEqual(readNotificationConfig({}), {
    url: '',
    imChat: '',
    timeoutMs: 2000,
    maxQueue: 50,
    maxAttempts: 3,
    retryBaseMs: 1000,
    retryMaxMs: 30_000,
  })

  const disabled = new NotificationDispatcher()
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.notify(notification), false)
  assert.equal(disabled.stats().configured, false)
  assert.equal(JSON.stringify(disabled.stats()).includes('http://'), false)

  const lines = []
  const structuredLogger = createStructuredLogger({ sink: { info: line => lines.push(JSON.parse(line)), warn: line => lines.push(JSON.parse(line)), error: line => lines.push(JSON.parse(line)) }, clock: () => NOW })
  const requests = []
  let responder = async () => ({ ok: true, status: 204 })
  const dispatcher = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body), method: options.method, headers: options.headers })
      return await responder()
    },
    timeoutMs: 200,
    maxQueue: 1,
    maxAttempts: 1,
    structuredLogger,
    clock: () => NOW,
  })
  assert.equal(dispatcher.enabled, true)
  assert.equal(dispatcher.notify(notification), true)
  assert.equal(dispatcher.notify({ ...notification, exceptionId: 'exception_2' }), false)
  await dispatcher.flush()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, 'http://127.0.0.1:9/hook')
  assert.equal(requests[0].body.kind, 'gate')
  assert.equal(requests[0].headers['content-type'], 'application/json')
  let stats = dispatcher.stats()
  assert.equal(stats.delivered, 1)
  assert.equal(stats.queued, 1)
  assert.equal(stats.dropped, 1)
  assert.equal(stats.failed, 0)
  assert.equal(JSON.stringify(stats).includes('http://'), false)
  assert.equal(lines.some(record => record.event === 'notification.sent' && record.exceptionId === 'exception_1'), true)
  assert.equal(lines.some(record => record.event === 'notification.dropped' && record.reason === 'queue_full'), true)

  responder = async () => ({ ok: false, status: 503 })
  assert.equal(dispatcher.notify({ ...notification, exceptionId: 'exception_3' }), true)
  await dispatcher.flush()
  stats = dispatcher.stats()
  assert.equal(stats.failed, 1)
  assert.match(stats.lastError, /503/)
  assert.equal(lines.some(record => record.event === 'notification.failed' && record.level === 'warn'), true)

  const timeoutDispatcher = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new Error('aborted by timeout')))
    }),
    timeoutMs: 20,
    maxQueue: 1,
    maxAttempts: 1,
  })
  assert.equal(timeoutDispatcher.notify(notification), true)
  await timeoutDispatcher.flush()
  assert.equal(timeoutDispatcher.stats().failed, 1)
  assert.match(timeoutDispatcher.stats().lastError, /timeout|aborted/)
})

test('actor emits structured command/event logs and notifies on exception openings without leaking payloads', async () => {
  const lines = []
  const structuredLogger = createStructuredLogger({
    sink: { info: line => lines.push(JSON.parse(line)), warn: line => lines.push(JSON.parse(line)), error: line => lines.push(JSON.parse(line)) },
    clock: () => NOW,
  })
  const notified = []
  const { actor, store } = makeActor({
    structuredLogger,
    notifier: { notify: payload => { notified.push(payload); return true } },
  })
  const project = await actor.submit(command('project.create', 'op_project', { name: '日志项目', rootPath: '/tmp/log', policy: { assignment: { mode: 'manual' } } }, 0))
  const objective = await actor.submit(command('objective.create', 'op_objective', { title: '观测', brief: '', risk: 'low' }, project.revision))
  const created = await actor.submit(command('workItem.create', 'op_gated', {
    objectiveId: objective.data.objectiveId,
    title: '需要审批的工作项',
    brief: '敏感说明',
    acceptanceCriteria: ['敏感验收'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'high',
    requiresApproval: true,
  }, objective.revision))
  assert.equal(created.data.autoExceptionsOpened.length, 1)
  assert.equal(notified.length, 1)
  assert.equal(notified[0].kind, 'gate')
  assert.equal(notified[0].workItemId, created.data.workItemId)
  assert.equal(JSON.stringify(notified[0]).includes('敏感说明'), false)
  assert.equal(JSON.stringify(notified[0]).includes('敏感验收'), false)

  const committed = lines.filter(record => record.event === 'command.committed')
  assert.equal(committed.length, 3)
  assert.equal(committed[2].component, 'actor')
  assert.equal(committed[2].operationId, 'op_gated')
  assert.equal(committed[2].correlationId, 'op_gated')
  assert.equal(committed[2].commandType, 'workItem.create')
  assert.equal(committed[2].eventCount >= 1, true)
  const opened = lines.find(record => record.event === 'event.committed' && record.eventType === 'exception.opened')
  assert.ok(opened)
  assert.equal(opened.level, 'warn')
  assert.equal(opened.component, 'actor')
  assert.equal(opened.projectId, PROJECT_ID)
  assert.equal(opened.workItemId, created.data.workItemId)
  assert.equal(opened.exceptionId, created.data.autoExceptionsOpened[0].id)
  assert.equal(opened.kind, 'gate')
  assert.equal(opened.correlationId, 'op_gated')
  assert.equal(opened.actor.kind, 'owner')
  assert.equal(typeof opened.eventId, 'string')
  assert.equal(typeof opened.seq, 'number')
  assert.equal(JSON.stringify(lines).includes('敏感说明'), false)
  assert.equal(JSON.stringify(lines).includes('敏感验收'), false)

  await assert.rejects(
    () => actor.submit(command('objective.create', 'op_stale', { title: '过期', brief: '', risk: 'low' }, 0)),
    error => error.code === 'stale_revision',
  )
  const failed = lines.find(record => record.event === 'command.failed')
  assert.ok(failed)
  assert.equal(failed.component, 'actor')
  assert.equal(failed.operationId, 'op_stale')
  assert.equal(failed.code, 'stale_revision')
  assert.equal(failed.level, 'warn')
  assert.equal(notified.length, 1)
  assert.equal(store.peek().operations.length, 3)
})

test('actor queue and rate limits reject excess writes with retry hints while reads remain available', async () => {
  const lines = []
  const structuredLogger = createStructuredLogger({
    sink: { info: line => lines.push(JSON.parse(line)), warn: line => lines.push(JSON.parse(line)), error: line => lines.push(JSON.parse(line)) },
    clock: () => NOW,
  })
  const queued = makeActor({ maxPendingCommands: 1, commandRateLimit: null, structuredLogger })
  const first = queued.actor.submit(command('project.create', 'op_q1', { name: '排队项目', rootPath: '/tmp/q' }, 0))
  const second = queued.actor.submit(command('project.create', 'op_q2', { name: '排队项目 2', rootPath: '/tmp/q2' }, 0))
  await assert.rejects(
    () => second,
    error => error.code === 'rate_limited' && error.details?.reason === 'queue_full' && error.details?.retryAfterMs > 0,
  )
  await first
  assert.equal(queued.store.peek().operations.length, 1)
  assert.equal(queued.actor.revision(), 1)
  assert.equal(queued.actor.snapshot().project.id, PROJECT_ID)
  assert.equal(lines.some(record => record.event === 'command.rejected' && record.reason === 'queue_full'), true)

  const limited = makeActor({ commandRateLimit: { windowMs: 60_000, max: 2 }, structuredLogger })
  const one = await limited.actor.submit(command('project.create', 'op_r1', { name: '限流项目', rootPath: '/tmp/r', policy: { assignment: { mode: 'manual' } } }, 0))
  const two = await limited.actor.submit(command('objective.create', 'op_r2', { title: '限流目标', brief: '', risk: 'low' }, one.revision))
  await assert.rejects(
    () => limited.actor.submit(command('objective.create', 'op_r3', { title: '被限流的目标', brief: '', risk: 'low' }, two.revision)),
    error => error.code === 'rate_limited' && error.details?.reason === 'command_rate' && error.details?.max === 2 && error.details?.retryAfterMs > 0,
  )
  assert.equal(limited.store.peek().operations.some(operation => operation.operationId === 'op_r3'), false)
  assert.equal(limited.actor.revision(), 2)
  assert.equal(Object.keys(limited.actor.snapshot().objectives).length, 1)
  assert.equal(lines.some(record => record.event === 'command.rejected' && record.reason === 'command_rate'), true)
})

test('CoreService diagnostics exposes metrics, structured log stats and notification stats, and rate limiting keeps reads available', async () => {
  const lines = []
  const structuredLogger = createStructuredLogger({
    sink: { info: line => lines.push(JSON.parse(line)), warn: line => lines.push(JSON.parse(line)), error: line => lines.push(JSON.parse(line)) },
    clock: () => NOW,
  })
  const notifications = new NotificationDispatcher()
  const storageDomain = new FakeStorageDomain()
  const sessions = new FakeSessionAdapter()
  const engine = new CoreService({
    storageDomain,
    sessions,
    projectId: PROJECT_ID,
    projectName: '诊断项目',
    rootPath: '/tmp/obs',
    clock: () => NOW,
    structuredLogger,
    notifications,
    commandRateLimit: { windowMs: 60_000, max: 5 },
    maxPendingCommands: 4,
  })
  await engine.open()
  const asyncCommand = async (type, operationId, payload) => {
    const view = await engine.bootstrap()
    return engine.submitCommand({ type, operationId, expectedRevision: view.revision, payload })
  }
  const objective = await asyncCommand('objective.create', 'op_do', { title: '诊断目标', brief: '', risk: 'low' })
  await asyncCommand('workItem.create', 'op_w1', {
    objectiveId: objective.data.objectiveId,
    title: '就绪工作项',
    brief: '',
    acceptanceCriteria: ['完成'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
  })
  await asyncCommand('workItem.create', 'op_w2', {
    objectiveId: objective.data.objectiveId,
    title: '门禁工作项',
    brief: '',
    acceptanceCriteria: ['批准后执行'],
    requiredRole: 'backend',
    requiredCapabilities: [],
    dependencies: [],
    risk: 'high',
    requiresApproval: true,
  })
  await asyncCommand('policy.update', 'op_policy_1', { review: { maxCycles: 1 } })
  const beforeReject = await engine.bootstrap()
  const diagnostics = await engine.diagnostics()
  assert.equal(diagnostics.metrics.workItems.total, 2)
  assert.equal(diagnostics.metrics.workItems.readyUnassigned.count, 1)
  assert.equal(diagnostics.metrics.exceptions.open, 1)
  assert.equal(diagnostics.metrics.actor.processed >= 5, true)
  assert.equal(diagnostics.metrics.logs.total > 0, true)
  assert.equal(diagnostics.metrics.notifications.configured, false)
  assert.equal(diagnostics.metrics.notifications.enabled, false)
  assert.equal(diagnostics.metrics.budget.usage.projectTokens, 0)
  assert.equal(lines.some(record => record.event === 'command.committed'), true)

  await assert.rejects(
    () => engine.submitCommand({ type: 'policy.update', operationId: 'op_rate_limited', expectedRevision: beforeReject.revision, payload: { review: { maxCycles: 2 } } }),
    error => error.code === 'rate_limited' && error.details?.reason === 'command_rate',
  )
  const reads = await engine.diagnostics({ limit: 10, includeOptions: true })
  assert.equal(reads.metrics.actor.queueDepth, 0)
  assert.equal(reads.workItemOptions.length, 2)
  const afterReject = await engine.bootstrap()
  assert.equal(afterReject.revision, beforeReject.revision)
  assert.equal(afterReject.lastSeq, beforeReject.lastSeq)
  assert.equal(afterReject.snapshot.policy.review.maxCycles, 1)
  await engine.close()
})
