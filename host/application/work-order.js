const MAX_BRIEF_CHARS = 1200

function truncate(text, max) {
  if (text.length <= max) return text
  return text.slice(0, max - 1) + '…'
}

function expectedToolFor(run) {
  if (run.kind === 'review') return 'matrix_review'
  if (run.kind === 'plan') return 'matrix_plan'
  return 'matrix_work'
}

/**
 * Assemble the structured WorkOrder payload for one run. The message text is a
 * projection of this payload; `matrix_work read` returns the authoritative
 * structure together with the current work item and report.
 */
export function buildWorkOrder({
  project,
  workItem,
  run,
  deliveryId,
  budget = null,
  deadline = null,
}) {
  if (workItem === null || typeof workItem !== 'object') throw new TypeError('workItem 必须是对象。')
  if (run === null || typeof run !== 'object') throw new TypeError('run 必须是对象。')
  return {
    projectId: project?.id ?? '',
    objectiveId: workItem.objectiveId ?? null,
    workItemId: workItem.id,
    runId: run.id,
    deliveryId: deliveryId ?? run.deliveryId ?? null,
    kind: run.kind,
    title: workItem.title,
    brief: workItem.brief ?? '',
    acceptanceCriteria: Array.isArray(workItem.acceptanceCriteria) ? [...workItem.acceptanceCriteria] : [],
    artifacts: [],
    budget,
    deadline,
    expectedToolProtocol: expectedToolFor(run),
    requiredRole: workItem.requiredRole ?? null,
    requiredCapabilities: Array.isArray(workItem.requiredCapabilities)
      ? [...workItem.requiredCapabilities]
      : [],
  }
}

/**
 * Render the concise WorkOrder message sent to the target session.
 */
export function renderWorkOrderText(workOrder) {
  if (workOrder === null || typeof workOrder !== 'object' || Array.isArray(workOrder)) {
    throw new TypeError('workOrder 必须是对象。')
  }
  const lines = []
  lines.push('[Session Matrix 工作单]')
  lines.push('projectId: ' + (workOrder.projectId ?? ''))
  lines.push('objectiveId: ' + (workOrder.objectiveId ?? ''))
  lines.push('workItemId: ' + workOrder.workItemId)
  lines.push('runId: ' + workOrder.runId)
  lines.push('deliveryId: ' + (workOrder.deliveryId ?? ''))
  lines.push('kind: ' + workOrder.kind)
  lines.push('expectedTool: ' + workOrder.expectedToolProtocol)
  lines.push('title: ' + workOrder.title)
  lines.push('brief: ' + truncate(workOrder.brief ?? '', MAX_BRIEF_CHARS))
  const criteria = Array.isArray(workOrder.acceptanceCriteria) ? workOrder.acceptanceCriteria : []
  lines.push('acceptanceCriteria:')
  if (criteria.length === 0) lines.push('- （无）')
  for (const criterion of criteria) lines.push('- ' + criterion)
  if (workOrder.requiredRole !== null && workOrder.requiredRole !== undefined) {
    lines.push('requiredRole: ' + workOrder.requiredRole)
  }
  if (Array.isArray(workOrder.requiredCapabilities) && workOrder.requiredCapabilities.length > 0) {
    lines.push('requiredCapabilities: ' + workOrder.requiredCapabilities.join(', '))
  }
  if (workOrder.budget !== null && workOrder.budget !== undefined) {
    lines.push('budget: ' + JSON.stringify(workOrder.budget))
  }
  if (workOrder.deadline !== null && workOrder.deadline !== undefined) {
    lines.push('deadline: ' + workOrder.deadline)
  }
  lines.push('')
  lines.push('使用 ' + workOrder.expectedToolProtocol + ' action=read 并传入 runId 可读取完整工作单与验收标准。')
  if (workOrder.kind === 'review') {
    lines.push('请独立评审该工作项，并使用 matrix_review 提交评审结论。')
  } else {
    lines.push('请按验收标准执行该工作项，并使用 matrix_work action=report 提交结构化汇报。')
    lines.push('完成汇报必须填写 summary、至少 1 条 artifacts[] 与至少 1 条 checks[]；无法完成时填写 status=blocked 与 blockedReason。')
  }
  lines.push('同一 runId 只应提交一次结果；重复提交会返回原回执。')
  return lines.join('\n')
}

export function buildWorkOrderText(input) {
  return renderWorkOrderText(buildWorkOrder(input))
}
