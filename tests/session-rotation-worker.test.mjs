import test from 'node:test'
import assert from 'node:assert/strict'
import { SessionRotationWorker } from '../host/application/session-rotation-worker.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('SessionRotationWorker ticks automatically and stops cleanly', async () => {
  let calls = 0
  let projectIds = []
  const hub = {
    async rotateAutomaticSeats(projectId) {
      calls += 1
      projectIds.push(projectId)
      return [{ seatId: 'seat_1', reason: 'per_work_item' }]
    },
  }
  const worker = new SessionRotationWorker({ hub, projectId: 'project_worker', intervalMs: 10 })
  const first = await worker.tick()
  assert.equal(first.length, 1)
  assert.equal(calls, 1)
  worker.start()
  const deadline = Date.now() + 1000
  while (calls < 2 && Date.now() < deadline) await sleep(10)
  assert.equal(calls >= 2, true)
  await worker.stop()
  const afterStop = calls
  await sleep(40)
  assert.equal(calls, afterStop)
  assert.deepEqual(new Set(projectIds), new Set(['project_worker']))
})

test('SessionRotationWorker records hub failures and continues', async () => {
  let calls = 0
  const hub = {
    async rotateAutomaticSeats() {
      calls += 1
      throw new Error('rotate failed')
    },
  }
  const worker = new SessionRotationWorker({ hub, projectId: 'project_worker_error', intervalMs: 1000 })
  const result = await worker.tick()
  assert.deepEqual(result, [])
  assert.equal(calls, 1)
  assert.match(worker.lastError?.message ?? '', /rotate failed/)
  const second = await worker.tick()
  assert.deepEqual(second, [])
  assert.equal(calls, 2)
  await worker.stop()
})
