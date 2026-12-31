import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export const DOMAIN_NAME = 'dsh_session_matrix_next'
export const STATE_KEY = 'current'
export const SCHEMA_VERSION = 1

export const LIMITS = {
  maxGoals: 200,
  maxTasks: 2000,
  maxTitle: 160,
  maxNote: 2000,
}

export class PluginError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'PluginError'
    this.code = code
  }
}

export function emptyState(now = new Date().toISOString()) {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 0,
    goals: [],
    tasks: [],
    createdAt: now,
    updatedAt: now,
  }
}

function cleanText(value, field, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new PluginError('invalid_request', field + ' 必须是文本。')
  const text = value.trim().replace(/\r\n/g, '\n')
  if (text.length > max) throw new PluginError('invalid_request', field + ' 不能超过 ' + max + ' 个字符。')
  return text
}

export function normalizeTitle(value, field = '标题') {
  const title = cleanText(value, field, LIMITS.maxTitle).replace(/\s+/g, ' ')
  if (!title) throw new PluginError('invalid_request', field + ' 不能为空。')
  return title
}

export function normalizeNote(value) {
  return cleanText(value, '说明', LIMITS.maxNote)
}

export function sanitizeState(raw, now = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyState(now)
  const goals = Array.isArray(raw.goals) ? raw.goals.filter(goal => goal && typeof goal.id === 'string' && typeof goal.title === 'string') : []
  const goalIds = new Set(goals.map(goal => goal.id))
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.filter(task => task && typeof task.id === 'string' && typeof task.title === 'string' && goalIds.has(task.goalId))
    : []
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: Number.isSafeInteger(raw.revision) ? raw.revision : 0,
    goals: goals.slice(0, LIMITS.maxGoals).map(goal => ({
      id: goal.id,
      title: goal.title,
      note: typeof goal.note === 'string' ? goal.note : '',
      createdAt: goal.createdAt ?? now,
      updatedAt: goal.updatedAt ?? now,
    })),
    tasks: tasks.slice(0, LIMITS.maxTasks).map(task => ({
      id: task.id,
      goalId: task.goalId,
      title: task.title,
      status: ['todo', 'doing', 'done'].includes(task.status) ? task.status : 'todo',
      createdAt: task.createdAt ?? now,
      updatedAt: task.updatedAt ?? now,
    })),
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
  }
}

export function createGoalInState(state, input, now = new Date().toISOString()) {
  const next = structuredClone(state)
  if (next.goals.length >= LIMITS.maxGoals) {
    throw new PluginError('goal_limit', '目标数量已达到上限。')
  }
  const goal = {
    id: 'goal_' + randomUUID().replaceAll('-', '').slice(0, 20),
    title: normalizeTitle(input?.title, '目标标题'),
    note: normalizeNote(input?.note),
    createdAt: now,
    updatedAt: now,
  }
  next.goals.push(goal)
  next.updatedAt = now
  return { state: next, goal }
}

export function createTaskInState(state, input, now = new Date().toISOString()) {
  const next = structuredClone(state)
  const goal = next.goals.find(item => item.id === input?.goalId)
  if (!goal) throw new PluginError('goal_not_found', '目标不存在。')
  if (next.tasks.length >= LIMITS.maxTasks) {
    throw new PluginError('task_limit', '任务数量已达到上限。')
  }
  const task = {
    id: 'task_' + randomUUID().replaceAll('-', '').slice(0, 20),
    goalId: goal.id,
    title: normalizeTitle(input?.title, '任务标题'),
    status: 'todo',
    createdAt: now,
    updatedAt: now,
  }
  next.tasks.push(task)
  goal.updatedAt = now
  next.updatedAt = now
  return { state: next, task }
}

export function setTaskStatusInState(state, input, now = new Date().toISOString()) {
  const next = structuredClone(state)
  const task = next.tasks.find(item => item.id === input?.id)
  if (!task) throw new PluginError('task_not_found', '任务不存在。')
  if (!['todo', 'doing', 'done'].includes(input?.status)) {
    throw new PluginError('invalid_request', '任务状态必须是 todo、doing 或 done。')
  }
  task.status = input.status
  task.updatedAt = now
  next.updatedAt = now
  return { state: next, task }
}

export class StateStore {
  constructor(ctx) {
    this.ctx = ctx
    this.domain = null
    this.table = null
    this.value = emptyState()
    this.queue = Promise.resolve()
  }

  async open() {
    this.domain = await this.ctx.storageDomain.open({
      name: DOMAIN_NAME,
      version: 1,
      tables: {
        state: { valueSchema: z.any() },
      },
    })
    this.table = this.domain.table('state')
    this.value = sanitizeState(this.table.get(STATE_KEY))
  }

  snapshot() {
    return structuredClone(this.value)
  }

  async mutate(mutator) {
    const run = this.queue.then(async () => {
      const next = mutator(structuredClone(this.value))
      next.revision = (this.value.revision ?? 0) + 1
      next.updatedAt = new Date().toISOString()
      await this.table.put(STATE_KEY, next)
      this.value = next
      return this.snapshot()
    })
    this.queue = run.catch(() => {})
    return run
  }

  async addGoal(input) {
    let goal = null
    const state = await this.mutate(current => {
      const result = createGoalInState(current, input)
      goal = result.goal
      return result.state
    })
    return { state, goal }
  }

  async addTask(input) {
    let task = null
    const state = await this.mutate(current => {
      const result = createTaskInState(current, input)
      task = result.task
      return result.state
    })
    return { state, task }
  }

  async setTaskStatus(input) {
    let task = null
    const state = await this.mutate(current => {
      const result = setTaskStatusInState(current, input)
      task = result.task
      return result.state
    })
    return { state, task }
  }

  async close() {
    await this.domain?.close()
    this.domain = null
    this.table = null
  }
}
