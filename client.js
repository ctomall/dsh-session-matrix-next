window.__ModuleLoader__.load({
  id: 'dsh-session-matrix-next',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState, useRef } = React

    const STATUS_LABEL = { todo: '待开始', doing: '进行中', done: '已完成' }
    const STATUS_NEXT = { todo: 'doing', doing: 'done', done: 'todo' }

    const WORK_GROUPS = [
      { id: 'pending', label: '待处理', states: ['open', 'ready'], tone: 'neutral' },
      { id: 'assigned', label: '已分派', states: ['assigned'], tone: 'brand' },
      { id: 'running', label: '执行中', states: ['running'], tone: 'brand' },
      { id: 'review', label: '评审', states: ['review'], tone: 'warn' },
      { id: 'attention', label: '待人工', states: ['blocked', 'waiting_human'], tone: 'warn' },
      { id: 'done', label: '完成', states: ['done'], tone: 'success' },
      { id: 'closed', label: '结束', states: ['cancelled', 'superseded'], tone: 'neutral' },
    ]

    const WORK_STATE = {
      open: { label: '等待依赖', tone: 'neutral' },
      ready: { label: '待分派', tone: 'neutral' },
      assigned: { label: '已分派', tone: 'brand' },
      running: { label: '执行中', tone: 'brand' },
      review: { label: '评审中', tone: 'warn' },
      blocked: { label: '阻塞', tone: 'error' },
      waiting_human: { label: '待人工', tone: 'warn' },
      done: { label: '已完成', tone: 'success' },
      cancelled: { label: '已取消', tone: 'neutral' },
      superseded: { label: '已取代', tone: 'neutral' },
    }

    const RUN_STATE = {
      queued: { label: '排队', tone: 'neutral' },
      dispatching: { label: '投递中', tone: 'brand' },
      delivered: { label: '已投递', tone: 'brand' },
      active: { label: '运行中', tone: 'brand' },
      reported: { label: '已汇报', tone: 'warn' },
      settled: { label: '已结算', tone: 'success' },
      failed: { label: '失败', tone: 'error' },
      cancelled: { label: '已取消', tone: 'neutral' },
    }

    const RUN_KIND = { execute: '执行', review: '评审', plan: '计划' }
    const ROLE_LABELS = Object.freeze({
      backend: '后端',
      frontend: '前端',
      qa: '测试',
      review: '评审',
      coordinator: '协调者',
      member: '成员',
    })
    const ROLE_IDS_BY_LABEL = Object.freeze(
      Object.fromEntries(Object.entries(ROLE_LABELS).map(([id, label]) => [label, id])),
    )
    const CAPABILITY_LABELS = Object.freeze({
      execute: '执行',
      implementation: '实现',
      backend: '后端',
      frontend: '前端',
      testing: '测试',
      qa: '质量保障',
      review: '评审',
      plan: '规划',
      coordination: '协调',
      documentation: '文档',
      docs: '文档资料',
      build: '构建',
      design: '设计',
      deploy: '部署',
      release: '发布',
      audit: '审计',
      security: '安全',
      research: '调研',
      analysis: '分析',
      migration: '迁移',
      refactor: '重构',
      feature: '功能',
      fix: '修复',
    })
    const CAPABILITY_IDS_BY_LABEL = Object.freeze(
      Object.fromEntries(Object.entries(CAPABILITY_LABELS).map(([id, label]) => [label, id])),
    )

    function roleLabel(roleId) {
      if (typeof roleId !== 'string') return String(roleId ?? '')
      return Object.hasOwn(ROLE_LABELS, roleId) ? ROLE_LABELS[roleId] : roleId
    }

    function roleLabelsText(roles, separator = ', ') {
      return (Array.isArray(roles) ? roles : []).map(roleLabel).join(separator)
    }

    function capabilityLabel(capability) {
      if (typeof capability !== 'string') return String(capability ?? '')
      return Object.hasOwn(CAPABILITY_LABELS, capability) ? CAPABILITY_LABELS[capability] : capability
    }

    function capabilityLabelsText(capabilities, separator = ', ') {
      return (Array.isArray(capabilities) ? capabilities : []).map(capabilityLabel).join(separator)
    }

    function roleIdFromInput(value) {
      const text = String(value ?? '').trim()
      return Object.hasOwn(ROLE_IDS_BY_LABEL, text) ? ROLE_IDS_BY_LABEL[text] : text
    }

    function capabilityIdFromInput(value) {
      const text = String(value ?? '').trim()
      return Object.hasOwn(CAPABILITY_IDS_BY_LABEL, text) ? CAPABILITY_IDS_BY_LABEL[text] : text
    }

    const ACTIVE_RUN_STATES = new Set(['queued', 'dispatching', 'delivered', 'active', 'reported'])
    const ALL_PROJECTS_VALUE = '__all__'
    const DEEP_LINK_PREFIX = '#smn-matrix?'
    const FLOW_MIN_ZOOM = 0.6
    const FLOW_MAX_ZOOM = 1.6
    const FLOW_MIN_PAN = -1600
    const FLOW_MAX_PAN = 1600
    const DESKTOP_NOTIFY_STORAGE_KEY = 'smn-next-desktop-notify'
    const DESKTOP_NOTIFY_POLL_MS = 10000
    const VIRTUAL_LIST_THRESHOLD = 100
    const VIRTUAL_DESKTOP_ROW_HEIGHT = 96
    const VIRTUAL_MOBILE_ROW_HEIGHT = 96
    const VIRTUAL_DESKTOP_VIEWPORT_HEIGHT = 480
    const VIRTUAL_MOBILE_VIEWPORT_HEIGHT = 360
    const VIRTUAL_OVERSCAN = 6
    const MOBILE_ACTIVE_STATES = new Set(['assigned', 'running', 'review', 'blocked', 'waiting_human'])
    const MOBILE_PENDING_STATES = new Set(['open', 'ready'])
    const MOBILE_FINISHED_STATES = new Set(['done', 'cancelled', 'superseded'])

    const EXCEPTION_KIND = {
      gate: { label: '人工门禁', hint: '需要你批准或拒绝后才能继续' },
      blocked: { label: '执行阻塞', hint: '执行会话报告阻塞，等待你的决定' },
      retry_exhausted: { label: '重试耗尽', hint: '自动重试次数已用尽' },
      not_retryable: { label: '运行不可重试', hint: '运行失败且不能自动重试' },
      review_cycles_exhausted: { label: '评审轮次耗尽', hint: '评审轮次已达上限' },
      review_run_failed: { label: '评审未完成', hint: '评审运行未完成或超时' },
      run_cancelled: { label: '运行已取消', hint: '执行运行被取消' },
      gate_rejected: { label: '门禁被拒绝', hint: '门禁被拒绝，等待重试或取消' },
      dependency_cancelled: { label: '前置项已取消', hint: '依赖的前置项已取消或被取代' },
      budget: { label: '预算告警', hint: '预算或上下文达到上限，自动推进已暂停' },
      input: { label: '等待输入', hint: '工作项在等待人工输入' },
      sla_escalated: { label: 'SLA 升级', hint: '活动或等待审批的会话在首次催办后仍未完成，请选择继续等待或取消工作项' },
    }

    const EXCEPTION_OPTION = {
      approve: '批准',
      reject: '拒绝',
      retry: '重试',
      retry_review: '重新评审',
      unblock: '解除阻塞',
      requeue: '强制继续',
      cancel: '取消工作项',
      acknowledge: '知道了',
      continue: '继续等待',
    }

    const RISK_OPTIONS = [
      { id: 'low', label: '低' },
      { id: 'medium', label: '中' },
      { id: 'high', label: '高' },
    ]

    const CONSTRAINT_TYPE = {
      deny: { label: '强制拦截', hint: '工具守卫拒绝匹配调用', tone: 'error' },
      require: { label: '报告校验', hint: '完成汇报必须满足检查项与成果', tone: 'brand' },
      gate: { label: '人工门禁', hint: '执行前或完成后需要 owner 批准', tone: 'warn' },
      guideline: { label: '仅提示 / 评审', hint: '注入工作单；不冒充硬保证', tone: 'neutral' },
    }

    const CONSTRAINT_ARGUMENTS = [
      { id: 'any', label: '任意参数' },
      { id: 'path', label: '文件路径' },
      { id: 'command', label: '命令文本' },
      { id: 'url', label: 'URL' },
      { id: 'text', label: '文本输入' },
    ]

    function parseList(value) {
      return [...new Set(String(value ?? '').split(/[,，\n]+/).map(item => item.trim()).filter(Boolean))]
    }

    function roleListFromInput(value) {
      return [...new Set(parseList(value).map(roleIdFromInput))]
    }

    function capabilityListFromInput(value) {
      return parseList(value).map(capabilityIdFromInput)
    }

    function normalizeFlowTransform(value = {}) {
      const zoomRaw = Number(value?.zoom)
      const zoom = Number.isFinite(zoomRaw)
        ? Math.min(FLOW_MAX_ZOOM, Math.max(FLOW_MIN_ZOOM, Math.round(zoomRaw * 100) / 100))
        : 1
      const pan = raw => {
        const number = Number(raw)
        if (!Number.isFinite(number)) return 0
        return Math.min(FLOW_MAX_PAN, Math.max(FLOW_MIN_PAN, Math.round(number)))
      }
      return { zoom, x: pan(value?.x), y: pan(value?.y) }
    }

    function readMatrixDeepLink() {
      if (typeof window === 'undefined') return null
      const hash = window.location.hash || ''
      if (!hash.startsWith(DEEP_LINK_PREFIX)) return null
      const params = new URLSearchParams(hash.slice(DEEP_LINK_PREFIX.length))
      const tab = params.get('tab')
      const project = params.get('project')
      const objective = params.get('objective')
      const view = params.get('view')
      const item = params.get('item')
      const selected = params.get('selected')
      const hasTransform = params.has('zoom') || params.has('x') || params.has('y')
      return {
        tab: ['workbench', 'goals', 'team', 'settings'].includes(tab) ? tab : null,
        project: typeof project === 'string' && project.length > 0 ? project : null,
        objective: typeof objective === 'string' && objective.length > 0 ? objective : null,
        view: view === 'tree' || view === 'flow' ? view : null,
        item: typeof item === 'string' && item.length > 0 ? item : null,
        selected: typeof selected === 'string' && selected.length > 0 ? selected : null,
        transform: hasTransform
          ? normalizeFlowTransform({
              zoom: params.get('zoom'),
              x: params.get('x'),
              y: params.get('y'),
            })
          : null,
      }
    }

    function matrixDeepLinkHash({ tab, project, scopeAll, objective, viewMode, transform, itemId, selectedItemId }) {
      const params = new URLSearchParams()
      if (tab) params.set('tab', tab)
      if (tab === 'workbench' && scopeAll) params.set('project', ALL_PROJECTS_VALUE)
      else if (project) params.set('project', project)
      if (tab === 'goals') {
        if (objective) params.set('objective', objective)
        if (viewMode) params.set('view', viewMode)
        const normalized = normalizeFlowTransform(transform)
        if (normalized.zoom !== 1) params.set('zoom', String(normalized.zoom))
        if (normalized.x !== 0) params.set('x', String(normalized.x))
        if (normalized.y !== 0) params.set('y', String(normalized.y))
        if (selectedItemId) params.set('selected', selectedItemId)
      }
      if (itemId) params.set('item', itemId)
      const query = params.toString()
      return query.length > 0 ? DEEP_LINK_PREFIX + query : ''
    }

    let roleRowSequence = 0
    function nextRoleRowKey() {
      roleRowSequence += 1
      return 'role_row_' + roleRowSequence
    }

    function formatClock(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
    }

    function formatDateTime(value) {
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const day = String(date.getDate()).padStart(2, '0')
      return month + '-' + day + ' ' + formatClock(value)
    }

    function formatDuration(ms) {
      if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—'
      const value = Math.max(0, Number(ms))
      if (value < 1000) return Math.round(value) + 'ms'
      if (value < 60_000) return (value / 1000).toFixed(1) + 's'
      if (value < 3_600_000) return Math.round(value / 60_000) + 'm'
      return (value / 3_600_000).toFixed(1) + 'h'
    }

    function formatCompactNumber(value) {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
      const number = Number(value)
      if (Math.abs(number) >= 1_000_000_000) return (number / 1_000_000_000).toFixed(1) + 'B'
      if (Math.abs(number) >= 1_000_000) return (number / 1_000_000).toFixed(1) + 'M'
      if (Math.abs(number) >= 1_000) return (number / 1_000).toFixed(1) + 'K'
      return String(Math.round(number))
    }

    const ACTOR_KIND_LABEL = {
      owner: '你',
      system: '系统',
      timer: '定时器',
      agent: '会话席位',
      outbox: '系统',
    }

    const TIMER_KIND_LABEL = {
      'run.sla': '执行超时检查',
      'review.sla': '评审超时检查',
      'run.sla.escalation': '执行 SLA 升级',
      'review.sla.escalation': '评审 SLA 升级',
      'claim.expire': '领取租约到期',
      'run.retry': '重试退避',
      'seat.recover': '席位恢复',
    }

    function actorKindLabel(kind) {
      return ACTOR_KIND_LABEL[kind] ?? (kind || '系统')
    }

    function timerKindLabel(kind) {
      return TIMER_KIND_LABEL[kind] ?? (kind || '定时器')
    }

    function policySeconds(ms, fallback) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value <= 0) return String(fallback)
      return String(Math.max(1, Math.round(value / 1000)))
    }

    function policyFormFrom(policy) {
      const retry = policy?.retry ?? {}
      const review = policy?.review ?? {}
      const sla = policy?.sla ?? {}
      const gates = policy?.gates ?? {}
      const retention = policy?.retention ?? {}
      const sessions = policy?.sessions ?? {}
      return {
        assignmentMode: ['auto', 'manual', 'claim'].includes(policy?.assignment?.mode)
          ? policy.assignment.mode
          : 'auto',
        claimSec: policySeconds(policy?.assignment?.claimTimeoutMs, 120),
        maxCycles: String(review.maxCycles ?? 2),
        maxAttempts: String(retry.maxAttempts ?? 2),
        backoffBaseSec: policySeconds(retry.backoffBaseMs, 30),
        backoffMaxSec: policySeconds(retry.backoffMaxMs, 300),
        quarantineAfter: String(retry.quarantineAfterFailures ?? 3),
        quarantineSec: policySeconds(retry.quarantineMs, 300),
        executeSec: policySeconds(sla.executeMs, 600),
        reviewSec: policySeconds(sla.reviewMs, 1200),
        escalationSec: policySeconds(sla.escalationMs, 120),
        executionRisks: Array.isArray(gates.executionRisks) ? [...gates.executionRisks] : ['high'],
        completionRisks: Array.isArray(gates.completionRisks) ? [...gates.completionRisks] : ['high'],
        eventMaxAgeDays: String(retention.eventMaxAgeDays ?? 30),
        eventMaxEvents: String(retention.eventMaxEvents ?? 20000),
        autoCreateSeats: sessions.autoCreateSeats === true,
        rotationMode: ['manual', 'perWorkItem', 'perPhase'].includes(sessions.rotationMode) ? sessions.rotationMode : 'manual',
        sessionContextHighWater: String(sessions.contextHighWaterPercent ?? 75),
        allowReplacement: sessions.allowReplacement === true,
        agentPreset: typeof sessions.agentPreset === 'string' ? sessions.agentPreset : '',
      }
    }

    function policyFormValid(form) {
      const integerIn = (value, min, max) => {
        const parsed = Number(value)
        return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max
      }
      return integerIn(form.maxCycles, 1, 20)
        && (form.assignmentMode === 'auto' || form.assignmentMode === 'manual' || form.assignmentMode === 'claim')
        && integerIn(form.claimSec, 1, 86400)
        && integerIn(form.maxAttempts, 0, 20)
        && integerIn(form.backoffBaseSec, 1, 3600)
        && integerIn(form.backoffMaxSec, 1, 3600)
        && Number(form.backoffMaxSec) >= Number(form.backoffBaseSec)
        && integerIn(form.quarantineAfter, 1, 20)
        && integerIn(form.quarantineSec, 1, 3600)
        && integerIn(form.executeSec, 1, 86400)
        && integerIn(form.reviewSec, 1, 86400)
        && integerIn(form.escalationSec, 1, 86400)
        && integerIn(form.eventMaxAgeDays, 0, 3650)
        && integerIn(form.eventMaxEvents, 0, 1000000)
        && integerIn(form.sessionContextHighWater, 1, 100)
        && typeof form.agentPreset === 'string'
        && (form.rotationMode === 'manual' || form.allowReplacement === true)
    }

    function budgetFormFrom(policy) {
      const budgets = policy?.budgets ?? {}
      const project = budgets.project ?? {}
      const seat = budgets.seat ?? {}
      return {
        projectDailyTokens: String(project.dailyTokens ?? 2000000),
        projectDailyWakeups: String(project.dailyWakeups ?? 120),
        projectMaxConcurrent: String(project.maxConcurrentRuns ?? 4),
        seatDailyTokens: String(seat.dailyTokens ?? 500000),
        seatDailyWakeups: String(seat.dailyWakeups ?? 60),
        contextHighWater: String(budgets.contextHighWaterPercent ?? 80),
      }
    }

    function budgetFormValid(form) {
      const integerIn = (value, min, max) => {
        const parsed = Number(value)
        return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max
      }
      return integerIn(form.projectDailyTokens, 0, 1_000_000_000)
        && integerIn(form.projectDailyWakeups, 0, 1_000_000)
        && integerIn(form.projectMaxConcurrent, 1, 100)
        && integerIn(form.seatDailyTokens, 0, 1_000_000_000)
        && integerIn(form.seatDailyWakeups, 0, 1_000_000)
        && integerIn(form.contextHighWater, 0, 100)
    }

    function constraintFormFrom(constraint) {
      return {
        type: constraint?.type ?? 'guideline',
        title: constraint?.title ?? '',
        description: constraint?.description ?? '',
        rolesText: roleLabelsText(constraint?.scope?.roles ?? []),
        pathsText: (constraint?.scope?.paths ?? []).join(', '),
        actionsText: (constraint?.scope?.actions ?? []).join(', '),
        taskTypesText: (constraint?.scope?.taskTypes ?? []).join(', '),
        enabled: constraint?.enabled ?? true,
        reviewRequired: constraint?.reviewRequired ?? false,
        tool: constraint?.tool ?? '*',
        argument: constraint?.argument ?? 'any',
        pattern: constraint?.pattern ?? '',
        requiredChecks: (constraint?.requiredChecks ?? []).join(', '),
        requiredArtifacts: (constraint?.requiredArtifacts ?? []).join(', '),
        gateStage: constraint?.gateStage ?? 'execution',
        docPath: constraint?.docRef?.path ?? '',
        docHash: constraint?.docRef?.hash ?? '',
      }
    }

    function constraintScopeFromForm(form) {
      const scope = { roles: roleListFromInput(form.rolesText) }
      const taskTypes = parseList(form.taskTypesText)
      const paths = parseList(form.pathsText)
      const actions = parseList(form.actionsText)
      if (taskTypes.length) scope.taskTypes = taskTypes
      if (paths.length) scope.paths = paths
      if (actions.length) scope.actions = actions
      return scope
    }

    function constraintScopeText(scope) {
      const parts = []
      const roles = Array.isArray(scope?.roles) ? scope.roles : []
      parts.push(roles.length ? '角色 ' + roleLabelsText(roles) : '全部角色')
      if (Array.isArray(scope?.taskTypes) && scope.taskTypes.length) parts.push('任务类型 ' + scope.taskTypes.join(', '))
      if (Array.isArray(scope?.actions) && scope.actions.length) parts.push('动作 ' + scope.actions.join(', '))
      if (Array.isArray(scope?.paths) && scope.paths.length) parts.push('路径 ' + scope.paths.join(', '))
      return parts.join(' · ')
    }

    function constraintEnforcementText(type) {
      if (type === 'deny') return 'DSH 工具守卫（仅拦截匹配动作/路径的可观察调用；沙箱与审批仍是边界）'
      if (type === 'require') return '完成汇报校验（必填检查项与成果）'
      if (type === 'gate') return '人工门禁（进入 owner 收件箱）'
      return '工作单与评审提示（仅提示/评审，不冒充硬保证）'
    }

    function constraintPayloadFrom(form) {
      const common = {
        type: form.type,
        title: form.title.trim(),
        description: form.description.trim(),
        enabled: form.enabled,
        reviewRequired: form.reviewRequired,
        scope: constraintScopeFromForm(form),
      }
      if (form.type === 'deny') {
        return {
          ...common,
          tool: form.tool.trim() || '*',
          argument: form.argument,
          pattern: form.pattern,
        }
      }
      if (form.type === 'require') {
        return {
          ...common,
          requiredChecks: parseList(form.requiredChecks),
          requiredArtifacts: parseList(form.requiredArtifacts),
        }
      }
      if (form.type === 'gate') return { ...common, gateStage: form.gateStage }
      const docPath = form.docPath.trim()
      if (!docPath) return { ...common, docRef: null }
      const hash = form.docHash.trim()
      return { ...common, docRef: hash ? { path: docPath, hash } : { path: docPath } }
    }

    function constraintFormValid(form) {
      if (!form.title.trim()) return false
      if (form.type === 'deny') return form.tool.trim().length > 0
      if (form.type === 'require') {
        return parseList(form.requiredChecks).length > 0 || parseList(form.requiredArtifacts).length > 0
      }
      if (form.type === 'gate') return form.gateStage === 'execution' || form.gateStage === 'completion'
      return true
    }

    function constraintSummary(constraint) {
      if (constraint.type === 'deny') {
        return '工具 ' + (constraint.tool ?? '*')
          + ' · 参数 ' + (CONSTRAINT_ARGUMENTS.find(item => item.id === constraint.argument)?.label ?? constraint.argument ?? '任意参数')
          + (constraint.pattern ? ' · 匹配 ' + constraint.pattern : '')
      }
      if (constraint.type === 'require') {
        const checks = constraint.requiredChecks ?? []
        const artifacts = constraint.requiredArtifacts ?? []
        return (checks.length ? '检查项 ' + checks.join(', ') : '')
          + (checks.length && artifacts.length ? ' · ' : '')
          + (artifacts.length ? '成果 ' + artifacts.join(', ') : '')
      }
      if (constraint.type === 'gate') {
        return constraint.gateStage === 'completion' ? '完成后批准' : '执行前批准'
      }
      return constraint.docRef?.path ? '文档 ' + constraint.docRef.path : '随工作单提示'
    }

    const CONSTRAINT_FILE_FORMAT = 'session-matrix-constraints/1'

    function constraintFileJsonText(constraints) {
      return JSON.stringify({
        format: CONSTRAINT_FILE_FORMAT,
        constraints: Array.isArray(constraints) ? constraints : [],
      }, null, 2)
    }

    function parseConstraintFileText(text) {
      let parsed
      try {
        parsed = JSON.parse(String(text))
      } catch (error) {
        return { ok: false, error: 'JSON 解析失败：' + (error?.message ?? String(error)) }
      }
      let constraints
      if (Array.isArray(parsed)) {
        constraints = parsed
      } else if (parsed !== null && typeof parsed === 'object') {
        const unknown = Object.keys(parsed).filter(key => key !== 'format' && key !== 'constraints')
        if (unknown.length > 0) return { ok: false, error: '顶层包含不支持的字段：' + unknown.join(', ') }
        if (parsed.format !== undefined && parsed.format !== CONSTRAINT_FILE_FORMAT) {
          return { ok: false, error: 'format 必须是 ' + CONSTRAINT_FILE_FORMAT + '。' }
        }
        if (!Array.isArray(parsed.constraints)) {
          return { ok: false, error: 'constraints 必须是数组。' }
        }
        constraints = parsed.constraints
      } else {
        return { ok: false, error: 'JSON 顶层必须是对象。' }
      }
      return { ok: true, constraints }
    }

    function constraintFileStatusText(file) {
      if (!file || typeof file !== 'object') return '约束保存在项目聚合中'
      if (file.enabled === false) return '约束文件同步未启用'
      if (file.status === 'synced') return '已同步' + (file.readOnly ? ' · 文件只读' : '')
      if (file.status === 'file_missing') return '未找到；保存约束时会创建'
      if (file.status === 'block_missing') return '尚未配置约束块；保存约束时会写入'
      if (file.status === 'read_only') return '项目数据为只读模式，无法保存约束'
      if (file.status === 'unavailable') {
        return '不可用' + (file.error?.message ? '：' + file.error.message : '')
      }
      if (file.status === 'error') {
        return '同步失败' + (file.error?.message ? '：' + file.error.message : '')
      }
      if (file.status === 'pending') return '正在读取…'
      return file.status ?? '状态未知'
    }

    function formatBudgetNumber(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return String(value ?? '—')
      return number.toLocaleString('zh-CN')
    }

    function budgetPercentText(used, limit) {
      const numericLimit = Number(limit)
      if (!Number.isFinite(numericLimit) || numericLimit <= 0) return '不限制'
      const percent = Number(used ?? 0) / numericLimit * 100
      if (percent >= 100) return '已达上限'
      return (Math.round(percent * 10) / 10) + '%'
    }

    function newOperationId(type) {
      const uuid = window.crypto?.randomUUID?.() ?? (Date.now().toString(36) + Math.random().toString(36).slice(2))
      return 'ui_' + type.replaceAll('.', '_') + '_' + String(uuid).replaceAll('-', '').slice(0, 20)
    }

    function shortSessionId(value) {
      if (!value) return '未知会话'
      return '…' + String(value).slice(-8)
    }

    function shortIdentifier(value) {
      if (!value) return ''
      return '…' + String(value).slice(-8)
    }

    function sessionRotationReasonLabel(reason) {
      const labels = {
        manual: '手动',
        per_work_item: '按工作项',
        per_phase: '按阶段',
        context_high_water: '上下文高水位',
      }
      return labels[reason] ?? reason ?? '手动'
    }

    function sessionOptionLabel(session) {
      const title = session?.projections?.values?.title
      return (title ? title + ' · ' : '') + shortSessionId(session?.sessionId) + (session?.running ? ' · 运行中' : '')
    }

    // The main panel and the in-session "工作" view are separate slot trees.
    // A tiny module-level request queue lets the session view select the main
    // panel and ask an already-mounted (or newly mounting) workbench to show a
    // work item without putting ids in the URL.
    let pendingWorkbenchRequest = null
    const workbenchRequestListeners = new Set()
    let activeProjectId = ''

    function requestWorkbench(itemId = null, projectId = null) {
      const request = {
        itemId: typeof itemId === 'string' && itemId.length > 0 ? itemId : null,
        projectId: typeof projectId === 'string' && projectId.length > 0 ? projectId : null,
      }
      if (workbenchRequestListeners.size === 0) {
        pendingWorkbenchRequest = request
        return request
      }
      pendingWorkbenchRequest = null
      for (const listener of [...workbenchRequestListeners]) {
        try { listener(request) } catch {}
      }
      return request
    }

    function consumeWorkbenchRequest() {
      const request = pendingWorkbenchRequest
      pendingWorkbenchRequest = null
      return request
    }

    async function loadSessionWork(sessionId, signal, projectId) {
      const query = new URLSearchParams()
      query.set('sessionId', String(sessionId ?? ''))
      if (typeof projectId === 'string' && projectId.length > 0) query.set('projectId', projectId)
      return request(
        '/core/session-work?' + query.toString(),
        signal ? { signal } : {},
        { skipProject: true },
      )
    }

    function sortByCreatedAt(items) {
      return [...items].sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? '')))
    }

    function workItemDisplayState(item) {
      if (item.state === 'ready' && item.waitingOn?.kind === 'retry') {
        return { label: '重试等待', tone: 'warn' }
      }
      return WORK_STATE[item.state] ?? { label: item.state, tone: 'neutral' }
    }

    function workItemDependenciesEditable(item) {
      if (!item || (Array.isArray(item.runIds) && item.runIds.length > 0)) return false
      if (item.state === 'open' && item.waitingOn?.kind === 'dependency') return true
      if (item.state === 'ready' && item.waitingOn?.kind === 'assignment') return true
      return item.state === 'waiting_human'
        && item.waitingOn?.kind === 'gate'
        && item.waitingOn?.reason === 'execution'
    }

    function VirtualizedWorkList({
      items,
      renderItem,
      resetKey = '',
      rowHeight = VIRTUAL_DESKTOP_ROW_HEIGHT,
      viewportHeight = VIRTUAL_DESKTOP_VIEWPORT_HEIGHT,
      threshold = VIRTUAL_LIST_THRESHOLD,
      label = '工作项列表',
      variant = 'desktop',
      itemClassName = 'smn-v3-work-list',
    }) {
      const [scrollTop, setScrollTop] = useState(0)
      useEffect(() => {
        setScrollTop(0)
      }, [resetKey])
      const total = items.length
      if (total <= threshold) {
        return h('ul', { className: itemClassName }, items.map((item, index) => renderItem(item, index)))
      }
      const start = Math.max(0, Math.min(total - 1, Math.floor(scrollTop / rowHeight) - VIRTUAL_OVERSCAN))
      const end = Math.max(start + 1, Math.min(total, Math.ceil((scrollTop + viewportHeight) / rowHeight) + VIRTUAL_OVERSCAN))
      const rendered = items.slice(start, end)
      return h('div', {
        className: 'smn-virtual-list' + (variant === 'mobile' ? ' smn-virtual-list-mobile' : ''),
        tabIndex: 0,
        role: 'region',
        'aria-label': label,
        'data-virtualized': 'true',
        'data-total': total,
        'data-rendered': rendered.length,
        'data-row-height': rowHeight,
        onScroll: event => setScrollTop(event.currentTarget.scrollTop),
      }, h('ul', {
        className: itemClassName,
        style: {
          paddingTop: start * rowHeight,
          paddingBottom: (total - end) * rowHeight,
          '--smn-virtual-row': rowHeight + 'px',
        },
      }, rendered.map((item, index) => renderItem(item, start + index))))
    }

    function useMediaQuery(query) {
      const [matches, setMatches] = useState(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
        return window.matchMedia(query).matches
      })
      useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
        const media = window.matchMedia(query)
        const onChange = event => setMatches(event.matches)
        setMatches(media.matches)
        if (typeof media.addEventListener === 'function') {
          media.addEventListener('change', onChange)
          return () => media.removeEventListener('change', onChange)
        }
        if (typeof media.addListener === 'function') {
          media.addListener(onChange)
          return () => media.removeListener(onChange)
        }
      }, [query])
      return matches
    }

    function waitingOnText(item) {
      const waiting = item?.waitingOn
      if (!waiting) return ''
      if (waiting.kind === 'dependency') return '等待前置工作项'
      if (waiting.kind === 'gate') return waiting.reason === 'completion' ? '等待完成后门禁批准' : '等待执行前门禁批准'
      if (waiting.kind === 'assignment') return waiting.reason === 'rework' ? '等待返工分派' : '等待分派'
      if (waiting.kind === 'run') return '等待执行运行完成'
      if (waiting.kind === 'review') return waiting.reason === 'review_retry' ? '等待重新评审' : '等待评审结论'
      if (waiting.kind === 'retry') return '重试等待中' + (waiting.dueAt ? '，预计 ' + formatClock(waiting.dueAt) + ' 重试' : '')
      if (waiting.kind === 'paused') return '自动推进已暂停'
      if (waiting.kind === 'input') {
        const input = {
          gate_rejected: '门禁被拒绝，等待处理',
          retry_exhausted: '重试次数已用尽',
          not_retryable: '运行失败且不可重试',
          review_run_failed: '评审未完成',
          review_cycles_exhausted: '评审轮次已用尽',
          blocked: '执行会话报告阻塞',
        }
        return input[waiting.reason] ?? '等待人工输入'
      }
      return '等待处理'
    }

    function waitingOnRowText(item) {
      const waiting = item?.waitingOn
      if (!waiting) return ''
      if (waiting.kind === 'gate') return waiting.reason === 'completion' ? '等待完成后门禁' : '等待执行前门禁'
      if (waiting.kind === 'input') return waitingOnText(item)
      if (waiting.kind === 'retry') return '重试等待'
      if (waiting.kind === 'paused') return '自动推进已暂停'
      return ''
    }

    function autoEngineDateKey(date) {
      return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
    }

    /**
     * Build the six local-hour chart and today's counters. Persisted UTC hour
     * buckets from the server are preferred; the bounded diagnostics timeline
     * is only a fallback for legacy compacted snapshots without hour buckets.
     */
    function autoEngineClientView(autoEngine, timeline, now = new Date()) {
      const hourMs = 3_600_000
      const currentHour = new Date(now)
      currentHour.setMinutes(0, 0, 0)
      const chartBase = currentHour.getTime() - 5 * hourMs
      const buckets = Array.from({ length: 6 }, (_, index) => {
        const start = new Date(chartBase + index * hourMs)
        return {
          label: String(start.getHours()).padStart(2, '0'),
          assigned: 0,
          reported: 0,
          reviewed: 0,
        }
      })
      const todayKey = autoEngineDateKey(now)
      let todayAssigned = 0
      let todayReported = 0
      let todayReviewed = 0
      const add = (at, counts) => {
        if (!Number.isFinite(at)) return
        const assigned = Number.isFinite(counts?.assigned) ? counts.assigned : 0
        const reported = Number.isFinite(counts?.reported) ? counts.reported : 0
        const reviewed = Number.isFinite(counts?.reviewed) ? counts.reviewed : 0
        if (autoEngineDateKey(new Date(at)) === todayKey) {
          todayAssigned += assigned
          todayReported += reported
          todayReviewed += reviewed
        }
        const index = Math.floor((at - chartBase) / hourMs)
        if (index < 0 || index > 5) return
        buckets[index].assigned += assigned
        buckets[index].reported += reported
        buckets[index].reviewed += reviewed
      }
      const persistedHours = Array.isArray(autoEngine?.hours) ? autoEngine.hours : null
      if (persistedHours !== null) {
        for (const bucket of persistedHours) add(Date.parse(bucket?.at ?? ''), bucket)
      } else {
        const eventFields = {
          'workItem.assigned': 'assigned',
          'run.reported': 'reported',
          'review.completed': 'reviewed',
        }
        for (const event of Array.isArray(timeline) ? timeline : []) {
          const field = eventFields[event?.type]
          if (field === undefined) continue
          add(Date.parse(event?.at ?? ''), { [field]: 1 })
        }
      }
      return {
        source: persistedHours !== null ? (autoEngine?.source ?? 'persisted') : 'events',
        buckets,
        chartMax: Math.max(1, ...buckets.map(bucket => bucket.assigned + bucket.reported + bucket.reviewed)),
        todayAssigned,
        todayReported,
        todayReviewed,
        todayTotal: todayAssigned + todayReported + todayReviewed,
      }
    }

    function v3ToneForItem(item) {
      if (item.state === 'done') return 'success'
      if (item.state === 'running' || item.state === 'assigned') return 'brand'
      if (item.state === 'review' || item.state === 'blocked' || item.state === 'waiting_human') return 'warn'
      if (item.state === 'failed') return 'error'
      return 'neutral'
    }

    function v3BadgeForItem(item) {
      if (item.requiresApproval || item.waitingOn?.kind === 'gate') return '门'
      if (item.state === 'review' || item.reviewerSeatId || item.reviewCycles > 0) return '审'
      return '任'
    }

    function v3Counts(workItems) {
      const counts = {}
      for (const item of workItems) counts[item.state] = (counts[item.state] ?? 0) + 1
      return counts
    }

    function v3StateCounts(core, workItems) {
      const fromServer = core?.counts?.workItems?.byState
      if (fromServer && typeof fromServer === 'object') return fromServer
      return v3Counts(workItems)
    }

    function v3TargetItems(workItems, objectiveId) {
      return sortByCreatedAt(workItems.filter(item => item.objectiveId === objectiveId))
    }

    function v3TargetStats(items) {
      const counts = v3Counts(items)
      const total = items.length
      const done = counts.done ?? 0
      const running = (counts.assigned ?? 0) + (counts.running ?? 0)
      const review = counts.review ?? 0
      const blocked = (counts.blocked ?? 0) + (counts.waiting_human ?? 0)
      const pending = (counts.open ?? 0) + (counts.ready ?? 0)
      return { total, done, running, review, blocked, pending, counts }
    }

    function v3PlanForObjective(runs, objectiveId) {
      const planRuns = sortByCreatedAt(runs.filter(run => run.kind === 'plan' && run.objectiveId === objectiveId))
      const active = planRuns.filter(run => ACTIVE_RUN_STATES.has(run.state)).slice(-1)[0] ?? null
      const failed = planRuns.filter(run => run.state === 'failed').slice(-1)[0] ?? null
      const accepted = planRuns.find(run => typeof run.planId === 'string' && run.planId.length > 0) ?? null
      return { runs: planRuns, active, failed: active ? null : failed, accepted }
    }

    function v3TargetStatus(stats, plan = null) {
      if (stats.total === 0) {
        if (plan?.active) return '协调者拆解中'
        if (plan?.failed) return '规划失败'
        return '待拆解'
      }
      if (stats.done >= stats.total) return '已完成'
      return '进行中'
    }

    function v3FlowLayers(objective, items) {
      const gate = items.filter(item => item.requiresApproval || item.waitingOn?.kind === 'gate')
      const gateIds = new Set(gate.map(item => item.id))
      const rest = items.filter(item => !gateIds.has(item.id))
      const restById = new Map(rest.map(item => [item.id, item]))
      const depthById = new Map()
      const visiting = new Set()
      function depthOf(item) {
        if (depthById.has(item.id)) return depthById.get(item.id)
        if (visiting.has(item.id)) return 0
        visiting.add(item.id)
        const dependencies = (item.dependencies ?? [])
          .filter(id => id !== item.id && restById.has(id))
        const depth = dependencies.length === 0
          ? 0
          : 1 + Math.max(...dependencies.map(id => depthOf(restById.get(id))))
        visiting.delete(item.id)
        depthById.set(item.id, depth)
        return depth
      }
      for (const item of rest) depthOf(item)
      const maxDepth = rest.reduce((max, item) => Math.max(max, depthById.get(item.id) ?? 0), 0)
      const layers = []
      let y = 112
      for (let depth = 0; depth <= maxDepth; depth += 1) {
        const layerItems = rest.filter(item => (depthById.get(item.id) ?? 0) === depth)
        if (layerItems.length === 0) continue
        layers.push({ kind: depth === 0 ? 'foundation' : 'parallel', items: layerItems, y })
        y += 104
      }
      if (gate.length > 0) {
        layers.push({ kind: 'gate', items: gate, y })
        y += 104
      }
      return { layers, height: Math.max(180, y + 40) }
    }

    function v3InvolvedItems(items, seat) {
      const direct = items.filter(item => item.assigneeSeatId === seat.id || item.reviewerSeatId === seat.id)
      const roles = new Set(seat.roles ?? [])
      const waitingQueue = items.filter(item => !direct.includes(item)
        && !item.assigneeSeatId && !item.reviewerSeatId
        && !['done', 'cancelled', 'superseded', 'review', 'blocked', 'waiting_human'].includes(item.state)
        && item.requiredRole && roles.has(item.requiredRole))
      return [...direct, ...waitingQueue]
    }

    function v3MemberGroups(items, seat, runsById, openExceptions) {
      const involved = v3InvolvedItems(items, seat)
      const involvedIds = new Set(involved.map(item => item.id))
      const activeRun = item => (item.runIds ?? [])
        .map(id => runsById.get(id))
        .some(run => run && run.seatId === seat.id && ACTIVE_RUN_STATES.has(run.state))
      const hasException = item => openExceptions.some(exception => exception.workItemId === item.id)
      const doing = involved.filter(item => item.state !== 'done' && activeRun(item))
      const blocked = involved.filter(item => item.state !== 'done' && !doing.includes(item) && (
        item.state === 'blocked' || item.state === 'waiting_human' || hasException(item)
      ))
      const done = involved.filter(item => item.state === 'done')
      const todo = involved.filter(item => item.state !== 'done' && !doing.includes(item) && !blocked.includes(item))
      return {
        all: involved,
        done,
        open: involved.length - done.length,
        groups: [
          { id: 'doing', label: '正在做', items: doing },
          { id: 'todo', label: '待开始', items: todo },
          { id: 'blocked', label: '卡住', items: blocked },
          { id: 'done', label: '已完成', items: done },
        ],
      }
    }

    function v3FlowMeta(item, seatsById, runsById) {
      const assignee = item.assigneeSeatId ? seatsById.get(item.assigneeSeatId) : null
      const reviewer = item.reviewerSeatId ? seatsById.get(item.reviewerSeatId) : null
      const state = workItemDisplayState(item)
      const parts = [state.label]
      const waiting = waitingOnRowText(item)
      if (waiting) parts.push(waiting)
      if (assignee) parts.push(assignee.label)
      else if (reviewer) parts.push(reviewer.label)
      if (item.reviewCycles > 0) parts.push('第 ' + item.reviewCycles + ' 轮')
      if ((item.runIds ?? []).length > 0) {
        const lastRun = (item.runIds ?? []).map(id => runsById?.get?.(id)).filter(Boolean).slice(-1)[0]
        if (lastRun) parts.push('运行 ' + (RUN_STATE[lastRun.state]?.label ?? lastRun.state))
      }
      return parts.join(' · ')
    }

    function v3ActivityForObjective(activity, objectiveId, items, objectiveTitle = '') {
      const ids = new Set(items.map(item => item.id))
      const timeline = Array.isArray(activity?.timeline) ? activity.timeline : []
      return timeline.filter(event => ids.has(event.workItemId)
        || event.objectiveId === objectiveId
        || (event.type === 'objective.created' && objectiveTitle && event.summary === objectiveTitle))
        .slice(-12)
    }

    function v3BuildTree(items, parentId = null) {
      return items.filter(item => (item.parentId ?? null) === parentId)
        .map(item => ({ item, children: v3BuildTree(items, item.id) }))
    }

    function exceptionSummary(exception, workItemsById, runsById) {
      const run = exception.runId ? runsById.get(exception.runId) : null
      if (exception.kind === 'blocked') return exception.reason
      if (exception.kind === 'retry_exhausted' || exception.kind === 'not_retryable') {
        return run?.error?.message ?? EXCEPTION_KIND[exception.kind]?.hint ?? exception.reason
      }
      if (exception.kind === 'review_run_failed') {
        if (exception.reason === 'run_cancelled') return '评审运行被取消，等待重新评审或取消工作项'
        return run?.error?.message ?? EXCEPTION_KIND.review_run_failed.hint
      }
      if (exception.kind === 'budget') return exception.reason
      if (exception.kind === 'dependency_cancelled') {
        const item = workItemsById.get(exception.workItemId)
        const cancelled = (item?.dependencies ?? [])
          .map(id => workItemsById.get(id))
          .filter(dependency => dependency && (dependency.state === 'cancelled' || dependency.state === 'superseded'))
          .map(dependency => dependency.title)
        if (cancelled.length > 0) return '前置项：' + cancelled.join(' · ')
      }
      return EXCEPTION_KIND[exception.kind]?.hint ?? exception.reason
    }

    function friendlyFailure(error, fallback) {
      const message = typeof error?.message === 'string' ? error.message.trim() : ''
      if (!message || error instanceof TypeError) return fallback
      return message
    }

    function uniqueRoles(seats) {
      const roles = new Set()
      for (const seat of seats) {
        for (const role of seat.roles ?? []) roles.add(role)
      }
      return [...roles].sort()
    }

    function roleOptions(project, seats, { executionOnly = false } = {}) {
      const catalog = Array.isArray(project?.roleCatalog) ? project.roleCatalog : []
      if (catalog.length === 0) return uniqueRoles(seats)
      const roles = catalog.filter(role => !executionOnly || (Array.isArray(role.capabilities) && role.capabilities.includes('execute')))
      return [...new Set(roles.map(role => role?.id).filter(role => typeof role === 'string' && role.length > 0))].sort()
    }

    function roleCapabilityMap(project) {
      const map = new Map()
      const catalog = Array.isArray(project?.roleCatalog) ? project.roleCatalog : []
      for (const role of catalog) {
        map.set(role.id, new Set(Array.isArray(role.capabilities) ? role.capabilities : []))
      }
      return map
    }

    function seatCapabilities(seat, capabilityMap) {
      const capabilities = new Set()
      for (const role of seat.roles ?? []) {
        for (const capability of capabilityMap.get(role) ?? []) capabilities.add(capability)
      }
      return capabilities
    }

    function apiUrl(path) {
      const page = new URL('./', window.location.href)
      const base = new URL('session-matrix-next/api', page).href.replace(/\/$/, '')
      return base + path
    }

    async function request(path, init = {}, options = {}) {
      const headers = { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers || {}) }
      let targetPath = path
      if (!options?.skipProject && activeProjectId && path.startsWith('/core/') && !/[?&]projectId=/.test(path)) {
        targetPath += (path.includes('?') ? '&' : '?') + 'projectId=' + encodeURIComponent(activeProjectId)
      }
      const response = await fetch(apiUrl(targetPath), { credentials: 'same-origin', ...init, headers })
      let body = null
      try { body = await response.json() } catch {}
      if (!response.ok || !body?.ok) {
        const error = new Error(body?.error?.message ?? '请求失败（' + response.status + '）')
        error.code = body?.error?.code
        throw error
      }
      return body.data
    }

    const QUICK_CREATE_STORE_CLEANUP_MS = 5000
    const QUICK_CREATE_TITLE_MAX = 160
    const QUICK_CREATE_BRIEF_MAX = 4000
    const QUICK_CREATE_ACCEPTANCE_MAX = 500
    const smnQuickCreateStores = new Map()

    function quickCreateDraftSeed(value) {
      const text = String(value ?? '').trim()
      if (text.length === 0) return { title: '', brief: '' }
      const lines = text.split(/\r?\n/)
      const firstIndex = lines.findIndex(line => line.trim().length > 0)
      const firstLine = (lines[firstIndex] ?? '').trim()
      const rest = lines.slice(firstIndex + 1).join('\n').trim()
      if (firstLine.length > QUICK_CREATE_TITLE_MAX) {
        const overflow = firstLine.slice(QUICK_CREATE_TITLE_MAX).trim()
        return {
          title: firstLine.slice(0, QUICK_CREATE_TITLE_MAX).trim(),
          brief: [overflow, rest].filter(part => part.length > 0).join('\n').slice(0, QUICK_CREATE_BRIEF_MAX),
        }
      }
      return { title: firstLine, brief: rest.slice(0, QUICK_CREATE_BRIEF_MAX) }
    }

    function quickCreateStoreFor(sessionId) {
      let store = smnQuickCreateStores.get(sessionId)
      if (store === undefined) {
        store = createQuickCreateStore(sessionId)
        smnQuickCreateStores.set(sessionId, store)
      }
      return store
    }

    function createQuickCreateStore(sessionId) {
      let state = {
        open: false,
        seedKey: 0,
        seed: { title: '', brief: '' },
        bindingLoaded: false,
        bindingLoading: false,
        bound: false,
        bindingError: '',
        projectId: '',
        projectName: '',
        revision: null,
        schedule: 'running',
        projectLoaded: false,
        projectLoading: false,
        projectError: '',
        objectives: [],
        roles: [],
        gates: { executionRisks: [], completionRisks: [] },
        creating: false,
        createError: '',
        createNotice: '',
      }
      const listeners = new Set()
      let cleanupTimer = null

      function get() {
        return state
      }

      function publish(patch) {
        state = { ...state, ...patch }
        for (const listener of [...listeners]) {
          try {
            listener()
          } catch {
            // A broken view must not stop the other composer entry.
          }
        }
      }

      function subscribe(listener) {
        if (cleanupTimer !== null) {
          clearTimeout(cleanupTimer)
          cleanupTimer = null
        }
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0 && cleanupTimer === null) {
            cleanupTimer = setTimeout(() => {
              cleanupTimer = null
              if (listeners.size === 0 && smnQuickCreateStores.get(sessionId) === store) {
                smnQuickCreateStores.delete(sessionId)
              }
            }, QUICK_CREATE_STORE_CLEANUP_MS)
          }
        }
      }

      async function ensureBinding() {
        if (state.bindingLoaded || state.bindingLoading) return
        publish({ bindingLoading: true, bindingError: '' })
        try {
          const data = await request(
            '/core/session-work?sessionId=' + encodeURIComponent(sessionId),
            {},
            { skipProject: true },
          )
          const bound = data?.bound === true
          const next = {
            bindingLoading: false,
            bindingLoaded: true,
            bound,
            bindingError: '',
            revision: data?.revision ?? null,
          }
          if (bound) {
            next.projectId = data?.project?.id ?? ''
            next.projectName = data?.project?.name ?? ''
            next.schedule = data?.schedule?.state === 'paused' ? 'paused' : 'running'
          } else {
            next.projectId = ''
            next.projectName = ''
            next.schedule = 'running'
            next.projectLoaded = false
            next.projectLoading = false
            next.projectError = ''
          }
          publish(next)
          if (state.open && state.bound) await loadProjectData()
        } catch (failed) {
          publish({
            bindingLoading: false,
            bindingLoaded: true,
            bound: false,
            bindingError: friendlyFailure(failed, '无法读取当前会话的项目绑定。'),
          })
        }
      }

      async function loadProjectData() {
        if (!state.bound || state.projectId.length === 0 || state.projectLoading) return false
        publish({ projectLoading: true, projectError: '' })
        try {
          const data = await request(
            '/core/bootstrap?view=workbench&itemLimit=1&projectId=' + encodeURIComponent(state.projectId),
            {},
            { skipProject: true },
          )
          const snapshot = data?.snapshot ?? {}
          const project = snapshot.project ?? data?.project ?? {}
          const objectives = Object.values(snapshot.objectives ?? {})
            .filter(objective => objective !== null && typeof objective.id === 'string')
            .sort((left, right) => (
              String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? ''))
              || String(left.id ?? '').localeCompare(String(right.id ?? ''))
            ))
            .map(objective => ({
              id: objective.id,
              title: String(objective.title ?? ''),
              risk: objective.risk ?? 'medium',
            }))
          const roleCatalog = Array.isArray(project.roleCatalog) ? project.roleCatalog : []
          const roles = roleCatalog
            .filter(role => Array.isArray(role.capabilities) && role.capabilities.includes('execute'))
            .map(role => role.id)
            .filter(roleId => typeof roleId === 'string' && roleId.length > 0)
          const gates = snapshot.policy?.gates ?? {}
          publish({
            projectLoading: false,
            projectLoaded: true,
            projectError: '',
            revision: data?.revision ?? state.revision,
            projectName: project.name ?? state.projectName,
            schedule: project.schedule === 'paused' ? 'paused' : 'running',
            objectives,
            roles,
            gates: {
              executionRisks: Array.isArray(gates.executionRisks) ? gates.executionRisks : [],
              completionRisks: Array.isArray(gates.completionRisks) ? gates.completionRisks : [],
            },
          })
          return true
        } catch (failed) {
          publish({
            projectLoading: false,
            projectError: friendlyFailure(failed, '无法读取项目目标与角色。'),
          })
          return false
        }
      }

      function toggle(draftText) {
        if (state.open) {
          close()
          return
        }
        publish({
          open: true,
          seedKey: state.seedKey + 1,
          seed: quickCreateDraftSeed(draftText),
          createError: '',
          createNotice: '',
          projectError: '',
        })
        if (!state.bindingLoaded) {
          void ensureBinding()
        } else if (state.bound) {
          void loadProjectData()
        }
      }

      function close() {
        publish({ open: false, createError: '', createNotice: '' })
      }

      async function create(fields) {
        if (state.creating) return { ok: false }
        if (!state.bound || state.projectId.length === 0) {
          publish({ createError: '当前会话尚未绑定到项目。', createNotice: '' })
          return { ok: false }
        }
        publish({ creating: true, createError: '', createNotice: '' })
        const operationId = newOperationId('workItem.create')
        let revision = state.revision
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            const result = await request(
              '/core/commands?projectId=' + encodeURIComponent(state.projectId),
              {
                method: 'POST',
                body: JSON.stringify({
                  type: 'workItem.create',
                  operationId,
                  expectedRevision: revision,
                  payload: {
                    objectiveId: fields.objectiveId,
                    title: fields.title,
                    brief: fields.brief ?? '',
                    acceptanceCriteria: [fields.acceptance],
                    requiredRole: fields.requiredRole || null,
                    requiredCapabilities: [],
                    phase: null,
                    taskType: null,
                    paths: [],
                    actions: [],
                    dependencies: [],
                    risk: 'medium',
                    requiresApproval: false,
                  },
                }),
              },
              { skipProject: true },
            )
            const itemId = typeof result?.data?.workItemId === 'string' ? result.data.workItemId : ''
            const autoPaused = result?.data?.autoPaused === true
            const pausedNotice = autoPaused
              ? '任务已创建；项目因预算达到上限已自动暂停。'
              : state.schedule === 'paused'
                ? '任务已创建；项目自动推进当前已暂停，任务会等待恢复。'
                : '任务已创建，可在目标页查看。'
            publish({
              creating: false,
              revision: result?.revision ?? revision,
              projectLoaded: true,
              projectLoading: false,
              projectError: '',
              createError: '',
              createNotice: pausedNotice,
              schedule: autoPaused ? 'paused' : state.schedule,
            })
            return { ok: true, workItemId: itemId, autoPaused }
          } catch (failed) {
            if (failed?.code === 'stale_revision' && attempt < 2) {
              try {
                const fresh = await request(
                  '/core/bootstrap?view=workbench&itemLimit=1&projectId=' + encodeURIComponent(state.projectId),
                  {},
                  { skipProject: true },
                )
                if (!Number.isSafeInteger(fresh?.revision)) throw new Error('最新项目版本无效。')
                revision = fresh.revision
                publish({ revision })
                continue
              } catch (refreshError) {
                publish({
                  creating: false,
                  createError: friendlyFailure(refreshError, '读取项目最新状态失败，请稍后重试。'),
                })
                return { ok: false }
              }
            }
            publish({ creating: false, createError: friendlyFailure(failed, '创建任务失败，请稍后重试。') })
            return { ok: false }
          }
        }
        publish({ creating: false, createError: '创建任务失败：项目版本持续变化，请稍后重试。' })
        return { ok: false }
      }

      const store = { get, subscribe, ensureBinding, loadProjectData, toggle, close, create }
      return store
    }

    function useSmnQuickCreate(sessionId) {
      const store = quickCreateStoreFor(sessionId)
      const [state, setState] = useState(() => store.get())
      useEffect(() => {
        setState(store.get())
        return store.subscribe(() => setState(store.get()))
      }, [store])
      return [state, store]
    }

    function Icon({ size = 18 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 3.5, y: 3.5, width: 6.5, height: 6.5, rx: 1.4 }),
      h('rect', { x: 14, y: 3.5, width: 6.5, height: 6.5, rx: 1.4 }),
      h('rect', { x: 3.5, y: 14, width: 6.5, height: 6.5, rx: 1.4 }),
      h('path', { d: 'M14 17.2h4.2M16.1 14.2v6' }))
    }

    const CSS = `
      .smn-root { --smn-ease: cubic-bezier(0.22, 1, 0.36, 1); --smn-duration-fast: 150ms; --smn-duration-med: 200ms; --smn-duration-tab: 220ms; --smn-duration-sheet: 240ms; --smn-duration-enter: 240ms; --smn-press-scale: 0.98; --smn-stagger: 30ms; box-sizing: border-box; width: 100%; max-width: none; margin: 0 auto; padding: 24px 32px 48px; color: var(--dsw-alias-label-primary); font-family: inherit; background: var(--dsw-alias-bg-base); }
      .smn-root:not(.smn-session) { height: 100%; overflow-y: auto; overflow-x: hidden; }
      .smn-root *, .smn-root *::before, .smn-root *::after { box-sizing: border-box; }
      .smn-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .smn-head-copy { min-width: 0; flex: 1 1 420px; }
      .smn-eyebrow { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin: 0 0 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; letter-spacing: 0; text-transform: none; }
      .smn-eyebrow-version { font-variant-numeric: tabular-nums; }
      .smn-title { margin: 0; font-size: 24px; font-weight: 600; line-height: 1.25; letter-spacing: 0; }
      .smn-sub { max-width: 720px; margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .smn-project-switch { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
      .smn-project-select { width: auto; max-width: 240px; min-height: 32px; padding: 6px 28px 6px 8px; font-size: 12px; font-weight: 500; }
      .smn-project-create { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; margin-top: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }
      .smn-project-field { display: flex; flex-direction: column; gap: 4px; min-width: 140px; flex: 1 1 180px; }
      .smn-project-field-label { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-project-create-actions { display: flex; align-items: center; gap: 8px; }
      .smn-project-error { margin: 4px 0 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 1.45; }
      .smn-project-create .smn-project-error { flex: 1 1 100%; margin: 0; }
      .smn-project-manage { flex-direction: column; align-items: stretch; }
      .smn-project-manage-form { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
      .smn-project-manage-delete { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-project-manage-hint { flex: 1 1 220px; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; }
      .smn-project-manage-warn { color: var(--dsw-alias-state-error-primary); }
      .smn-project-manage-actions { display: flex; align-items: center; gap: 8px; }
      .smn-project-create .smn-project-manage-actions { margin-left: auto; }
      .smn-version { display: inline-flex; align-items: center; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .smn-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 36px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; font-weight: 500; line-height: 1.2; white-space: nowrap; cursor: pointer; transition: background-color var(--smn-duration-fast) var(--smn-ease), border-color var(--smn-duration-fast) var(--smn-ease), color var(--smn-duration-fast) var(--smn-ease), transform var(--smn-duration-fast) var(--smn-ease); }
      .smn-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
      .smn-btn:active:not(:disabled) { transform: scale(var(--smn-press-scale)); }
      .smn-btn:disabled { opacity: .45; cursor: not-allowed; }
      .smn-btn.primary { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 58%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, var(--dsw-alias-bg-layer-1)); }
      .smn-btn.primary:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, var(--dsw-alias-bg-layer-2)); }
      .smn-btn.quiet { border-color: transparent; background: transparent; color: var(--dsw-alias-label-secondary); }
      .smn-btn.quiet:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, transparent); color: var(--dsw-alias-label-primary); }
      .smn-btn:focus-visible, .smn-input:focus-visible, .smn-select:focus-visible, .smn-status:focus-visible, .smn-tab:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-tabs { position: relative; display: grid; grid-template-columns: repeat(var(--smn-tab-count, 3), minmax(0, 1fr)); width: min(100%, 380px); margin-top: 16px; padding: 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-tab-indicator { position: absolute; z-index: 0; top: 4px; bottom: 4px; left: 4px; width: calc((100% - 8px) / var(--smn-tab-count, 3)); border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); transition: transform var(--smn-duration-tab) var(--smn-ease); will-change: transform; }
      .smn-tab { position: relative; z-index: 1; min-height: 36px; padding: 8px 12px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; font-weight: 500; line-height: 1.2; cursor: pointer; transition: color var(--smn-duration-fast) var(--smn-ease); }
      .smn-tab:hover:not([aria-selected="true"]) { color: var(--dsw-alias-label-primary); }
      .smn-tab[aria-selected="true"] { color: var(--dsw-alias-label-primary); }
      .smn-update { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 16px; padding: 12px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.5; }
      .smn-update.quiet { align-items: center; margin-top: 12px; padding: 8px 12px 8px 16px; }
      .smn-update.quiet .smn-update-copy { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
      .smn-update.quiet .smn-update-note { margin-top: 0; }
      .smn-update-copy { flex: 1 1 300px; min-width: 0; }
      .smn-update-title { font-weight: 600; }
      .smn-update-note { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }
      .smn-update-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-update.attention { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 58%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, var(--dsw-alias-bg-layer-1)); }
      .smn-update.attention .smn-btn.upgrade { border-color: var(--dsw-alias-state-warn-primary); background: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-bg-base); }
      .smn-update.attention .smn-btn.upgrade:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 86%, var(--dsw-alias-bg-base)); }
      .smn-update.error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 58%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, transparent); }
      .smn-notice, .smn-error { margin-top: 12px; padding: 8px 12px; border-radius: 8px; font-size: 12px; line-height: 1.45; }
      .smn-notice { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-border-l1)); color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, transparent); }
      .smn-error { border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l1)); color: var(--dsw-alias-state-error-primary); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
      .smn-card, .smn-goal { margin-top: 16px; padding: 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
      .smn-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-card-title { margin: 0; font-size: 15px; line-height: 1.4; font-weight: 600; }
      .smn-muted { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-goal-form { display: flex; align-items: stretch; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
      .smn-goal-form .smn-input { flex: 1 1 210px; min-width: 0; }
      .smn-goal-form .smn-input.note { flex: 1 1 260px; }
      .smn-input, .smn-select { width: 100%; min-height: 36px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.35; }
      .smn-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: .85; }
      .smn-input:disabled, .smn-select:disabled { opacity: .55; cursor: not-allowed; }
      .smn-goal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .smn-goal-copy { min-width: 0; }
      .smn-goal-title { margin: 0; font-size: 15px; line-height: 1.4; font-weight: 600; overflow-wrap: anywhere; }
      .smn-goal-note { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-goal-progress { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .smn-progress { height: 4px; margin-top: 12px; overflow: hidden; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); }
      .smn-progress > span { display: block; width: 100%; height: 100%; border-radius: inherit; background: var(--dsw-alias-state-success-primary); transform-origin: left center; transition: transform var(--smn-duration-med) var(--smn-ease); }
      .smn-task-list, .smn-wb-items, .smn-wb-list { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-task { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-task-title { min-width: 0; flex: 1 1 auto; font-size: 13px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-task-title.done { color: var(--dsw-alias-label-secondary); text-decoration: line-through; }
      .smn-status { flex: none; min-width: 64px; padding: 4px 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 1.2; cursor: pointer; transition: background-color var(--smn-duration-fast) var(--smn-ease); }
      .smn-status:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
      .smn-status:disabled { opacity: .5; cursor: not-allowed; }
      .smn-status.doing { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l2)); color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
      .smn-status.done { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 55%, var(--dsw-alias-border-l2)); color: var(--dsw-alias-state-success-primary); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 7%, transparent); }
      .smn-task-form { display: flex; gap: 8px; margin-top: 12px; }
      .smn-task-form .smn-input { flex: 1 1 auto; min-width: 0; min-height: 36px; padding: 8px 12px; font-size: 12px; }
      .smn-task-form .smn-btn { min-height: 36px; flex: none; font-size: 12px; }
      .smn-empty { margin: 16px 0 0; padding: 16px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-empty-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
      .smn-loading { margin-top: 16px; color: var(--dsw-alias-label-secondary); font-size: 13px; }
      .smn-wb { margin-top: 16px; }
      .smn-wb-body { animation: smn-wb-enter var(--smn-duration-enter) var(--smn-ease) both; }
      .smn-wb-overview { padding: 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
      .smn-wb-overview-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .smn-wb-overview-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-wb-kicker { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
      .smn-wb-project-name { margin: 4px 0 0; font-size: 20px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
      .smn-wb-project-meta { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-wb-flow { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-wb-flow-cap { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
      .smn-wb-flow-title { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
      .smn-wb-flow-total { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
      .smn-wb-flow-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 16px 12px; }
      .smn-wb-flow-step { min-width: 0; }
      .smn-wb-flow-label { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-wb-flow-count { display: block; margin-top: 4px; font-size: 22px; font-weight: 600; line-height: 1.1; font-variant-numeric: tabular-nums; }
      .smn-wb-flow-step[data-empty="true"] .smn-wb-flow-count { color: var(--dsw-alias-label-secondary); opacity: .55; }
      .smn-wb-grid { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(300px, 1fr); gap: 16px; align-items: start; margin-top: 16px; }
      .smn-wb-main, .smn-wb-side { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
      .smn-wb-panel { padding: 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
      .smn-wb-panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-wb-panel-title { margin: 0; font-size: 15px; line-height: 1.4; font-weight: 600; }
      .smn-wb-panel-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .smn-wb-objective-form { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) auto; gap: 8px; margin-top: 12px; }
      .smn-wb-item-form { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1.5fr) minmax(120px, .7fr) auto; gap: 8px; margin-top: 12px; }
      .smn-wb-item-form .smn-input, .smn-wb-item-form .smn-select { min-height: 36px; padding: 8px 12px; font-size: 12px; }
      .smn-wb-objective-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .smn-wb-objective-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
      .smn-wb-objective-brief { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-wb-objective-progress { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .smn-wb-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-wb-item-main { flex: 1 1 280px; min-width: 0; }
      .smn-wb-item-titlewrap { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
      .smn-wb-item-title { min-width: 0; font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-wb-item-title.smn-link { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .smn-wb-item-title.smn-link:hover { text-decoration: underline; }
      .smn-wb-item-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 12px; margin: 4px 0 0 16px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-wb-item-acceptance { min-width: 0; max-width: 480px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .smn-wb-item-side { display: flex; align-items: center; gap: 8px; flex: 0 0 auto; flex-wrap: wrap; }
      .smn-wb-hint { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-select-compact { flex: 0 1 160px; width: auto; max-width: 160px; min-height: 32px; padding: 6px 28px 6px 8px; font-size: 12px; }
      .smn-wb-empty { margin-top: 12px; padding: 16px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-wb-empty-line { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-wb-more { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 12px; padding: 12px 16px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-wb-more-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; white-space: nowrap; }
      .smn-wb-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
      .smn-wb-item-titlewrap .smn-wb-dot { margin-top: 5px; }
      .smn-wb-run > .smn-wb-dot { margin-top: 5px; }
      .smn-wb-dot.tone-neutral { background: var(--dsw-alias-label-secondary); }
      .smn-wb-dot.tone-brand { background: var(--dsw-alias-brand-primary); }
      .smn-wb-dot.tone-success { background: var(--dsw-alias-state-success-primary); }
      .smn-wb-dot.tone-warn { background: var(--dsw-alias-state-warn-primary); }
      .smn-wb-dot.tone-error { background: var(--dsw-alias-state-error-primary); }
      .smn-wb-list-row, .smn-wb-run { padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-wb-list-title { font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-wb-list-meta { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-wb-stack-form { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
      .smn-wb-role-form { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
      .smn-wb-actions { display: flex; gap: 8px; margin-top: 12px; }
      .smn-wb-run { display: flex; align-items: flex-start; gap: 8px; }
      .smn-wb-run-main { flex: 1 1 auto; min-width: 0; }
      .smn-wb-run-title { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-wb-run-meta { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-wb-inbox { margin-top: 16px; padding: 20px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l1)); border-radius: 16px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 4%, var(--dsw-alias-bg-layer-1)); }
      .smn-wb-inbox.empty { border-color: var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); }
      .smn-wb-inbox-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-wb-inbox-title { margin: 0; font-size: 15px; line-height: 1.4; font-weight: 600; }
      .smn-wb-inbox-count { color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .smn-wb-inbox-list { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-wb-inbox-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); animation: smn-inbox-item-in var(--smn-duration-med) var(--smn-ease) both; animation-delay: calc(var(--smn-stagger) * var(--smn-item-index, 0)); }
      .smn-wb-inbox-main { flex: 1 1 320px; min-width: 0; }
      .smn-wb-inbox-titlewrap { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
      .smn-wb-inbox-titlewrap .smn-wb-dot { margin-top: 5px; }
      .smn-wb-inbox-label { min-width: 0; font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-wb-inbox-meta { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .smn-wb-inbox-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-wb-inbox-empty { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-glyph { flex: none; width: 16px; height: 16px; color: var(--dsw-alias-label-secondary); }
      .smn-settings-wrap { margin-top: 16px; }
      .smn-settings-segments { display: none; }
      .smn-settings { display: grid; grid-template-columns: 188px minmax(0, 1fr); gap: 24px; align-items: start; }
      .smn-settings-nav { position: sticky; top: 16px; min-width: 0; }
      .smn-settings-nav-title { margin: 0; padding: 0 8px; font-size: 15px; line-height: 1.4; font-weight: 600; }
      .smn-settings-nav-sub { margin: 2px 8px 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-settings-nav-list { display: flex; flex-direction: column; gap: 2px; }
      .smn-settings-nav-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; min-height: 40px; padding: 8px 10px; border: 0; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 1.4; text-align: left; cursor: pointer; transition: background-color var(--smn-duration-fast) var(--smn-ease), color var(--smn-duration-fast) var(--smn-ease); }
      .smn-settings-nav-item:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .smn-settings-nav-item[aria-current="page"] { background: color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); color: var(--dsw-alias-label-primary); box-shadow: inset 2px 0 0 var(--dsw-alias-brand-primary); }
      .smn-settings-nav-item[aria-current="page"] .smn-glyph { color: var(--dsw-alias-brand-primary); }
      .smn-settings-nav-item:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-settings-nav-label { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .smn-settings-nav-meta { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-settings-nav-note { margin: 16px 8px 0; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-settings-main { min-width: 0; }
      .smn-settings-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 12px; }
      .smn-settings-heading { margin: 0; font-size: 20px; line-height: 1.3; font-weight: 600; }
      .smn-settings-desc { max-width: 760px; margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.55; }
      .smn-settings-badge { flex: none; display: inline-flex; align-items: center; padding: 2px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-settings-view { min-width: 0; }
      .smn-settings-view[hidden] { display: none; }
      .smn-settings-view > .smn-wb-panel:first-child { margin-top: 0; }
      .smn-policy { margin-top: 16px; }
      .smn-policy-copy { min-width: 0; }
      .smn-policy-head-side { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-policy-state { display: inline-flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-policy-state-enter { animation: smn-policy-state-in var(--smn-duration-med) var(--smn-ease) both; }
      .smn-policy-form { display: flex; flex-direction: column; gap: 16px; margin-top: 16px; }
      .smn-policy-stack { display: flex; flex-direction: column; }
      .smn-policy-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; padding: 16px 0; border-top: 1px solid var(--dsw-alias-border-l1); align-items: start; }
      .smn-policy-row:first-child { padding-top: 0; border-top: 0; }
      .smn-policy-row:last-child { padding-bottom: 0; }
      .smn-policy-row-single { grid-template-columns: minmax(0, 1fr); }
      .smn-policy-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; align-items: start; }
      .smn-policy-group { min-width: 0; margin: 0; padding: 0; border: 0; }
      .smn-policy-legend { margin: 0; padding: 0; color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; line-height: 1.4; }
      .smn-policy-hint { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-policy-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-top: 12px; }
      .smn-policy-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .smn-policy-label { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-policy-input-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .smn-policy-input { min-height: 36px; padding: 8px 12px; font-size: 12px; font-variant-numeric: tabular-nums; }
      .smn-policy-unit { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-policy-gate-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; margin-top: 12px; }
      .smn-policy-gate-label { flex: 0 0 48px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-policy-checks { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; }
      .smn-policy-session-checks { margin-top: 12px; }
      .smn-policy-note { margin-top: 12px; }
      .smn-policy-check { display: inline-flex; align-items: center; gap: 8px; min-height: 32px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.4; cursor: pointer; }
      .smn-policy-check input { width: 16px; height: 16px; margin: 0; accent-color: var(--dsw-alias-brand-primary); }
      .smn-policy-check input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-policy-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-role-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
      .smn-role-catalog { margin-top: 16px; }
      .smn-role-row { display: flex; flex-direction: column; gap: 12px; min-width: 0; padding: 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); }
      .smn-role-row-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; min-width: 0; }
      .smn-role-row-name { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
      .smn-role-row-name strong { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; line-height: 1.4; }
      .smn-role-row-fields { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
      .smn-role-usage { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-role-usage-empty { color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary)); }
      .smn-role-actions-buttons { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
      .smn-policy-save-hint { flex: 1 1 320px; margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-budget { margin-top: 16px; }
      .smn-budget-alert { padding: 12px 16px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, var(--dsw-alias-border-l1)); border-radius: 12px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 5%, var(--dsw-alias-bg-layer-1)); }
      .smn-budget-alert-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; line-height: 1.5; }
      .smn-budget-alert-list { margin: 6px 0 0; padding: 0; list-style: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-budget-alert-list li + li { margin-top: 2px; }
      .smn-budget-usage { display: flex; flex-direction: column; gap: 16px; padding: 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); }
      .smn-budget-usage-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-budget-section-title { color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 600; line-height: 1.4; }
      .smn-budget-usage-note { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; font-variant-numeric: tabular-nums; }
      .smn-budget-subsection { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .smn-budget-subtitle { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; line-height: 1.4; }
      .smn-budget-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px; }
      .smn-budget-project-list { gap: 0; }
      .smn-budget-project-list .smn-budget-row:first-child { padding-top: 2px; border-top: 0; }
      .smn-budget-table { display: flex; flex-direction: column; min-width: 0; }
      .smn-budget-table-head, .smn-budget-seat-row { display: grid; grid-template-columns: minmax(0, 1.2fr) repeat(3, minmax(0, 1fr)); align-items: baseline; gap: 12px; }
      .smn-budget-table-head { padding: 8px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .smn-budget-table-head > span:not(:first-child) { text-align: right; }
      .smn-budget-seat-row { padding: 8px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; line-height: 1.5; }
      .smn-budget-seat-row:last-child { border-bottom: 0; }
      .smn-budget-seat-name { color: var(--dsw-alias-label-primary); font-weight: 500; overflow-wrap: anywhere; }
      .smn-budget-seat-cell { display: flex; align-items: baseline; justify-content: flex-end; gap: 6px; min-width: 0; text-align: right; }
      .smn-budget-cell-label { display: none; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .smn-budget-cell-value { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .smn-budget-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-budget-row > span:last-child { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .smn-budget-row strong { font-weight: 600; }
      .smn-constraint { margin-top: 16px; }
      .smn-constraint-drawer-form { position: fixed; z-index: 91; top: 0; right: 0; width: min(440px, 100%); height: 100%; margin: 0; padding: 0 16px 16px; overflow-y: auto; border-left: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); box-shadow: -10px 0 28px rgba(0, 0, 0, .2); }
      .smn-constraint-drawer-form .smn-v3-drawer-head { position: sticky; top: 0; z-index: 2; margin: 0 -16px; padding: 16px; background: var(--dsw-alias-bg-base); border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .smn-constraint-drawer-form .smn-policy-fields { margin-top: 0; }
      .smn-constraint-drawer-form .smn-policy-actions { margin-top: 4px; }
      .smn-constraint-drawer-form[hidden] { display: none; }
      .smn-constraint-list { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-constraint-item { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-constraint-main { flex: 1 1 320px; min-width: 0; }
      .smn-constraint-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-constraint-title { font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-constraint-type, .smn-constraint-badge { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-constraint-badge { padding: 1px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; }
      .smn-constraint-meta { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-constraint-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-constraint-checks { display: flex; align-items: center; gap: 8px 16px; flex-wrap: wrap; }
      .smn-constraint-preview { margin-top: 12px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); }
      .smn-constraint-preview-title { color: var(--dsw-alias-label-primary); font-size: 12px; font-weight: 600; line-height: 1.5; }
      .smn-constraint-preview .smn-constraint-meta { margin-top: 3px; }
      .smn-constraint-preview-doc { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-constraint-file-row { display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; margin-top: 10px; padding: 8px 10px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-size: 12px; line-height: 1.5; }
      .smn-constraint-file-path { color: var(--dsw-alias-label-primary); font-weight: 500; white-space: nowrap; }
      .smn-constraint-file-state { min-width: 0; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .smn-constraint-file-state[data-tone="ok"] { color: var(--dsw-alias-state-success-primary); }
      .smn-constraint-file-state[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
      .smn-constraint-file-state[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
      .smn-constraint-raw-form { position: fixed; z-index: 91; top: 0; right: 0; width: min(620px, 100%); height: 100%; margin: 0; padding: 0 16px 16px; overflow-y: auto; border-left: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); box-shadow: -10px 0 28px rgba(0, 0, 0, .2); }
      .smn-constraint-raw-form .smn-v3-drawer-head { position: sticky; top: 0; z-index: 2; margin: 0 -16px; padding: 16px; background: var(--dsw-alias-bg-base); border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .smn-constraint-raw-form .smn-policy-fields { grid-template-columns: minmax(0, 1fr); margin-top: 0; }
      .smn-constraint-raw-form .smn-policy-actions { margin-top: 4px; }
      .smn-constraint-raw-form[hidden] { display: none; }
      .smn-constraint-raw-text { width: 100%; min-height: 320px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.55; resize: vertical; tab-size: 2; }
      .smn-constraint-raw-text:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-constraint-raw-text:disabled { opacity: .55; cursor: not-allowed; }
      .smn-mobile-nav { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px; margin-top: 16px; padding: 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-mobile-nav-btn { min-height: 44px; padding: 8px 4px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; font-weight: 500; line-height: 1.3; cursor: pointer; transition: background-color var(--smn-duration-fast) var(--smn-ease), border-color var(--smn-duration-fast) var(--smn-ease), color var(--smn-duration-fast) var(--smn-ease); }
      .smn-mobile-nav-btn:hover:not([aria-pressed="true"]) { color: var(--dsw-alias-label-primary); }
      .smn-mobile-nav-btn[aria-pressed="true"] { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      .smn-mobile-nav-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-mobile-view { display: flex; flex-direction: column; gap: 16px; margin-top: 16px; min-width: 0; }
      .smn-mobile-view > * { margin-top: 0; }
      .smn-mobile-list { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-mobile-row-item + .smn-mobile-row-item { border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-mobile-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; min-height: 56px; padding: 12px 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .smn-mobile-row:active { background: var(--dsw-alias-bg-layer-2); }
      .smn-mobile-row:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 8px; }
      .smn-mobile-row-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 4px; }
      .smn-mobile-row-title { display: flex; align-items: flex-start; gap: 8px; font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-mobile-row-title .smn-wb-dot { margin-top: 5px; }
      .smn-mobile-row-meta { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-mobile-row-hint { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-mobile-empty { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
      .smn-mobile-empty-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13px; font-weight: 500; line-height: 1.45; }
      .smn-mobile-empty-copy { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-mobile-fold { margin-top: 12px; }
      .smn-mobile-fold-summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; padding: 8px 0; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; line-height: 1.4; list-style: none; cursor: pointer; }
      .smn-mobile-fold-summary::-webkit-details-marker { display: none; }
      .smn-mobile-fold-summary::after { content: '展开'; font-weight: 400; white-space: nowrap; }
      .smn-mobile-fold[open] > .smn-mobile-fold-summary::after { content: '收起'; }
      .smn-mobile-fold-summary:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 8px; }
      .smn-mobile-fold-body { padding-bottom: 4px; }
      .smn-mobile-fold-inline { margin-top: 8px; }
      .smn-mobile-fold-inline .smn-mobile-fold-summary { padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-mobile-fold-inline .smn-wb-flow { margin-top: 8px; padding-top: 0; border-top: 0; }
      .smn-mobile-fold-panel { padding: 0 16px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-mobile-fold-panel > .smn-mobile-fold-summary { padding: 12px 0; }
      .smn-mobile-fold-panel .smn-mobile-list { margin-top: 0; }
      .smn-sheet-backdrop { position: fixed; inset: 0; z-index: 80; display: flex; align-items: flex-end; justify-content: center; background: rgba(0, 0, 0, 0.42); animation: smn-sheet-fade var(--smn-duration-med) var(--smn-ease) both; }
      .smn-sheet { width: 100%; max-width: 480px; max-height: 88vh; overflow-y: auto; padding: 0 16px calc(16px + env(safe-area-inset-bottom)); border: 1px solid var(--dsw-alias-border-l1); border-bottom: 0; border-radius: 16px 16px 0 0; background: var(--dsw-alias-bg-layer-1); box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.12); animation: smn-sheet-in var(--smn-duration-sheet) var(--smn-ease) both; }
      .smn-sheet-grab { width: 40px; height: 4px; margin: 8px auto 0; border-radius: 999px; background: var(--dsw-alias-border-l2); }
      .smn-sheet-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 8px 0 4px; }
      .smn-sheet-heading { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
      .smn-sheet-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
      .smn-sheet-state { display: inline-flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-sheet-close { flex: none; }
      .smn-sheet-body { margin-top: 8px; }
      .smn-sheet-row { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 8px; padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1); font-size: 12px; line-height: 1.5; }
      .smn-sheet-row:first-child { border-top: 0; }
      .smn-sheet-label { color: var(--dsw-alias-label-secondary); }
      .smn-sheet-value { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
      .smn-sheet-note { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-sheet-decision { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-sheet-decision-title { margin: 0 0 4px; font-size: 13px; font-weight: 600; line-height: 1.4; }
      .smn-sheet-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
      .smn-wb-inbox-confirm { flex: 1 1 100%; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 4px; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); }
      .smn-wb-inbox-confirm .smn-wb-hint { flex: 1 1 180px; }
      .smn-wb-item:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 8px; }
      .smn-wb-item { scroll-margin-top: 16px; }
      .smn-root.smn-session { max-width: 1040px; margin: 0 auto; padding: 24px 24px 40px; background: transparent; }
      .smn-session-card { padding: 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
      .smn-session-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .smn-session-head-copy { min-width: 0; flex: 1 1 260px; }
      .smn-session-title { margin: 4px 0 0; font-size: 20px; line-height: 1.3; font-weight: 600; letter-spacing: 0; overflow-wrap: anywhere; }
      .smn-session-meta { margin: 8px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }
      .smn-session-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
      .smn-session-pause { margin-top: 12px; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 50%, var(--dsw-alias-border-l1)); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 6%, transparent); color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-session-section { margin-top: 20px; }
      .smn-session-section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-session-section-title { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.4; }
      .smn-session-list { margin: 8px 0 0; padding: 0; list-style: none; }
      .smn-session-item { padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-session-item:first-child { border-top: 0; padding-top: 4px; }
      .smn-session-item-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
      .smn-session-item-title { min-width: 0; margin: 0; font-size: 14px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-session-item-state { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; }
      .smn-session-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px 16px; margin: 10px 0 0; }
      .smn-session-fact { min-width: 0; }
      .smn-session-fact dt { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-session-fact dd { margin: 2px 0 0; font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-session-report { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-session-report-label { display: block; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-session-report-summary { margin: 4px 0 0; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; white-space: pre-wrap; }
      .smn-session-item-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 8px; }
      .smn-session-join { margin-top: 16px; }
      .smn-session-join-title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.4; }
      .smn-session-join-copy { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-session-join-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
      .smn-session-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .smn-session-field-label { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-session-readonly { display: flex; align-items: center; min-height: 36px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.35; overflow-wrap: anywhere; }
      .smn-session-field-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-session-join-actions { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-session-join-note { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; flex: 1 1 180px; }
      .smn-session-loading { padding: 20px 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.5; }
      .smn-session-error { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .smn-diagnostics-page { margin-top: 0; }
      .smn-diag-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
      .smn-diag-tile { min-width: 0; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-diag-label { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-diag-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
      .smn-diag-dot.is-blue { background: var(--dsw-alias-state-business-primary); }
      .smn-diag-dot.is-green { background: var(--dsw-alias-state-success-primary); }
      .smn-diag-dot.is-violet { background: var(--dsw-alias-state-done-primary); }
      .smn-diag-dot.is-amber { background: var(--dsw-alias-state-warn-primary); }
      .smn-diag-dot.is-red { background: var(--dsw-alias-state-error-primary); }
      .smn-diag-value { margin: 4px 0 0; font-size: 20px; line-height: 1.25; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .smn-diag-help { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-diag-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 12px; align-items: start; }
      .smn-diag-card { min-width: 0; padding: 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-layer-1); }
      .smn-diag-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-diag-card-title { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 15px; line-height: 1.4; font-weight: 600; }
      .smn-diag-card-hint { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; white-space: nowrap; }
      .smn-diag-card-empty { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-diag-actions { margin-top: 4px; }
      .smn-diag-action { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-diag-action:first-child { padding-top: 8px; border-top: 0; }
      .smn-diag-action-copy { min-width: 0; flex: 1 1 auto; }
      .smn-diag-action-title { font-size: 13px; line-height: 1.45; font-weight: 500; }
      .smn-diag-action-desc { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-diag-action .smn-btn { flex: none; }
      .smn-diag-notify { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-diag-confirm { margin-top: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-base); }
      .smn-diag-confirm-copy { margin: 0; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.5; }
      .smn-diag-confirm-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
      .smn-diag-data-version { margin: 0 0 12px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-base); }
      .smn-diag-data-version-title { margin: 0; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.5; font-weight: 500; overflow-wrap: anywhere; }
      .smn-diag-policy { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-diag-timeline { margin-top: 12px; }
      .smn-diag-metrics { margin-top: 12px; }
      .smn-metrics-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px 16px; margin-top: 12px; }
      .smn-metrics-item { min-width: 0; padding-top: 10px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-metrics-label { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-metrics-value { margin: 3px 0 0; font-size: 13px; line-height: 1.4; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
      .smn-metrics-help { margin: 2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-diag-timeline .smn-diag-card-head > .smn-diagnostics-filter { flex: 1 1 300px; justify-content: flex-end; margin-top: 0; }
      .smn-diagnostic-sub { margin: 2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-diagnostics-filter { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
      .smn-diagnostics-filter .smn-session-field { flex: 1 1 220px; }
      .smn-diag-timeline .smn-diagnostics-filter .smn-session-field { flex: 1 1 200px; max-width: 360px; }
      .smn-diagnostics-filter .smn-select { max-width: 380px; }
      .smn-diagnostics-filter .smn-btn { flex: none; }
      .smn-diagnostics-error { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .smn-diagnostics-error-list { margin: 4px 0 0; padding: 0; list-style: none; }
      .smn-diagnostics-error-item { padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-diagnostics-error-item:first-child { border-top: 0; padding-top: 4px; }
      .smn-diagnostics-error-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.45; }
      .smn-diagnostics-error-source { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .smn-diagnostics-error-message { margin: 2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-diagnostics-empty { margin-top: 12px; padding: 12px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-diagnostics-notice { margin-top: 12px; }
      .smn-diagnostics-compacted { margin-top: 12px; }
      .smn-timeline { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-timeline-item { padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-timeline-item:first-child { border-top: 0; padding-top: 4px; }
      .smn-timeline-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
      .smn-timeline-seq { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; font-variant-numeric: tabular-nums; }
      .smn-timeline-title { min-width: 0; font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-timeline-time { margin-left: auto; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .smn-timeline-summary { margin: 4px 0 0; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-timeline-meta { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-timeline-meta > span { min-width: 0; overflow-wrap: anywhere; }
      @keyframes smn-sheet-fade { from { opacity: 0; } to { opacity: 1; } }
      @keyframes smn-sheet-in { from { opacity: 0; transform: translateY(24px); } to { opacity: 1; transform: none; } }
      @keyframes smn-wb-enter { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
      @keyframes smn-policy-state-in { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }
      @keyframes smn-inbox-item-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
      @media (max-width: 900px) {
        .smn-wb-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-policy-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-policy-row { grid-template-columns: minmax(0, 1fr); }
        .smn-wb-flow-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
        .smn-wb-objective-form, .smn-wb-item-form { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
        .smn-wb-objective-form .smn-btn, .smn-wb-item-form .smn-btn { grid-column: 1 / -1; justify-self: start; }
        .smn-settings { grid-template-columns: minmax(0, 1fr); gap: 12px; }
        .smn-settings-nav { display: none; }
        .smn-settings-segments { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; margin-bottom: 12px; padding: 4px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
        .smn-settings-segment { min-height: 40px; padding: 8px 6px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; line-height: 1.3; cursor: pointer; transition: background-color var(--smn-duration-fast) var(--smn-ease), color var(--smn-duration-fast) var(--smn-ease); }
        .smn-settings-segment:hover { color: var(--dsw-alias-label-primary); }
        .smn-settings-segment[aria-selected="true"] { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
        .smn-settings-segment:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      }
      @media (max-width: 640px) {
        .smn-root { padding: 16px 16px 32px; }
        .smn-root.smn-session { padding: 16px 16px 32px; }
        .smn-session-card { padding: 16px; border-radius: 12px; }
        .smn-session-head { flex-direction: column; align-items: stretch; }
        .smn-session-head-copy { flex: none; }
        .smn-session-actions { width: 100%; }
        .smn-session-actions .smn-btn { flex: 1 1 auto; }
        .smn-session-facts { grid-template-columns: minmax(0, 1fr); gap: 6px; }
        .smn-session-fact { display: grid; grid-template-columns: 64px minmax(0, 1fr); align-items: baseline; gap: 8px; }
        .smn-session-fact dd { margin-top: 0; }
        .smn-session-item-actions .smn-btn { flex: 1 1 auto; }
        .smn-session-join-form { grid-template-columns: minmax(0, 1fr); }
        .smn-session-readonly { min-height: 44px; }
        .smn-settings-segment { min-height: 44px; font-size: 12px; }
        .smn-settings-head { flex-direction: column; gap: 8px; }
        .smn-diag-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .smn-diag-grid .smn-diag-tile:last-child:nth-child(odd) { grid-column: 1 / -1; }
        .smn-diag-grid-2 { grid-template-columns: minmax(0, 1fr); }
        .smn-diagnostics-filter .smn-session-field { flex-basis: 100%; }
        .smn-diagnostics-filter .smn-select { max-width: none; }
        .smn-diagnostics-filter .smn-btn { flex: 1 1 auto; }
        .smn-timeline-time { margin-left: 0; }
        .smn-title { font-size: 22px; }
        .smn-tabs { width: 100%; }
        .smn-card, .smn-goal, .smn-wb-overview, .smn-wb-panel { padding: 16px; border-radius: 12px; }
        .smn-wb-flow-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .smn-wb-objective-form, .smn-wb-item-form, .smn-wb-role-form { grid-template-columns: minmax(0, 1fr); }
        .smn-wb-inbox { padding: 16px; border-radius: 12px; }
        .smn-wb-inbox-actions { width: 100%; }
        .smn-policy-actions .smn-btn { width: 100%; }
        .smn-budget-usage { gap: 12px; padding: 12px; }
        .smn-budget-table-head { display: none; }
        .smn-budget-seat-row { grid-template-columns: minmax(0, 1fr); gap: 4px; padding: 10px 0; }
        .smn-budget-seat-cell { justify-content: flex-start; text-align: left; }
        .smn-budget-cell-label { display: inline; }
        .smn-role-list { grid-template-columns: minmax(0, 1fr); }
        .smn-role-row { padding: 12px; }
        .smn-role-row-head { flex-wrap: wrap; }
        .smn-role-row .smn-btn { width: auto; }
        .smn-role-actions-buttons { width: 100%; }
        .smn-goal-head { flex-wrap: wrap; gap: 8px; }
        .smn-task { flex-wrap: wrap; gap: 8px; }
        .smn-task-title { flex-basis: calc(100% - 80px); }
        .smn-task-form { flex-wrap: wrap; }
        .smn-task-form .smn-btn { width: 100%; }
        .smn-goal-form .smn-input, .smn-goal-form .smn-input.note { flex-basis: 100%; }
        .smn-wb-item-side { width: 100%; }
        .smn-select-compact { flex: 1 1 160px; max-width: none; }
        .smn-wb-item-acceptance { max-width: 100%; overflow: visible; white-space: normal; text-overflow: clip; }
        .smn-root .smn-btn, .smn-root .smn-input, .smn-root .smn-select, .smn-root .smn-tab, .smn-root .smn-status, .smn-root .smn-policy-check { min-height: 44px; }
        .smn-root .smn-policy-check input { width: 20px; height: 20px; }
        .smn-mobile .smn-notice, .smn-mobile .smn-error { position: sticky; top: 8px; z-index: 5; }
        .smn-wb-overview-actions { width: 100%; }
        .smn-wb-overview-actions .smn-btn { flex: 1 1 auto; }
        .smn-wb-inbox-actions .smn-btn { flex: 1 1 120px; }
        .smn-wb-inbox-meta { -webkit-line-clamp: 4; }
        .smn-mobile-view .smn-wb-objective-form .smn-btn, .smn-mobile-view .smn-wb-item-form .smn-btn { width: 100%; justify-self: stretch; }
        .smn-sheet-row { grid-template-columns: 64px minmax(0, 1fr); }
      }
      @media (prefers-reduced-motion: reduce) {
        .smn-btn, .smn-tab, .smn-tab-indicator, .smn-progress > span, .smn-status { transition: none; }
        .smn-mobile-nav-btn { transition: none; }
        .smn-btn:active:not(:disabled) { transform: none; }
        .smn-wb-body { animation: none; }
        .smn-settings-nav-item, .smn-settings-segment { transition: none; }
        .smn-policy-state-enter { animation: none; }
        .smn-wb-inbox-item { animation: none; }
        .smn-sheet, .smn-sheet-backdrop { animation: none; }
      }

      /* Prototype-aligned pages (v3–v6). These classes intentionally mirror
         the prototypes' hierarchy without importing their demo tokens. */
      .smn-v3-kpis { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 12px; margin-top: 16px; }
      .smn-v3-kpi { min-width: 0; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
      .smn-v3-kpi-label { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-v3-kpi-value { margin-top: 8px; font-size: 24px; line-height: 1.1; font-weight: 600; font-variant-numeric: tabular-nums; }
      .smn-v3-kpi-sub { margin-top: 6px; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-grid { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(300px, .9fr); gap: 16px; align-items: start; margin-top: 16px; }
      .smn-v3-main, .smn-v3-rail { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
      .smn-v3-card { min-width: 0; padding: 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 14px; background: var(--dsw-alias-bg-layer-1); }
      .smn-v3-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .smn-v3-card-title { display: flex; align-items: center; gap: 8px; font-size: 14px; line-height: 1.4; font-weight: 600; }
      .smn-v3-card-hint { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-v3-card-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-v3-work-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-work-tab { min-height: 32px; padding: 6px 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; cursor: pointer; }
      .smn-v3-work-tab[aria-selected="true"] { border-bottom-color: var(--dsw-alias-label-primary); color: var(--dsw-alias-label-primary); font-weight: 500; }
      .smn-v3-work-tab-count { margin-left: 4px; font-variant-numeric: tabular-nums; opacity: .8; }
      .smn-v3-work-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
      .smn-v3-work-toolbar .smn-input { flex: 1 1 200px; min-height: 32px; padding: 6px 10px; font-size: 12px; }
      .smn-v3-work-list { margin: 0; padding: 0; list-style: none; }
      .smn-v3-work-list .smn-wb-item:first-child { border-top: 0; }
      .smn-virtual-list { height: 480px; overflow-y: auto; margin-top: 12px; padding-right: 4px; overscroll-behavior: contain; }
      .smn-virtual-list:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 8px; }
      .smn-virtual-list .smn-v3-work-list { margin: 0; }
      .smn-virtual-list .smn-v3-work-list .smn-wb-item { height: var(--smn-virtual-row, 96px); overflow: hidden; box-sizing: border-box; align-items: center; }
      .smn-virtual-list .smn-v3-work-list .smn-wb-item:first-child { border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-virtual-list-mobile { height: 360px; }
      .smn-virtual-list .smn-mobile-list { margin: 0; }
      .smn-virtual-list .smn-mobile-list .smn-mobile-row-item { height: var(--smn-virtual-row, 96px); overflow: hidden; box-sizing: border-box; }
      .smn-v3-work-empty { margin: 14px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-v3-dist-body { display: flex; align-items: center; gap: 16px; margin-top: 14px; }
      .smn-v3-donut-wrap { position: relative; flex: 0 0 112px; width: 112px; height: 112px; }
      .smn-v3-donut { width: 112px; height: 112px; transform: rotate(-90deg); }
      .smn-v3-donut-center { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; }
      .smn-v3-donut-num { font-size: 22px; line-height: 1.1; font-weight: 600; font-variant-numeric: tabular-nums; }
      .smn-v3-donut-label { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .smn-v3-dist-list { flex: 1 1 auto; min-width: 0; margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
      .smn-v3-dist-row { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto auto; gap: 8px; align-items: center; font-size: 12px; line-height: 1.4; }
      .smn-v3-swatch { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-label-secondary); }
      .smn-v3-dist-count { font-variant-numeric: tabular-nums; }
      .smn-v3-dist-pct { width: 38px; color: var(--dsw-alias-label-secondary); text-align: right; font-variant-numeric: tabular-nums; }
      .smn-v3-chart { display: flex; align-items: flex-end; gap: 8px; height: 100px; margin-top: 16px; }
      .smn-v3-bar-col { display: flex; flex: 1 1 0; flex-direction: column; justify-content: flex-end; height: 100%; min-width: 0; }
      .smn-v3-bar-stack { display: flex; flex-direction: column-reverse; justify-content: flex-start; gap: 2px; height: 100%; }
      .smn-v3-bar-seg { min-height: 2px; border-radius: 3px; }
      .smn-v3-chart-labels { display: flex; gap: 8px; margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .smn-v3-chart-labels span { flex: 1 1 0; text-align: center; }
      .smn-v3-feed { display: flex; flex-direction: column; gap: 8px; margin: 14px 0 0; padding: 0; list-style: none; font-size: 12px; line-height: 1.45; }
      .smn-v3-feed li { display: flex; align-items: baseline; gap: 8px; min-width: 0; color: var(--dsw-alias-label-secondary); }
      .smn-v3-feed-time { flex: none; font-variant-numeric: tabular-nums; }
      .smn-v3-feed-text { min-width: 0; overflow-wrap: anywhere; }
      .smn-v3-seat-list { display: flex; flex-direction: column; gap: 10px; margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-v3-seat-row { display: grid; grid-template-columns: 8px minmax(0, 1fr) auto; gap: 4px 8px; align-items: baseline; font-size: 12px; line-height: 1.45; }
      .smn-v3-seat-row .smn-wb-dot { align-self: center; }
      .smn-v3-seat-name { min-width: 0; font-weight: 500; overflow-wrap: anywhere; }
      .smn-v3-seat-state { color: var(--dsw-alias-label-secondary); white-space: nowrap; }
      .smn-v3-seat-task { grid-column: 2 / -1; min-width: 0; overflow: hidden; color: var(--dsw-alias-label-secondary); white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-empty { margin: 12px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-v3-goal-page { display: flex; flex-direction: column; gap: 16px; }
      .smn-v3-target-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
      .smn-v3-target-title { margin: 0; font-size: 22px; line-height: 1.25; font-weight: 650; }
      .smn-v3-target-meta { margin: 6px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.55; }
      .smn-v3-stat-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 8px; }
      .smn-v3-stat { padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-base); }
      .smn-v3-stat-label { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .smn-v3-stat-value { margin-top: 4px; font-size: 20px; line-height: 1.15; font-weight: 600; font-variant-numeric: tabular-nums; }
      .smn-v3-member-strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; margin-top: 12px; }
      .smn-v3-member-card { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); text-align: left; font: inherit; cursor: pointer; }
      .smn-v3-member-card:hover { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); }
      .smn-v3-member-avatar { flex: 0 0 32px; display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent); color: var(--dsw-alias-brand-primary); font-size: 12px; font-weight: 600; }
      .smn-v3-member-info { min-width: 0; display: block; flex: 1 1 auto; }
      .smn-v3-member-name { display: block; font-size: 13px; line-height: 1.4; font-weight: 600; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-member-meta { display: block; margin-top: 2px; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-flow-card { position: relative; overflow: hidden; }
      .smn-v3-flow-tools { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .smn-v3-flow-controls { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .smn-v3-flow-controls .smn-btn { min-height: 30px; padding: 4px 8px; font-size: 12px; }
      .smn-v3-flow-zoom { min-width: 44px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; }
      .smn-v3-flow-gesture { margin: 8px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-flow-viewport { position: relative; margin-top: 8px; overflow: hidden; border-radius: 12px; cursor: grab; touch-action: none; user-select: none; }
      .smn-v3-flow-viewport.is-dragging { cursor: grabbing; }
      .smn-v3-flow { position: relative; min-height: 410px; margin-top: 0; }
      .smn-v3-flow-svg { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
      .smn-v3-flow-node { position: absolute; display: flex; flex-direction: column; width: 224px; min-height: 64px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); text-align: left; font: inherit; cursor: pointer; transform: translateX(-50%); box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-bg-base) 65%, transparent); }
      .smn-v3-flow-node:hover { border-color: var(--dsw-alias-border-l3); }
      .smn-v3-flow-node[aria-pressed="true"] { box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 62%, transparent); }
      .smn-v3-flow-svg path { vector-effect: non-scaling-stroke; stroke-width: 1.25; }
      .smn-v3-flow.has-focus .smn-v3-flow-node { opacity: .42; }
      .smn-v3-flow.has-focus .smn-v3-flow-node.is-path { opacity: 1; }
      .smn-v3-flow-node.is-focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 52%, transparent); }
      .smn-v3-flow.has-focus .smn-v3-flow-svg path { opacity: .18; }
      .smn-v3-flow.has-focus .smn-v3-flow-svg path.is-path { opacity: 1; stroke-width: 1.8; }
      .smn-v3-main .smn-wb-inbox { margin-top: 0; }
      .smn-v3-card .smn-wb-panel { padding: 0; border: 0; background: transparent; }
      .smn-v3-flow-node.tone-success { border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, var(--dsw-alias-border-l2)); }
      .smn-v3-flow-node.tone-brand { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, var(--dsw-alias-border-l2)); }
      .smn-v3-flow-node.tone-warn { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, var(--dsw-alias-border-l2)); }
      .smn-v3-flow-node.tone-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l2)); }
      .smn-v3-flow-node-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
      .smn-v3-flow-badge { flex: none; display: inline-flex; align-items: center; justify-content: center; min-width: 22px; height: 20px; padding: 0 5px; border-radius: 5px; background: color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); color: var(--dsw-alias-brand-primary); font-size: 11px; font-weight: 600; }
      .smn-v3-flow-node.tone-success .smn-v3-flow-badge { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent); color: var(--dsw-alias-state-success-primary); }
      .smn-v3-flow-node.tone-warn .smn-v3-flow-badge { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 18%, transparent); color: var(--dsw-alias-state-warn-primary); }
      .smn-v3-flow-node.tone-error .smn-v3-flow-badge { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent); color: var(--dsw-alias-state-error-primary); }
      .smn-v3-flow-node-title { min-width: 0; overflow: hidden; font-size: 13px; line-height: 1.35; font-weight: 600; white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-flow-node-state { margin-left: auto; flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; white-space: nowrap; }
      .smn-v3-flow-node-meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .smn-v3-flow-node-meta span { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
      .smn-v3-flow-node-signal { display: flex; align-items: center; gap: 3px; margin-top: 8px; }
      .smn-v3-flow-node-signal i { width: 5px; height: 5px; border-radius: 50%; background: var(--dsw-alias-border-l3); }
      .smn-v3-flow-node-signal i.done { background: var(--dsw-alias-state-success-primary); }
      .smn-v3-flow-node-signal i.active { background: var(--dsw-alias-brand-primary); }
      .smn-v3-flow-node-signal b { flex: 1 1 auto; height: 1px; background: var(--dsw-alias-border-l2); }
      .smn-v3-flow-node-signal b.done { background: var(--dsw-alias-state-success-primary); }
      .smn-v3-flow-next { margin-top: 10px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-flow-next strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .smn-v3-detail-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(260px, .85fr); gap: 16px; align-items: start; }
      .smn-v3-event-list, .smn-v3-rule-list { display: flex; flex-direction: column; gap: 8px; margin: 12px 0 0; padding: 0; list-style: none; font-size: 12px; line-height: 1.5; }
      .smn-v3-event-list li { display: flex; align-items: baseline; gap: 8px; color: var(--dsw-alias-label-secondary); }
      .smn-v3-event-time { flex: none; font-variant-numeric: tabular-nums; }
      .smn-v3-event-action { color: var(--dsw-alias-label-primary); font-weight: 500; }
      .smn-v3-rule-list .smn-wb-dot { margin-top: 5px; }
      .smn-v3-rule-list b { color: var(--dsw-alias-label-primary); font-weight: 600; }
      .smn-v3-goal-list { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
      .smn-v3-goal-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 16px; align-items: center; width: 100%; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); text-align: left; font: inherit; cursor: pointer; }
      .smn-v3-goal-row:hover { border-color: var(--dsw-alias-border-l2); }
      .smn-v3-goal-row-title { min-width: 0; font-size: 14px; line-height: 1.4; font-weight: 600; overflow-wrap: anywhere; }
      .smn-v3-goal-row-meta { grid-column: 1 / -1; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-goal-row-progress { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; white-space: nowrap; font-variant-numeric: tabular-nums; }
      .smn-v3-tree { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-v3-tree-list { margin: 4px 0 0 18px; padding: 0; list-style: none; border-left: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-tree-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-tree-row:first-child { border-top: 0; }
      .smn-v3-tree-title { font-size: 13px; line-height: 1.45; font-weight: 500; }
      .smn-v3-tree-title.smn-link { padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .smn-v3-tree-title.smn-link:hover { text-decoration: underline; }
      .smn-v3-tree-row.is-selected .smn-v3-tree-title { color: var(--dsw-alias-brand-primary); }
      .smn-v3-tree-meta { margin-top: 3px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-tree-state { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
      .smn-v3-form-card { margin-top: 12px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-base); }
      .smn-v3-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(160px, .5fr) minmax(120px, .35fr) auto; gap: 8px; align-items: end; }
      .smn-v3-form-grid .smn-input, .smn-v3-form-grid .smn-select { min-height: 36px; font-size: 12px; }
      .smn-v3-drawer-backdrop { position: fixed; inset: 0; z-index: 90; display: flex; justify-content: flex-end; background: rgba(0, 0, 0, .42); }
      .smn-v3-drawer { display: flex; flex-direction: column; width: min(420px, 100%); height: 100%; border-left: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); box-shadow: -10px 0 28px rgba(0, 0, 0, .2); }
      .smn-v3-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-drawer-title { margin: 0; font-size: 16px; line-height: 1.35; font-weight: 650; }
      .smn-v3-drawer-sub { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-drawer-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 14px 16px; }
      .smn-v3-drawer-section { margin-top: 14px; }
      .smn-v3-drawer-section:first-child { margin-top: 0; }
      .smn-v3-drawer-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.4; }
      .smn-v3-drawer-item { display: flex; align-items: flex-start; gap: 8px; width: 100%; padding: 8px 0; border: 0; border-top: 1px solid var(--dsw-alias-border-l1); background: transparent; color: inherit; font: inherit; font-size: 12px; line-height: 1.45; text-align: left; cursor: pointer; }
      .smn-v3-drawer-item-tag { flex: none; padding: 1px 5px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .smn-v3-drawer-item-main { min-width: 0; flex: 1 1 auto; }
      .smn-v3-drawer-item-title { color: var(--dsw-alias-label-primary); font-weight: 500; overflow-wrap: anywhere; }
      .smn-v3-drawer-item-meta { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; overflow-wrap: anywhere; }
      .smn-v3-drawer-foot { display: flex; gap: 8px; flex-wrap: wrap; padding: 12px 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-inbox-drawer .smn-v3-drawer-body { display: flex; flex-direction: column; gap: 4px; }
      .smn-inbox-drawer .smn-v3-drawer-section { padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-inbox-drawer .smn-v3-drawer-section:first-child { border-top: 0; }
      .smn-inbox-drawer .smn-v3-drawer-item { cursor: default; }
      .smn-v3-legacy { margin-top: 4px; padding: 12px 14px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-base); }
      .smn-v3-legacy > summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-legacy-body { margin-top: 12px; }
      .smn-v3-legacy-body .smn-card { margin-top: 12px; }
      .smn-v3-team-page { display: flex; flex-direction: column; gap: 16px; }
      .smn-v3-team-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; width: 100%; padding: 12px 0; border: 0; border-top: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
      .smn-v3-team-row:first-child { border-top: 0; }
      .smn-v3-team-row:hover .smn-v3-team-row-title { text-decoration: underline; }
      .smn-v3-team-row-main { min-width: 0; flex: 1 1 auto; }
      .smn-v3-team-row-title { font-size: 13px; line-height: 1.45; font-weight: 500; overflow-wrap: anywhere; }
      .smn-v3-team-row-meta { margin-top: 3px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-v3-all-inbox-titlewrap { flex-wrap: wrap; }
      .smn-v3-all-project-tag { flex: none; display: inline-flex; align-items: center; padding: 1px 7px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; white-space: nowrap; }
      .smn-v3-all-project-list { margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-v3-all-project-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-all-project-row:first-child { border-top: 0; }
      .smn-v3-all-project-main { flex: 1 1 260px; min-width: 0; }
      .smn-v3-all-project-name { font-size: 13px; font-weight: 500; line-height: 1.45; overflow-wrap: anywhere; }
      .smn-v3-all-project-meta { margin-top: 3px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-v3-all-project-side { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-v3-all-project-schedule { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; white-space: nowrap; }
      .smn-v3-all-projects-note { margin: 10px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }
      .smn-v3-team-row-side { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; text-align: right; white-space: nowrap; }
      .smn-v3-team-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; }
      .smn-v3-team-toolbar .smn-input { flex: 1 1 220px; min-height: 32px; padding: 6px 10px; font-size: 12px; }
      .smn-v3-team-toolbar .smn-select { width: auto; min-width: 140px; min-height: 32px; padding: 6px 28px 6px 8px; font-size: 12px; }
      .smn-v3-team-bind { margin-top: 12px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-base); }
      .smn-v3-team-bind-grid { display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, .9fr) minmax(0, .9fr) auto; gap: 8px; align-items: end; }
      .smn-v3-team-bind-grid .smn-input { min-height: 36px; font-size: 12px; }
      .smn-v3-team-session { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-team-session strong { color: var(--dsw-alias-label-primary); font-weight: 500; }
      .smn-v3-picker-list { display: flex; flex-direction: column; margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-v3-picker-list .smn-v3-drawer-item { border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-picker-list .smn-v3-drawer-item:disabled { cursor: not-allowed; opacity: .55; }
      .smn-v3-seat-run-list { display: flex; flex-direction: column; gap: 6px; margin: 8px 0 0; padding: 0; list-style: none; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px 18px; margin-top: 12px; }
      .smn-v3-meta-row { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
      .smn-v3-meta-label { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.4; }
      .smn-v3-meta-value { font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-v3-item-acceptance, .smn-v3-item-deps { margin-top: 14px; }
      .smn-v3-item-acceptance h4, .smn-v3-item-deps h4 { margin: 0 0 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 500; }
      .smn-v3-item-acceptance ul { margin: 0; padding-left: 18px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.55; }
      .smn-v3-item-deps .smn-v3-drawer-item { border-top: 0; padding: 6px 0; }
      .smn-v3-item-deps-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
      .smn-v3-item-deps-head h4 { margin: 0; }
      .smn-v3-item-deps-empty { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-decision-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 12px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .smn-v3-decision-row:first-of-type { border-top: 0; padding-top: 0; }
      .smn-v3-decision-main { min-width: 0; flex: 1 1 280px; }
      .smn-v3-decision-title { color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.4; font-weight: 600; }
      .smn-v3-decision-meta { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
      .smn-v3-decision-confirm { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; width: 100%; }
      .smn-v3-deps-editor { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-base); }
      .smn-v3-deps-selected { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
      .smn-v3-deps-selected-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 1.45; }
      .smn-v3-deps-picker { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; }
      .smn-v3-deps-picker .smn-select { min-height: 36px; font-size: 12px; }
      .smn-v3-history-list { display: flex; flex-direction: column; gap: 10px; margin: 12px 0 0; padding: 0; list-style: none; }
      .smn-v3-history-row { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; line-height: 1.45; }
      .smn-v3-history-row .smn-wb-dot { margin-top: 5px; }
      .smn-v3-history-title { color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
      .smn-v3-history-meta { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .smn-v3-team-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin-top: 12px; }
      .smn-v3-team-card { padding: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-base); }
      .smn-v3-team-card-name { font-size: 13px; font-weight: 600; }
      .smn-v3-team-card-meta { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
      .smn-v3-team-actions { margin-top: 12px; }
      .smn-v3-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .smn-v3-status { display: inline-flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 12px; white-space: nowrap; }
      @media (max-width: 1180px) {
        .smn-v3-kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .smn-v3-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-rail { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
        .smn-v3-stat-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @media (max-width: 760px) {
        .smn-v3-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }
        .smn-v3-kpis .smn-v3-kpi:nth-child(n+5) { display: none; }
        .smn-v3-rail { display: none; }
        .smn-v3-card { padding: 14px; }
        .smn-v3-flow-viewport { margin-top: 8px; overflow: visible; cursor: default; touch-action: auto; user-select: auto; }
        .smn-v3-flow-tools .smn-v3-flow-controls, .smn-v3-flow-gesture { display: none; }
        .smn-v3-flow { min-height: 0; display: flex; flex-direction: column; gap: 12px; transform: none !important; }
        .smn-v3-flow-svg { display: none; }
        .smn-v3-flow-node { position: static; width: 100%; transform: none; box-shadow: none; }
        .smn-v3-flow-node-meta { display: flex; }
        .smn-v3-detail-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .smn-v3-form-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-member-strip { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-drawer { width: 100%; border-left: 0; }
        .smn-inbox-drawer-backdrop { align-items: flex-end; }
        .smn-v3-team-bind-grid { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-deps-picker { grid-template-columns: minmax(0, 1fr); }
        .smn-v3-deps-picker .smn-btn { width: 100%; }
        .smn-team-drawer-backdrop { align-items: flex-end; }
        .smn-team-drawer { height: auto; max-height: 88vh; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 16px 16px 0 0; }
        .smn-inbox-drawer { height: auto; max-height: 88vh; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 16px 16px 0 0; }
        .smn-v3-target-title { font-size: 20px; }
        .smn-v3-head-actions { width: 100%; }
        .smn-v3-head-actions .smn-btn { flex: 1 1 auto; }
        .smn-constraint-drawer-form, .smn-constraint-raw-form { top: auto; bottom: 0; width: 100%; height: auto; max-height: 88vh; border-left: 0; border-top: 1px solid var(--dsw-alias-border-l2); border-radius: 16px 16px 0 0; }
      }
    `

    function GoalCard({ goal, tasks, busy, onAddTask, onCycleTask }) {
      const [text, setText] = useState('')
      const done = tasks.filter(task => task.status === 'done').length
      const total = tasks.length
      const percent = total ? Math.round((done / total) * 100) : 0

      async function submit(event) {
        event.preventDefault()
        const title = text.trim()
        if (!title) return
        setText('')
        await onAddTask(goal.id, title)
      }

      return h('section', { className: 'smn-goal', 'aria-label': '目标：' + goal.title },
        h('div', { className: 'smn-goal-head' },
          h('div', { className: 'smn-goal-copy' },
            h('h2', { className: 'smn-goal-title' }, goal.title),
            goal.note ? h('p', { className: 'smn-goal-note' }, goal.note) : null),
          h('span', { className: 'smn-goal-progress' }, done + ' / ' + total + ' 完成')),
        h('div', { className: 'smn-progress', 'aria-hidden': true }, h('span', { style: { transform: 'scaleX(' + percent / 100 + ')' } })),
        tasks.length
          ? h('ul', { className: 'smn-task-list' },
              tasks.map(task => h('li', { className: 'smn-task', key: task.id },
                h('button', {
                  type: 'button',
                  className: 'smn-status ' + task.status,
                  disabled: busy,
                  title: '点击切换任务状态',
                  'aria-label': task.title + '，当前' + STATUS_LABEL[task.status] + '，点击切换状态',
                  onClick: () => onCycleTask(task),
                }, STATUS_LABEL[task.status]),
                h('span', { className: 'smn-task-title ' + task.status }, task.title))))
          : h('p', { className: 'smn-muted' }, '这个目标还没有任务。先在下面添加第一条任务。'),
        h('form', { className: 'smn-task-form', onSubmit: submit },
          h('input', {
            className: 'smn-input',
            value: text,
            maxLength: 160,
            disabled: busy,
            placeholder: '给这个目标添加任务…',
            'aria-label': '给 ' + goal.title + ' 添加任务',
            onChange: event => setText(event.target.value),
          }),
          h('button', { className: 'smn-btn', type: 'submit', disabled: busy || !text.trim() }, '添加任务'))
      )
    }

    function Tabs({ active, onChange }) {
      const tabs = [
        { id: 'workbench', label: '工作台' },
        { id: 'goals', label: '目标' },
        { id: 'team', label: '团队' },
        { id: 'settings', label: '设置' },
      ]
      const index = Math.max(0, tabs.findIndex(tab => tab.id === active))
      return h('div', {
        className: 'smn-tabs',
        role: 'tablist',
        'aria-label': '插件页面',
        style: { '--smn-tab-count': tabs.length },
      },
        h('span', {
          className: 'smn-tab-indicator',
          'aria-hidden': true,
          style: {
            width: 'calc((100% - 8px) / ' + tabs.length + ')',
            transform: 'translateX(' + (index * 100) + '%)',
          },
        }),
        tabs.map(tab => h('button', {
          key: tab.id,
          type: 'button',
          role: 'tab',
          id: 'smn-tab-' + tab.id,
          className: 'smn-tab',
          'aria-selected': active === tab.id,
          'aria-controls': 'smn-panel-' + tab.id,
          onClick: () => onChange(tab.id),
        }, tab.label)))
    }

    function StateRail({ workItems, stateCounts, total }) {
      const counts = {}
      if (stateCounts) {
        for (const [state, count] of Object.entries(stateCounts)) counts[state] = count
      } else {
        for (const item of workItems) counts[item.state] = (counts[item.state] ?? 0) + 1
      }
      const totalCount = total ?? workItems.length
      return h('section', { className: 'smn-wb-flow', 'aria-label': '工作项状态' },
        h('div', { className: 'smn-wb-flow-cap' },
          h('span', { className: 'smn-wb-flow-title' }, '工作项状态'),
          h('span', { className: 'smn-wb-flow-total' }, totalCount + ' 项')),
        h('div', { className: 'smn-wb-flow-grid' },
          WORK_GROUPS.map(group => {
            const count = group.states.reduce((sum, state) => sum + (counts[state] ?? 0), 0)
            return h('div', { key: group.id, className: 'smn-wb-flow-step', 'data-empty': count === 0 ? 'true' : 'false' },
              h('span', { className: 'smn-wb-flow-label' },
                h('span', { className: 'smn-wb-dot tone-' + group.tone, 'aria-hidden': true }),
                group.label),
              h('span', { className: 'smn-wb-flow-count' }, String(count)))
          })))
    }

    function WorkItemRow({ item, seats, workItemsById, runsById, verdicts, outbox, busy, capabilityMap, activeRunsBySeat, onAssign, objectiveTitle = '', onOpenItem, assignmentMode = 'auto' }) {
      const [seatId, setSeatId] = useState('')
      const state = workItemDisplayState(item)
      const assigneeSeatId = item.assigneeSeatId ?? item.seatId ?? null
      const assigneeSeat = assigneeSeatId ? seats.find(candidate => candidate.id === assigneeSeatId) : null
      const reviewerSeat = item.reviewerSeatId ? seats.find(candidate => candidate.id === item.reviewerSeatId) : null
      const requiredCapabilities = item.requiredCapabilities ?? []
      const eligibleSeats = seats.filter(candidate => {
        if (candidate.state !== 'bound') return false
        if (candidate.quarantined === true) return false
        if (item.requiredRole && !(candidate.roles ?? []).includes(item.requiredRole)) return false
        const capabilities = seatCapabilities(candidate, capabilityMap)
        if (!capabilities.has('execute')) return false
        if (requiredCapabilities.some(capability => !capabilities.has(capability))) return false
        return (activeRunsBySeat.get(candidate.id) ?? 0) < (candidate.capacity?.maxRuns ?? 1)
      })
      const itemRuns = (item.runIds ?? []).map(id => runsById.get(id)).filter(Boolean)
      const run = itemRuns[itemRuns.length - 1] ?? null
      const reviewRun = itemRuns.filter(candidate => candidate.kind === 'review').slice(-1)[0] ?? null
      const lastVerdict = reviewRun ? verdicts[reviewRun.id] ?? null : null
      const pendingDelivery = run !== null && outbox.some(effect => effect.payload?.runId === run.id && (effect.state === 'pending' || effect.state === 'inflight'))
      const acceptance = (item.acceptanceCriteria ?? []).join(' · ')
      const dependencies = (item.dependencies ?? []).map(id => workItemsById?.get(id)?.title ?? id)

      async function assign() {
        if (!seatId || busy) return
        await onAssign(item.id, seatId)
      }

      return h('li', { className: 'smn-wb-item', 'data-work-item-id': item.id, tabIndex: -1 },
        h('div', { className: 'smn-wb-item-main' },
          h('div', { className: 'smn-wb-item-titlewrap' },
            h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
            h('button', { type: 'button', className: 'smn-wb-item-title smn-link', onClick: () => { if (typeof onOpenItem === 'function') onOpenItem(item.id) } }, item.title)),
          h('div', { className: 'smn-wb-item-meta' },
            h('span', null, state.label),
            item.requiredRole ? h('span', null, '角色 ' + roleLabel(item.requiredRole)) : null,
            item.phase ? h('span', null, '阶段 ' + item.phase) : null,
            item.taskType ? h('span', null, '类型 ' + item.taskType) : null,
            requiredCapabilities.length ? h('span', null, '能力 ' + capabilityLabelsText(requiredCapabilities)) : null,
            acceptance ? h('span', { className: 'smn-wb-item-acceptance', title: acceptance }, '验收：' + acceptance) : null,
            dependencies.length ? h('span', { className: 'smn-wb-item-acceptance', title: dependencies.join(' · ') }, '依赖：' + dependencies.join(' · ')) : null,
            objectiveTitle ? h('span', { className: 'smn-wb-item-acceptance', title: objectiveTitle }, '目标：' + objectiveTitle) : null,
            run ? h('span', null, '运行 ' + (RUN_STATE[run.state]?.label ?? run.state) + (pendingDelivery ? ' · 待投递' : '')) : null,
            run?.claimExpiresAt && ['queued', 'dispatching', 'delivered'].includes(run.state)
              ? h('span', null, '领取租约至 ' + formatClock(run.claimExpiresAt))
              : null,
            assigneeSeatId ? h('span', null, '席位 ' + (assigneeSeat?.label ?? assigneeSeatId)) : null,
            item.state === 'review' && !item.reviewerSeatId ? h('span', null, '等待评审席位') : null,
            item.reviewerSeatId ? h('span', null, '评审 ' + (reviewerSeat?.label ?? item.reviewerSeatId)) : null,
            item.reviewCycles > 0 ? h('span', null, '评审轮次 ' + item.reviewCycles) : null,
            lastVerdict ? h('span', null, '结论 ' + (lastVerdict.verdict === 'pass' ? '通过' : '驳回')) : null)),
        item.state === 'ready' && item.waitingOn?.kind === 'assignment'
          ? h('div', { className: 'smn-wb-item-side' },
              assignmentMode === 'claim' ? h('span', { className: 'smn-wb-hint' }, '领取模式：等待席位领取') : null,
              eligibleSeats.length
                ? h(React.Fragment, null,
                    h('select', {
                      className: 'smn-select smn-select-compact',
                      value: seatId,
                      disabled: busy,
                      'aria-label': '为 ' + item.title + ' 选择席位',
                      onChange: event => setSeatId(event.target.value),
                    },
                    h('option', { value: '' }, '选择席位'),
                    eligibleSeats.map(candidate => h('option', { key: candidate.id, value: candidate.id }, candidate.label))),
                    h('button', {
                      type: 'button',
                      className: 'smn-btn',
                      disabled: busy || !seatId,
                      onClick: assign,
                    }, '分派'))
                : h('span', { className: 'smn-wb-hint' }, item.requiredRole || requiredCapabilities.length
                  ? '没有满足角色、能力与容量的席位'
                  : '暂无可分派席位（可能容量已满或席位隔离中）'))
          : item.state === 'ready' && item.waitingOn?.kind === 'retry'
            ? h('div', { className: 'smn-wb-item-side' },
                h('span', { className: 'smn-wb-hint' }, '退避中，等待定时器自动重试'))
            : null)
    }

    function ObjectiveCard({ objective, workItems, summary, seats, workItemsById, runsById, verdicts, outbox, roles, capabilityMap, activeRunsBySeat, busy, onAddWorkItem, onAssign }) {
      const [title, setTitle] = useState('')
      const [acceptance, setAcceptance] = useState('')
      const [phase, setPhase] = useState('')
      const [requiredRole, setRequiredRole] = useState('')
      const done = summary?.done ?? workItems.filter(item => item.state === 'done').length
      const total = summary?.total ?? workItems.length
      const percent = total ? Math.round((done / total) * 100) : 0

      async function submit(event) {
        event.preventDefault()
        const nextTitle = title.trim()
        const nextAcceptance = acceptance.trim()
        if (!nextTitle || !nextAcceptance || busy) return
        const ok = await onAddWorkItem(objective.id, {
          title: nextTitle,
          acceptance: nextAcceptance,
          phase: phase.trim() || null,
          requiredRole: requiredRole || null,
        })
        if (ok) {
          setTitle('')
          setAcceptance('')
          setPhase('')
          setRequiredRole('')
        }
      }

      return h('section', { className: 'smn-wb-panel', 'aria-label': '工作目标：' + objective.title },
        h('div', { className: 'smn-wb-objective-head' },
          h('div', { className: 'smn-wb-objective-copy' },
            h('h3', { className: 'smn-wb-objective-title' }, objective.title),
            objective.brief ? h('p', { className: 'smn-wb-objective-brief' }, objective.brief) : null),
          h('span', { className: 'smn-wb-objective-progress' }, done + ' / ' + total + ' 完成')),
        h('div', { className: 'smn-progress', 'aria-hidden': true }, h('span', { style: { transform: 'scaleX(' + percent / 100 + ')' } })),
        total
          ? h('ul', { className: 'smn-wb-items' },
              workItems.map(item => h(WorkItemRow, {
                key: item.id,
                item,
                seats,
                workItemsById,
                runsById,
                verdicts,
                outbox,
                capabilityMap,
                activeRunsBySeat,
                busy,
                onAssign,
              })))
          : h('p', { className: 'smn-wb-empty-line' }, '这个目标还没有工作项。'),
        h('form', { className: 'smn-wb-item-form', onSubmit: submit },
          h('input', {
            className: 'smn-input',
            value: title,
            maxLength: 160,
            disabled: busy,
            placeholder: '工作项标题',
            'aria-label': '工作项标题',
            onChange: event => setTitle(event.target.value),
          }),
          h('input', {
            className: 'smn-input',
            value: acceptance,
            maxLength: 500,
            disabled: busy,
            placeholder: '验收标准',
            'aria-label': '验收标准',
            onChange: event => setAcceptance(event.target.value),
          }),
          h('input', {
            className: 'smn-input',
            value: phase,
            maxLength: 80,
            disabled: busy,
            placeholder: '阶段（可选，如 design）',
            'aria-label': '阶段',
            onChange: event => setPhase(event.target.value),
          }),
          h('select', {
            className: 'smn-select',
            value: requiredRole,
            disabled: busy,
            'aria-label': '角色要求',
            onChange: event => setRequiredRole(event.target.value),
          },
          h('option', { value: '' }, '不限角色'),
          roles.map(role => h('option', { key: role, value: role }, roleLabel(role)))),
          h('button', {
            className: 'smn-btn',
            type: 'submit',
            disabled: busy || !title.trim() || !acceptance.trim(),
          }, '添加工作项')))
    }

    function SeatPanel({ seats, sessions, sessionsLoading, sessionsError, busy, onBindSeat, onUpdateSeat, onRefresh }) {
      const [sessionId, setSessionId] = useState('')
      const [label, setLabel] = useState('')
      const [rolesText, setRolesText] = useState('成员')
      const [editSeatId, setEditSeatId] = useState('')
      const [editCapacity, setEditCapacity] = useState('1')
      const items = sessions?.items ?? []
      const sessionById = new Map(items.map(session => [session.sessionId, session]))
      const boundSessionIds = new Set(seats.map(seat => seat.sessionId))
      const candidates = items.filter(session => !session.parentSessionId && !session.origin && !boundSessionIds.has(session.sessionId))
      const roles = roleListFromInput(rolesText)

      async function submit(event) {
        event.preventDefault()
        const nextLabel = label.trim()
        if (!sessionId || !nextLabel || roles.length === 0 || busy) return
        const ok = await onBindSeat({ sessionId, label: nextLabel, roles })
        if (ok) {
          setSessionId('')
          setLabel('')
          setRolesText('成员')
        }
      }

      function chooseSeat(value) {
        setEditSeatId(value)
        const seat = seats.find(candidate => candidate.id === value)
        setEditCapacity(String(seat?.capacity?.maxRuns ?? 1))
      }

      async function submitCapacity(event) {
        event.preventDefault()
        const maxRuns = Number(editCapacity)
        if (!editSeatId || !Number.isSafeInteger(maxRuns) || maxRuns < 1 || busy) return
        await onUpdateSeat({ seatId: editSeatId, maxRuns })
      }

      return h('section', { className: 'smn-wb-panel', 'aria-label': '会话席位' },
        h('div', { className: 'smn-wb-panel-head' },
          h('h3', { className: 'smn-wb-panel-title' }, '会话席位'),
          h('span', { className: 'smn-wb-panel-meta' }, seats.length + ' 个')),
        seats.length
          ? h('ul', { className: 'smn-wb-list' },
              seats.map(seat => {
                const session = sessionById.get(seat.sessionId)
                const title = session?.projections?.values?.title
                const failureLabel = seat.quarantined
                  ? '隔离中' + (seat.quarantineUntil ? '至 ' + formatClock(seat.quarantineUntil) : '')
                  : (Number(seat.failureStreak) > 0 ? '连续失败 ' + seat.failureStreak + ' 次' : null)
                return h('li', { key: seat.id, className: 'smn-wb-list-row' },
                  h('div', { className: 'smn-wb-list-title' }, seat.label),
                  h('div', { className: 'smn-wb-list-meta' },
                    (title ? title + ' · ' : '') + shortSessionId(seat.sessionId) + ' · ' + roleLabelsText(seat.roles)
                    + ' · 并发 ' + (seat.capacity?.maxRuns ?? 1)
                    + (failureLabel ? ' · ' + failureLabel : '')))
              }))
          : sessionsLoading
            ? h('p', { className: 'smn-wb-empty-line', role: 'status' }, '正在读取 DSH 会话…')
            : sessionsError
              ? null
              : h('p', { className: 'smn-wb-empty' }, '还没有席位。绑定一个普通 DSH 会话后，才能把工作项分派给它。'),
        sessionsError
          ? h('div', { className: 'smn-error smn-session-error', role: 'alert' },
              h('span', null, sessionsError),
              h('button', {
                className: 'smn-btn',
                type: 'button',
                disabled: busy || sessionsLoading,
                onClick: onRefresh,
              }, sessionsLoading ? '重试中…' : '重试'))
          : null,
        !sessionsLoading && !sessionsError && items.length > 0 && candidates.length === 0
          ? h('p', { className: 'smn-wb-empty-line' }, '当前没有可绑定的普通会话：已有会话都已绑定，或会话带有父级/来源。')
          : null,
        h('form', { className: 'smn-wb-stack-form', onSubmit: submit },
          h('select', {
            className: 'smn-select',
            value: sessionId,
            disabled: busy || sessionsLoading || candidates.length === 0,
            'aria-label': '选择要绑定的 DSH 会话',
            onChange: event => setSessionId(event.target.value),
          },
          h('option', { value: '' }, sessionsLoading ? '读取会话中…' : candidates.length ? '选择 DSH 会话' : '没有可绑定的会话'),
          candidates.map(session => h('option', { key: session.sessionId, value: session.sessionId }, sessionOptionLabel(session)))),
          h('div', { className: 'smn-wb-role-form' },
            h('input', {
              className: 'smn-input',
              value: label,
              maxLength: 80,
              disabled: busy,
              placeholder: '席位名称',
              'aria-label': '席位名称',
              onChange: event => setLabel(event.target.value),
            }),
            h('input', {
              className: 'smn-input',
              value: rolesText,
              maxLength: 200,
              disabled: busy,
              placeholder: '角色，例如 后端, 评审',
              'aria-label': '席位角色',
              onChange: event => setRolesText(event.target.value),
            })),
          h('button', {
            className: 'smn-btn',
            type: 'submit',
            disabled: busy || !sessionId || !label.trim() || roles.length === 0,
          }, '绑定席位')),
        seats.length
          ? h('form', { className: 'smn-wb-stack-form', onSubmit: submitCapacity },
              h('span', { className: 'smn-policy-label' }, '席位并发容量（同一席位同时最多运行数）'),
              h('div', { className: 'smn-wb-role-form' },
                h('select', {
                  className: 'smn-select',
                  value: editSeatId,
                  disabled: busy,
                  'aria-label': '选择要调整容量的席位',
                  onChange: event => chooseSeat(event.target.value),
                },
                h('option', { value: '' }, '选择席位'),
                seats.map(seat => h('option', { key: seat.id, value: seat.id }, seat.label))),
                h('input', {
                  className: 'smn-input',
                  type: 'number',
                  min: 1,
                  max: 100,
                  step: 1,
                  inputMode: 'numeric',
                  value: editCapacity,
                  disabled: busy,
                  'aria-label': '席位并发容量',
                  onChange: event => setEditCapacity(event.target.value),
                })),
              h('button', {
                className: 'smn-btn',
                type: 'submit',
                disabled: busy || !editSeatId || !Number.isSafeInteger(Number(editCapacity)) || Number(editCapacity) < 1,
              }, '保存席位容量'))
          : null)
    }

    function FlowSignal({ item }) {
      const step = item.state === 'done' ? 4 : item.state === 'review' ? 3 : (item.state === 'running' || item.state === 'assigned') ? 2 : 1
      return h('span', { className: 'smn-v3-flow-node-signal', 'aria-hidden': true },
        [0, 1, 2, 3].map(index => {
          const nodeClass = index >= step ? '' : (index === step - 1 && step < 4 ? 'active' : 'done')
          const linkClass = index < step - 1 ? 'done' : ''
          return h(React.Fragment, { key: index },
            h('i', { className: nodeClass }),
            index < 3 ? h('b', { className: linkClass }) : null)
        }))
    }

    function TargetFlow({
      objective,
      items,
      seatsById,
      runsById,
      selectedItemId,
      onSelectItem,
      transform = { zoom: 1, x: 0, y: 0 },
      onTransformChange,
    }) {
      const mobile = useMediaQuery('(max-width: 760px)')
      const [hoverItemId, setHoverItemId] = useState(null)
      const dragRef = useRef(null)
      const [dragging, setDragging] = useState(false)
      const stats = v3TargetStats(items)
      const { layers, height } = v3FlowLayers(objective, items)
      const positioned = layers.map(layer => ({
        ...layer,
        positions: layer.items.map((item, index) => ({
          item,
          x: (index + 1) / (layer.items.length + 1),
          y: layer.y,
        })),
      }))
      const root = { x: 0.5, y: 8 }
      const positionById = new Map(positioned.flatMap(layer => (
        layer.positions.map(position => [position.item.id, position])
      )))
      const edges = []
      for (const layer of positioned) {
        for (const position of layer.positions) {
          // Layout is derived from the dependency graph: an item sits after
          // its prerequisites. Gate items stay in the final layer; edges only
          // connect real dependencies or the root for dependency-free items.
          const dependencies = (position.item.dependencies ?? [])
            .map(id => positionById.get(id))
            .filter(dependency => dependency !== undefined && dependency.y <= position.y)
          if (dependencies.length === 0) {
            edges.push({ from: root, to: position, tone: v3ToneForItem(position.item) })
          } else {
            for (const dependency of dependencies) {
              edges.push({ from: dependency, to: position, tone: v3ToneForItem(position.item) })
            }
          }
        }
      }
      const strokeFor = tone => tone === 'success' ? 'var(--dsw-alias-state-success-primary)'
        : tone === 'warn' ? 'var(--dsw-alias-state-warn-primary)'
          : tone === 'error' ? 'var(--dsw-alias-state-error-primary)'
            : tone === 'brand' ? 'var(--dsw-alias-brand-primary)'
              : 'var(--dsw-alias-border-l3)'
      function pathFor(edge) {
        const x1 = (edge.from.x * 100).toFixed(2)
        const x2 = (edge.to.x * 100).toFixed(2)
        const y1 = edge.from.y + 76
        const y2 = edge.to.y
        const middle = (y1 + y2) / 2
        return 'M ' + x1 + ' ' + y1 + ' C ' + x1 + ' ' + middle + ', ' + x2 + ' ' + middle + ', ' + x2 + ' ' + y2
      }
      const currentTransform = mobile ? { zoom: 1, x: 0, y: 0 } : normalizeFlowTransform(transform)
      const highlightId = hoverItemId !== null && positionById.has(hoverItemId)
        ? hoverItemId
        : (selectedItemId && positionById.has(selectedItemId) ? selectedItemId : null)
      const pathIds = new Set()
      const addDependencyPath = id => {
        if (pathIds.has(id)) return
        const position = positionById.get(id)
        if (!position) return
        pathIds.add(id)
        for (const dependencyId of position.item.dependencies ?? []) {
          const dependency = positionById.get(dependencyId)
          if (dependency !== undefined && dependency.y <= position.y) addDependencyPath(dependencyId)
        }
      }
      if (highlightId !== null) addDependencyPath(highlightId)
      const hasFocus = highlightId !== null
      const edgeIsPath = edge => (
        edge.to !== undefined
        && pathIds.has(edge.to.item.id)
        && (edge.from === root || pathIds.has(edge.from.item.id))
      )
      function changeTransform(next) {
        if (typeof onTransformChange === 'function') onTransformChange(normalizeFlowTransform(next))
      }
      function zoomBy(delta) {
        changeTransform({
          zoom: currentTransform.zoom + delta,
          x: currentTransform.x,
          y: currentTransform.y,
        })
      }
      function resetTransform() {
        changeTransform({ zoom: 1, x: 0, y: 0 })
      }
      function onPointerDown(event) {
        if (mobile || event.button !== 0 || event.target?.closest?.('button, a, input, select, textarea')) return
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originX: currentTransform.x,
          originY: currentTransform.y,
        }
        setDragging(true)
        if (typeof event.currentTarget.setPointerCapture === 'function') {
          try { event.currentTarget.setPointerCapture(event.pointerId) } catch {}
        }
      }
      function onPointerMove(event) {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        changeTransform({
          zoom: currentTransform.zoom,
          x: drag.originX + event.clientX - drag.startX,
          y: drag.originY + event.clientY - drag.startY,
        })
      }
      function onPointerEnd(event) {
        const drag = dragRef.current
        if (!drag || drag.pointerId !== event.pointerId) return
        dragRef.current = null
        setDragging(false)
        if (typeof event.currentTarget.releasePointerCapture === 'function') {
          try { event.currentTarget.releasePointerCapture(event.pointerId) } catch {}
        }
      }
      function nodeFocusProps(itemId) {
        return {
          onMouseEnter: () => setHoverItemId(itemId),
          onMouseLeave: () => setHoverItemId(current => (current === itemId ? null : current)),
          onFocus: () => setHoverItemId(itemId),
          onBlur: () => setHoverItemId(current => (current === itemId ? null : current)),
        }
      }
      const rootNode = h('div', {
        className: 'smn-v3-flow-node tone-'
          + (stats.done >= stats.total && stats.total > 0 ? 'success' : 'neutral')
          + (hasFocus ? ' is-path' : ''),
        style: { left: '50%', top: '8px' },
        'data-flow-node-root': 'true',
      },
      h('div', { className: 'smn-v3-flow-node-head' },
        h('span', { className: 'smn-v3-flow-badge' }, '目'),
        h('span', { className: 'smn-v3-flow-node-title' }, objective.title),
        h('span', { className: 'smn-v3-flow-node-state' }, stats.done + ' / ' + stats.total + ' 完成')),
      h('div', { className: 'smn-v3-flow-node-meta' },
        h('span', null, '已拆解 · ' + stats.total + ' 个工作项'),
        h('span', null, stats.total > 0 ? Math.round((stats.done / stats.total) * 100) + '%' : '待拆解')),
      h(FlowSignal, { item: { state: stats.done >= stats.total && stats.total > 0 ? 'done' : (stats.running > 0 || stats.review > 0 ? 'running' : 'open') } }))
      const nodeFor = (position) => {
        const item = position.item
        const state = workItemDisplayState(item)
        const tone = v3ToneForItem(item)
        const classNames = ['smn-v3-flow-node', 'tone-' + tone]
        if (hasFocus && pathIds.has(item.id)) classNames.push('is-path')
        if (highlightId === item.id) classNames.push('is-focus')
        return h('button', {
          key: item.id,
          type: 'button',
          className: classNames.join(' '),
          style: { left: (position.x * 100) + '%', top: position.y + 'px' },
          'aria-pressed': selectedItemId === item.id ? 'true' : 'false',
          'aria-label': '查看工作项：' + item.title,
          'data-flow-item-id': item.id,
          onClick: () => onSelectItem(item.id),
          ...nodeFocusProps(item.id),
        },
        h('div', { className: 'smn-v3-flow-node-head' },
          h('span', { className: 'smn-v3-flow-badge' }, v3BadgeForItem(item)),
          h('span', { className: 'smn-v3-flow-node-title' }, item.title),
          h('span', { className: 'smn-v3-flow-node-state' }, state.label)),
        h('div', { className: 'smn-v3-flow-node-meta' },
          h('span', null, v3FlowMeta(item, seatsById, runsById)),
          h('span', null, item.requiresApproval ? '门禁' : '')),
        h(FlowSignal, { item }))
      }
      const totalLayers = positioned.flatMap(layer => layer.positions)
      const zoomPercent = Math.round(currentTransform.zoom * 100)
      const controls = !mobile
        ? h('div', { className: 'smn-v3-flow-controls', role: 'group', 'aria-label': '流程画布缩放与平移' },
            h('button', {
              type: 'button',
              className: 'smn-btn quiet',
              disabled: currentTransform.zoom <= FLOW_MIN_ZOOM + 0.001,
              'aria-label': '缩小流程',
              onClick: () => zoomBy(-0.1),
            }, '−'),
            h('span', { className: 'smn-v3-flow-zoom', 'aria-live': 'polite' }, zoomPercent + '%'),
            h('button', {
              type: 'button',
              className: 'smn-btn quiet',
              disabled: currentTransform.zoom >= FLOW_MAX_ZOOM - 0.001,
              'aria-label': '放大流程',
              onClick: () => zoomBy(0.1),
            }, '+'),
            h('button', {
              type: 'button',
              className: 'smn-btn quiet',
              disabled: currentTransform.zoom === 1 && currentTransform.x === 0 && currentTransform.y === 0,
              'aria-label': '重置流程视图',
              onClick: resetTransform,
            }, '重置'))
        : null
      return h('section', { className: 'smn-v3-card smn-v3-flow-card', 'aria-label': '目标流程' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '任务流程'),
          h('div', { className: 'smn-v3-flow-tools' },
            h('div', { className: 'smn-v3-card-hint' },
              h('span', { className: 'smn-v3-swatch', style: { display: 'inline-block', marginRight: '5px', background: 'var(--dsw-alias-brand-primary)' } }), '执行 ',
              h('span', { className: 'smn-v3-swatch', style: { display: 'inline-block', marginRight: '5px', marginLeft: '8px', background: 'var(--dsw-alias-state-warn-primary)' } }), '评审/协助 ',
              h('span', { className: 'smn-v3-swatch', style: { display: 'inline-block', marginRight: '5px', marginLeft: '8px', background: 'var(--dsw-alias-state-success-primary)' } }), '已完成'),
            controls)),
        h('p', { className: 'smn-v3-flow-gesture' }, '拖动空白处平移画布；悬停或选中节点高亮其依赖路径。'),
        h('div', {
          className: 'smn-v3-flow-viewport' + (dragging ? ' is-dragging' : ''),
          style: mobile ? undefined : { height: Math.max(240, height) + 'px' },
          onPointerDown: mobile ? undefined : onPointerDown,
          onPointerMove: mobile ? undefined : onPointerMove,
          onPointerUp: mobile ? undefined : onPointerEnd,
          onPointerCancel: mobile ? undefined : onPointerEnd,
          'aria-label': '目标流程画布',
          'data-flow-dragging': dragging ? 'true' : 'false',
        },
        h('div', {
          className: 'smn-v3-flow' + (hasFocus ? ' has-focus' : ''),
          style: mobile ? { minHeight: '0px' } : {
            minHeight: height + 'px',
            transform: 'translate(' + currentTransform.x + 'px, ' + currentTransform.y + 'px) scale(' + currentTransform.zoom + ')',
            transformOrigin: '50% 0%',
          },
          'data-flow-zoom': String(currentTransform.zoom),
          'data-flow-pan': currentTransform.x + ',' + currentTransform.y,
          'data-flow-highlight': highlightId ?? '',
        },
          h('svg', {
            className: 'smn-v3-flow-svg',
            viewBox: '0 0 100 ' + height,
            preserveAspectRatio: 'none',
            'aria-hidden': true,
          }, edges.map((edge, index) => h('path', {
            key: index,
            d: pathFor(edge),
            stroke: strokeFor(edge.tone),
            fill: 'none',
            className: edgeIsPath(edge) ? 'is-path' : undefined,
          }))),
          rootNode,
          totalLayers.map(nodeFor),
          totalLayers.length === 0
            ? h('p', { className: 'smn-v3-empty', style: { position: 'absolute', top: '104px', left: '0', right: '0', textAlign: 'center' } }, '这个目标还没有工作项。')
            : null),
        h('div', { className: 'smn-v3-flow-next' }, nextActionTextForTarget(objective, items, 0))))
    }

    function nextActionTextForTarget(objective, items, openCount) {
      const waiting = items.find(item => item.state === 'blocked' || item.state === 'waiting_human')
      if (waiting) return '下一步自动动作：等待你处理「' + waiting.title + '」的异常。'
      const reviewing = items.find(item => item.state === 'review')
      if (reviewing) return '下一步自动动作：等待评审席完成「' + reviewing.title + '」。'
      const running = items.find(item => item.state === 'running' || item.state === 'assigned')
      if (running) return '下一步自动动作：等待「' + running.title + '」的汇报，然后自动进入评审。'
      if (items.length === 0) return '下一步自动动作：为这个目标添加工作项，引擎会在依赖满足后自动分派。'
      if (items.every(item => item.state === 'done')) return '下一步自动动作：全部工作项已完成。'
      return '下一步自动动作：等待依赖满足后自动分派就绪工作项。'
    }

    function MemberDrawer({ seat, objective, items, runsById, openExceptions, onClose, onViewMode, onSelectItem }) {
      useEffect(() => {
        function onKeyDown(event) {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])
      const groups = v3MemberGroups(items, seat, runsById, openExceptions)
      return h('div', { className: 'smn-v3-drawer-backdrop', onClick: onClose },
        h('aside', {
          className: 'smn-v3-drawer',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'smn-v3-member-title',
          onClick: event => event.stopPropagation(),
        },
        h('div', { className: 'smn-v3-drawer-head' },
          h('div', { style: { minWidth: 0 } },
            h('div', { className: 'smn-v3-card-hint' }, '成员工作视图'),
            h('h2', { id: 'smn-v3-member-title', className: 'smn-v3-drawer-title' }, seat.label + ' · 在 ' + objective.title + ' 中的工作'),
            h('p', { className: 'smn-v3-drawer-sub' },
              roleLabelsText(seat.roles) + ' · 容量 ' + (seat.capacity?.maxRuns ?? 1) + ' / ' + (seat.capacity?.maxRuns ?? 1)
              + ' · 完成 ' + groups.done.length + ' / ' + groups.all.length)),
          h('button', { type: 'button', className: 'smn-btn quiet', autoFocus: true, onClick: onClose }, '关闭')),
        h('div', { className: 'smn-v3-drawer-body' },
          groups.groups.map(group => h('section', { key: group.id, className: 'smn-v3-drawer-section' },
            h('div', { className: 'smn-v3-drawer-section-head' },
              h('span', null, group.label),
              h('span', null, String(group.items.length))),
            group.items.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '暂无')
              : group.items.map(item => {
                  const tag = item.reviewerSeatId === seat.id && item.assigneeSeatId !== seat.id ? '评审' : '执行'
                  const state = workItemDisplayState(item)
                  return h('button', {
                    key: item.id,
                    type: 'button',
                    className: 'smn-v3-drawer-item',
                    onClick: () => { onSelectItem(item.id); onClose() },
                  },
                  h('span', { className: 'smn-v3-drawer-item-tag' }, tag),
                  h('span', { className: 'smn-v3-drawer-item-main' },
                    h('span', { className: 'smn-v3-drawer-item-title' }, item.title),
                    h('span', { className: 'smn-v3-drawer-item-meta' },
                      state.label + (waitingOnRowText(item) ? ' · ' + waitingOnRowText(item) : ''))))
                })))),
        h('div', { className: 'smn-v3-drawer-foot' },
          h('button', { type: 'button', className: 'smn-btn quiet', onClick: () => { onViewMode('flow'); onClose() } }, '在流程中查看'),
          h('button', { type: 'button', className: 'smn-btn quiet', onClick: () => { onViewMode('tree'); onClose() } }, '在任务树中查看'))))
    }

    function GoalsPage({
      core,
      loading,
      busy,
      error,
      notice,
      onRefresh,
      onCreateObjective,
      onAddWorkItem,
      onRetryPlan,
      onBindSeat,
      onAssign,
      onUpdateSeat,
      sessions,
      sessionsLoading,
      sessionsError,
      activity,
      createOpen = false,
      onCreateOpenChange,
      onGoTeam,
      onOpenItem,
      selectedObjectiveId = '',
      onSelectObjective,
      viewMode = 'flow',
      onViewModeChange,
      flowTransform,
      onFlowTransformChange,
      selectedItemId = null,
      onSelectItem,
    }) {
      const selectedId = selectedObjectiveId
      const [memberSeatId, setMemberSeatId] = useState(null)
      const [showCreate, setShowCreate] = useState(false)
      const [title, setTitle] = useState('')
      const [brief, setBrief] = useState('')
      const [risk, setRisk] = useState('medium')
      const [showWorkItemForm, setShowWorkItemForm] = useState(false)
      const [workTitle, setWorkTitle] = useState('')
      const [workAcceptance, setWorkAcceptance] = useState('')
      const [workPhase, setWorkPhase] = useState('')
      const [workRole, setWorkRole] = useState('')
      const [workTaskType, setWorkTaskType] = useState('')
      const [workPaths, setWorkPaths] = useState('')
      const [workActions, setWorkActions] = useState('')
      const errorBlock = error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null
      const noticeBlock = notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null
      const createVisible = createOpen || showCreate
      useEffect(() => {
        if (createOpen) setShowCreate(true)
      }, [createOpen])
      if (!core) {
        return h('div', { className: 'smn-v3-goal-page' },
          errorBlock,
          loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取目标与流程…') : null,
          !loading && !error ? h('div', { className: 'smn-v3-empty' }, '还没有可用的项目数据。') : null,
          error ? h('button', { className: 'smn-btn', type: 'button', disabled: busy || loading, onClick: onRefresh }, '重试') : null,
          noticeBlock)
      }
      const snapshot = core.snapshot ?? {}
      const project = core.project ?? snapshot.project ?? null
      const objectives = sortByCreatedAt(Object.values(snapshot.objectives ?? {}))
      const workItems = sortByCreatedAt(Object.values(snapshot.workItems ?? {}))
      const allSeats = sortByCreatedAt(Object.values(snapshot.seats ?? {}))
      const seats = allSeats.filter(seat => seat.state !== 'removed')
      const runs = Object.values(snapshot.runs ?? {})
      const runsById = new Map(runs.map(run => [run.id, run]))
      const verdicts = snapshot.verdicts ?? {}
      const seatsById = new Map(allSeats.map(seat => [seat.id, seat]))
      const workItemsById = new Map(workItems.map(item => [item.id, item]))
      const openExceptions = Object.values(snapshot.exceptions ?? {}).filter(exception => exception.state === 'open')
      const schedule = project?.schedule === 'paused' ? 'paused' : 'running'
      const selectedObjective = objectives.find(objective => objective.id === selectedId) ?? null
      const selectedItems = selectedObjective ? v3TargetItems(workItems, selectedObjective.id) : []
      const selectedStats = v3TargetStats(selectedItems)
      const selectedPlan = selectedObjective ? v3PlanForObjective(runs, selectedObjective.id) : null
      const planRoleIds = new Set((project?.roleCatalog ?? [])
        .filter(role => Array.isArray(role.capabilities) && role.capabilities.includes('plan'))
        .map(role => role.id))
      const hasCoordinatorSeat = seats.some(seat => (
        seat.state === 'bound'
        && seat.quarantined !== true
        && (seat.roles ?? []).some(roleId => planRoleIds.has(roleId))
      ))
      const activityEvents = selectedObjective ? v3ActivityForObjective(activity, selectedObjective.id, selectedItems, selectedObjective.title) : []
      const projectRoles = roleOptions(project, seats, { executionOnly: true })
      const memberSeat = memberSeatId ? seatsById.get(memberSeatId) ?? null : null
      const selectItem = id => {
        if (typeof onSelectItem === 'function') onSelectItem(id)
        else if (typeof onOpenItem === 'function') onOpenItem(id)
      }
      const changeViewMode = next => {
        if (typeof onViewModeChange === 'function') onViewModeChange(next)
      }
      const closeCreate = () => {
        setShowCreate(false)
        if (typeof onCreateOpenChange === 'function') onCreateOpenChange(false)
      }
      async function submitObjective(event) {
        event.preventDefault()
        if (busy || !title.trim()) return
        const ok = await onCreateObjective(title.trim(), brief.trim(), risk)
        if (ok) {
          setTitle('')
          setBrief('')
          setRisk('medium')
          closeCreate()
        }
      }
      async function submitWorkItem(event) {
        event.preventDefault()
        if (!selectedObjective || busy || !workTitle.trim() || !workAcceptance.trim()) return
        const ok = await onAddWorkItem(selectedObjective.id, {
          title: workTitle.trim(),
          acceptance: workAcceptance.trim(),
          phase: workPhase.trim() || null,
          requiredRole: workRole || null,
          taskType: workTaskType.trim() || null,
          paths: parseList(workPaths),
          actions: parseList(workActions),
        })
        if (ok) {
          setWorkTitle('')
          setWorkAcceptance('')
          setWorkPhase('')
          setWorkRole('')
          setWorkTaskType('')
          setWorkPaths('')
          setWorkActions('')
          setShowWorkItemForm(false)
        }
      }
      function eventText(event) {
        return (event.title ?? '') + (event.summary ? ' · ' + event.summary : '')
      }
      function renderTreeItem(item, depth = 0) {
        const children = workItems.filter(child => child.parentId === item.id)
        const state = workItemDisplayState(item)
        return h('li', { key: item.id },
          h('div', { className: 'smn-v3-tree-row' + (selectedItemId === item.id ? ' is-selected' : '') },
            h('div', { style: { minWidth: 0 } },
              h('button', {
                type: 'button',
                className: 'smn-v3-tree-title smn-link',
                onClick: () => selectItem(item.id),
              }, item.title),
              h('div', { className: 'smn-v3-tree-meta' },
                [state.label, waitingOnRowText(item), item.assigneeSeatId ? '执行 ' + (seatsById.get(item.assigneeSeatId)?.label ?? item.assigneeSeatId) : '', item.reviewerSeatId ? '评审 ' + (seatsById.get(item.reviewerSeatId)?.label ?? item.reviewerSeatId) : '', (item.dependencies ?? []).length ? '依赖 ' + item.dependencies.length : ''].filter(Boolean).join(' · '))),
            h('span', { className: 'smn-v3-tree-state' }, state.label)),
          children.length ? h('ul', { className: 'smn-v3-tree-list' }, children.map(child => renderTreeItem(child, depth + 1))) : null)
      }
      function renderTargetList() {
        return h('div', { className: 'smn-v3-goal-page' },
          errorBlock,
          noticeBlock,
          h('section', { className: 'smn-v3-card' },
            h('div', { className: 'smn-v3-card-head' },
              h('div', {},
                h('h2', { className: 'smn-v3-section-title', style: { margin: 0, fontSize: '16px' } }, '目标'),
                h('p', { className: 'smn-v3-card-hint', style: { margin: '4px 0 0' } }, '绑定具备规划能力的协调者席位后，新目标会自动拆解并分派；没有协调者时仍可手动添加工作项。')),
              h('button', { type: 'button', className: 'smn-btn primary', onClick: () => { setShowCreate(true); if (typeof onCreateOpenChange === 'function') onCreateOpenChange(true) } }, '新目标')),
            createVisible ? h('form', { className: 'smn-v3-form-card', onSubmit: submitObjective },
              h('div', { className: 'smn-v3-form-grid' },
                h('label', { className: 'smn-project-field' },
                  h('span', { className: 'smn-project-field-label' }, '目标标题'),
                  h('input', { className: 'smn-input', value: title, maxLength: 160, disabled: busy, placeholder: '例如：ERP-12 发布验收', 'aria-label': '目标标题', onChange: event => setTitle(event.target.value) })),
                h('label', { className: 'smn-project-field' },
                  h('span', { className: 'smn-project-field-label' }, '风险级别'),
                  h('select', { className: 'smn-select', value: risk, disabled: busy, 'aria-label': '目标风险级别', onChange: event => setRisk(event.target.value) },
                    RISK_OPTIONS.map(option => h('option', { key: option.id, value: option.id }, option.label)))),
                h('div', { style: { display: 'flex', gap: '8px' } },
                  h('button', { className: 'smn-btn primary', type: 'submit', disabled: busy || !title.trim() }, busy ? '创建中…' : '创建目标'),
                  h('button', { className: 'smn-btn quiet', type: 'button', disabled: busy, onClick: closeCreate }, '取消'))),
              h('p', { className: 'smn-v3-empty' }, '说明（可选）'),
              h('input', { className: 'smn-input', style: { width: '100%', marginTop: '6px' }, value: brief, maxLength: 4000, disabled: busy, placeholder: '写清要达成的结果', 'aria-label': '目标说明', onChange: event => setBrief(event.target.value) })) : null,
            objectives.length === 0
              ? (loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取目标…') : h('div', { className: 'smn-v3-empty' }, '还没有目标。创建第一个目标，开始拆解工作项。'))
              : h('div', { className: 'smn-v3-goal-list' }, objectives.map(objective => {
                  const targetItems = v3TargetItems(workItems, objective.id)
                  const targetStats = v3TargetStats(targetItems)
                  const targetPlan = v3PlanForObjective(runs, objective.id)
                  const latestEvent = v3ActivityForObjective(activity, objective.id, targetItems, objective.title).slice(-1)[0]
                  return h('button', {
                    key: objective.id,
                    type: 'button',
                    className: 'smn-v3-goal-row',
                    onClick: () => { if (typeof onSelectObjective === 'function') onSelectObjective(objective.id); setMemberSeatId(null) },
                  },
                  h('span', { className: 'smn-v3-goal-row-title' }, objective.title),
                  h('span', { className: 'smn-v3-goal-row-progress' }, v3TargetStatus(targetStats, targetPlan) + ' · ' + targetStats.done + ' / ' + targetStats.total),
                  h('span', { className: 'smn-v3-goal-row-meta' }, (objective.brief ? objective.brief + ' · ' : '') + (latestEvent ? formatClock(latestEvent.at) + ' ' + eventText(latestEvent) : '暂无流转记录')))
                }))),
          onGoTeam && seats.length === 0 ? h('div', null, h('button', { type: 'button', className: 'smn-btn quiet', onClick: onGoTeam }, '到团队页绑定会话')) : null)
      }
      if (!selectedObjective) return renderTargetList()
      const itemIds = new Set(selectedItems.map(item => item.id))
      const roots = selectedItems.filter(item => !item.parentId || !itemIds.has(item.parentId))
      const openForObjective = openExceptions.filter(exception => itemIds.has(exception.workItemId))
      let planStatusKind = null
      let planTitle = ''
      let planMeta = ''
      let planHint = ''
      let planAction = null
      if (selectedPlan?.active) {
        const planRun = selectedPlan.active
        const seat = seatsById.get(planRun.seatId)
        planStatusKind = 'active'
        planTitle = '协调者正在拆解目标'
        planMeta = (seat?.label ?? '协调者') + ' · ' + (RUN_STATE[planRun.state]?.label ?? planRun.state)
          + ' · 第 ' + (planRun.attemptNo ?? 1) + ' 次规划'
          + ((planRun.planRejections ?? 0) > 0 ? ' · 已拒绝 ' + planRun.planRejections + ' 次' : '')
        planHint = '计划接受后会自动创建工作项并按策略分派；当前计划运行不会被中断。'
      } else if (selectedPlan?.failed) {
        const failed = selectedPlan.failed
        const issues = Array.isArray(failed.lastPlanIssues) ? failed.lastPlanIssues : []
        planStatusKind = 'failed'
        planTitle = '规划未完成'
        planMeta = (failed.error?.message ?? '计划校验失败')
          + ((failed.planRejections ?? 0) > 0 ? ' · 已拒绝 ' + failed.planRejections + ' 次' : '')
        planHint = issues.length > 0
          ? '最近问题：' + (issues[0].path ? issues[0].path + ' — ' : '') + issues[0].message
          : '可重试规划，新的计划运行会交给可用的协调者席位。'
        planAction = h('button', {
          type: 'button',
          className: 'smn-btn',
          disabled: busy,
          onClick: () => { if (typeof onRetryPlan === 'function') void onRetryPlan(selectedObjective.id) },
        }, '重试规划')
      } else if (selectedItems.length === 0) {
        if (schedule === 'paused') {
          planStatusKind = 'paused'
          planTitle = '自动推进已暂停'
          planHint = '恢复项目后会自动启动协调者规划。'
        } else if (!hasCoordinatorSeat) {
          planStatusKind = 'no-coordinator'
          planTitle = '等待协调者席位'
          planHint = '在团队页绑定具备规划能力的协调者会话后会自动拆解；也可以手动添加工作项。'
        } else {
          planStatusKind = 'waiting'
          planTitle = '等待协调者规划'
          planHint = '目标创建后会自动开始规划。'
        }
      }
      const planStatusCard = planStatusKind !== null && (selectedItems.length === 0 || planStatusKind === 'active' || planStatusKind === 'failed')
        ? h('section', { className: 'smn-v3-card', 'aria-label': '规划状态', 'data-plan-status': planStatusKind },
            h('div', { className: 'smn-v3-card-head' },
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'smn-v3-card-title' }, planTitle),
                planMeta ? h('div', { className: 'smn-v3-card-hint' }, planMeta) : null),
              planAction),
            h('p', { className: 'smn-v3-empty', style: { margin: '8px 0 0' } }, planHint))
        : null
      return h('div', { className: 'smn-v3-goal-page' },
        errorBlock,
        noticeBlock,
        h('div', { className: 'smn-v3-target-head' },
          h('div', { style: { minWidth: 0 } },
            h('button', { type: 'button', className: 'smn-btn quiet', style: { paddingLeft: 0 }, onClick: () => { if (typeof onSelectObjective === 'function') onSelectObjective(''); setMemberSeatId(null) } }, '← 目标'),
            h('h2', { className: 'smn-v3-target-title' }, selectedObjective.title),
            h('p', { className: 'smn-v3-target-meta' },
              (selectedObjective.brief ? selectedObjective.brief + ' · ' : '')
              + v3TargetStatus(selectedStats, selectedPlan) + ' · ' + selectedStats.total + ' 个工作项 · ' + (schedule === 'paused' ? '自动推进已暂停' : '自动推进中'))),
          h('div', { className: 'smn-v3-card-actions' },
            h('button', { type: 'button', className: 'smn-btn quiet', onClick: () => setShowWorkItemForm(value => !value) }, showWorkItemForm ? '取消添加' : '添加工作项'),
            h('button', { type: 'button', className: 'smn-btn quiet', onClick: onRefresh, disabled: busy || loading }, loading ? '刷新中…' : '刷新'))),
        planStatusCard,
        h('section', { className: 'smn-v3-card' },
          h('div', { className: 'smn-v3-stat-grid' },
            [['工作项', selectedStats.total, 'total'], ['执行中', selectedStats.running, 'brand'], ['待评审', selectedStats.review, 'warn'], ['需协助', selectedStats.blocked, 'warn'], ['待安排', selectedStats.pending, 'neutral'], ['已完成', selectedStats.done, 'success']].map(entry => h('div', { key: entry[0], className: 'smn-v3-stat' },
              h('div', { className: 'smn-v3-stat-label' }, h('span', { className: 'smn-wb-dot tone-' + entry[2], 'aria-hidden': true }), entry[0]),
              h('div', { className: 'smn-v3-stat-value' }, String(entry[1]))))),
          h('div', { style: { marginTop: '14px' } },
            h('div', { className: 'smn-v3-card-hint', style: { marginBottom: '6px' } }, '参与成员'),
            seats.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '还没有席位。绑定会话后，成员的当前工作会显示在这里。')
              : h('div', { className: 'smn-v3-member-strip' }, seats.map(seat => {
                  const groups = v3MemberGroups(selectedItems, seat, runsById, openExceptions)
                  return h('button', { key: seat.id, type: 'button', className: 'smn-v3-member-card', onClick: () => setMemberSeatId(seat.id) },
                    h('span', { className: 'smn-v3-member-avatar', 'aria-hidden': true }, seat.label.slice(0, 1)),
                    h('span', { className: 'smn-v3-member-info' },
                      h('span', { className: 'smn-v3-member-name' }, seat.label),
                      h('span', { className: 'smn-v3-member-meta' }, roleLabelsText(seat.roles) + ' · 当前 ' + groups.open + ' · 完成 ' + groups.done.length)))
                })))),
        showWorkItemForm ? h('form', { className: 'smn-v3-form-card', onSubmit: submitWorkItem },
          h('div', { className: 'smn-v3-form-grid' },
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '工作项标题'),
              h('input', { className: 'smn-input', value: workTitle, maxLength: 160, disabled: busy, placeholder: '例如：后端接口适配', 'aria-label': '工作项标题', onChange: event => setWorkTitle(event.target.value) })),
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '验收标准'),
              h('input', { className: 'smn-input', value: workAcceptance, maxLength: 500, disabled: busy, placeholder: '可检查的验收标准', 'aria-label': '验收标准', onChange: event => setWorkAcceptance(event.target.value) })),
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '任务类型（可选）'),
              h('input', { className: 'smn-input', value: workTaskType, maxLength: 80, disabled: busy, placeholder: '留空按标题自动识别；如 deploy、refactor', 'aria-label': '任务类型', onChange: event => setWorkTaskType(event.target.value) })),
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '涉及路径（可选）'),
              h('input', { className: 'smn-input', value: workPaths, maxLength: 600, disabled: busy, placeholder: '逗号分隔的项目内相对路径，如 src/api/*', 'aria-label': '涉及路径', onChange: event => setWorkPaths(event.target.value) })),
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '涉及动作（可选）'),
              h('input', { className: 'smn-input', value: workActions, maxLength: 600, disabled: busy, placeholder: '逗号分隔，如 write, deploy', 'aria-label': '涉及动作', onChange: event => setWorkActions(event.target.value) })),
            h('label', { className: 'smn-project-field' },
              h('span', { className: 'smn-project-field-label' }, '阶段（可选）'),
              h('input', { className: 'smn-input', value: workPhase, maxLength: 80, disabled: busy, placeholder: '如 design、build', 'aria-label': '阶段', onChange: event => setWorkPhase(event.target.value) })),
            h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end' } },
              h('select', { className: 'smn-select', value: workRole, disabled: busy, 'aria-label': '角色要求', onChange: event => setWorkRole(event.target.value) },
                h('option', { value: '' }, '不限角色'), projectRoles.map(role => h('option', { key: role, value: role }, roleLabel(role)))),
              h('button', { className: 'smn-btn', type: 'submit', disabled: busy || !workTitle.trim() || !workAcceptance.trim() }, '添加')))) : null,
        h('div', { className: 'smn-v3-target-head' },
          h('div', { className: 'smn-v3-card-actions' },
            h('button', { type: 'button', className: 'smn-btn quiet', 'aria-pressed': viewMode === 'flow', onClick: () => changeViewMode('flow') }, '流程'),
            h('button', { type: 'button', className: 'smn-btn quiet', 'aria-pressed': viewMode === 'tree', onClick: () => changeViewMode('tree') }, '任务树'))),
        viewMode === 'flow'
          ? h(TargetFlow, {
              objective: selectedObjective,
              items: selectedItems,
              seatsById,
              runsById,
              selectedItemId,
              onSelectItem: selectItem,
              transform: flowTransform,
              onTransformChange: onFlowTransformChange,
            })
          : h('section', { className: 'smn-v3-card', 'aria-label': '任务树' },
              h('div', { className: 'smn-v3-card-head' },
                h('div', { className: 'smn-v3-card-title' }, '任务树'),
                h('div', { className: 'smn-v3-card-hint' }, selectedStats.total + ' 个工作项')),
              roots.length === 0
                ? h('p', { className: 'smn-v3-empty' }, '这个目标还没有工作项。')
                : h('ul', { className: 'smn-v3-tree' }, roots.map(root => renderTreeItem(root)))),
        h('div', { className: 'smn-v3-detail-grid' },
          h('section', { className: 'smn-v3-card', 'aria-label': '流转记录' },
            h('div', { className: 'smn-v3-card-head' },
              h('div', { className: 'smn-v3-card-title' }, '流转记录'),
              h('div', { className: 'smn-v3-card-hint' }, '最近 ' + activityEvents.length + ' 条')),
            activityEvents.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '还没有流转记录。')
              : h('ol', { className: 'smn-v3-event-list' }, activityEvents.slice(-7).map(event => h('li', { key: event.seq ?? event.at },
                  h('span', { className: 'smn-v3-event-time' }, formatClock(event.at)),
                  h('span', { className: 'smn-v3-event-action' }, event.title ?? event.type),
                  h('span', null, event.summary ?? ''))))),
          h('section', { className: 'smn-v3-card', 'aria-label': '流程规则' },
            h('div', { className: 'smn-v3-card-head' },
              h('div', { className: 'smn-v3-card-title' }, '流程规则'),
              h('div', { className: 'smn-v3-card-hint' }, '自动推进')),
            h('ul', { className: 'smn-v3-rule-list' },
              [['brand', '执行完成', ' → 自动评审；评审由独立席位完成，默认不通过则返工'],
                ['success', '评审通过', ' → 完成并解锁后继；高风险过发布门禁'],
                ['warn', '评审驳回', ' → 带发现返工'],
                ['neutral', '依赖满足', ' → ' + (snapshot.policy?.assignment?.mode === 'claim' ? '等待席位领取（当前为 claim 模式）' : '事件驱动自动分派' + (snapshot.policy?.assignment?.mode === 'manual' ? '（当前为手动分派）' : '（无需人工点击）'))],
                ['warn', '超时或未汇报', ' → 先催办；重试耗尽或会话终态无汇报后升级']].map((rule, index) => h('li', { key: index },
                h('span', { className: 'smn-wb-dot tone-' + rule[0], 'aria-hidden': true }),
                h('span', null, h('b', null, rule[1]), rule[2])))))),
        memberSeat ? h(MemberDrawer, {
          seat: memberSeat,
          objective: selectedObjective,
          items: selectedItems,
          runsById,
          openExceptions,
          onClose: () => setMemberSeatId(null),
          onViewMode: changeViewMode,
          onSelectItem: selectItem,
        }) : null)
    }

    function TeamPage({
      core,
      loading,
      busy,
      error,
      sessions,
      sessionsLoading,
      sessionsError,
      onBindSeat,
      onUpdateSeat,
      onRotateSeat,
      onCreateSeat,
      onUnbindSeat,
      onRefresh,
    }) {
      const [search, setSearch] = useState('')
      const [roleFilter, setRoleFilter] = useState('all')
      const [pickerOpen, setPickerOpen] = useState(false)
      const [pickerSearch, setPickerSearch] = useState('')
      const [selectedSessionId, setSelectedSessionId] = useState('')
      const [seatLabel, setSeatLabel] = useState('')
      const [rolesText, setRolesText] = useState('成员')
      const [selectedSeatId, setSelectedSeatId] = useState(null)
      const [editRolesText, setEditRolesText] = useState('')
      const [editCapacity, setEditCapacity] = useState('1')
      const [rotateConfirm, setRotateConfirm] = useState(false)
      const [unbindConfirm, setUnbindConfirm] = useState(false)
      const [createOpen, setCreateOpen] = useState(false)
      const [createLabel, setCreateLabel] = useState('')
      const [createRolesText, setCreateRolesText] = useState('成员')
      const [createTitle, setCreateTitle] = useState('')
      const [createPreset, setCreatePreset] = useState('')
      const errorBlock = error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null
      if (!core) {
        return h('div', { className: 'smn-v3-team-page' },
          errorBlock,
          loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取团队…') : null,
          !loading && !error ? h('div', { className: 'smn-v3-empty' }, '还没有可用的项目数据。') : null)
      }
      const snapshot = core.snapshot ?? {}
      const allSeats = sortByCreatedAt(Object.values(snapshot.seats ?? {}))
      const seats = allSeats.filter(seat => seat.state !== 'removed')
      const currentProjectId = snapshot.project?.id ?? null
      const agentPresets = Array.isArray(core.agentPresets) ? core.agentPresets : []
      const objectivesById = new Map(Object.values(snapshot.objectives ?? {}).map(objective => [objective.id, objective]))
      const sessionItems = sessions?.items ?? []
      const availableSessionItems = sessionItems.filter(session => !session.archived)
      const sessionById = new Map(sessionItems.map(session => [session.sessionId, session]))
      const boundSessionIds = new Set(seats.map(seat => seat.sessionId))
      function sessionBindingInfo(session) {
        const binding = session.matrixBinding
        if (binding?.status === 'conflict') {
          return {
            unavailable: '跨项目绑定冲突',
            tag: '冲突',
            note: '跨项目绑定冲突（' + (binding.projects?.length ?? 0) + ' 个项目）',
          }
        }
        if (binding?.status === 'bound') {
          if (binding.projectId === currentProjectId) {
            return { unavailable: '已在本项目绑定', tag: '已绑定', note: '已在本项目绑定' }
          }
          const projectName = binding.projectName || binding.projectId
          return {
            unavailable: '已绑定到其他项目',
            tag: '其他项目',
            note: '已绑定到其他项目：' + projectName,
          }
        }
        if (boundSessionIds.has(session.sessionId)) {
          return { unavailable: '已在本项目绑定', tag: '已绑定', note: '已在本项目绑定' }
        }
        return { unavailable: null, tag: '选择', note: '' }
      }
      const activeRuns = Object.values(snapshot.runs ?? {}).filter(run => ACTIVE_RUN_STATES.has(run.state))
      const activeRunsBySeat = new Map()
      for (const run of activeRuns) activeRunsBySeat.set(run.seatId, (activeRunsBySeat.get(run.seatId) ?? 0) + 1)
      const roleChoices = [...new Set(seats.flatMap(seat => seat.roles ?? []))].sort()
      const selectedSession = selectedSessionId ? sessionById.get(selectedSessionId) ?? null : null
      const selectedSeat = selectedSeatId ? seats.find(seat => seat.id === selectedSeatId) ?? null : null
      const normalizedSearch = search.trim().toLowerCase()
      const filteredSeats = seats.filter(seat => {
        if (roleFilter !== 'all' && !(seat.roles ?? []).includes(roleFilter)) return false
        if (!normalizedSearch) return true
        const session = sessionById.get(seat.sessionId)
        const sessionTitle = session?.projections?.values?.title ?? ''
        return [seat.label, seat.sessionId, sessionTitle, ...(seat.roles ?? []), roleLabelsText(seat.roles)]
          .join(' ')
          .toLowerCase()
          .includes(normalizedSearch)
      })
      const candidates = availableSessionItems.filter(session => !session.parentSessionId && !session.origin)
      const normalizedPicker = pickerSearch.trim().toLowerCase()
      const filteredCandidates = candidates.filter(session => {
        if (!normalizedPicker) return true
        const title = session?.projections?.values?.title ?? ''
        return [title, session.sessionId, session.running ? '运行中' : ''].join(' ').toLowerCase().includes(normalizedPicker)
      })
      const selectedSeatRuns = selectedSeat
        ? activeRuns.filter(run => run.seatId === selectedSeat.id)
        : []
      const selectedSeatBlockingItems = selectedSeat
        ? Object.values(snapshot.workItems ?? {}).filter(item => (
            !MOBILE_FINISHED_STATES.has(item.state)
            && (item.assigneeSeatId === selectedSeat.id || item.reviewerSeatId === selectedSeat.id)
          ))
        : []
      const sessionTitle = session => session?.projections?.values?.title ?? ''

      async function bindSeat(event) {
        event.preventDefault()
        if (!selectedSessionId || !seatLabel.trim() || roleListFromInput(rolesText).length === 0 || busy) return
        const ok = await onBindSeat({ sessionId: selectedSessionId, label: seatLabel.trim(), roles: roleListFromInput(rolesText) })
        if (ok) {
          setSelectedSessionId('')
          setSeatLabel('')
          setRolesText('成员')
        }
      }

      function selectSession(session) {
        if (sessionBindingInfo(session).unavailable !== null) return
        setSelectedSessionId(session.sessionId)
        setPickerOpen(false)
        setPickerSearch('')
        if (!seatLabel.trim()) setSeatLabel(sessionTitle(session))
      }

      function openSeat(seat) {
        setSelectedSeatId(seat.id)
        setEditRolesText(roleLabelsText(seat.roles ?? []))
        setEditCapacity(String(seat.capacity?.maxRuns ?? 1))
        setRotateConfirm(false)
        setUnbindConfirm(false)
      }

      async function saveSeat(event) {
        event.preventDefault()
        if (!selectedSeat) return
        const roles = roleListFromInput(editRolesText)
        const maxRuns = Number(editCapacity)
        if (roles.length === 0 || !Number.isSafeInteger(maxRuns) || maxRuns < 1 || busy) return
        const ok = await onUpdateSeat({ seatId: selectedSeat.id, roles, maxRuns })
        if (ok) setSelectedSeatId(null)
      }

      function closeOverlay() {
        if (busy) return
        setPickerOpen(false)
        setPickerSearch('')
        setRotateConfirm(false)
        setUnbindConfirm(false)
        setCreateOpen(false)
        setSelectedSeatId(null)
      }

      async function rotateSelectedSeat() {
        if (!selectedSeat || busy || selectedSeatRuns.length > 0) return
        const ok = await onRotateSeat({ seatId: selectedSeat.id })
        if (ok) setRotateConfirm(false)
      }

      function openCreate() {
        setCreateLabel('')
        setCreateRolesText('成员')
        setCreateTitle('')
        setCreatePreset('')
        setCreateOpen(true)
      }

      async function createSeat(event) {
        event.preventDefault()
        const label = createLabel.trim()
        const roles = roleListFromInput(createRolesText)
        if (!label || roles.length === 0 || busy) return
        const ok = await onCreateSeat({
          label,
          roles,
          title: createTitle.trim() || undefined,
          agentPreset: createPreset || undefined,
        })
        if (ok) {
          setCreateOpen(false)
          setCreateLabel('')
          setCreateRolesText('成员')
          setCreateTitle('')
          setCreatePreset('')
        }
      }

      async function unbindSelectedSeat() {
        if (!selectedSeat || busy || selectedSeatRuns.length > 0 || selectedSeatBlockingItems.length > 0) return
        const ok = await onUnbindSeat({ seatId: selectedSeat.id, sessionId: selectedSeat.sessionId })
        if (ok) {
          setUnbindConfirm(false)
          setSelectedSeatId(null)
        }
      }

      return h('div', { className: 'smn-v3-team-page' },
        h('section', { className: 'smn-v3-card' },
          h('div', { className: 'smn-v3-card-head' },
            h('div', {},
              h('h2', { className: 'smn-v3-section-title', style: { margin: 0, fontSize: '16px' } }, '团队'),
              h('p', { className: 'smn-v3-card-hint', style: { margin: '4px 0 0' } }, '选择或新建普通 DSH 会话绑定为席位；角色与容量在席位详情中维护。解绑保留席位记录与会话历史。')),
            h('div', { className: 'smn-v3-card-actions' },
              h('button', { type: 'button', className: 'smn-btn primary', disabled: busy, onClick: () => setPickerOpen(true) }, '选择会话'),
              h('button', { type: 'button', className: 'smn-btn', disabled: busy, onClick: openCreate }, '新建会话'),
              h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy || loading, onClick: onRefresh }, loading ? '刷新中…' : '刷新'))),
          h('form', { className: 'smn-v3-team-bind', onSubmit: bindSeat },
            h('div', { className: 'smn-v3-team-session' },
              selectedSession
                ? h(React.Fragment, null,
                    '已选会话：',
                    h('strong', null, sessionTitle(selectedSession) || '未命名会话'),
                    h('span', null, shortSessionId(selectedSession.sessionId)))
                : h(React.Fragment, null, '尚未选择会话；先点击“选择会话”。'),
              sessionsError ? h('span', { className: 'smn-project-error', role: 'alert' }, sessionsError) : null),
            h('div', { className: 'smn-v3-team-bind-grid' },
              h('label', { className: 'smn-project-field' },
                h('span', { className: 'smn-project-field-label' }, '席位名称'),
                h('input', { className: 'smn-input', value: seatLabel, maxLength: 80, disabled: busy, placeholder: '例如：后端 1', 'aria-label': '席位名称', onChange: event => setSeatLabel(event.target.value) })),
              h('label', { className: 'smn-project-field' },
                h('span', { className: 'smn-project-field-label' }, '角色（逗号分隔）'),
                h('input', { className: 'smn-input', value: rolesText, maxLength: 200, disabled: busy, placeholder: '后端, 评审', 'aria-label': '席位角色', onChange: event => setRolesText(event.target.value) })),
              h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end' } },
                h('button', { className: 'smn-btn', type: 'submit', disabled: busy || !selectedSessionId || !seatLabel.trim() || roleListFromInput(rolesText).length === 0 }, '绑定席位'))),
            sessionsLoading ? h('p', { className: 'smn-v3-empty' }, '正在读取 DSH 会话…') : null,
            !sessionsLoading && !sessionsError && candidates.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '当前没有可绑定的普通 DSH 会话。')
              : null)),
        h('section', { className: 'smn-v3-card' },
          h('div', { className: 'smn-v3-card-head' },
            h('div', { className: 'smn-v3-card-title' }, '席位列表'),
            h('div', { className: 'smn-v3-card-hint' }, filteredSeats.length + ' / ' + seats.length + ' 个席位')),
          h('div', { className: 'smn-v3-team-toolbar' },
            h('input', { className: 'smn-input', type: 'search', value: search, placeholder: '搜索席位、角色或会话', 'aria-label': '搜索席位', onChange: event => setSearch(event.target.value) }),
            h('select', { className: 'smn-select', value: roleFilter, 'aria-label': '按角色筛选席位', onChange: event => setRoleFilter(event.target.value) },
              h('option', { value: 'all' }, '全部角色'),
              roleChoices.map(role => h('option', { key: role, value: role }, roleLabel(role))))),
          filteredSeats.length === 0
            ? h('p', { className: 'smn-v3-empty' }, seats.length === 0 ? '还没有席位。点击“选择会话”或“新建会话”创建第一个席位。' : '没有符合筛选条件的席位。')
            : filteredSeats.map(seat => {
                const session = sessionById.get(seat.sessionId)
                return h('button', {
                  key: seat.id,
                  type: 'button',
                  className: 'smn-v3-team-row',
                  onClick: () => openSeat(seat),
                },
                h('span', { className: 'smn-v3-team-row-main' },
                  h('span', { className: 'smn-v3-team-row-title' }, seat.label),
                  h('span', { className: 'smn-v3-team-row-meta' },
                    roleLabelsText(seat.roles) + ' · 容量 ' + (seat.capacity?.maxRuns ?? 1)
                    + ' · ' + (seat.quarantined ? '隔离中' : '可用')
                    + ' · ' + (sessionTitle(session) || shortSessionId(seat.sessionId)))),
                h('span', { className: 'smn-v3-team-row-side' }, '执行中 ' + (activeRunsBySeat.get(seat.id) ?? 0) + ' · 详情'))
              })),
        pickerOpen
          ? h('div', { className: 'smn-v3-drawer-backdrop smn-team-drawer-backdrop', onClick: closeOverlay },
              h('aside', {
                className: 'smn-v3-drawer smn-team-drawer',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'smn-team-picker-title',
                onClick: event => event.stopPropagation(),
              },
              h('div', { className: 'smn-v3-drawer-head' },
                h('div', { style: { minWidth: 0 } },
                  h('div', { className: 'smn-v3-card-hint' }, '团队 / 选择会话'),
                  h('h2', { id: 'smn-team-picker-title', className: 'smn-v3-drawer-title' }, '选择普通 DSH 会话'),
                  h('p', { className: 'smn-v3-drawer-sub' }, '只列出普通会话；已在本项目或其他项目绑定的会话会标注并禁止选择，父级/来源会话不会出现在列表。')),
                h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, autoFocus: true, onClick: closeOverlay }, '关闭')),
              h('div', { className: 'smn-v3-drawer-body' },
                h('input', { className: 'smn-input', style: { width: '100%', minHeight: '36px' }, type: 'search', value: pickerSearch, placeholder: '搜索会话标题或 ID', 'aria-label': '搜索会话', onChange: event => setPickerSearch(event.target.value) }),
                sessionsLoading
                  ? h('p', { className: 'smn-v3-empty' }, '正在读取 DSH 会话…')
                  : filteredCandidates.length === 0
                    ? h('p', { className: 'smn-v3-empty' }, candidates.length === 0 ? '当前 DSH 中没有可绑定的普通会话。先在 DSH 中新建一个会话，再回到这里刷新。' : '没有匹配的会话。')
                    : h('div', { className: 'smn-v3-picker-list' }, filteredCandidates.map(session => {
                        const bindingInfo = sessionBindingInfo(session)
                        return h('button', {
                          key: session.sessionId,
                          type: 'button',
                          className: 'smn-v3-drawer-item',
                          disabled: bindingInfo.unavailable !== null || busy,
                          onClick: () => selectSession(session),
                        },
                        h('span', { className: 'smn-v3-drawer-item-tag' }, bindingInfo.tag),
                        h('span', { className: 'smn-v3-drawer-item-main' },
                          h('span', { className: 'smn-v3-drawer-item-title' }, sessionTitle(session) || '未命名会话'),
                          h('span', { className: 'smn-v3-drawer-item-meta' },
                            shortSessionId(session.sessionId)
                            + (session.running ? ' · 运行中' : '')
                            + (bindingInfo.note ? ' · ' + bindingInfo.note : ''))))
                      })))))
          : null,
        createOpen
          ? h('div', { className: 'smn-v3-drawer-backdrop smn-team-drawer-backdrop', onClick: closeOverlay },
              h('aside', {
                className: 'smn-v3-drawer smn-team-drawer',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'smn-team-create-title',
                onClick: event => event.stopPropagation(),
              },
              h('div', { className: 'smn-v3-drawer-head' },
                h('div', { style: { minWidth: 0 } },
                  h('div', { className: 'smn-v3-card-hint' }, '团队 / 新建会话'),
                  h('h2', { id: 'smn-team-create-title', className: 'smn-v3-drawer-title' }, '新建普通 DSH 会话'),
                  h('p', { className: 'smn-v3-drawer-sub' }, '在项目工作区创建一个新的普通顶层会话（可选标题与 DSH 预设），成功后立即绑定为席位；不是 Fork 或子 Agent。绑定或标题设置失败时新会话会被自动归档清理。')),
                h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, autoFocus: true, onClick: closeOverlay }, '关闭')),
              h('div', { className: 'smn-v3-drawer-body' },
                h('form', { className: 'smn-v3-form-card', onSubmit: createSeat },
                  h('div', { className: 'smn-v3-form-grid' },
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '席位名称'),
                      h('input', { className: 'smn-input', value: createLabel, maxLength: 80, disabled: busy, placeholder: '例如：后端 3', 'aria-label': '新会话席位名称', onChange: event => setCreateLabel(event.target.value) })),
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '角色（逗号分隔）'),
                      h('input', { className: 'smn-input', value: createRolesText, maxLength: 200, disabled: busy, placeholder: '后端, 评审', 'aria-label': '新会话席位角色', onChange: event => setCreateRolesText(event.target.value) })),
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '会话标题（可选）'),
                      h('input', { className: 'smn-input', value: createTitle, maxLength: 80, disabled: busy, placeholder: '留空时使用席位名称', 'aria-label': '新会话标题', onChange: event => setCreateTitle(event.target.value) })),
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, 'DSH 预设（可选）'),
                      h('select', {
                        className: 'smn-select',
                        value: createPreset,
                        disabled: busy,
                        'aria-label': '新会话 DSH 预设',
                        onChange: event => setCreatePreset(event.target.value),
                      },
                      h('option', { value: '' }, '自动：按角色同名预设'),
                      agentPresets.map(preset => h('option', {
                        key: preset.id,
                        value: preset.id,
                        disabled: typeof preset.broken === 'string' && preset.broken.length > 0,
                      }, preset.name + (preset.isDefault ? '（默认）' : '') + (preset.broken ? '（不可用）' : ''))))),
                    h('button', { className: 'smn-btn', type: 'submit', disabled: busy || !createLabel.trim() || roleListFromInput(createRolesText).length === 0 }, '创建并绑定'))),
                h('p', { className: 'smn-v3-empty' }, '新会话创建在项目工作区；标题默认取席位名称；预设留空时按角色同名自动匹配，无同名预设时回退到项目策略预设，再回退到 DSH 默认。创建后可在席位详情中继续调整角色和容量。'))))
          : null,
        selectedSeat
          ? h('div', { className: 'smn-v3-drawer-backdrop smn-team-drawer-backdrop', onClick: closeOverlay },
              h('aside', {
                className: 'smn-v3-drawer smn-team-drawer',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-labelledby': 'smn-team-seat-title',
                onClick: event => event.stopPropagation(),
              },
              h('div', { className: 'smn-v3-drawer-head' },
                h('div', { style: { minWidth: 0 } },
                  h('div', { className: 'smn-v3-card-hint' }, '团队 / 席位详情'),
                  h('h2', { id: 'smn-team-seat-title', className: 'smn-v3-drawer-title' }, selectedSeat.label),
                  h('p', { className: 'smn-v3-drawer-sub' },
                    roleLabelsText(selectedSeat.roles) + ' · 容量 ' + (selectedSeat.capacity?.maxRuns ?? 1)
                    + ' · ' + (selectedSeat.quarantined ? '隔离中' : '可用'))),
                h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, autoFocus: true, onClick: closeOverlay }, '关闭')),
              h('div', { className: 'smn-v3-drawer-body' },
                h('div', { className: 'smn-v3-meta-grid' },
                  h('div', { className: 'smn-v3-meta-row' },
                    h('span', { className: 'smn-v3-meta-label' }, '完整会话 ID'),
                    h('span', { className: 'smn-v3-meta-value' }, selectedSeat.sessionId)),
                  h('div', { className: 'smn-v3-meta-row' },
                    h('span', { className: 'smn-v3-meta-label' }, '会话标题'),
                    h('span', { className: 'smn-v3-meta-value' }, sessionTitle(sessionById.get(selectedSeat.sessionId)) || '—')),
                  h('div', { className: 'smn-v3-meta-row' },
                    h('span', { className: 'smn-v3-meta-label' }, '当前运行'),
                    h('span', { className: 'smn-v3-meta-value' }, selectedSeatRuns.length + ' 个'))),
                h('form', { className: 'smn-v3-form-card', onSubmit: saveSeat },
                  h('div', { className: 'smn-v3-form-grid' },
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '角色'),
                      h('input', { className: 'smn-input', value: editRolesText, maxLength: 200, disabled: busy, 'aria-label': '编辑席位角色', onChange: event => setEditRolesText(event.target.value) })),
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '并发容量'),
                      h('input', { className: 'smn-input', type: 'number', min: 1, max: 100, value: editCapacity, disabled: busy, 'aria-label': '编辑席位并发容量', onChange: event => setEditCapacity(event.target.value) })),
                    h('button', { className: 'smn-btn', type: 'submit', disabled: busy || roleListFromInput(editRolesText).length === 0 || !Number.isSafeInteger(Number(editCapacity)) || Number(editCapacity) < 1 }, '保存席位'))),
                selectedSeatRuns.length > 0
                  ? h('div', { className: 'smn-v3-drawer-section' },
                      h('div', { className: 'smn-v3-drawer-section-head' }, h('span', null, '当前运行'), h('span', null, String(selectedSeatRuns.length))),
                      h('ul', { className: 'smn-v3-seat-run-list' }, selectedSeatRuns.map(run => {
                        const item = run.workItemId ? (snapshot.workItems ?? {})[run.workItemId] : null
                        const objective = run.objectiveId ? objectivesById.get(run.objectiveId) : null
                        return h('li', { key: run.id }, (RUN_KIND[run.kind] ?? run.kind) + ' · ' + (item?.title ?? objective?.title ?? run.workItemId ?? '未关联') + ' · ' + (RUN_STATE[run.state]?.label ?? run.state))
                      })))
                  : h('p', { className: 'smn-v3-empty' }, '这个席位当前没有活动运行。'),
                h('div', { className: 'smn-v3-drawer-section' },
                  h('div', { className: 'smn-v3-drawer-section-head' },
                    h('span', null, '会话与交接'),
                    h('span', null, '绑定纪元 ' + (selectedSeat.bindingEpoch ?? 1))),
                  h('p', { className: 'smn-v3-empty' }, '换新会话只更换该席位的上下文容器，不新增成员；当前有活动 Run 时不可换新；旧会话保留用于审计，新会话不继承旧对话，后续工作单会携带工作项、验收标准、约束版本、依赖成果与历史摘要。'),
                  rotateConfirm
                    ? h('div', { className: 'smn-wb-inbox-confirm', role: 'group', 'aria-label': '确认换新会话' },
                        h('span', { className: 'smn-wb-hint' }, '确认换新会话继续？旧会话保留用于审计，新会话不会继承旧对话。'),
                        h('button', { type: 'button', className: 'smn-btn', disabled: busy, onClick: () => { void rotateSelectedSeat() } }, '确认换新会话'),
                        h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: () => setRotateConfirm(false) }, '取消'))
                    : h('div', { className: 'smn-v3-card-actions' },
                        h('button', {
                          type: 'button',
                          className: 'smn-btn',
                          disabled: busy || selectedSeatRuns.length > 0,
                          title: selectedSeatRuns.length > 0 ? '请等待当前运行结束后再换新会话' : undefined,
                          onClick: () => setRotateConfirm(true),
                        }, '换新会话继续'),
                        selectedSeatRuns.length > 0
                          ? h('span', { className: 'smn-muted' }, '当前有活动 Run，需等待结束后才能换新。')
                          : null)),
                h('div', { className: 'smn-v3-drawer-section' },
                  h('div', { className: 'smn-v3-drawer-section-head' },
                    h('span', null, '解绑席位'),
                    h('span', null, '保留记录')),
                  h('p', { className: 'smn-v3-empty' }, '解绑后该席位不再接收新工作，会话的矩阵工具会注销；席位记录、会话与历史任务保留用于审计。当前有活动 Run 或未完成工作项引用时不能解绑。'),
                  selectedSeatBlockingItems.length > 0
                    ? h('p', { className: 'smn-muted' }, '仍有关联的未完成工作项 ' + selectedSeatBlockingItems.length + ' 项，请先完成、取消或重新分派。')
                    : null,
                  unbindConfirm
                    ? h('div', { className: 'smn-wb-inbox-confirm', role: 'group', 'aria-label': '确认解绑席位' },
                        h('span', { className: 'smn-wb-hint' }, '确认解绑席位「' + selectedSeat.label + '」？会话与历史保留，矩阵工具会注销。'),
                        h('button', { type: 'button', className: 'smn-btn', disabled: busy, onClick: () => { void unbindSelectedSeat() } }, '确认解绑'),
                        h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: () => setUnbindConfirm(false) }, '取消'))
                    : h('div', { className: 'smn-v3-card-actions' },
                        h('button', {
                          type: 'button',
                          className: 'smn-btn',
                          disabled: busy || selectedSeatRuns.length > 0 || selectedSeatBlockingItems.length > 0,
                          title: selectedSeatRuns.length > 0
                            ? '请等待当前运行结束后再解绑'
                            : (selectedSeatBlockingItems.length > 0 ? '请先处理关联的未完成工作项' : undefined),
                          onClick: () => setUnbindConfirm(true),
                        }, '解绑席位'),
                        selectedSeatRuns.length > 0
                          ? h('span', { className: 'smn-muted' }, '当前有活动 Run，需等待结束后才能解绑。')
                          : null)),
                (selectedSeat.sessionHistory ?? []).length > 0
                  ? h('div', { className: 'smn-v3-drawer-section' },
                      h('div', { className: 'smn-v3-drawer-section-head' },
                        h('span', null, '历史会话'),
                        h('span', null, (selectedSeat.sessionHistory ?? []).length + ' 条')),
                      h('ul', { className: 'smn-v3-seat-run-list' },
                        [...(selectedSeat.sessionHistory ?? [])].reverse().map((entry, index) => h('li', { key: entry.sessionId + ':' + index },
                          h('span', { title: entry.sessionId }, shortSessionId(entry.sessionId)),
                          ' → ' + shortSessionId(entry.replacedBy)
                          + ' · ' + (entry.replacedAt ? formatDateTime(entry.replacedAt) : '—')
                          + ' · ' + sessionRotationReasonLabel(entry.reason)
                          + (entry.handoff ? ' · 交接 ' + (entry.handoff.pendingWorkItemCount ?? entry.handoff.pendingWorkItemIds?.length ?? 0) + ' 项待处理' : '')))))
                  : null),
              h('div', { className: 'smn-v3-drawer-foot' },
                h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: closeOverlay }, '关闭'))))
          : null)
    }

    function RunPanel({ runs, workItemsById, seatsById, outbox, totalCount }) {
      const sorted = sortByCreatedAt(runs)
      return h('section', { className: 'smn-wb-panel', 'aria-label': '运行与投递' },
        h('div', { className: 'smn-wb-panel-head' },
          h('h3', { className: 'smn-wb-panel-title' }, '运行与投递'),
          h('span', { className: 'smn-wb-panel-meta' }, (totalCount ?? runs.length) + ' 次运行')),
        sorted.length
          ? h('ul', { className: 'smn-wb-list' },
              sorted.map(run => {
                const state = RUN_STATE[run.state] ?? { label: run.state, tone: 'neutral' }
                const item = workItemsById.get(run.workItemId)
                const seat = seatsById.get(run.seatId)
                const pendingDelivery = outbox.some(effect => effect.payload?.runId === run.id && (effect.state === 'pending' || effect.state === 'inflight'))
                return h('li', { key: run.id, className: 'smn-wb-run' },
                  h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
                  h('div', { className: 'smn-wb-run-main' },
                    h('div', { className: 'smn-wb-run-title' },
                      (RUN_KIND[run.kind] ?? run.kind) + ' · ' + (item?.title ?? '未知工作项')),
                    h('div', { className: 'smn-wb-run-meta' },
                      state.label + (pendingDelivery ? ' · 待投递' : '') + (seat ? ' · ' + seat.label : ''))))
              }))
          : h('p', { className: 'smn-wb-empty-line' }, '分派工作项后，运行与待投递项会显示在这里。'))
    }

    function ObjectiveCreateForm({ busy, onCreate }) {
      const [title, setTitle] = useState('')
      const [brief, setBrief] = useState('')

      async function submit(event) {
        event.preventDefault()
        const nextTitle = title.trim()
        if (!nextTitle || busy) return
        const ok = await onCreate(nextTitle, brief.trim())
        if (ok) {
          setTitle('')
          setBrief('')
        }
      }

      return h('form', { className: 'smn-wb-objective-form', onSubmit: submit },
        h('input', {
          id: 'smn-objective-title',
          className: 'smn-input',
          value: title,
          maxLength: 160,
          disabled: busy,
          placeholder: '目标标题',
          'aria-label': '目标标题',
          onChange: event => setTitle(event.target.value),
        }),
        h('input', {
          className: 'smn-input',
          value: brief,
          maxLength: 2000,
          disabled: busy,
          placeholder: '一句说明（可选）',
          'aria-label': '目标说明',
          onChange: event => setBrief(event.target.value),
        }),
        h('button', {
          className: 'smn-btn primary',
          type: 'submit',
          disabled: busy || !title.trim(),
        }, '创建目标'))
    }

    function InboxPanel({
      exceptions,
      workItemsById,
      runsById,
      busy,
      onResolve,
      onOpenItem,
      mobile = false,
      resetKey = 0,
      focusExceptionId = null,
      focusNonce = 0,
      onFocusExceptionHandled,
    }) {
      const [confirm, setConfirm] = useState(null)
      const [activeId, setActiveId] = useState(null)
      const [dismissed, setDismissed] = useState({})
      useEffect(() => {
        setDismissed({})
      }, [resetKey])
      useEffect(() => {
        if (activeId && !exceptions.some(exception => exception.id === activeId)) {
          setActiveId(null)
          setConfirm(null)
        }
      }, [exceptions, activeId])
      useEffect(() => {
        if (!focusExceptionId) return
        const target = exceptions.find(exception => exception.id === focusExceptionId)
        if (!target) return
        setActiveId(focusExceptionId)
        setConfirm(null)
        if (typeof onFocusExceptionHandled === 'function') onFocusExceptionHandled()
      }, [focusExceptionId, focusNonce, exceptions])
      const visible = exceptions.filter(exception => !dismissed[exception.id])
      const active = activeId ? exceptions.find(exception => exception.id === activeId) ?? null : null
      const count = visible.length

      function later(exception) {
        if (busy) return
        setDismissed(current => ({ ...current, [exception.id]: true }))
        if (activeId === exception.id) {
          setActiveId(null)
          setConfirm(null)
        }
      }

      async function resolveOption(exception, option) {
        if (busy) return
        if (option === 'reject' || option === 'cancel') {
          setConfirm({ exceptionId: exception.id, option })
          return
        }
        const ok = await onResolve(exception, option)
        if (ok !== false) {
          setDismissed(current => ({ ...current, [exception.id]: true }))
          setActiveId(null)
          setConfirm(null)
        }
      }

      async function confirmOption(exception, option) {
        if (busy) return
        const ok = await onResolve(exception, option)
        if (ok !== false) {
          setDismissed(current => ({ ...current, [exception.id]: true }))
          setActiveId(null)
          setConfirm(null)
        }
      }

      function closeDrawer() {
        if (busy) return
        setActiveId(null)
        setConfirm(null)
      }

      const activeItem = active ? workItemsById.get(active.workItemId) ?? null : null
      const activeRun = active?.runId ? runsById.get(active.runId) ?? null : null
      const activeKind = active ? EXCEPTION_KIND[active.kind] ?? { label: active.kind, hint: active.reason } : null
      const activeSummary = active ? exceptionSummary(active, workItemsById, runsById) : ''
      const activeItemState = activeItem ? workItemDisplayState(activeItem) : null
      const pendingOption = confirm && active && confirm.exceptionId === active.id ? confirm.option : null

      return h('section', {
        className: 'smn-wb-inbox' + (count === 0 ? ' empty' : ''),
        'aria-label': '异常收件箱',
      },
      h('div', { className: 'smn-wb-inbox-head' },
        h('div', {},
          h('h3', { className: 'smn-wb-inbox-title' }, '异常收件箱'),
          count === 0 ? null : h('p', { className: 'smn-muted' }, '需要你决定的异常和门禁；处理后引擎会继续推进。')),
        count === 0 ? null : h('span', { className: 'smn-wb-inbox-count' }, count + ' 项待处理')),
      count === 0
        ? h('p', { className: 'smn-wb-inbox-empty' }, exceptions.length > 0 ? '已稍后；刷新后会重新出现。' : '没有需要你处理的事')
        : h('ul', { className: 'smn-wb-inbox-list' },
            visible.map((exception, index) => {
              const item = workItemsById.get(exception.workItemId)
              const title = item?.title ?? (exception.kind === 'budget' ? '项目预算' : exception.workItemId)
              const kind = EXCEPTION_KIND[exception.kind] ?? { label: exception.kind, hint: exception.reason }
              const summary = exceptionSummary(exception, workItemsById, runsById)
              return h('li', {
                key: exception.id,
                className: 'smn-wb-inbox-item',
                style: { '--smn-item-index': Math.min(index, 4) },
              },
              h('div', { className: 'smn-wb-inbox-main' },
                h('div', { className: 'smn-wb-inbox-titlewrap' },
                  h('span', { className: 'smn-wb-dot tone-warn', 'aria-hidden': true }),
                  h('span', { className: 'smn-wb-inbox-label' }, kind.label + ' · ' + title)),
                h('div', { className: 'smn-wb-inbox-meta', title: summary },
                  summary,
                  exception.runId ? h('span', null, ' · 运行 ' + shortIdentifier(exception.runId)) : null)),
              h('div', { className: 'smn-wb-inbox-actions' },
                h('button', {
                  type: 'button',
                  className: 'smn-btn quiet',
                  disabled: busy,
                  onClick: () => later(exception),
                }, '稍后'),
                h('button', {
                  type: 'button',
                  className: 'smn-btn',
                  disabled: busy,
                  'aria-label': '处理：' + title,
                  onClick: () => {
                    setActiveId(exception.id)
                    setConfirm(null)
                  },
                }, '处理')))
            })),
      active
        ? h('div', { className: 'smn-v3-drawer-backdrop smn-inbox-drawer-backdrop', onClick: closeDrawer },
            h('aside', {
              className: 'smn-v3-drawer smn-inbox-drawer',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-labelledby': 'smn-inbox-drawer-title',
              onClick: event => event.stopPropagation(),
            },
            h('div', { className: 'smn-v3-drawer-head' },
              h('div', { style: { minWidth: 0 } },
                h('div', { className: 'smn-v3-card-hint' }, '处理需要你决定的事'),
                h('h2', { id: 'smn-inbox-drawer-title', className: 'smn-v3-drawer-title' }, activeKind.label + ' · ' + (activeItem?.title ?? '项目预算')),
                h('p', { className: 'smn-v3-drawer-sub' }, '关闭后会回到原页面；处理不会丢失已填写的内容。')),
              h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, autoFocus: true, onClick: closeDrawer }, '关闭')),
            h('div', { className: 'smn-v3-drawer-body' },
              h('div', { className: 'smn-v3-drawer-section' },
                h('div', { className: 'smn-v3-drawer-section-head' }, h('span', null, '摘要'), h('span', null, active.kind)),
                h('p', { className: 'smn-v3-empty', style: { marginTop: 0 } }, activeSummary)),
              h('div', { className: 'smn-v3-drawer-section' },
                h('div', { className: 'smn-v3-drawer-section-head' }, h('span', null, '关联对象'), h('span', null, activeItemState?.label ?? '')),
                activeItem
                  ? h('div', { className: 'smn-v3-drawer-item' },
                      h('span', { className: 'smn-v3-drawer-item-tag' }, '工作项'),
                      h('span', { className: 'smn-v3-drawer-item-main' },
                        h('span', { className: 'smn-v3-drawer-item-title' }, activeItem.title),
                        h('span', { className: 'smn-v3-drawer-item-meta' },
                          (activeItemState?.label ?? '') + (activeRun ? ' · ' + (RUN_KIND[activeRun.kind] ?? activeRun.kind) + ' ' + (RUN_STATE[activeRun.state]?.label ?? activeRun.state) : '') + (activeItem.requiredRole ? ' · 角色 ' + roleLabel(activeItem.requiredRole) : ''))))
                  : h('p', { className: 'smn-v3-empty' }, '该异常没有关联工作项。')),
              h('div', { className: 'smn-v3-drawer-section' },
                h('div', { className: 'smn-v3-drawer-section-head' }, h('span', null, '决策'), h('span', null, activeKind.hint)),
                h('div', { className: 'smn-v3-card-actions' },
                  (active.options ?? []).map(option => h('button', {
                    key: option,
                    type: 'button',
                    className: 'smn-btn' + (option === 'cancel' ? ' quiet' : ''),
                    disabled: busy,
                    'aria-label': (EXCEPTION_OPTION[option] ?? option) + '：' + (activeItem?.title ?? '项目预算'),
                    onClick: () => { void resolveOption(active, option) },
                  }, EXCEPTION_OPTION[option] ?? option))),
                pendingOption
                  ? h('div', { className: 'smn-wb-inbox-confirm', role: 'group', 'aria-label': '确认操作' },
                      h('span', { className: 'smn-wb-hint' }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption) + '？'),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn',
                        disabled: busy,
                        onClick: () => { void confirmOption(active, pendingOption) },
                      }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption)),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn quiet',
                        disabled: busy,
                        onClick: () => setConfirm(null),
                      }, '返回'))
                  : null)),
            h('div', { className: 'smn-v3-drawer-foot' },
              h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: () => later(active) }, '稍后'),
              activeItem && typeof onOpenItem === 'function'
                ? h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: () => { const id = activeItem.id; closeDrawer(); onOpenItem(id) } }, '查看工作项')
                : null,
              h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: closeDrawer }, '关闭'))))
        : null)
    }

    function RiskChecks({ field, group, selected, busy, onToggle }) {
      return h('div', { className: 'smn-policy-checks' },
        RISK_OPTIONS.map(option => h('label', { key: option.id, className: 'smn-policy-check' },
          h('input', {
            type: 'checkbox',
            checked: selected.includes(option.id),
            disabled: busy,
            'aria-label': group + ' ' + option.label,
            onChange: () => onToggle(field, option.id),
          }),
          option.label)))
    }

    function PolicyPanel({ policy, schedule, busy, onUpdatePolicy, onSetSchedule, presets = [] }) {
      const paused = schedule === 'paused'
      const [form, setForm] = useState(() => policyFormFrom(policy))
      const policyKey = JSON.stringify({
        assignment: policy?.assignment,
        review: policy?.review,
        retry: policy?.retry,
        sla: policy?.sla,
        gates: policy?.gates,
        retention: policy?.retention,
        sessions: policy?.sessions,
      })
      useEffect(() => {
        setForm(policyFormFrom(policy))
      }, [policyKey])
      const valid = policyFormValid(form)

      function setField(name, value) {
        setForm(current => ({ ...current, [name]: value }))
      }

      function toggleRisk(name, risk) {
        setForm(current => {
          const currentRisks = current[name]
          const next = currentRisks.includes(risk)
            ? currentRisks.filter(item => item !== risk)
            : [...currentRisks, risk]
          return {
            ...current,
            [name]: RISK_OPTIONS.map(option => option.id).filter(id => next.includes(id)),
          }
        })
      }

      function save(event) {
        event.preventDefault()
        if (!valid || busy) return
        void onUpdatePolicy({
          assignment: {
            mode: form.assignmentMode,
            claimTimeoutMs: Number(form.claimSec) * 1000,
          },
          review: { maxCycles: Number(form.maxCycles) },
          retry: {
            maxAttempts: Number(form.maxAttempts),
            backoffBaseMs: Number(form.backoffBaseSec) * 1000,
            backoffMaxMs: Number(form.backoffMaxSec) * 1000,
            quarantineAfterFailures: Number(form.quarantineAfter),
            quarantineMs: Number(form.quarantineSec) * 1000,
          },
          sla: {
            executeMs: Number(form.executeSec) * 1000,
            reviewMs: Number(form.reviewSec) * 1000,
            escalationMs: Number(form.escalationSec) * 1000,
          },
          gates: {
            executionRisks: [...form.executionRisks],
            completionRisks: [...form.completionRisks],
          },
          retention: {
            eventMaxAgeDays: Number(form.eventMaxAgeDays),
            eventMaxEvents: Number(form.eventMaxEvents),
          },
          sessions: {
            autoCreateSeats: form.autoCreateSeats === true,
            rotationMode: form.rotationMode,
            contextHighWaterPercent: Number(form.sessionContextHighWater),
            allowReplacement: form.allowReplacement === true,
            agentPreset: form.agentPreset || null,
          },
        })
      }

      async function toggleSchedule() {
        if (busy) return
        await onSetSchedule(paused ? 'running' : 'paused')
      }

      function numberField(name, label, min, max, unit) {
        return h('label', { className: 'smn-policy-field' },
          h('span', { className: 'smn-policy-label' }, label),
          h('span', { className: 'smn-policy-input-row' },
            h('input', {
              className: 'smn-input smn-policy-input',
              type: 'number',
              min,
              max,
              step: 1,
              inputMode: 'numeric',
              value: form[name],
              disabled: busy,
              'aria-label': label,
              onChange: event => setField(name, event.target.value),
            }),
            h('span', { className: 'smn-policy-unit' }, unit)))
      }

      const dispatchGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '分派方式'),
        h('p', { className: 'smn-policy-hint' }, '自动分派由引擎选席；手动由 owner 指定；领取模式由绑定席位通过 matrix_work 领取，超时释放。'),
        h('div', { className: 'smn-policy-fields' },
          h('label', { className: 'smn-policy-field' },
            h('span', { className: 'smn-policy-label' }, '分派模式'),
            h('select', {
              className: 'smn-select',
              value: form.assignmentMode,
              disabled: busy,
              'aria-label': '分派模式',
              onChange: event => setField('assignmentMode', event.target.value),
            },
            h('option', { value: 'auto' }, '自动分派'),
            h('option', { value: 'manual' }, '手动分派'),
            h('option', { value: 'claim' }, '领取模式（claim）'))),
          numberField('claimSec', '领取超时', 1, 86400, '秒')))

      const gateGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '审批门禁'),
        h('p', { className: 'smn-policy-hint' }, '按风险级别设置执行前/完成后的 owner 批准；显式要求审批的工作项始终受控。'),
        h('div', { className: 'smn-policy-gate-row' },
          h('span', { className: 'smn-policy-gate-label' }, '执行前'),
          h(RiskChecks, {
            field: 'executionRisks',
            group: '执行前',
            selected: form.executionRisks,
            busy,
            onToggle: toggleRisk,
          })),
        h('div', { className: 'smn-policy-gate-row' },
          h('span', { className: 'smn-policy-gate-label' }, '完成后'),
          h(RiskChecks, {
            field: 'completionRisks',
            group: '完成后',
            selected: form.completionRisks,
            busy,
            onToggle: toggleRisk,
          })))

      const retryGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '重试与重派'),
        h('p', { className: 'smn-policy-hint' }, '连续失败达到阈值后隔离席位并改派；隔离到期自动恢复。'),
        h('div', { className: 'smn-policy-fields' },
          numberField('maxAttempts', '最多重试次数', 0, 20, '次'),
          numberField('backoffBaseSec', '首次退避', 1, 3600, '秒'),
          numberField('backoffMaxSec', '最大退避', 1, 3600, '秒'),
          numberField('quarantineAfter', '连续失败隔离阈值', 1, 20, '次'),
          numberField('quarantineSec', '隔离时长', 1, 3600, '秒')))

      const timeoutGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '超时'),
        h('p', { className: 'smn-policy-hint' }, '空闲且无汇报或结论时按超时处理；首次只催办一次，间隔后复查，仍活动则升级到收件箱。'),
        h('div', { className: 'smn-policy-fields' },
          numberField('executeSec', '执行超时', 1, 86400, '秒'),
          numberField('reviewSec', '评审超时', 1, 86400, '秒'),
          numberField('escalationSec', '催办后升级', 1, 86400, '秒')))

      const reviewGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '评审'),
        h('p', { className: 'smn-policy-hint' }, '评审驳回达到轮次上限后进入异常收件箱。'),
        h('div', { className: 'smn-policy-fields' },
          numberField('maxCycles', '最多评审轮次', 1, 20, '次')))

      const retentionGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '事件保留'),
        h('p', { className: 'smn-policy-hint' }, '超过保留期或数量上限时压缩为基线快照与摘要；0 表示关闭。'),
        h('div', { className: 'smn-policy-fields' },
          numberField('eventMaxAgeDays', '事件最长保留', 0, 3650, '天'),
          numberField('eventMaxEvents', '事件数量上限', 0, 1000000, '条')))

      const sessionGroup = h('fieldset', { className: 'smn-policy-group' },
        h('legend', { className: 'smn-policy-legend' }, '会话与成员'),
        h('p', { className: 'smn-policy-hint' }, '会话是上下文容器，席位是稳定身份；换会话不换成员。自动新增只在角色缺人时创建普通顶层会话。'),
        h('div', { className: 'smn-policy-checks smn-policy-session-checks' },
          h('label', { className: 'smn-policy-check' },
            h('input', {
              type: 'checkbox',
              checked: form.autoCreateSeats,
              disabled: busy,
              'aria-label': '允许自动新增成员席位',
              onChange: event => setField('autoCreateSeats', event.target.checked),
            }),
            '允许自动新增成员席位'),
          h('label', { className: 'smn-policy-check' },
            h('input', {
              type: 'checkbox',
              checked: form.allowReplacement,
              disabled: busy,
              'aria-label': '允许为已有席位创建替代会话',
              onChange: event => setField('allowReplacement', event.target.checked),
            }),
            '允许为已有席位创建替代会话')),
        h('div', { className: 'smn-policy-fields' },
          h('label', { className: 'smn-policy-field' },
            h('span', { className: 'smn-policy-label' }, '会话轮换'),
            h('select', {
              className: 'smn-select',
              value: form.rotationMode,
              disabled: busy,
              'aria-label': '会话轮换策略',
              onChange: event => setField('rotationMode', event.target.value),
            },
            h('option', { value: 'manual' }, '手动（换新会话继续）'),
            h('option', { value: 'perWorkItem' }, '按工作项（推荐）'),
            h('option', { value: 'perPhase' }, '按阶段（按显式阶段轮换）'))),
          h('label', { className: 'smn-policy-field' },
            h('span', { className: 'smn-policy-label' }, '新会话兜底预设'),
            h('select', {
              className: 'smn-select',
              value: form.agentPreset,
              disabled: busy,
              'aria-label': '新会话 DSH 预设',
              onChange: event => setField('agentPreset', event.target.value),
            },
            h('option', { value: '' }, 'DSH 默认预设'),
            presets.map(preset => h('option', {
              key: preset.id,
              value: preset.id,
              disabled: typeof preset.broken === 'string' && preset.broken.length > 0,
            }, preset.name + (preset.isDefault ? '（默认）' : '') + (preset.broken ? '（不可用）' : ''))),
            form.agentPreset && !presets.some(preset => preset.id === form.agentPreset)
              ? h('option', { value: form.agentPreset }, form.agentPreset)
              : null)),
          numberField('sessionContextHighWater', '上下文高水位', 1, 100, '%')),
        h('p', { className: 'smn-policy-hint smn-policy-note' }, '自动轮换仅在无活动 Run 的席位边界发生；上下文高水位在席位空闲后触发换新。新会话按角色同名预设 → 兜底预设 → DSH 默认选择；手动新建/换新不受“允许替代会话”限制。'))

      return h('section', { className: 'smn-wb-panel smn-policy', 'aria-label': '调度策略' },
        h('div', { className: 'smn-wb-panel-head' },
          h('div', { className: 'smn-policy-copy' },
            h('h3', { className: 'smn-wb-panel-title' }, '调度策略'),
            h('p', { className: 'smn-muted' }, '控制自动推进边界；策略与暂停状态重启后保留。')),
          h('div', { className: 'smn-policy-head-side' },
            h('span', {
              key: schedule,
              className: 'smn-policy-state smn-policy-state-enter',
            },
              h('span', { className: 'smn-wb-dot tone-' + (paused ? 'warn' : 'success'), 'aria-hidden': true }),
              paused ? '自动推进已暂停' : '自动推进中'),
            h('button', {
              className: 'smn-btn',
              type: 'button',
              disabled: busy,
              onClick: () => { void toggleSchedule() },
            }, paused ? '恢复自动推进' : '暂停自动调度'))),
        h('form', { className: 'smn-policy-form', onSubmit: save },
          h('div', { className: 'smn-policy-stack' },
            h('div', { className: 'smn-policy-row' }, dispatchGroup, gateGroup),
            h('div', { className: 'smn-policy-row' }, retryGroup, timeoutGroup),
            h('div', { className: 'smn-policy-row' }, reviewGroup, retentionGroup),
            h('div', { className: 'smn-policy-row smn-policy-row-single' }, sessionGroup)),
          h('div', { className: 'smn-policy-actions' },
            h('p', { className: 'smn-policy-save-hint' },
              paused
                ? '暂停期间不会自动分派或自动创建评审；已创建的运行、重试与超时处理继续，重启后保持暂停。'
                : (valid
                    ? '策略变更只影响之后的调度与保留处理；重启或升级不会重置。'
                    : '请检查数值范围与策略组合：退避上限不能小于首次退避，时间单位为秒；非手动会话轮换需要勾选“允许为已有席位创建替代会话”。')),
            h('button', {
              className: 'smn-btn',
              type: 'submit',
              disabled: busy || !valid,
            }, '保存策略'))))
    }

    function BudgetPanel({ policy, budget, seats, busy, onSaveBudget }) {
      const [form, setForm] = useState(() => budgetFormFrom(policy))
      const budgetsKey = JSON.stringify(policy?.budgets ?? {})
      useEffect(() => {
        setForm(budgetFormFrom(policy))
      }, [budgetsKey])
      const valid = budgetFormValid(form)
      const projectLimits = policy?.budgets?.project ?? {}
      const seatLimits = policy?.budgets?.seat ?? {}
      const projectUsage = budget?.usage?.project ?? { tokens: 0, wakeups: 0 }
      const seatUsageById = budget?.usage?.seats ?? {}
      const alerts = [...(budget?.violations ?? []), ...(budget?.warnings ?? [])]
      const exhausted = budget?.violations?.length > 0

      function setField(name, value) {
        setForm(current => ({ ...current, [name]: value }))
      }

      function numberField(name, label, min, max, unit) {
        return h('label', { className: 'smn-policy-field' },
          h('span', { className: 'smn-policy-label' }, label),
          h('span', { className: 'smn-policy-input-row' },
            h('input', {
              className: 'smn-input smn-policy-input',
              type: 'number',
              min,
              max,
              step: 1,
              inputMode: 'numeric',
              value: form[name],
              disabled: busy,
              'aria-label': label,
              onChange: event => setField(name, event.target.value),
            }),
          h('span', { className: 'smn-policy-unit' }, unit)))
      }

      function usageRow(label, used, limit, percentText) {
        return h('li', { className: 'smn-budget-row' },
          h('span', null, label),
          h('span', null,
            h('strong', null, formatBudgetNumber(used) + ' / ' + (Number(limit) > 0 ? formatBudgetNumber(limit) : '不限制')),
            percentText ? ' · ' + percentText : null))
      }

      const seatUsageRows = seats.map(seat => {
        const usage = seatUsageById[seat.id] ?? {}
        const contextText = Number(usage.contextWindow) > 0 && Number.isFinite(usage.pressureTokens)
          ? Math.round(usage.pressureTokens / usage.contextWindow * 1000) / 10 + '%'
          : '不可读'
        return {
          id: seat.id,
          label: seat.label,
          token: formatBudgetNumber(usage.tokens ?? 0) + ' / '
            + (Number(seatLimits.dailyTokens) > 0 ? formatBudgetNumber(seatLimits.dailyTokens) : '不限制'),
          wakeup: formatBudgetNumber(usage.wakeups ?? 0) + ' / '
            + (Number(seatLimits.dailyWakeups) > 0 ? formatBudgetNumber(seatLimits.dailyWakeups) : '不限制'),
          context: contextText,
        }
      })

      function save(event) {
        event.preventDefault()
        if (!valid || busy) return
        void onSaveBudget({
          budgets: {
            project: {
              dailyTokens: Number(form.projectDailyTokens),
              dailyWakeups: Number(form.projectDailyWakeups),
              maxConcurrentRuns: Number(form.projectMaxConcurrent),
            },
            seat: {
              dailyTokens: Number(form.seatDailyTokens),
              dailyWakeups: Number(form.seatDailyWakeups),
            },
            contextHighWaterPercent: Number(form.contextHighWater),
          },
        })
      }

      return h('section', { className: 'smn-wb-panel smn-budget', 'aria-label': '预算与并发' },
        h('div', { className: 'smn-wb-panel-head' },
          h('div', { className: 'smn-policy-copy' },
            h('h3', { className: 'smn-wb-panel-title' }, '预算与并发'),
            h('p', { className: 'smn-muted' }, '按 UTC 日累计 Token 与唤醒；达到 80% 提醒，达到 100% 自动暂停并建立预算异常。')),
          h('span', { className: 'smn-wb-panel-meta' }, budget?.day ? '用量日 ' + budget.day : '今日用量')),
        h('form', { className: 'smn-policy-form', onSubmit: save },
          h('div', { className: 'smn-policy-grid' },
            h('fieldset', { className: 'smn-policy-group' },
              h('legend', { className: 'smn-policy-legend' }, '项目预算与并发'),
              h('p', { className: 'smn-policy-hint' }, '项目预算覆盖所有席位；并发上限超出时排队，不丢任务。0 表示不限制。'),
              h('div', { className: 'smn-policy-fields' },
                numberField('projectDailyTokens', '每日 Token 预算', 0, 1_000_000_000, 'Token'),
                numberField('projectDailyWakeups', '每日唤醒上限', 0, 1_000_000, '次'),
                numberField('projectMaxConcurrent', '项目并发上限', 1, 100, '个'))),
            h('fieldset', { className: 'smn-policy-group' },
              h('legend', { className: 'smn-policy-legend' }, '席位预算与上下文'),
              h('p', { className: 'smn-policy-hint' }, '席位预算默认应用到每个席位；上下文达到高水位时暂停并提示调整。0 表示不限制，上下文高水位 0 表示关闭。'),
              h('div', { className: 'smn-policy-fields' },
                numberField('seatDailyTokens', '每席位每日 Token', 0, 1_000_000_000, 'Token'),
                numberField('seatDailyWakeups', '每席位每日唤醒', 0, 1_000_000, '次'),
                numberField('contextHighWater', '上下文高水位', 0, 100, '%')))),
          alerts.length > 0
            ? h('div', { className: 'smn-budget-alert', role: 'status' },
                h('p', { className: 'smn-budget-alert-title' }, exhausted ? '预算或上下文已达到上限' : '预算接近上限'),
                h('ul', { className: 'smn-budget-alert-list' },
                  alerts.map((item, index) => h('li', { key: item.metric + ':' + (item.seatId ?? 'project') + ':' + index }, item.message))),
                exhausted ? h('p', { className: 'smn-policy-hint' }, '自动推进已暂停；调整预算或清理上下文后，用上方“恢复自动推进”继续。') : null)
            : null,
          h('div', { className: 'smn-budget-usage' },
            h('div', { className: 'smn-budget-usage-head' },
              h('div', { className: 'smn-budget-section-title' }, '当前用量'),
              h('span', { className: 'smn-budget-usage-note' }, '按 UTC 日累计')),
            h('div', { className: 'smn-budget-subsection' },
              h('div', { className: 'smn-budget-subtitle' }, '项目用量'),
              h('ul', { className: 'smn-budget-list smn-budget-project-list' },
                usageRow(
                  'Token',
                  projectUsage.tokens,
                  projectLimits.dailyTokens,
                  budgetPercentText(projectUsage.tokens, projectLimits.dailyTokens),
                ),
                usageRow(
                  '唤醒',
                  projectUsage.wakeups,
                  projectLimits.dailyWakeups,
                  budgetPercentText(projectUsage.wakeups, projectLimits.dailyWakeups),
                ),
                usageRow(
                  '活跃运行',
                  budget?.activeRuns ?? 0,
                  projectLimits.maxConcurrentRuns,
                  budgetPercentText(budget?.activeRuns ?? 0, projectLimits.maxConcurrentRuns),
                ))),
            h('div', { className: 'smn-budget-subsection' },
              h('div', { className: 'smn-budget-subtitle' }, '席位用量'),
              seatUsageRows.length > 0
                ? h('div', { className: 'smn-budget-table', role: 'table', 'aria-label': '席位预算用量' },
                    h('div', { className: 'smn-budget-table-head', role: 'row' },
                      h('span', { role: 'columnheader' }, '席位'),
                      h('span', { role: 'columnheader' }, 'Token'),
                      h('span', { role: 'columnheader' }, '唤醒'),
                      h('span', { role: 'columnheader' }, '上下文')),
                    seatUsageRows.map(row => h('div', { key: row.id, className: 'smn-budget-seat-row', role: 'row' },
                      h('span', { className: 'smn-budget-seat-name', role: 'cell' }, row.label),
                      h('span', { className: 'smn-budget-seat-cell', role: 'cell' },
                        h('span', { className: 'smn-budget-cell-label' }, 'Token'),
                        h('span', { className: 'smn-budget-cell-value' }, row.token)),
                      h('span', { className: 'smn-budget-seat-cell', role: 'cell' },
                        h('span', { className: 'smn-budget-cell-label' }, '唤醒'),
                        h('span', { className: 'smn-budget-cell-value' }, row.wakeup)),
                      h('span', { className: 'smn-budget-seat-cell', role: 'cell' },
                        h('span', { className: 'smn-budget-cell-label' }, '上下文'),
                        h('span', { className: 'smn-budget-cell-value' }, row.context)))))
                : h('p', { className: 'smn-wb-empty-line' }, '绑定席位后显示席位用量与上下文水位。'))),
          h('div', { className: 'smn-policy-actions' },
            h('p', { className: 'smn-policy-save-hint' },
              valid
                ? '费用与并发上限只影响之后的调度；重启或升级不会重置当日用量与暂停状态。'
                : '请检查数值范围：Token 与唤醒 0 表示不限制，并发至少为 1，上下文高水位为 0–100。'),
            h('button', {
              className: 'smn-btn',
              type: 'submit',
              disabled: busy || !valid,
            }, '保存预算'))))
    }

    function roleRowsFromCatalog(catalog) {
      const roles = Array.isArray(catalog) ? catalog : []
      return roles.map(role => ({
        key: nextRoleRowKey(),
        id: typeof role?.id === 'string' ? roleLabel(role.id) : '',
        capabilities: capabilityLabelsText(Array.isArray(role?.capabilities) ? role.capabilities : []),
      }))
    }

    function RoleCatalogPanel({ project, seats = [], constraints = [], workItems = [], busy, onUpdateRoles }) {
      const catalog = Array.isArray(project?.roleCatalog) ? project.roleCatalog : []
      const catalogKey = String(project?.id ?? '') + ':' + JSON.stringify(catalog)
      const [rows, setRows] = useState(() => roleRowsFromCatalog(catalog))
      useEffect(() => {
        setRows(roleRowsFromCatalog(catalog))
      }, [catalogKey])

      const normalized = rows.map(row => ({
        key: row.key,
        id: roleIdFromInput(row.id),
        capabilities: capabilityListFromInput(row.capabilities),
      }))
      const ids = normalized.map(row => row.id)
      let invalidReason = ''
      if (rows.length === 0) invalidReason = '至少需要保留一个角色。'
      else if (rows.length > 32) invalidReason = '角色最多 32 个。'
      else if (normalized.some(row => !row.id)) invalidReason = '每个角色都需要角色 ID。'
      else if (normalized.some(row => row.id.length > 80)) invalidReason = '角色 ID 不能超过 80 个字符。'
      else if (new Set(ids).size !== ids.length) invalidReason = '角色 ID 不能重复。'
      else if (normalized.some(row => ['__proto__', 'prototype', 'constructor'].includes(row.id))) {
        invalidReason = '角色 ID 不能使用保留名称。'
      } else if (normalized.some(row => row.capabilities.length === 0)) invalidReason = '每个角色至少需要一项能力。'
      else if (normalized.some(row => row.capabilities.length > 20)) invalidReason = '每个角色最多 20 项能力。'
      else if (normalized.some(row => new Set(row.capabilities).size !== row.capabilities.length)) {
        invalidReason = '同一角色的能力不能重复。'
      }
      else if (normalized.some(row => row.capabilities.some(capability => capability.length > 80))) {
        invalidReason = '能力名称不能超过 80 个字符。'
      }
      const valid = invalidReason === ''
      const builtin = ['execute', 'review', 'plan']
      const missingBuiltin = builtin.filter(capability => (
        !normalized.some(row => row.capabilities.includes(capability))
      ))
      const activeSeats = seats.filter(seat => seat.state !== 'removed')
      const unfinishedItems = workItems.filter(item => !MOBILE_FINISHED_STATES.has(item.state))

      function updateRow(key, field, value) {
        setRows(current => current.map(row => (row.key === key ? { ...row, [field]: value } : row)))
      }

      function addRow() {
        if (rows.length >= 32) return
        setRows(current => [...current, { key: nextRoleRowKey(), id: '', capabilities: '' }])
      }

      function removeRow(key) {
        if (rows.length <= 1) return
        setRows(current => current.filter(row => row.key !== key))
      }

      function usageText(roleId) {
        if (!roleId) return ''
        const seatCount = activeSeats.filter(seat => (seat.roles ?? []).includes(roleId)).length
        const constraintCount = constraints.filter(constraint => (
          (constraint.scope?.roles ?? []).includes(roleId)
        )).length
        const itemCount = unfinishedItems.filter(item => item.requiredRole === roleId).length
        return [
          seatCount > 0 ? '席位 ' + seatCount : '',
          constraintCount > 0 ? '约束 ' + constraintCount : '',
          itemCount > 0 ? '未完成工作项 ' + itemCount : '',
        ].filter(Boolean).join(' · ')
      }

      async function save(event) {
        event.preventDefault()
        if (!valid || busy || !onUpdateRoles) return
        await onUpdateRoles(normalized.map(row => ({ id: row.id, capabilities: row.capabilities })))
      }

      return h('section', { className: 'smn-wb-panel smn-role-catalog', 'aria-label': '角色与能力目录' },
        h('div', { className: 'smn-wb-panel-head' },
          h('div', { className: 'smn-policy-copy' },
            h('h3', { className: 'smn-wb-panel-title' }, '角色与能力目录'),
            h('p', { className: 'smn-muted' }, '角色决定席位与工作项的匹配。角色 ID 与能力名称以中文显示；保存时映射为内部标识，用于 DSH 预设与既有数据。')),
          h('span', { className: 'smn-wb-panel-meta' }, normalized.length + ' 个角色')),
        h('form', { className: 'smn-policy-form', onSubmit: save },
          h('div', { className: 'smn-role-list' },
            rows.map(row => {
              const roleId = roleIdFromInput(row.id)
              const usage = usageText(roleId)
              const blocked = usage.length > 0
              return h('div', { className: 'smn-role-row', key: row.key, 'data-role-row': true },
                h('div', { className: 'smn-role-row-head' },
                  h('div', { className: 'smn-role-row-name' },
                    h('strong', null, roleLabel(roleId) || '新角色')),
                  h('button', {
                    type: 'button',
                    className: 'smn-btn quiet',
                    disabled: busy || rows.length <= 1 || blocked,
                    title: blocked ? '该角色仍被直接引用，需先处理引用' : undefined,
                    'aria-label': '移除角色 ' + (roleLabel(roleId) || '未命名'),
                    onClick: () => removeRow(row.key),
                  }, '移除')),
                h('div', { className: 'smn-role-row-fields' },
                  h('label', { className: 'smn-policy-field' },
                    h('span', { className: 'smn-policy-label' }, '角色 ID'),
                    h('input', {
                      className: 'smn-input',
                      value: row.id,
                      maxLength: 80,
                      disabled: busy,
                      placeholder: '例如：后端',
                      'aria-label': '角色 ID',
                      onChange: event => updateRow(row.key, 'id', event.target.value),
                    })),
                  h('label', { className: 'smn-policy-field' },
                    h('span', { className: 'smn-policy-label' }, '能力（逗号分隔）'),
                    h('input', {
                      className: 'smn-input',
                      value: row.capabilities,
                      maxLength: 2000,
                      disabled: busy,
                      placeholder: '例如：执行, 实现, 测试',
                      'aria-label': '角色能力',
                      onChange: event => updateRow(row.key, 'capabilities', event.target.value),
                    }))),
                usage
                  ? h('p', { className: 'smn-role-usage' }, '直接引用：' + usage + '。移除前需先处理这些引用。')
                  : h('p', { className: 'smn-role-usage smn-role-usage-empty' }, '无直接引用。'))
            })),
          h('div', { className: 'smn-policy-actions' },
            h('p', {
              className: 'smn-policy-save-hint' + (invalidReason ? ' smn-project-error' : ''),
              role: invalidReason ? 'alert' : undefined,
            },
              invalidReason || (missingBuiltin.length > 0
                ? '当前目录缺少 ' + capabilityLabelsText(missingBuiltin) + ' 能力；相应的工作项、评审或协调者席位可能无法分派。'
                : '保存会更新项目角色目录；仍被席位、约束或未完成工作项直接引用的角色不能移除。')),
            h('div', { className: 'smn-role-actions-buttons' },
              h('button', {
                type: 'button',
                className: 'smn-btn',
                disabled: busy || rows.length >= 32,
                onClick: addRow,
              }, '添加角色'),
              h('button', {
                className: 'smn-btn',
                type: 'submit',
                disabled: busy || !valid || !onUpdateRoles,
              }, '保存角色目录')))))
    }
    function ConstraintPanel({
      project,
      constraints,
      constraintsFile = null,
      busy,
      onCreateConstraint,
      onUpdateConstraint,
      onDeleteConstraint,
      onLoadConstraintBlock,
      onSaveRawConstraints,
      embedded = false,
    }) {
      const [form, setForm] = useState(() => constraintFormFrom(null))
      const [editingId, setEditingId] = useState(null)
      const [formOpen, setFormOpen] = useState(false)
      const [rawOpen, setRawOpen] = useState(false)
      const [rawText, setRawText] = useState('')
      const [rawLoading, setRawLoading] = useState(false)
      const [rawSaving, setRawSaving] = useState(false)
      const [rawError, setRawError] = useState('')
      const [rawBaseVersion, setRawBaseVersion] = useState(null)
      const [rawBaseFingerprint, setRawBaseFingerprint] = useState(null)
      const rawRequestRef = useRef(0)
      const roles = (project?.roleCatalog ?? []).map(role => role.id)
      const valid = constraintFormValid(form)
      const fileState = constraintsFile && typeof constraintsFile === 'object' ? constraintsFile : null
      const fileBlocked = fileState !== null && (
        fileState.enabled === false
        || fileState.available === false
        || fileState.readOnly === true
        || fileState.status === 'read_only'
        || fileState.status === 'unavailable'
      )
      const fileEditable = !fileBlocked

      function setField(name, value) {
        setForm(current => ({ ...current, [name]: value }))
      }

      function resetForm() {
        setForm(constraintFormFrom(null))
        setEditingId(null)
        setFormOpen(false)
      }

      function openCreate() {
        if (!fileEditable) return
        setRawOpen(false)
        setForm(constraintFormFrom(null))
        setEditingId(null)
        setFormOpen(true)
      }

      function editConstraint(constraint) {
        if (!fileEditable) return
        setRawOpen(false)
        setEditingId(constraint.id)
        setForm(constraintFormFrom(constraint))
        setFormOpen(true)
      }

      async function removeConstraint(constraint) {
        if (busy || !fileEditable) return
        await onDeleteConstraint(constraint.id)
      }

      async function submit(event) {
        event.preventDefault()
        if (!valid || busy || !fileEditable) return
        const payload = constraintPayloadFrom(form)
        const ok = editingId === null
          ? await onCreateConstraint(payload)
          : await onUpdateConstraint(editingId, payload)
        if (ok) resetForm()
      }

      function closeRawDrawer() {
        if (rawSaving) return
        rawRequestRef.current += 1
        setRawOpen(false)
        setRawLoading(false)
        setRawError('')
      }

      async function openRawDrawer() {
        if (busy || !fileEditable) return
        resetForm()
        setRawOpen(true)
        setRawError('')
        setRawText('')
        setRawBaseVersion(null)
        setRawBaseFingerprint(null)
        setRawLoading(true)
        rawRequestRef.current += 1
        const requestId = rawRequestRef.current
        try {
          const snapshot = typeof onLoadConstraintBlock === 'function'
            ? await onLoadConstraintBlock()
            : null
          if (requestId !== rawRequestRef.current) return
          if (snapshot === null || snapshot === undefined) {
            setRawError('当前无法读取约束块。')
            return
          }
          setRawBaseVersion(Number.isSafeInteger(snapshot.constraintsVersion) ? snapshot.constraintsVersion : (project?.constraintsVersion ?? 0))
          setRawBaseFingerprint(typeof snapshot.fingerprint === 'string' ? snapshot.fingerprint : null)
          if (snapshot.exists === false && snapshot.error) {
            setRawError(snapshot.error.message ?? '文件缺失；已从当前聚合约束初始化。')
          }
          if (snapshot.readOnly || snapshot.enabled === false || snapshot.available === false) {
            setRawError(snapshot.error?.message ?? '约束文件当前不可编辑。')
            return
          }
          if (snapshot.jsonText === null && snapshot.error && snapshot.exists !== false) {
            setRawError(snapshot.error.message ?? '约束块无法解析，请先在 AGENTS.md 中修复标记。')
            return
          }
          setRawText(typeof snapshot.jsonText === 'string' ? snapshot.jsonText : constraintFileJsonText(constraints))
        } catch (failed) {
          if (requestId === rawRequestRef.current) {
            setRawError(friendlyFailure(failed, '无法读取约束块，请稍后重试。'))
          }
        } finally {
          if (requestId === rawRequestRef.current) setRawLoading(false)
        }
      }

      async function submitRaw(event) {
        event.preventDefault()
        if (rawSaving || rawLoading || busy || !fileEditable) return
        const parsed = parseConstraintFileText(rawText)
        if (!parsed.ok) {
          setRawError(parsed.error)
          return
        }
        if (typeof onSaveRawConstraints !== 'function') {
          setRawError('当前无法保存约束块。')
          return
        }
        setRawSaving(true)
        setRawError('')
        try {
          const result = await onSaveRawConstraints(parsed.constraints, {
            baseVersion: rawBaseVersion,
            baseFingerprint: rawBaseFingerprint,
          })
          if (result?.ok) {
            setRawOpen(false)
            setRawText('')
            return
          }
          setRawError(result?.message ?? '保存失败，请检查后重试。')
        } catch (failed) {
          setRawError(friendlyFailure(failed, '保存失败，请检查后重试。'))
        } finally {
          setRawSaving(false)
        }
      }

      function field(label, child) {
        return h('label', { className: 'smn-policy-field' },
          h('span', { className: 'smn-policy-label' }, label),
          child)
      }

      function check(label, checked, onChange) {
        return h('label', { className: 'smn-policy-check' },
          h('input', {
            type: 'checkbox',
            checked,
            disabled: busy || !fileEditable,
            onChange: event => onChange(event.target.checked),
          }),
          label)
      }

      const typeInfo = CONSTRAINT_TYPE[form.type] ?? CONSTRAINT_TYPE.guideline
      const fileStatusTone = fileState === null
        ? 'neutral'
        : fileState.status === 'synced'
          ? (fileState.readOnly ? 'warn' : 'ok')
          : fileState.status === 'error'
            ? 'error'
            : 'warn'

      return h('section', { className: 'smn-wb-panel smn-constraint', 'aria-label': '项目规约' },
        h('div', { className: 'smn-wb-panel-head' },
          h('div', { className: 'smn-policy-copy' },
            h('h3', { className: 'smn-wb-panel-title' }, embedded ? '当前约束' : '项目规约'),
            h('p', { className: 'smn-muted' }, '与调度策略分离的项目级约束；按可执行程度落在工具守卫、报告校验、人工门禁与评审。约束保存在根目录 AGENTS.md 的结构化约束块中，外部修改会自动同步。')),
          h('div', { className: 'smn-v3-card-actions' },
            h('span', { className: 'smn-wb-panel-meta' }, '规约 v' + (project?.constraintsVersion ?? 0) + ' · ' + constraints.length + ' 条'),
            h('button', {
              type: 'button',
              className: 'smn-btn quiet',
              disabled: busy || !fileEditable,
              onClick: () => { void openRawDrawer() },
            }, '编辑约束块'),
            h('button', { type: 'button', className: 'smn-btn', disabled: busy || !fileEditable, onClick: openCreate }, '新增约束'))),
        fileState !== null
          ? h('div', { className: 'smn-constraint-file-row', 'data-status': fileState.status ?? 'unknown' },
              h('span', { className: 'smn-constraint-file-path' }, '约束来源 AGENTS.md'),
              h('span', {
                className: 'smn-constraint-file-state',
                'data-tone': fileStatusTone,
                title: fileState.error?.message ?? undefined,
              }, constraintFileStatusText(fileState)))
          : null,
        constraints.length
          ? h('ul', { className: 'smn-constraint-list' },
              constraints.map(constraint => {
                const info = CONSTRAINT_TYPE[constraint.type] ?? { label: constraint.type, tone: 'neutral' }
                return h('li', { key: constraint.id, className: 'smn-constraint-item' },
                  h('div', { className: 'smn-constraint-main' },
                    h('div', { className: 'smn-constraint-title-row' },
                      h('span', { className: 'smn-wb-dot tone-' + info.tone, 'aria-hidden': true }),
                      h('span', { className: 'smn-constraint-title' }, constraint.title),
                      h('span', { className: 'smn-constraint-type' }, info.label),
                      constraint.reviewRequired === true
                        ? h('span', { className: 'smn-constraint-badge' }, '评审必审')
                        : null,
                      constraint.enabled === false
                        ? h('span', { className: 'smn-constraint-badge' }, '已停用')
                        : null),
                    constraint.description
                      ? h('div', { className: 'smn-constraint-meta' }, constraint.description)
                      : null,
                    h('div', { className: 'smn-constraint-meta' },
                      constraintScopeText(constraint.scope) + ' · ' + constraintSummary(constraint))),
                  h('div', { className: 'smn-constraint-actions' },
                    h('button', {
                      className: 'smn-btn quiet',
                      type: 'button',
                      disabled: busy || !fileEditable,
                      onClick: () => editConstraint(constraint),
                    }, '编辑'),
                    h('button', {
                      className: 'smn-btn quiet',
                      type: 'button',
                      disabled: busy || !fileEditable,
                      onClick: () => { void removeConstraint(constraint) },
                    }, '删除')))
              }))
          : h('p', { className: 'smn-wb-empty' }, '还没有项目约束。可添加 deny / require / gate / guideline；现有策略已覆盖独立评审、高风险门禁和完成汇报字段。'),
        formOpen
          ? h('div', { className: 'smn-v3-drawer-backdrop', onClick: () => { if (!busy) resetForm() } })
          : null,
        h('form', {
          className: 'smn-policy-form smn-constraint-drawer-form',
          onSubmit: submit,
          hidden: !formOpen,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': editingId === null ? '新增约束' : '编辑约束',
        },
          h('div', { className: 'smn-v3-drawer-head' },
            h('div', { style: { minWidth: 0 } },
              h('div', { className: 'smn-v3-card-hint' }, '项目规约 / 约束'),
              h('h2', { className: 'smn-v3-drawer-title' }, editingId === null ? '新增约束' : '编辑约束'),
              h('p', { className: 'smn-v3-drawer-sub' }, typeInfo.hint + '；仅 owner 可修改，保存后递增规约版本。')),
            h('button', { type: 'button', className: 'smn-btn quiet', disabled: busy, onClick: resetForm }, '关闭')),
          h('div', { className: 'smn-policy-fields' },
            field('类型', h('select', {
              className: 'smn-select',
              value: form.type,
              disabled: busy,
              'aria-label': '约束类型',
              onChange: event => setField('type', event.target.value),
            }, Object.entries(CONSTRAINT_TYPE).map(([id, info]) => h('option', { key: id, value: id }, id + ' · ' + info.label)))),
            field('标题', h('input', {
              className: 'smn-input',
              value: form.title,
              maxLength: 80,
              disabled: busy,
              placeholder: '例如：禁止写入 secrets 目录',
              'aria-label': '约束标题',
              onChange: event => setField('title', event.target.value),
            })),
            field('作用域角色', h('input', {
              className: 'smn-input',
              value: form.rolesText,
              maxLength: 300,
              disabled: busy,
              placeholder: roles.length ? '留空=全部；' + roleLabelsText(roles) : '留空=全部',
              'aria-label': '约束作用域角色',
              onChange: event => setField('rolesText', event.target.value),
            })),
            field('作用域任务类型', h('input', {
              className: 'smn-input',
              value: form.taskTypesText,
              maxLength: 300,
              disabled: busy,
              placeholder: '留空=全部；例如 deploy, release',
              'aria-label': '约束作用域任务类型',
              onChange: event => setField('taskTypesText', event.target.value),
            }))),
          h('div', { className: 'smn-policy-fields' },
            field('说明', h('input', {
              className: 'smn-input',
              value: form.description,
              maxLength: 500,
              disabled: busy,
              placeholder: '给执行者/评审看的简短说明',
              'aria-label': '约束说明',
              onChange: event => setField('description', event.target.value),
            }))),
          h('div', { className: 'smn-policy-fields' },
                field('作用域动作', h('input', {
                  className: 'smn-input',
                  value: form.actionsText,
                  maxLength: 300,
                  disabled: busy,
                  placeholder: form.type === 'deny'
                    ? '留空=全部；匹配工具名，如 write, edit, apply_*'
                    : '留空=全部；匹配工作项声明动作，如 write, deploy',
                  'aria-label': '约束作用域动作',
                  onChange: event => setField('actionsText', event.target.value),
                })),
                field('作用域路径', h('input', {
                  className: 'smn-input',
                  value: form.pathsText,
                  maxLength: 300,
                  disabled: busy,
                  placeholder: form.type === 'deny'
                    ? '留空=全部；匹配文件参数，如 secrets/*'
                    : '留空=全部；匹配工作项声明路径，如 src/*',
                  'aria-label': '约束作用域路径',
                  onChange: event => setField('pathsText', event.target.value),
                }))),
          form.type === 'deny'
            ? h('div', { className: 'smn-policy-fields' },
                field('工具', h('input', {
                  className: 'smn-input',
                  value: form.tool,
                  maxLength: 100,
                  disabled: busy,
                  placeholder: '* 或 bash / write / edit / apply_patch',
                  'aria-label': '约束工具',
                  onChange: event => setField('tool', event.target.value),
                })),
                field('检查参数', h('select', {
                  className: 'smn-select',
                  value: form.argument,
                  disabled: busy,
                  'aria-label': '约束参数类型',
                  onChange: event => setField('argument', event.target.value),
                }, CONSTRAINT_ARGUMENTS.map(item => h('option', { key: item.id, value: item.id }, item.label)))),
                field('匹配模式', h('input', {
                  className: 'smn-input',
                  value: form.pattern,
                  maxLength: 200,
                  disabled: busy,
                  placeholder: '简单通配，例如 secrets/* 或 rm -rf*',
                  'aria-label': '约束匹配模式',
                  onChange: event => setField('pattern', event.target.value),
                })))
            : null,
          form.type === 'require'
            ? h('div', { className: 'smn-policy-fields' },
                field('必填检查项', h('input', {
                  className: 'smn-input',
                  value: form.requiredChecks,
                  maxLength: 600,
                  disabled: busy,
                  placeholder: '逗号分隔；必须为 pass，例如 tests, lint',
                  'aria-label': '约束必填检查项',
                  onChange: event => setField('requiredChecks', event.target.value),
                })),
                field('必填成果', h('input', {
                  className: 'smn-input',
                  value: form.requiredArtifacts,
                  maxLength: 600,
                  disabled: busy,
                  placeholder: '逗号分隔；相对路径/通配，例如 dist/report.json',
                  'aria-label': '约束必填成果',
                  onChange: event => setField('requiredArtifacts', event.target.value),
                })))
            : null,
          form.type === 'gate'
            ? h('div', { className: 'smn-policy-fields' },
                field('门禁阶段', h('select', {
                  className: 'smn-select',
                  value: form.gateStage,
                  disabled: busy,
                  'aria-label': '约束门禁阶段',
                  onChange: event => setField('gateStage', event.target.value),
                },
                h('option', { value: 'execution' }, '执行前批准'),
                h('option', { value: 'completion' }, '完成后批准'))))
            : null,
          form.type === 'guideline'
            ? h('div', { className: 'smn-policy-fields' },
                field('规范文档', h('input', {
                  className: 'smn-input',
                  value: form.docPath,
                  maxLength: 500,
                  disabled: busy,
                  placeholder: '项目内相对路径，例如 AGENTS.md',
                  'aria-label': '规范文档路径',
                  onChange: event => setField('docPath', event.target.value),
                })),
                field('文档哈希', h('input', {
                  className: 'smn-input',
                  value: form.docHash,
                  maxLength: 128,
                  disabled: busy,
                  placeholder: '可留空自动计算；或填 sha256:<hex> 校验现有文档',
                  'aria-label': '规范文档哈希',
                  onChange: event => setField('docHash', event.target.value),
                })))
            : null,
          h('div', { className: 'smn-constraint-preview', 'aria-label': '约束生效预览' },
            h('div', { className: 'smn-constraint-preview-title' }, '生效预览'),
            h('div', { className: 'smn-constraint-meta' }, '生效位置：' + constraintEnforcementText(form.type)),
            h('div', { className: 'smn-constraint-meta' }, '作用域：' + constraintScopeText(constraintScopeFromForm(form))),
            form.type === 'deny'
              ? h('div', { className: 'smn-constraint-meta' }, '动作和路径只匹配可观察的工具调用；未命中路径参数时不会拦截。')
              : h('div', { className: 'smn-constraint-meta' }, '动作和路径匹配工作项声明的 actions/paths；未声明则不命中。'),
            form.type === 'guideline'
              ? h('div', { className: 'smn-constraint-preview-doc' },
                  h('div', { className: 'smn-constraint-meta' }, '文档预览：' + (form.docPath.trim() || '未指定')),
                  h('div', { className: 'smn-constraint-meta' }, '文档哈希：' + (form.docHash.trim() || '保存时按项目目录文档自动计算')))
              : null),
          h('div', { className: 'smn-constraint-checks' },
            check('评审必审（要求 constraintFindings 覆盖）', form.reviewRequired, value => setField('reviewRequired', value)),
            check('启用', form.enabled, value => setField('enabled', value))),
          h('div', { className: 'smn-policy-actions' },
            h('p', { className: 'smn-policy-save-hint' },
              valid
                ? typeInfo.hint + (editingId === null
                    ? '；新增约束会递增规约版本，在途 Run 保持创建时快照。'
                    : '；保存后版本递增，在途 Run 保持创建时快照。')
                : (form.type === 'require'
                    ? 'require 约束至少填写一个必填检查项或必填成果。'
                    : '请填写约束标题与必填字段。')),
            h('div', { className: 'smn-constraint-actions' },
              h('button', {
                className: 'smn-btn quiet',
                type: 'button',
                disabled: busy,
                onClick: resetForm,
              }, '取消'),
              h('button', {
                className: 'smn-btn',
                type: 'submit',
                disabled: busy || !valid || !fileEditable,
              }, editingId === null ? '添加约束' : '保存修改')))),
        rawOpen
          ? h('div', {
              className: 'smn-v3-drawer-backdrop',
              onClick: () => { if (!rawSaving) closeRawDrawer() },
            })
          : null,
        h('form', {
          className: 'smn-policy-form smn-constraint-raw-form',
          onSubmit: submitRaw,
          hidden: !rawOpen,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '编辑约束块',
        },
          h('div', { className: 'smn-v3-drawer-head' },
            h('div', { style: { minWidth: 0 } },
              h('div', { className: 'smn-v3-card-hint' }, '项目规约 / AGENTS.md'),
              h('h2', { className: 'smn-v3-drawer-title' }, '编辑约束块'),
              h('p', { className: 'smn-v3-drawer-sub' }, '只编辑约束块中的 JSON；文件其他正文保持不变。保存后写回 AGENTS.md 并更新项目约束。')),
            h('button', { type: 'button', className: 'smn-btn quiet', disabled: rawSaving, onClick: closeRawDrawer }, '关闭')),
          h('div', { className: 'smn-policy-fields' },
            h('label', { className: 'smn-policy-field' },
              h('span', { className: 'smn-policy-label' }, '约束 JSON'),
              h('textarea', {
                className: 'smn-constraint-raw-text',
                value: rawText,
                rows: 20,
                spellCheck: false,
                disabled: rawSaving || rawLoading || busy || !fileEditable,
                'aria-label': '约束块 JSON',
                onChange: event => {
                  setRawText(event.target.value)
                  if (rawError) setRawError('')
                },
              }))),
          h('p', { className: 'smn-muted' }, rawLoading
            ? '正在读取 AGENTS.md…'
            : '格式：{"format":"' + CONSTRAINT_FILE_FORMAT + '","constraints":[...]}；也接受顶层数组。保存时会校验全部约束与规范文档哈希。'),
          rawError
            ? h('p', { className: 'smn-error', role: 'alert' }, rawError)
            : null,
          h('div', { className: 'smn-policy-actions' },
            h('p', { className: 'smn-policy-save-hint' }, '外部修改会先自动同步；若约束版本已变化，请关闭后重新打开本编辑器，避免覆盖他人修改。'),
            h('div', { className: 'smn-constraint-actions' },
              h('button', {
                className: 'smn-btn quiet',
                type: 'button',
                disabled: rawSaving,
                onClick: closeRawDrawer,
              }, '取消'),
              h('button', {
                className: 'smn-btn',
                type: 'submit',
                disabled: rawSaving || rawLoading || busy || !fileEditable || rawText.trim().length === 0,
              }, rawSaving ? '保存中…' : '保存约束块')))))
    }

    function SettingsGlyph({ name }) {
      const base = {
        className: 'smn-glyph',
        viewBox: '0 0 16 16',
        width: 16,
        height: 16,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }
      if (name === 'sliders') {
        return h('svg', base,
          h('path', { d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }),
          h('circle', { cx: 6, cy: 4.5, r: 1.2, fill: 'currentColor', stroke: 'none' }),
          h('circle', { cx: 10, cy: 8, r: 1.2, fill: 'currentColor', stroke: 'none' }),
          h('circle', { cx: 5, cy: 11.5, r: 1.2, fill: 'currentColor', stroke: 'none' }))
      }
      if (name === 'shield') {
        return h('svg', base,
          h('path', { d: 'M8 2.5 13 4v4c0 3-2.1 4.8-5 5.5C5.1 12.8 3 11 3 8V4z' }),
          h('path', { d: 'm5.5 8.2 1.7 1.7 3.3-3.4' }))
      }
      if (name === 'pulse') {
        return h('svg', base, h('path', { d: 'M1.5 8h2.8l1.4-4 3 8 1.4-4h3.4' }))
      }
      if (name === 'shieldAlert') {
        return h('svg', base,
          h('path', { d: 'M8 2.2 13 4.2v3.6c0 3-2 4.9-5 5.8-3-.9-5-2.8-5-5.8V4.2z' }),
          h('path', { d: 'M8 6v2.5M8 11.1v.1' }))
      }
      if (name === 'refresh') {
        return h('svg', base,
          h('path', { d: 'M2.5 8a5.5 5.5 0 0 1 9.4-3.9L13.5 6' }),
          h('path', { d: 'M13.5 2.5V6H10' }),
          h('path', { d: 'M13.5 8a5.5 5.5 0 0 1-9.4 3.9L2.5 10' }),
          h('path', { d: 'M2.5 13.5V10H6' }))
      }
      return null
    }

    const DIAGNOSTIC_ACTIONS = [
      {
        type: 'diagnostics.reconcile',
        label: '对账在途投递',
        desc: '结算终态投递、重新排队过期租约，并向 DSH 会话历史核对投递回执。',
        confirm: '确认对账在途投递？将结算终态投递、重新排队过期租约，并核对 DSH 会话回执；找到已接受消息时会补记投递事件，不重复提示会话。',
      },
      {
        type: 'diagnostics.rebuild',
        label: '重建读模型',
        desc: '从基线快照与保留事件重建投影，校验摘要；不改流程状态。',
        confirm: '确认重建读模型？将从基线快照与保留事件重放并校验当前投影。',
      },
      {
        type: 'retention.refresh',
        label: '刷新保留策略',
        desc: '按当前策略压缩或清理旧事件；保留审计摘要。',
        confirm: '确认刷新保留策略？将按当前策略压缩超限事件并写入基线快照与摘要。',
      },
    ]

    const DATA_ROLLBACK_ACTION = {
      type: 'data.rollback',
      label: '回滚迁移',
      desc: '恢复迁移前备份；仅在迁移后尚无新提交时可用，回滚后当前版本进入只读。',
      confirm: '确认回滚迁移？将恢复迁移前备份并进入只读；请随后切换到上一版本插件再重启，若继续用当前版本重启会重新迁移。',
    }

    function describeDataVersion(value) {
      if (!value) return null
      const stored = value.storedAggregateVersion ?? value.aggregateSchemaVersion
      const parts = ['数据版本：聚合 v' + value.aggregateSchemaVersion]
      if (stored !== value.aggregateSchemaVersion) parts.push('存储 v' + stored)
      parts.push(value.mode === 'read_only' ? '只读' : '读写')
      const details = []
      if (value.mode === 'read_only') {
        details.push(value.readOnlyReason === 'schema_too_new'
          ? '数据由更高版本插件写入，写入已拒绝；请使用匹配版本'
          : value.readOnlyReason === 'rolled_back'
            ? '已回滚迁移，请切换到上一版本插件后重启'
            : '当前只读')
      }
      if (value.migration) {
        const migration = value.migration
        details.push(migration.status === 'rolled_back'
          ? '迁移 v' + migration.fromVersion + ' → v' + migration.toVersion + ' 已回滚'
          : '迁移 v' + migration.fromVersion + ' → v' + migration.toVersion + (migration.status === 'complete' ? ' 已完成' : ' 进行中'))
      } else {
        details.push('尚未发生数据迁移')
      }
      if (value.rollback?.available) details.push('可在插件内回滚到迁移前备份（仅限迁移后只有启动对账审计事件）')
      else if (value.migration?.status === 'complete') details.push('迁移后已有新提交时需从 DSH_HOME 备份恢复')
      if (value.backupAvailable) details.push('迁移备份可用')
      return { line: parts.join(' · '), help: details.join('。') + '。' }
    }

    function describeMaintenance(type, result) {
      if (type === 'diagnostics.reconcile') {
        const parts = ['检查 ' + (result?.checked ?? 0) + ' 项']
        if (result?.requeued) parts.push('重新排队 ' + result.requeued)
        if (result?.done) parts.push('标记完成 ' + result.done)
        if (result?.failed) parts.push('标记失败 ' + result.failed)
        if (result?.receiptChecked) parts.push('核对会话回执 ' + result.receiptChecked + ' 项')
        if (result?.delivered) parts.push('补记投递 ' + result.delivered)
        return '投递对账完成：' + parts.join(' · ') + '。'
      }
      if (type === 'diagnostics.rebuild') {
        return '读模型已重建：重放 ' + (result?.eventsReplayed ?? 0) + ' 条事件'
          + (result?.changed ? '，已纠正投影。' : '，投影一致。')
      }
      if (type === 'retention.refresh') {
        const pruned = result?.prunedOperations ?? 0
        if (result?.compacted) {
          return '保留策略已刷新：压缩 ' + (result?.droppedEvents ?? 0) + ' 条事件，保留 ' + (result?.retainedEvents ?? 0) + ' 条'
            + (pruned ? '，裁剪 ' + pruned + ' 条操作回执。' : '。')
        }
        return '保留策略已刷新：' + (result?.retainedEvents ?? 0) + ' 条事件均保留'
          + (pruned ? '，裁剪 ' + pruned + ' 条操作回执。' : '。')
      }
      if (type === 'data.rollback') {
        return '迁移已回滚：数据恢复到 v' + (result?.toVersion ?? '?') + '，当前版本进入只读；请切换到上一版本插件后重启。'
      }
      return '维护操作完成。'
    }

    function DiagnosticsPanel({
      core,
      onMaintenance,
      busy = false,
      desktopNotify = false,
      desktopNotifyPermission = 'unsupported',
      onToggleDesktopNotify = null,
    }) {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [itemId, setItemId] = useState('')
      const [refreshKey, setRefreshKey] = useState(0)
      const [actionBusy, setActionBusy] = useState(false)
      const [actionNotice, setActionNotice] = useState('')
      const [actionError, setActionError] = useState('')
      const [confirmAction, setConfirmAction] = useState('')
      const [workItemOptions, setWorkItemOptions] = useState(null)
      const revision = core?.revision ?? 0
      const workItems = sortByCreatedAt(workItemOptions ?? Object.values(core?.snapshot?.workItems ?? {}))
      const workItemsById = new Map(workItems.map(item => [item.id, item]))

      useEffect(() => {
        let cancelled = false
        const controller = new AbortController()
        async function loadDiagnostics() {
          setLoading(true)
          try {
            const query = new URLSearchParams()
            query.set('limit', '100')
            query.set('includeOptions', '1')
            if (itemId) query.set('itemId', itemId)
            const fresh = await request('/core/diagnostics?' + query.toString(), { signal: controller.signal })
            if (cancelled) return
            setData(fresh)
            if (Array.isArray(fresh.workItemOptions)) setWorkItemOptions(fresh.workItemOptions)
            setError('')
          } catch (failed) {
            if (cancelled || failed?.name === 'AbortError') return
            setError(friendlyFailure(failed, '无法读取诊断时间线，请检查 DSH 连接后重试。'))
          } finally {
            if (!cancelled) setLoading(false)
          }
        }
        void loadDiagnostics()
        return () => {
          cancelled = true
          controller.abort()
        }
      }, [revision, itemId, refreshKey])

      const retry = () => setRefreshKey(value => value + 1)
      async function runAction(type) {
        if (actionBusy || busy) return
        if (typeof onMaintenance !== 'function') {
          setActionError('维护操作暂不可用。')
          return
        }
        setActionBusy(true)
        setActionNotice('')
        setActionError('')
        try {
          const result = await onMaintenance(type, {})
          if (!result) return
          setActionNotice(describeMaintenance(type, result))
          setRefreshKey(value => value + 1)
        } catch (failed) {
          setActionError(friendlyFailure(failed, '维护操作未完成，请检查 DSH 连接后重试。'))
        } finally {
          setActionBusy(false)
          setConfirmAction('')
        }
      }
      const errorBlock = error
        ? h('div', { className: 'smn-error smn-diagnostics-error', role: 'alert' },
            h('span', null, error),
            h('button', { className: 'smn-btn', type: 'button', disabled: loading, onClick: retry }, loading ? '重试中…' : '重试'))
        : null
      const tile = (label, value, help, dot) => h('div', { className: 'smn-diag-tile' },
        h('div', { className: 'smn-diag-label' },
          h('span', { className: 'smn-diag-dot ' + dot, 'aria-hidden': true }),
          label),
        h('p', { className: 'smn-diag-value' }, value),
        help ? h('p', { className: 'smn-diag-help' }, help) : null)

      let body = null
      if (data) {
        const schedule = data.schedule ?? {}
        const outbox = data.outbox ?? {}
        const timers = data.timers ?? {}
        const events = data.events ?? {}
        const retention = data.retention ?? {}
        const readModel = data.readModel ?? {}
        const compactedEvents = events.compacted ?? 0
        const scheduleValue = schedule.state === 'paused' ? '已暂停' : '运行中'
        const scheduleHelp = schedule.state === 'paused'
          ? (schedule.pauseReason || '自动推进已暂停')
          : (schedule.assignmentMode === 'claim' ? '领取模式' : schedule.assignmentMode === 'manual' ? '手动分派' : '自动分派')
        const outboxValue = (outbox.pending ?? 0) + ' / ' + (outbox.failed ?? 0)
        const outboxHelp = '待执行 / 失败 · 投递中 ' + (outbox.inflight ?? 0) + ' · 已完成 ' + (outbox.done ?? 0)
        const timerHelp = '等待中的截止时间' + (timers.nextDueAt ? ' · 最近 ' + formatDateTime(timers.nextDueAt) : '')
        const retentionPolicy = retention.policy ?? {}
        const eventHelp = [
          (retentionPolicy.eventMaxAgeDays ?? 30) > 0 ? '保留 ' + retentionPolicy.eventMaxAgeDays + ' 天' : '保留年龄不限',
          (retentionPolicy.eventMaxEvents ?? 20000) > 0 ? '上限 ' + retentionPolicy.eventMaxEvents + ' 条' : '数量不限',
        ].join(' · ')

        const tiles = h('div', { className: 'smn-diag-grid' },
          tile('项目 revision', String(data.revision), '事件追加序号', 'is-blue'),
          tile('调度状态', scheduleValue, scheduleHelp, schedule.state === 'paused' ? 'is-amber' : 'is-green'),
          tile(
            'Outbox',
            outboxValue,
            outboxHelp,
            (outbox.failed ?? 0) > 0
              ? 'is-red'
              : ((outbox.pending ?? 0) + (outbox.inflight ?? 0) > 0 ? 'is-amber' : 'is-blue'),
          ),
          tile('定时器', String(timers.active ?? 0), timerHelp, 'is-violet'),
          tile('事件保留', String(events.retained ?? 0), eventHelp, 'is-amber'))

        const errorsCard = h('section', { className: 'smn-diag-card', 'aria-label': '最近错误' },
          h('div', { className: 'smn-diag-card-head' },
            h('h3', { className: 'smn-diag-card-title' },
              h(SettingsGlyph, { name: 'shieldAlert' }),
              '最近错误'),
            h('span', { className: 'smn-diag-card-hint' }, '最近 ' + (data.recentErrors?.length ?? 0) + ' 条')),
          data.recentErrors?.length
            ? h('ul', { className: 'smn-diagnostics-error-list' },
                data.recentErrors.map((entry, index) => h('li', { key: entry.source + '\u0000' + index, className: 'smn-diagnostics-error-item' },
                  h('div', { className: 'smn-diagnostics-error-head' },
                    h('span', { className: 'smn-diagnostics-error-source' },
                      (entry.source === 'outbox' ? 'Outbox' : '运行') + ' · ' + formatDateTime(entry.at)),
                    h('span', null, entry.title)),
                  h('p', { className: 'smn-diagnostics-error-message' }, entry.message))))
            : h('p', { className: 'smn-diag-card-empty' }, '没有记录到错误；不显示会话正文。'))

        const dataVersion = describeDataVersion(data.dataVersion)
        const availableActions = data.dataVersion?.rollback?.available
          ? [...DIAGNOSTIC_ACTIONS, DATA_ROLLBACK_ACTION]
          : DIAGNOSTIC_ACTIONS
        const pendingAction = availableActions.find(action => action.type === confirmAction) ?? null
        const maintenanceCard = h('section', { className: 'smn-diag-card', 'aria-label': '维护操作' },
          h('div', { className: 'smn-diag-card-head' },
            h('h3', { className: 'smn-diag-card-title' },
              h(SettingsGlyph, { name: 'refresh' }),
              '维护操作'),
            h('span', { className: 'smn-diag-card-hint' }, '需 owner')),
          dataVersion
            ? h('div', { className: 'smn-diag-data-version' },
                h('p', { className: 'smn-diag-data-version-title' }, dataVersion.line),
                h('p', { className: 'smn-diagnostic-sub' }, dataVersion.help))
            : null,
          h('div', { className: 'smn-diag-actions' },
            availableActions.map(action => h('div', { key: action.type, className: 'smn-diag-action' },
              h('div', { className: 'smn-diag-action-copy' },
                h('div', { className: 'smn-diag-action-title' }, action.label),
                h('p', { className: 'smn-diag-action-desc' }, action.desc)),
              h('button', {
                className: 'smn-btn',
                type: 'button',
                disabled: actionBusy || busy,
                'aria-label': '执行：' + action.label,
                onClick: () => {
                  setConfirmAction(action.type)
                  setActionNotice('')
                  setActionError('')
                },
              }, '执行')))),
          pendingAction
            ? h('div', { className: 'smn-diag-confirm', role: 'group', 'aria-label': '确认维护操作' },
                h('p', { className: 'smn-diag-confirm-copy' }, pendingAction.confirm),
                h('div', { className: 'smn-diag-confirm-actions' },
                  h('button', {
                    className: 'smn-btn',
                    type: 'button',
                    disabled: actionBusy || busy,
                    onClick: () => { void runAction(pendingAction.type) },
                  }, actionBusy ? '处理中…' : '确认执行'),
                  h('button', {
                    className: 'smn-btn quiet',
                    type: 'button',
                    disabled: actionBusy || busy,
                    onClick: () => setConfirmAction(''),
                  }, '取消')))
            : null,
          actionNotice ? h('p', { className: 'smn-notice smn-diagnostics-notice', role: 'status' }, actionNotice) : null,
          actionError ? h('div', { className: 'smn-error smn-diagnostics-notice', role: 'alert' }, actionError) : null,
          h('p', { className: 'smn-diag-policy' },
            '保留策略：事件 ' + (retention.policy?.eventMaxAgeDays ?? 30) + ' 天 / ' + (retention.policy?.eventMaxEvents ?? 20000) + ' 条'
            + (retention.compactions ? ' · 已压缩 ' + (retention.compactedEvents ?? 0) + ' 条（' + retention.compactions + ' 次）' : '')
            + (retention.prunedOperations ? ' · 已裁剪操作回执 ' + retention.prunedOperations + ' 条' : '')
            + (readModel.lastRebuiltAt ? ' · 读模型重建于 ' + formatDateTime(readModel.lastRebuiltAt) : '')
            + (readModel.updatedAt ? ' · 读模型元数据更新于 ' + formatDateTime(readModel.updatedAt) : '')))

        const filter = h('div', { className: 'smn-diagnostics-filter' },
          h('label', { className: 'smn-session-field' },
            h('span', { className: 'smn-session-field-label' }, '工作项筛选'),
            h('select', {
              className: 'smn-select',
              value: itemId,
              'aria-label': '诊断工作项筛选',
              onChange: event => setItemId(event.target.value),
            },
            h('option', { value: '' }, '全部事件'),
            workItems.map(item => h('option', { key: item.id, value: item.id }, item.title)))),
          h('button', {
            className: 'smn-btn',
            type: 'button',
            disabled: loading,
            onClick: retry,
          }, loading ? '读取中…' : '刷新'))

        const timeline = data.timeline?.length
          ? h('ol', { className: 'smn-timeline' },
              data.timeline.map(entry => {
                const workItem = entry.workItemId ? workItemsById.get(entry.workItemId) : null
                return h('li', {
                  key: entry.seq,
                  className: 'smn-timeline-item',
                  'data-event-type': entry.type,
                  'data-event-seq': entry.seq,
                },
                h('div', { className: 'smn-timeline-head' },
                  h('span', { className: 'smn-timeline-seq' }, '#' + entry.seq),
                  h('span', { className: 'smn-timeline-title' }, entry.title),
                  h('time', { className: 'smn-timeline-time', dateTime: entry.at ?? undefined }, formatDateTime(entry.at))),
                entry.summary ? h('p', { className: 'smn-timeline-summary' }, entry.summary) : null,
                h('div', { className: 'smn-timeline-meta' },
                  h('span', null, actorKindLabel(entry.actorKind)),
                  workItem ? h('span', null, '工作项 · ' + workItem.title) : null,
                  entry.type ? h('span', null, entry.type) : null))
              }))
          : h('div', { className: 'smn-diagnostics-empty' },
              compactedEvents > 0
                ? '更早事件已压缩，保留时间线中没有可显示的事件。'
                : (itemId ? '当前工作项还没有事件。' : '还没有事件记录。'))
        const compactedNote = compactedEvents > 0
          ? h('p', { className: 'smn-diagnostic-sub smn-diagnostics-compacted' },
              '更早的 ' + compactedEvents + ' 条事件已压缩到基线快照 #' + (events.baseSeq ?? retention.baseSeq ?? 0) + '；时间线只显示保留事件。')
          : null

        const metrics = data.metrics ?? null
        const globalRate = metrics?.globalRateLimit ?? null
        const persistence = metrics?.persistence ?? null
        const logSink = metrics?.logs?.sink ?? null
        const notificationChannels = Array.isArray(metrics?.notifications?.channels) ? metrics.notifications.channels : []
        const notificationHelp = notificationChannels.length > 0
          ? notificationChannels.map(channel => {
              const label = channel.channel === 'im' ? 'IM' : 'webhook'
              const availability = channel.enabled ? '' : (channel.configured ? '（未连接）' : '（未配置）')
              return label + availability + ' 发送 ' + (channel.delivered ?? 0) + ' / 失败 ' + (channel.failed ?? 0) + ' / 重试 ' + (channel.retried ?? 0)
            }).join(' · ')
          : '可选 webhook / IM 默认关闭'
        const savedMetricsAt = persistence?.global?.lastSavedAt ?? persistence?.project?.lastSavedAt ?? null
        const desktopNotifyPermissionText = desktopNotifyPermission === 'unsupported'
          ? '当前浏览器不支持系统通知。'
          : desktopNotifyPermission === 'denied'
            ? '浏览器已拒绝通知权限；可在浏览器设置中允许后重新启用。'
            : desktopNotify
              ? '已启用：页面打开时每 10 秒检查全部项目的新开放异常并显示系统桌面通知；不发送会话正文。'
              : '未启用：启用后浏览器会请求通知权限，页面打开期间为新的开放异常显示桌面通知；不发送会话正文。'
        const desktopNotifyRow = typeof onToggleDesktopNotify === 'function'
          ? h('div', { className: 'smn-diag-action smn-diag-notify' },
              h('div', { className: 'smn-diag-action-copy' },
                h('div', { className: 'smn-diag-action-title' }, '桌面通知'),
                h('p', { className: 'smn-diag-action-desc' }, desktopNotifyPermissionText)),
              h('button', {
                className: 'smn-btn',
                type: 'button',
                'aria-label': desktopNotify ? '关闭桌面通知' : '启用桌面通知',
                onClick: () => { if (typeof onToggleDesktopNotify === 'function') void onToggleDesktopNotify() },
              }, desktopNotify ? '关闭桌面通知' : '启用桌面通知'))
          : null
        const metricItem = (label, value, help) => h('div', { className: 'smn-metrics-item' },
          h('p', { className: 'smn-metrics-label' }, label),
          h('p', { className: 'smn-metrics-value' }, value),
          help ? h('p', { className: 'smn-metrics-help' }, help) : null)
        const metricsCard = metrics
          ? h('section', { className: 'smn-diag-card smn-diag-metrics', 'aria-label': '运行指标' },
              h('div', { className: 'smn-diag-card-head' },
                h('div', {},
                  h('h3', { className: 'smn-diag-card-title' }, h(SettingsGlyph, { name: 'pulse' }), '运行指标'),
                  h('p', { className: 'smn-diagnostic-sub' }, '运行与队列计数的只读摘要；不记录 Agent 报文与会话正文。')),
                h('span', { className: 'smn-diag-card-hint' }, '只读')),
              h('div', { className: 'smn-metrics-grid' },
                metricItem(
                  '工作项',
                  (metrics.workItems?.total ?? 0) + ' 项',
                  '就绪未分派 ' + (metrics.workItems?.readyUnassigned?.count ?? 0) + ' · 最久 ' + formatDuration(metrics.workItems?.readyUnassigned?.maxMs),
                ),
                metricItem(
                  '运行与回执',
                  (metrics.runs?.active ?? 0) + ' 活跃 / ' + (metrics.runs?.total ?? 0) + ' 次',
                  '平均 ' + formatDuration(metrics.runs?.duration?.avgMs) + ' · P95 ' + formatDuration(metrics.runs?.duration?.p95Ms)
                    + ' · 回执 ' + (metrics.runs?.receipt?.deliveredWithReceipt ?? 0) + '/' + ((metrics.runs?.receipt?.deliveredWithReceipt ?? 0) + (metrics.runs?.receipt?.deliveredWithoutReceipt ?? 0)),
                ),
                metricItem(
                  '重试与异常',
                  '重试 ' + (metrics.workItems?.retryAttempts ?? 0) + ' 次 · 异常 ' + (metrics.exceptions?.open ?? 0) + ' 待处理',
                  '评审 ' + (metrics.reviews?.passed ?? 0) + ' 通过 / ' + (metrics.reviews?.failed ?? 0) + ' 驳回 · 异常累计 ' + (metrics.exceptions?.total ?? 0),
                ),
                metricItem(
                  'Outbox',
                  ((metrics.outbox?.pending ?? 0) + (metrics.outbox?.inflight ?? 0)) + ' 待处理 / ' + (metrics.outbox?.failed ?? 0) + ' 失败',
                  '最老待处理 ' + formatDuration(metrics.outbox?.oldestPendingAgeMs),
                ),
                metricItem(
                  '定时器',
                  (metrics.timers?.active ?? 0) + ' 活动',
                  (metrics.timers?.overdue ?? 0) > 0 ? (metrics.timers?.overdue ?? 0) + ' 过期 · 最久 ' + formatDuration(metrics.timers?.maxOverdueMs) : '无过期定时器',
                ),
                metricItem(
                  'Actor 队列',
                  '当前 ' + (metrics.actor?.queueDepth ?? 0) + ' · 峰值 ' + (metrics.actor?.maxQueueDepth ?? 0),
                  '已处理 ' + (metrics.actor?.processed ?? 0) + ' · P95 ' + formatDuration(metrics.actor?.recent?.p95Ms) + ' · 失败 ' + (metrics.actor?.failed ?? 0),
                ),
                metricItem(
                  '预算',
                  formatBudgetNumber(metrics.budget?.usage?.projectTokens ?? 0) + ' / ' + ((metrics.budget?.limits?.projectDailyTokens ?? 0) > 0 ? formatBudgetNumber(metrics.budget.limits.projectDailyTokens) : '不限') + ' Token',
                  '唤醒 ' + (metrics.budget?.usage?.projectWakeups ?? 0) + ' / ' + ((metrics.budget?.limits?.projectDailyWakeups ?? 0) > 0 ? formatBudgetNumber(metrics.budget.limits.projectDailyWakeups) : '不限') + ' · 告警 ' + ((metrics.budget?.warnings ?? 0) + (metrics.budget?.violations ?? 0)),
                ),
                metricItem(
                  '全局限流',
                  globalRate?.enabled ? '已用 ' + (globalRate.used ?? 0) + ' / ' + (globalRate.max ?? 0) : '未启用',
                  globalRate?.enabled
                    ? '窗口 ' + Math.round((globalRate.windowMs ?? 0) / 1000) + ' 秒 · 已放行 ' + (globalRate.allowed ?? 0) + ' · 已拒绝 ' + (globalRate.rejected ?? 0)
                    : '可用 SMN_GLOBAL_RATE_MAX 配置；当前仅项目级限流生效',
                ),
                metricItem(
                  '日志与持久化',
                  '日志 ' + (metrics.logs?.total ?? 0) + ' 条',
                  '缓冲 ' + (metrics.logs?.buffered ?? 0) + ' · 轮转 ' + (logSink?.rotations ?? 0) + ' 次'
                    + ' · 指标保存 ' + (savedMetricsAt ? formatDateTime(savedMetricsAt) : '未保存'),
                ),
                metricItem(
                  '通知',
                  metrics.notifications?.enabled ? '已启用' : '未启用',
                  notificationHelp,
                )),
              desktopNotifyRow)
          : null

        const timelineCard = h('section', { className: 'smn-diag-card smn-diag-timeline', 'aria-label': '事件时间线' },
          h('div', { className: 'smn-diag-card-head' },
            h('div', {},
              h('h3', { className: 'smn-diag-card-title' }, '事件时间线'),
              h('p', { className: 'smn-diagnostic-sub' }, '保留事件按最新优先；不显示原始 payload 与会话正文。')),
            filter),
          compactedNote,
          timeline)

        body = h(React.Fragment, null,
          errorBlock,
          tiles,
          h('div', { className: 'smn-diag-grid-2' }, errorsCard, maintenanceCard),
          metricsCard,
          timelineCard)
      } else if (loading) {
        body = h('div', { className: 'smn-session-loading', role: 'status' }, '正在读取诊断…')
      } else {
        body = errorBlock
      }

      return h('div', { className: 'smn-diagnostics-page' }, body)
    }

    function MobileWorkbenchNav({ active, onChange }) {
      const views = [
        { id: 'workbench', label: '工作台' },
        { id: 'goals', label: '目标与团队' },
      ]
      return h('nav', { className: 'smn-mobile-nav', 'aria-label': '移动工作台视图' },
        views.map(view => h('button', {
          key: view.id,
          type: 'button',
          className: 'smn-mobile-nav-btn',
          'aria-pressed': active === view.id,
          onClick: () => onChange(view.id),
        }, view.label)))
    }

    function MobileWorkItemRow({ item, seatsById, runsById, onOpen }) {
      const state = workItemDisplayState(item)
      const lastRunId = (item.runIds ?? []).slice(-1)[0]
      const lastRun = lastRunId ? runsById.get(lastRunId) : null
      const assignee = item.assigneeSeatId ? seatsById.get(item.assigneeSeatId) : null
      const reviewer = item.reviewerSeatId ? seatsById.get(item.reviewerSeatId) : null
      const parts = [state.label]
      const waiting = waitingOnRowText(item)
      if (waiting) parts.push(waiting)
      if (item.requiredRole) parts.push('角色 ' + roleLabel(item.requiredRole))
      if (assignee) parts.push('席位 ' + assignee.label)
      if (reviewer) parts.push('评审 ' + reviewer.label)
      if (lastRun) parts.push((RUN_KIND[lastRun.kind] ?? lastRun.kind) + ' ' + (RUN_STATE[lastRun.state]?.label ?? lastRun.state))
      return h('li', { className: 'smn-mobile-row-item', 'data-work-item-id': item.id },
        h('button', {
          type: 'button',
          className: 'smn-mobile-row',
          'aria-haspopup': 'dialog',
          'aria-label': '查看详情：' + item.title,
          onClick: () => onOpen(item.id),
        },
        h('span', { className: 'smn-mobile-row-main' },
          h('span', { className: 'smn-mobile-row-title' },
            h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
            item.title),
          h('span', { className: 'smn-mobile-row-meta' }, parts.join(' · '))),
        h('span', { className: 'smn-mobile-row-hint' }, '详情')))
    }

    function MobileWorkGroup({ title, items, seatsById, runsById, onOpen, emptyText, total }) {
      return h('section', { className: 'smn-wb-panel smn-mobile-section', 'aria-label': title },
        h('div', { className: 'smn-wb-panel-head' },
          h('h3', { className: 'smn-wb-panel-title' }, title),
          h('span', { className: 'smn-wb-panel-meta' }, (total ?? items.length) + ' 项')),
        items.length
          ? h('ul', { className: 'smn-mobile-list' },
              items.map(item => h(MobileWorkItemRow, {
                key: item.id,
                item,
                seatsById,
                runsById,
                onOpen,
              })))
          : h('p', { className: 'smn-wb-empty-line' }, emptyText))
    }

    function MobileDetailSheet({
      item,
      objective,
      seatsById,
      workItemsById,
      runsById,
      verdicts,
      openExceptions,
      onClose,
      onResolveException,
      onOpenItem,
      busy = false,
      error = '',
      notice = '',
    }) {
      const [pendingDecision, setPendingDecision] = useState(null)
      useEffect(() => {
        setPendingDecision(null)
      }, [item.id])
      useEffect(() => {
        function onKeyDown(event) {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        const previous = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.body.style.overflow = previous
        }
      }, [onClose])

      const state = workItemDisplayState(item)
      const runs = (item.runIds ?? []).map(id => runsById.get(id)).filter(Boolean)
      const latestRun = runs[runs.length - 1] ?? null
      const latestReview = runs.filter(run => run.kind === 'review').slice(-1)[0] ?? null
      const latestVerdict = latestReview ? verdicts[latestReview.id] ?? null : null
      const assignee = item.assigneeSeatId ? seatsById.get(item.assigneeSeatId) : null
      const reviewer = item.reviewerSeatId ? seatsById.get(item.reviewerSeatId) : null
      const capabilities = item.requiredCapabilities ?? []
      const dependencies = (item.dependencies ?? []).map(id => workItemsById.get(id)?.title ?? id)
      const itemExceptions = openExceptions.filter(exception => exception.workItemId === item.id)
      const runText = latestRun
        ? (RUN_KIND[latestRun.kind] ?? latestRun.kind) + ' · ' + (RUN_STATE[latestRun.state]?.label ?? latestRun.state)
        : '尚未运行'
      const reviewText = item.reviewCycles > 0
        ? item.reviewCycles + ' 轮' + (latestVerdict ? ' · ' + (latestVerdict.verdict === 'pass' ? '通过' : '驳回') : '')
        : null
      const exceptionText = itemExceptions.length
        ? itemExceptions.map(exception => EXCEPTION_KIND[exception.kind]?.label ?? exception.kind).join(' · ') + '（可在下方处理）'
        : null
      const pendingException = pendingDecision
        ? itemExceptions.find(exception => exception.id === pendingDecision.exceptionId) ?? null
        : null

      async function decide(exception, option) {
        if (busy || typeof onResolveException !== 'function') return
        if (option === 'reject' || option === 'cancel') {
          setPendingDecision({ exceptionId: exception.id, option })
          return
        }
        const ok = await onResolveException(exception, option)
        if (ok !== false) setPendingDecision(null)
      }

      async function confirmDecision(exception, option) {
        if (busy || typeof onResolveException !== 'function') return
        const ok = await onResolveException(exception, option)
        if (ok !== false) setPendingDecision(null)
      }

      function row(label, value) {
        if (value === null || value === undefined || value === '') return null
        return h('div', { className: 'smn-sheet-row' },
          h('span', { className: 'smn-sheet-label' }, label),
          h('span', { className: 'smn-sheet-value' }, value))
      }

      return h('div', { className: 'smn-sheet-backdrop', onClick: onClose },
        h('div', {
          className: 'smn-sheet',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'smn-sheet-title',
          onClick: event => event.stopPropagation(),
        },
        h('div', { className: 'smn-sheet-grab', 'aria-hidden': true }),
        h('div', { className: 'smn-sheet-head' },
          h('div', { className: 'smn-sheet-heading' },
            h('h2', { id: 'smn-sheet-title', className: 'smn-sheet-title' }, item.title),
            h('span', { className: 'smn-sheet-state' },
              h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
              state.label)),
          h('button', {
            type: 'button',
            className: 'smn-btn quiet smn-sheet-close',
            autoFocus: true,
            onClick: onClose,
          }, '关闭')),
        h('div', { className: 'smn-sheet-body' },
          row('目标', objective?.title ?? null),
          row('当前等待', waitingOnText(item)),
          row('负责角色', item.requiredRole ? roleLabel(item.requiredRole) : '不限角色'),
          row('阶段', item.phase ?? null),
          row('任务类型', item.taskType ?? null),
          row('涉及路径', Array.isArray(item.paths) && item.paths.length ? item.paths.join(' · ') : null),
          row('涉及动作', Array.isArray(item.actions) && item.actions.length ? item.actions.join(' · ') : null),
          row('能力要求', capabilities.length ? capabilityLabelsText(capabilities) : null),
          row('执行席位', assignee?.label ?? (item.state === 'ready' || item.state === 'open' ? '未分派' : null)),
          row('评审席位', reviewer?.label ?? (item.state === 'review' ? '等待选择评审席位' : null)),
          row('运行', runText),
          row('评审', reviewText),
          row('验收标准', (item.acceptanceCriteria ?? []).join(' · ')),
          row('依赖', dependencies.length ? dependencies.join(' · ') : null),
          row('相关异常', exceptionText)),
        error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null,
        notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null,
        h('section', { className: 'smn-sheet-decision', 'aria-label': '待你决定', 'data-sheet-decision': itemExceptions.length },
          h('h3', { className: 'smn-sheet-decision-title' }, '待你决定'),
          itemExceptions.length === 0
            ? h('p', { className: 'smn-sheet-note' }, '当前没有待你处理的异常；可查看完整详情。')
            : itemExceptions.map(exception => {
                const kind = EXCEPTION_KIND[exception.kind] ?? { label: exception.kind, hint: exception.reason }
                const summary = exceptionSummary(exception, workItemsById, runsById)
                const pendingOption = pendingException && pendingException.id === exception.id
                  ? pendingDecision.option
                  : null
                return h('div', {
                  key: exception.id,
                  className: 'smn-v3-decision-row',
                  'data-sheet-exception': exception.kind,
                },
                h('div', { className: 'smn-v3-decision-main' },
                  h('div', { className: 'smn-v3-decision-title' }, kind.label),
                  h('p', { className: 'smn-v3-decision-meta' },
                    [summary, kind.hint && kind.hint !== summary ? kind.hint : null].filter(Boolean).join(' · '))),
                h('div', { className: 'smn-v3-card-actions' },
                  (exception.options ?? []).map(option => h('button', {
                    key: option,
                    type: 'button',
                    className: 'smn-btn' + (option === 'cancel' ? ' quiet' : ''),
                    disabled: busy || typeof onResolveException !== 'function',
                    onClick: () => { void decide(exception, option) },
                  }, EXCEPTION_OPTION[option] ?? option))),
                pendingOption
                  ? h('div', { className: 'smn-v3-decision-confirm', role: 'group', 'aria-label': '确认操作' },
                      h('span', { className: 'smn-wb-hint' }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption) + '？'),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn',
                        disabled: busy,
                        onClick: () => { void confirmDecision(exception, pendingOption) },
                      }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption)),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn quiet',
                        disabled: busy,
                        onClick: () => setPendingDecision(null),
                      }, '返回'))
                  : null)
              })),
        h('div', { className: 'smn-sheet-actions' },
          h('button', {
            type: 'button',
            className: 'smn-btn',
            disabled: busy || typeof onOpenItem !== 'function',
            onClick: () => {
              if (typeof onOpenItem !== 'function') return
              onClose()
              onOpenItem(item.id)
            },
          }, '查看完整详情'))))
    }

    function WorkItemDetailPage({
      itemId,
      core,
      activity,
      loading = false,
      error = '',
      notice = '',
      busy = false,
      onBack,
      onOpenItem,
      onUpdateDependencies,
      onResolveException,
    }) {
      const [editingDeps, setEditingDeps] = useState(false)
      const [depDraft, setDepDraft] = useState([])
      const [depPick, setDepPick] = useState('')
      const [pendingDecision, setPendingDecision] = useState(null)
      useEffect(() => {
        setEditingDeps(false)
        setDepDraft([])
        setDepPick('')
        setPendingDecision(null)
      }, [itemId])
      const snapshot = core?.snapshot ?? {}
      const item = snapshot.workItems?.[itemId] ?? null
      const objective = item?.objectiveId ? snapshot.objectives?.[item.objectiveId] ?? null : null
      const allItems = Object.values(snapshot.workItems ?? {})
      const workItemsById = new Map(allItems.map(entry => [entry.id, entry]))
      const allRuns = Object.values(snapshot.runs ?? {})
      const runsById = new Map(allRuns.map(run => [run.id, run]))
      const seatsById = new Map(Object.values(snapshot.seats ?? {}).map(seat => [seat.id, seat]))
      const verdicts = snapshot.verdicts ?? {}
      const exceptions = item
        ? Object.values(snapshot.exceptions ?? {}).filter(exception => exception.workItemId === item.id && exception.state === 'open')
        : []
      const itemRuns = item ? (item.runIds ?? []).map(id => runsById.get(id)).filter(Boolean) : []
      const latestRun = itemRuns[itemRuns.length - 1] ?? null
      const latestReview = itemRuns.filter(run => run.kind === 'review').slice(-1)[0] ?? null
      const latestVerdict = latestReview ? verdicts[latestReview.id] ?? null : null
      const events = (Array.isArray(activity?.timeline) ? activity.timeline : []).filter(event => event.workItemId === itemId).slice(-10)
      const backButton = h('button', { type: 'button', className: 'smn-btn quiet', style: { paddingLeft: 0 }, onClick: onBack }, '← 返回')
      if (!item) {
        return h('div', { className: 'smn-v3-goal-page smn-v3-item-page' },
          h('div', { className: 'smn-v3-target-head' },
            h('div', { style: { minWidth: 0 } },
              backButton,
              h('h2', { className: 'smn-v3-target-title' }, '工作项详情'))),
          error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null,
          loading
            ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取工作项详情…')
            : h('p', { className: 'smn-v3-empty' }, '工作项不存在，可能已被取消或移除。'))
      }
      const state = workItemDisplayState(item)
      const assignee = item.assigneeSeatId ? seatsById.get(item.assigneeSeatId) : null
      const reviewer = item.reviewerSeatId ? seatsById.get(item.reviewerSeatId) : null
      const dependencies = (item.dependencies ?? []).map(id => workItemsById.get(id) ?? { id, title: id, state: 'open' })
      const capabilities = item.requiredCapabilities ?? []
      const canEditDependencies = workItemDependenciesEditable(item)
      const dependencyCandidates = allItems
        .filter(candidate => candidate.id !== item.id)
        .filter(candidate => !depDraft.includes(candidate.id))
        .filter(candidate => candidate.state !== 'cancelled' && candidate.state !== 'superseded')
        .sort((left, right) => (
          String(left.title ?? '').localeCompare(String(right.title ?? ''))
          || String(left.id).localeCompare(String(right.id))
        ))
      const openExceptionText = exceptions.length
        ? exceptions.map(exception => EXCEPTION_KIND[exception.kind]?.label ?? exception.kind).join(' · ')
        : null
      function openDepsEditor() {
        if (!canEditDependencies || busy) return
        setDepDraft([...(item.dependencies ?? [])])
        setDepPick('')
        setEditingDeps(true)
      }
      function cancelDepsEdit() {
        if (busy) return
        setEditingDeps(false)
        setDepDraft([])
        setDepPick('')
      }
      function addDependency() {
        if (busy || !depPick) return
        setDepDraft(current => (current.includes(depPick) ? current : [...current, depPick]))
        setDepPick('')
      }
      function removeDependency(dependencyId) {
        if (busy) return
        setDepDraft(current => current.filter(id => id !== dependencyId))
      }
      async function saveDependencies() {
        if (busy || !onUpdateDependencies) return
        const ok = await onUpdateDependencies(item.id, depDraft)
        if (ok) setEditingDeps(false)
      }
      async function decide(exception, option) {
        if (busy || typeof onResolveException !== 'function') return
        if (option === 'reject' || option === 'cancel') {
          setPendingDecision({ exceptionId: exception.id, option })
          return
        }
        const ok = await onResolveException(exception, option)
        if (ok !== false) setPendingDecision(null)
      }
      async function confirmDecision(exception, option) {
        if (busy || typeof onResolveException !== 'function') return
        const ok = await onResolveException(exception, option)
        if (ok !== false) setPendingDecision(null)
      }
      const metaRows = [
        ['目标', objective?.title ?? null],
        ['当前等待', waitingOnText(item)],
        ['负责角色', item.requiredRole ? roleLabel(item.requiredRole) : '不限角色'],
        ['阶段', item.phase ?? null],
        ['任务类型', item.taskType ?? null],
        ['涉及路径', Array.isArray(item.paths) && item.paths.length ? item.paths.join(' · ') : null],
        ['涉及动作', Array.isArray(item.actions) && item.actions.length ? item.actions.join(' · ') : null],
        ['能力要求', capabilities.length ? capabilityLabelsText(capabilities) : null],
        ['执行席位', assignee?.label ?? (item.state === 'ready' || item.state === 'open' ? '未分派' : null)],
        ['评审席位', reviewer?.label ?? (item.state === 'review' ? '等待选择评审席位' : null)],
        ['评审轮次', item.reviewCycles > 0 ? item.reviewCycles + ' 轮' + (latestVerdict ? ' · ' + (latestVerdict.verdict === 'pass' ? '通过' : '驳回') : '') : null],
        ['相关异常', openExceptionText],
      ].filter(entry => entry[1] !== null && entry[1] !== undefined && entry[1] !== '')
      return h('div', { className: 'smn-v3-goal-page smn-v3-item-page', 'data-work-item-id': item.id },
        h('div', { className: 'smn-v3-target-head' },
          h('div', { style: { minWidth: 0 } },
            backButton,
            h('h2', { className: 'smn-v3-target-title' }, item.title),
            h('p', { className: 'smn-v3-target-meta' },
              (objective?.title ?? '工作项') + ' · ' + state.label
              + (waitingOnRowText(item) ? ' · ' + waitingOnRowText(item) : '')
              + (item.requiresApproval ? ' · 发布门禁' : ''))),
          h('div', { className: 'smn-v3-card-actions' },
            h('span', { className: 'smn-v3-status' },
              h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
              state.label))),
        error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null,
        notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null,
        exceptions.length > 0
          ? h('section', { className: 'smn-v3-card', 'aria-label': '待你决定', 'data-detail-decision': exceptions.length },
              h('div', { className: 'smn-v3-card-head' },
                h('div', {},
                  h('h3', { className: 'smn-v3-section-title', style: { margin: 0, fontSize: '15px' } }, '待你决定'),
                  h('p', { className: 'smn-v3-card-hint', style: { margin: '4px 0 0' } },
                    '可直接在这里处理；提交后会刷新当前详情。拒绝与取消工作项需要再次确认。')),
                h('span', { className: 'smn-v3-drawer-item-tag' }, exceptions.length + ' 项')),
              exceptions.map(exception => {
                const kind = EXCEPTION_KIND[exception.kind] ?? { label: exception.kind, hint: exception.reason }
                const summary = exceptionSummary(exception, workItemsById, runsById)
                const pendingOption = pendingDecision && pendingDecision.exceptionId === exception.id
                  ? pendingDecision.option
                  : null
                return h('div', {
                  key: exception.id,
                  className: 'smn-v3-decision-row',
                  'data-detail-exception': exception.kind,
                },
                h('div', { className: 'smn-v3-decision-main' },
                  h('div', { className: 'smn-v3-decision-title' }, kind.label),
                  h('p', { className: 'smn-v3-decision-meta' }, [summary, kind.hint && kind.hint !== summary ? kind.hint : null].filter(Boolean).join(' · '))),
                h('div', { className: 'smn-v3-card-actions' },
                  (exception.options ?? []).map(option => h('button', {
                    key: option,
                    type: 'button',
                    className: 'smn-btn' + (option === 'cancel' ? ' quiet' : ''),
                    disabled: busy || typeof onResolveException !== 'function',
                    onClick: () => { void decide(exception, option) },
                  }, EXCEPTION_OPTION[option] ?? option))),
                pendingOption
                  ? h('div', { className: 'smn-v3-decision-confirm', role: 'group', 'aria-label': '确认操作' },
                      h('span', { className: 'smn-wb-hint' }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption) + '？'),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn',
                        disabled: busy,
                        onClick: () => { void confirmDecision(exception, pendingOption) },
                      }, '确认' + (EXCEPTION_OPTION[pendingOption] ?? pendingOption)),
                      h('button', {
                        type: 'button',
                        className: 'smn-btn quiet',
                        disabled: busy,
                        onClick: () => setPendingDecision(null),
                      }, '返回'))
                  : null)
              }))
          : null,
        h('section', { className: 'smn-v3-card' },
          h('div', { className: 'smn-v3-card-head' },
            h('div', {},
              h('h3', { className: 'smn-v3-section-title', style: { margin: 0, fontSize: '15px' } }, '状态与信息'),
              h('p', { className: 'smn-v3-card-hint', style: { margin: '4px 0 0' } },
                '当前状态、席位、评审与异常集中在这里；有开放异常时可直接在下方决定。')),
            item.requiresApproval ? h('span', { className: 'smn-v3-drawer-item-tag' }, '门禁') : null),
          h('div', { className: 'smn-v3-meta-grid' }, metaRows.map(entry => h('div', { key: entry[0], className: 'smn-v3-meta-row' },
            h('span', { className: 'smn-v3-meta-label' }, entry[0]),
            h('span', { className: 'smn-v3-meta-value' }, String(entry[1]))))),
          item.brief ? h('p', { className: 'smn-v3-empty', style: { marginTop: '12px' } }, item.brief) : null,
          (item.acceptanceCriteria ?? []).length
            ? h('div', { className: 'smn-v3-item-acceptance' },
                h('h4', null, '验收标准'),
                h('ul', null, item.acceptanceCriteria.map((criterion, index) => h('li', { key: index }, criterion))))
            : null,
          h('div', { className: 'smn-v3-item-deps' },
            h('div', { className: 'smn-v3-item-deps-head' },
              h('h4', null, '依赖'),
              canEditDependencies && !editingDeps
                ? h('button', {
                    type: 'button',
                    className: 'smn-btn quiet',
                    disabled: busy,
                    onClick: openDepsEditor,
                  }, '编辑依赖')
                : null),
            editingDeps
              ? h('div', { className: 'smn-v3-deps-editor', role: 'group', 'aria-label': '编辑工作项依赖' },
                  h('p', { className: 'smn-v3-item-deps-empty' },
                    '仅尚未开始执行的工作项可以调整依赖；保存会校验依赖环并重新计算就绪状态。'),
                  depDraft.length === 0
                    ? h('p', { className: 'smn-v3-item-deps-empty' }, '尚未选择前置工作项。')
                    : h('ul', { className: 'smn-v3-deps-selected' }, depDraft.map(dependencyId => {
                        const dependency = workItemsById.get(dependencyId)
                        const dependencyTitle = dependency?.title ?? dependencyId
                        return h('li', { key: dependencyId, className: 'smn-v3-deps-selected-row' },
                          h('span', null, dependencyTitle),
                          h('button', {
                            type: 'button',
                            className: 'smn-btn quiet',
                            disabled: busy,
                            'aria-label': '移除前置：' + dependencyTitle,
                            onClick: () => removeDependency(dependencyId),
                          }, '移除'))
                      })),
                  h('div', { className: 'smn-v3-deps-picker' },
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '添加前置工作项'),
                      h('select', {
                        className: 'smn-select',
                        value: depPick,
                        disabled: busy || dependencyCandidates.length === 0,
                        'aria-label': '添加前置工作项',
                        onChange: event => setDepPick(event.target.value),
                      },
                      h('option', { value: '' }, dependencyCandidates.length === 0 ? '没有可添加的工作项' : '选择要添加的工作项'),
                      dependencyCandidates.map(candidate => h('option', { key: candidate.id, value: candidate.id },
                        (candidate.title ?? candidate.id) + ' · ' + workItemDisplayState(candidate).label)))),
                    h('button', {
                      type: 'button',
                      className: 'smn-btn',
                      disabled: busy || !depPick,
                      onClick: addDependency,
                    }, '添加')),
                  h('div', { className: 'smn-v3-card-actions' },
                    h('button', {
                      type: 'button',
                      className: 'smn-btn',
                      disabled: busy || !onUpdateDependencies,
                      onClick: () => { void saveDependencies() },
                    }, '保存依赖'),
                    h('button', {
                      type: 'button',
                      className: 'smn-btn quiet',
                      disabled: busy,
                      onClick: cancelDepsEdit,
                    }, '取消')),
                  h('p', { className: 'smn-v3-item-deps-empty' },
                    '取消/取代的工作项不会出现在添加列表中；依赖环会在保存时被拒绝。'))
              : dependencies.length > 0
                ? dependencies.map(dependency => h('button', {
                    key: dependency.id,
                    type: 'button',
                    className: 'smn-v3-drawer-item',
                    onClick: () => { if (dependency.id !== item.id && typeof onOpenItem === 'function') onOpenItem(dependency.id) },
                  },
                  h('span', { className: 'smn-v3-drawer-item-tag' }, dependency.id === item.id ? '当前' : '前置'),
                  h('span', { className: 'smn-v3-drawer-item-main' },
                    h('span', { className: 'smn-v3-drawer-item-title' }, dependency.title),
                    h('span', { className: 'smn-v3-drawer-item-meta' }, workItemDisplayState(dependency).label))))
                : h('p', { className: 'smn-v3-item-deps-empty' }, '暂无依赖。'),
            !canEditDependencies && !editingDeps
              ? h('p', { className: 'smn-v3-item-deps-empty' },
                  '仅未开始执行的待依赖、待分派或执行前门禁工作项可以调整依赖。')
              : null)),
        h('div', { className: 'smn-v3-detail-grid' },
          h('section', { className: 'smn-v3-card', 'aria-label': '执行与评审' },
            h('div', { className: 'smn-v3-card-head' },
              h('div', { className: 'smn-v3-card-title' }, '执行与评审'),
              h('div', { className: 'smn-v3-card-hint' }, itemRuns.length + ' 次运行')),
            itemRuns.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '还没有运行记录。')
              : h('ul', { className: 'smn-v3-history-list' }, itemRuns.slice().reverse().map(run => {
                  const runState = RUN_STATE[run.state] ?? { label: run.state, tone: 'neutral' }
                  const seat = run.seatId ? seatsById.get(run.seatId) ?? null : null
                  const verdict = run.kind === 'review' ? verdicts[run.id] ?? null : null
                  return h('li', { key: run.id, className: 'smn-v3-history-row' },
                    h('span', { className: 'smn-wb-dot tone-' + runState.tone, 'aria-hidden': true }),
                    h('div', { style: { minWidth: 0 } },
                      h('div', { className: 'smn-v3-history-title' },
                        (RUN_KIND[run.kind] ?? run.kind) + ' · ' + runState.label
                        + (seat ? ' · ' + seat.label : '')
                        + (verdict ? ' · ' + (verdict.verdict === 'pass' ? '通过' : '驳回') : '')),
                      h('div', { className: 'smn-v3-history-meta' },
                        '第 ' + (run.attemptNo ?? 1) + ' 次'
                        + (run.updatedAt ? ' · ' + formatDateTime(run.updatedAt) : ''))))
                }))),
          h('section', { className: 'smn-v3-card', 'aria-label': '最近事件' },
            h('div', { className: 'smn-v3-card-head' },
              h('div', { className: 'smn-v3-card-title' }, '最近事件'),
              h('div', { className: 'smn-v3-card-hint' }, events.length + ' 条')),
            events.length === 0
              ? h('p', { className: 'smn-v3-empty' }, '还没有该工作项的事件。')
              : h('ol', { className: 'smn-v3-event-list' }, events.map(event => h('li', { key: event.seq ?? event.at },
                  h('span', { className: 'smn-v3-event-time' }, formatClock(event.at)),
                  h('span', { className: 'smn-v3-event-action' }, event.title ?? event.type),
                  h('span', null, event.summary ?? '')))))),
        h('div', { className: 'smn-v3-card-actions' },
          h('button', { type: 'button', className: 'smn-btn quiet', onClick: onBack }, '返回上一页')))
    }

    function AllProjectsWorkbench({
      data,
      loading = false,
      busy = false,
      error = '',
      notice = '',
      onRefresh,
      onLoadMore,
      onChangeItemScope,
      itemScope = 'active',
      loadingMore = false,
      onEnterProject,
    }) {
      const [dismissed, setDismissed] = useState({})
      useEffect(() => {
        setDismissed({})
      }, [data?.generatedAt])
      const projects = Array.isArray(data?.projects) ? data.projects : []
      const inbox = Array.isArray(data?.inbox) ? data.inbox : []
      const items = Array.isArray(data?.items) ? data.items : []
      const seats = Array.isArray(data?.seats) ? data.seats : []
      const autoEvents = [...(Array.isArray(data?.autoEvents) ? data.autoEvents : [])]
        .sort((left, right) => String(right.at ?? '').localeCompare(String(left.at ?? '')))
      const itemCounts = data?.itemCounts ?? {}
      const itemPage = data?.itemPage ?? {}
      const totals = data?.totals ?? {}
      const budgetTotals = totals.budget ?? {}
      const errorBlock = error
        ? h('div', { className: 'smn-error smn-diagnostics-error', role: 'alert' },
            h('span', null, error),
            h('button', { className: 'smn-btn', type: 'button', disabled: loading, onClick: () => { if (typeof onRefresh === 'function') onRefresh() } }, loading ? '重试中…' : '重试'))
        : null
      const noticeBlock = notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null
      if (!data) {
        return h('div', { className: 'smn-v3-workbench' },
          errorBlock,
          noticeBlock,
          loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在聚合全部项目…') : null,
          !loading && !error ? h('div', { className: 'smn-v3-empty' }, '还没有可用的项目数据。') : null)
      }

      const visibleExceptions = inbox.filter(exception => !dismissed[(exception.projectId ?? '') + ':' + exception.id])
      const stateCounts = totals.stateCounts ?? {}
      const distribution = [
        { label: '执行', count: (stateCounts.assigned ?? 0) + (stateCounts.running ?? 0), color: '#4d93f8' },
        { label: '评审', count: stateCounts.review ?? 0, color: '#a78bfa' },
        { label: '待安排', count: (stateCounts.open ?? 0) + (stateCounts.ready ?? 0), color: '#2dd4bf' },
        { label: '阻塞', count: stateCounts.blocked ?? 0, color: '#f7ad31' },
        { label: '等待人工', count: stateCounts.waiting_human ?? 0, color: '#f472b6' },
      ]
      const distributionTotal = distribution.reduce((sum, entry) => sum + entry.count, 0)
      let donutOffset = 0
      const donutCircles = distribution.map(entry => {
        const pct = distributionTotal > 0 ? Math.round((entry.count / distributionTotal) * 100) : 0
        const circle = { ...entry, pct, offset: donutOffset }
        donutOffset += pct
        return circle
      })
      const runningProjects = projects.filter(project => project.schedule !== 'paused').length
      const pendingTotal = Number.isFinite(totals.openExceptions) ? totals.openExceptions : inbox.length
      const truncatedNote = totals.inboxTruncated ? ' · 仅显示最近 ' + inbox.length + ' 项' : ''
      const autoView = autoEngineClientView(data?.autoEngine, autoEvents)
      const chartBuckets = autoView.buckets
      const chartMax = autoView.chartMax
      const feedEvents = autoEvents.slice(0, 5)
      const tokenUsed = budgetTotals.tokens ?? 0
      const tokenLimit = budgetTotals.dailyTokens ?? 0
      const tokenPct = tokenLimit > 0 ? Math.max(0, Math.round((tokenUsed / tokenLimit) * 100)) : null
      const budgetSub = tokenLimit > 0
        ? formatCompactNumber(tokenUsed) + ' / ' + formatCompactNumber(tokenLimit)
          + ((budgetTotals.exhaustedProjects ?? 0) > 0
            ? ' · ' + budgetTotals.exhaustedProjects + ' 个项目超限'
            : ((budgetTotals.warningProjects ?? 0) > 0 ? ' · ' + budgetTotals.warningProjects + ' 个项目接近' : ''))
        : '未设置预算'
      const kpiCard = (label, tone, value, sub) => h('article', { className: 'smn-v3-kpi' },
        h('div', { className: 'smn-v3-kpi-label' }, h('span', { className: 'smn-wb-dot tone-' + tone, 'aria-hidden': true }), label),
        h('div', { className: 'smn-v3-kpi-value' }, value),
        h('div', { className: 'smn-v3-kpi-sub' }, sub))
      const kpiRow = h('section', { className: 'smn-v3-kpis', 'aria-label': '全部项目关键指标' },
        kpiCard('需要你处理', 'error', String(pendingTotal), '全部项目 · 只读聚合'),
        kpiCard('进行中', 'brand', String(totals.activeWorkItems ?? 0), '活跃运行 ' + (totals.activeRuns ?? 0) + ' · 执行/评审/阻塞/等待人工'),
        kpiCard('待安排', 'neutral', String(totals.pendingWorkItems ?? 0), '等待可用席位'),
        kpiCard('在线席位', 'success', String(totals.seats ?? 0), '执行中 ' + (totals.seatsInExecution ?? 0) + ' · 待评审 ' + (totals.seatsInReview ?? 0)),
        kpiCard('今日自动动作', 'brand', String(autoView.todayTotal), '分派 ' + autoView.todayAssigned + ' · 汇报 ' + autoView.todayReported + ' · 评审 ' + autoView.todayReviewed),
        kpiCard('Token 预算', 'warn', tokenPct === null ? '—' : tokenPct + '%', budgetSub))

      const inboxCard = h('section', { className: 'smn-wb-inbox' + (visibleExceptions.length === 0 ? ' empty' : ''), 'aria-label': '全部项目待处理' },
        h('div', { className: 'smn-wb-inbox-head' },
          h('div', {},
            h('h3', { className: 'smn-wb-inbox-title' }, '需要你处理'),
            h('p', { className: 'smn-muted' }, '全部项目聚合；处理时会进入对应项目的收件箱抽屉。')),
          h('div', { className: 'smn-wb-inbox-actions' },
            h('span', { className: 'smn-wb-inbox-count' }, visibleExceptions.length + ' 项待处理' + truncatedNote),
            h('button', {
              type: 'button',
              className: 'smn-btn quiet',
              disabled: loading,
              onClick: () => { if (typeof onRefresh === 'function') onRefresh() },
            }, loading ? '刷新中…' : '刷新'))),
        visibleExceptions.length === 0
          ? h('p', { className: 'smn-wb-inbox-empty' }, pendingTotal > 0 && inbox.length > 0
              ? '已全部稍后；刷新后它们会再次出现。'
              : '当前没有需要你处理的事。')
          : h('ul', { className: 'smn-wb-inbox-list' },
              visibleExceptions.map((exception, index) => {
                const itemMap = new Map()
                if (exception.workItem) itemMap.set(exception.workItem.id, exception.workItem)
                for (const dependency of exception.dependencies ?? []) itemMap.set(dependency.id, dependency)
                const runMap = new Map()
                if (exception.run) runMap.set(exception.run.id, exception.run)
                const title = exception.workItem?.title ?? (exception.kind === 'budget' ? '项目预算' : exception.workItemId ?? '未知工作项')
                const kind = EXCEPTION_KIND[exception.kind] ?? { label: exception.kind, hint: exception.reason }
                const summary = exceptionSummary(exception, itemMap, runMap)
                const projectName = exception.projectName ?? ''
                return h('li', {
                  key: exception.projectId + ':' + exception.id,
                  className: 'smn-wb-inbox-item',
                  style: { '--smn-item-index': Math.min(index, 4) },
                },
                h('div', { className: 'smn-wb-inbox-main' },
                  h('div', { className: 'smn-wb-inbox-titlewrap smn-v3-all-inbox-titlewrap' },
                    h('span', { className: 'smn-wb-dot tone-warn', 'aria-hidden': true }),
                    h('span', { className: 'smn-wb-inbox-label' }, kind.label + ' · ' + title),
                    projectName ? h('span', { className: 'smn-v3-all-project-tag' }, projectName) : null),
                  h('div', { className: 'smn-wb-inbox-meta', title: summary }, summary)),
                h('div', { className: 'smn-wb-inbox-actions' },
                  h('button', {
                    type: 'button',
                    className: 'smn-btn quiet',
                    disabled: busy || loading,
                    onClick: () => setDismissed(current => ({ ...current, [exception.projectId + ':' + exception.id]: true })),
                  }, '稍后'),
                  h('button', {
                    type: 'button',
                    className: 'smn-btn',
                    disabled: busy || loading,
                    'aria-label': '处理：' + (projectName ? projectName + ' · ' : '') + title,
                    onClick: () => { if (typeof onEnterProject === 'function') onEnterProject(exception.projectId, { exceptionId: exception.id }) },
                  }, '处理')))
              })))

      const itemTabs = [
        { id: 'active', label: '进行中', count: itemCounts.active ?? totals.activeWorkItems ?? 0 },
        { id: 'pending', label: '待安排', count: itemCounts.pending ?? totals.pendingWorkItems ?? 0 },
        { id: 'done', label: '最近完成', count: itemCounts.done ?? totals.doneWorkItems ?? 0 },
      ]
      const itemTotal = Number.isFinite(itemPage.total) ? itemPage.total : (itemCounts[itemScope] ?? 0)
      const loadMoreBlock = itemPage.hasMore
        ? h('div', { className: 'smn-wb-more' },
            h('button', {
              type: 'button',
              className: 'smn-btn',
              disabled: busy || loading || loadingMore,
              onClick: () => { if (typeof onLoadMore === 'function') void onLoadMore() },
            }, loadingMore ? '正在加载…' : '加载更多工作项'),
            h('span', { className: 'smn-wb-more-meta' }, '已显示 ' + items.length + ' / ' + itemTotal + ' 个工作项'))
        : null
      const renderAllProjectItem = item => {
        const state = workItemDisplayState(item)
        const waiting = waitingOnRowText(item)
        return h('li', {
          key: (item.projectId ?? '') + ':' + item.id,
          className: 'smn-wb-item',
          'data-work-item-id': (item.projectId ?? '') + ':' + item.id,
        },
        h('div', { className: 'smn-wb-item-main' },
          h('div', { className: 'smn-wb-item-titlewrap smn-v3-all-inbox-titlewrap' },
            h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
            h('button', {
              type: 'button',
              className: 'smn-wb-item-title smn-link',
              onClick: () => { if (typeof onEnterProject === 'function') onEnterProject(item.projectId, { workItemId: item.id }) },
            }, item.title),
            item.projectName ? h('span', { className: 'smn-v3-all-project-tag' }, item.projectName) : null),
          h('div', { className: 'smn-wb-item-meta' },
            h('span', null, state.label),
            item.requiredRole ? h('span', null, '角色 ' + roleLabel(item.requiredRole)) : null,
            item.phase ? h('span', null, '阶段 ' + item.phase) : null,
            item.objectiveTitle ? h('span', null, '目标 ' + item.objectiveTitle) : null,
            waiting ? h('span', null, waiting) : null,
            item.reviewCycles > 0 ? h('span', null, '评审轮次 ' + item.reviewCycles) : null)),
        h('div', { className: 'smn-wb-item-side' },
          h('button', {
            type: 'button',
            className: 'smn-btn quiet',
            disabled: busy || loading,
            'aria-label': '查看工作项：' + item.title,
            onClick: () => { if (typeof onEnterProject === 'function') onEnterProject(item.projectId, { workItemId: item.id }) },
          }, '查看')))
      }
      const workCard = h('section', { className: 'smn-v3-card', 'aria-label': '全部项目工作项' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '工作项'),
          h('div', { className: 'smn-v3-card-hint' }, '已显示 ' + items.length + ' / ' + itemTotal + ' 项')),
        h('div', { className: 'smn-v3-work-tabs', role: 'tablist', 'aria-label': '全部项目工作项状态' },
          itemTabs.map(tab => h('button', {
            key: tab.id,
            type: 'button',
            role: 'tab',
            className: 'smn-v3-work-tab',
            'aria-selected': itemScope === tab.id,
            disabled: loading || busy,
            onClick: () => {
              if (typeof onChangeItemScope === 'function') onChangeItemScope(tab.id)
            },
          }, tab.label, h('span', { className: 'smn-v3-work-tab-count' }, String(tab.count))))),
        items.length === 0
          ? h('p', { className: 'smn-v3-work-empty' }, loading
              ? '正在读取工作项…'
              : '当前范围没有工作项。可切换状态页签，或进入具体项目查看目标与流程。')
          : h(VirtualizedWorkList, {
              items,
              renderItem: renderAllProjectItem,
              resetKey: itemScope,
              rowHeight: VIRTUAL_DESKTOP_ROW_HEIGHT,
              viewportHeight: VIRTUAL_DESKTOP_VIEWPORT_HEIGHT,
              label: '全部项目工作项列表',
            }),
        loadMoreBlock)

      const engineCard = h('section', { className: 'smn-v3-card', 'aria-label': '全部项目自动引擎' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '自动引擎'),
          h('div', { className: 'smn-v3-card-hint' }, '近 6 小时动作' + (totals.autoEventsTruncated ? ' · 最近 ' + autoEvents.length + ' 条' : ''))),
        h('div', { className: 'smn-v3-chart', 'aria-label': '全部项目近 6 小时自动动作' }, chartBuckets.map(bucket => h('div', { key: bucket.label, className: 'smn-v3-bar-col' },
          h('div', { className: 'smn-v3-bar-stack' },
            bucket.assigned > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.assigned / chartMax * 80)) + 'px', background: '#4d93f8' } }) : null,
            bucket.reported > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.reported / chartMax * 80)) + 'px', background: '#2dd4bf' } }) : null,
            bucket.reviewed > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.reviewed / chartMax * 80)) + 'px', background: '#4ed17e' } }) : null)))),
        h('div', { className: 'smn-v3-chart-labels', 'aria-hidden': true }, chartBuckets.map(bucket => h('span', { key: bucket.label }, bucket.label))),
        feedEvents.length === 0
          ? h('p', { className: 'smn-v3-empty' }, '最近没有自动动作。')
          : h('ol', { className: 'smn-v3-feed' }, feedEvents.map(event => h('li', { key: (event.projectId ?? '') + ':' + (event.seq ?? event.at) },
              h('span', { className: 'smn-v3-feed-time' }, formatClock(event.at)),
              h('span', { className: 'smn-v3-feed-text' }, (event.projectName ? event.projectName + ' · ' : '') + (event.title ?? event.type))))))

      const seatsCard = h('section', { className: 'smn-v3-card', 'aria-label': '全部项目在线席位' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '在线席位'),
          h('div', { className: 'smn-v3-card-hint' }, (totals.seats ?? seats.length) + ' 个' + (totals.seatsTruncated ? ' · 显示前 ' + seats.length + ' 个' : ''))),
        seats.length === 0
          ? h('p', { className: 'smn-v3-empty' }, '还没有在线席位。进入项目后在团队页绑定会话。')
          : h('ul', { className: 'smn-v3-seat-list' }, seats.map(seat => {
              const status = seat.quarantined
                ? '隔离中'
                : seat.activeReviewRuns > 0
                  ? '待评审'
                  : seat.activeRuns > 0
                    ? '执行中'
                    : '空闲'
              return h('li', { key: (seat.projectId ?? '') + ':' + seat.id, className: 'smn-v3-seat-row' },
                h('span', { className: 'smn-wb-dot tone-' + (seat.quarantined ? 'warn' : 'brand'), 'aria-hidden': true }),
                h('span', { className: 'smn-v3-seat-name' }, seat.label),
                h('span', { className: 'smn-v3-seat-state' }, status),
                h('span', { className: 'smn-v3-seat-task' }, (seat.projectName ? seat.projectName + ' · ' : '') + (seat.currentWorkItemTitle ?? roleLabelsText(seat.roles))))
            })))

      const projectsCard = h('section', { className: 'smn-v3-card', 'aria-label': '项目状态' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '项目状态'),
          h('div', { className: 'smn-v3-card-hint' }, projects.length + ' 个项目')),
        projects.length === 0
          ? h('p', { className: 'smn-v3-empty' }, '还没有项目。')
          : h('ul', { className: 'smn-v3-all-project-list' }, projects.map(project => h('li', { key: project.id, className: 'smn-v3-all-project-row' },
              h('div', { className: 'smn-v3-all-project-main' },
                h('div', { className: 'smn-v3-all-project-name' }, project.name),
                h('div', { className: 'smn-v3-all-project-meta' },
                  project.workItemCount + ' 个工作项 · 进行中 ' + project.activeWorkItems + ' · 待安排 ' + project.pendingWorkItems
                  + ' · 活跃运行 ' + project.activeRuns + ' · 席位 ' + project.seats + ' · 待处理 ' + project.openExceptions
                  + (project.budget?.exhausted ? ' · 预算已超限' : ((project.budget?.warnings ?? 0) > 0 ? ' · 预算接近上限' : '')))),
              h('div', { className: 'smn-v3-all-project-side' },
                h('span', { className: 'smn-v3-all-project-schedule' }, project.schedule === 'paused' ? '已暂停' : '自动运行中'),
                h('button', {
                  type: 'button',
                  className: 'smn-btn quiet',
                  disabled: busy || loading,
                  'aria-label': '进入项目：' + project.name,
                  onClick: () => { if (typeof onEnterProject === 'function') onEnterProject(project.id) },
                }, '进入项目'))))))

      const distributionCard = h('section', { className: 'smn-v3-card', 'aria-label': '全部项目工作项分布' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '工作项分布'),
          h('div', { className: 'smn-v3-card-hint' }, '共 ' + (totals.workItems ?? 0) + ' 项')),
        distributionTotal === 0
          ? h('p', { className: 'smn-v3-empty' }, '还没有工作项。')
          : h('div', { className: 'smn-v3-dist-body' },
              h('div', { className: 'smn-v3-donut-wrap' },
                h('svg', { className: 'smn-v3-donut', viewBox: '0 0 42 42', 'aria-hidden': true },
                  h('circle', { cx: '21', cy: '21', r: '15.915', pathLength: '100', fill: 'none', stroke: 'var(--dsw-alias-border-l1)', strokeWidth: '4' }),
                  donutCircles.filter(entry => entry.pct > 0).map(entry => h('circle', {
                    key: entry.label,
                    cx: '21', cy: '21', r: '15.915', pathLength: '100', fill: 'none',
                    stroke: entry.color, strokeWidth: '4',
                    strokeDasharray: entry.pct + ' ' + (100 - entry.pct),
                    strokeDashoffset: String(-entry.offset),
                  }))),
                h('div', { className: 'smn-v3-donut-center' },
                  h('div', { className: 'smn-v3-donut-num' }, String(distributionTotal)),
                  h('div', { className: 'smn-v3-donut-label' }, '未完成'))),
              h('ul', { className: 'smn-v3-dist-list' }, donutCircles.map(entry => h('li', { key: entry.label, className: 'smn-v3-dist-row' },
                h('span', { className: 'smn-v3-swatch', style: { background: entry.color, width: '8px', height: '8px', borderRadius: '50%' } }),
                h('span', null, entry.label),
                h('span', { className: 'smn-v3-dist-count' }, String(entry.count)),
                h('span', { className: 'smn-v3-dist-pct' }, entry.pct + '%'))))))

      const scopeCard = h('section', { className: 'smn-v3-card', 'aria-label': '聚合范围' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '聚合范围'),
          h('div', { className: 'smn-v3-card-hint' }, '只读')),
        h('p', { className: 'smn-v3-all-projects-note' }, '全部项目视图只读聚合各项目的收件箱、工作项分页、自动引擎、席位、今日自动动作与 Token 预算，不在这里写入或修改任何项目。点击“处理”或工作项会切换到对应项目；目标、团队与设置始终使用当前选定的单个项目。'))

      return h('div', { className: 'smn-v3-workbench' },
        errorBlock,
        noticeBlock,
        h('div', { className: 'smn-wb-body' },
          kpiRow,
          h('div', { className: 'smn-v3-grid' },
            h('div', { className: 'smn-v3-main' },
              inboxCard,
              workCard,
              projectsCard),
            h('aside', { className: 'smn-v3-rail', 'aria-label': '全部项目分布、自动引擎与席位' },
              distributionCard,
              engineCard,
              seatsCard,
              scopeCard))))
    }

    function Workbench({
      core,
      budget,
      activity,
      sessions,
      sessionsLoading,
      sessionsError,
      loading,
      busy,
      error,
      notice,
      onRefresh,
      onCreateObjective,
      onAddWorkItem,
      onBindSeat,
      onAssign,
      onSetAssignmentMode,
      onUpdateSeat,
      onResolveException,
      focusItemId,
      onFocusHandled,
      onLoadMore,
      onOpenItem,
      loadingMore = false,
      focusException = null,
      onFocusExceptionHandled,
    }) {
      const mobile = useMediaQuery('(max-width: 640px)')
      const [workFilter, setWorkFilter] = useState('active')
      const [search, setSearch] = useState('')
      const [refreshNonce, setRefreshNonce] = useState(0)
      const [mobileDetailId, setMobileDetailId] = useState(null)
      useEffect(() => {
        setMobileDetailId(null)
      }, [core?.project?.id])
      useEffect(() => {
        if (!focusItemId || !core) return undefined
        const target = core?.snapshot?.workItems?.[focusItemId]
        if (!target) {
          if (typeof onFocusHandled === 'function') onFocusHandled()
          return undefined
        }
        if (mobile) {
          setMobileDetailId(focusItemId)
          if (typeof onFocusHandled === 'function') onFocusHandled()
          return undefined
        }
        setWorkFilter(target.state === 'done' ? 'done' : (MOBILE_PENDING_STATES.has(target.state) ? 'pending' : 'active'))
        const frame = window.requestAnimationFrame(() => {
          const escaped = typeof window.CSS?.escape === 'function' ? window.CSS.escape(focusItemId) : focusItemId
          const element = document.querySelector('[data-work-item-id="' + escaped + '"]')
          if (element) {
            element.scrollIntoView({ block: 'center' })
            if (typeof element.focus === 'function') element.focus({ preventScroll: true })
          }
          if (typeof onFocusHandled === 'function') onFocusHandled()
        })
        return () => window.cancelAnimationFrame(frame)
      }, [focusItemId, mobile, core])
      const errorBlock = error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null
      const noticeBlock = notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null

      if (!core) {
        return h('div', { className: 'smn-wb' + (mobile ? ' smn-mobile' : '') },
          errorBlock,
          loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取工作台…') : null,
          !loading && !error ? h('div', { className: 'smn-wb-empty' }, '还没有可用的项目数据。') : null,
          error ? h('div', { className: 'smn-wb-actions' },
            h('button', { className: 'smn-btn', type: 'button', disabled: busy || loading, onClick: onRefresh }, '重试')) : null,
          noticeBlock)
      }

      const snapshot = core.snapshot ?? {}
      const project = core.project ?? snapshot.project ?? null
      const schedule = project?.schedule === 'paused' ? 'paused' : 'running'
      const counts = core.counts ?? null
      const page = core.page ?? null
      const objectives = sortByCreatedAt(Object.values(snapshot.objectives ?? {}))
      const workItems = sortByCreatedAt(Object.values(snapshot.workItems ?? {}))
      const allSeats = sortByCreatedAt(Object.values(snapshot.seats ?? {}))
      const seats = allSeats.filter(seat => seat.state !== 'removed')
      const runs = sortByCreatedAt(Object.values(snapshot.runs ?? {}))
      const outbox = core.outbox ?? []
      const workItemsById = new Map(Object.entries(snapshot.relatedWorkItems ?? {}))
      for (const item of workItems) workItemsById.set(item.id, item)
      const seatsById = new Map(allSeats.map(seat => [seat.id, seat]))
      const runsById = new Map(runs.map(run => [run.id, run]))
      const verdicts = snapshot.verdicts ?? {}
      const exceptions = sortByCreatedAt(Object.values(snapshot.exceptions ?? {}))
      const openExceptions = exceptions.filter(exception => exception.state === 'open')
      const itemsByObjective = new Map()
      for (const item of workItems) {
        const list = itemsByObjective.get(item.objectiveId) ?? []
        list.push(item)
        itemsByObjective.set(item.objectiveId, list)
      }
      const roles = roleOptions(project, seats, { executionOnly: true })
      const capabilityMap = roleCapabilityMap(project)
      const activeRunsBySeat = new Map()
      if (counts?.runs?.activeBySeat) {
        for (const [seatId, count] of Object.entries(counts.runs.activeBySeat)) activeRunsBySeat.set(seatId, count)
      } else {
        for (const run of runs) {
          if (!ACTIVE_RUN_STATES.has(run.state)) continue
          activeRunsBySeat.set(run.seatId, (activeRunsBySeat.get(run.seatId) ?? 0) + 1)
        }
      }
      const assignmentMode = ['manual', 'claim'].includes(snapshot.policy?.assignment?.mode)
        ? snapshot.policy.assignment.mode
        : 'auto'
      const pendingDelivery = counts?.pendingDelivery ?? outbox.filter(effect => effect.state === 'pending' || effect.state === 'inflight').length
      const openExceptionCount = counts?.exceptions?.open ?? openExceptions.length
      const objectiveTotal = counts?.objectives ?? objectives.length
      const objectiveCounts = counts?.workItems?.byObjective ?? null
      const stateCounts = counts?.workItems?.byState ?? null
      const workItemTotal = counts?.workItems?.total ?? page?.total ?? workItems.length
      const runsTotal = counts?.runs?.total ?? runs.length
      const loadedTotal = page?.loaded ?? workItems.length
      const hasMoreItems = Boolean(page?.hasMore)
      const controlsBusy = busy || loading
      const budgetFlag = budget?.violations?.length > 0
        ? ' · 预算/上下文已达上限'
        : (budget?.warnings?.length > 0 ? ' · 预算接近上限' : '')
      const projectMeta = objectiveTotal + ' 个目标 · ' + seats.length + ' 个席位' + (pendingDelivery ? ' · ' + pendingDelivery + ' 个待投递' : '') + (openExceptionCount ? ' · ' + openExceptionCount + ' 项待你处理' : '') + (assignmentMode === 'claim' ? ' · 领取模式' : assignmentMode === 'manual' ? ' · 手动分派' : ' · 自动分派') + (schedule === 'paused' ? ' · 自动推进已暂停' : '') + budgetFlag

      const stateTotals = stateCounts ?? v3Counts(workItems)
      const activeCount = ['assigned', 'running', 'review', 'blocked', 'waiting_human'].reduce((sum, state) => sum + (stateTotals[state] ?? 0), 0)
      const pendingCount = (stateTotals.open ?? 0) + (stateTotals.ready ?? 0)
      const doneCount = stateTotals.done ?? 0
      const reviewCount = stateTotals.review ?? 0
      const assistCount = (stateTotals.blocked ?? 0) + (stateTotals.waiting_human ?? 0)
      const executingCount = (stateTotals.assigned ?? 0) + (stateTotals.running ?? 0)
      const objectiveTitleById = new Map(objectives.map(objective => [objective.id, objective.title]))
      const mobileDetailItem = mobile && mobileDetailId ? workItemsById.get(mobileDetailId) ?? null : null
      const timeline = Array.isArray(activity?.timeline) ? activity.timeline : []
      const autoView = autoEngineClientView(core?.autoEngine, timeline)
      const chartBuckets = autoView.buckets
      const chartMax = autoView.chartMax
      let distribution
      if (workItems.length >= workItemTotal && workItemTotal > 0) {
        const byState = { executing: 0, review: 0, pending: 0, assist: 0, waiting: 0 }
        const exceptionItems = new Set(openExceptions.map(exception => exception.workItemId))
        for (const item of workItems) {
          if (item.state === 'done' || item.state === 'cancelled' || item.state === 'superseded') continue
          if (exceptionItems.has(item.id)) byState.waiting += 1
          else if (item.state === 'blocked' || item.state === 'waiting_human') byState.assist += 1
          else if (item.state === 'review') byState.review += 1
          else if (item.state === 'assigned' || item.state === 'running') byState.executing += 1
          else byState.pending += 1
        }
        distribution = [
          { label: '执行', count: byState.executing, color: '#4d93f8' },
          { label: '评审', count: byState.review, color: '#a78bfa' },
          { label: '待安排', count: byState.pending, color: '#2dd4bf' },
          { label: '需协助', count: byState.assist, color: '#f7ad31' },
          { label: '等你处理', count: byState.waiting, color: '#f472b6' },
        ]
      } else {
        distribution = [
          { label: '执行', count: executingCount, color: '#4d93f8' },
          { label: '评审', count: reviewCount, color: '#a78bfa' },
          { label: '待安排', count: pendingCount, color: '#2dd4bf' },
          { label: '需协助', count: assistCount, color: '#f7ad31' },
          { label: '等你处理', count: Math.max(0, openExceptionCount - assistCount), color: '#f472b6' },
        ]
      }
      const distributionTotal = distribution.reduce((sum, entry) => sum + entry.count, 0)
      let donutOffset = 0
      const donutCircles = distribution.map(entry => {
        const pct = distributionTotal > 0 ? Math.round((entry.count / distributionTotal) * 100) : 0
        const circle = { ...entry, pct, offset: donutOffset }
        donutOffset += pct
        return circle
      })
      const feedEvents = timeline
        .filter(event => event.type === 'workItem.assigned' || event.type === 'run.reported' || event.type === 'review.completed')
        .slice(0, 3)
      const tokenUsed = budget?.usage?.project?.tokens ?? 0
      const tokenLimit = snapshot.policy?.budgets?.project?.dailyTokens ?? 0
      const tokenPct = tokenLimit > 0 ? Math.max(0, Math.round((tokenUsed / tokenLimit) * 100)) : null
      const boundSeats = seats.filter(seat => seat.state !== 'removed')
      const seatsInExecution = new Set()
      const seatsInReview = new Set()
      for (const run of runs) {
        if (!ACTIVE_RUN_STATES.has(run.state)) continue
        if (run.kind === 'review') seatsInReview.add(run.seatId)
        else seatsInExecution.add(run.seatId)
      }
      const activeStates = new Set(['assigned', 'running', 'review', 'blocked', 'waiting_human'])
      const pendingStates = new Set(['open', 'ready'])
      const normalizedSearch = search.trim().toLowerCase()
      const filteredItems = workItems.filter(item => {
        if (workFilter === 'active' && !activeStates.has(item.state)) return false
        if (workFilter === 'pending' && !pendingStates.has(item.state)) return false
        if (workFilter === 'done' && item.state !== 'done') return false
        if (!normalizedSearch) return true
        const objectiveTitle = objectiveTitleById.get(item.objectiveId) ?? ''
        return item.title.toLowerCase().includes(normalizedSearch) || objectiveTitle.toLowerCase().includes(normalizedSearch)
      })
      const loadMoreBlock = hasMoreItems
        ? h('div', { className: 'smn-wb-more' },
            h('button', {
              className: 'smn-btn',
              type: 'button',
              disabled: controlsBusy || loadingMore,
              onClick: () => { if (typeof onLoadMore === 'function') void onLoadMore() },
            }, loadingMore ? '正在加载…' : '加载更多工作项'),
            h('span', { className: 'smn-wb-more-meta' }, '已显示 ' + loadedTotal + ' / ' + workItemTotal + ' 个工作项'))
        : null
      const openDetail = id => {
        if (mobile) {
          setMobileDetailId(id)
          return
        }
        if (typeof onOpenItem === 'function') onOpenItem(id)
      }
      const inboxPanel = h(InboxPanel, {
        exceptions: openExceptions,
        workItemsById,
        runsById,
        busy: controlsBusy,
        onResolve: onResolveException,
        onOpenItem,
        mobile,
        resetKey: refreshNonce,
        focusExceptionId: focusException?.id ?? null,
        focusNonce: focusException?.nonce ?? 0,
        onFocusExceptionHandled,
      })
      const kpiCard = (label, tone, value, sub) => h('article', { className: 'smn-v3-kpi' },
        h('div', { className: 'smn-v3-kpi-label' }, h('span', { className: 'smn-wb-dot tone-' + tone, 'aria-hidden': true }), label),
        h('div', { className: 'smn-v3-kpi-value' }, value),
        h('div', { className: 'smn-v3-kpi-sub' }, sub))
      const kpiRow = h('section', { className: 'smn-v3-kpis', 'aria-label': '关键指标' },
        kpiCard('需要你处理', 'error', String(openExceptionCount), openExceptions.length ? openExceptions.map(exception => EXCEPTION_KIND[exception.kind]?.label ?? exception.kind).slice(0, 2).join(' · ') : '没有需要你决定的事'),
        kpiCard('进行中', 'brand', String(activeCount), '执行 ' + executingCount + ' · 评审 ' + reviewCount + ' · 协助 ' + assistCount),
        kpiCard('待安排', 'neutral', String(pendingCount), '等待可用席位'),
        kpiCard('在线席位', 'success', String(boundSeats.length), '执行中 ' + seatsInExecution.size + ' · 待评审 ' + seatsInReview.size),
        kpiCard('今日自动动作', 'brand', String(autoView.todayTotal), '分派 ' + autoView.todayAssigned + ' · 汇报 ' + autoView.todayReported + ' · 评审 ' + autoView.todayReviewed),
        kpiCard('Token 预算', 'warn', tokenPct === null ? '—' : tokenPct + '%', tokenLimit > 0 ? formatCompactNumber(tokenUsed) + ' / ' + formatCompactNumber(tokenLimit) : '未设置预算'))
      const workTabs = [
        { id: 'active', label: '进行中', count: activeCount },
        { id: 'pending', label: '待安排', count: pendingCount },
        { id: 'done', label: '最近完成', count: doneCount },
      ]
      const workRows = mobile
        ? h(VirtualizedWorkList, {
            items: filteredItems,
            itemClassName: 'smn-mobile-list',
            renderItem: item => h(MobileWorkItemRow, {
              key: item.id,
              item,
              seatsById,
              runsById,
              onOpen: openDetail,
            }),
            resetKey: (core?.project?.id ?? '') + ':' + workFilter + ':' + search,
            rowHeight: VIRTUAL_MOBILE_ROW_HEIGHT,
            viewportHeight: VIRTUAL_MOBILE_VIEWPORT_HEIGHT,
            label: '工作项列表',
            variant: 'mobile',
          })
        : h(VirtualizedWorkList, {
            items: filteredItems,
            renderItem: item => h(WorkItemRow, {
              key: item.id,
              item,
              seats,
              workItemsById,
              runsById,
              verdicts,
              outbox,
              busy: controlsBusy,
              capabilityMap,
              activeRunsBySeat,
              onAssign,
              onOpenItem,
              objectiveTitle: objectiveTitleById.get(item.objectiveId) ?? '',
              assignmentMode,
            }),
            resetKey: (core?.project?.id ?? '') + ':' + workFilter + ':' + search,
            rowHeight: VIRTUAL_DESKTOP_ROW_HEIGHT,
            viewportHeight: VIRTUAL_DESKTOP_VIEWPORT_HEIGHT,
            label: '工作项列表',
          })
      const workCard = h('section', { className: 'smn-v3-card', 'aria-label': '工作项' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '工作项'),
          h('div', { className: 'smn-v3-card-hint' }, '已显示 ' + loadedTotal + ' / ' + workItemTotal + ' 项')),
        h('div', { className: 'smn-v3-work-tabs', role: 'tablist', 'aria-label': '工作项状态' },
          workTabs.map(tab => h('button', {
            key: tab.id,
            type: 'button',
            role: 'tab',
            className: 'smn-v3-work-tab',
            'aria-selected': workFilter === tab.id,
            onClick: () => setWorkFilter(tab.id),
          }, tab.label, h('span', { className: 'smn-v3-work-tab-count' }, String(tab.count))))),
        h('div', { className: 'smn-v3-work-toolbar' },
          h('input', {
            className: 'smn-input',
            type: 'search',
            value: search,
            placeholder: '搜索工作项',
            'aria-label': '搜索工作项',
            onChange: event => setSearch(event.target.value),
          }),
          h('button', { type: 'button', className: 'smn-btn quiet', disabled: controlsBusy, onClick: () => { setRefreshNonce(value => value + 1); onRefresh() } }, loading ? '刷新中…' : '刷新')),
        filteredItems.length > 0
          ? workRows
          : h('p', { className: 'smn-v3-work-empty' }, workItemTotal === 0
              ? '当前项目没有工作项。点击“新目标”创建目标，再添加工作项。'
              : '当前页没有符合筛选的工作项；可以切换状态或加载更多。'),
        loadMoreBlock)
      const distributionCard = h('section', { className: 'smn-v3-card', 'aria-label': '工作项分布' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '工作项分布'),
          h('div', { className: 'smn-v3-card-hint' }, '共 ' + workItemTotal + ' 项')),
        distributionTotal === 0
          ? h('p', { className: 'smn-v3-empty' }, '还没有工作项。')
          : h('div', { className: 'smn-v3-dist-body' },
              h('div', { className: 'smn-v3-donut-wrap' },
                h('svg', { className: 'smn-v3-donut', viewBox: '0 0 42 42', 'aria-hidden': true },
                  h('circle', { cx: '21', cy: '21', r: '15.915', pathLength: '100', fill: 'none', stroke: 'var(--dsw-alias-border-l1)', strokeWidth: '4' }),
                  donutCircles.filter(entry => entry.pct > 0).map(entry => h('circle', {
                    key: entry.label,
                    cx: '21', cy: '21', r: '15.915', pathLength: '100', fill: 'none',
                    stroke: entry.color, strokeWidth: '4',
                    strokeDasharray: entry.pct + ' ' + (100 - entry.pct),
                    strokeDashoffset: String(-entry.offset),
                  }))),
                h('div', { className: 'smn-v3-donut-center' },
                  h('div', { className: 'smn-v3-donut-num' }, String(distributionTotal)),
                  h('div', { className: 'smn-v3-donut-label' }, '未完成'))),
              h('ul', { className: 'smn-v3-dist-list' }, donutCircles.map(entry => h('li', { key: entry.label, className: 'smn-v3-dist-row' },
                h('span', { className: 'smn-v3-swatch', style: { background: entry.color, width: '8px', height: '8px', borderRadius: '50%' } }),
                h('span', null, entry.label),
                h('span', { className: 'smn-v3-dist-count' }, String(entry.count)),
                h('span', { className: 'smn-v3-dist-pct' }, entry.pct + '%'))))))
      const engineCard = h('section', { className: 'smn-v3-card', 'aria-label': '自动引擎' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '自动引擎'),
          h('div', { className: 'smn-v3-card-hint' }, '近 6 小时动作')),
        h('div', { className: 'smn-v3-chart', 'aria-label': '近 6 小时自动动作' }, chartBuckets.map(bucket => h('div', { key: bucket.label, className: 'smn-v3-bar-col' },
          h('div', { className: 'smn-v3-bar-stack' },
            bucket.assigned > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.assigned / chartMax * 80)) + 'px', background: '#4d93f8' } }) : null,
            bucket.reported > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.reported / chartMax * 80)) + 'px', background: '#2dd4bf' } }) : null,
            bucket.reviewed > 0 ? h('span', { className: 'smn-v3-bar-seg', style: { height: Math.max(2, Math.round(bucket.reviewed / chartMax * 80)) + 'px', background: '#4ed17e' } }) : null)))),
        h('div', { className: 'smn-v3-chart-labels', 'aria-hidden': true }, chartBuckets.map(bucket => h('span', { key: bucket.label }, bucket.label))),
        feedEvents.length === 0
          ? h('p', { className: 'smn-v3-empty' }, '最近没有自动动作。')
          : h('ol', { className: 'smn-v3-feed' }, feedEvents.map(event => h('li', { key: event.seq ?? event.at },
              h('span', { className: 'smn-v3-feed-time' }, formatClock(event.at)),
              h('span', { className: 'smn-v3-feed-text' }, event.title ?? event.type)))))
      const seatsCard = h('section', { className: 'smn-v3-card', 'aria-label': '在线席位' },
        h('div', { className: 'smn-v3-card-head' },
          h('div', { className: 'smn-v3-card-title' }, '在线席位'),
          h('div', { className: 'smn-v3-card-hint' }, boundSeats.length + ' 个')),
        boundSeats.length === 0
          ? h('p', { className: 'smn-v3-empty' }, '还没有席位。到“团队”页绑定会话。')
          : h('ul', { className: 'smn-v3-seat-list' }, boundSeats.map(seat => {
              const activeRun = runs.find(run => run.seatId === seat.id && ACTIVE_RUN_STATES.has(run.state))
              const activeItem = activeRun ? workItemsById.get(activeRun.workItemId) : null
              return h('li', { key: seat.id, className: 'smn-v3-seat-row' },
                h('span', { className: 'smn-wb-dot tone-' + (seat.quarantined ? 'warn' : 'brand'), 'aria-hidden': true }),
                h('span', { className: 'smn-v3-seat-name' }, seat.label),
                h('span', { className: 'smn-v3-seat-state' }, activeRun ? (activeRun.kind === 'review' ? '待评审' : '执行中') : '空闲'),
                h('span', { className: 'smn-v3-seat-task' }, activeItem?.title ?? roleLabelsText(seat.roles)))
            })))
      return h('div', {
        className: 'smn-v3-workbench' + (mobile ? ' smn-mobile' : ''),
      },
        errorBlock,
        noticeBlock,
        h('div', { className: 'smn-wb-body' },
          kpiRow,
          h('div', { className: 'smn-v3-grid' },
            h('div', { className: 'smn-v3-main' },
              inboxPanel,
              workCard),
            h('aside', { className: 'smn-v3-rail', 'aria-label': '自动引擎与分布' },
              distributionCard,
              engineCard,
              seatsCard))),
        mobileDetailItem
          ? h(MobileDetailSheet, {
              key: mobileDetailItem.id,
              item: mobileDetailItem,
              objective: objectives.find(objective => objective.id === mobileDetailItem.objectiveId) ?? null,
              seatsById,
              workItemsById,
              runsById,
              verdicts,
              openExceptions,
              onClose: () => setMobileDetailId(null),
              onResolveException,
              onOpenItem,
              busy: controlsBusy,
              error,
              notice,
            })
          : null,
        )
    }

    const SETTINGS_VIEWS = [
      {
        id: 'strategy',
        label: '策略与自动化',
        heading: '策略与自动化',
        icon: 'sliders',
        desc: '策略、预算与角色目录决定流程如何自动推进；保存后影响后续分派，在途运行沿用创建时的策略。',
      },
      {
        id: 'rules',
        label: '项目规约',
        heading: '项目规约',
        icon: 'shield',
        desc: '管理什么行为与结果可接受，独立于调度策略。约束保存在根目录 AGENTS.md 的结构化约束块中；硬约束可被工具守卫、报告校验或人工门禁验证，规范类只做提示。',
      },
      {
        id: 'diagnostics',
        label: '诊断',
        heading: '诊断',
        icon: 'pulse',
        desc: '只读摘要与 owner 维护操作；低频排障区。维护操作会写审计，不改变已经提交的流程事实。',
      },
    ]

    function SettingsPage({
      core,
      loading,
      busy,
      error,
      notice,
      onRefresh,
      onUpdatePolicy,
      onSetSchedule,
      onSaveBudget,
      onUpdateRoles,
      onRefreshCoreQuiet,
      onCreateConstraint,
      onUpdateConstraint,
      onDeleteConstraint,
      onLoadConstraintBlock,
      onSaveRawConstraints,
      onMaintenance,
      desktopNotify,
      desktopNotifyPermission,
      onToggleDesktopNotify,
    }) {
      const [view, setView] = useState('strategy')
      const refreshCoreQuietRef = useRef(onRefreshCoreQuiet)
      refreshCoreQuietRef.current = onRefreshCoreQuiet
      useEffect(() => {
        if (view !== 'rules') return undefined
        let active = true
        let lastKey = null
        async function poll() {
          if (!active) return
          if (typeof document !== 'undefined' && document.hidden) return
          try {
            const status = await request('/core/constraints-file?refresh=1')
            if (!active) return
            const key = [
              status?.constraintsVersion ?? '',
              status?.fingerprint ?? '',
              status?.status ?? '',
              status?.error?.code ?? '',
              status?.readOnly === true ? '1' : '0',
              status?.enabled === false ? '0' : '1',
            ].join('|')
            if (lastKey === null || key !== lastKey) {
              lastKey = key
              await refreshCoreQuietRef.current?.()
            }
          } catch {
            // File polling is best-effort; the next tick retries.
          }
        }
        void poll()
        const timer = window.setInterval(() => { void poll() }, 4000)
        const onVisibility = () => {
          if (typeof document !== 'undefined' && !document.hidden) void poll()
        }
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
        return () => {
          active = false
          window.clearInterval(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [view])
      const errorBlock = error ? h('div', { className: 'smn-error', role: 'alert' }, error) : null
      const noticeBlock = notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null

      if (!core) {
        return h('div', { className: 'smn-settings-wrap' },
          errorBlock,
          loading ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取设置…') : null,
          !loading && !error ? h('div', { className: 'smn-wb-empty' }, '还没有可用的项目数据。') : null,
          error ? h('div', { className: 'smn-wb-actions' },
            h('button', { className: 'smn-btn', type: 'button', disabled: busy || loading, onClick: onRefresh }, '重试')) : null,
          noticeBlock)
      }

      const snapshot = core.snapshot ?? {}
      const project = core.project ?? snapshot.project ?? null
      const schedule = project?.schedule === 'paused' ? 'paused' : 'running'
      const constraints = snapshot.project?.constraints ?? []
      const allSeats = sortByCreatedAt(Object.values(snapshot.seats ?? {}))
      const seats = allSeats.filter(seat => seat.state !== 'removed')
      const workItems = Object.values(snapshot.workItems ?? {})
      const controlsBusy = busy || loading
      const policyPanel = h(PolicyPanel, {
        policy: snapshot.policy ?? {},
        schedule,
        busy: controlsBusy,
        onUpdatePolicy,
        onSetSchedule,
        presets: Array.isArray(core.agentPresets) ? core.agentPresets : [],
      })
      const budgetPanel = h(BudgetPanel, {
        policy: snapshot.policy ?? {},
        budget: core.budget ?? null,
        seats,
        busy: controlsBusy,
        onSaveBudget,
      })
      const roleCatalogPanel = h(RoleCatalogPanel, {
        project,
        seats,
        constraints,
        workItems,
        busy: controlsBusy,
        onUpdateRoles,
      })
      const constraintPanel = h(ConstraintPanel, {
        project,
        constraints,
        constraintsFile: core.constraintsFile ?? null,
        busy: controlsBusy,
        embedded: true,
        onCreateConstraint,
        onUpdateConstraint,
        onDeleteConstraint,
        onLoadConstraintBlock,
        onSaveRawConstraints,
      })
      const diagnosticsPanel = h(DiagnosticsPanel, {
        core,
        onMaintenance,
        busy: controlsBusy,
        desktopNotify,
        desktopNotifyPermission,
        onToggleDesktopNotify,
      })
      const current = SETTINGS_VIEWS.find(entry => entry.id === view) ?? SETTINGS_VIEWS[0]
      const metaFor = id => {
        if (id === 'strategy') return schedule === 'paused' ? '已暂停' : '推进中'
        if (id === 'rules') return constraints.length + ' 条'
        return '只读'
      }

      return h('div', { className: 'smn-settings-wrap' },
        errorBlock,
        noticeBlock,
        h('div', { className: 'smn-settings-segments', role: 'tablist', 'aria-label': '设置分类' },
          SETTINGS_VIEWS.map(entry => h('button', {
            key: entry.id,
            type: 'button',
            role: 'tab',
            className: 'smn-settings-segment',
            'aria-selected': view === entry.id,
            'aria-controls': 'smn-settings-panel-' + entry.id,
            onClick: () => setView(entry.id),
          }, entry.label))),
        h('div', { className: 'smn-settings' },
          h('aside', { className: 'smn-settings-nav', 'aria-label': '设置导航' },
            h('h2', { className: 'smn-settings-nav-title' }, '设置'),
            h('p', { className: 'smn-settings-nav-sub' }, (project?.name ?? '当前项目') + ' · 仅 owner 可修改'),
            h('nav', { className: 'smn-settings-nav-list', 'aria-label': '设置分类' },
              SETTINGS_VIEWS.map(entry => h('button', {
                key: entry.id,
                type: 'button',
                className: 'smn-settings-nav-item',
                'aria-current': view === entry.id ? 'page' : undefined,
                onClick: () => setView(entry.id),
              },
              h('span', { className: 'smn-settings-nav-label' },
                h(SettingsGlyph, { name: entry.icon }),
                entry.label),
              h('span', { className: 'smn-settings-nav-meta' }, metaFor(entry.id))))),
            h('p', { className: 'smn-settings-nav-note' },
              '仅 owner 可修改；Agent 只能读取适用的策略与规约。暂停/恢复与调度策略在此页；成员绑定、席位容量与门禁处理在工作台。')),
          h('section', { className: 'smn-settings-main' },
            h('div', { className: 'smn-settings-head' },
              h('div', {},
                h('h2', { className: 'smn-settings-heading' }, current.heading),
                h('p', { className: 'smn-settings-desc' }, current.desc)),
              view === 'diagnostics' ? h('span', { className: 'smn-settings-badge' }, '只读') : null),
            h('section', {
              id: 'smn-settings-panel-strategy',
              className: 'smn-settings-view',
              hidden: view !== 'strategy',
              'aria-label': '策略与自动化',
            }, policyPanel, budgetPanel, roleCatalogPanel),
            h('section', {
              id: 'smn-settings-panel-rules',
              className: 'smn-settings-view',
              hidden: view !== 'rules',
              'aria-label': '项目规约',
            }, constraintPanel),
            h('section', {
              id: 'smn-settings-panel-diagnostics',
              className: 'smn-settings-view',
              hidden: view !== 'diagnostics',
              'aria-label': '诊断',
            }, diagnosticsPanel))))
    }

    function MatrixNextPage() {
      const [state, setState] = useState(null)
      const [version, setVersion] = useState('')
      const [loading, setLoading] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [goalTitle, setGoalTitle] = useState('')
      const [goalNote, setGoalNote] = useState('')
      const [update, setUpdate] = useState(null)
      const [updateBusy, setUpdateBusy] = useState(false)
      const [updateError, setUpdateError] = useState('')
      const [tab, setTab] = useState('workbench')
      const [focusWorkItemId, setFocusWorkItemId] = useState(null)
      const [core, setCore] = useState(null)
      const [sessions, setSessions] = useState(null)
      const [coreLoading, setCoreLoading] = useState(true)
      const [sessionsLoading, setSessionsLoading] = useState(true)
      const [coreBusy, setCoreBusy] = useState(false)
      const [coreLoadingMore, setCoreLoadingMore] = useState(false)
      const [focusLoading, setFocusLoading] = useState(false)
      const [coreError, setCoreError] = useState('')
      const [coreNotice, setCoreNotice] = useState('')
      const [sessionsError, setSessionsError] = useState('')
      const [projects, setProjects] = useState([])
      const [projectId, setProjectId] = useState('')
      const [scopeAll, setScopeAll] = useState(false)
      const [allCore, setAllCore] = useState(null)
      const [allLoading, setAllLoading] = useState(false)
      const [allLoadingMore, setAllLoadingMore] = useState(false)
      const [allItemScope, setAllItemScope] = useState('active')
      const [allError, setAllError] = useState('')
      const [pendingException, setPendingException] = useState(null)
      const [projectsLoading, setProjectsLoading] = useState(true)
      const [projectsError, setProjectsError] = useState('')
      const [showCreateProject, setShowCreateProject] = useState(false)
      const [newProjectName, setNewProjectName] = useState('')
      const [newProjectRoot, setNewProjectRoot] = useState('')
      const [projectCreateBusy, setProjectCreateBusy] = useState(false)
      const [projectCreateError, setProjectCreateError] = useState('')
      const [showManageProject, setShowManageProject] = useState(false)
      const [renameProjectName, setRenameProjectName] = useState('')
      const [projectManageBusy, setProjectManageBusy] = useState(false)
      const [projectManageError, setProjectManageError] = useState('')
      const [deleteProjectConfirm, setDeleteProjectConfirm] = useState(false)
      const [goalsCore, setGoalsCore] = useState(null)
      const [goalsLoading, setGoalsLoading] = useState(true)
      const [goalsError, setGoalsError] = useState('')
      const [activity, setActivity] = useState(null)
      const [activityError, setActivityError] = useState('')
      const [desktopNotify, setDesktopNotify] = useState(false)
      const [desktopNotifyPermission, setDesktopNotifyPermission] = useState('unsupported')
      const desktopNotifySeenRef = useRef(null)
      const [goalCreateOpen, setGoalCreateOpen] = useState(false)
      const [goalsObjectiveId, setGoalsObjectiveId] = useState('')
      const [detailItemId, setDetailItemId] = useState(null)
      const [detailCore, setDetailCore] = useState(null)
      const [detailLoading, setDetailLoading] = useState(false)
      const [detailError, setDetailError] = useState('')
      const [goalViewMode, setGoalViewMode] = useState('flow')
      const [goalSelectedItemId, setGoalSelectedItemId] = useState(null)
      const [goalFlowTransform, setGoalFlowTransform] = useState({ zoom: 1, x: 0, y: 0 })
      const [deepLinkReady, setDeepLinkReady] = useState(false)
      const deepLinkApplierRef = useRef(null)
      const deepLinkSyncingRef = useRef(false)

      async function toggleDesktopNotify() {
        if (typeof window === 'undefined') return
        if (desktopNotify) {
          setDesktopNotify(false)
          try { window.localStorage?.setItem(DESKTOP_NOTIFY_STORAGE_KEY, '0') } catch {}
          return
        }
        const NotificationCtor = window.Notification
        if (typeof NotificationCtor !== 'function') {
          setDesktopNotifyPermission('unsupported')
          return
        }
        let permission = NotificationCtor.permission
        if (permission === 'default' && typeof NotificationCtor.requestPermission === 'function') {
          try { permission = await NotificationCtor.requestPermission() } catch { permission = NotificationCtor.permission }
        }
        setDesktopNotifyPermission(permission)
        if (permission === 'granted') {
          setDesktopNotify(true)
          try { window.localStorage?.setItem(DESKTOP_NOTIFY_STORAGE_KEY, '1') } catch {}
        } else {
          setDesktopNotify(false)
          try { window.localStorage?.setItem(DESKTOP_NOTIFY_STORAGE_KEY, '0') } catch {}
        }
      }

      async function load() {
        setLoading(true)
        try {
          const data = await request('/bootstrap')
          setState(data.state)
          setVersion(data.version ?? '')
          setError('')
        } catch (failed) {
          setError(friendlyFailure(failed, '无法读取目标与任务，请检查 DSH 连接后重试。'))
        } finally {
          setLoading(false)
        }
      }

      function rememberProject(id) {
        try { window.localStorage?.setItem('smn-next-project', id) } catch {}
      }

      async function loadProjects({ preferId = null } = {}) {
        setProjectsLoading(true)
        try {
          const data = await request('/projects', {}, { skipProject: true })
          const list = Array.isArray(data?.projects) ? data.projects : []
          setProjects(list)
          setProjectsError('')
          if (list.length === 0) return ''
          let saved = ''
          try { saved = window.localStorage?.getItem('smn-next-project') ?? '' } catch {}
          const chosen = list.find(project => project.id === preferId)
            ?? list.find(project => project.id === activeProjectId)
            ?? (saved ? list.find(project => project.id === saved) : null)
            ?? list.find(project => project.id === data.defaultProjectId)
            ?? list[0]
          return chosen?.id ?? ''
        } catch (failed) {
          setProjectsError(friendlyFailure(failed, '无法读取项目列表，请检查 DSH 连接后重试。'))
          return activeProjectId || ''
        } finally {
          setProjectsLoading(false)
        }
      }

      async function activateProject(nextId) {
        if (!nextId) return
        activeProjectId = nextId
        setProjectId(nextId)
        rememberProject(nextId)
        setPendingException(null)
        setCore(null)
        setGoalsCore(null)
        setActivity(null)
        setDetailItemId(null)
        setDetailCore(null)
        setDetailError('')
        setDetailLoading(false)
        setGoalsObjectiveId('')
        setGoalViewMode('flow')
        setGoalSelectedItemId(null)
        setGoalFlowTransform({ zoom: 1, x: 0, y: 0 })
        setGoalsLoading(true)
        setCoreError('')
        setCoreNotice('')
        setFocusWorkItemId(null)
        setCoreLoading(true)
        await Promise.all([loadCore(), loadSessions()])
      }

      async function enterProjectFromAggregate(nextProjectId, options = {}) {
        if (!nextProjectId) return
        const needsProjectLoad = nextProjectId !== activeProjectId || !core
        setScopeAll(false)
        setPendingException(null)
        setDetailItemId(null)
        setDetailError('')
        if (needsProjectLoad) await activateProject(nextProjectId)
        if (options.workItemId) {
          await openItemDetail(options.workItemId)
        } else if (options.exceptionId) {
          setPendingException(current => ({
            id: options.exceptionId,
            nonce: (current?.nonce ?? 0) + 1,
          }))
        }
      }

      async function createProject(event) {
        event.preventDefault()
        if (projectCreateBusy || !newProjectName.trim()) return
        setScopeAll(false)
        setProjectCreateBusy(true)
        setProjectCreateError('')
        setProjectsError('')
        try {
          const data = await request('/projects', {
            method: 'POST',
            body: JSON.stringify({ name: newProjectName.trim(), rootPath: newProjectRoot.trim() }),
          }, { skipProject: true })
          if (Array.isArray(data?.projects)) setProjects(data.projects)
          setShowCreateProject(false)
          setNewProjectName('')
          setNewProjectRoot('')
          if (data?.project?.id) await activateProject(data.project.id)
        } catch (failed) {
          setProjectCreateError(friendlyFailure(failed, '创建项目失败，请检查 DSH 连接后重试。'))
        } finally {
          setProjectCreateBusy(false)
        }
      }

      function toggleManageProject() {
        if (showManageProject) {
          setShowManageProject(false)
          setDeleteProjectConfirm(false)
          setProjectManageError('')
          return
        }
        const current = projects.find(project => project.id === projectId)
        setRenameProjectName(current?.name ?? '')
        setProjectCreateError('')
        setShowCreateProject(false)
        setProjectManageError('')
        setDeleteProjectConfirm(false)
        setShowManageProject(true)
      }

      async function renameProject(event) {
        event.preventDefault()
        if (projectManageBusy || !projectId || !renameProjectName.trim()) return
        setProjectManageBusy(true)
        setProjectManageError('')
        try {
          const data = await request('/projects/' + encodeURIComponent(projectId), {
            method: 'PATCH',
            body: JSON.stringify({ name: renameProjectName.trim() }),
          }, { skipProject: true })
          if (Array.isArray(data?.projects)) setProjects(data.projects)
          if (data?.project?.name) setRenameProjectName(data.project.name)
          const changed = data?.renamed !== false
          await loadCore({ quiet: true })
          if (tab === 'goals') void loadGoalsCore()
          setCoreNotice(changed ? '项目已重命名。' : '项目名称未变化。')
          setShowManageProject(false)
          setDeleteProjectConfirm(false)
        } catch (failed) {
          setProjectManageError(friendlyFailure(failed, '重命名项目失败，请稍后重试。'))
        } finally {
          setProjectManageBusy(false)
        }
      }

      async function deleteProject() {
        if (projectManageBusy || !projectId || !deleteProjectConfirm) return
        setProjectManageBusy(true)
        setProjectManageError('')
        try {
          const data = await request('/projects/' + encodeURIComponent(projectId), { method: 'DELETE' }, { skipProject: true })
          const remaining = Array.isArray(data?.projects) ? data.projects : []
          if (Array.isArray(data?.projects)) setProjects(remaining)
          const nextId = remaining.some(project => project.id === data?.defaultProjectId)
            ? data.defaultProjectId
            : remaining[0]?.id
          setShowManageProject(false)
          setDeleteProjectConfirm(false)
          setRenameProjectName('')
          if (nextId) await activateProject(nextId)
          setCoreNotice('项目已删除。')
        } catch (failed) {
          setProjectManageError(friendlyFailure(failed, '删除项目失败，请稍后重试。'))
        } finally {
          setProjectManageBusy(false)
        }
      }

      function coreBootstrapUrl({ itemCursor, focusItemId } = {}) {
        const query = new URLSearchParams()
        query.set('view', 'workbench')
        query.set('itemLimit', '50')
        if (itemCursor) query.set('itemCursor', itemCursor)
        if (focusItemId) query.set('focusItemId', focusItemId)
        return '/core/bootstrap?' + query.toString()
      }

      async function loadCore({ focusItemId, quiet = false } = {}) {
        if (!quiet) setCoreLoading(true)
        try {
          const data = await request(coreBootstrapUrl({ focusItemId }))
          setCore(data)
          if (data?.version) setVersion(data.version)
          setCoreError('')
          return true
        } catch (failed) {
          setCoreError(friendlyFailure(failed, '无法读取工作台，请检查 DSH 连接后重试。'))
          return false
        } finally {
          if (!quiet) setCoreLoading(false)
        }
      }

      async function loadAllCore({ quiet = false, scope = allItemScope, cursor = null, append = false } = {}) {
        if (!append && !quiet) setAllLoading(true)
        if (append) setAllLoadingMore(true)
        try {
          const query = new URLSearchParams()
          query.set('inboxLimit', '20')
          query.set('itemLimit', '50')
          query.set('itemScope', scope)
          if (cursor) query.set('itemCursor', cursor)
          const data = await request('/core/workbench-all?' + query.toString(), {}, { skipProject: true })
          if (data?.version) setVersion(data.version)
          if (append) {
            setAllCore(current => {
              if (!current || current.itemPage?.scope !== data.itemPage?.scope) return data
              const seen = new Set((current.items ?? []).map(item => (item.projectId ?? '') + ':' + item.id))
              const appended = (data.items ?? []).filter(item => !seen.has((item.projectId ?? '') + ':' + item.id))
              const items = [...(current.items ?? []), ...appended]
              return { ...data, items }
            })
          } else {
            setAllCore(data)
          }
          setAllError('')
          return true
        } catch (failed) {
          setAllError(friendlyFailure(failed, '无法读取全部项目聚合，请检查 DSH 连接后重试。'))
          return false
        } finally {
          if (!append && !quiet) setAllLoading(false)
          if (append) setAllLoadingMore(false)
        }
      }

      async function loadMoreAll() {
        if (allLoading || allLoadingMore) return
        const page = allCore?.itemPage
        if (!page?.hasMore || !page.nextCursor) return
        await loadAllCore({ scope: page.scope, cursor: page.nextCursor, append: true })
      }

      function changeAllItemScope(next) {
        if (next === allItemScope) return
        setAllItemScope(next)
        setAllCore(null)
        setAllLoading(true)
        setAllError('')
      }

      async function loadMoreCore() {
        if (coreLoadingMore || coreBusy || coreLoading) return
        const page = core?.page
        if (!page?.hasMore || !page?.nextCursor) return
        setCoreLoadingMore(true)
        try {
          const data = await request(coreBootstrapUrl({ itemCursor: page.nextCursor }))
          if (data?.version) setVersion(data.version)
          setCore(current => {
            if (!current || current.revision !== data.revision) return data
            const previous = current.snapshot ?? {}
            const incoming = data.snapshot ?? {}
            const workItems = { ...(previous.workItems ?? {}), ...(incoming.workItems ?? {}) }
            const runs = { ...(previous.runs ?? {}), ...(incoming.runs ?? {}) }
            const verdicts = { ...(previous.verdicts ?? {}), ...(incoming.verdicts ?? {}) }
            const relatedWorkItems = { ...(previous.relatedWorkItems ?? {}), ...(incoming.relatedWorkItems ?? {}) }
            return {
              ...current,
              project: data.project ?? current.project,
              revision: data.revision,
              lastSeq: data.lastSeq,
              budget: data.budget ?? current.budget,
              outbox: data.outbox ?? current.outbox,
              counts: data.counts ?? current.counts,
              page: { ...data.page, loaded: Object.keys(workItems).length },
              snapshot: { ...previous, ...incoming, workItems, runs, verdicts, relatedWorkItems },
            }
          })
          setCoreError('')
        } catch (failed) {
          setCoreError(friendlyFailure(failed, '加载更多工作项失败，请稍后重试。'))
        } finally {
          setCoreLoadingMore(false)
        }
      }

      async function loadSessions() {
        setSessionsLoading(true)
        try {
          setSessions(await request('/core/sessions'))
          setSessionsError('')
        } catch (failed) {
          setSessionsError(friendlyFailure(failed, '无法读取会话列表，请检查 DSH 连接后重试。'))
        } finally {
          setSessionsLoading(false)
        }
      }

      async function loadGoalsCore({ quiet = false } = {}) {
        if (!quiet) setGoalsLoading(true)
        try {
          const data = await request('/core/bootstrap')
          setGoalsCore(data)
          if (data?.version) setVersion(data.version)
          setGoalsError('')
          return true
        } catch (failed) {
          setGoalsError(friendlyFailure(failed, '无法读取目标与流程，请检查 DSH 连接后重试。'))
          return false
        } finally {
          if (!quiet) setGoalsLoading(false)
        }
      }

      async function loadActivity() {
        try {
          setActivity(await request('/core/diagnostics?limit=40'))
          setActivityError('')
        } catch (failed) {
          setActivityError(friendlyFailure(failed, '无法读取最近自动动作。'))
        }
      }

      async function openItemDetail(id) {
        if (!id) return
        setCoreError('')
        setCoreNotice('')
        setDetailItemId(id)
        setDetailError('')
        setDetailLoading(true)
        try {
          const data = await request('/core/bootstrap')
          setDetailCore(data)
          if (data?.version) setVersion(data.version)
        } catch (failed) {
          setDetailError(friendlyFailure(failed, '无法读取工作项详情，请检查 DSH 连接后重试。'))
        } finally {
          setDetailLoading(false)
        }
      }

      function closeItemDetail() {
        setDetailItemId(null)
        setDetailError('')
      }

      function changeGoalObjective(nextId) {
        setGoalsObjectiveId(nextId)
        setGoalSelectedItemId(null)
        setGoalFlowTransform({ zoom: 1, x: 0, y: 0 })
      }

      function selectGoalItem(id) {
        if (!id) return
        setGoalSelectedItemId(id)
        void openItemDetail(id)
      }

      async function applyMatrixDeepLink(link, { initial = false } = {}) {
        if (!link) return
        deepLinkSyncingRef.current = true
        try {
          const nextTab = link.tab ?? 'workbench'
          const linkProject = link.project === ALL_PROJECTS_VALUE && nextTab !== 'workbench'
            ? null
            : link.project
          if (!initial && linkProject && linkProject !== ALL_PROJECTS_VALUE && linkProject !== activeProjectId) {
            if (projects.some(project => project.id === linkProject)) await activateProject(linkProject)
          }
          setTab(nextTab)
          if (nextTab === 'workbench' && link.project === ALL_PROJECTS_VALUE && !link.item) {
            if (!scopeAll || tab !== 'workbench') {
              setAllCore(null)
              setAllLoading(true)
            }
            setScopeAll(true)
            setAllError('')
          } else {
            setScopeAll(false)
          }
          setGoalCreateOpen(false)
          setPendingException(null)
          setGoalsObjectiveId(nextTab === 'goals' ? (link.objective ?? '') : '')
          setGoalViewMode(link.view ?? 'flow')
          setGoalFlowTransform(link.transform ?? { zoom: 1, x: 0, y: 0 })
          setGoalSelectedItemId(
            nextTab === 'goals' ? (link.selected ?? link.item ?? null) : null,
          )
          if (link.item) {
            await openItemDetail(link.item)
          } else {
            setDetailItemId(null)
            setDetailCore(null)
            setDetailError('')
            setDetailLoading(false)
          }
        } finally {
          deepLinkSyncingRef.current = false
        }
      }
      deepLinkApplierRef.current = applyMatrixDeepLink

      async function refreshCore() {
        const chosen = await loadProjects()
        if (chosen && chosen !== activeProjectId) {
          activeProjectId = chosen
          setProjectId(chosen)
          rememberProject(chosen)
        }
        if (tab === 'workbench' && scopeAll) {
          await Promise.all([loadAllCore({ scope: allItemScope }), loadSessions()])
          return
        }
        const tasks = [loadCore(), loadSessions()]
        if (tab === 'goals') tasks.push(loadGoalsCore({ quiet: true }))
        await Promise.all(tasks)
      }

      async function refreshCoreQuiet() {
        await loadCore({ quiet: true })
      }

      async function loadConstraintBlock() {
        return await request('/core/constraints-file?includeBlock=1&refresh=1')
      }

      async function submitCore(type, payload, successMessage, options = {}) {
        if (coreBusy) return false
        if (!core) {
          setCoreError('工作台尚未加载，请先刷新。')
          return false
        }
        setCoreBusy(true)
        setCoreNotice('')
        setCoreError('')
        const operationId = newOperationId(type)
        try {
          let revision = core.revision
          let staleRetries = 0
          let commandResult = null
          let payloadSource = core
          while (true) {
            const requestPayload = typeof options?.buildPayload === 'function'
              ? options.buildPayload(payloadSource?.snapshot?.project?.constraints ?? [], payloadSource)
              : payload
            try {
              commandResult = await request('/core/commands', {
                method: 'POST',
                body: JSON.stringify({
                  type,
                  operationId,
                  expectedRevision: revision,
                  payload: requestPayload,
                }),
              })
              break
            } catch (failed) {
              // Background sampling and timers can advance the project revision
              // between a screen render and an owner action. Re-read and replay
              // the same operation id instead of making the owner tap again.
              if (failed?.code !== 'stale_revision' || staleRetries >= 2) throw failed
              staleRetries += 1
              const fresh = await request(coreBootstrapUrl())
              setCore(fresh)
              payloadSource = fresh
              if (fresh?.version) setVersion(fresh.version)
              setCoreError('')
              revision = fresh.revision
            }
          }
          const focusItemId = options?.focusResultField ? commandResult?.data?.[options.focusResultField] : undefined
          const reloads = [loadCore({ focusItemId }), loadSessions()]
          if (tab === 'goals') reloads.push(loadGoalsCore({ quiet: true }))
          const [coreOk] = await Promise.all(reloads)
          if (detailItemId) {
            try {
              const detail = await request('/core/bootstrap')
              setDetailCore(detail)
              if (detail?.version) setVersion(detail.version)
              setDetailError('')
            } catch {
              setDetailError('操作已提交，但工作项详情刷新失败；请返回后重新打开。')
            }
          }
          setCoreNotice(successMessage)
          if (!coreOk) setCoreError('操作已提交，但工作台刷新失败。请稍后点击刷新。')
          return true
        } catch (failed) {
          const message = friendlyFailure(failed, '操作未完成，请检查 DSH 连接后重试。')
          if (failed?.code === 'stale_revision' || failed?.code === 'operation_conflict') {
            await Promise.all([loadCore(), loadSessions()])
          }
          setCoreError(message)
          return false
        } finally {
          setCoreBusy(false)
        }
      }

      async function saveRawConstraints(constraints, options = {}) {
        if (coreBusy) return { ok: false, message: '当前有操作正在进行，请稍后重试。' }
        if (!core) return { ok: false, message: '工作台尚未加载，请先刷新。' }
        const baseVersion = Number.isSafeInteger(options.baseVersion) ? options.baseVersion : null
        const baseFingerprint = typeof options.baseFingerprint === 'string' ? options.baseFingerprint : null
        setCoreBusy(true)
        setCoreNotice('')
        setCoreError('')
        const operationId = newOperationId('constraints.replace')
        try {
          async function loadFreshForBase() {
            const status = await request('/core/constraints-file?refresh=1')
            if (baseFingerprint !== null && status?.fingerprint !== baseFingerprint) {
              const error = new Error('AGENTS.md 已被外部修改，请关闭后重新打开约束块编辑器。')
              error.code = 'constraint_file_stale'
              throw error
            }
            const fresh = await request(coreBootstrapUrl())
            setCore(fresh)
            if (fresh?.version) setVersion(fresh.version)
            const freshVersion = fresh?.snapshot?.project?.constraintsVersion ?? 0
            if (baseVersion !== null && freshVersion !== baseVersion) {
              const error = new Error('项目约束已被其他操作更新，请关闭后重新打开约束块编辑器。')
              error.code = 'constraint_file_stale'
              throw error
            }
            return fresh
          }
          let fresh = await loadFreshForBase()
          let revision = fresh.revision
          let staleRetries = 0
          while (true) {
            try {
              await request('/core/commands', {
                method: 'POST',
                body: JSON.stringify({
                  type: 'constraints.replace',
                  operationId,
                  expectedRevision: revision,
                  payload: { constraints },
                }),
              })
              break
            } catch (failed) {
              if (failed?.code !== 'stale_revision' || staleRetries >= 2) throw failed
              staleRetries += 1
              fresh = await loadFreshForBase()
              revision = fresh.revision
            }
          }
          const [coreOk] = await Promise.all([loadCore(), loadSessions()])
          setCoreNotice('约束块已保存。')
          if (!coreOk) setCoreError('操作已提交，但工作台刷新失败。请稍后点击刷新。')
          return { ok: true }
        } catch (failed) {
          const message = friendlyFailure(failed, '约束块保存失败，请检查后重试。')
          if (failed?.code !== 'constraint_file_stale') setCoreError(message)
          return { ok: false, message, code: failed?.code ?? null }
        } finally {
          setCoreBusy(false)
        }
      }

      async function createObjective(title, brief, risk = 'medium') {
        return submitCore('objective.create', { title, brief, risk }, '工作目标已创建。')
      }

      async function runMaintenance(type, payload = {}) {
        if (!core) throw new Error('工作台尚未加载，请先刷新。')
        if (coreBusy) return null
        setCoreBusy(true)
        setCoreNotice('')
        setCoreError('')
        const operationId = newOperationId(type)
        try {
          let revision = core.revision
          let staleRetries = 0
          let result = null
          while (true) {
            try {
              result = await request('/core/commands', {
                method: 'POST',
                body: JSON.stringify({
                  type,
                  operationId,
                  expectedRevision: revision,
                  payload,
                }),
              })
              break
            } catch (failed) {
              if (failed?.code !== 'stale_revision' || staleRetries >= 2) throw failed
              staleRetries += 1
              const fresh = await request(coreBootstrapUrl())
              setCore(fresh)
              if (fresh?.version) setVersion(fresh.version)
              revision = fresh.revision
            }
          }
          const [coreOk] = await Promise.all([loadCore(), loadSessions()])
          if (!coreOk) throw new Error('操作已提交，但工作台刷新失败。请稍后点击刷新。')
          return result
        } finally {
          setCoreBusy(false)
        }
      }

      async function addWorkItem(objectiveId, data) {
        return submitCore('workItem.create', {
          objectiveId,
          title: data.title,
          brief: '',
          acceptanceCriteria: [data.acceptance],
          requiredRole: data.requiredRole ?? null,
          phase: data.phase ?? null,
          taskType: data.taskType ?? null,
          paths: Array.isArray(data.paths) ? data.paths : [],
          actions: Array.isArray(data.actions) ? data.actions : [],
          dependencies: [],
          risk: 'medium',
          requiresApproval: false,
        }, '工作项已添加。', { focusResultField: 'workItemId' })
      }

      async function updateWorkItemDependencies(itemId, dependencies) {
        return submitCore('workItem.dependencies', {
          id: itemId,
          dependencies,
        }, '工作项依赖已保存。')
      }

      async function retryPlan(objectiveId) {
        return submitCore('plan.retry', { objectiveId }, '已请求协调者重新规划。')
      }

      async function bindSeat(data) {
        return submitCore('seat.bind', {
          sessionId: data.sessionId,
          label: data.label,
          roles: data.roles,
          capacity: { maxRuns: 1 },
        }, '席位已绑定。')
      }

      async function createSeat(data) {
        return submitCore('seat.create', {
          label: data.label,
          roles: data.roles,
          capacity: { maxRuns: 1 },
          ...(typeof data.title === 'string' && data.title.trim().length > 0 ? { title: data.title.trim() } : {}),
          ...(typeof data.agentPreset === 'string' && data.agentPreset.length > 0 ? { agentPreset: data.agentPreset } : {}),
        }, '已创建新会话并绑定席位。')
      }

      async function unbindSeat(data) {
        return submitCore('seat.unbind', {
          seatId: data.seatId,
          sessionId: data.sessionId,
          reason: 'owner',
        }, '席位已解绑；会话与历史记录保留。')
      }

      async function assignWorkItem(itemId, seatId) {
        return submitCore('workItem.assign', { id: itemId, seatId }, '已分派，等待投递。')
      }

      async function setAssignmentMode(mode) {
        const label = mode === 'auto' ? '自动分派' : mode === 'manual' ? '手动分派' : mode === 'claim' ? '领取模式' : mode
        return submitCore('policy.update', { assignment: { mode } }, '已切换为' + label + '。')
      }

      async function updatePolicy(patch, notice = '策略已保存。') {
        return submitCore('policy.update', patch, notice)
      }

      async function updateRoles(roles) {
        return submitCore('project.update', { roles }, '角色与能力目录已保存。')
      }

      async function saveBudget(patch) {
        return submitCore('policy.update', patch, '预算已保存。')
      }

      async function updateSeat(data) {
        const payload = { seatId: data.seatId, capacity: { maxRuns: data.maxRuns } }
        if (Array.isArray(data.roles)) payload.roles = data.roles
        return submitCore('seat.roles', payload, data.roles ? '席位已保存。' : '席位容量已保存。')
      }

      async function rotateSeat(data) {
        return submitCore('seat.rotate', { seatId: data.seatId }, '已换新会话；旧会话保留用于审计。')
      }

      async function createConstraint(constraint) {
        return submitCore('constraints.replace', { constraints: [] }, '约束已添加。', {
          buildPayload: constraints => ({ constraints: [...constraints, constraint] }),
        })
      }

      async function updateConstraint(id, constraint) {
        return submitCore('constraints.replace', { constraints: [] }, '约束已保存。', {
          buildPayload: constraints => ({
            constraints: constraints.map(item => (item.id === id ? { ...constraint, id } : item)),
          }),
        })
      }

      async function deleteConstraint(id) {
        return submitCore('constraints.replace', { constraints: [] }, '约束已删除。', {
          buildPayload: constraints => ({ constraints: constraints.filter(item => item.id !== id) }),
        })
      }

      async function setSchedule(next) {
        const paused = next === 'paused'
        return submitCore(
          paused ? 'project.pause' : 'project.resume',
          { reason: paused ? '工作台暂停自动调度' : '工作台恢复自动调度' },
          paused ? '已暂停自动调度。' : '已恢复自动调度。',
        )
      }

      async function resolveException(exception, decision) {
        const kind = EXCEPTION_KIND[exception.kind]?.label ?? exception.kind
        const option = EXCEPTION_OPTION[decision] ?? decision
        return submitCore('exception.resolve', {
          id: exception.id,
          decision,
          reason: '工作台收件箱处理',
        }, '已处理：' + kind + ' → ' + option + '。')
      }

      async function checkUpdate(force = false) {
        try {
          setUpdate(await request('/update' + (force ? '?force=1' : '')))
          setUpdateError('')
        } catch (failed) {
          setUpdateError(friendlyFailure(failed, '检查更新失败，请检查网络连接后重试。'))
        }
      }

      useEffect(() => {
        async function initialize() {
          const pending = consumeWorkbenchRequest()
          const deepLink = pending ? null : readMatrixDeepLink()
          const preferId = pending?.projectId
            ?? (deepLink?.project && deepLink.project !== ALL_PROJECTS_VALUE ? deepLink.project : null)
          const chosen = await loadProjects({ preferId })
          if (chosen) {
            activeProjectId = chosen
            setProjectId(chosen)
            rememberProject(chosen)
          }
          void load()
          void loadSessions()
          void checkUpdate(false)
          if (deepLink) {
            deepLinkSyncingRef.current = true
            try {
              await applyMatrixDeepLink(deepLink, { initial: true })
            } finally {
              deepLinkSyncingRef.current = false
            }
            void loadCore()
          } else if (pending?.itemId) {
            setScopeAll(false)
            setTab('workbench')
            setFocusWorkItemId(pending.itemId)
            setFocusLoading(true)
            void loadCore({ focusItemId: pending.itemId, quiet: true }).then(ok => {
              setFocusLoading(false)
              if (!ok) setFocusWorkItemId(null)
            })
          } else if (pending?.projectId) {
            setScopeAll(false)
            void loadCore()
          } else {
            setScopeAll(true)
            void loadCore()
          }
          setDeepLinkReady(true)
        }
        void initialize()
      }, [])

      useEffect(() => {
        if (!deepLinkReady || deepLinkSyncingRef.current) return undefined
        const hash = matrixDeepLinkHash({
          tab,
          project: projectId,
          scopeAll,
          objective: goalsObjectiveId,
          viewMode: goalViewMode,
          transform: goalFlowTransform,
          itemId: detailItemId,
          selectedItemId: goalSelectedItemId,
        })
        if (window.location.hash === hash) return undefined
        const timer = window.setTimeout(() => {
          if (deepLinkSyncingRef.current) return
          try {
            const url = new URL(window.location.href)
            url.hash = hash
            window.history.replaceState(window.history.state, '', url.href)
          } catch {}
        }, 120)
        return () => window.clearTimeout(timer)
      }, [
        deepLinkReady,
        tab,
        projectId,
        scopeAll,
        goalsObjectiveId,
        goalViewMode,
        goalFlowTransform,
        detailItemId,
        goalSelectedItemId,
      ])

      useEffect(() => {
        if (typeof window === 'undefined' || !deepLinkReady) return undefined
        const listener = () => {
          const link = readMatrixDeepLink()
          if (!link) return
          void deepLinkApplierRef.current?.(link, { initial: false })
        }
        window.addEventListener('hashchange', listener)
        return () => window.removeEventListener('hashchange', listener)
      }, [deepLinkReady])

      useEffect(() => {
        if (tab !== 'goals' || !projectId) return
        void loadGoalsCore()
      }, [tab, projectId])

      useEffect(() => {
        if (tab !== 'workbench' || !scopeAll) return
        void loadAllCore({ scope: allItemScope })
      }, [tab, scopeAll, allItemScope])

      useEffect(() => {
        if (!core || scopeAll) return
        void loadActivity()
      }, [core?.revision, projectId, scopeAll])

      useEffect(() => {
        const listener = request => {
          setTab('workbench')
          setScopeAll(false)
          setPendingException(null)
          const targetProjectId = typeof request?.projectId === 'string' && request.projectId.length > 0
            ? request.projectId
            : null
          const apply = async () => {
            if (targetProjectId && targetProjectId !== activeProjectId) {
              activeProjectId = targetProjectId
              setProjectId(targetProjectId)
              rememberProject(targetProjectId)
              setCore(null)
              setCoreError('')
              setCoreNotice('')
            }
            if (request?.itemId) {
              setFocusWorkItemId(request.itemId)
              setFocusLoading(true)
              void loadCore({ focusItemId: request.itemId, quiet: true }).then(ok => {
                setFocusLoading(false)
                if (!ok) setFocusWorkItemId(null)
              })
            } else if (targetProjectId) {
              void loadCore()
            }
          }
          void apply()
        }
        workbenchRequestListeners.add(listener)
        return () => { workbenchRequestListeners.delete(listener) }
      }, [])

      useEffect(() => {
        if (typeof window === 'undefined') return
        const permission = typeof window.Notification === 'function'
          ? window.Notification.permission
          : 'unsupported'
        setDesktopNotifyPermission(permission)
        let stored = false
        try { stored = window.localStorage?.getItem(DESKTOP_NOTIFY_STORAGE_KEY) === '1' } catch {}
        setDesktopNotify(stored && permission === 'granted')
      }, [])

      useEffect(() => {
        if (typeof window === 'undefined' || !desktopNotify) return undefined
        const NotificationCtor = window.Notification
        if (typeof NotificationCtor !== 'function' || NotificationCtor.permission !== 'granted') return undefined
        let cancelled = false
        async function pollOpenExceptions() {
          try {
            const data = await request('/core/workbench-all?inboxLimit=20', {}, { skipProject: true })
            if (cancelled) return
            const open = (Array.isArray(data?.inbox) ? data.inbox : [])
              .filter(entry => entry?.state === 'open' && typeof entry?.id === 'string')
            if (desktopNotifySeenRef.current === null) {
              desktopNotifySeenRef.current = new Set(open.map(entry => entry.id))
              return
            }
            for (const entry of open) {
              if (desktopNotifySeenRef.current.has(entry.id)) continue
              desktopNotifySeenRef.current.add(entry.id)
              const kind = EXCEPTION_KIND[entry.kind]?.label ?? entry.kind ?? '异常'
              const projectName = typeof entry.projectName === 'string' ? entry.projectName : ''
              const workItemTitle = typeof entry.workItem?.title === 'string'
                ? entry.workItem.title
                : (typeof entry.workItemTitle === 'string' ? entry.workItemTitle : '')
              const body = [projectName, workItemTitle].filter(Boolean).join(' · ') || '有新的异常需要处理'
              try {
                const notification = new NotificationCtor('会话矩阵 · ' + kind, {
                  body,
                  tag: 'smn-exception-' + entry.id,
                })
                notification.onclick = () => {
                  try { window.focus() } catch {}
                  try { notification.close?.() } catch {}
                }
              } catch {}
            }
            if (desktopNotifySeenRef.current.size > 500) {
              desktopNotifySeenRef.current = new Set(open.map(entry => entry.id))
            }
          } catch {
            // Desktop notifications are best-effort; the next poll retries.
          }
        }
        desktopNotifySeenRef.current = null
        void pollOpenExceptions()
        const timer = window.setInterval(() => { void pollOpenExceptions() }, DESKTOP_NOTIFY_POLL_MS)
        return () => {
          cancelled = true
          window.clearInterval(timer)
        }
      }, [desktopNotify])

      useEffect(() => {
        if (!update?.inFlight) return undefined
        const timer = window.setInterval(() => { void checkUpdate(false) }, 2000)
        return () => window.clearInterval(timer)
      }, [update?.inFlight?.requestId])

      async function createGoal(event) {
        event.preventDefault()
        if (!goalTitle.trim() || busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/goals', { method: 'POST', body: JSON.stringify({ title: goalTitle, note: goalNote }) })
          setState(data.state)
          setGoalTitle('')
          setGoalNote('')
          setNotice('目标已创建。')
        } catch (failed) {
          setError(friendlyFailure(failed, '创建目标失败，请检查 DSH 连接后重试。'))
        } finally {
          setBusy(false)
        }
      }

      async function addTask(goalId, title) {
        if (busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/tasks', { method: 'POST', body: JSON.stringify({ goalId, title }) })
          setState(data.state)
        } catch (failed) {
          setError(friendlyFailure(failed, '创建任务失败，请检查 DSH 连接后重试。'))
        } finally {
          setBusy(false)
        }
      }

      async function cycleTask(task) {
        if (busy) return
        setBusy(true)
        setNotice('')
        setError('')
        try {
          const data = await request('/tasks/status', {
            method: 'POST',
            body: JSON.stringify({ id: task.id, status: STATUS_NEXT[task.status] }),
          })
          setState(data.state)
        } catch (failed) {
          setError(friendlyFailure(failed, '更新任务状态失败，请检查 DSH 连接后重试。'))
        } finally {
          setBusy(false)
        }
      }

      async function startUpdate() {
        if (updateBusy) return
        setUpdateBusy(true)
        setUpdateError('')
        try {
          const data = await request('/update/apply', { method: 'POST' })
          setUpdate(data)
        } catch (failed) {
          setUpdateError(friendlyFailure(failed, '启动升级失败，请检查 DSH 连接后重试。'))
        } finally {
          setUpdateBusy(false)
        }
      }

      function renderUpdate() {
        if (updateError) {
          return h('div', { className: 'smn-update error', role: 'alert' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, '检查更新失败'),
              h('div', { className: 'smn-update-note' }, updateError)),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn', type: 'button', onClick: () => void checkUpdate(true), disabled: updateBusy }, '重试')))
        }
        if (!update) {
          return h('div', { className: 'smn-update', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, '正在检查更新…')),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '检查更新')))
        }
        if (update.inFlight) {
          return h('div', { className: 'smn-update attention', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, '正在升级到 v' + update.inFlight.targetVersion + '…'),
              h('div', { className: 'smn-update-note' }, 'DSH 插件管理器正在替换插件并尝试热加载；页面可能会重新加载。')),
            h('div', { className: 'smn-update-actions' },
              h('span', { className: 'smn-version' }, '升级中')))
        }
        if (update.lastUpdate) {
          const last = update.lastUpdate
          const applied = last.status === 'applied'
          const restart = last.status === 'restart-required'
          const failed = last.status === 'failed'
          return h('div', { className: 'smn-update' + (failed ? ' error' : restart ? ' attention' : ''), role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, failed ? '升级失败' : applied ? '已升级到 v' + last.targetVersion : restart ? '已安装 v' + last.targetVersion + '，需要重启 DSH' : '升级 ' + last.status),
              h('div', { className: 'smn-update-note' }, failed ? (last.error?.message ?? '请查看 DSH 插件管理器日志。') : applied ? '请刷新页面使用新界面。' : restart ? '插件已安装；重启 DSH 后生效。' : (last.error?.message ?? ''))),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '再次检查')))
        }
        if (update.available) {
          return h('div', { className: 'smn-update attention', role: 'status' },
            h('div', { className: 'smn-update-copy' },
              h('div', { className: 'smn-update-title' }, 'GitHub 上有新版本 v' + update.latest.version),
              h('div', { className: 'smn-update-note' }, '当前 v' + update.currentVersion + ' · 发布清单来自 GitHub Releases')),
            h('div', { className: 'smn-update-actions' },
              h('button', { className: 'smn-btn upgrade', type: 'button', disabled: updateBusy, onClick: startUpdate }, updateBusy ? '启动中…' : '一键升级'),
              h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '重新检查')))
        }
        return h('div', { className: 'smn-update quiet', role: 'status' },
          h('div', { className: 'smn-update-copy' },
            h('div', { className: 'smn-update-title' }, update.updateSupported
              ? '已是最新版本 · v' + update.currentVersion
              : '当前安装方式不支持一键升级'),
            update.updateSupported ? null : h('div', { className: 'smn-update-note' }, '从 GitHub 地址安装后可启用')),
          h('div', { className: 'smn-update-actions' },
            h('button', { className: 'smn-btn quiet', type: 'button', disabled: updateBusy, onClick: () => void checkUpdate(true) }, '检查更新')))
      }

      const goals = state?.goals ?? []
      const tasks = state?.tasks ?? []
      const scheduleState = (core?.project ?? core?.snapshot?.project)?.schedule === 'paused' ? 'paused' : 'running'
      const aggregateWorkbench = tab === 'workbench' && scopeAll
      const tabTitle = tab === 'workbench' ? '工作台' : tab === 'goals' ? '目标' : tab === 'team' ? '团队' : '设置'
      const tabSubtitle = tab === 'workbench'
        ? (aggregateWorkbench
            ? '默认聚合全部项目：收件箱、工作项分页、自动引擎、席位、今日自动动作与 Token 预算；处理或查看时进入对应项目。'
            : '今天需要处理什么、正在发生什么；收件箱、工作项和自动引擎集中在这里。')
        : tab === 'goals'
          ? '按原型 v4/v5 的目标流程与任务树查看拆解、依赖和成员工作。'
          : tab === 'team'
            ? '绑定并管理 DSH 会话席位；角色、容量与当前运行在这里维护。'
            : '配置自动推进、项目规约与诊断；仅 owner 可修改。'
      const legacyPanel = h('details', { className: 'smn-v3-legacy' },
        h('summary', null, '旧版目标与任务（v0.1 兼容）'),
        h('div', { className: 'smn-v3-legacy-body' },
          error
            ? h('div', { className: 'smn-error smn-session-error', role: 'alert' },
                h('span', null, error),
                h('button', { className: 'smn-btn', type: 'button', disabled: loading, onClick: () => void load() }, loading ? '重试中…' : '重试'))
            : null,
          notice ? h('div', { className: 'smn-notice', role: 'status' }, notice) : null,
          h('section', { className: 'smn-card' },
            h('div', { className: 'smn-card-head' },
              h('div', {},
                h('h2', { className: 'smn-card-title' }, '新建旧版目标'),
                h('p', { className: 'smn-muted' }, '旧版目标/任务仍保存在原存储域；完整的新目标流程见上方。'))),
            h('form', { className: 'smn-goal-form', onSubmit: createGoal },
              h('input', {
                id: 'smn-goal-title',
                className: 'smn-input',
                value: goalTitle,
                maxLength: 160,
                disabled: busy,
                placeholder: '目标标题，例如 ERP-12 发布验收',
                'aria-label': '旧版目标标题',
                onChange: event => setGoalTitle(event.target.value),
              }),
              h('input', {
                className: 'smn-input note',
                value: goalNote,
                maxLength: 2000,
                disabled: busy,
                placeholder: '一句说明（可选）',
                'aria-label': '旧版目标说明',
                onChange: event => setGoalNote(event.target.value),
              }),
              h('button', { className: 'smn-btn primary', type: 'submit', disabled: busy || !goalTitle.trim() }, busy ? '处理中…' : '创建旧版目标'))),
          loading && !state ? h('div', { className: 'smn-loading', role: 'status' }, '正在读取目标与任务…') : null,
          !loading && state && goals.length === 0
            ? h('div', { className: 'smn-empty' }, '还没有旧版目标。')
            : null,
          goals.map(goal => h(GoalCard, {
            key: goal.id,
            goal,
            tasks: tasks.filter(task => task.goalId === goal.id),
            busy,
            onAddTask: addTask,
            onCycleTask: cycleTask,
          }))))
      const detailPanel = detailItemId
        ? h(WorkItemDetailPage, {
            itemId: detailItemId,
            core: detailCore ?? (tab === 'goals' ? goalsCore : core),
            activity,
            loading: detailLoading && !detailCore,
            error: detailError || coreError,
            notice: coreNotice,
            busy: coreBusy || detailLoading,
            onBack: closeItemDetail,
            onOpenItem: id => {
              if (!id || id === detailItemId) return
              if (tab === 'goals') setGoalSelectedItemId(id)
              void openItemDetail(id)
            },
            onUpdateDependencies: updateWorkItemDependencies,
            onResolveException: resolveException,
          })
        : null
      return h('div', { className: 'smn-root' },
        h('style', null, CSS),
        h('header', { className: 'smn-head' },
          h('div', { className: 'smn-head-copy' },
            h('div', { className: 'smn-eyebrow' },
              '会话矩阵 Next',
              version ? h('span', { className: 'smn-eyebrow-version' }, 'v' + version) : null),
            h('div', { className: 'smn-title-row' },
              h('h1', { className: 'smn-title' }, tabTitle),
              projects.length > 0
                ? h('select', {
                    id: 'smn-project-select',
                    className: 'smn-select smn-project-select',
                    value: aggregateWorkbench ? ALL_PROJECTS_VALUE : projectId,
                    disabled: coreBusy || projectCreateBusy || projectsLoading,
                    'aria-label': '切换项目',
                    title: '切换项目',
                    onChange: event => {
                      const next = event.target.value
                      setShowManageProject(false)
                      setDeleteProjectConfirm(false)
                      setProjectManageError('')
                      if (next === ALL_PROJECTS_VALUE) {
                        if (detailItemId) closeItemDetail()
                        setPendingException(null)
                        setAllCore(null)
                        setAllLoading(true)
                        setAllError('')
                        setScopeAll(true)
                        return
                      }
                      setScopeAll(false)
                      void activateProject(next)
                    },
                  },
                  tab === 'workbench'
                    ? h('option', { key: ALL_PROJECTS_VALUE, value: ALL_PROJECTS_VALUE }, '全部项目')
                    : null,
                  projects.map(project => h('option', { key: project.id, value: project.id }, project.name)))
                : null,
              h('button', {
                className: 'smn-btn quiet',
                type: 'button',
                disabled: coreBusy || projectCreateBusy,
                onClick: () => {
                  setShowCreateProject(value => !value)
                  setProjectCreateError('')
                  setShowManageProject(false)
                  setDeleteProjectConfirm(false)
                  setProjectManageError('')
                },
              }, showCreateProject ? '取消新建' : '新建项目'),
              !aggregateWorkbench && projectId && projects.length > 0
                ? h('button', {
                    className: 'smn-btn quiet',
                    type: 'button',
                    disabled: coreBusy || projectCreateBusy || projectManageBusy,
                    onClick: toggleManageProject,
                  }, showManageProject ? '取消管理' : '管理项目')
                : null),
            h('p', { className: 'smn-sub' }, tabSubtitle),
            projectsError ? h('p', { className: 'smn-project-error', role: 'alert' }, projectsError) : null,
            showCreateProject
              ? h('form', { className: 'smn-project-create', onSubmit: createProject },
                  h('label', { className: 'smn-project-field' },
                    h('span', { className: 'smn-project-field-label' }, '项目名称'),
                    h('input', {
                      className: 'smn-input',
                      value: newProjectName,
                      maxLength: 120,
                      disabled: projectCreateBusy,
                      placeholder: '例如：ERP-12 发布验收',
                      'aria-label': '新项目名称',
                      onChange: event => setNewProjectName(event.target.value),
                    })),
                  h('label', { className: 'smn-project-field' },
                    h('span', { className: 'smn-project-field-label' }, '项目目录（可选）'),
                    h('input', {
                      className: 'smn-input',
                      value: newProjectRoot,
                      maxLength: 400,
                      disabled: projectCreateBusy,
                      placeholder: '工作产物目录',
                      'aria-label': '新项目目录',
                      onChange: event => setNewProjectRoot(event.target.value),
                    })),
                  h('div', { className: 'smn-project-create-actions' },
                    h('button', {
                      className: 'smn-btn primary',
                      type: 'submit',
                      disabled: projectCreateBusy || !newProjectName.trim(),
                    }, projectCreateBusy ? '创建中…' : '创建项目')),
                  projectCreateError ? h('p', { className: 'smn-project-error', role: 'alert' }, projectCreateError) : null)
              : null,
            showManageProject && !aggregateWorkbench && projectId
              ? h('div', { className: 'smn-project-create smn-project-manage' },
                  h('form', { className: 'smn-project-manage-form', onSubmit: renameProject },
                    h('label', { className: 'smn-project-field' },
                      h('span', { className: 'smn-project-field-label' }, '重命名当前项目'),
                      h('input', {
                        className: 'smn-input',
                        value: renameProjectName,
                        maxLength: 120,
                        disabled: projectManageBusy,
                        placeholder: '项目名称',
                        'aria-label': '重命名项目',
                        onChange: event => setRenameProjectName(event.target.value),
                      })),
                    h('div', { className: 'smn-project-manage-actions' },
                      h('button', {
                        className: 'smn-btn primary',
                        type: 'submit',
                        disabled: projectManageBusy || !renameProjectName.trim(),
                      }, projectManageBusy ? '保存中…' : '保存名称'))),
                  h('div', { className: 'smn-project-manage-delete' },
                    deleteProjectConfirm
                      ? h('p', { className: 'smn-project-manage-hint smn-project-manage-warn' }, '确认删除该项目？删除后不可恢复；不会删除项目目录或 DSH 会话；有活动运行或未完成会话创建时会被拒绝。')
                      : h('p', { className: 'smn-project-manage-hint' }, '重命名只更新项目显示名称；删除会清理项目存储记录与会话绑定。'),
                    h('div', { className: 'smn-project-manage-actions' },
                      deleteProjectConfirm
                        ? [
                            h('button', {
                              key: 'confirm',
                              type: 'button',
                              className: 'smn-btn primary',
                              disabled: projectManageBusy,
                              onClick: () => void deleteProject(),
                            }, projectManageBusy ? '删除中…' : '确认删除'),
                            h('button', {
                              key: 'cancel',
                              type: 'button',
                              className: 'smn-btn quiet',
                              disabled: projectManageBusy,
                              onClick: () => setDeleteProjectConfirm(false),
                            }, '取消'),
                          ]
                        : h('button', {
                            type: 'button',
                            className: 'smn-btn quiet',
                            disabled: projectManageBusy,
                            onClick: () => setDeleteProjectConfirm(true),
                          }, '删除项目'))),
                  projectManageError ? h('p', { className: 'smn-project-error', role: 'alert' }, projectManageError) : null)
              : null),
          h('div', { className: 'smn-v3-head-actions' },
            (tab === 'workbench' || tab === 'goals') && !aggregateWorkbench && core
              ? h('span', { className: 'smn-v3-status' },
                  h('span', { className: 'smn-wb-dot tone-' + (scheduleState === 'paused' ? 'warn' : 'success'), 'aria-hidden': true }),
                  scheduleState === 'paused' ? '自动推进已暂停' : '自动运行中')
              : null,
            (tab === 'workbench' || tab === 'goals') && !aggregateWorkbench && core
              ? h('button', {
                  className: 'smn-btn quiet',
                  type: 'button',
                  disabled: coreBusy,
                  onClick: () => void setSchedule(scheduleState === 'paused' ? 'running' : 'paused'),
                }, scheduleState === 'paused' ? '恢复调度' : '暂停')
              : null,
            tab === 'workbench' || tab === 'goals'
              ? h('button', {
                  className: 'smn-btn primary',
                  type: 'button',
                  disabled: coreBusy || aggregateWorkbench,
                  title: aggregateWorkbench ? '请先在项目选择器中选择一个项目' : undefined,
                  onClick: () => {
                    if (aggregateWorkbench) return
                    setGoalCreateOpen(true)
                    setTab('goals')
                  },
                }, '新目标')
              : null)),
        h(Tabs, { active: tab, onChange: next => {
          setTab(next)
          if (next !== 'goals') setGoalCreateOpen(false)
          if (next !== 'workbench') {
            setScopeAll(false)
            setPendingException(null)
          }
          if (detailItemId) closeItemDetail()
        } }),
        renderUpdate(),
        tab === 'workbench'
          ? h('div', { id: 'smn-panel-workbench', role: 'tabpanel', 'aria-labelledby': 'smn-tab-workbench' },
              detailItemId
                ? detailPanel
                : aggregateWorkbench
                  ? h(AllProjectsWorkbench, {
                      data: allCore,
                      loading: allLoading,
                      loadingMore: allLoadingMore,
                      busy: coreBusy,
                      error: allError,
                      notice: '',
                      itemScope: allItemScope,
                      onLoadMore: loadMoreAll,
                      onChangeItemScope: changeAllItemScope,
                      onRefresh: refreshCore,
                      onEnterProject: enterProjectFromAggregate,
                    })
                  : h(Workbench, {
                      core,
                      budget: core?.budget ?? null,
                      activity,
                      sessions,
                      sessionsLoading,
                      sessionsError,
                      loading: coreLoading,
                      busy: coreBusy,
                      error: coreError,
                      notice: coreNotice,
                      onRefresh: refreshCore,
                      onCreateObjective: createObjective,
                      onAddWorkItem: addWorkItem,
                      onBindSeat: bindSeat,
                      onAssign: assignWorkItem,
                      onSetAssignmentMode: setAssignmentMode,
                      onUpdateSeat: updateSeat,
                      onResolveException: resolveException,
                      focusItemId: focusLoading ? null : focusWorkItemId,
                      onFocusHandled: () => setFocusWorkItemId(null),
                      onLoadMore: loadMoreCore,
                      loadingMore: coreLoadingMore,
                      onOpenItem: openItemDetail,
                      focusException: pendingException,
                      onFocusExceptionHandled: () => setPendingException(null),
                    }))
          : tab === 'goals'
            ? h('div', { id: 'smn-panel-goals', role: 'tabpanel', 'aria-labelledby': 'smn-tab-goals' },
              detailItemId ? detailPanel : h(React.Fragment, null, h(GoalsPage, {
                core: goalsCore,
                loading: goalsLoading,
                busy: coreBusy,
                error: goalsError,
                notice: coreNotice,
                onRefresh: refreshCore,
                onCreateObjective: createObjective,
                onAddWorkItem: addWorkItem,
                onRetryPlan: retryPlan,
                onBindSeat: bindSeat,
                onAssign: assignWorkItem,
                onUpdateSeat: updateSeat,
                sessions,
                sessionsLoading,
                sessionsError,
                activity,
                createOpen: goalCreateOpen,
                onCreateOpenChange: setGoalCreateOpen,
                onGoTeam: () => setTab('team'),
                onOpenItem: id => { setGoalSelectedItemId(id); void openItemDetail(id) },
                selectedObjectiveId: goalsObjectiveId,
                onSelectObjective: changeGoalObjective,
                viewMode: goalViewMode,
                onViewModeChange: setGoalViewMode,
                flowTransform: goalFlowTransform,
                onFlowTransformChange: setGoalFlowTransform,
                selectedItemId: goalSelectedItemId,
                onSelectItem: selectGoalItem,
              }), legacyPanel))
            : tab === 'team'
              ? h('div', { id: 'smn-panel-team', role: 'tabpanel', 'aria-labelledby': 'smn-tab-team' },
                  h(TeamPage, {
                    core,
                    loading: coreLoading,
                    busy: coreBusy,
                    error: coreError,
                    sessions,
                    sessionsLoading,
                    sessionsError,
                    onBindSeat: bindSeat,
                    onUpdateSeat: updateSeat,
                    onRotateSeat: rotateSeat,
                    onCreateSeat: createSeat,
                    onUnbindSeat: unbindSeat,
                    onRefresh: refreshCore,
                  }))
              : h('div', { id: 'smn-panel-settings', role: 'tabpanel', 'aria-labelledby': 'smn-tab-settings' },
                  h(SettingsPage, {
                    core,
                    loading: coreLoading,
                    busy: coreBusy,
                    error: coreError,
                    notice: coreNotice,
                    onRefresh: refreshCore,
                    onUpdatePolicy: updatePolicy,
                    onSetSchedule: setSchedule,
                    onSaveBudget: saveBudget,
                    onUpdateRoles: updateRoles,
                    onRefreshCoreQuiet: refreshCoreQuiet,
                    onCreateConstraint: createConstraint,
                    onUpdateConstraint: updateConstraint,
                    onDeleteConstraint: deleteConstraint,
                    onLoadConstraintBlock: loadConstraintBlock,
                    onSaveRawConstraints: saveRawConstraints,
                    onMaintenance: runMaintenance,
                    desktopNotify,
                    desktopNotifyPermission,
                    onToggleDesktopNotify: toggleDesktopNotify,
                  })))
    }

    function SessionWorkView({ sessionId, onOpenWorkbench }) {
      const SESSION_WORK_REFRESH_MS = 5000
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState('')
      const [joinBusy, setJoinBusy] = useState(false)
      const [joinError, setJoinError] = useState('')
      const [joinNotice, setJoinNotice] = useState('')
      const [roleId, setRoleId] = useState('')
      const [seatName, setSeatName] = useState('')
      const [projects, setProjects] = useState([])
      const [projectId, setProjectId] = useState('')
      const [lastUpdatedAt, setLastUpdatedAt] = useState(null)
      const sessionIdRef = useRef(sessionId)
      sessionIdRef.current = sessionId
      const projectIdRef = useRef(projectId)
      projectIdRef.current = projectId
      const loadingRef = useRef(loading)
      loadingRef.current = loading
      const joinBusyRef = useRef(joinBusy)
      joinBusyRef.current = joinBusy
      const mountedRef = useRef(true)
      const requestSeqRef = useRef(0)
      const fetchSessionWorkRef = useRef(null)

      useEffect(() => {
        mountedRef.current = true
        return () => {
          mountedRef.current = false
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        const controller = new AbortController()
        setData(null)
        setError('')
        setJoinError('')
        setJoinNotice('')
        setRoleId('')
        setSeatName('')
        setProjectId('')
        setLastUpdatedAt(null)
        setLoading(true)
        async function initial() {
          const projectData = await request('/projects', {}, { skipProject: true }).catch(() => null)
          if (cancelled) return
          if (Array.isArray(projectData?.projects)) setProjects(projectData.projects)
          try {
            const fresh = await loadSessionWork(sessionId, controller.signal)
            if (cancelled) return
            setData(fresh)
            if (!fresh.bound) {
              setProjectId(fresh.project?.id ?? '')
              setRoleId(fresh.defaults?.roleId ?? '')
              setSeatName(fresh.defaults?.label ?? '')
            }
            setError('')
            setLastUpdatedAt(new Date().toISOString())
          } catch (failed) {
            if (!cancelled && failed?.name !== 'AbortError') {
              setError(friendlyFailure(failed, '无法读取当前会话的工作，请检查 DSH 连接后重试。'))
            }
          } finally {
            if (!cancelled) setLoading(false)
          }
        }
        void initial()
        return () => {
          cancelled = true
          controller.abort()
        }
      }, [sessionId])

      async function fetchSessionWork({ quiet = false } = {}) {
        const targetSession = sessionId
        const targetProject = projectId
        const seq = requestSeqRef.current + 1
        requestSeqRef.current = seq
        if (!quiet) setLoading(true)
        try {
          const fresh = await loadSessionWork(targetSession, undefined, targetProject || undefined)
          if (
            !mountedRef.current
            || seq !== requestSeqRef.current
            || sessionIdRef.current !== targetSession
            || projectIdRef.current !== targetProject
          ) return null
          setData(fresh)
          if (!fresh.bound) {
            setProjectId(current => current || fresh.project?.id || '')
            setRoleId(current => current || fresh.defaults?.roleId || '')
            setSeatName(current => current || fresh.defaults?.label || '')
          }
          setError('')
          setLastUpdatedAt(new Date().toISOString())
          return fresh
        } catch (failed) {
          if (
            mountedRef.current
            && seq === requestSeqRef.current
            && sessionIdRef.current === targetSession
            && projectIdRef.current === targetProject
          ) {
            setError(friendlyFailure(failed, '无法读取当前会话的工作，请检查 DSH 连接后重试。'))
          }
          return null
        } finally {
          if (!quiet && mountedRef.current && seq === requestSeqRef.current) setLoading(false)
        }
      }
      fetchSessionWorkRef.current = fetchSessionWork

      async function refresh() {
        return await fetchSessionWork()
      }

      useEffect(() => {
        let active = true
        function autoRefresh() {
          if (!active || typeof document === 'undefined' || document.hidden) return
          if (loadingRef.current || joinBusyRef.current) return
          void fetchSessionWorkRef.current?.({ quiet: true })
        }
        const timer = window.setInterval(autoRefresh, SESSION_WORK_REFRESH_MS)
        const onVisibility = () => {
          if (!document.hidden) autoRefresh()
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          active = false
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [sessionId])

      async function selectProject(nextProjectId) {
        if (!nextProjectId || nextProjectId === projectId || joinBusy || loading) return
        requestSeqRef.current += 1
        const previous = projectId
        setProjectId(nextProjectId)
        setData(null)
        setJoinError('')
        setJoinNotice('')
        setLoading(true)
        try {
          const fresh = await loadSessionWork(sessionId, undefined, nextProjectId)
          setData(fresh)
          if (!fresh.bound) {
            setRoleId(fresh.defaults?.roleId ?? '')
            setSeatName(fresh.defaults?.label ?? '')
          }
          setError('')
          setLastUpdatedAt(new Date().toISOString())
        } catch (failed) {
          setProjectId(previous)
          setError(friendlyFailure(failed, '无法读取所选项目的工作，请检查 DSH 连接后重试。'))
        } finally {
          setLoading(false)
        }
      }

      function openWorkbench(itemId = null) {
        requestWorkbench(itemId, data?.project?.id ?? null)
        if (typeof onOpenWorkbench === 'function') onOpenWorkbench(itemId)
      }

      async function join(event) {
        event.preventDefault()
        if (data === null || data.bound === true || joinBusy) return
        const label = seatName.trim()
        const role = roleId
        if (label.length === 0 || role.length === 0) return
        setJoinBusy(true)
        setJoinError('')
        setJoinNotice('')
        const operationId = newOperationId('seat.bind')
        const targetProjectId = projectId || data.project?.id || ''
        try {
          let revision = data.revision
          let staleRetries = 0
          while (true) {
            try {
              await request('/core/commands' + (targetProjectId ? '?projectId=' + encodeURIComponent(targetProjectId) : ''), {
                method: 'POST',
                body: JSON.stringify({
                  type: 'seat.bind',
                  operationId,
                  expectedRevision: revision,
                  payload: {
                    sessionId,
                    label,
                    roles: [role],
                    capacity: { maxRuns: 1 },
                  },
                }),
              }, { skipProject: true })
              break
            } catch (failed) {
              if (failed?.code === 'seat_conflict' || failed?.code === 'session_bound_elsewhere') {
                const fresh = await loadSessionWork(sessionId)
                setData(fresh)
                if (fresh.bound) {
                  setJoinNotice(failed?.code === 'session_bound_elsewhere' ? '此会话已加入其他项目。' : '此会话已加入项目。')
                  return
                }
                throw failed
              }
              if (failed?.code !== 'stale_revision' || staleRetries >= 2) throw failed
              staleRetries += 1
              const fresh = await loadSessionWork(sessionId, undefined, targetProjectId)
              setData(fresh)
              if (fresh.bound) {
                setJoinNotice('此会话已加入项目。')
                return
              }
              revision = fresh.revision
            }
          }
          const fresh = await loadSessionWork(sessionId)
          setData(fresh)
          if (fresh.bound) {
            setJoinNotice('已加入项目：当前会话已绑定席位「' + label + '」。')
          } else {
            setJoinError('加入后未能读取席位信息，请刷新重试。')
          }
        } catch (failed) {
          setJoinError(friendlyFailure(failed, '加入项目失败，请检查 DSH 连接后重试。'))
        } finally {
          setJoinBusy(false)
        }
      }

      function renderBound() {
        const seat = data.seat ?? {}
        const schedule = data.schedule ?? {}
        const items = Array.isArray(data.items) ? data.items : []
        const roles = Array.isArray(seat.roles) ? seat.roles : []
        const renderItem = item => {
          const state = workItemDisplayState(item)
          const run = item.run
          const runText = run
            ? (RUN_KIND[run.kind] ?? '运行') + ' #' + (run.attemptNo ?? '?') + ' · ' + (RUN_STATE[run.state]?.label ?? run.state)
            : '—'
          const report = item.latestReport
          const reportStatus = report?.status === 'blocked' ? '阻塞' : report?.status === 'done' ? '完成' : (report?.status ?? '')
          return h('li', { key: item.id, className: 'smn-session-item', 'data-work-item-id': item.id },
            h('div', { className: 'smn-session-item-head' },
              h('div', { className: 'smn-wb-item-titlewrap' },
                h('span', { className: 'smn-wb-dot tone-' + state.tone, 'aria-hidden': true }),
                h('h4', { className: 'smn-session-item-title' }, item.title)),
              h('span', { className: 'smn-session-item-state' }, state.label)),
            h('dl', { className: 'smn-session-facts' },
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '等待'),
                h('dd', null, waitingOnText(item) || '—')),
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '截止'),
                h('dd', null, item.deadline ? formatDateTime(item.deadline) : '—')),
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '当前 Run'),
                h('dd', null, runText))),
            report
              ? h('div', { className: 'smn-session-report' },
                  h('span', { className: 'smn-session-report-label' },
                    '最近汇报 · ' + reportStatus + (report.createdAt ? ' · ' + formatDateTime(report.createdAt) : '')),
                  h('p', { className: 'smn-session-report-summary' }, report.summary ?? ''))
              : null,
            h('div', { className: 'smn-session-item-actions' },
              h('button', {
                className: 'smn-btn quiet',
                type: 'button',
                onClick: () => openWorkbench(item.id),
              }, '在工作台查看')))
        }
        return h(React.Fragment, null,
          schedule.state === 'paused'
            ? h('div', { className: 'smn-session-pause', role: 'status' },
                '项目自动推进已暂停' + (schedule.pauseReason ? '：' + schedule.pauseReason : '。')
                + ' 仍可查看当前工作；恢复请在完整工作台操作。')
            : null,
          seat.quarantined
            ? h('div', { className: 'smn-session-pause', role: 'status' },
                '当前席位已隔离' + (seat.quarantineUntil ? '至 ' + formatDateTime(seat.quarantineUntil) : '')
                + '，隔离期间不会接收新工作。')
            : null,
          h('div', { className: 'smn-session-section' },
            h('div', { className: 'smn-session-section-head' },
              h('h3', { className: 'smn-session-section-title' }, '当前职责'),
              h('span', { className: 'smn-wb-panel-meta' }, '只读')),
            h('dl', { className: 'smn-session-facts' },
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '席位'),
                h('dd', null, seat.label ?? '—')),
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '角色'),
                h('dd', null, roles.length > 0 ? roleLabelsText(roles, ' / ') : '—')),
              h('div', { className: 'smn-session-fact' },
                h('dt', null, '并发'),
                h('dd', null, String(seat.capacity?.maxRuns ?? '—'))))),
          h('div', { className: 'smn-session-section' },
            h('div', { className: 'smn-session-section-head' },
              h('h3', { className: 'smn-session-section-title' }, '当前工作'),
              h('span', { className: 'smn-wb-panel-meta' }, items.length + ' 项')),
            items.length === 0
              ? h('div', { className: 'smn-wb-empty' }, '当前没有进行中的工作项。调度器分派后会显示在这里；已有工作项请在完整工作台中查看。')
              : h('ul', { className: 'smn-session-list' }, items.map(renderItem))))
      }

      function renderJoin() {
        const roles = Array.isArray(data.roles) ? data.roles : []
        const projectOptions = projects.length > 0
          ? projects
          : [{ id: data.project?.id ?? '', name: data.project?.name ?? '默认项目' }]
        const selectedRole = roles.find(role => role.id === roleId) ?? null
        const roleHint = selectedRole
          ? '能力：' + (selectedRole.capabilities?.length ? capabilityLabelsText(selectedRole.capabilities, ' · ') : '—')
          : '角色决定此会话可接收的工作。'
        const disabled = joinBusy || loading || roleId.length === 0 || seatName.trim().length === 0
        return h('div', { className: 'smn-session-join' },
          h('h3', { className: 'smn-session-join-title' }, '此会话尚未加入项目'),
          h('p', { className: 'smn-session-join-copy' },
            '加入后，这里只读显示当前席位与当前工作。审批、分派和对话仍在完整工作台与 DSH 原生界面进行。'),
          h('form', { className: 'smn-session-join-form', onSubmit: join },
            h('label', { className: 'smn-session-field' },
              h('span', { className: 'smn-session-field-label' }, '项目'),
              h('select', {
                className: 'smn-select',
                value: projectId || data.project?.id || '',
                disabled: joinBusy || loading,
                'aria-label': '加入项目',
                onChange: event => void selectProject(event.target.value),
              }, projectOptions.map(project => h('option', { key: project.id, value: project.id }, project.name)))),
            h('label', { className: 'smn-session-field' },
              h('span', { className: 'smn-session-field-label' }, '角色'),
              h('select', {
                className: 'smn-select',
                value: roleId,
                disabled: joinBusy || loading,
                'aria-label': '加入角色',
                onChange: event => setRoleId(event.target.value),
              },
              roles.length === 0 ? h('option', { value: '' }, '没有可用角色') : null,
              roles.map(role => h('option', { key: role.id, value: role.id }, roleLabel(role.id)))),
              h('p', { className: 'smn-session-field-hint' }, roleHint)),
            h('label', { className: 'smn-session-field' },
              h('span', { className: 'smn-session-field-label' }, '席位名称'),
              h('input', {
                className: 'smn-input',
                value: seatName,
                maxLength: 80,
                disabled: joinBusy || loading,
                placeholder: '例如：执行席位',
                'aria-label': '席位名称',
                onChange: event => setSeatName(event.target.value),
              })),
            h('div', { className: 'smn-session-join-actions' },
              h('button', {
                className: 'smn-btn primary',
                type: 'submit',
                disabled,
              }, joinBusy ? '加入中…' : '加入项目'),
              h('p', { className: 'smn-session-join-note' },
                '加入会绑定此会话；一个会话同一时刻只能属于一个项目，角色与容量之后可在完整工作台调整。'))))
      }

      const stateName = data ? (data.bound ? 'bound' : 'unbound') : error ? 'error' : 'loading'
      const projectName = data?.project?.name ?? '默认项目'
      const updatedText = lastUpdatedAt ? ' · 更新于 ' + formatClock(lastUpdatedAt) : ''
      const metaText = data
        ? (data.bound ? '只读查看当前会话的席位与工作' : '当前会话尚未加入项目') + ' · 自动刷新' + updatedText
        : (error ? '只读视图暂时不可用，请重试' : '正在读取当前会话的工作')
      return h('div', {
        className: 'smn-root smn-session',
        'data-session-state': stateName,
        'data-auto-refresh-ms': String(SESSION_WORK_REFRESH_MS),
        'data-last-updated': lastUpdatedAt ?? '',
      },
      h('style', null, CSS),
      h('section', { className: 'smn-session-card', 'aria-label': '会话工作视图' },
        h('div', { className: 'smn-session-head' },
          h('div', { className: 'smn-session-head-copy' },
            h('div', { className: 'smn-eyebrow' }, '会话矩阵 · ' + projectName),
            h('h2', { className: 'smn-session-title' }, '我的工作'),
            h('p', { className: 'smn-session-meta' }, metaText)),
          h('div', { className: 'smn-session-actions' },
            h('button', {
              className: 'smn-btn quiet',
              type: 'button',
              disabled: loading || joinBusy,
              onClick: () => void refresh(),
            }, loading ? '刷新中…' : '刷新'),
            h('button', {
              className: 'smn-btn',
              type: 'button',
              onClick: () => openWorkbench(),
            }, '打开完整工作台'))),
        error
          ? h('div', { className: 'smn-error smn-session-error', role: 'alert' },
              h('span', null, error),
              h('button', {
                className: 'smn-btn',
                type: 'button',
                disabled: loading || joinBusy,
                onClick: () => void refresh(),
              }, loading ? '重试中…' : '重试'))
          : null,
        joinNotice ? h('div', { className: 'smn-notice', role: 'status' }, joinNotice) : null,
        joinError ? h('div', { className: 'smn-error', role: 'alert' }, joinError) : null,
        loading && data === null && !error
          ? h('div', { className: 'smn-session-loading', role: 'status' }, '正在读取当前会话的工作…')
          : null,
        error && data === null
          ? h('div', { className: 'smn-session-loading' }, '读取失败时不会显示其他会话或项目的数据；请重试。')
          : null,
        data?.bound ? renderBound() : data ? renderJoin() : null))
    }

    const QUICK_CREATE_TRIGGER_CSS = `
      .smn-qc-trigger { display: inline-flex; align-items: center; gap: 5px; height: 28px; max-width: 100%; padding: 0 9px; border: 1px solid transparent; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 1; cursor: pointer; transition: background .12s ease, color .12s ease, border-color .12s ease; }
      .smn-qc-trigger:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color: var(--dsw-alias-label-primary); }
      .smn-qc-trigger[aria-expanded="true"] { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 9%, transparent); color: var(--dsw-alias-brand-primary); }
      .smn-qc-trigger:disabled { opacity: .45; cursor: default; }
      .smn-qc-trigger:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-qc-trigger svg { display: block; flex: none; }
      @media (max-width: 560px) {
        .smn-qc-trigger { padding: 0 7px; }
        .smn-qc-trigger-label { display: none; }
      }
    `

    const QUICK_CREATE_PANEL_CSS = `
      .smn-qc-dock { box-sizing: border-box; margin: 0 auto; width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px)); max-width: calc(var(--dsh-composer-card-max-width, 712px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px) - var(--dsh-composer-dock-inset, 8px)); display: flex; justify-content: center; padding: 0 0 6px; }
      .smn-qc-panel { position: relative; box-sizing: border-box; width: 100%; max-width: var(--dsh-composer-card-max-width, 680px); display: flex; flex-direction: column; overflow: hidden; border: 1px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 18%, transparent); border-radius: var(--dsw-radius-lg, 14px); background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent, 0 10px 30px -12px rgba(0, 0, 0, .4)); animation: smn-qc-in .16s ease-out; }
      .smn-qc-panel, .smn-qc-panel * { box-sizing: border-box; }
      @keyframes smn-qc-in { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
      @media (prefers-reduced-motion: reduce) { .smn-qc-panel { animation: none; } }
      .smn-qc-head { display: flex; align-items: flex-start; gap: 9px; padding: 12px 12px 8px; }
      .smn-qc-badge { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; margin-top: 1px; border-radius: var(--dsw-radius-sm, 8px); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); color: var(--dsw-alias-brand-primary); }
      .smn-qc-head-copy { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
      .smn-qc-title { font-size: 13px; font-weight: 600; line-height: 18px; }
      .smn-qc-subtitle { margin: 0; font-size: 11.5px; line-height: 16px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .smn-qc-icon { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; transition: background .12s ease, color .12s ease; }
      .smn-qc-icon:hover { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); color: var(--dsw-alias-label-primary); }
      .smn-qc-icon:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-qc-icon svg { display: block; }
      .smn-qc-form { margin: 0; }
      .smn-qc-body { display: flex; flex-direction: column; gap: 8px; padding: 0 12px 10px; }
      .smn-qc-grid { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(120px, .8fr); gap: 8px 10px; }
      .smn-qc-span { grid-column: 1 / -1; }
      .smn-qc-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .smn-qc-label { font-size: 11.5px; line-height: 1.35; color: var(--dsw-alias-label-secondary); }
      .smn-qc-input, .smn-qc-select, .smn-qc-textarea { width: 100%; min-height: 32px; padding: 6px 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px; line-height: 1.4; }
      .smn-qc-textarea { min-height: 44px; max-height: 120px; resize: vertical; }
      .smn-qc-input:focus, .smn-qc-select:focus, .smn-qc-textarea:focus { outline: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent); outline-offset: 1px; border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l2)); }
      .smn-qc-input::placeholder, .smn-qc-textarea::placeholder { color: var(--dsw-alias-label-secondary); opacity: .72; }
      .smn-qc-input:disabled, .smn-qc-select:disabled, .smn-qc-textarea:disabled { opacity: .55; cursor: default; }
      .smn-qc-hints { display: flex; flex-direction: column; gap: 6px; }
      .smn-qc-note { margin: 0; padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 30%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent); color: var(--dsw-alias-state-warn-primary); font-size: 11.5px; line-height: 1.5; }
      .smn-qc-note-error { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); color: var(--dsw-alias-state-error-primary); }
      .smn-qc-success { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin: 0; padding: 7px 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-success-primary) 32%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, transparent); color: var(--dsw-alias-state-success-primary); font-size: 11.5px; line-height: 1.5; }
      .smn-qc-link { padding: 0; border: 0; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-size: 11.5px; text-decoration: underline; text-underline-offset: 2px; cursor: pointer; }
      .smn-qc-link:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; border-radius: 4px; }
      .smn-qc-state-copy { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
      .smn-qc-actions { display: flex; align-items: center; flex: none; gap: 6px; }
      .smn-qc-btn { display: inline-flex; align-items: center; justify-content: center; height: 30px; padding: 0 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent); border-radius: 8px; background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 1.2; cursor: pointer; transition: background .12s ease, border-color .12s ease; }
      .smn-qc-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); }
      .smn-qc-btn:disabled { opacity: .45; cursor: default; }
      .smn-qc-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .smn-qc-btn.primary { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 58%, var(--dsw-alias-border-l2)); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-layer-1)); color: var(--dsw-alias-label-primary); }
      .smn-qc-foot { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent); }
      .smn-qc-foot-hint { flex: 1; min-width: 0; margin: 0; font-size: 11.5px; line-height: 18px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      @media (max-width: 560px) {
        .smn-qc-grid { grid-template-columns: 1fr; }
        .smn-qc-span { grid-column: auto; }
        .smn-qc-foot { flex-wrap: wrap; }
        .smn-qc-foot-hint { flex-basis: 100%; }
        .smn-qc-actions { margin-left: auto; }
      }
    `

    function SmnTaskPlusIcon({ size = 14 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 4, y: 4, width: 16, height: 16, rx: 4 }),
      h('path', { d: 'M12 8.5v7M8.5 12h7' }))
    }

    function SmnCloseIcon({ size = 14 } = {}) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
        'aria-hidden': true,
      }, h('path', { d: 'M6 6l12 12M18 6L6 18' }))
    }

    function SmnQuickCreateTrigger(props) {
      const { sessionId, useInput } = props
      const [state, store] = useSmnQuickCreate(sessionId)
      const draft = useInput(snapshot => snapshot.draft)
      useEffect(() => {
        void store.ensureBinding()
      }, [store])
      if (!state.bindingLoaded || !state.bound) return null
      return h(React.Fragment, null,
        h('style', null, QUICK_CREATE_TRIGGER_CSS),
        h('button', {
          className: 'smn-qc-trigger',
          type: 'button',
          'aria-expanded': state.open,
          'aria-label': '创建任务',
          title: '用当前输入创建会话矩阵任务',
          'data-smn-quick-create-trigger': true,
          onClick: () => store.toggle(typeof draft === 'string' ? draft : ''),
        },
        h(SmnTaskPlusIcon, { size: 14 }),
        h('span', { className: 'smn-qc-trigger-label' }, '创建任务')))
    }

    function SmnQuickCreatePanel(props) {
      const { sessionId, onOpenWorkbench } = props
      const [state, store] = useSmnQuickCreate(sessionId)
      const [objectiveId, setObjectiveId] = useState('')
      const [roleId, setRoleId] = useState('')
      const [title, setTitle] = useState('')
      const [brief, setBrief] = useState('')
      const [acceptance, setAcceptance] = useState('')
      const [formError, setFormError] = useState('')
      const [lastCreated, setLastCreated] = useState('')
      const titleRef = useRef(null)
      const acceptanceRef = useRef(null)

      useEffect(() => {
        if (!state.open) return
        setTitle(state.seed.title ?? '')
        setBrief(state.seed.brief ?? '')
        setAcceptance('')
        setFormError('')
        setLastCreated('')
      }, [state.open, state.seedKey])

      useEffect(() => {
        if (!state.open) return
        if (!state.objectives.some(objective => objective.id === objectiveId)) {
          setObjectiveId(state.objectives[0]?.id ?? '')
        }
        if (roleId.length > 0 && !state.roles.includes(roleId)) setRoleId('')
      }, [state.open, state.objectives, state.roles, objectiveId, roleId])

      useEffect(() => {
        if (!state.open || !state.bindingLoaded || !state.bound || !state.projectLoaded) return undefined
        const timer = setTimeout(() => {
          const currentTitle = titleRef.current?.value ?? ''
          if (currentTitle.trim().length === 0) titleRef.current?.focus()
          else acceptanceRef.current?.focus()
        }, 50)
        return () => clearTimeout(timer)
      }, [state.open, state.seedKey, state.bindingLoaded, state.bound, state.projectLoaded])

      if (!state.open) return null

      const busy = state.creating === true
      const objective = state.objectives.find(item => item.id === objectiveId) ?? null
      const itemRisks = ['medium']
      if (objective?.risk) itemRisks.push(objective.risk)
      const needsExecutionGate = itemRisks.some(risk => state.gates.executionRisks.includes(risk))
      const needsCompletionGate = itemRisks.some(risk => state.gates.completionRisks.includes(risk))
      const gateParts = []
      if (needsExecutionGate) gateParts.push('执行前')
      if (needsCompletionGate) gateParts.push('执行完成后')
      const hints = []
      if (state.schedule === 'paused') hints.push('项目自动推进当前已暂停；任务创建后会等待恢复自动推进。')
      if (gateParts.length > 0) hints.push('按当前门禁策略，新任务需要在' + gateParts.join('和') + '由你审批。')
      const canSubmit = !busy
        && objectiveId.length > 0
        && title.trim().length > 0
        && acceptance.trim().length > 0

      function openWorkbench(itemId) {
        store.close()
        if (typeof onOpenWorkbench === 'function') {
          onOpenWorkbench(state.projectId || null, objectiveId || null, itemId || null)
        }
      }

      async function submit(event) {
        event.preventDefault()
        if (busy) return
        const nextTitle = title.trim()
        const nextAcceptance = acceptance.trim()
        if (!objectiveId) {
          setFormError('请选择任务所属目标。')
          return
        }
        if (!nextTitle) {
          setFormError('请填写任务标题。')
          return
        }
        if (!nextAcceptance) {
          setFormError('请填写验收标准。')
          return
        }
        setFormError('')
        const result = await store.create({
          objectiveId,
          title: nextTitle,
          brief: brief.trim(),
          acceptance: nextAcceptance,
          requiredRole: roleId || null,
        })
        if (result.ok) {
          setLastCreated(result.workItemId ?? '')
          setTitle('')
          setBrief('')
          setAcceptance('')
        }
      }

      let content
      if (!state.bindingLoaded || state.bindingLoading) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-state-copy', role: 'status' }, '正在读取当前会话的项目绑定…'))
      } else if (state.bindingError) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-note smn-qc-note-error', role: 'alert' }, state.bindingError))
      } else if (!state.bound) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-state-copy' }, '当前会话尚未加入项目，无法创建任务。'),
          h('div', { className: 'smn-qc-actions' },
            h('button', {
              type: 'button', className: 'smn-qc-btn',
              onClick: () => { store.close(); if (typeof onOpenWorkbench === 'function') onOpenWorkbench(null, null, null) },
            }, '打开工作台')))
      } else if (!state.projectLoaded && state.projectLoading) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-state-copy', role: 'status' }, '正在读取项目目标与角色…'))
      } else if (!state.projectLoaded) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-note smn-qc-note-error', role: 'alert' }, state.projectError || '无法读取项目目标与角色。'),
          h('div', { className: 'smn-qc-actions' },
            h('button', { type: 'button', className: 'smn-qc-btn', onClick: () => { void store.loadProjectData() } }, '重试')))
      } else if (state.objectives.length === 0) {
        content = h('div', { className: 'smn-qc-body' },
          h('p', { className: 'smn-qc-state-copy' }, '当前项目还没有目标，请先创建目标，再回来创建任务。'),
          h('div', { className: 'smn-qc-actions' },
            h('button', { type: 'button', className: 'smn-qc-btn', onClick: () => openWorkbench(null) }, '打开目标页')))
      } else {
        content = h('form', { className: 'smn-qc-form', onSubmit: submit },
          h('div', { className: 'smn-qc-body' },
            state.projectError
              ? h('p', { className: 'smn-qc-note smn-qc-note-error', role: 'alert' }, state.projectError)
              : null,
            state.createNotice
              ? h('div', { className: 'smn-qc-success', role: 'status' },
                  h('span', null, state.createNotice),
                  h('button', { type: 'button', className: 'smn-qc-link', onClick: () => openWorkbench(lastCreated || null) }, '在目标页查看'))
              : null,
            hints.length > 0
              ? h('div', { className: 'smn-qc-hints' },
                  hints.map((text, index) => h('p', { key: String(index), className: 'smn-qc-note' }, text)))
              : null,
            h('div', { className: 'smn-qc-grid' },
              h('label', { className: 'smn-qc-field' },
                h('span', { className: 'smn-qc-label' }, '所属目标'),
                h('select', {
                  className: 'smn-qc-select', value: objectiveId, disabled: busy,
                  'aria-label': '任务所属目标',
                  onChange: event => setObjectiveId(event.target.value),
                }, state.objectives.map(item => h('option', { key: item.id, value: item.id }, item.title + (item.risk === 'high' ? ' · 高风险' : ''))))),
              h('label', { className: 'smn-qc-field' },
                h('span', { className: 'smn-qc-label' }, '执行角色（可选）'),
                h('select', {
                  className: 'smn-qc-select', value: roleId, disabled: busy,
                  'aria-label': '任务执行角色',
                  onChange: event => setRoleId(event.target.value),
                },
                h('option', { value: '' }, '不限角色'),
                state.roles.map(role => h('option', { key: role, value: role }, roleLabel(role))))),
              h('label', { className: 'smn-qc-field smn-qc-span' },
                h('span', { className: 'smn-qc-label' }, '任务标题'),
                h('input', {
                  ref: titleRef, className: 'smn-qc-input', value: title, maxLength: QUICK_CREATE_TITLE_MAX, disabled: busy,
                  placeholder: '例如：接入用户详情页编辑', 'aria-label': '任务标题',
                  onChange: event => setTitle(event.target.value),
                })),
              h('label', { className: 'smn-qc-field smn-qc-span' },
                h('span', { className: 'smn-qc-label' }, '验收标准'),
                h('input', {
                  ref: acceptanceRef, className: 'smn-qc-input', value: acceptance, maxLength: QUICK_CREATE_ACCEPTANCE_MAX, disabled: busy,
                  placeholder: '例如：页面可编辑并保存，回归通过', 'aria-label': '任务验收标准',
                  onChange: event => setAcceptance(event.target.value),
                })),
              h('label', { className: 'smn-qc-field smn-qc-span' },
                h('span', { className: 'smn-qc-label' }, '说明（可选）'),
                h('textarea', {
                  className: 'smn-qc-textarea', value: brief, rows: 2, maxLength: QUICK_CREATE_BRIEF_MAX, disabled: busy,
                  placeholder: '补充分工范围、上下文或注意事项', 'aria-label': '任务说明',
                  onChange: event => setBrief(event.target.value),
                }))),
            formError
              ? h('p', { className: 'smn-qc-note smn-qc-note-error', role: 'alert' }, formError)
              : state.createError
                ? h('p', { className: 'smn-qc-note smn-qc-note-error', role: 'alert' }, state.createError)
                : null),
          h('div', { className: 'smn-qc-foot' },
            h('p', { className: 'smn-qc-foot-hint' }, '不会发送或清空输入框；任务创建后按当前策略分派。'),
            h('div', { className: 'smn-qc-actions' },
              h('button', { type: 'button', className: 'smn-qc-btn', disabled: busy, onClick: () => store.close() }, '关闭'),
              h('button', {
                type: 'submit', className: 'smn-qc-btn primary', disabled: !canSubmit,
              }, busy ? '创建中…' : '创建任务'))))
      }

      return h('div', { className: 'smn-qc-dock' },
        h('style', null, QUICK_CREATE_PANEL_CSS),
        h('section', {
          className: 'smn-qc-panel',
          'data-smn-quick-create-panel': true,
          'aria-label': '创建任务',
        },
        h('div', { className: 'smn-qc-head' },
          h('span', { className: 'smn-qc-badge', 'aria-hidden': true }, h(SmnTaskPlusIcon, { size: 14 })),
          h('div', { className: 'smn-qc-head-copy' },
            h('div', { className: 'smn-qc-title' }, '创建任务'),
            h('p', { className: 'smn-qc-subtitle' },
              state.projectName
                ? '项目 ' + state.projectName + ' · 挂到所选目标'
                : '将会话输入整理为项目任务')),
          h('button', {
            type: 'button', className: 'smn-qc-icon', 'aria-label': '关闭创建任务面板', title: '关闭',
            onClick: () => store.close(),
          }, h(SmnCloseIcon))),
        content))
    }

    function apply(ctx) {
      const Page = () => h(MatrixNextPage)
      const SessionWork = props => h(SessionWorkView, {
        sessionId: props.sessionId,
        onOpenWorkbench: () => {
          if (typeof ctx.layout?.selectPanel === 'function') ctx.layout.selectPanel('session-matrix-next')
        },
      })
      const openQuickCreateTarget = (projectId, objectiveId, itemId) => {
        if (projectId) {
          activeProjectId = projectId
          try {
            window.localStorage?.setItem('smn-next-project', projectId)
          } catch {}
        }
        const params = new URLSearchParams()
        if (projectId) {
          params.set('tab', 'goals')
          params.set('project', projectId)
          if (objectiveId) params.set('objective', objectiveId)
          if (itemId) params.set('item', itemId)
        } else {
          params.set('tab', 'workbench')
        }
        try {
          window.location.hash = DEEP_LINK_PREFIX + params.toString()
        } catch {}
        if (typeof ctx.layout?.selectPanel === 'function') ctx.layout.selectPanel('session-matrix-next')
      }
      const QuickCreatePanel = props => h(SmnQuickCreatePanel, {
        ...props,
        onOpenWorkbench: openQuickCreateTarget,
      })
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'session-matrix-next' }, Page))
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist', id: 'session-matrix-next', order: 25, label: () => '会话矩阵 Next',
      }, Icon))
      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view', id: 'session-matrix-work', order: 20, label: () => '工作',
      }, SessionWork))
      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left', id: 'session-matrix-create-task', order: 8,
      }, SmnQuickCreateTrigger))
      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock', id: 'session-matrix-create-task-panel', order: 6,
      }, QuickCreatePanel))
    }

    return { inject: ['slots', 'layout'], apply }
  },
})
