import { describeError } from '../infra/structured-log.js'

function assert(condition, message) {
  if (!condition) throw new TypeError(message)
}

function compareTimers(left, right) {
  const leftDue = String(left.dueAt ?? '')
  const rightDue = String(right.dueAt ?? '')
  if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1
  if (left.id === right.id) return 0
  return left.id < right.id ? -1 : 1
}

function timeoutSignal(ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('timeout')), ms)
  timer.unref?.()
  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  }
}

function errorCode(error) {
  return typeof error?.code === 'string' ? error.code : ''
}

function isSessionNotFound(error) {
  const code = errorCode(error)
  return code === 'session/not-found' || code === 'session/not_found' || code === 'session_not_found'
}

function isIdleSessionState(state) {
  if (state === null || typeof state !== 'object') return false
  if (state.running === true) return false
  const pendingInput = state.pendingInput
  if (Array.isArray(pendingInput)) {
    if (pendingInput.length > 0) return false
  } else if (pendingInput !== undefined && pendingInput !== null) {
    return false
  }
  const queue = state.queue
  if (Array.isArray(queue)) {
    if (queue.length > 0) return false
  } else if (queue !== undefined && queue !== null) {
    return false
  }
  return true
}

/**
 * Persistent deadline scheduler. Timers live in the project aggregate; this
 * manager restores them on start, fires each due timer once through the Actor
 * (idempotent by timerId), and reconciles missing timers or inbox records.
 */
export class TimerManager {
  constructor({
    core,
    sessions,
    clock = () => new Date().toISOString(),
    intervalMs = 500,
    promptTimeoutMs = 15_000,
    maxPerTick = 20,
    logger = null,
    structuredLogger = null,
  } = {}) {
    assert(core !== null && typeof core === 'object', 'TimerManager 需要 core。')
    assert(typeof core.bootstrap === 'function', 'core 缺少 bootstrap。')
    assert(typeof core.submitTimer === 'function', 'core 缺少 submitTimer。')
    assert(sessions !== null && typeof sessions === 'object', 'TimerManager 需要 sessions。')
    assert(typeof sessions.state === 'function', 'sessions 缺少 state。')
    assert(typeof sessions.promptText === 'function', 'sessions 缺少 promptText。')
    assert(typeof sessions.findPromptReceipt === 'function', 'sessions 缺少 findPromptReceipt。')
    assert(typeof clock === 'function', 'clock 必须是函数。')
    assert(Number.isSafeInteger(intervalMs) && intervalMs > 0, 'intervalMs 必须是正整数。')
    assert(Number.isSafeInteger(promptTimeoutMs) && promptTimeoutMs > 0, 'promptTimeoutMs 必须是正整数。')
    assert(Number.isSafeInteger(maxPerTick) && maxPerTick > 0, 'maxPerTick 必须是正整数。')
    this.core = core
    this.sessions = sessions
    this.clock = clock
    this.intervalMs = intervalMs
    this.promptTimeoutMs = promptTimeoutMs
    this.maxPerTick = maxPerTick
    this.logger = logger
    this.structuredLogger = structuredLogger
    this.running = false
    this.ticking = false
    this.timer = null
    this.currentTick = null
    this.lastError = null
    this.reconciled = false
    this.loadedRevision = -1
    this.heap = []
  }

  log(level, message, error) {
    if (this.structuredLogger) {
      const detail = describeError(error)
      this.structuredLogger.emit(level, 'timer', 'worker.log', {
        projectId: this.core?.projectId ?? null,
        ...detail,
        reason: message,
      })
      return
    }
    const logger = this.logger
    if (logger === null || logger === undefined) return
    const fn = typeof logger[level] === 'function' ? logger[level] : logger.warn
    if (typeof fn === 'function') fn.call(logger, '[session-matrix-next] timer: ' + message, error)
  }

  start() {
    if (this.timer !== null) return
    this.running = true
    this.timer = setInterval(() => {
      if (this.running) void this.tick()
    }, this.intervalMs)
    this.timer.unref?.()
    void this.tick()
  }

  async stop() {
    this.running = false
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    const current = this.currentTick
    if (current !== null) await current.catch(() => {})
  }

  tick() {
    if (this.ticking) return Promise.resolve(0)
    this.ticking = true
    const promise = this.process().finally(() => {
      this.ticking = false
      if (this.currentTick === promise) this.currentTick = null
    })
    this.currentTick = promise
    return promise
  }

  async process() {
    let processed = 0
    this.lastError = null
    try {
      if (typeof this.core.isReadOnly === 'function' && this.core.isReadOnly()) return processed
      if (!this.reconciled) {
        await this.reconcile()
        this.reconciled = true
        this.loadedRevision = -1
      }
      for (let index = 0; index < this.maxPerTick; index += 1) {
        const progressed = await this.processOne()
        if (!progressed) break
        processed += 1
      }
    } catch (error) {
      this.lastError = error
      this.loadedRevision = -1
      this.log('error', 'timer tick failed', error)
    }
    return processed
  }

  async reconcile() {
    const aggregate = await this.core.bootstrap()
    await this.core.submitTimer({
      type: 'timer.reconcile',
      operationId: 'timer-reconcile:' + String(aggregate.revision ?? aggregate.commitSeq ?? 0),
      payload: {},
    })
  }

  refreshTimers(aggregate) {
    const revision = Number.isSafeInteger(aggregate?.revision) ? aggregate.revision : 0
    if (this.loadedRevision === revision) return
    this.heap = []
    for (const timer of aggregate.timers ?? []) {
      if (timer.firedAt !== null && timer.firedAt !== undefined) continue
      this.heapPush(timer)
    }
    this.loadedRevision = revision
  }

  heapPush(timer) {
    const heap = this.heap
    heap.push(timer)
    let index = heap.length - 1
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)
      if (compareTimers(heap[parent], heap[index]) <= 0) break
      const current = heap[parent]
      heap[parent] = heap[index]
      heap[index] = current
      index = parent
    }
  }

  heapPop() {
    const heap = this.heap
    if (heap.length === 0) return null
    const first = heap[0]
    const last = heap.pop()
    if (heap.length > 0) {
      heap[0] = last
      let index = 0
      for (;;) {
        const left = index * 2 + 1
        const right = left + 1
        let smallest = index
        if (left < heap.length && compareTimers(heap[left], heap[smallest]) < 0) smallest = left
        if (right < heap.length && compareTimers(heap[right], heap[smallest]) < 0) smallest = right
        if (smallest === index) break
        const current = heap[index]
        heap[index] = heap[smallest]
        heap[smallest] = current
        index = smallest
      }
    }
    return first
  }

  async processOne() {
    const aggregate = await this.core.bootstrap()
    this.refreshTimers(aggregate)
    const timer = this.heap[0] ?? null
    if (timer === null) return false
    const now = this.clock()
    const nowMs = Date.parse(now)
    const dueMs = Date.parse(timer.dueAt)
    if (!Number.isFinite(dueMs) || dueMs > nowMs) return false
    this.heapPop()
    await this.fireTimer(timer, aggregate)
    this.loadedRevision = -1
    return true
  }

  async submitTimerFire(timer, sessionIdle, nudged = false) {
    const result = await this.core.submitTimer({
      type: 'timer.fire',
      operationId: 'timer-fire:' + timer.id,
      payload: {
        timerId: timer.id,
        kind: timer.kind,
        refId: timer.refId,
        sessionIdle: sessionIdle === true,
        ...(nudged === true ? { nudged: true } : {}),
        ...(timer.kind === 'seat.recover' ? { untilAt: timer.dueAt } : {}),
      },
    })
    const isRunTimer = timer.kind === 'run.retry'
      || timer.kind === 'run.sla'
      || timer.kind === 'review.sla'
      || timer.kind === 'run.sla.escalation'
      || timer.kind === 'review.sla.escalation'
      || timer.kind === 'claim.expire'
    const nowMs = Date.parse(this.clock())
    const dueMs = Date.parse(timer.dueAt)
    this.structuredLogger?.info?.('timer', 'timer.fired', {
      projectId: this.core?.projectId ?? null,
      timerId: timer.id,
      kind: timer.kind,
      runId: isRunTimer ? timer.refId : null,
      correlationId: timer.id,
      reason: sessionIdle === true ? 'idle' : timer.kind,
      overdueMs: Number.isFinite(nowMs) && Number.isFinite(dueMs) ? Math.max(0, nowMs - dueMs) : null,
    })
    return result
  }

  async fireTimer(timer, aggregate) {
    const snapshot = aggregate.snapshot
    if (timer.kind === 'claim.expire') {
      const run = snapshot.runs?.[timer.refId]
      if (run === undefined || run.kind !== 'execute') {
        await this.submitTimerFire(timer, false)
        return
      }
      const item = snapshot.workItems?.[run.workItemId]
      const waiting = item?.waitingOn
      const activeClaim = item !== undefined
        && item.state === 'assigned'
        && waiting?.kind === 'run'
        && waiting.refId === run.id
      if (
        !activeClaim
        || run.reportIdempotencyKey !== undefined
        || !['queued', 'dispatching', 'delivered'].includes(run.state)
      ) {
        await this.submitTimerFire(timer, false)
        return
      }
      if (run.state === 'queued' || run.state === 'dispatching') {
        await this.submitTimerFire(timer, true)
        return
      }
      let state = null
      let stateError = null
      try {
        const timeout = timeoutSignal(this.promptTimeoutMs)
        try {
          state = await this.sessions.state(run.sessionId, { signal: timeout.signal })
        } finally {
          timeout.clear()
        }
      } catch (error) {
        stateError = error
        this.log('warn', '读取领取会话状态失败：' + timer.id, error)
      }
      const idle = stateError === null
        ? isIdleSessionState(state)
        : isSessionNotFound(stateError)
      await this.submitTimerFire(timer, idle)
      return
    }
    if (timer.kind === 'run.retry') {
      await this.submitTimerFire(timer, false)
      return
    }
    const slaTimer = timer.kind === 'run.sla' || timer.kind === 'review.sla'
    const escalationTimer = timer.kind === 'run.sla.escalation' || timer.kind === 'review.sla.escalation'
    if (!slaTimer && !escalationTimer) {
      await this.submitTimerFire(timer, false)
      return
    }
    const run = snapshot.runs?.[timer.refId]
    if (run === undefined) {
      await this.submitTimerFire(timer, false)
      return
    }
    const expectedKind = timer.kind === 'run.sla' || timer.kind === 'run.sla.escalation'
      ? 'execute'
      : 'review'
    if (run.kind !== expectedKind) {
      await this.submitTimerFire(timer, false)
      return
    }
    if (run.state !== 'delivered' && run.state !== 'active') {
      await this.submitTimerFire(timer, false)
      return
    }
    if (run.reportIdempotencyKey !== undefined) {
      await this.submitTimerFire(timer, false)
      return
    }
    const item = snapshot.workItems?.[run.workItemId]
    const waiting = item?.waitingOn
    const activeWaiting = run.kind === 'execute'
      ? (item?.state === 'assigned' || item?.state === 'running')
        && waiting?.kind === 'run'
        && waiting.refId === run.id
      : item?.state === 'review'
        && waiting?.kind === 'review'
        && waiting.refId === run.id
    if (!activeWaiting) {
      await this.submitTimerFire(timer, false)
      return
    }

    let state = null
    let stateError = null
    try {
      const timeout = timeoutSignal(this.promptTimeoutMs)
      try {
        state = await this.sessions.state(run.sessionId, { signal: timeout.signal })
      } finally {
        timeout.clear()
      }
    } catch (error) {
      stateError = error
      this.log('warn', '读取会话状态失败：' + timer.id, error)
    }
    const idle = stateError === null
      ? isIdleSessionState(state)
      : isSessionNotFound(stateError)
    if (idle) {
      await this.submitTimerFire(timer, true)
      return
    }

    if (escalationTimer) {
      // The second check never interrupts an active or waiting session. The
      // reducer records the SLA escalation and the Actor opens an owner inbox
      // exception; no prompt is re-delivered.
      await this.submitTimerFire(timer, false)
      return
    }

    let nudged = false
    if (stateError === null) {
      await this.nudge(timer, snapshot, run)
      nudged = true
    }
    await this.submitTimerFire(timer, false, nudged)
  }

  async nudge(timer, snapshot, run) {
    const item = snapshot.workItems?.[run.workItemId]
    const title = typeof item?.title === 'string' && item.title ? item.title : run.workItemId
    const requestId = 'smn-nudge:' + timer.id
    let receipt = null
    const receiptTimeout = timeoutSignal(this.promptTimeoutMs)
    try {
      receipt = await this.sessions.findPromptReceipt({
        sessionId: run.sessionId,
        requestId,
        signal: receiptTimeout.signal,
      })
    } catch (error) {
      this.log('warn', '核对催办回执失败：' + timer.id, error)
    } finally {
      receiptTimeout.clear()
    }
    if (receipt !== null) return
    const action = run.kind === 'review'
      ? '继续处理评审工作单，完成后使用 matrix_review 提交 pass 或 fail 结论。'
      : '继续处理工作单，完成后使用 matrix_work action=report 提交结构化汇报；如被阻塞请提交 status=blocked。'
    const text = '[Session Matrix 催办] 工作项「' + title + '」的运行 ' + run.id + ' 尚未收到'
      + (run.kind === 'review' ? '评审结论' : '汇报') + '。请' + action
      + ' 会话正在运行或等待审批时，引擎不会打断或判失败。'
    const promptTimeout = timeoutSignal(this.promptTimeoutMs)
    try {
      await this.sessions.promptText({
        sessionId: run.sessionId,
        text,
        mode: 'queue',
        requestId,
        signal: promptTimeout.signal,
      })
      this.structuredLogger?.info?.('timer', 'timer.nudged', {
        projectId: this.core?.projectId ?? null,
        timerId: timer.id,
        kind: timer.kind,
        runId: run.id,
        workItemId: run.workItemId ?? null,
        attempt: run.attemptNo ?? null,
        correlationId: timer.id,
        reason: 'active_session',
      })
    } catch (error) {
      this.log('warn', '发送催办失败：' + timer.id, error)
    } finally {
      promptTimeout.clear()
    }
  }
}
