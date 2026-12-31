import { CommitStore } from '../host/infra/commit-store.js'
import { ProjectActor } from '../host/application/actor.js'
import { AtomicFileStorage } from './atomic-file-storage.mjs'

const PROJECT_ID = 'project_crash'
const OBJECTIVE_ID = 'objective_crash'
const SEAT_ID = 'seat_crash'
const ITEM_ID = 'item_crash'
const RUN_ID = 'run_crash'
const ASSIGN_OPERATION_ID = 'crash-assign'
const ASSIGN_REVISION = 4

const ASSIGN_COMMAND = {
  type: 'workItem.assign',
  operationId: ASSIGN_OPERATION_ID,
  expectedRevision: ASSIGN_REVISION,
  payload: { id: ITEM_ID, seatId: SEAT_ID, runId: RUN_ID },
}

const options = JSON.parse(process.argv[2] ?? '{}')
if (typeof options.file !== 'string' || options.file.trim().length === 0) {
  throw new Error('crash-child requires options.file')
}

function clock() {
  return new Date().toISOString()
}

function makeStorage(crashAt = null) {
  return new AtomicFileStorage({
    file: options.file,
    crashAt,
    marker: crashAt === null ? null : (options.marker ?? null),
  })
}

function makeStore(crashAt = null) {
  return new CommitStore({
    storage: makeStorage(crashAt),
    projectId: PROJECT_ID,
    now: clock,
  })
}

function makeActor(crashAt = null) {
  return new ProjectActor({
    store: makeStore(crashAt),
    clock,
  })
}

function summarize(aggregate) {
  const item = aggregate.snapshot.workItems[ITEM_ID]
  const run = aggregate.snapshot.runs[RUN_ID]
  const seat = aggregate.snapshot.seats[SEAT_ID]
  return {
    commitSeq: aggregate.commitSeq,
    lastSeq: aggregate.lastSeq,
    eventSeqs: aggregate.events.map(event => event.seq),
    eventTypes: aggregate.events.map(event => event.type),
    seatState: seat?.state ?? null,
    itemState: item?.state ?? null,
    runState: run?.state ?? null,
    outbox: aggregate.outbox.map(effect => ({
      id: effect.id,
      kind: effect.kind,
      state: effect.state,
      idempotencyKey: effect.idempotencyKey,
      runId: effect.payload?.runId ?? null,
      workItemId: effect.payload?.workItemId ?? null,
    })),
    timers: aggregate.timers.map(timer => ({
      id: timer.id,
      kind: timer.kind,
      refId: timer.refId,
      dueAt: timer.dueAt,
      firedAt: timer.firedAt,
    })),
    operations: aggregate.operations.map(operation => ({
      operationId: operation.operationId,
      type: operation.type,
      commitSeq: operation.commitSeq,
      lastSeq: operation.lastSeq,
      eventIds: operation.eventIds,
    })),
  }
}

async function seed(actor) {
  const commands = [
    ['project.create', 'crash-project', {
      name: 'Crash Project',
      rootPath: '/tmp/crash-project',
      policy: { assignment: { mode: 'manual' } },
    }],
    ['objective.create', 'crash-objective', {
      id: OBJECTIVE_ID,
      title: 'Crash Objective',
      brief: '',
      risk: 'low',
    }],
    ['seat.bind', 'crash-seat', {
      seatId: SEAT_ID,
      sessionId: 'session_crash',
      label: 'Crash Seat',
      roles: ['backend'],
      capacity: { maxRuns: 1 },
    }],
    ['workItem.create', 'crash-item', {
      id: ITEM_ID,
      objectiveId: OBJECTIVE_ID,
      title: 'Crash Item',
      brief: '',
      acceptanceCriteria: ['state survives a process crash'],
      requiredRole: 'backend',
      dependencies: [],
      risk: 'low',
      requiresApproval: false,
    }],
  ]
  const results = []
  let revision = 0
  for (const [type, operationId, payload] of commands) {
    const result = await actor.submit({ type, operationId, expectedRevision: revision, payload })
    results.push({
      operationId: result.operationId,
      revision: result.revision,
      replayed: result.replayed,
      data: result.data,
    })
    revision = result.revision
  }
  return { revision, results }
}

function rawBatch() {
  const at = clock()
  return {
    events: [{
      id: 'evt_raw_assign',
      projectId: PROJECT_ID,
      seq: 5,
      type: 'workItem.assigned',
      payload: { id: ITEM_ID, runId: RUN_ID, seatId: SEAT_ID },
      actor: { kind: 'owner', id: 'owner' },
      at,
    }],
    effects: [{
      id: 'effect_deliver_' + RUN_ID,
      kind: 'run.deliver',
      target: { seatId: SEAT_ID, sessionId: 'session_crash' },
      payload: { runId: RUN_ID, workItemId: ITEM_ID, kind: 'execute' },
      idempotencyKey: 'deliver:' + RUN_ID,
      nextAttemptAt: at,
    }],
    timers: [{
      id: 'timer_crash_sla',
      kind: 'run.sla',
      refId: RUN_ID,
      dueAt: new Date(Date.parse(at) + 10 * 60 * 1000).toISOString(),
    }],
  }
}

function output(value) {
  process.stdout.write(JSON.stringify(value) + '\n')
}

async function main() {
  const scenario = options.scenario
  if (scenario === 'seed') {
    const actor = makeActor()
    await actor.open()
    const seeded = await seed(actor)
    output({ scenario, ...seeded, summary: summarize(actor.current()) })
    return
  }
  if (scenario === 'assign-crash') {
    const actor = makeActor(options.crashAt ?? null)
    await actor.open()
    await actor.submit(ASSIGN_COMMAND)
    output({ scenario, completed: true })
    return
  }
  if (scenario === 'assign-retry') {
    const actor = makeActor()
    await actor.open()
    const result = await actor.submit(ASSIGN_COMMAND)
    output({
      scenario,
      result: {
        operationId: result.operationId,
        revision: result.revision,
        lastSeq: result.lastSeq,
        eventIds: result.eventIds,
        data: result.data,
        replayed: result.replayed,
      },
      summary: summarize(actor.current()),
    })
    return
  }
  if (scenario === 'raw-timer-crash') {
    const store = makeStore(options.crashAt ?? null)
    await store.open()
    await store.commit(rawBatch())
    output({ scenario, completed: true })
    return
  }
  if (scenario === 'inspect') {
    const store = makeStore()
    const aggregate = await store.open()
    output({ scenario, summary: summarize(aggregate) })
    return
  }
  throw new Error('unknown crash scenario: ' + scenario)
}

main().catch(error => {
  process.stderr.write(String(error?.stack ?? error) + '\n')
  process.exitCode = 1
})
