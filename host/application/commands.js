import { randomUUID } from 'node:crypto'
import { CommandError } from './errors.js'
import { assignConstraintIds } from '../domain/constraint-file.js'

export function generateId(prefix) {
  return prefix + '_' + randomUUID().replaceAll('-', '').slice(0, 20)
}

function simple(eventType, result) {
  return {
    eventType,
    prepare(payload) {
      return { payload, result: result(payload) }
    },
  }
}

function requireObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CommandError('invalid_command', label + ' 必须是对象。')
  }
  return value
}

const COMMANDS = {
  'project.create': {
    eventType: 'project.created',
    prepare(payload, context) {
      if (payload.id !== undefined && payload.id !== null && payload.id !== context.projectId) {
        throw new CommandError('invalid_command', 'project.create 的项目 ID 与 actor 的项目不一致。')
      }
      return {
        payload: { ...payload, id: context.projectId },
        result: { projectId: context.projectId },
      }
    },
  },
  'project.update': simple('project.updated', () => ({})),
  'project.pause': simple('project.paused', payload => ({
    reason: payload.reason ?? null,
  })),
  'project.resume': simple('project.resumed', payload => ({
    reason: payload.reason ?? null,
  })),
  'policy.update': simple('policy.updated', payload => ({
    assignmentMode: payload.assignment?.mode ?? null,
  })),
  'constraint.create': {
    eventType: 'constraint.created',
    prepare(payload) {
      const input = requireObject(payload, 'constraint.create 参数')
      if (input.constraint === undefined) {
        throw new CommandError('invalid_command', 'constraint.create 需要 constraint 对象。')
      }
      for (const field of Object.keys(input)) {
        if (field !== 'constraint') {
          throw new CommandError('invalid_command', 'constraint.create 只接受 constraint 字段。')
        }
      }
      const constraint = { ...requireObject(input.constraint, '项目约束') }
      if (constraint.id === undefined || constraint.id === null) {
        constraint.id = generateId('constraint')
      }
      return {
        payload: { constraint },
        result: { constraintId: constraint.id },
      }
    },
  },
  'constraint.update': {
    eventType: 'constraint.updated',
    prepare(payload) {
      const input = requireObject(payload, 'constraint.update 参数')
      return {
        payload: {
          id: input.id ?? null,
          constraint: requireObject(input.constraint, '项目约束'),
        },
        result: { constraintId: input.id ?? null },
      }
    },
  },
  'constraint.delete': simple('constraint.deleted', payload => ({
    constraintId: payload.id ?? null,
  })),
  'constraints.replace': {
    eventType: 'constraints.replaced',
    prepare(payload) {
      const input = requireObject(payload, 'constraints.replace 参数')
      for (const field of Object.keys(input)) {
        if (field !== 'constraints') {
          throw new CommandError('invalid_command', 'constraints.replace 只接受 constraints 字段。')
        }
      }
      if (!Array.isArray(input.constraints)) {
        throw new CommandError('invalid_command', 'constraints.replace 的 constraints 必须是数组。')
      }
      const constraints = assignConstraintIds(input.constraints)
      return {
        payload: { constraints },
        result: { constraintCount: constraints.length },
      }
    },
  },
  'objective.create': {
    eventType: 'objective.created',
    prepare(payload) {
      const id = payload.id ?? generateId('objective')
      return { payload: { ...payload, id }, result: { objectiveId: id } }
    },
  },
  'plan.submit': {
    eventType: 'plan.accepted',
    prepare(payload) {
      const planId = generateId('plan')
      const items = Array.isArray(payload.items)
        ? payload.items.map(item => (
            item !== null && typeof item === 'object' && !Array.isArray(item)
              ? { ...item, workItemId: generateId('workItem') }
              : item
          ))
        : payload.items
      const resultItems = Array.isArray(items)
        ? items.map(item => (
            item !== null && typeof item === 'object' && !Array.isArray(item)
              ? { key: item.key ?? null, workItemId: item.workItemId ?? null }
              : { key: null, workItemId: null }
          ))
        : []
      return {
        payload: { ...payload, planId, items },
        result: {
          planId,
          objectiveId: payload.objectiveId ?? null,
          items: resultItems,
          planRunId: payload.planRunId ?? null,
        },
      }
    },
  },
  'plan.retry': {
    eventType: 'plan.requested',
    prepare(payload) {
      const input = requireObject(payload, 'plan.retry 参数')
      for (const field of Object.keys(input)) {
        if (field !== 'objectiveId' && field !== 'seatId') {
          throw new CommandError('invalid_command', 'plan.retry 只接受 objectiveId 与 seatId 字段。')
        }
      }
      if (typeof input.objectiveId !== 'string' || input.objectiveId.trim().length === 0) {
        throw new CommandError('invalid_command', 'plan.retry 需要非空的 objectiveId。')
      }
      const planRunId = generateId('planRun')
      return {
        payload: {
          objectiveId: input.objectiveId,
          planRunId,
          ...(input.seatId === undefined ? {} : { seatId: input.seatId }),
        },
        result: {
          objectiveId: input.objectiveId,
          planRunId,
        },
      }
    },
  },
  'plan.reject': {
    eventType: 'plan.rejected',
    prepare(payload) {
      const input = requireObject(payload, 'plan.reject 参数')
      for (const field of Object.keys(input)) {
        if (field !== 'planRunId' && field !== 'issues') {
          throw new CommandError('invalid_command', 'plan.reject 只接受 planRunId 与 issues 字段。')
        }
      }
      return {
        payload: {
          planRunId: input.planRunId ?? null,
          issues: Array.isArray(input.issues) ? input.issues : [],
        },
        result: {
          planRunId: input.planRunId ?? null,
        },
      }
    },
  },
  'seat.bind': {
    eventType: 'seat.bound',
    prepare(payload) {
      const seatId = payload.seatId ?? generateId('seat')
      return { payload: { ...payload, seatId }, result: { seatId } }
    },
  },
  'seat.create': {
    eventType: 'seat.bound',
    prepare(payload) {
      const input = requireObject(payload, 'seat.create 参数')
      const seatId = input.seatId ?? generateId('seat')
      return {
        payload: { ...input, seatId },
        result: { seatId, sessionId: input.sessionId ?? null },
      }
    },
  },
  'seat.unbind': {
    eventType: 'seat.unbound',
    prepare(payload) {
      const input = requireObject(payload, 'seat.unbind 参数')
      return {
        payload: {
          seatId: input.seatId ?? null,
          sessionId: input.sessionId ?? null,
          reason: input.reason ?? null,
        },
        result: {
          seatId: input.seatId ?? null,
          sessionId: input.sessionId ?? null,
        },
      }
    },
  },
  'seat.roles': simple('seat.rolesUpdated', payload => ({
    seatId: payload.seatId ?? null,
    roles: payload.roles ?? null,
    capacity: payload.capacity ?? null,
  })),
  'seat.rotate': {
    eventType: 'seat.rotated',
    prepare(payload) {
      const input = requireObject(payload, 'seat.rotate 参数')
      return {
        payload: {
          seatId: input.seatId ?? null,
          sessionId: input.sessionId ?? null,
          fromSessionId: input.fromSessionId ?? null,
          reason: input.reason ?? null,
        },
        result: {
          seatId: input.seatId ?? null,
          sessionId: input.sessionId ?? null,
          previousSessionId: input.fromSessionId ?? null,
        },
      }
    },
  },
  'workItem.create': {
    eventType: 'workItem.created',
    prepare(payload) {
      const id = payload.id ?? generateId('workItem')
      return { payload: { ...payload, id }, result: { workItemId: id } }
    },
  },
  'workItem.dependencies': {
    eventType: 'workItem.dependenciesUpdated',
    prepare(payload) {
      const input = requireObject(payload, 'workItem.dependencies 参数')
      return {
        payload: {
          id: input.id ?? null,
          dependencies: input.dependencies ?? null,
        },
        result: {
          workItemId: input.id ?? null,
          dependencies: Array.isArray(input.dependencies) ? [...input.dependencies] : [],
        },
      }
    },
  },
  'workItem.assign': {
    eventType: 'workItem.assigned',
    prepare(payload) {
      const runId = payload.runId ?? generateId('run')
      return {
        payload: { ...payload, runId },
        result: { workItemId: payload.id ?? null, runId },
      }
    },
  },
  'workItem.claim': {
    eventType: 'workItem.claimed',
    prepare(payload) {
      const input = requireObject(payload, 'workItem.claim 参数')
      const runId = input.runId ?? generateId('run')
      const id = input.id ?? input.workItemId ?? null
      return {
        payload: {
          id,
          seatId: input.seatId ?? null,
          runId,
        },
        result: {
          workItemId: id,
          runId,
          claimed: true,
        },
      }
    },
  },
  'review.request': {
    eventType: 'review.requested',
    prepare(payload) {
      const reviewRunId = payload.reviewRunId ?? generateId('reviewRun')
      return {
        payload: { ...payload, reviewRunId },
        result: { workItemId: payload.workItemId ?? null, reviewRunId },
      }
    },
  },
  'workItem.ready': simple('workItem.ready', payload => ({ workItemId: payload.id ?? null })),
  'workItem.gateResolve': simple('workItem.gateResolved', payload => ({
    workItemId: payload.id ?? null,
    decision: payload.decision ?? null,
  })),
  'workItem.unblock': simple('workItem.unblocked', payload => ({ workItemId: payload.id ?? null })),
  'workItem.cancel': simple('workItem.cancelled', payload => ({ workItemId: payload.id ?? null })),
  'workItem.supersede': simple('workItem.superseded', payload => ({
    workItemId: payload.id ?? null,
    supersededBy: payload.supersededBy ?? null,
  })),
  'exception.resolve': {
    eventType: 'exception.resolved',
    prepare(payload) {
      return {
        payload: {
          id: payload.id ?? null,
          value: payload.decision ?? null,
          reason: payload.reason ?? null,
          apply: true,
        },
        result: {
          exceptionId: payload.id ?? null,
          decision: payload.decision ?? null,
        },
      }
    },
  },
  'run.dispatching': simple('run.dispatching', payload => ({ runId: payload.runId ?? null })),
  'run.delivered': simple('run.delivered', payload => ({
    runId: payload.runId ?? null,
    deliveryId: payload.deliveryId ?? null,
    messageId: payload.messageId ?? null,
  })),
  'run.activate': simple('run.activated', payload => ({ runId: payload.runId ?? null })),
  'run.report': simple('run.reported', payload => ({
    runId: payload.runId ?? null,
    status: payload.report?.status ?? null,
  })),
  'run.fail': simple('run.failed', payload => ({ runId: payload.runId ?? null })),
  'run.settle': simple('run.settled', payload => ({ runId: payload.runId ?? null })),
  'run.cancel': simple('run.cancelled', payload => ({ runId: payload.runId ?? null })),
  'review.complete': simple('review.completed', payload => ({
    workItemId: payload.workItemId ?? null,
    reviewRunId: payload.reviewRunId ?? null,
    verdict: payload.verdict ?? null,
  })),
  'timer.fire': simple('timer.fired', payload => ({
    timerId: payload.timerId ?? null,
    kind: payload.kind ?? null,
    refId: payload.refId ?? null,
  })),
  'timer.reconcile': simple('timer.reconciled', () => ({})),
  'budget.sample': simple('budget.sampled', () => ({})),
}

export function getCommandDefinition(type) {
  return COMMANDS[type]
}
