import { performance } from 'node:perf_hooks'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CommitStore } from '../../host/infra/commit-store.js'
import { ProjectActor } from '../../host/application/actor.js'
import { buildWorkbenchView } from '../../host/application/workbench-view.js'
import { budgetStatus } from '../../host/domain/model.js'
import { snapshotDigest } from '../../host/infra/retention.js'
import { AtomicFileStorage } from '../../tests-support/atomic-file-storage.mjs'
import { SCALE_DEFAULTS, buildScaleAggregate } from '../../tests-support/scale-fixture.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))
const CHILD = join(HERE, 'crash-child.mjs')
const EVIDENCE = join(HERE, 'evidence', 'm3-2-evidence.json')
const FIXED_NOW = '2027-02-02T00:00:00.000Z'
const CRASH_POINTS = ['before-write', 'after-temp', 'after-rename']

const evidence = {
  generatedAt: new Date().toISOString(),
  config: { ...SCALE_DEFAULTS },
  checks: [],
  metrics: {},
  error: null,
}

function check(name, passed, detail = '') {
  const entry = { name, passed: Boolean(passed), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) }
  evidence.checks.push(entry)
  console.log('[m3-2] ' + (entry.passed ? 'pass' : 'FAIL') + ': ' + name + (entry.detail && !entry.passed ? ' :: ' + entry.detail : ''))
  return entry.passed
}

function spawnChild(options, nodeArgs = []) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, CHILD, JSON.stringify(options)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('scale child timed out: ' + JSON.stringify(options)))
    }, 120000)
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
      resolvePromise({ code, signal, stdout, stderr })
    })
  })
}

function lastJson(result) {
  const line = result.stdout.trim().split('\n').filter(Boolean).at(-1)
  if (!line) throw new Error('child produced no JSON: ' + result.stderr)
  return JSON.parse(line)
}

async function runChild(options, nodeArgs = []) {
  const result = await spawnChild(options, nodeArgs)
  if (result.signal !== null) throw new Error('child signalled ' + result.signal + ': ' + result.stderr)
  if (result.code !== 0) throw new Error('child failed: ' + result.stderr)
  return lastJson(result)
}

async function readMarker(marker) {
  try {
    return (await readFile(marker, 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line).stage)
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw error
  }
}

function contiguousEvents(aggregate) {
  const events = aggregate.events ?? []
  let contiguous = events.length > 0 && events[0].seq === (aggregate.baseSeq ?? 0) + 1
  for (let index = 1; index < events.length && contiguous; index += 1) {
    if (events[index].seq !== events[index - 1].seq + 1) contiguous = false
  }
  return contiguous
}

async function main() {
  const workDir = await mkdtemp(join(tmpdir(), 'smn-m32-'))
  try {
    const buildStarted = performance.now()
    const fixture = buildScaleAggregate({
      projectId: 'project_scale',
      projectName: '容量压测项目',
    })
    const buildMs = Math.round(performance.now() - buildStarted)
    const { aggregate, meta } = fixture
    const baseRevision = aggregate.commitSeq
    const baseDigest = snapshotDigest(aggregate.snapshot)
    evidence.metrics.fixture = { buildMs, ...meta, baseRevision, baseDigest }
    check('容量夹具生成 2000 工作项 / 100000 事件并在 80000 处压缩', meta.items === 2000 && meta.events === 100_000 && meta.baseSeq === 80_000 && meta.retainedEvents === 20_000 && meta.compactedEvents === 80_000, meta)
    check('夹具能在 20 秒内完成构建', buildMs < 20_000, String(buildMs))

    const baseFile = join(workDir, 'base.json')
    await writeFile(baseFile, JSON.stringify(aggregate), 'utf8')
    evidence.metrics.fixture.baseFileBytes = Buffer.byteLength(JSON.stringify(aggregate))

    // Full recovery / query metrics
    const openStarted = performance.now()
    const store = new CommitStore({
      storage: new AtomicFileStorage({ file: baseFile }),
      projectId: aggregate.projectId,
      now: () => FIXED_NOW,
    })
    await store.open()
    const recoveryMs = Math.round(performance.now() - openStarted)
    const recovered = store.peek()
    check('从 80000 基线 + 20000 保留事件恢复项目', recovered.baseSeq === 80_000
      && recovered.events.length === 20_000
      && Object.keys(recovered.snapshot.workItems).length === 2000
      && snapshotDigest(recovered.snapshot) === baseDigest, { recoveryMs })
    check('容量恢复时间目标 <= 10 秒', recoveryMs < 10_000, String(recoveryMs))

    const fullBootstrap = {
      project: aggregate.snapshot.project,
      revision: aggregate.commitSeq,
      lastSeq: aggregate.lastSeq,
      snapshot: aggregate.snapshot,
      outbox: aggregate.outbox,
      timers: aggregate.timers,
      budget: budgetStatus(aggregate.snapshot),
    }
    const fullBootstrapBytes = Buffer.byteLength(JSON.stringify({ ok: true, data: { ...fullBootstrap, version: '0.1.1' } }))
    const viewStarted = performance.now()
    const view = buildWorkbenchView(recovered, { itemLimit: 50 })
    const viewMs = Math.round(performance.now() - viewStarted)
    const viewBytes = Buffer.byteLength(JSON.stringify({ ok: true, data: { ...view, version: '0.1.1' } }))
    const viewSnapshotBytes = Buffer.byteLength(JSON.stringify(view.snapshot))
    const pageStarted = performance.now()
    const secondView = buildWorkbenchView(recovered, { itemLimit: 50, itemCursor: view.page.nextCursor })
    const secondViewMs = Math.round(performance.now() - pageStarted)
    const focusView = buildWorkbenchView(recovered, { itemLimit: 50, focusItemId: 'wi_01500' })
    check('全量 bootstrap 载荷超过 200KB 且工作台有界视图低于 200KB', fullBootstrapBytes > 200 * 1024 && viewBytes < 200 * 1024, { fullBootstrapBytes, viewBytes, viewSnapshotBytes, viewMs, secondViewMs })
    check('有界视图首页 50 项、第二页 50 项，聚焦页包含目标工作项', view.page.total === 2000
      && view.page.returned === 50
      && view.page.hasMore === true
      && secondView.page.offset === 50
      && secondView.page.returned === 50
      && focusView.page.focusItemId === 'wi_01500'
      && focusView.page.offset === 1475
      && focusView.snapshot.workItems.wi_01500 !== undefined, { first: view.page, second: secondView.page, focus: focusView.page })
    check('状态轨与目标进度计数覆盖全部 2000 项', view.counts.workItems.total === 2000
      && view.counts.workItems.byObjective.objective_scale.total === 2000
      && view.counts.workItems.byState.ready === 2000
      && view.snapshot.workItems.wi_00000 !== undefined
      && view.snapshot.workItems.wi_00049 !== undefined
      && view.snapshot.workItems.wi_00500 === undefined, view.counts.workItems)
    evidence.metrics.bootstrap = {
      fullBootstrapBytes,
      viewBytes,
      viewSnapshotBytes,
      viewMs,
      secondViewMs,
      recoveryMs,
      baseFileBytes: evidence.metrics.fixture.baseFileBytes,
      firstPage: view.page,
      secondPage: secondView.page,
      focusPage: focusView.page,
      counts: view.counts,
    }

    // Memory after opening the recovered aggregate
    const memory = await runChild({
      scenario: 'memory',
      file: baseFile,
      projectId: aggregate.projectId,
    }, ['--expose-gc'])
    evidence.metrics.memory = memory
    check('恢复后的项目数据在内存目标量级（heap < 40MB）', memory.heapUsed < 40 * 1024 * 1024, { heapUsed: memory.heapUsed, rss: memory.rss })

    // Crash drill at every commit boundary
    const crashOptionsBase = {
      projectId: aggregate.projectId,
      baseRevision,
      operationId: 'op_scale_crash',
      itemId: 'wi_crash_new',
      objectiveId: 'objective_scale',
      title: '容量崩溃演练工作项',
    }
    const crashCases = []
    let expectedAfterDigest = null
    for (const stage of CRASH_POINTS) {
      const file = join(workDir, 'crash-' + stage + '.json')
      const marker = join(workDir, 'crash-' + stage + '.marker')
      await copyFile(baseFile, file)
      const crashResult = await spawnChild({
        ...crashOptionsBase,
        scenario: 'crash',
        file,
        marker,
        crashAt: stage,
      })
      const stages = await readMarker(marker)
      check('崩溃注入 ' + stage + ' 在存储写入边界被 SIGKILL', crashResult.code === null
        && crashResult.signal === 'SIGKILL'
        && stages.length === 1
        && stages[0] === stage, { code: crashResult.code, signal: crashResult.signal, stages, stderr: crashResult.stderr.slice(0, 300) })
      const retry = await runChild({
        ...crashOptionsBase,
        scenario: 'retry',
        file,
      })
      const before = retry.before
      const after = retry.after
      const crashCase = { stage, marker: stages, openMs: retry.openMs, retryMs: retry.retryMs, result: retry.result, before, after }
      if (stage === 'after-rename') {
        check('after-rename 崩溃后文件已是新状态', before.commitSeq === baseRevision + 1
          && before.lastSeq === baseRevision + 1
          && before.items === 2001
          && before.newItemExists === true
          && before.operationPresent === true
          && before.retainedEvents === 20_000
          && before.baseSeq === 80_001
          && before.contiguousEvents === true, before)
        check('after-rename 幂等重试返回原回执且不重复', retry.result.replayed === true
          && retry.result.revision === baseRevision + 1
          && after.commitSeq === baseRevision + 1
          && after.items === 2001
          && after.operationCount === 1
          && after.newItemExists === true
          && after.retainedEvents === 20_000
          && after.baseSeq === 80_001
          && after.contiguousEvents === true, { result: retry.result, after })
      } else {
        check(stage + ' 崩溃后文件保持旧状态', before.commitSeq === baseRevision
          && before.lastSeq === baseRevision
          && before.items === 2000
          && before.newItemExists === false
          && before.operationPresent === false
          && before.retainedEvents === 20_000
          && before.baseSeq === 80_000
          && before.contiguousEvents === true, before)
        check(stage + ' 崩溃后重试成功且只提交一次', retry.result.replayed === false
          && retry.result.revision === baseRevision + 1
          && after.commitSeq === baseRevision + 1
          && after.items === 2001
          && after.operationCount === 1
          && after.newItemExists === true
          && after.retainedEvents === 20_000
          && after.baseSeq === 80_001
          && after.contiguousEvents === true
          && after.baseSnapshotDigestOk === true, { result: retry.result, after })
      }
      check(stage + ' 恢复 + 重试耗时低于 10 秒', retry.openMs + retry.retryMs < 10_000, { openMs: retry.openMs, retryMs: retry.retryMs })
      if (expectedAfterDigest === null) expectedAfterDigest = after.snapshotDigest
      check(stage + ' 恢复后的投影摘要与其他崩溃点一致', after.snapshotDigest === expectedAfterDigest, { digest: after.snapshotDigest })
      crashCases.push(crashCase)
    }
    evidence.metrics.crash = crashCases

    // Concurrent owner commands on the same large aggregate
    const concurrentFile = join(workDir, 'concurrent.json')
    await copyFile(baseFile, concurrentFile)
    const actor = new ProjectActor({
      store: new CommitStore({
        storage: new AtomicFileStorage({ file: concurrentFile }),
        projectId: aggregate.projectId,
        now: () => FIXED_NOW,
      }),
      clock: () => FIXED_NOW,
    })
    const concurrentOpenStarted = performance.now()
    await actor.open()
    const concurrentOpenMs = Math.round(performance.now() - concurrentOpenStarted)
    const workers = 8
    const concurrentStarted = performance.now()
    const results = await Promise.all(Array.from({ length: workers }, async (_, index) => {
      const operationId = 'op_scale_conc_' + index
      const itemId = 'wi_conc_' + String(index).padStart(2, '0')
      for (let attempt = 1; attempt <= 64; attempt += 1) {
        const revision = actor.revision()
        try {
          const result = await actor.submit({
            type: 'workItem.create',
            operationId,
            expectedRevision: revision,
            payload: {
              id: itemId,
              objectiveId: 'objective_scale',
              title: '并发工作项 ' + index,
              brief: '并发提交演练',
              acceptanceCriteria: ['并发写入无丢失'],
              requiredRole: 'backend',
              requiredCapabilities: [],
              dependencies: [],
              risk: 'low',
              requiresApproval: false,
            },
          })
          return { index, operationId, itemId, attempts: attempt, revision: result.revision, replayed: result.replayed }
        } catch (error) {
          if (error?.code !== 'stale_revision') throw error
        }
      }
      throw new Error('concurrent worker ' + index + ' exhausted retries')
    }))
    const concurrentMs = Math.round(performance.now() - concurrentStarted)
    const finalAggregate = actor.store.peek()
    const opCounts = {}
    for (const operation of finalAggregate.operations) {
      if (operation.operationId.startsWith('op_scale_conc_')) opCounts[operation.operationId] = (opCounts[operation.operationId] ?? 0) + 1
    }
    const concurrentIds = Array.from({ length: workers }, (_, index) => 'wi_conc_' + String(index).padStart(2, '0'))
    check('8 个并发 owner 命令串行提交且全部成功', results.every(result => result.replayed === false)
      && results.every(result => result.attempts >= 1)
      && finalAggregate.commitSeq === baseRevision + workers
      && finalAggregate.lastSeq === baseRevision + workers
      && Object.keys(finalAggregate.snapshot.workItems).length === 2000 + workers
      && concurrentIds.every(id => finalAggregate.snapshot.workItems[id] !== undefined)
      && Object.keys(opCounts).length === workers
      && Object.values(opCounts).every(count => count === 1), { results, opCounts, commitSeq: finalAggregate.commitSeq })
    const concurrentBaseDigestOk = finalAggregate.baseSnapshotHash === snapshotDigest(finalAggregate.baseSnapshot)
    check('并发提交后事件序列连续、基线摘要有效、保留上限保持', contiguousEvents(finalAggregate)
      && concurrentBaseDigestOk
      && finalAggregate.events.length === 20_000
      && finalAggregate.baseSeq === 80_000 + workers, { baseSeq: finalAggregate.baseSeq, retained: finalAggregate.events.length, baseDigestOk: concurrentBaseDigestOk })
    check('并发演练恢复耗时低于 10 秒', concurrentOpenMs < 10_000, { concurrentOpenMs, concurrentMs })
    evidence.metrics.concurrency = {
      workers,
      openMs: concurrentOpenMs,
      totalMs: concurrentMs,
      attempts: results.reduce((sum, result) => sum + result.attempts, 0),
      maxAttempts: Math.max(...results.map(result => result.attempts)),
      results,
      opCounts,
      commitSeq: finalAggregate.commitSeq,
      lastSeq: finalAggregate.lastSeq,
      items: Object.keys(finalAggregate.snapshot.workItems).length,
      baseSeq: finalAggregate.baseSeq,
      retainedEvents: finalAggregate.events.length,
      compactedEvents: finalAggregate.retentionSummary?.compactedEvents ?? 0,
      contiguousEvents: contiguousEvents(finalAggregate),
      snapshotDigest: snapshotDigest(finalAggregate.snapshot),
    }

    // Rebuild the read model from the retained log at full scale.
    const rebuildStarted = performance.now()
    const rebuilt = await store.rebuildReadModel({ now: FIXED_NOW })
    const rebuildMs = Math.round(performance.now() - rebuildStarted)
    check('2000 工作项 / 100k 事件规模下从基线重放重建读模型', rebuilt.changed === false
      && rebuilt.baseSeq === 80_000
      && rebuilt.eventsReplayed === 20_000
      && rebuilt.digest === baseDigest, { rebuildMs, changed: rebuilt.changed, baseSeq: rebuilt.baseSeq, eventsReplayed: rebuilt.eventsReplayed, digest: rebuilt.digest })
    evidence.metrics.readModel = {
      rebuildMs,
      changed: rebuilt.changed,
      baseSeq: rebuilt.baseSeq,
      eventsReplayed: rebuilt.eventsReplayed,
      digest: rebuilt.digest,
    }
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

try {
  await main()
} catch (error) {
  evidence.error = { message: error?.message ?? String(error), stack: String(error?.stack ?? '').slice(0, 4000) }
  console.error('[m3-2] drill failed: ' + (error?.stack ?? error))
  process.exitCode = 1
} finally {
  evidence.finishedAt = new Date().toISOString()
  evidence.summary = {
    total: evidence.checks.length,
    passed: evidence.checks.filter(checkEntry => checkEntry.passed).length,
    failed: evidence.checks.filter(checkEntry => !checkEntry.passed).length,
  }
  await mkdir(join(HERE, 'evidence'), { recursive: true })
  await writeFile(EVIDENCE, JSON.stringify(evidence, null, 2) + '\n', 'utf8')
  console.log('[m3-2] checks: ' + evidence.summary.passed + '/' + evidence.summary.total + ' passed')
  if (evidence.summary.failed > 0) {
    console.log('[m3-2] failed: ' + evidence.checks.filter(checkEntry => !checkEntry.passed).map(checkEntry => checkEntry.name).join('; '))
    process.exitCode = 1
  }
}
