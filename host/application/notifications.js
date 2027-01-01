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

function cleanText(value, max) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}

function timeoutSignal(ms) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('notification timeout')), ms)
  timer.unref?.()
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

export function readNotificationConfig(env = process.env) {
  const url = typeof env?.SMN_NOTIFY_WEBHOOK_URL === 'string' ? env.SMN_NOTIFY_WEBHOOK_URL.trim() : ''
  const timeoutRaw = Number(env?.SMN_NOTIFY_TIMEOUT_MS ?? DEFAULT_NOTIFICATION_TIMEOUT_MS)
  const queueRaw = Number(env?.SMN_NOTIFY_MAX_QUEUE ?? DEFAULT_NOTIFICATION_MAX_QUEUE)
  return {
    url,
    timeoutMs: Number.isSafeInteger(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : DEFAULT_NOTIFICATION_TIMEOUT_MS,
    maxQueue: Number.isSafeInteger(queueRaw) && queueRaw > 0 ? queueRaw : DEFAULT_NOTIFICATION_MAX_QUEUE,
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
 * Optional best-effort notification channel. Disabled by default; when a
 * webhook URL is configured, exception openings are delivered as minimal JSON
 * summaries without blocking command commits. The inbox remains the source of
 * truth and failures never change project state.
 */
export class NotificationDispatcher {
  constructor({
    url = null,
    fetchImpl = null,
    timeoutMs = DEFAULT_NOTIFICATION_TIMEOUT_MS,
    maxQueue = DEFAULT_NOTIFICATION_MAX_QUEUE,
    structuredLogger = null,
    clock = () => new Date().toISOString(),
  } = {}) {
    this.url = typeof url === 'string' && url.trim().length > 0 ? url.trim() : null
    this.fetchImpl = fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
    this.timeoutMs = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_NOTIFICATION_TIMEOUT_MS
    this.maxQueue = Number.isSafeInteger(maxQueue) && maxQueue > 0 ? maxQueue : DEFAULT_NOTIFICATION_MAX_QUEUE
    this.structuredLogger = structuredLogger
    this.clock = clock
    this.queue = []
    this.draining = null
    this.closed = false
    this.state = {
      queued: 0,
      delivered: 0,
      failed: 0,
      dropped: 0,
      lastAttemptAt: null,
      lastError: null,
    }
  }

  get enabled() {
    return this.url !== null && this.fetchImpl !== null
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
    this.queue.push(payload)
    this.state.queued += 1
    this.structuredLogger?.info?.('notifications', 'notification.queued', this.context(payload))
    this.schedule()
    return true
  }

  context(payload) {
    return {
      projectId: payload?.projectId ?? null,
      workItemId: payload?.workItemId ?? null,
      runId: payload?.runId ?? null,
      exceptionId: payload?.exceptionId ?? null,
      correlationId: payload?.exceptionId ?? null,
      kind: payload?.kind ?? null,
      sourceEvent: payload?.event ?? null,
    }
  }

  schedule() {
    if (this.draining !== null) return
    this.draining = Promise.resolve()
      .then(() => this.drain())
      .catch(() => {})
      .finally(() => {
        this.draining = null
        if (this.queue.length > 0 && !this.closed) this.schedule()
      })
  }

  async drain() {
    while (!this.closed && this.queue.length > 0) {
      const payload = this.queue.shift()
      await this.deliver(payload)
    }
  }

  async deliver(payload) {
    const at = this.clock()
    this.state.lastAttemptAt = at
    const timeout = timeoutSignal(this.timeoutMs)
    try {
      if (typeof this.fetchImpl !== 'function') throw new Error('fetch unavailable')
      const response = await this.fetchImpl(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: timeout.signal,
      })
      if (response === null || typeof response !== 'object' || !response.ok) {
        throw new Error('webhook status ' + (response?.status ?? 'unknown'))
      }
      this.state.delivered += 1
      this.state.lastError = null
      this.structuredLogger?.info?.('notifications', 'notification.sent', {
        ...this.context(payload),
        status: response.status ?? 200,
      })
      return true
    } catch (error) {
      const detail = describeError(error)
      this.state.failed += 1
      this.state.lastError = detail.reason
      this.structuredLogger?.warn?.('notifications', 'notification.failed', {
        ...this.context(payload),
        ...detail,
      })
      return false
    } finally {
      timeout.clear()
    }
  }

  async flush() {
    if (this.draining !== null) await this.draining
    while (this.draining !== null) await this.draining
  }

  close() {
    this.closed = true
    this.queue.length = 0
  }

  stats() {
    return {
      enabled: this.enabled,
      configured: this.url !== null,
      channel: this.url !== null ? 'webhook' : null,
      pending: this.queue.length,
      ...this.state,
    }
  }
}
