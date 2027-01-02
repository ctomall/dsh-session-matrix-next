import { StateStore } from './host/state.js'
import { UpdateManager, CURRENT_VERSION } from './host/update.js'
import { MatrixNextHttp } from './host/http.js'
import { ProjectHub, DEFAULT_MAX_PROJECTS } from './host/application/project-hub.js'
import { DshSessionAdapter } from './host/adapters/sessions.js'
import { OutboxWorker } from './host/application/outbox-worker.js'
import { TimerManager } from './host/application/timer-manager.js'
import { SeatToolManager } from './host/application/agent-tools.js'
import { BudgetManager } from './host/application/budget-manager.js'
import { RetentionWorker } from './host/application/retention-worker.js'
import { SessionRotationWorker } from './host/application/session-rotation-worker.js'
import { MetricsWorker } from './host/application/metrics-worker.js'
import { GlobalRateLimiter, normalizeGlobalRateLimit } from './host/application/global-rate-limit.js'
import { createStructuredLogger, createFileLogSink, readLogRotationConfig } from './host/infra/structured-log.js'
import { join } from 'node:path'
import {
  ImNotificationDispatcher,
  NotificationDispatcher,
  NotificationRouter,
  readNotificationConfig,
} from './host/application/notifications.js'

export const name = 'session-matrix-next'
export const inject = ['webServer', 'storageDomain', 'sessionController']

function envPositiveInteger(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === null || raw === '') return fallback
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}

function readRuntimeLimits() {
  const rateMaxRaw = process.env.SMN_COMMAND_RATE_MAX
  const commandRateLimit = rateMaxRaw === '0'
    ? null
    : {
        windowMs: envPositiveInteger('SMN_COMMAND_RATE_WINDOW_MS', 60_000),
        max: envPositiveInteger('SMN_COMMAND_RATE_MAX', 600),
      }
  const queueRaw = process.env.SMN_COMMAND_QUEUE_LIMIT
  const maxPendingCommands = queueRaw === '0' ? 0 : envPositiveInteger('SMN_COMMAND_QUEUE_LIMIT', 64)
  const maxProjects = envPositiveInteger('SMN_MAX_PROJECTS', DEFAULT_MAX_PROJECTS)
  const retentionIntervalMs = envPositiveInteger('SMN_RETENTION_INTERVAL_MS', 60_000)
  const metricsIntervalMs = envPositiveInteger('SMN_METRICS_INTERVAL_MS', 15_000)
  const globalRateRaw = process.env.SMN_GLOBAL_RATE_MAX
  const globalRateLimit = globalRateRaw === '0'
    ? null
    : normalizeGlobalRateLimit({
        windowMs: envPositiveInteger('SMN_GLOBAL_RATE_WINDOW_MS', 60_000),
        max: envPositiveInteger('SMN_GLOBAL_RATE_MAX', 1200),
      })
  return { commandRateLimit, maxPendingCommands, maxProjects, retentionIntervalMs, metricsIntervalMs, globalRateLimit }
}

function resolveStructuredLogFile(ctx) {
  if (typeof process.env.SMN_LOG_FILE === 'string' && process.env.SMN_LOG_FILE.trim().length > 0) {
    return process.env.SMN_LOG_FILE.trim()
  }
  try {
    const dshHomePath = typeof ctx.get === 'function' ? ctx.get('dshHomePath') : null
    if (typeof dshHomePath === 'function') return dshHomePath('logs', 'session-matrix-next.log')
  } catch {}
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0) {
    return join(process.env.DSH_HOME, 'logs', 'session-matrix-next.log')
  }
  return null
}

async function listAgentPresets(ctx) {
  const service = typeof ctx.get === 'function' ? ctx.get('agentPresets') : null
  if (service === null || service === undefined) return []
  const roster = typeof service.remoteExportList === 'function'
    ? await service.remoteExportList()
    : { presets: await service.list() }
  return Array.isArray(roster?.presets) ? roster.presets : []
}

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const logRotation = readLogRotationConfig(process.env)
  const fileSink = createFileLogSink(resolveStructuredLogFile(ctx), logRotation)
  const sink = {
    debug: line => { fileSink?.write(line); try { logger?.debug?.(line) } catch {} },
    info: line => { fileSink?.write(line); try { logger?.info?.(line) } catch {} },
    warn: line => { fileSink?.write(line); try { logger?.warn?.(line) } catch {} },
    error: line => { fileSink?.write(line); try { logger?.error?.(line) } catch {} },
    stats: () => fileSink?.stats() ?? null,
  }
  const structuredLogger = createStructuredLogger({ sink })
  const notificationConfig = readNotificationConfig(process.env)
  // Resolve the optional DSH IM service lazily: another bundle may register it
  // after this plugin is applied.
  const resolveIm = typeof ctx.get === 'function'
    ? () => {
        try {
          return ctx.get('im') ?? null
        } catch {
          return null
        }
      }
    : null
  const notificationOptions = {
    timeoutMs: notificationConfig.timeoutMs,
    maxQueue: notificationConfig.maxQueue,
    maxAttempts: notificationConfig.maxAttempts,
    retryBaseMs: notificationConfig.retryBaseMs,
    retryMaxMs: notificationConfig.retryMaxMs,
    structuredLogger,
    clock: () => new Date().toISOString(),
  }
  const notifications = new NotificationRouter({
    dispatchers: [
      new NotificationDispatcher({ url: notificationConfig.url, ...notificationOptions }),
      new ImNotificationDispatcher({ resolveIm, chat: notificationConfig.imChat, ...notificationOptions }),
    ],
  })
  const limits = readRuntimeLimits()
  const globalRateLimiter = limits.globalRateLimit === null ? null : new GlobalRateLimiter(limits.globalRateLimit)
  const store = new StateStore(ctx)
  let hub = null
  let http = null
  let tools = null
  let metricsWorker = null
  const runtimeWorkers = new Map()
  let workersEnabled = false
  function startRuntimeWorkers(runtime) {
    if (runtimeWorkers.has(runtime.projectId)) return
    const worker = new OutboxWorker({ core: runtime.core, sessions, logger, structuredLogger })
    const timers = new TimerManager({ core: runtime.core, sessions, logger, structuredLogger })
    const budget = new BudgetManager({ core: runtime.core, sessions, logger, structuredLogger })
    const retention = new RetentionWorker({
      core: runtime.core,
      clock: () => new Date().toISOString(),
      intervalMs: limits.retentionIntervalMs,
      logger,
      structuredLogger,
    })
    const rotation = new SessionRotationWorker({
      hub,
      projectId: runtime.projectId,
      logger,
      structuredLogger,
    })
    runtimeWorkers.set(runtime.projectId, { worker, timers, budget, retention, rotation })
    worker.start()
    timers.start()
    budget.start()
    retention.start()
    rotation.start()
  }
  async function stopWorkerEntry(entry) {
    const { worker, timers, budget, retention, rotation } = entry
    await rotation.stop().catch(() => {})
    await retention.stop().catch(() => {})
    await budget.stop().catch(() => {})
    await timers.stop().catch(() => {})
    await worker.stop().catch(() => {})
  }
  async function stopProjectWorkers(projectId) {
    const entry = runtimeWorkers.get(projectId)
    if (entry === undefined) return
    runtimeWorkers.delete(projectId)
    await stopWorkerEntry(entry)
  }
  async function stopRuntimeWorkers() {
    for (const projectId of [...runtimeWorkers.keys()]) {
      await stopProjectWorkers(projectId)
    }
  }
  let sessions = null
  try {
    await store.open()
    sessions = new DshSessionAdapter(ctx.sessionController, {
      workspaceRegistry: () => (typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') ?? null : null),
      workspaceController: () => (typeof ctx.get === 'function' ? ctx.get('workspaceController') ?? null : null),
    })
    hub = new ProjectHub({
      storageDomain: ctx.storageDomain,
      sessions,
      structuredLogger,
      notifications,
      commandRateLimit: limits.commandRateLimit,
      maxPendingCommands: limits.maxPendingCommands,
      globalRateLimiter,
      pluginVersion: CURRENT_VERSION,
      maxProjects: limits.maxProjects,
      constraintFileSync: true,
      listAgentPresets: () => listAgentPresets(ctx),
      onRuntimeOpened: runtime => {
        if (workersEnabled) startRuntimeWorkers(runtime)
      },
      onRuntimeClosed: async runtime => {
        await stopProjectWorkers(runtime.projectId)
      },
    })
    await hub.open()
    metricsWorker = new MetricsWorker({
      hub,
      intervalMs: limits.metricsIntervalMs,
      logger,
      structuredLogger,
    })
    metricsWorker.start()
    const upgrader = new UpdateManager({
      getPluginManager: () => ctx.get('pluginManager'),
      currentVersion: CURRENT_VERSION,
    })
    http = new MatrixNextHttp({
      webServer: ctx.webServer,
      store,
      upgrader,
      logger,
      structuredLogger,
      version: CURRENT_VERSION,
      engine: hub,
    })
    http.install()
    tools = new SeatToolManager({ ctx, core: hub, logger })
    await tools.start()
    workersEnabled = true
    for (const runtime of hub.runtimes.values()) startRuntimeWorkers(runtime)
    ctx.effect(() => async () => {
      await tools?.stop().catch(() => {})
      await metricsWorker?.stop().catch(() => {})
      await stopRuntimeWorkers().catch(() => {})
      http?.dispose()
      await hub?.close().catch(() => {})
      notifications.close()
      await store.close().catch(() => {})
    }, 'session-matrix-next: host resources')
  } catch (error) {
    await tools?.stop().catch(() => {})
    await metricsWorker?.stop().catch(() => {})
    await stopRuntimeWorkers().catch(() => {})
    http?.dispose()
    await hub?.close().catch(() => {})
    notifications.close()
    await store.close().catch(() => {})
    throw error
  }
}
