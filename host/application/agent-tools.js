import { PLAN_LIMITS, REPORT_CHECK_STATUSES, REPORT_LIMITS, REVIEW_LIMITS } from '../domain/model.js'

function jsonOutput(value) {
  return [{ type: 'text', text: JSON.stringify(value) }]
}

function requireAgentSessionId(exec) {
  const sessionId = exec?.agent?.id
  if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
    throw new Error('会话矩阵工具需要在已绑定席位的 Agent 会话中调用。')
  }
  return sessionId
}

export function createMatrixWorkTool(core) {
  return {
    name: 'matrix_work',
    host: 'independent',
    description:
      'Read, claim and report Session Matrix work for the bound seat of this session. '
      + 'The seat identity comes from this session; projectId and seatId are not accepted. '
      + 'action=list returns runs assigned to this seat, including report/verdict status, and in claim assignment mode the ready items this seat may claim. '
      + 'action=claim with workItemId claims an eligible ready item in claim assignment mode, creating an execution run and a lease that is released if the claim never starts. '
      + 'action=read with runId returns the full structured work order (including dependencies, reportHistory and reviewHistory), work item, run, current report or verdict, and the latest execution report. '
      + 'action=report with runId submits the structured result for an execute run: for status=done, summary, artifacts[] (at least one { path, description? } relative to the project root) and checks[] (at least one { name, status: pass|fail|skipped, detail? }) are required; for status=blocked, summary and blockedReason are required. '
      + 'A submitted execute run is settled automatically; a done report starts an independent review run when a review seat is available. '
      + 'A duplicate report for the same run returns the original receipt. '
      + 'Review runs are read here and reported with matrix_review.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'claim', 'read', 'report'],
          description: 'Operation: list work, claim available work, read one work order, or report a result.',
        },
        workItemId: {
          type: 'string',
          description: 'Ready work item to claim. Required for action=claim; only in claim assignment mode.',
        },
        runId: {
          type: 'string',
          description: 'Target execute run id. Required for read and report.',
        },
        status: {
          type: 'string',
          enum: ['done', 'blocked'],
          description: 'Report status for report. done requires artifacts and checks; blocked requires blockedReason.',
        },
        summary: {
          type: 'string',
          description: 'Required report summary, at most ' + REPORT_LIMITS.maxSummaryLength + ' characters.',
        },
        artifacts: {
          type: 'array',
          description:
            'Evidence references for report. done requires at least one relative project path; paths must stay inside the project root. Maximum '
            + REPORT_LIMITS.maxArtifacts + ' entries.',
          items: {
            type: 'object',
            properties: {
              path: {
                type: 'string',
                description: 'Relative path inside the project directory, at most ' + REPORT_LIMITS.maxArtifactPathLength + ' characters.',
              },
              description: {
                type: 'string',
                description: 'Optional note about the artifact, at most ' + REPORT_LIMITS.maxArtifactDescriptionLength + ' characters.',
              },
            },
            required: ['path'],
            additionalProperties: false,
          },
        },
        checks: {
          type: 'array',
          description:
            'Checks performed for report. done requires at least one check; names must be unique. Maximum '
            + REPORT_LIMITS.maxChecks + ' entries.',
          items: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Check name, at most ' + REPORT_LIMITS.maxCheckNameLength + ' characters.',
              },
              status: {
                type: 'string',
                enum: [...REPORT_CHECK_STATUSES],
                description: 'pass, fail or skipped.',
              },
              detail: {
                type: 'string',
                description: 'Optional detail, at most ' + REPORT_LIMITS.maxCheckDetailLength + ' characters.',
              },
            },
            required: ['name', 'status'],
            additionalProperties: false,
          },
        },
        blockedReason: {
          type: 'string',
          description: 'Required for status=blocked; explains what input or condition is missing.',
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => jsonOutput(value),
    },
    async execute(args, exec) {
      const sessionId = requireAgentSessionId(exec)
      const action = args?.action
      if (action === 'list') {
        return {
          ok: true,
          action,
          ...(await core.agentWorkList(sessionId)),
        }
      }
      if (action === 'claim') {
        return {
          ok: true,
          action,
          ...(await core.agentWorkClaim(sessionId, args.workItemId)),
        }
      }
      if (action === 'read') {
        return {
          ok: true,
          action,
          ...(await core.agentWorkRead(sessionId, args.runId)),
        }
      }
      if (action === 'report') {
        return {
          ok: true,
          action,
          ...(await core.agentWorkReport(sessionId, {
            runId: args.runId,
            status: args.status,
            summary: args.summary,
            artifacts: args.artifacts,
            checks: args.checks,
            blockedReason: args.blockedReason,
          })),
        }
      }
      throw new Error('未知 matrix_work action：' + String(action))
    },
  }
}

export function createMatrixReviewTool(core) {
  return {
    name: 'matrix_review',
    host: 'independent',
    description:
      'Submit an independent review verdict for a review run assigned to the bound seat of this session. '
      + 'The seat identity comes from this session; projectId and seatId are not accepted. '
      + 'Use matrix_work action=list/read with runId to inspect your review run, the report being reviewed and prior review findings. '
      + 'runId and verdict (pass or fail) are required; findings are concise issue strings used for rework, and severity is an optional label. '
      + 'When the review work order lists reviewRequired constraints, include constraintFindings[] with one entry per constraint; missing required coverage is rejected. '
      + 'A duplicate verdict for the same review run returns the original receipt. '
      + 'Non-review runs and runs assigned to another seat are rejected.',
    parameters: {
      type: 'object',
      properties: {
        runId: {
          type: 'string',
          description: 'Review run id assigned to this seat.',
        },
        verdict: {
          type: 'string',
          enum: ['pass', 'fail'],
          description: 'Independent review verdict.',
        },
        findings: {
          type: 'array',
          description:
            'Concise review findings, especially the issues that require rework. Each finding is a non-empty string; maximum '
            + REVIEW_LIMITS.maxFindings + ' entries.',
          items: {
            type: 'string',
            description: 'One finding, at most ' + REVIEW_LIMITS.maxFindingLength + ' characters.',
          },
        },
        severity: {
          type: 'string',
          description:
            'Optional severity label for the verdict (for example low, medium, high), at most '
            + REVIEW_LIMITS.maxSeverityLength + ' characters.',
        },
        constraintFindings: {
          type: 'array',
          description:
            'Required per-constraint review findings when the work order has reviewRequired constraints. '
            + 'Each entry needs constraintId, status pass/fail and a non-empty finding.',
          items: {
            type: 'object',
            properties: {
              constraintId: { type: 'string', description: 'Constraint id from the work order or constraint snapshot.' },
              status: { type: 'string', enum: ['pass', 'fail'], description: 'pass when the constraint is satisfied, fail otherwise.' },
              finding: { type: 'string', description: 'Concise finding for this constraint.' },
            },
            required: ['constraintId', 'status', 'finding'],
            additionalProperties: false,
          },
        },
      },
      required: ['runId', 'verdict'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => jsonOutput(value),
    },
    async execute(args, exec) {
      const sessionId = requireAgentSessionId(exec)
      const input = {
        runId: args.runId,
        verdict: args.verdict,
        findings: args.findings,
        severity: args.severity,
      }
      if (args.constraintFindings !== undefined) input.constraintFindings = args.constraintFindings
      return {
        ok: true,
        ...(await core.agentReview(sessionId, input)),
      }
    },
  }
}

export function createMatrixPlanTool(core) {
  return {
    name: 'matrix_plan',
    host: 'independent',
    description:
      'Submit a plan for the plan run assigned to the bound coordinator seat. '
      + 'The seat identity comes from this session; projectId and seatId are not accepted. '
      + 'Use matrix_work action=list/read with the plan runId to inspect the objective, role catalog, plan limits and revision state. '
      + 'planRunId, objectiveId and items[] are required. Each item needs a unique key, title and at least one acceptance criterion; '
      + 'brief, requiredRole, requiredCapabilities, phase, taskType, paths, actions, dependencies and risk are optional. Dependencies reference keys in this plan or existing work item ids. '
      + 'The host validates the DAG, roles, capabilities, item count and acceptance criteria. '
      + 'An invalid plan returns issues; fix and resubmit, but the number of revisions is limited. '
      + 'Accepted plans create work items and let the normal dispatch/review flow continue. A duplicate submission returns the original plan receipt.',
    parameters: {
      type: 'object',
      properties: {
        planRunId: {
          type: 'string',
          description: 'Plan run id from the delivered plan work order.',
        },
        objectiveId: {
          type: 'string',
          description: 'Objective id from the delivered plan work order.',
        },
        items: {
          type: 'array',
          description: 'Planned work items, at most ' + PLAN_LIMITS.maxItems + ' entries.',
          items: {
            type: 'object',
            properties: {
              key: {
                type: 'string',
                description: 'Unique plan key used by dependencies, at most ' + PLAN_LIMITS.maxKeyLength + ' characters.',
              },
              title: {
                type: 'string',
                description: 'Work item title, at most ' + PLAN_LIMITS.maxTitleLength + ' characters.',
              },
              brief: {
                type: 'string',
                description: 'Optional work item brief, at most ' + PLAN_LIMITS.maxBriefLength + ' characters.',
              },
              acceptanceCriteria: {
                type: 'array',
                description: 'At least one non-empty acceptance criterion; at most ' + PLAN_LIMITS.maxAcceptanceCriteria + ' entries.',
                items: { type: 'string' },
              },
              requiredRole: {
                type: 'string',
                description: 'Optional role id from the project role catalog.',
              },
              requiredCapabilities: {
                type: 'array',
                description: 'Optional capabilities from the project role catalog; at most ' + PLAN_LIMITS.maxRequiredCapabilities + ' entries.',
                items: { type: 'string' },
              },
              taskType: {
                type: 'string',
                description: 'Optional task type used by constraint scope matching, at most ' + PLAN_LIMITS.maxTaskTypeLength + ' characters. When omitted the host infers a deterministic type from the title and brief.',
              },
              paths: {
                type: 'array',
                description: 'Optional project-relative paths this work item touches, used by constraint path scope; at most ' + PLAN_LIMITS.maxPaths + ' entries.',
                items: { type: 'string' },
              },
              actions: {
                type: 'array',
                description: 'Optional action names this work item performs, used by constraint action scope; at most ' + PLAN_LIMITS.maxActions + ' entries.',
                items: { type: 'string' },
              },
              phase: {
                type: 'string',
                description: 'Optional explicit phase used by perPhase session rotation, at most ' + PLAN_LIMITS.maxPhaseLength + ' characters.',
              },
              dependencies: {
                type: 'array',
                description: 'Optional dependency keys or existing work item ids; at most ' + PLAN_LIMITS.maxDependencies + ' entries.',
                items: { type: 'string' },
              },
              risk: {
                type: 'string',
                enum: ['low', 'medium', 'high'],
                description: 'Optional risk level; defaults to medium.',
              },
            },
            required: ['key', 'title', 'acceptanceCriteria'],
            additionalProperties: false,
          },
        },
      },
      required: ['planRunId', 'objectiveId', 'items'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => jsonOutput(value),
    },
    async execute(args, exec) {
      const sessionId = requireAgentSessionId(exec)
      return await core.agentPlanSubmit(sessionId, {
        planRunId: args?.planRunId,
        objectiveId: args?.objectiveId,
        items: args?.items,
      })
    },
  }
}

export class SeatToolManager {
  constructor({ ctx, core, logger = null }) {
    if (ctx === null || typeof ctx !== 'object') throw new TypeError('SeatToolManager 需要插件上下文。')
    if (core === null || typeof core !== 'object') throw new TypeError('SeatToolManager 需要 CoreService。')
    if (typeof ctx.on !== 'function') throw new TypeError('SeatToolManager 需要 ctx.on。')
    this.ctx = ctx
    this.core = core
    this.logger = logger
    this.started = false
    this.installed = new Map()
    this.offCreated = null
    this.offDisposed = null
    this.offSeatChange = null
  }

  async start() {
    if (this.started) return
    this.started = true
    this.offCreated = this.ctx.on('agent/created', payload => {
      const agent = payload?.agent
      if (!agent || typeof agent.id !== 'string') return
      try {
        this.ensureAgent(agent)
      } catch (error) {
        this.logger?.warn?.('session-matrix-next: tool install on agent create failed', error)
      }
    })
    this.offDisposed = this.ctx.on('agent/disposed', payload => {
      const id = payload?.agent?.id
      if (typeof id === 'string') this.uninstall(id)
    })
    this.offSeatChange = this.core.onSeatChange(() => this.refresh())
    this.refresh()
  }

  async stop() {
    this.started = false
    this.offCreated?.()
    this.offDisposed?.()
    this.offSeatChange?.()
    this.offCreated = null
    this.offDisposed = null
    this.offSeatChange = null
    for (const id of [...this.installed.keys()]) this.uninstall(id)
  }

  refresh() {
    if (!this.started) return
    const service = this.ctx.get?.('agents')
    if (service === undefined || service === null || typeof service.list !== 'function') {
      return
    }
    const agents = service.list() ?? []
    const liveIds = new Set(agents.map(agent => agent.id))
    for (const id of [...this.installed.keys()]) {
      if (!liveIds.has(id)) this.uninstall(id)
    }
    for (const agent of agents) {
      try {
        this.ensureAgent(agent)
      } catch (error) {
        this.logger?.warn?.('session-matrix-next: tool refresh failed', error)
      }
    }
  }

  ensureAgent(agent) {
    if (!this.started || !agent || typeof agent.id !== 'string') return
    const seat = this.core.boundSeatForSession(agent.id)
    if (seat === null) {
      this.uninstall(agent.id)
      return
    }
    const existing = this.installed.get(agent.id)
    if (existing !== undefined) {
      existing.seatId = seat.id
      return
    }
    const tools = agent.ctx?.tools
    if (tools === undefined || typeof tools.register !== 'function') {
      this.logger?.warn?.('session-matrix-next: agent context has no tools registry', { agentId: agent.id })
      return
    }
    const disposers = []
    try {
      disposers.push(tools.register(createMatrixWorkTool(this.core)))
      disposers.push(tools.register(createMatrixReviewTool(this.core)))
      disposers.push(tools.register(createMatrixPlanTool(this.core)))
      if (typeof tools.guard === 'function') {
        disposers.push(tools.guard(execution => this.core.toolGuardDenial(agent.id, execution)))
      }
      this.installed.set(agent.id, { seatId: seat.id, disposers })
    } catch (error) {
      for (const dispose of disposers) {
        try { dispose?.() } catch {}
      }
      this.logger?.warn?.('session-matrix-next: matrix tools registration failed', error)
    }
  }

  uninstall(agentId) {
    const entry = this.installed.get(agentId)
    if (entry === undefined) return
    for (const dispose of entry.disposers) {
      try { dispose?.() } catch {}
    }
    this.installed.delete(agentId)
  }
}
