import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compareVersions,
  isNewerVersion,
  UpdateManager,
  PACKAGE_NAME,
} from '../host/update.js'

test('version ordering', () => {
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1)
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0)
  assert.equal(compareVersions('0.1.0-alpha.1', '0.1.0'), -1)
  assert.equal(isNewerVersion('0.2.0', '0.1.9'), true)
  assert.equal(isNewerVersion('0.1.0', '0.1.0'), false)
})

test('GitHub manifest drives availability and pinned Git update', async () => {
  const commit = 'a'.repeat(40)
  const calls = []
  const manager = new UpdateManager({
    currentVersion: '0.1.0',
    manifestUrl: 'https://example.test/latest.json',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        name: PACKAGE_NAME,
        version: '0.1.1',
        commit,
        publishedAt: '2026-12-31T00:00:00Z',
      }),
    }),
    getPluginManager: () => ({
      listBundles: async () => [{ name: PACKAGE_NAME, version: '0.1.0', update: 'git' }],
      updateBundle: async (...args) => {
        calls.push(args)
        return { from: '0.1.0', to: '0.1.1', step: 'install', result: { application: 'applied' } }
      },
    }),
  })
  const before = await manager.check({ force: true })
  assert.equal(before.available, true)
  assert.equal(before.latest.version, '0.1.1')
  assert.equal(before.updateSupported, true)

  const started = await manager.startUpdate()
  assert.equal(started.inFlight.targetVersion, '0.1.1')
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], PACKAGE_NAME)
  assert.equal(calls[0][1], '0.1.1')
  assert.equal(calls[0][2].spec, 'git+https://github.com/ctomall/dsh-session-matrix-next.git#' + commit)
  assert.equal(manager.lastUpdate.status, 'applied')
  assert.equal(manager.inFlight, null)
})

test('non-Git install is not silently updated', async () => {
  const manager = new UpdateManager({
    currentVersion: '0.1.0',
    manifestUrl: 'https://example.test/latest.json',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ name: PACKAGE_NAME, version: '0.1.1', commit: 'b'.repeat(40) }),
    }),
    getPluginManager: () => ({
      listBundles: async () => [{ name: PACKAGE_NAME, version: '0.1.0', update: 'local' }],
    }),
  })
  const status = await manager.check({ force: true })
  assert.equal(status.available, false)
  assert.equal(status.updateSupported, false)
  await assert.rejects(() => manager.startUpdate(), error => error.code === 'upgrade_unavailable')
})
