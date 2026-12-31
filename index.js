import { StateStore } from './host/state.js'
import { UpdateManager, CURRENT_VERSION } from './host/update.js'
import { MatrixNextHttp } from './host/http.js'

export const name = 'session-matrix-next'
export const inject = ['webServer', 'storageDomain']

export async function apply(ctx) {
  const logger = ctx.logger ?? console
  const store = new StateStore(ctx)
  let http = null
  try {
    await store.open()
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
    })
    http.install()
    ctx.effect(() => async () => {
      http?.dispose()
      await store.close().catch(() => {})
    }, 'session-matrix-next: host resources')
  } catch (error) {
    http?.dispose()
    await store.close().catch(() => {})
    throw error
  }
}
