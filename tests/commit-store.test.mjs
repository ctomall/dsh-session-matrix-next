import test from 'node:test'
import assert from 'node:assert/strict'
import { CommitStore } from '../host/infra/commit-store.js'

const PROJECT_ID = 'project_1'
const NOW = '2026-02-01T00:00:00.000Z'
let nextEventId = 1

class MemoryStorage {
  constructor() {
    this.value = undefined
    this.writes = 0
    this.failMode = null
  }

  async read() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  async write(_key, value) {
    this.writes += 1
    if (this.failMode === 'before') throw new Error('injected write failure')
    this.value = structuredClone(value)
    if (this.failMode === 'after') {
      this.failMode = null
      throw new Error('injected post-write failure')
    }
  }

  peek() {
    return this.value === undefined ? undefined : structuredClone(this.value)
  }

  replaceRaw(value) {
    this.value = structuredClone(value)
  }
}

function event(seq, type, payload, projectId = PROJECT_ID) {
  return {
    id: 'evt_' + nextEventId++,
    projectId,
    seq,
    type,
    payload,
    actor: { kind: 'owner', id: 'owner' },
    at: new Date(Date.UTC(2026, 1, 1) + seq * 1000).toISOString(),
  }
}

function baseEvents() {
  return [
    event(1, 'project.created', { id: PROJECT_ID, name: 'Project', rootPath: '/tmp/project' }),
    event(2, 'objective.created', {
      id: 'objective_1',
      title: 'Goal',
      brief: '',
      risk: 'low',
      createdBy: 'owner',
    }),
    event(3, 'seat.bound', {
      seatId: 'seat_exec',
      sessionId: 'session_exec',
      label: 'Executor',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    }),
    event(4, 'seat.bound', {
      seatId: 'seat_reviewer',
      sessionId: 'session_reviewer',
      label: 'Reviewer',
      roles: ['review'],
      capacity: { maxRuns: 1 },
    }),
  ]
}

function itemCreated(seq, id = 'item_1') {
  return event(seq, 'workItem.created', {
    id,
    objectiveId: 'objective_1',
    title: 'Item ' + id,
    brief: '',
    acceptanceCriteria: ['acceptance'],
    requiredRole: null,
    dependencies: [],
    risk: 'low',
    requiresApproval: false,
    parentId: null,
  })
}

function assignItem(seq, id = 'item_1', runId = 'run_1') {
  return event(seq, 'workItem.assigned', { id, runId, seatId: 'seat_exec' })
}

function makeStore(storage) {
  return new CommitStore({ storage, projectId: PROJECT_ID, now: () => NOW })
}

function throwsCode(error, code) {
  assert.ok(error && typeof error === 'object', 'expected an error object')
  assert.equal(error.code, code)
  return true
}

test('one commit persists events, outbox and timers atomically and recovers them', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  const opened = await store.open()
  assert.equal(opened.commitSeq, 0)
  assert.equal(opened.lastSeq, 0)

  const first = await store.commit({
    events: [...baseEvents(), itemCreated(5)],
  })
  assert.equal(first.aggregate.commitSeq, 1)
  assert.equal(first.aggregate.lastSeq, 5)
  assert.equal(first.aggregate.events.length, 5)
  assert.equal(first.aggregate.snapshot.workItems.item_1.state, 'ready')
  assert.equal(storage.writes, 1)

  const effects = [{
    id: 'effect_1',
    kind: 'run.deliver',
    target: { seatId: 'seat_exec', sessionId: 'session_exec' },
    payload: { runId: 'run_1', workItemId: 'item_1' },
    idempotencyKey: 'deliver:run_1',
    nextAttemptAt: NOW,
  }]
  const timers = [{
    id: 'timer_1',
    kind: 'run.sla',
    refId: 'run_1',
    dueAt: '2026-02-01T00:10:00.000Z',
  }]
  const second = await store.commit({ events: [assignItem(6)], effects, timers })

  assert.equal(second.aggregate.commitSeq, 2)
  assert.equal(second.aggregate.lastSeq, 6)
  assert.equal(second.aggregate.snapshot.workItems.item_1.state, 'assigned')
  assert.equal(second.aggregate.snapshot.runs.run_1.state, 'queued')
  assert.equal(second.aggregate.outbox.length, 1)
  assert.equal(second.aggregate.timers.length, 1)
  assert.equal(storage.writes, 2)

  assert.equal(second.effects[0].state, 'pending')
  assert.equal(second.effects[0].attempts, 0)
  assert.equal(second.effects[0].createdAt, NOW)
  assert.equal(second.effects[0].nextAttemptAt, NOW)
  assert.equal(second.effects[0].leaseUntil, null)
  assert.equal(second.effects[0].lastError, null)
  assert.deepEqual(second.effects[0].target, { seatId: 'seat_exec', sessionId: 'session_exec' })

  assert.equal(second.timers[0].firedAt, null)
  assert.equal(second.timers[0].createdAt, NOW)
  assert.equal(second.timers[0].dueAt, '2026-02-01T00:10:00.000Z')

  const reopened = makeStore(storage)
  assert.deepEqual(await reopened.open(), second.aggregate)
})

test('timer firing updates persist atomically with the triggering events', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.commit({ events: [...baseEvents(), itemCreated(5)] })
  await store.commit({
    events: [assignItem(6)],
    timers: [{
      id: 'timer_1',
      kind: 'run.sla',
      refId: 'run_1',
      dueAt: '2026-02-01T00:10:00.000Z',
    }],
  })
  const firedAt = '2026-02-01T00:11:00.000Z'
  const third = await store.commit({
    events: [
      event(7, 'run.dispatching', { runId: 'run_1' }),
      event(8, 'run.delivered', { runId: 'run_1' }),
    ],
    timerUpdates: [{ id: 'timer_1', firedAt }],
  })
  assert.equal(third.aggregate.snapshot.runs.run_1.state, 'delivered')
  assert.equal(third.aggregate.timers[0].firedAt, firedAt)
  assert.equal(third.timerUpdates.length, 1)
  assert.equal(third.timerUpdates[0].id, 'timer_1')
  assert.equal(third.timerUpdates[0].firedAt, firedAt)
  const reopened = makeStore(storage)
  const recovered = await reopened.open()
  assert.equal(recovered.timers[0].firedAt, firedAt)

  await assert.rejects(
    () => store.commit({
      events: [event(9, 'run.activated', { runId: 'run_1' })],
      timerUpdates: [{ id: 'timer_1', firedAt: '2026-02-01T00:12:00.000Z' }],
    }),
    error => error.code === 'invalid_transition',
  )
  await assert.rejects(
    () => store.commit({
      events: [event(9, 'run.activated', { runId: 'run_1' })],
      timerUpdates: [{ id: 'timer_missing', firedAt }],
    }),
    error => error.code === 'not_found',
  )
})

test('a failed write before commit leaves no partial event, outbox or timer', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({ events: [...baseEvents(), itemCreated(5), assignItem(6)] })
  const before = storage.peek()

  storage.failMode = 'before'
  await assert.rejects(
    () => store.commit({
      events: [event(7, 'run.dispatching', { runId: 'run_1' })],
      effects: [{ id: 'effect_failed', kind: 'run.dispatch', target: {}, payload: { runId: 'run_1' } }],
      timers: [{ id: 'timer_failed', kind: 'run.sla', refId: 'run_1', dueAt: '2026-02-01T00:10:00.000Z' }],
    }),
    error => error instanceof Error && error.message.includes('injected write failure'),
  )

  assert.deepEqual(storage.peek(), before)
  const reopened = makeStore(storage)
  const recovered = await reopened.open()
  assert.equal(recovered.lastSeq, 6)
  assert.equal(recovered.outbox.length, 0)
  assert.equal(recovered.timers.length, 0)
  assert.equal(recovered.events.some(item => item.seq === 7), false)

  const reloaded = await store.open()
  assert.equal(reloaded.lastSeq, 6)
  assert.equal(reloaded.outbox.length, 0)
  assert.equal(reloaded.timers.length, 0)
})

test('a crash after the durable write recovers the complete batch without duplicates', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({ events: [...baseEvents(), itemCreated(5), assignItem(6)] })

  storage.failMode = 'after'
  await assert.rejects(
    () => store.commit({
      events: [event(7, 'run.dispatching', { runId: 'run_1' })],
      effects: [{ id: 'effect_after', kind: 'run.dispatch', target: {}, payload: { runId: 'run_1' } }],
      timers: [{ id: 'timer_after', kind: 'run.sla', refId: 'run_1', dueAt: '2026-02-01T00:10:00.000Z' }],
    }),
    error => error instanceof Error && error.message.includes('injected post-write failure'),
  )

  const raw = storage.peek()
  assert.equal(raw.lastSeq, 7)
  assert.equal(raw.events.length, 7)
  assert.equal(raw.outbox.length, 1)
  assert.equal(raw.timers.length, 1)
  assert.equal(raw.snapshot.runs.run_1.state, 'dispatching')

  const reopened = makeStore(storage)
  const recovered = await reopened.open()
  assert.equal(recovered.lastSeq, 7)
  assert.equal(recovered.snapshot.runs.run_1.state, 'dispatching')
  assert.equal(recovered.outbox.length, 1)
  assert.equal(recovered.timers.length, 1)
  assert.equal(recovered.events.filter(item => item.seq === 7).length, 1)

  const reloaded = await store.open()
  assert.equal(reloaded.lastSeq, 7)
  await assert.rejects(
    () => store.commit({ events: [event(7, 'run.dispatching', { runId: 'run_1' })] }),
    error => throwsCode(error, 'sequence_gap'),
  )
})

test('recovery rebuilds a missing or stale snapshot from the event log', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  const committed = await store.commit({ events: [...baseEvents(), itemCreated(5), assignItem(6)] })

  const raw = storage.peek()
  raw.snapshot = { stale: true }
  storage.replaceRaw(raw)

  const reopened = makeStore(storage)
  const recovered = await reopened.open()
  assert.equal(recovered.lastSeq, 6)
  assert.equal(recovered.commitSeq, 1)
  assert.deepEqual(recovered.snapshot, committed.aggregate.snapshot)
  assert.equal(recovered.snapshot.workItems.item_1.state, 'assigned')

  const next = await reopened.commit({ events: [event(7, 'run.dispatching', { runId: 'run_1' })] })
  assert.equal(next.aggregate.snapshot.project.id, PROJECT_ID)
  assert.equal(next.aggregate.snapshot.runs.run_1.state, 'dispatching')
})

test('concurrent commits are serialized in call order', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({ events: baseEvents() })

  const [first, second] = await Promise.all([
    store.commit({ events: [itemCreated(5, 'item_a')] }),
    store.commit({ events: [itemCreated(6, 'item_b')] }),
  ])

  assert.equal(first.aggregate.lastSeq, 5)
  assert.equal(second.aggregate.lastSeq, 6)
  assert.equal(second.aggregate.snapshot.workItems.item_a.state, 'ready')
  assert.equal(second.aggregate.snapshot.workItems.item_b.state, 'ready')
  assert.equal(storage.writes, 3)
})

test('invalid batches are rejected before any storage write', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({ events: [...baseEvents(), itemCreated(5), assignItem(6)] })
  const before = storage.peek()
  const writesBefore = storage.writes

  await assert.rejects(
    () => store.commit({ events: [event(8, 'run.dispatching', { runId: 'run_1' })] }),
    error => throwsCode(error, 'sequence_gap'),
  )
  await assert.rejects(
    () => store.commit({ events: [event(7, 'run.dispatching', { runId: 'run_1' }, 'project_other')] }),
    error => throwsCode(error, 'wrong_project'),
  )
  await assert.rejects(
    () => store.commit({ events: [event(7, 'run.delivered', { runId: 'run_1' })] }),
    error => throwsCode(error, 'invalid_transition'),
  )
  await assert.rejects(
    () => store.commit({
      events: [event(7, 'run.dispatching', { runId: 'run_1' })],
      effects: [
        { id: 'effect_dup_1', kind: 'run.dispatch', target: {}, idempotencyKey: 'same-key' },
        { id: 'effect_dup_2', kind: 'run.dispatch', target: {}, idempotencyKey: 'same-key' },
      ],
    }),
    error => throwsCode(error, 'duplicate_effect'),
  )
  await assert.rejects(
    () => store.commit({
      events: [event(7, 'run.dispatching', { runId: 'run_1' })],
      timers: [
        { id: 'timer_dup_1', kind: 'run.sla', refId: 'run_1', dueAt: '2026-02-01T00:10:00.000Z' },
        { id: 'timer_dup_2', kind: 'run.sla', refId: 'run_1', dueAt: '2026-02-01T00:11:00.000Z' },
      ],
    }),
    error => throwsCode(error, 'duplicate_timer'),
  )
  await assert.rejects(
    () => store.commit({ events: [] }),
    error => throwsCode(error, 'empty_commit'),
  )

  assert.equal(storage.writes, writesBefore)
  assert.deepEqual(storage.peek(), before)
})

test('repeated seat.recover timers are allowed while other timer keys remain unique', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  const committed = await store.commit({
    events: baseEvents(),
    timers: [
      {
        id: 'timer_seat_recover_1',
        kind: 'seat.recover',
        refId: 'seat_exec',
        dueAt: '2026-02-01T00:10:00.000Z',
      },
      {
        id: 'timer_seat_recover_2',
        kind: 'seat.recover',
        refId: 'seat_exec',
        dueAt: '2026-02-01T00:11:00.000Z',
      },
    ],
  })
  assert.equal(committed.aggregate.timers.length, 2)
  assert.deepEqual(
    committed.aggregate.timers.map(timer => timer.dueAt),
    ['2026-02-01T00:10:00.000Z', '2026-02-01T00:11:00.000Z'],
  )

  const reopened = new CommitStore({ storage, projectId: PROJECT_ID, now: () => NOW })
  const opened = await reopened.open()
  assert.equal(opened.timers.length, 2)
})

test('outbox effects can be updated in the same atomic batch as run events', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  const seeded = await store.commit({
    events: [...baseEvents(), itemCreated(5), assignItem(6)],
    effects: [{
      id: 'effect_deliver_run_1',
      kind: 'run.deliver',
      target: { seatId: 'seat_exec', sessionId: 'session_exec' },
      payload: { runId: 'run_1', workItemId: 'item_1', kind: 'execute' },
      idempotencyKey: 'deliver:run_1',
    }],
  })
  assert.equal(seeded.aggregate.outbox[0].state, 'pending')

  const claimed = await store.commit({
    events: [event(7, 'run.dispatching', { runId: 'run_1' })],
    effectUpdates: [{
      id: 'effect_deliver_run_1',
      state: 'inflight',
      attempts: 1,
      leaseUntil: '2026-02-01T00:00:30.000Z',
      lastError: null,
    }],
  })
  assert.equal(claimed.aggregate.commitSeq, 2)
  assert.equal(claimed.aggregate.lastSeq, 7)
  assert.equal(claimed.aggregate.outbox[0].state, 'inflight')
  assert.equal(claimed.aggregate.outbox[0].attempts, 1)
  assert.equal(claimed.aggregate.outbox[0].leaseUntil, '2026-02-01T00:00:30.000Z')
  assert.equal(claimed.effectUpdates.length, 1)

  const delivered = await store.commit({
    events: [event(8, 'run.delivered', { runId: 'run_1' })],
    effectUpdates: [{ id: 'effect_deliver_run_1', state: 'done' }],
  })
  assert.equal(delivered.aggregate.commitSeq, 3)
  assert.equal(delivered.aggregate.outbox[0].state, 'done')
  assert.equal(delivered.aggregate.outbox[0].leaseUntil, null)

  await assert.rejects(
    () => store.commit({
      events: [event(9, 'run.activated', { runId: 'run_1' })],
      effectUpdates: [{ id: 'effect_deliver_run_1', state: 'pending' }],
    }),
    error => throwsCode(error, 'invalid_transition'),
  )
  assert.equal(storage.peek().outbox[0].state, 'done')
})

test('eventless outbox updates persist without advancing event revision', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({
    events: [...baseEvents(), itemCreated(5), assignItem(6)],
    effects: [{
      id: 'effect_deliver_run_1',
      kind: 'run.deliver',
      target: { seatId: 'seat_exec', sessionId: 'session_exec' },
      payload: { runId: 'run_1', workItemId: 'item_1', kind: 'execute' },
      idempotencyKey: 'deliver:run_1',
    }],
  })

  const updated = await store.updateEffects([{
    id: 'effect_deliver_run_1',
    state: 'failed',
    lastError: 'run cancelled',
  }])
  assert.equal(updated.aggregate.commitSeq, 1)
  assert.equal(updated.aggregate.lastSeq, 6)
  assert.equal(updated.aggregate.events.length, 6)
  assert.equal(updated.aggregate.outbox[0].state, 'failed')
  assert.equal(updated.aggregate.outbox[0].lastError, 'run cancelled')

  const reopened = await makeStore(storage).open()
  assert.equal(reopened.commitSeq, 1)
  assert.equal(reopened.lastSeq, 6)
  assert.equal(reopened.outbox[0].state, 'failed')
  assert.equal(storage.writes, 2)

  await assert.rejects(
    () => store.updateEffects([{ id: 'effect_deliver_run_1', attempts: 0 }]),
    error => throwsCode(error, 'invalid_transition'),
  )
  await assert.rejects(
    () => store.updateEffects([{ id: 'effect_missing', state: 'failed' }]),
    error => throwsCode(error, 'not_found'),
  )
  await assert.rejects(
    () => store.updateEffects([]),
    error => throwsCode(error, 'empty_outbox_update'),
  )
})

test('automatic engine hour buckets persist in the aggregate snapshot across reopen', async () => {
  const storage = new MemoryStorage()
  const store = makeStore(storage)
  await store.open()
  await store.commit({ events: [...baseEvents(), itemCreated(5), assignItem(6)] })
  const raw = storage.peek()
  assert.deepEqual(raw.snapshot.autoEngine.hours, {
    '2026-02-01T00': { assigned: 1, reported: 0, reviewed: 0 },
  })
  const reopened = makeStore(storage)
  const recovered = await reopened.open()
  assert.deepEqual(recovered.snapshot.autoEngine.hours, raw.snapshot.autoEngine.hours)
})
