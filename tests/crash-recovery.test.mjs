import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CRASH_POINTS } from '../tests-support/atomic-file-storage.mjs'

const CHILD = fileURLToPath(new URL('../tests-support/crash-child.mjs', import.meta.url))
const SEED_OPERATIONS = ['crash-project', 'crash-objective', 'crash-seat', 'crash-item']
const ASSIGN_OPERATION = 'crash-assign'
const ASSIGN_EFFECT_KEY = 'deliver:run_crash'

async function spawnChild(options) {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHILD, JSON.stringify(options)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('crash child timed out: ' + JSON.stringify(options)))
    }, 20000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, stdout, stderr })
    })
  })
}

async function runNormal(options) {
  const result = await spawnChild(options)
  assert.equal(result.signal, null, result.stderr || 'unexpected child signal')
  assert.equal(result.code, 0, result.stderr || 'child failed')
  const line = result.stdout.trim().split('\n').at(-1)
  assert.ok(line, 'child produced no JSON')
  return JSON.parse(line)
}

async function readStages(marker) {
  try {
    const lines = (await readFile(marker, 'utf8')).trim().split('\n').filter(Boolean)
    return lines.map(line => JSON.parse(line).stage)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

async function runCrash(options, marker) {
  const result = await spawnChild(options)
  assert.equal(result.code, null, result.stderr || 'crash child exited normally')
  assert.equal(result.signal, 'SIGKILL', result.stderr || 'crash child was not killed by SIGKILL')
  assert.deepEqual(await readStages(marker), [options.crashAt])
  return result
}

async function seed(dir) {
  const seedFile = join(dir, 'seed.json')
  const seeded = await runNormal({ scenario: 'seed', file: seedFile })
  assert.equal(seeded.revision, 4)
  assert.deepEqual(seeded.summary.operations.map(item => item.operationId), SEED_OPERATIONS)
  assert.equal(seeded.summary.itemState, 'ready')
  return { seedFile, raw: await readFile(seedFile, 'utf8') }
}

async function prepareCase(dir, crashAt, seedFile) {
  const caseDir = join(dir, crashAt)
  await mkdir(caseDir, { recursive: true })
  const file = join(caseDir, 'project.json')
  await copyFile(seedFile, file)
  return {
    caseDir,
    file,
    marker: join(caseDir, 'crash-stage.log'),
  }
}

async function tempFiles(caseDir) {
  return (await readdir(caseDir)).filter(name => name.endsWith('.tmp'))
}

async function assertTempBatch(caseDir, expectedTimers) {
  const names = await tempFiles(caseDir)
  assert.equal(names.length, 1, 'the after-temp crash should leave one temp file')
  const temp = JSON.parse(await readFile(join(caseDir, names[0]), 'utf8'))
  assert.equal(temp.commitSeq, 5)
  assert.equal(temp.outbox.length, 1)
  assert.equal(temp.timers.length, expectedTimers)
  assert.deepEqual(temp.events.map(event => event.seq), [1, 2, 3, 4, 5])
}

test('SIGKILL at commit boundaries keeps actor commits all-or-nothing and retry is idempotent', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'smn-m06-actor-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { seedFile, raw: seedRaw } = await seed(dir)

  for (const crashAt of CRASH_POINTS) {
    const { caseDir, file, marker } = await prepareCase(dir, crashAt, seedFile)
    await runCrash({ scenario: 'assign-crash', file, crashAt, marker }, marker)

    const targetAfterCrash = await readFile(file, 'utf8')
    const crashed = JSON.parse(targetAfterCrash)
    const committed = crashAt === 'after-rename'

    if (committed) {
      assert.notEqual(targetAfterCrash, seedRaw)
      assert.equal(crashed.commitSeq, 5)
      assert.equal(crashed.lastSeq, 5)
      assert.deepEqual(crashed.events.map(event => event.seq), [1, 2, 3, 4, 5])
      assert.equal(crashed.operations.length, 5)
      assert.equal(crashed.operations.some(operation => operation.operationId === ASSIGN_OPERATION), true)
      assert.equal(crashed.outbox.length, 1)
      assert.equal(crashed.snapshot.workItems.item_crash.state, 'assigned')
      assert.equal(crashed.snapshot.runs.run_crash.state, 'queued')
    } else {
      assert.equal(targetAfterCrash, seedRaw, 'an uncommitted batch must not alter the target')
      assert.equal(crashed.commitSeq, 4)
      assert.equal(crashed.lastSeq, 4)
      assert.deepEqual(crashed.events.map(event => event.seq), [1, 2, 3, 4])
      assert.equal(crashed.operations.length, 4)
      assert.equal(crashed.operations.some(operation => operation.operationId === ASSIGN_OPERATION), false)
      assert.equal(crashed.outbox.length, 0)
      assert.equal(crashed.snapshot.workItems.item_crash.state, 'ready')
      assert.equal(crashed.snapshot.runs.run_crash, undefined)
    }

    if (crashAt === 'after-temp') {
      await assertTempBatch(caseDir, 0)
    } else {
      assert.deepEqual(await tempFiles(caseDir), [], 'no temp file should remain for ' + crashAt)
    }

    const retry = await runNormal({ scenario: 'assign-retry', file })
    assert.equal(retry.result.operationId, ASSIGN_OPERATION)
    assert.equal(retry.result.revision, 5)
    assert.equal(retry.result.lastSeq, 5)
    assert.equal(retry.result.eventIds.length, 1)
    assert.equal(retry.result.data.workItemId, 'item_crash')
    assert.equal(retry.result.data.runId, 'run_crash')
    assert.equal(retry.result.replayed, committed)
    assert.equal(retry.summary.commitSeq, 5)
    assert.equal(retry.summary.lastSeq, 5)
    assert.deepEqual(retry.summary.eventSeqs, [1, 2, 3, 4, 5])
    assert.equal(retry.summary.operations.length, 5)
    assert.equal(retry.summary.operations.filter(operation => operation.operationId === ASSIGN_OPERATION).length, 1)
    assert.equal(retry.summary.outbox.length, 1)
    assert.equal(retry.summary.outbox[0].idempotencyKey, ASSIGN_EFFECT_KEY)
    assert.equal(retry.summary.itemState, 'assigned')
    assert.equal(retry.summary.runState, 'queued')

    if (committed) {
      assert.equal(await readFile(file, 'utf8'), targetAfterCrash, 'a replayed command must not write again')
    }
  }
})

test('SIGKILL at commit boundaries keeps events, outbox and timers all-or-nothing', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'smn-m06-timer-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const { seedFile, raw: seedRaw } = await seed(dir)

  for (const crashAt of CRASH_POINTS) {
    const { caseDir, file, marker } = await prepareCase(dir, crashAt, seedFile)
    await runCrash({ scenario: 'raw-timer-crash', file, crashAt, marker }, marker)

    const targetAfterCrash = await readFile(file, 'utf8')
    const crashed = JSON.parse(targetAfterCrash)
    const committed = crashAt === 'after-rename'

    if (committed) {
      assert.notEqual(targetAfterCrash, seedRaw)
      assert.equal(crashed.commitSeq, 5)
      assert.equal(crashed.lastSeq, 5)
      assert.deepEqual(crashed.events.map(event => event.seq), [1, 2, 3, 4, 5])
      assert.equal(crashed.operations.length, 4)
      assert.equal(crashed.outbox.length, 1)
      assert.equal(crashed.timers.length, 1)
      assert.equal(crashed.timers[0].id, 'timer_crash_sla')
      assert.equal(crashed.timers[0].firedAt, null)
      assert.equal(crashed.snapshot.workItems.item_crash.state, 'assigned')
      assert.equal(crashed.snapshot.runs.run_crash.state, 'queued')
    } else {
      assert.equal(targetAfterCrash, seedRaw, 'an uncommitted batch must not alter the target')
      assert.equal(crashed.commitSeq, 4)
      assert.equal(crashed.lastSeq, 4)
      assert.deepEqual(crashed.events.map(event => event.seq), [1, 2, 3, 4])
      assert.equal(crashed.operations.length, 4)
      assert.equal(crashed.outbox.length, 0)
      assert.equal(crashed.timers.length, 0)
      assert.equal(crashed.snapshot.workItems.item_crash.state, 'ready')
      assert.equal(crashed.snapshot.runs.run_crash, undefined)
    }

    if (crashAt === 'after-temp') {
      await assertTempBatch(caseDir, 1)
    } else {
      assert.deepEqual(await tempFiles(caseDir), [], 'no temp file should remain for ' + crashAt)
    }

    const recovered = await runNormal({ scenario: 'inspect', file })
    assert.equal(recovered.summary.commitSeq, committed ? 5 : 4)
    assert.equal(recovered.summary.lastSeq, committed ? 5 : 4)
    assert.deepEqual(recovered.summary.eventSeqs, committed ? [1, 2, 3, 4, 5] : [1, 2, 3, 4])
    assert.equal(recovered.summary.operations.length, 4)
    assert.equal(recovered.summary.outbox.length, committed ? 1 : 0)
    assert.equal(recovered.summary.timers.length, committed ? 1 : 0)
    assert.equal(recovered.summary.itemState, committed ? 'assigned' : 'ready')
    assert.equal(recovered.summary.runState, committed ? 'queued' : null)
    if (committed) {
      assert.equal(recovered.summary.outbox[0].idempotencyKey, ASSIGN_EFFECT_KEY)
      assert.equal(recovered.summary.timers[0].id, 'timer_crash_sla')
      assert.equal(recovered.summary.timers[0].kind, 'run.sla')
      assert.equal(recovered.summary.timers[0].refId, 'run_crash')
      assert.equal(recovered.summary.timers[0].firedAt, null)
    }
  }
})
