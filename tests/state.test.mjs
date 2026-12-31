import test from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyState,
  createGoalInState,
  createTaskInState,
  setTaskStatusInState,
  sanitizeState,
  StateStore,
  PluginError,
} from '../host/state.js'

test('goal, task and status mutations are append-only in the aggregate', () => {
  let state = emptyState('2026-01-01T00:00:00.000Z')
  const goal = createGoalInState(state, { title: '  ERP-12 发布验收  ', note: '第一版' }, '2026-01-01T00:00:01.000Z')
  state = goal.state
  assert.equal(goal.goal.title, 'ERP-12 发布验收')
  assert.equal(goal.goal.note, '第一版')

  const task = createTaskInState(state, { goalId: goal.goal.id, title: '整理字段定义' }, '2026-01-01T00:00:02.000Z')
  state = task.state
  assert.equal(task.task.status, 'todo')
  assert.equal(task.task.goalId, goal.goal.id)

  const moved = setTaskStatusInState(state, { id: task.task.id, status: 'doing' }, '2026-01-01T00:00:03.000Z')
  state = moved.state
  assert.equal(moved.task.status, 'doing')
  assert.equal(state.tasks.length, 1)
  assert.equal(state.goals.length, 1)
})

test('invalid inputs are rejected', () => {
  const state = emptyState()
  assert.throws(() => createGoalInState(state, { title: '   ' }), error => error instanceof PluginError && error.code === 'invalid_request')
  const { state: withGoal } = createGoalInState(state, { title: '目标' })
  assert.throws(() => createTaskInState(withGoal, { goalId: 'missing', title: '任务' }), error => error.code === 'goal_not_found')
  const { state: withTask } = createTaskInState(withGoal, { goalId: withGoal.goals[0].id, title: '任务' })
  assert.throws(() => setTaskStatusInState(withTask, { id: withTask.tasks[0].id, status: 'blocked' }), error => error.code === 'invalid_request')
})

test('sanitizeState drops orphan tasks and normalizes invalid status', () => {
  const state = sanitizeState({
    schemaVersion: 99,
    goals: [{ id: 'g1', title: '目标', note: 7 }],
    tasks: [
      { id: 't1', goalId: 'g1', title: '任务', status: 'blocked' },
      { id: 't2', goalId: 'missing', title: '孤儿任务', status: 'todo' },
    ],
  })
  assert.equal(state.schemaVersion, 1)
  assert.equal(state.goals[0].note, '')
  assert.equal(state.tasks.length, 1)
  assert.equal(state.tasks[0].status, 'todo')
})

test('StateStore serializes concurrent writes in one key', async () => {
  const records = new Map()
  const table = {
    get: key => records.get(key),
    put: async (key, value) => { records.set(key, structuredClone(value)) },
  }
  const ctx = {
    storageDomain: {
      open: async spec => {
        assert.equal(spec.name, 'dsh_session_matrix_next')
        assert.equal(spec.version, 1)
        return { table: () => table, close: async () => {} }
      },
    },
  }
  const store = new StateStore(ctx)
  await store.open()
  const results = await Promise.all([
    store.addGoal({ title: '目标 A' }),
    store.addGoal({ title: '目标 B' }),
  ])
  assert.equal(results.length, 2)
  assert.equal(store.snapshot().goals.length, 2)
  assert.equal(store.snapshot().revision, 2)
  assert.equal(records.get('current').goals.length, 2)
  await store.close()
})
