import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CoreService } from '../host/core-service.js'
import { FakeSessionAdapter, FakeStorageDomain } from '../tests-support/fake-adapters.mjs'
import {
  formatConstraintBlock,
  parseConstraintDocument,
  stripConstraintBlock,
  upsertConstraintBlock,
} from '../host/domain/constraint-file.js'

let operationCounter = 0

function nextOperation(prefix) {
  operationCounter += 1
  return 'constraint-file-' + prefix + '-' + operationCounter
}

function hash(text) {
  return 'sha256:' + createHash('sha256').update(text, 'utf8').digest('hex')
}

async function setup({ agents = null, constraintFileSync = true, fileMode = null } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'smn-constraint-file-'))
  const agentsPath = join(root, 'AGENTS.md')
  if (agents !== null) await writeFile(agentsPath, agents, 'utf8')
  if (agents !== null && fileMode !== null) await chmod(agentsPath, fileMode)
  const engine = new CoreService({
    storageDomain: new FakeStorageDomain(),
    sessions: new FakeSessionAdapter(),
    projectId: 'project_constraint_file',
    projectName: '约束文件验证',
    rootPath: root,
    constraintFileSync,
  })
  await engine.open()
  return { root, agentsPath, engine }
}

async function cleanup(context) {
  try { await chmod(context.agentsPath, 0o644) } catch {}
  await context.engine.close().catch(() => {})
  await rm(context.root, { recursive: true, force: true })
}

async function submit(engine, type, payload, { expectedRevision } = {}) {
  const view = await engine.bootstrap()
  return engine.submitCommand({
    type,
    operationId: nextOperation(type.replaceAll('.', '_')),
    expectedRevision: expectedRevision ?? view.revision,
    payload,
  })
}

async function waitFor(predicate, { timeout = 6000, interval = 40 } = {}) {
  const deadline = Date.now() + timeout
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      lastError = error
    }
    await new Promise(resolve => setTimeout(resolve, interval))
  }
  throw lastError ?? new Error('等待条件超时。')
}

function projectConstraints(view) {
  return view.snapshot.project.constraints
}

test('runtime imports a structured constraint block from AGENTS.md on open', async () => {
  const original = '# 项目规范\n\n编辑前先阅读本文件。\n'
  const fileText = upsertConstraintBlock(original, [
    { id: 'c-open', type: 'gate', title: '执行门禁', gateStage: 'execution' },
  ]).text
  const context = await setup({ agents: fileText })
  try {
    const view = await context.engine.bootstrap()
    assert.equal(projectConstraints(view).length, 1)
    assert.equal(projectConstraints(view)[0].id, 'c-open')
    assert.equal(projectConstraints(view)[0].title, '执行门禁')
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'synced')
    assert.equal(status.exists, true)
    assert.equal(status.hasBlock, true)
    assert.equal(status.error, null)
    assert.equal(status.fingerprint, hash(fileText))
    assert.equal(status.appliedFingerprint, hash(fileText))
    assert.equal(status.includeBlock, undefined)
    assert.equal(Object.hasOwn(status, 'jsonText'), false)
    assert.equal(await readFile(context.agentsPath, 'utf8'), fileText)
    const withBlock = await context.engine.constraintsFileSnapshot({ includeBlock: true })
    assert.match(withBlock.jsonText, /"format": "session-matrix-constraints\/1"/)
  } finally {
    await cleanup(context)
  }
})

test('saving constraints inserts a managed block and keeps AGENTS.md self-reference hash stable', async () => {
  const original = '# 项目规范\n\n编辑前先阅读本文件。\n'
  const originalHash = hash(original)
  const context = await setup({ agents: original })
  try {
    const before = await context.engine.constraintsFileSnapshot()
    assert.equal(before.status, 'block_missing')
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 0)
    const saved = await submit(context.engine, 'constraints.replace', {
      constraints: [{
        type: 'guideline',
        title: '阅读规范',
        docRef: { path: 'AGENTS.md' },
      }],
    })
    assert.equal(saved.ok, true)
    let view = await context.engine.bootstrap()
    assert.equal(projectConstraints(view).length, 1)
    assert.equal(projectConstraints(view)[0].docRef.path, 'AGENTS.md')
    assert.equal(projectConstraints(view)[0].docRef.hash, originalHash)
    const after = await context.engine.constraintsFileSnapshot()
    assert.equal(after.status, 'synced')
    assert.equal(after.hasBlock, true)
    assert.equal(after.readOnly, false)
    const fileText = await readFile(context.agentsPath, 'utf8')
    assert.equal(stripConstraintBlock(fileText), original)
    assert.equal(parseConstraintDocument(fileText).constraints[0].docRef.hash, originalHash)
    assert.equal(after.fingerprint, hash(fileText))

    await submit(context.engine, 'constraints.replace', {
      constraints: [{
        type: 'guideline',
        title: '阅读规范',
        docRef: { path: 'AGENTS.md', hash: originalHash },
      }],
    })
    view = await context.engine.bootstrap()
    assert.equal(projectConstraints(view).length, 1)
    assert.equal(projectConstraints(view)[0].docRef.hash, originalHash)
    assert.equal(stripConstraintBlock(await readFile(context.agentsPath, 'utf8')), original)
  } finally {
    await cleanup(context)
  }
})

test('missing AGENTS.md is exported on the first aggregate constraint and legacy commands are then rejected', async () => {
  const context = await setup({ agents: null })
  try {
    assert.equal(await readFile(context.agentsPath, 'utf8').catch(error => error.code), 'ENOENT')
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'file_missing')
    assert.equal(status.exists, false)
    await submit(context.engine, 'constraint.create', {
      constraint: { type: 'gate', title: '执行门禁', gateStage: 'execution' },
    })
    const fileText = await readFile(context.agentsPath, 'utf8')
    const parsed = parseConstraintDocument(fileText)
    assert.equal(parsed.constraints.length, 1)
    assert.equal(parsed.constraints[0].title, '执行门禁')
    const after = await context.engine.constraintsFileSnapshot()
    assert.equal(after.status, 'synced')
    assert.equal(after.exists, true)
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
    await assert.rejects(
      () => submit(context.engine, 'constraint.create', {
        constraint: { type: 'gate', title: '第二个门禁', gateStage: 'completion' },
      }),
      error => error?.code === 'constraint_file_managed',
    )
    const stillOne = projectConstraints(await context.engine.bootstrap())
    assert.equal(stillOne.length, 1)
    await submit(context.engine, 'constraints.replace', { constraints: [] })
    assert.deepEqual(parseConstraintDocument(await readFile(context.agentsPath, 'utf8')).constraints, [])
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 0)
  } finally {
    await cleanup(context)
  }
})

test('a missing AGENTS.md with a hashed self-reference is not auto-recreated until the hash is reset', async () => {
  const prose = '# 项目规范\n\n编辑前先阅读本文件。\n'
  const selfHash = hash(prose)
  const fileText = upsertConstraintBlock(prose, [{
    id: 'c-self',
    type: 'guideline',
    title: '阅读自身规范',
    docRef: { path: 'AGENTS.md', hash: selfHash },
  }]).text
  const context = await setup({ agents: fileText })
  try {
    assert.equal(projectConstraints(await context.engine.bootstrap())[0].docRef.hash, selfHash)
    await rm(context.agentsPath)
    const blocked = await context.engine.constraintsFileSnapshot({ refresh: true })
    assert.equal(blocked.exists, false)
    assert.equal(blocked.status, 'error')
    assert.equal(blocked.error.code, 'constraint_file_self_reference')
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
    assert.equal(await readFile(context.agentsPath, 'utf8').catch(error => error.code), 'ENOENT')

    await submit(context.engine, 'constraints.replace', {
      constraints: [{
        id: 'c-self',
        type: 'guideline',
        title: '阅读自身规范',
        docRef: { path: 'AGENTS.md' },
      }],
    })
    const recovered = await context.engine.constraintsFileSnapshot()
    assert.equal(recovered.status, 'synced')
    assert.equal(recovered.exists, true)
    assert.equal(projectConstraints(await context.engine.bootstrap())[0].docRef.hash, hash(''))
    assert.equal(stripConstraintBlock(await readFile(context.agentsPath, 'utf8')), '')
  } finally {
    await cleanup(context)
  }
})

test('external AGENTS.md edits are watched, imported, and a missing block keeps the aggregate with a warning state', async () => {
  const prose = '# 项目规范\n\n请先阅读。\n'
  const context = await setup({ agents: prose })
  try {
    let status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'block_missing')
    const first = upsertConstraintBlock(prose, [
      { id: 'c-watch-1', type: 'gate', title: '外部门禁 1', gateStage: 'execution' },
    ]).text
    await writeFile(context.agentsPath, first, 'utf8')
    await waitFor(async () => {
      const view = await context.engine.bootstrap()
      return projectConstraints(view).some(constraint => constraint.id === 'c-watch-1')
    })
    status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'synced')
    const firstVersion = projectConstraints(await context.engine.bootstrap())[0].id
    assert.equal(firstVersion, 'c-watch-1')

    const second = upsertConstraintBlock(prose, [
      { id: 'c-watch-1', type: 'gate', title: '外部门禁 1', gateStage: 'execution' },
      { id: 'c-watch-2', type: 'deny', title: '外部禁止', tool: 'bash', pattern: 'rm' },
    ]).text
    await writeFile(context.agentsPath, second, 'utf8')
    await waitFor(async () => {
      const view = await context.engine.bootstrap()
      return projectConstraints(view).some(constraint => constraint.id === 'c-watch-2')
    })
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 2)

    await writeFile(context.agentsPath, prose, 'utf8')
    await waitFor(async () => (await context.engine.constraintsFileSnapshot()).status === 'block_missing')
    const retained = await context.engine.bootstrap()
    assert.equal(projectConstraints(retained).length, 2)
  } finally {
    await cleanup(context)
  }
})

test('invalid constraint JSON preserves the aggregate and recovers after the file is fixed', async () => {
  const prose = '# 项目规范\n'
  const valid = upsertConstraintBlock(prose, [
    { id: 'c-valid', type: 'gate', title: '有效门禁', gateStage: 'execution' },
  ]).text
  const context = await setup({ agents: valid })
  try {
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
    const invalid = '<!-- session-matrix:constraints:begin -->\n```json\n{"constraints":[}\n```\n<!-- session-matrix:constraints:end -->\n'
    await writeFile(context.agentsPath, invalid, 'utf8')
    await waitFor(async () => {
      const status = await context.engine.constraintsFileSnapshot()
      return status.status === 'error' && status.error?.code === 'constraint_file_malformed'
    })
    assert.equal(projectConstraints(await context.engine.bootstrap())[0].id, 'c-valid')
    const recovered = upsertConstraintBlock(prose, [
      { id: 'c-recovered', type: 'gate', title: '恢复后的门禁', gateStage: 'completion' },
    ]).text
    await writeFile(context.agentsPath, recovered, 'utf8')
    await waitFor(async () => {
      const view = await context.engine.bootstrap()
      return projectConstraints(view).some(constraint => constraint.id === 'c-recovered')
    })
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'synced')
    assert.equal(status.error, null)
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
  } finally {
    await cleanup(context)
  }
})

test('replaying a saved operation does not rewrite a file changed outside the panel', async () => {
  const prose = '# 项目规范\n'
  const initial = upsertConstraintBlock(prose, [
    { id: 'c-initial', type: 'gate', title: '初始门禁', gateStage: 'execution' },
  ]).text
  const context = await setup({ agents: initial })
  try {
    const view = await context.engine.bootstrap()
    const operationId = nextOperation('constraints_replace_replay')
    const command = {
      type: 'constraints.replace',
      operationId,
      expectedRevision: view.revision,
      payload: {
        constraints: [{ id: 'c-saved', type: 'gate', title: '保存后的门禁', gateStage: 'execution' }],
      },
    }
    const committed = await context.engine.submitCommand(command)
    assert.equal(committed.ok, true)
    const external = upsertConstraintBlock('# 外部修改\n', [
      { id: 'c-external', type: 'gate', title: '外部覆盖', gateStage: 'execution' },
    ]).text
    await writeFile(context.agentsPath, external, 'utf8')
    const replay = await context.engine.submitCommand(command)
    assert.equal(replay.replayed, true)
    assert.equal(await readFile(context.agentsPath, 'utf8'), external)
  } finally {
    await cleanup(context)
  }
})

test('a stale revision rolls back the AGENTS.md write', async () => {
  const original = '# 原始正文\n'
  const context = await setup({ agents: original })
  try {
    const view = await context.engine.bootstrap()
    assert.ok(view.revision > 0)
    await assert.rejects(
      () => context.engine.submitCommand({
        type: 'constraints.replace',
        operationId: nextOperation('stale_file_save'),
        expectedRevision: 0,
        payload: {
          constraints: [{ id: 'c-stale', type: 'gate', title: '不应保存', gateStage: 'execution' }],
        },
      }),
      error => error?.code === 'stale_revision',
    )
    assert.equal(await readFile(context.agentsPath, 'utf8'), original)
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 0)
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'block_missing')
  } finally {
    await cleanup(context)
  }
})

test('a read-only AGENTS.md can be imported but rejects online saves', async () => {
  const fileText = upsertConstraintBlock('# 只读项目\n', [
    { id: 'c-readonly', type: 'gate', title: '只读门禁', gateStage: 'execution' },
  ]).text
  const context = await setup({ agents: fileText, fileMode: 0o444 })
  try {
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'synced')
    assert.equal(status.readOnly, true)
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
    await assert.rejects(
      () => submit(context.engine, 'constraints.replace', { constraints: [] }),
      error => error?.code === 'constraint_file_read_only',
    )
    assert.equal(await readFile(context.agentsPath, 'utf8'), fileText)
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
  } finally {
    await cleanup(context)
  }
})

test('malformed markers on open are reported without changing the aggregate', async () => {
  const malformed = '# 项目规范\n<!-- session-matrix:constraints:begin -->\n'
  const context = await setup({ agents: malformed })
  try {
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.status, 'error')
    assert.equal(status.hasBlock, true)
    assert.equal(status.error.code, 'constraint_file_malformed')
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 0)
  } finally {
    await cleanup(context)
  }
})

test('constraints.replace works without file sync and does not create AGENTS.md', async () => {
  const context = await setup({ agents: null, constraintFileSync: false })
  try {
    const status = await context.engine.constraintsFileSnapshot()
    assert.equal(status.enabled, false)
    assert.equal(status.status, 'unavailable')
    await submit(context.engine, 'constraints.replace', {
      constraints: [{ id: 'c-memory', type: 'gate', title: '聚合门禁', gateStage: 'execution' }],
    })
    assert.equal(projectConstraints(await context.engine.bootstrap()).length, 1)
    assert.equal(await readFile(context.agentsPath, 'utf8').catch(error => error.code), 'ENOENT')
  } finally {
    await cleanup(context)
  }
})

test('constraint block formatting is idempotent for an already managed file', async () => {
  const original = upsertConstraintBlock('# 项目规范\n', [
    { id: 'c-idempotent', type: 'gate', title: '幂等门禁', gateStage: 'execution' },
  ]).text
  const context = await setup({ agents: original })
  try {
    await submit(context.engine, 'constraints.replace', {
      constraints: [{ id: 'c-idempotent', type: 'gate', title: '幂等门禁', gateStage: 'execution' }],
    })
    const next = await readFile(context.agentsPath, 'utf8')
    assert.equal(
      next,
      '# 项目规范\n\n'
        + formatConstraintBlock(parseConstraintDocument(next).constraints, { leadNewlines: 1 })
        + '\n',
    )
  } finally {
    await cleanup(context)
  }
})
