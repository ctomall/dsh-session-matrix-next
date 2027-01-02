import { PLAN_LIMITS, effectiveTaskType, workItemActionsOf, workItemPathsOf } from '../domain/model.js'

const MAX_BRIEF_CHARS = 1200
const MAX_REPORT_SUMMARY_CHARS = 800
const MAX_REPORT_ARTIFACTS_SHOWN = 10
const MAX_REPORT_CHECKS_SHOWN = 10
const MAX_FINDINGS_SHOWN = 5
const MAX_FINDING_CHARS = 400
const MAX_VERDICTS_SHOWN = 5
const MAX_DEPENDENCIES_SHOWN = 5
const MAX_DEPENDENCY_SUMMARY_CHARS = 240
const MAX_DEPENDENCY_ARTIFACTS_SHOWN = 3

function truncate(text, max) {
  if (text.length <= max) return text
  return text.slice(0, max - 1) + '…'
}

function expectedToolFor(run) {
  if (run.kind === 'review') return 'matrix_review'
  if (run.kind === 'plan') return 'matrix_plan'
  return 'matrix_work'
}

function compareText(left, right) {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function sortHistory(entries) {
  return [...entries].sort((left, right) => (
    compareText(String(left?.createdAt ?? ''), String(right?.createdAt ?? ''))
    || compareText(String(left?.runId ?? ''), String(right?.runId ?? ''))
  ))
}

/**
 * Derive the report and verdict histories that a run's work order needs.
 * Review runs see the report they review; rework runs see the reports and
 * findings from earlier attempts.
 */
export function workOrderContext(snapshot, workItem) {
  const state = snapshot ?? {}
  const runIds = Array.isArray(workItem?.runIds) ? workItem.runIds : []
  const runs = runIds.map(id => state.runs?.[id]).filter(Boolean)
  const reportHistory = sortHistory(
    runs
      .filter(run => run.kind === 'execute')
      .map(run => state.reports?.[run.id])
      .filter(Boolean),
  )
  const reviewHistory = sortHistory(
    runs
      .filter(run => run.kind === 'review')
      .map(run => state.verdicts?.[run.id])
      .filter(Boolean),
  )
  const dependencies = (Array.isArray(workItem?.dependencies) ? workItem.dependencies : [])
    .map(dependencyId => {
      const dependency = state.workItems?.[dependencyId]
      const dependencyRuns = Array.isArray(dependency?.runIds) ? dependency.runIds : []
      const dependencyReports = sortHistory(
        dependencyRuns
          .map(runId => state.runs?.[runId])
          .filter(run => run?.kind === 'execute')
          .map(run => state.reports?.[run.id])
          .filter(Boolean),
      )
      return {
        workItemId: dependencyId,
        title: dependency?.title ?? null,
        state: dependency?.state ?? null,
        latestReport: dependencyReports.length > 0
          ? dependencyReports[dependencyReports.length - 1]
          : null,
      }
    })
  return { reportHistory, reviewHistory, dependencies }
}

/**
 * Assemble the structured WorkOrder payload for one run. The message text is a
 * projection of this payload; `matrix_work read` returns the authoritative
 * structure together with the current work item and working context.
 */
export function buildWorkOrder({
  project,
  workItem,
  run,
  deliveryId,
  budget = null,
  deadline = null,
  reportHistory = [],
  reviewHistory = [],
  dependencies = [],
  constraints = [],
  constraintsVersion = 0,
}) {
  if (workItem === null || typeof workItem !== 'object') throw new TypeError('workItem 必须是对象。')
  if (run === null || typeof run !== 'object') throw new TypeError('run 必须是对象。')
  if (!Array.isArray(reportHistory)) throw new TypeError('reportHistory 必须是数组。')
  if (!Array.isArray(reviewHistory)) throw new TypeError('reviewHistory 必须是数组。')
  if (!Array.isArray(dependencies)) throw new TypeError('dependencies 必须是数组。')
  if (!Array.isArray(constraints)) throw new TypeError('constraints 必须是数组。')
  const reports = sortHistory(reportHistory)
  const verdicts = sortHistory(reviewHistory)
  const latestReport = reports.length > 0 ? reports[reports.length - 1] : null
  const artifacts = latestReport !== null && Array.isArray(latestReport.artifacts)
    ? latestReport.artifacts.map(artifact => ({ ...artifact }))
    : []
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
    artifacts,
    reportHistory: reports.map(entry => structuredClone(entry)),
    reviewHistory: verdicts.map(entry => structuredClone(entry)),
    dependencies: dependencies.map(entry => structuredClone(entry)),
    constraints: constraints.map(entry => structuredClone(entry)),
    constraintsVersion,
    budget,
    deadline,
    expectedToolProtocol: expectedToolFor(run),
    requiredRole: workItem.requiredRole ?? null,
    phase: workItem.phase ?? null,
    taskType: effectiveTaskType(workItem),
    paths: workItemPathsOf(workItem),
    actions: workItemActionsOf(workItem),
    requiredCapabilities: Array.isArray(workItem.requiredCapabilities)
      ? [...workItem.requiredCapabilities]
      : [],
  }
}

export function buildWorkOrderForRun({ snapshot, project, workItem, run, deliveryId, budget = null, deadline = null }) {
  if (run?.kind === 'plan') {
    const objective = snapshot?.objectives?.[run.objectiveId]
    if (objective === undefined) {
      throw new Error('计划运行缺少目标：' + String(run.objectiveId ?? ''))
    }
    return buildPlanWorkOrder({
      project,
      objective,
      run,
      deliveryId,
      roleCatalog: Array.isArray(project?.roleCatalog) ? project.roleCatalog : [],
    })
  }
  const context = workOrderContext(snapshot, workItem)
  return buildWorkOrder({
    project,
    workItem,
    run,
    deliveryId,
    budget,
    deadline,
    reportHistory: context.reportHistory,
    reviewHistory: context.reviewHistory,
    dependencies: context.dependencies,
    constraints: Array.isArray(run.constraintSnapshot) ? run.constraintSnapshot : [],
    constraintsVersion: Number.isSafeInteger(run.constraintsVersion)
      ? run.constraintsVersion
      : (Number.isSafeInteger(project?.constraintsVersion) ? project.constraintsVersion : 0),
  })
}

/**
 * Plan work order for a coordinator seat. It carries the objective, the
 * project role catalog and plan limits instead of a work item and report
 * contract. The plan run id is the only control identifier the coordinator
 * needs beyond the objective id.
 */
export function buildPlanWorkOrder({
  project,
  objective,
  run,
  deliveryId = null,
  roleCatalog = [],
}) {
  if (objective === null || typeof objective !== 'object') throw new TypeError('objective 必须是对象。')
  if (run === null || typeof run !== 'object') throw new TypeError('run 必须是对象。')
  if (!Array.isArray(roleCatalog)) throw new TypeError('roleCatalog 必须是数组。')
  const planRejections = Number.isSafeInteger(run.planRejections) ? run.planRejections : 0
  return {
    projectId: project?.id ?? '',
    objectiveId: objective.id,
    objectiveTitle: objective.title,
    objectiveBrief: objective.brief ?? '',
    objectiveRisk: objective.risk ?? 'medium',
    planRunId: run.id,
    runId: run.id,
    deliveryId: deliveryId ?? run.deliveryId ?? null,
    kind: 'plan',
    expectedToolProtocol: 'matrix_plan',
    attemptNo: run.attemptNo ?? 1,
    planRejections,
    maxRevisions: PLAN_LIMITS.maxRevisions,
    planLimits: {
      maxItems: PLAN_LIMITS.maxItems,
      maxKeyLength: PLAN_LIMITS.maxKeyLength,
      maxTitleLength: PLAN_LIMITS.maxTitleLength,
      maxBriefLength: PLAN_LIMITS.maxBriefLength,
      maxAcceptanceCriteria: PLAN_LIMITS.maxAcceptanceCriteria,
      maxDependencies: PLAN_LIMITS.maxDependencies,
      maxRevisions: PLAN_LIMITS.maxRevisions,
    },
    roleCatalog: roleCatalog.map(role => ({
      id: role.id,
      capabilities: Array.isArray(role.capabilities) ? [...role.capabilities] : [],
    })),
  }
}

function renderPlanWorkOrderText(workOrder) {
  const lines = []
  lines.push('[Session Matrix 计划工作单]')
  lines.push('projectId: ' + (workOrder.projectId ?? ''))
  lines.push('objectiveId: ' + (workOrder.objectiveId ?? ''))
  lines.push('planRunId: ' + (workOrder.planRunId ?? workOrder.runId ?? ''))
  lines.push('runId: ' + (workOrder.runId ?? ''))
  lines.push('deliveryId: ' + (workOrder.deliveryId ?? ''))
  lines.push('kind: plan')
  lines.push('expectedTool: matrix_plan')
  lines.push('objectiveTitle: ' + (workOrder.objectiveTitle ?? workOrder.title ?? ''))
  lines.push('objectiveRisk: ' + (workOrder.objectiveRisk ?? 'medium'))
  lines.push('objectiveBrief: ' + truncate(workOrder.objectiveBrief ?? workOrder.brief ?? '', MAX_BRIEF_CHARS))
  const roles = Array.isArray(workOrder.roleCatalog) ? workOrder.roleCatalog : []
  lines.push('roleCatalog:')
  if (roles.length === 0) {
    lines.push('- （无）')
  } else {
    for (const role of roles) {
      lines.push('- ' + role.id + (Array.isArray(role.capabilities) && role.capabilities.length > 0
        ? ' (' + role.capabilities.join(', ') + ')'
        : ''))
    }
  }
  const limits = workOrder.planLimits ?? {}
  lines.push('planLimits: ' + JSON.stringify({
    maxItems: limits.maxItems ?? PLAN_LIMITS.maxItems,
    maxAcceptanceCriteria: limits.maxAcceptanceCriteria ?? PLAN_LIMITS.maxAcceptanceCriteria,
    maxDependencies: limits.maxDependencies ?? PLAN_LIMITS.maxDependencies,
    maxRevisions: limits.maxRevisions ?? PLAN_LIMITS.maxRevisions,
  }))
  const planRejections = workOrder.planRejections ?? 0
  lines.push('planRejections: ' + planRejections)
  lines.push('revisionsRemaining: ' + Math.max(0, (workOrder.maxRevisions ?? PLAN_LIMITS.maxRevisions) - planRejections))
  lines.push('')
  lines.push('请使用 matrix_plan 提交计划：planRunId、objectiveId 与 items[]。')
  lines.push('每个 item 需要 key、title、acceptanceCriteria[]；可选 brief、requiredRole、requiredCapabilities[]、phase、taskType、paths[]、actions[]、dependencies[]、risk。')
  lines.push('dependencies 使用本计划内的 key 或已有工作项 ID；Host 会校验 DAG、角色/能力、数量上限和验收标准。')
  lines.push('计划不合法时 Host 会返回 issues；可修正后重新提交，但修订次数有限。')
  lines.push('计划通过后工作项会自动创建并按策略分派；重复提交会返回原回执。')
  return lines.join('\n')
}

function renderReportContext(workOrder, lines) {
  const reports = Array.isArray(workOrder.reportHistory) ? workOrder.reportHistory : []
  const latestReport = reports.length > 0 ? reports[reports.length - 1] : null
  if (latestReport === null) return
  lines.push('')
  lines.push('latestReport:')
  lines.push('reportRunId: ' + (latestReport.runId ?? ''))
  lines.push('reportStatus: ' + (latestReport.status ?? ''))
  lines.push('reportSummary: ' + truncate(String(latestReport.summary ?? ''), MAX_REPORT_SUMMARY_CHARS))
  const artifacts = Array.isArray(latestReport.artifacts) ? latestReport.artifacts : []
  lines.push('reportArtifacts:')
  if (artifacts.length === 0) {
    lines.push('- （无）')
  } else {
    for (const artifact of artifacts.slice(0, MAX_REPORT_ARTIFACTS_SHOWN)) {
      lines.push('- ' + artifact.path + (artifact.description ? ' — ' + artifact.description : ''))
    }
    if (artifacts.length > MAX_REPORT_ARTIFACTS_SHOWN) {
      lines.push('- … 其余成果见 matrix_work read')
    }
  }
  const checks = Array.isArray(latestReport.checks) ? latestReport.checks : []
  if (checks.length > 0) {
    const shown = checks.slice(0, MAX_REPORT_CHECKS_SHOWN).map(check => check.name + ':' + check.status)
    lines.push('reportChecks: ' + shown.join(', ') + (checks.length > MAX_REPORT_CHECKS_SHOWN ? ', …' : ''))
  }
}

function renderReviewHistory(workOrder, lines) {
  const verdicts = Array.isArray(workOrder.reviewHistory) ? workOrder.reviewHistory : []
  if (verdicts.length === 0) return
  lines.push('')
  lines.push('reviewHistory:')
  for (const verdict of verdicts.slice(-MAX_VERDICTS_SHOWN)) {
    const findings = Array.isArray(verdict.findings) ? verdict.findings : []
    const shown = findings.slice(0, MAX_FINDINGS_SHOWN).map(finding => truncate(String(finding), MAX_FINDING_CHARS))
    lines.push(
      '- ' + String(verdict.verdict ?? '')
      + (verdict.severity ? ' (' + verdict.severity + ')' : '')
      + (shown.length > 0 ? ': ' + shown.join('; ') : ''),
    )
    if (findings.length > MAX_FINDINGS_SHOWN) lines.push('  … 其余发现见 matrix_work read')
  }
}

function renderDependencies(workOrder, lines) {
  const dependencies = Array.isArray(workOrder.dependencies) ? workOrder.dependencies : []
  if (dependencies.length === 0) return
  lines.push('')
  lines.push('dependencies:')
  for (const dependency of dependencies.slice(0, MAX_DEPENDENCIES_SHOWN)) {
    let line = '- ' + (dependency.title ?? dependency.workItemId ?? '未知依赖')
      + ' [' + (dependency.state ?? 'unknown') + ']'
    if (dependency.latestReport) {
      line += ' — ' + truncate(String(dependency.latestReport.summary ?? ''), MAX_DEPENDENCY_SUMMARY_CHARS)
      const artifacts = Array.isArray(dependency.latestReport.artifacts)
        ? dependency.latestReport.artifacts
        : []
      if (artifacts.length > 0) {
        line += ' (成果: ' + artifacts.slice(0, MAX_DEPENDENCY_ARTIFACTS_SHOWN).map(artifact => artifact.path).join(', ')
          + (artifacts.length > MAX_DEPENDENCY_ARTIFACTS_SHOWN ? ', …' : '') + ')'
      }
    }
    lines.push(line)
  }
  if (dependencies.length > MAX_DEPENDENCIES_SHOWN) {
    lines.push('- … 其余依赖见 matrix_work read')
  }
}

function renderConstraints(workOrder, lines) {
  const constraints = Array.isArray(workOrder.constraints) ? workOrder.constraints : []
  if (constraints.length === 0) return
  lines.push('')
  lines.push('constraintsVersion: ' + String(workOrder.constraintsVersion ?? 0))
  lines.push('constraints:')
  for (const constraint of constraints) {
    let line = '- [' + constraint.type + '] id=' + constraint.id + ' ' + constraint.title
    if (constraint.reviewRequired === true) line += ' (评审必审)'
    if (constraint.enabled === false) line += ' (已停用)'
    if (constraint.type === 'deny') {
      line += ' tool=' + (constraint.tool ?? '*')
        + ' argument=' + (constraint.argument ?? 'any')
        + (constraint.pattern ? ' pattern=' + constraint.pattern : '')
    } else if (constraint.type === 'require') {
      const checks = Array.isArray(constraint.requiredChecks) ? constraint.requiredChecks : []
      const artifacts = Array.isArray(constraint.requiredArtifacts) ? constraint.requiredArtifacts : []
      if (checks.length > 0) line += ' requiredChecks: ' + checks.join(', ')
      if (artifacts.length > 0) line += ' requiredArtifacts: ' + artifacts.join(', ')
    } else if (constraint.type === 'gate') {
      line += ' gateStage=' + (constraint.gateStage ?? 'execution')
    } else if (constraint.type === 'guideline' && constraint.docRef?.path) {
      line += ' docRef=' + constraint.docRef.path
    }
    lines.push(line)
    if (typeof constraint.description === 'string' && constraint.description.trim().length > 0) {
      lines.push('  ' + truncate(constraint.description.trim(), 240))
    }
  }
}

/**
 * Render the concise WorkOrder message sent to the target session.
 */
export function renderWorkOrderText(workOrder) {
  if (workOrder === null || typeof workOrder !== 'object' || Array.isArray(workOrder)) {
    throw new TypeError('workOrder 必须是对象。')
  }
  if (workOrder.kind === 'plan' || workOrder.expectedToolProtocol === 'matrix_plan') {
    return renderPlanWorkOrderText(workOrder)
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
  if (typeof workOrder.phase === 'string' && workOrder.phase.length > 0) {
    lines.push('phase: ' + workOrder.phase)
  }
  if (typeof workOrder.taskType === 'string' && workOrder.taskType.length > 0) {
    lines.push('taskType: ' + workOrder.taskType)
  }
  if (Array.isArray(workOrder.paths) && workOrder.paths.length > 0) {
    lines.push('paths: ' + workOrder.paths.join(', '))
  }
  if (Array.isArray(workOrder.actions) && workOrder.actions.length > 0) {
    lines.push('actions: ' + workOrder.actions.join(', '))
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
  renderDependencies(workOrder, lines)
  renderConstraints(workOrder, lines)
  renderReportContext(workOrder, lines)
  renderReviewHistory(workOrder, lines)
  lines.push('')
  lines.push('使用 matrix_work action=read 并传入 runId 可读取完整工作单、报告与历史评审发现。')
  const verdicts = Array.isArray(workOrder.reviewHistory) ? workOrder.reviewHistory : []
  const latestVerdict = verdicts.length > 0 ? verdicts[verdicts.length - 1] : null
  if (workOrder.kind === 'review') {
    if (latestVerdict?.verdict === 'fail') {
      lines.push('本次为复审，请核对上次评审发现是否已处理。')
    }
    lines.push('请独立评审该工作项，并使用 matrix_review 提交 verdict=pass/fail、findings[] 与可选 severity。')
    if ((Array.isArray(workOrder.constraints) ? workOrder.constraints : []).some(constraint => constraint.reviewRequired === true)) {
      lines.push('评审必须为每个 reviewRequired 约束在 constraintFindings[] 中给出 constraintId、status=pass/fail 与 finding；漏审会被拒绝。')
    }
  } else {
    if (latestVerdict?.verdict === 'fail') {
      lines.push('本次为评审驳回后的返工，请根据上述评审发现修正并重新提交结构化汇报。')
    } else {
      lines.push('请按验收标准执行该工作项，并使用 matrix_work action=report 提交结构化汇报。')
    }
    lines.push('完成汇报必须填写 summary、至少 1 条 artifacts[] 与至少 1 条 checks[]；无法完成时填写 status=blocked 与 blockedReason。')
    if ((Array.isArray(workOrder.constraints) ? workOrder.constraints : []).some(constraint => constraint.type === 'require')) {
      lines.push('require 约束要求的检查项必须为 pass、成果引用必须匹配必填路径；否则只能提交 blocked。')
    }
  }
  lines.push('同一 runId 只应提交一次结果；重复提交会返回原回执。')
  return lines.join('\n')
}

export function buildWorkOrderText(input) {
  return renderWorkOrderText(buildWorkOrder(input))
}
