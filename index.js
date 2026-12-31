import { StateStore } from './host/state.js'
import { UpdateManager, CURRENT_VERSION } from './host/update.js'
import { MatrixNextHttp } from './host/http.js'
import { CoreService } from './host/core-service.js'
import { DshSessionAdapter } from './host/adapters/sessions.js'
import { OutboxWorker } from './host/application/outbox-worker.js'
import { TimerManager } from './host/application/timer-manager.js'
import { SeatToolManager } from './host/application/agent-tools.js'
import { BudgetManager } from './host/application/budget-manager.js'

export const name = 'session-matrix-next'
export const inject = ['webServer', 'storageDomain', 'sessionController']

export async function apply(ctx) {
  const logger = ctx.logger ?? console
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
      version: CURRENT_VERSION,
      engine: core,
    })
    http.install()
    tools = new SeatToolManager({ ctx, core, logger })
    await tools.start()
    worker = new OutboxWorker({ core, sessions, logger })
    worker.start()
    timers = new TimerManager({ core, sessions, logger })
    timers.start()
    budget = new BudgetManager({ core, sessions, logger })
    budget.start()
    ctx.effect(() => async () => {
      await tools?.stop().catch(() => {})
      await budget?.stop().catch(() => {})
      await timers?.stop().catch(() => {})
      await worker?.stop().catch(() => {})
      http?.dispose()
      await core?.close().catch(() => {})
      await store.close().catch(() => {})
    }, 'session-matrix-next: host resources')
  } catch (error) {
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
