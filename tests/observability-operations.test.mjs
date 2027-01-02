import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CommitStore } from '../host/infra/commit-store.js'
import { ProjectActor } from '../host/application/actor.js'
import { CoreService, CORE_DOMAIN_NAME, CORE_TABLE_NAME } from '../host/core-service.js'
import { ProjectHub } from '../host/application/project-hub.js'
import { MetricsWorker } from '../host/application/metrics-worker.js'
import { GlobalRateLimiter, normalizeGlobalRateLimit } from '../host/application/global-rate-limit.js'
import { createFileLogSink, createStructuredLogger, readLogRotationConfig } from '../host/infra/structured-log.js'
import {
  DEFAULT_NOTIFICATION_MAX_ATTEMPTS,
  DEFAULT_NOTIFICATION_RETRY_BASE_MS,
  DEFAULT_NOTIFICATION_RETRY_MAX_MS,
  ImNotificationDispatcher,
  NotificationDispatcher,
  NotificationRouter,
  readNotificationConfig,
} from '../host/application/notifications.js'
import { FakeKvTable, FakeSessionAdapter } from '../tests-support/fake-adapters.mjs'

const NOW = '2027-02-02T00:00:00.000Z'
const PROJECT_ID = 'project_obs_ops'

class PersistentDomain {
  constructor() {
    this.units = new Map()
  }

  async open(spec) {
    let tables = this.units.get(spec.name)
    if (tables === undefined) {
      tables = new Map()
      this.units.set(spec.name, tables)
    }
    for (const tableName of Object.keys(spec.tables ?? {})) {
      if (!tables.has(tableName)) tables.set(tableName, new FakeKvTable())
    }
    return {
      name: spec.name,
      table(name) {
        const table = tables.get(name)
        if (table === undefined) throw new Error('table 不存在：' + name)
        return table
      },
      close: async () => {},
    }
  }

  table(domainName, tableName) {
    return this.units.get(domainName)?.get(tableName)
  }
}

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

function makeCollector() {
  const lines = []
  const sink = {
    info: line => lines.push(JSON.parse(line)),
    warn: line => lines.push(JSON.parse(line)),
    error: line => lines.push(JSON.parse(line)),
  }
  return { lines, sink }
}

function snapshot() {
  return {
    event: 'exception.opened',
    exceptionId: 'exception_metric',
    projectId: PROJECT_ID,
    workItemId: 'wi_1',
    kind: 'gate',
    summary: '[会话矩阵] 人工门禁：需要审批的工作项',
    text: '[会话矩阵] 人工门禁：需要审批的工作项',
  }
}

test('log rotation bounds active and archive files by size and count', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smn-log-rotation-'))
  try {
    const file = join(dir, 'nested', 'ops.jsonl')
    const sink = createFileLogSink(file, { maxBytes: 50, maxFiles: 4 })
    assert.ok(sink)
    for (let index = 0; index < 6; index += 1) sink.write(JSON.stringify({ i: index, pad: 'xxxx' }))
    assert.equal(existsSync(file), true)
    assert.equal(existsSync(file + '.1'), true)
    assert.equal(existsSync(file + '.2'), true)
    assert.equal(existsSync(file + '.3'), false)
    const readLines = target => readFileSync(target, 'utf8').trim().split('\n').filter(Boolean)
    const all = [file, file + '.1', file + '.2'].flatMap(readLines)
    assert.equal(all.length, 6)
    assert.deepEqual(all.map(line => JSON.parse(line).i).sort(), [0, 1, 2, 3, 4, 5])
    const stats = sink.stats()
    assert.equal(stats.maxBytes, 50)
    assert.equal(stats.maxFiles, 4)
    assert.equal(stats.rotations, 2)
    assert.equal(typeof stats.lastRotatedAt, 'string')
    assert.ok(stats.bytes > 0 && stats.bytes <= 50)

    const capped = join(dir, 'capped.jsonl')
    const cappedSink = createFileLogSink(capped, { maxBytes: 50, maxFiles: 2 })
    for (let index = 0; index < 5; index += 1) cappedSink.write(JSON.stringify({ i: index, pad: 'xxxx' }))
    assert.equal(existsSync(capped), true)
    assert.equal(existsSync(capped + '.1'), true)
    assert.equal(existsSync(capped + '.2'), false)
    assert.ok(readLines(capped).length + readLines(capped + '.1').length <= 4)
    assert.ok(cappedSink.stats().rotations >= 2)

    const disabled = join(dir, 'disabled.jsonl')
    const disabledSink = createFileLogSink(disabled, { maxBytes: 0, maxFiles: 3 })
    for (let index = 0; index < 8; index += 1) disabledSink.write(JSON.stringify({ i: index, pad: 'x'.repeat(40) }))
    assert.equal(disabledSink.stats().rotations, 0)
    assert.equal(readLines(disabled).length, 8)

    assert.deepEqual(readLogRotationConfig({}), { maxBytes: 5 * 1024 * 1024, maxFiles: 5 })
    assert.deepEqual(readLogRotationConfig({ SMN_LOG_MAX_BYTES: '0', SMN_LOG_MAX_FILES: '3' }), { maxBytes: 0, maxFiles: 3 })
    assert.deepEqual(readLogRotationConfig({ SMN_LOG_MAX_BYTES: 'bad', SMN_LOG_MAX_FILES: '0' }), { maxBytes: 5 * 1024 * 1024, maxFiles: 5 })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('structured logger exposes rotation stats and restores cumulative counters', () => {
  const collector = makeCollector()
  const rotatingSink = {
    ...collector.sink,
    stats: () => ({ file: 'x.log', maxBytes: 50, maxFiles: 2, bytes: 10, rotations: 1, lastRotatedAt: NOW }),
  }
  const first = createStructuredLogger({ sink: rotatingSink, clock: () => NOW })
  first.info('actor', 'one', { projectId: PROJECT_ID })
  first.warn('actor', 'two', { projectId: PROJECT_ID })
  assert.equal(first.stats().sink.rotations, 1)
  assert.equal(first.stats().total, 2)
  const second = createStructuredLogger({ sink: collector.sink, clock: () => NOW })
  second.restoreStats(first.stats())
  second.error('actor', 'three', { projectId: PROJECT_ID })
  const stats = second.stats()
  assert.equal(stats.total, 3)
  assert.deepEqual(stats.byLevel, { debug: 0, info: 1, warn: 1, error: 1 })
  assert.equal(stats.buffered, 1)
  assert.equal(stats.sink, null)
})

test('webhook notifications retry retryable failures with bounded backoff and stop at maxAttempts', async () => {
  const collector = makeCollector()
  const structuredLogger = createStructuredLogger({ sink: collector.sink, clock: () => NOW })
  let calls = 0
  const dispatcher = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: async () => {
      calls += 1
      if (calls < 3) return { ok: false, status: 503 }
      return { ok: true, status: 204 }
    },
    timeoutMs: 200,
    maxAttempts: 3,
    retryBaseMs: 5,
    retryMaxMs: 20,
    structuredLogger,
    clock: () => NOW,
  })
  assert.equal(dispatcher.notify(snapshot()), true)
  await dispatcher.flush()
  assert.equal(calls, 3)
  let stats = dispatcher.stats()
  assert.equal(stats.queued, 1)
  assert.equal(stats.pending, 0)
  assert.equal(stats.delivered, 1)
  assert.equal(stats.failed, 2)
  assert.equal(stats.retried, 2)
  assert.equal(stats.exhausted, 0)
  assert.equal(stats.maxAttempts, 3)
  assert.equal(stats.retryBaseMs, 5)
  assert.equal(collector.lines.filter(line => line.event === 'notification.failed' && line.willRetry === true).length, 2)
  assert.equal(collector.lines.filter(line => line.event === 'notification.retry_scheduled').length, 2)
  assert.equal(collector.lines.some(line => line.event === 'notification.sent' && line.attempt === 3), true)

  let exhaustedCalls = 0
  const exhausted = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: async () => {
      exhaustedCalls += 1
      return { ok: false, status: 503 }
    },
    maxAttempts: 2,
    retryBaseMs: 5,
    retryMaxMs: 20,
    clock: () => NOW,
  })
  assert.equal(exhausted.notify(snapshot()), true)
  await exhausted.flush()
  assert.equal(exhaustedCalls, 2)
  stats = exhausted.stats()
  assert.equal(stats.delivered, 0)
  assert.equal(stats.failed, 2)
  assert.equal(stats.retried, 1)
  assert.equal(stats.exhausted, 1)
  assert.match(stats.lastError, /503/)

  let rejectionCalls = 0
  const rejected = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: async () => {
      rejectionCalls += 1
      return { ok: false, status: 400 }
    },
    maxAttempts: 3,
    retryBaseMs: 5,
    clock: () => NOW,
  })
  assert.equal(rejected.notify(snapshot()), true)
  await rejected.flush()
  assert.equal(rejectionCalls, 1)
  assert.equal(rejected.stats().failed, 1)
  assert.equal(rejected.stats().retried, 0)
  assert.equal(rejected.stats().exhausted, 1)

  assert.equal(DEFAULT_NOTIFICATION_MAX_ATTEMPTS, 3)
  assert.equal(DEFAULT_NOTIFICATION_RETRY_BASE_MS, 1000)
  assert.equal(DEFAULT_NOTIFICATION_RETRY_MAX_MS, 30_000)
  assert.equal(readNotificationConfig({ SMN_NOTIFY_IM_CHAT: ' bot:group/1 ', SMN_NOTIFY_MAX_ATTEMPTS: '4', SMN_NOTIFY_RETRY_BASE_MS: '50' }).imChat, 'bot:group/1')
  assert.equal(readNotificationConfig({ SMN_NOTIFY_MAX_ATTEMPTS: '4', SMN_NOTIFY_RETRY_BASE_MS: '50' }).maxAttempts, 4)
  assert.equal(readNotificationConfig({ SMN_NOTIFY_MAX_ATTEMPTS: '4', SMN_NOTIFY_RETRY_BASE_MS: '50' }).retryBaseMs, 50)
})

test('IM dispatcher sends the minimal summary through DSH IM and the router fans out to both channels', async () => {
  const imCalls = []
  const im = {
    async sendMarkdown(chat, text, options) {
      imCalls.push({ chat, text, options })
      return { status: 'confirmed' }
    },
  }
  const imDispatcher = new ImNotificationDispatcher({ im, chat: 'bot:group/1', maxAttempts: 1, clock: () => NOW })
  assert.equal(imDispatcher.enabled, true)
  assert.equal(imDispatcher.stats().channel, 'im')
  assert.equal(imDispatcher.notify(snapshot()), true)
  await imDispatcher.flush()
  assert.equal(imCalls.length, 1)
  assert.equal(imCalls[0].chat, 'bot:group/1')
  assert.equal(imCalls[0].text, snapshot().summary)
  assert.equal(imCalls[0].options.operationId, 'smn-notify:exception_metric')
  assert.equal(imDispatcher.stats().delivered, 1)
  assert.equal(imDispatcher.stats().failed, 0)

  const webhookCalls = []
  const webhook = new NotificationDispatcher({
    url: 'http://127.0.0.1:9/hook',
    fetchImpl: async () => {
      webhookCalls.push(1)
      return { ok: true, status: 204 }
    },
    maxAttempts: 1,
    clock: () => NOW,
  })
  const router = new NotificationRouter({ dispatchers: [webhook, imDispatcher] })
  assert.equal(router.notify(snapshot()), true)
  await router.flush()
  assert.equal(webhookCalls.length, 1)
  assert.equal(imCalls.length, 2)
  let stats = router.stats()
  assert.equal(stats.enabled, true)
  assert.equal(stats.configured, true)
  assert.equal(stats.channel, 'webhook+im')
  assert.equal(stats.delivered, 3)
  assert.equal(stats.channels.length, 2)
  assert.equal(JSON.stringify(stats).includes('127.0.0.1'), false)

  const restoredWebhook = new NotificationDispatcher({ url: 'http://127.0.0.1:9/hook', fetchImpl: async () => ({ ok: true, status: 204 }), clock: () => NOW })
  const restoredIm = new ImNotificationDispatcher({ im, chat: 'bot:group/1', clock: () => NOW })
  const restoredRouter = new NotificationRouter({ dispatchers: [restoredWebhook, restoredIm] })
  restoredRouter.restoreStats(stats)
  stats = restoredRouter.stats()
  assert.equal(stats.delivered, 3)
  assert.equal(stats.channels.find(channel => channel.channel === 'webhook').delivered, 1)
  assert.equal(stats.channels.find(channel => channel.channel === 'im').delivered, 2)

  const unavailable = new ImNotificationDispatcher({ im: null, chat: 'bot:group/1' })
  assert.equal(unavailable.configured, true)
  assert.equal(unavailable.enabled, false)
  assert.equal(unavailable.notify(snapshot()), false)
  let lateIm = null
  const lazy = new ImNotificationDispatcher({
    resolveIm: () => lateIm,
    chat: 'bot:group/1',
    maxAttempts: 2,
    retryBaseMs: 5,
    clock: () => NOW,
  })
  assert.equal(lazy.enabled, true)
  assert.equal(lazy.notify(snapshot()), true)
  lateIm = im
  await lazy.flush()
  assert.equal(lazy.stats().delivered, 1)
  assert.equal(lazy.stats().failed, 0)
  assert.equal(lazy.stats().retried, 0)
  assert.equal(lazy.stats().exhausted, 0)
  const disabledRouter = new NotificationRouter({ dispatchers: [new NotificationDispatcher(), new ImNotificationDispatcher()] })
  assert.equal(disabledRouter.notify(snapshot()), false)
  assert.equal(disabledRouter.stats().enabled, false)
  assert.equal(disabledRouter.stats().channel, null)
})

test('global rate limiter shares one window across projects and skips internal actor bookkeeping', async () => {
  assert.equal(normalizeGlobalRateLimit(null), null)
  assert.deepEqual(normalizeGlobalRateLimit({ windowMs: 5000, max: 0 }), { windowMs: 5000, max: 0 })
  assert.deepEqual(normalizeGlobalRateLimit({ max: 10 }), { windowMs: 60_000, max: 10 })
  const disabled = new GlobalRateLimiter({ max: 0 })
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.consume().allowed, true)
  assert.equal(disabled.stats().enabled, false)
  let nowMs = 0
  const limiter = new GlobalRateLimiter({ windowMs: 1000, max: 2, now: () => nowMs })
  assert.equal(limiter.consume().allowed, true)
  assert.equal(limiter.consume().allowed, true)
  const blocked = limiter.consume()
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.reason, 'global_rate')
  assert.equal(blocked.retryAfterMs, 1000)
  nowMs = 1000
  assert.equal(limiter.consume().allowed, true)
  const stats = limiter.stats()
  assert.equal(stats.enabled, true)
  assert.equal(stats.allowed, 3)
  assert.equal(stats.rejected, 1)
  assert.equal(stats.used, 1)
  assert.equal(stats.max, 2)

  const restored = new GlobalRateLimiter({ windowMs: 1000, max: 2, now: () => nowMs })
  restored.restoreStats(stats)
  assert.equal(restored.stats().allowed, 3)
  assert.equal(restored.stats().rejected, 1)

  const store = new CommitStore({ storage: new MemoryStorage(), projectId: PROJECT_ID, now: () => NOW })
  const actorLimiter = new GlobalRateLimiter({ windowMs: 60_000, max: 1 })
  const actor = new ProjectActor({
    store,
    clock: () => NOW,
    commandRateLimit: null,
    globalRateLimiter: actorLimiter,
  })
  await actor.submit({
    type: 'project.create',
    operationId: 'op_project',
    expectedRevision: 0,
    actor: { kind: 'owner', id: 'owner' },
    payload: { name: 'Global limit project', rootPath: '/tmp/global-limit' },
  })
  await assert.rejects(
    () => actor.submit({
      type: 'policy.update',
      operationId: 'op_owner_limited',
      expectedRevision: 1,
      actor: { kind: 'owner', id: 'owner' },
      payload: { review: { maxCycles: 2 } },
    }),
    error => error.code === 'rate_limited' && error.details?.reason === 'global_rate' && error.details?.scope === 'global',
  )
  const internal = await actor.submit({
    type: 'policy.update',
    operationId: 'op_internal_bypass',
    expectedRevision: 1,
    actor: { kind: 'system', id: 'outbox' },
    payload: { review: { maxCycles: 3 } },
  })
  assert.equal(internal.replayed, false)
  assert.equal(actor.snapshot().policy.review.maxCycles, 3)
  assert.equal(actorLimiter.stats().allowed, 1)
  assert.equal(actorLimiter.stats().rejected, 1)

  const domain = new PersistentDomain()
  const sessions = new FakeSessionAdapter()
  const sharedLimiter = new GlobalRateLimiter({ windowMs: 60_000, max: 2 })
  const first = new CoreService({
    storageDomain: domain,
    sessions,
    projectId: 'project_global_a',
    projectName: 'Global A',
    rootPath: '/tmp/global-a',
    clock: () => NOW,
    commandRateLimit: null,
    globalRateLimiter: sharedLimiter,
  })
  const second = new CoreService({
    storageDomain: domain,
    sessions,
    projectId: 'project_global_b',
    projectName: 'Global B',
    rootPath: '/tmp/global-b',
    clock: () => NOW,
    commandRateLimit: null,
    globalRateLimiter: sharedLimiter,
  })
  await first.open()
  await second.open()
  const firstBoot = await first.bootstrap()
  const secondBoot = await second.bootstrap()
  await first.submitCommand({
    type: 'policy.update',
    operationId: 'op_global_a',
    expectedRevision: firstBoot.revision,
    payload: { review: { maxCycles: 2 } },
  })
  await second.submitCommand({
    type: 'policy.update',
    operationId: 'op_global_b',
    expectedRevision: secondBoot.revision,
    payload: { review: { maxCycles: 2 } },
  })
  const thirdBoot = await first.bootstrap()
  await assert.rejects(
    () => first.submitCommand({
      type: 'policy.update',
      operationId: 'op_global_third',
      expectedRevision: thirdBoot.revision,
      payload: { review: { maxCycles: 2 } },
    }),
    error => error.code === 'rate_limited' && error.details?.reason === 'global_rate',
  )
  const diagnostics = await first.diagnostics()
  assert.equal(diagnostics.metrics.globalRateLimit.enabled, true)
  assert.equal(diagnostics.metrics.globalRateLimit.allowed, 2)
  assert.equal(diagnostics.metrics.globalRateLimit.rejected, 1)
  assert.equal((await first.bootstrap()).revision, thirdBoot.revision)
  await first.close()
  await second.close()
})

test('project metrics persistence survives restart and exposes restored actor counters', async () => {
  const domain = new PersistentDomain()
  const sessions = new FakeSessionAdapter()
  const clock = { now: NOW }
  const collector = makeCollector()
  const logger = createStructuredLogger({ sink: collector.sink, clock: () => clock.now })
  let engine = new CoreService({
    storageDomain: domain,
    sessions,
    projectId: PROJECT_ID,
    projectName: 'Metrics project',
    rootPath: '/tmp/metrics-project',
    clock: () => clock.now,
    structuredLogger: logger,
  })
  await engine.open()
  const boot = await engine.bootstrap()
  await engine.submitCommand({
    type: 'objective.create',
    operationId: 'op_metric_objective',
    expectedRevision: boot.revision,
    payload: { title: 'Metrics goal', brief: '', risk: 'low' },
  })
  const before = await engine.diagnostics()
  const saved = await engine.persistMetrics()
  assert.equal(saved.saved, true)
  assert.equal(saved.savedAt, clock.now)
  const raw = domain.table(CORE_DOMAIN_NAME, CORE_TABLE_NAME).get('observability/project/' + PROJECT_ID)
  assert.equal(raw.format, 'smn-observability/1')
  assert.equal(raw.scope, 'project')
  assert.equal(raw.projectId, PROJECT_ID)
  assert.equal(raw.actor.processed, before.metrics.actor.processed)
  await engine.close()

  engine = new CoreService({
    storageDomain: domain,
    sessions: new FakeSessionAdapter(),
    projectId: PROJECT_ID,
    projectName: 'Metrics project',
    rootPath: '/tmp/metrics-project',
    clock: () => clock.now,
    structuredLogger: createStructuredLogger({ sink: collector.sink, clock: () => clock.now }),
  })
  await engine.open()
  const after = await engine.diagnostics()
  assert.equal(after.metrics.persistence.project.restored, true)
  assert.equal(after.metrics.persistence.project.lastSavedAt, clock.now)
  assert.equal(after.metrics.persistence.project.lastError, null)
  assert.equal(after.metrics.persistence.global, null)
  assert.equal(after.metrics.actor.processed, before.metrics.actor.processed)
  assert.equal(after.metrics.actor.failed, before.metrics.actor.failed)
  assert.equal(after.metrics.actor.maxQueueDepth, before.metrics.actor.maxQueueDepth)
  assert.equal(after.metrics.actor.recent.count, before.metrics.actor.recent.count)
  assert.equal(after.metrics.actor.queueDepth, 0)
  assert.equal(await engine.persistMetrics({ savedAt: 'not-a-timestamp' }).then(result => result.saved), true)
  engine.store.readOnly = { reason: 'schema_too_new', storedVersion: 2, supportedVersion: 1 }
  const skipped = await engine.persistMetrics()
  assert.deepEqual(skipped, { saved: false, reason: 'read_only', savedAt: null })
  engine.store.readOnly = null
  await engine.close()
})

test('hub persists and restores global logger, notification and global-rate counters', async () => {
  const domain = new PersistentDomain()
  const clock = { now: NOW }
  function makeRuntime() {
    const collector = makeCollector()
    const logger = createStructuredLogger({ sink: collector.sink, clock: () => clock.now })
    const webhook = new NotificationDispatcher({
      url: 'http://127.0.0.1:9/hook',
      fetchImpl: async () => ({ ok: true, status: 204 }),
      maxAttempts: 1,
      clock: () => clock.now,
      structuredLogger: logger,
    })
    const imCalls = []
    const im = {
      async sendMarkdown(chat, text, options) {
        imCalls.push({ chat, text, options })
        return { status: 'confirmed' }
      },
    }
    const imDispatcher = new ImNotificationDispatcher({
      im,
      chat: 'bot:group/1',
      maxAttempts: 1,
      clock: () => clock.now,
      structuredLogger: logger,
    })
    const notifications = new NotificationRouter({ dispatchers: [webhook, imDispatcher] })
    const limiter = new GlobalRateLimiter({ windowMs: 60_000, max: 100 })
    return { collector, logger, notifications, limiter, imCalls }
  }
  const first = makeRuntime()
  let hub = new ProjectHub({
    storageDomain: domain,
    sessions: new FakeSessionAdapter(),
    clock: () => clock.now,
    structuredLogger: first.logger,
    notifications: first.notifications,
    globalRateLimiter: first.limiter,
    commandRateLimit: null,
    maxPendingCommands: 0,
  })
  await hub.open()
  const boot = await hub.bootstrap({ projectId: 'project_default' })
  await hub.submitCommand({
    type: 'policy.update',
    operationId: 'op_hub_metrics',
    expectedRevision: boot.revision,
    payload: { review: { maxCycles: 2 } },
  }, 'project_default')
  assert.equal(first.notifications.notify(snapshot()), true)
  await first.notifications.flush()
  const before = await hub.diagnostics({ projectId: 'project_default' })
  const saved = await hub.persistMetrics({ trigger: 'manual' })
  assert.equal(saved.saved, true)
  assert.equal(saved.projects[0].saved, true)
  const globalRaw = domain.table(CORE_DOMAIN_NAME, CORE_TABLE_NAME).get('observability/global')
  assert.equal(globalRaw.format, 'smn-observability/1')
  assert.equal(globalRaw.scope, 'global')
  assert.equal(globalRaw.notifications.delivered, 2)
  assert.equal(globalRaw.globalRateLimit.allowed >= 1, true)
  await hub.close()

  const second = makeRuntime()
  hub = new ProjectHub({
    storageDomain: domain,
    sessions: new FakeSessionAdapter(),
    clock: () => clock.now,
    structuredLogger: second.logger,
    notifications: second.notifications,
    globalRateLimiter: second.limiter,
    commandRateLimit: null,
    maxPendingCommands: 0,
  })
  await hub.open()
  const after = await hub.diagnostics({ projectId: 'project_default' })
  assert.equal(after.metrics.persistence.global.restored, true)
  assert.equal(after.metrics.persistence.global.lastError, null)
  assert.equal(typeof after.metrics.persistence.global.lastSavedAt, 'string')
  assert.equal(after.metrics.persistence.project.restored, true)
  assert.equal(after.metrics.actor.processed, before.metrics.actor.processed)
  assert.equal(after.metrics.notifications.delivered, 2)
  assert.equal(after.metrics.notifications.channels.length, 2)
  assert.equal(after.metrics.notifications.channel, 'webhook+im')
  assert.equal(after.metrics.logs.total >= before.metrics.logs.total, true)
  assert.equal(after.metrics.globalRateLimit.enabled, true)
  assert.equal(after.metrics.globalRateLimit.allowed >= before.metrics.globalRateLimit.allowed, true)
  assert.equal(after.metrics.globalRateLimit.allowed, before.metrics.globalRateLimit.allowed)
  assert.equal(second.limiter.stats().allowed, first.limiter.stats().allowed)
  await hub.close()
})

test('MetricsWorker periodically persists and stops cleanly', async () => {
  let calls = 0
  const hub = {
    async persistMetrics() {
      calls += 1
      return { saved: true, savedAt: NOW }
    },
  }
  const worker = new MetricsWorker({ hub, intervalMs: 5 })
  worker.start()
  const deadline = Date.now() + 1000
  while (calls < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.ok(calls >= 2)
  await worker.stop()
  assert.equal(worker.timer, null)
  assert.equal(worker.running, false)
  const settled = calls
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(calls, settled)
  assert.equal(worker.lastResult.saved, true)
  assert.equal(worker.lastError, null)

  const lines = []
  const structuredLogger = {
    emit: (level, component, event, fields) => lines.push({ level, component, event, ...fields }),
    warn: (component, event, fields) => lines.push({ level: 'warn', component, event, ...fields }),
    error: (component, event, fields) => lines.push({ level: 'error', component, event, ...fields }),
    info: (component, event, fields) => lines.push({ level: 'info', component, event, ...fields }),
  }
  const failing = new MetricsWorker({ hub: { async persistMetrics() { throw new Error('write failed') } }, intervalMs: 1000, structuredLogger })
  assert.equal(await failing.tick(), null)
  assert.ok(failing.lastError instanceof Error)
  assert.equal(lines.some(line => line.event === 'worker.log' && line.level === 'error'), true)

  let warnCount = 0
  const warnings = []
  const warnWorker = new MetricsWorker({
    hub: { async persistMetrics() { return { saved: false, reason: 'write_failed' } } },
    intervalMs: 1000,
    structuredLogger: { warn: (...args) => warnings.push(args), emit: (...args) => warnings.push(args), error: (...args) => warnings.push(args), info: (...args) => warnings.push(args) },
  })
  await warnWorker.tick()
  warnCount = warnings.length
  assert.ok(warnCount >= 1)
})
