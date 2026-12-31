import { StateStore } from './host/state.js'
import { UpdateManager, CURRENT_VERSION } from './host/update.js'
import { MatrixNextHttp } from './host/http.js'
import { CoreService } from './host/core-service.js'
import { DshSessionAdapter } from './host/adapters/sessions.js'

export const name = 'session-matrix-next'
export const inject = ['webServer', 'storageDomain', 'sessionController']

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const store = new StateStore(ctx)
  let core = null
  let http = null
  try {
    await store.open()
    core = new CoreService({
      storageDomain: ctx.storageDomain,
      sessions: new DshSessionAdapter(ctx.sessionController),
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
    ctx.effect(() => async () => {
      http?.dispose()
      await core?.close().catch(() => {})
      await store.close().catch(() => {})
    }, 'session-matrix-next: host resources')
  } catch (error) {
    http?.dispose()
    await core?.close().catch(() => {})
    await store.close().catch(() => {})
    throw error
  }
}
