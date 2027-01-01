import { StateStore } from './host/state.js'
import { UpdateManager, CURRENT_VERSION } from './host/update.js'
import { MatrixNextHttp } from './host/http.js'
import { CoreService } from './host/core-service.js'
import { DshSessionAdapter } from './host/adapters/sessions.js'
import { OutboxWorker } from './host/application/outbox-worker.js'
import { TimerManager } from './host/application/timer-manager.js'
import { SeatToolManager } from './host/application/agent-tools.js'
import { BudgetManager } from './host/application/budget-manager.js'
import { createStructuredLogger, createFileLogSink } from './host/infra/structured-log.js'
import { join } from 'node:path'
import { NotificationDispatcher, readNotificationConfig } from './host/application/notifications.js'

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
  return { commandRateLimit, maxPendingCommands }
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

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const fileSink = createFileLogSink(resolveStructuredLogFile(ctx))
  const sink = {
    debug: line => { fileSink?.write(line); try { logger?.debug?.(line) } catch {} },
    info: line => { fileSink?.write(line); try { logger?.info?.(line) } catch {} },
    warn: line => { fileSink?.write(line); try { logger?.warn?.(line) } catch {} },
    error: line => { fileSink?.write(line); try { logger?.error?.(line) } catch {} },
  }
  const structuredLogger = createStructuredLogger({ sink })
  const notificationConfig = readNotificationConfig(process.env)
  const notifications = new NotificationDispatcher({
    url: notificationConfig.url,
    timeoutMs: notificationConfig.timeoutMs,
    maxQueue: notificationConfig.maxQueue,
    structuredLogger,
    clock: () => new Date().toISOString(),
  })
  const limits = readRuntimeLimits()
  const store = new StateStore(ctx)
  let core = null
  let http = null
  let worker = null
  let timers = null
  let budget = null
  let tools = null
  try {
    await store.open()
    const sessions = new DshSessionAdapter(ctx.sessionController)
    core = new CoreService({
      storageDomain: ctx.storageDomain,
      sessions,
      structuredLogger,
      notifications,
      commandRateLimit: limits.commandRateLimit,
      maxPendingCommands: limits.maxPendingCommands,
      pluginVersion: CURRENT_VERSION,
    })
    await core.open()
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
      engine: core,
    })
    http.install()
    tools = new SeatToolManager({ ctx, core, logger })
    await tools.start()
    worker = new OutboxWorker({ core, sessions, logger, structuredLogger })
    worker.start()
    timers = new TimerManager({ core, sessions, logger, structuredLogger })
    timers.start()
    budget = new BudgetManager({ core, sessions, logger, structuredLogger })
    budget.start()
    ctx.effect(() => async () => {
      await tools?.stop().catch(() => {})
      await budget?.stop().catch(() => {})
      await timers?.stop().catch(() => {})
      await worker?.stop().catch(() => {})
      notifications.close()
      http?.dispose()
      await core?.close().catch(() => {})
      await store.close().catch(() => {})
    }, 'session-matrix-next: host resources')
  } catch (error) {
    notifications.close()
    await tools?.stop().catch(() => {})
    await budget?.stop().catch(() => {})
    await timers?.stop().catch(() => {})
    await worker?.stop().catch(() => {})
    http?.dispose()
    await core?.close().catch(() => {})
    await store.close().catch(() => {})
    throw error
  }
}
