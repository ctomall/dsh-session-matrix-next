const MAX_BRIEF_CHARS = 1200

function truncate(text, max) {
  if (text.length <= max) return text
  return text.slice(0, max - 1) + '…'
}

/**
 * Render the concise WorkOrder message sent to the target session. The full
 * work item remains the authoritative data in the project aggregate.
 */
export function buildWorkOrderText({ project, workItem, run, deliveryId }) {
  if (workItem === null || typeof workItem !== 'object') throw new TypeError('workItem 必须是对象。')
  if (run === null || typeof run !== 'object') throw new TypeError('run 必须是对象。')
  const lines = []
  lines.push('[Session Matrix 工作单]')
  lines.push('projectId: ' + (project?.id ?? ''))
  lines.push('objectiveId: ' + (workItem.objectiveId ?? ''))
  lines.push('workItemId: ' + workItem.id)
  lines.push('runId: ' + run.id)
  lines.push('deliveryId: ' + deliveryId)
  lines.push('kind: ' + run.kind)
  lines.push('expectedTool: ' + (run.kind === 'review' ? 'matrix_review' : 'matrix_work'))
  lines.push('title: ' + workItem.title)
  lines.push('brief: ' + truncate(workItem.brief ?? '', MAX_BRIEF_CHARS))
  const criteria = Array.isArray(workItem.acceptanceCriteria) ? workItem.acceptanceCriteria : []
  lines.push('acceptanceCriteria:')
  if (criteria.length === 0) lines.push('- （无）')
  for (const criterion of criteria) lines.push('- ' + criterion)
  if (workItem.requiredRole !== null && workItem.requiredRole !== undefined) {
    lines.push('requiredRole: ' + workItem.requiredRole)
  }
  if (Array.isArray(workItem.requiredCapabilities) && workItem.requiredCapabilities.length > 0) {
    lines.push('requiredCapabilities: ' + workItem.requiredCapabilities.join(', '))
  }
  lines.push('')
  if (run.kind === 'review') {
    lines.push('请独立评审该工作项，并在完成后通过会话矩阵工具提交评审结论。')
  } else {
    lines.push('请按验收标准执行该工作项，并在完成后通过会话矩阵工具提交结构化汇报。')
  }
  lines.push('同一 runId 只应提交一次结果。')
  return lines.join('\n')
}
