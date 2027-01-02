import { describeError } from '../infra/structured-log.js'

export const NOTIFICATION_LABELS = Object.freeze({
  gate: '人工门禁',
  blocked: '执行阻塞',
  retry_exhausted: '重试耗尽',
  not_retryable: '运行不可重试',
  review_cycles_exhausted: '评审轮次耗尽',
  review_run_failed: '评审未完成',
  run_cancelled: '运行已取消',
  gate_rejected: '门禁被拒绝',
  dependency_cancelled: '依赖已取消',
  budget: '预算超限',
  input: '等待输入',
  sla_escalated: 'SLA 升级',
})

export const DEFAULT_NOTIFICATION_TIMEOUT_MS = 2000
export const DEFAULT_NOTIFICATION_MAX_QUEUE = 50
export const DEFAULT_NOTIFICATION_MAX_ATTEMPTS = 3
export const DEFAULT_NOTIFICATION_RETRY_BASE_MS = 1000
export const DEFAULT_NOTIFICATION_RETRY_MAX_MS = 30_000

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function positiveInteger(value, fallback) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : fallback
}

function timeoutSignal(ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('notification timeout')), ms)
  timer.unref?.()
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

function abortPromise(signal) {
  return new Promise((_resolve, reject) => {
    if (signal === null || signal === undefined) return
    if (signal.aborted) {
      reject(new Error('notification timeout'))
      return
    }
    signal.addEventListener('abort', () => reject(new Error('notification timeout')), { once: true })
  })
}

export function readNotificationConfig(env = process.env) {
  const url = typeof env?.SMN_NOTIFY_WEBHOOK_URL === 'string' ? env.SMN_NOTIFY_WEBHOOK_URL.trim() : ''
  const imChat = typeof env?.SMN_NOTIFY_IM_CHAT === 'string' ? env.SMN_NOTIFY_IM_CHAT.trim() : ''
  return {
    url,
    imChat,
    timeoutMs: positiveInteger(env?.SMN_NOTIFY_TIMEOUT_MS, DEFAULT_NOTIFICATION_TIMEOUT_MS),
    maxQueue: positiveInteger(env?.SMN_NOTIFY_MAX_QUEUE, DEFAULT_NOTIFICATION_MAX_QUEUE),
    maxAttempts: positiveInteger(env?.SMN_NOTIFY_MAX_ATTEMPTS, DEFAULT_NOTIFICATION_MAX_ATTEMPTS),
    retryBaseMs: positiveInteger(env?.SMN_NOTIFY_RETRY_BASE_MS, DEFAULT_NOTIFICATION_RETRY_BASE_MS),
    retryMaxMs: positiveInteger(env?.SMN_NOTIFY_RETRY_MAX_MS, DEFAULT_NOTIFICATION_RETRY_MAX_MS),
  }
}

export function buildExceptionNotification(aggregate, event) {
  const payload = event?.payload ?? {}
  const kind = typeof payload.kind === 'string' ? payload.kind : 'exception'
  const item = payload.workItemId ? aggregate?.snapshot?.workItems?.[payload.workItemId] : null
  const label = NOTIFICATION_LABELS[kind] ?? kind
  const title = cleanText(item?.title, 80)
  const reason = cleanText(payload.reason, 160)
  const summary = '[会话矩阵] ' + label + (title ? '：' + title : '') + (reason ? ' · ' + reason : '')
  return {
    source: 'dsh-session-matrix-next',
    type: 'exception',
    event: 'exception.opened',
    projectId: aggregate?.projectId ?? null,
    projectName: cleanText(aggregate?.snapshot?.project?.name, 80) || null,
    workItemId: payload.workItemId ?? null,
    workItemTitle: title || null,
    runId: payload.runId ?? null,
    exceptionId: payload.id ?? null,
    kind,
    reason: reason || null,
    revision: Number.isSafeInteger(aggregate?.commitSeq) ? aggregate.commitSeq : null,
    summary,
    text: summary,
  }
}

/**
 * Shared retry queue for notification channels. A failing transport is retried
 * with capped exponential backoff up to `maxAttempts`; other queued
 * notifications continue independently, and the queue remains bounded.
 */
class NotificationQueue {
  constructor({
    channel,
    configured = false,
    active = false,
    timeoutMs = DEFAULT_NOTIFICATION_TIMEOUT_MS,
    maxQueue = DEFAULT_NOTIFICATION_MAX_QUEUE,
    maxAttempts = DEFAULT_NOTIFICATION_MAX_ATTEMPTS,
    retryBaseMs = DEFAULT_NOTIFICATION_RETRY_BASE_MS,
    retryMaxMs = DEFAULT_NOTIFICATION_RETRY_MAX_MS,
    structuredLogger = null,
    clock = () => new Date().toISOString(),
    now = () => Date.now(),
  } = {}) {
    this.channel = channel
    this.transportConfigured = configured
    this.transportActive = active
    this.timeoutMs = positiveInteger(timeoutMs, DEFAULT_NOTIFICATION_TIMEOUT_MS)
    this.maxQueue = positiveInteger(maxQueue, DEFAULT_NOTIFICATION_MAX_QUEUE)
    this.maxAttempts = positiveInteger(maxAttempts, DEFAULT_NOTIFICATION_MAX_ATTEMPTS)
    this.retryBaseMs = positiveInteger(retryBaseMs, DEFAULT_NOTIFICATION_RETRY_BASE_MS)
    this.retryMaxMs = positiveInteger(retryMaxMs, DEFAULT_NOTIFICATION_RETRY_MAX_MS)
    this.structuredLogger = structuredLogger
    this.clock = clock
    this.now = typeof now === 'function' ? now : () => Date.now()
    this.queue = []
    this.timer = null
    this.draining = null
    this.closed = false
    this.waiters = []
    this.state = {
      queued: 0,
      delivered: 0,
      failed: 0,
      dropped: 0,
      retried: 0,
      exhausted: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastRetryAt: null,
      lastError: null,
    }
  }

  get enabled() {
    return this.transportConfigured && this.transportActive
  }

  get configured() {
    return this.transportConfigured
  }

  context(payload, extra = {}) {
    return {
      channel: this.channel,
      projectId: payload?.projectId ?? null,
      workItemId: payload?.workItemId ?? null,
      runId: payload?.runId ?? null,
      exceptionId: payload?.exceptionId ?? null,
      correlationId: payload?.exceptionId ?? null,
      kind: payload?.kind ?? null,
      sourceEvent: payload?.event ?? null,
      ...extra,
    }
  }

  notify(payload) {
    if (this.closed || !this.enabled) return false
    if (this.queue.length >= this.maxQueue) {
      this.state.dropped += 1
      this.structuredLogger?.warn?.('notifications', 'notification.dropped', {
        ...this.context(payload),
        reason: 'queue_full',
        maxQueue: this.maxQueue,
      })
      return false
    }
    this.queue.push({ payload, attempts: 0, nextAttemptAt: 0 })
    this.state.queued += 1
    this.structuredLogger?.info?.('notifications', 'notification.queued', this.context(payload))
    this.schedule()
    return true
  }

  schedule() {
    if (this.closed) return
    if (this.draining !== null) return
    if (this.queue.length === 0) {
      this.checkIdle()
      return
    }
    const nowMs = this.now()
    const head = this.queue[0]
    const delay = Math.max(0, Number(head.nextAttemptAt) - nowMs)
    if (delay > 0) {
      if (this.timer === null) {
        this.timer = setTimeout(() => {
          this.timer = null
          this.schedule()
        }, delay)
        this.timer.unref?.()
      }
      return
    }
    this.draining = Promise.resolve()
      .then(() => this.drain())
      .catch(() => {})
      .finally(() => {
        this.draining = null
        if (this.closed) {
          this.checkIdle()
          return
        }
        this.schedule()
        this.checkIdle()
      })
  }

  async drain() {
    while (!this.closed && this.queue.length > 0) {
      const head = this.queue[0]
      if (Number(head.nextAttemptAt) > this.now()) break
      this.queue.shift()
      const outcome = await this.deliver(head)
      if (outcome.ok) continue
      const retryable = outcome.retryable !== false
      if (retryable && head.attempts < this.maxAttempts && !this.closed) {
        const delay = Math.min(this.retryMaxMs, this.retryBaseMs * (2 ** Math.max(0, head.attempts - 1)))
        head.nextAttemptAt = this.now() + delay
        this.state.retried += 1
        this.state.lastRetryAt = this.clock()
        this.queue.push(head)
        this.structuredLogger?.info?.('notifications', 'notification.retry_scheduled', {
          ...this.context(head.payload),
          attempt: head.attempts,
          maxAttempts: this.maxAttempts,
          retryInMs: delay,
        })
      } else {
        this.state.exhausted += 1
        this.structuredLogger?.warn?.('notifications', 'notification.exhausted', {
          ...this.context(head.payload),
          attempts: head.attempts,
          maxAttempts: this.maxAttempts,
          retryable,
          ...detailFromOutcome(outcome),
        })
      }
    }
  }

  async deliver(job) {
    const at = this.clock()
    job.attempts += 1
    this.state.lastAttemptAt = at
    const timeout = timeoutSignal(this.timeoutMs)
    try {
      const result = await this.send(job, timeout.signal)
      this.state.delivered += 1
      this.state.lastSuccessAt = at
      this.state.lastError = null
      this.structuredLogger?.info?.('notifications', 'notification.sent', {
        ...this.context(job.payload),
        attempt: job.attempts,
        status: result?.status ?? 200,
      })
      return { ok: true }
    } catch (error) {
      const detail = describeError(error)
      const retryable = error?.retryable !== false
      const status = Number.isSafeInteger(error?.status) ? error.status : null
      this.state.failed += 1
      this.state.lastError = detail.reason
      this.structuredLogger?.warn?.('notifications', 'notification.failed', {
        ...this.context(job.payload),
        attempt: job.attempts,
        maxAttempts: this.maxAttempts,
        willRetry: retryable && job.attempts < this.maxAttempts,
        status,
        ...detail,
      })
      return { ok: false, retryable, status, code: detail.code, reason: detail.reason }
    } finally {
      timeout.clear()
    }
  }

  checkIdle() {
    if (this.queue.length > 0 || this.draining !== null || this.timer !== null) return
    const waiters = this.waiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  async flush() {
    while (!this.closed) {
      if (this.queue.length === 0 && this.draining === null && this.timer === null) return
      this.schedule()
      await new Promise(resolve => this.waiters.push(resolve))
    }
  }

  close() {
    this.closed = true
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.queue.length = 0
    const waiters = this.waiters.splice(0)
    for (const resolve of waiters) resolve()
  }

  restoreStats(saved) {
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return
    for (const field of ['queued', 'delivered', 'failed', 'dropped', 'retried', 'exhausted']) {
      if (Number.isSafeInteger(saved[field]) && saved[field] >= 0) this.state[field] += saved[field]
    }
    if (typeof saved.lastAttemptAt === 'string') this.state.lastAttemptAt = saved.lastAttemptAt
    if (typeof saved.lastSuccessAt === 'string') this.state.lastSuccessAt = saved.lastSuccessAt
    if (typeof saved.lastRetryAt === 'string') this.state.lastRetryAt = saved.lastRetryAt
    if (typeof saved.lastError === 'string') this.state.lastError = saved.lastError
  }

  stats() {
    return {
      enabled: this.enabled,
      configured: this.transportConfigured,
      available: this.transportActive,
      channel: this.channel,
      pending: this.queue.length,
      maxAttempts: this.maxAttempts,
      retryBaseMs: this.retryBaseMs,
      retryMaxMs: this.retryMaxMs,
      ...this.state,
    }
  }
}

function detailFromOutcome(outcome) {
  if (outcome === null || typeof outcome !== 'object') return {}
  const detail = {}
  if (typeof outcome.code === 'string') detail.code = outcome.code
  if (typeof outcome.reason === 'string') detail.reason = outcome.reason
  if (Number.isSafeInteger(outcome.status)) detail.status = outcome.status
  return detail
}

export class NotificationDispatcher extends NotificationQueue {
  constructor({
    url = null,
    fetchImpl = null,
    timeoutMs,
    maxQueue,
    maxAttempts,
    retryBaseMs,
    retryMaxMs,
    structuredLogger = null,
    clock = () => new Date().toISOString(),
    now = () => Date.now(),
  } = {}) {
    const normalizedUrl = typeof url === 'string' && url.trim().length > 0 ? url.trim() : null
    const impl = fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    super({
      channel: 'webhook',
      configured: normalizedUrl !== null,
      active: normalizedUrl !== null && typeof impl === 'function',
      timeoutMs,
      maxQueue,
      maxAttempts,
      retryBaseMs,
      retryMaxMs,
      structuredLogger,
      clock,
      now,
    })
    this.url = normalizedUrl
    this.fetchImpl = impl
  }

  async send(job, signal) {
    if (typeof this.fetchImpl !== 'function') {
      const error = new Error('fetch unavailable')
      error.retryable = false
      throw error
    }
    const response = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(job.payload),
      signal,
    })
    if (response === null || typeof response !== 'object' || !response.ok) {
      const status = typeof response?.status === 'number' && Number.isSafeInteger(response.status) ? response.status : null
      const error = new Error('webhook status ' + (status ?? 'unknown'))
      error.status = status
      error.retryable = status === null || status === 408 || status === 429 || status >= 500
      throw error
    }
    return { status: response.status ?? 200 }
  }
}

export class ImNotificationDispatcher extends NotificationQueue {
  constructor({
    im = null,
    resolveIm = null,
    chat = null,
    timeoutMs,
    maxQueue,
    maxAttempts,
    retryBaseMs,
    retryMaxMs,
    structuredLogger = null,
    clock = () => new Date().toISOString(),
    now = () => Date.now(),
  } = {}) {
    const normalizedChat = typeof chat === 'string' && chat.trim().length > 0 ? chat.trim() : null
    const resolver = typeof resolveIm === 'function' ? resolveIm : null
    const canSend = (im !== null && typeof im === 'object' && typeof im.sendMarkdown === 'function') || resolver !== null
    super({
      channel: 'im',
      configured: normalizedChat !== null,
      active: normalizedChat !== null && canSend,
      timeoutMs,
      maxQueue,
      maxAttempts,
      retryBaseMs,
      retryMaxMs,
      structuredLogger,
      clock,
      now,
    })
    this.im = im
    this.resolveIm = resolver
    this.chat = normalizedChat
  }

  async send(job, signal) {
    const payload = job.payload ?? {}
    const text = typeof payload.summary === 'string' && payload.summary.length > 0
      ? payload.summary
      : (typeof payload.text === 'string' ? payload.text : '[会话矩阵] 新的异常需要处理')
    const operationId = 'smn-notify:' + String(payload.exceptionId ?? payload.event ?? 'exception')
    try {
      let service = this.im
      if (this.resolveIm !== null) {
        try { service = this.resolveIm() } catch { service = null }
      }
      if (service === null || typeof service !== 'object' || typeof service.sendMarkdown !== 'function') {
        const error = new Error('im service unavailable')
        error.retryable = true
        error.code = 'im_unavailable'
        throw error
      }
      const result = await Promise.race([
        service.sendMarkdown(this.chat, text, { operationId }),
        abortPromise(signal),
      ])
      const status = result?.status ?? 'unknown'
      if (status === 'confirmed') return { status }
      const error = new Error('im status ' + status)
      error.retryable = true
      error.code = 'im_' + String(status)
      throw error
    } catch (error) {
      if (error?.name === 'AbortError' || /timeout/.test(String(error?.message ?? ''))) throw error
      throw error
    }
  }
}

/**
 * Fans one exception opening out to every configured channel. Each channel has
 * its own bounded queue and retry schedule; a full or failing channel never
 * blocks another or the committed flow.
 */
export class NotificationRouter {
  constructor({ dispatchers = [] } = {}) {
    this.dispatchers = Array.isArray(dispatchers)
      ? dispatchers.filter(item => item !== null && typeof item === 'object' && typeof item.notify === 'function')
      : []
  }

  get enabled() {
    return this.dispatchers.some(item => item.stats?.().enabled === true)
  }

  notify(payload) {
    let accepted = false
    for (const dispatcher of this.dispatchers) {
      try {
        if (dispatcher.notify(payload) === true) accepted = true
      } catch {}
    }
    return accepted
  }

  async flush() {
    await Promise.all(this.dispatchers.map(item => item.flush?.().catch(() => {}) ?? Promise.resolve()))
  }

  close() {
    for (const dispatcher of this.dispatchers) {
      try { dispatcher.close?.() } catch {}
    }
  }

  restoreStats(saved) {
    if (saved === null || typeof saved !== 'object' || Array.isArray(saved)) return
    const channels = Array.isArray(saved.channels) ? saved.channels : []
    for (const dispatcher of this.dispatchers) {
      const stats = typeof dispatcher.stats === 'function' ? dispatcher.stats() : null
      const channel = stats?.channel ?? null
      const matched = channels.find(entry => entry?.channel === channel)
      if (matched !== undefined) {
        dispatcher.restoreStats?.(matched)
      } else if (channels.length === 0 && this.dispatchers.length === 1) {
        dispatcher.restoreStats?.(saved)
      }
    }
  }

  stats() {
    const channels = this.dispatchers.map(item => item.stats?.() ?? null).filter(item => item !== null)
    const totals = {
      pending: 0,
      queued: 0,
      delivered: 0,
      failed: 0,
      dropped: 0,
      retried: 0,
      exhausted: 0,
    }
    let lastAttemptAt = null
    let lastError = null
    let lastErrorAt = null
    for (const channel of channels) {
      for (const field of Object.keys(totals)) {
        totals[field] += Number.isSafeInteger(channel[field]) && channel[field] > 0 ? channel[field] : 0
      }
      if (typeof channel.lastAttemptAt === 'string' && (lastAttemptAt === null || channel.lastAttemptAt > lastAttemptAt)) {
        lastAttemptAt = channel.lastAttemptAt
      }
      if (typeof channel.lastError === 'string' && channel.lastError.length > 0) {
        if (lastErrorAt === null || (typeof channel.lastAttemptAt === 'string' && channel.lastAttemptAt >= lastErrorAt)) {
          lastErrorAt = channel.lastAttemptAt ?? ''
          lastError = channel.lastError
        }
      }
    }
    const configured = channels.some(channel => channel.configured === true)
    const enabled = channels.some(channel => channel.enabled === true)
    const activeChannels = channels.filter(channel => channel.configured === true || channel.enabled === true)
    return {
      enabled,
      configured,
      channel: activeChannels.length === 0 ? null : activeChannels.map(channel => channel.channel).join('+'),
      ...totals,
      lastAttemptAt,
      lastError,
      channels,
    }
  }
}
