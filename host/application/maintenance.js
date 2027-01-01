const RUN_DELIVER_KIND = 'run.deliver'
const ACCEPTED_RUN_STATES = new Set(['delivered', 'active', 'reported', 'settled'])
const FAILED_RUN_STATES = new Set(['failed', 'cancelled'])
const ACTIVE_DISPATCH_STATES = new Set(['queued', 'dispatching'])

function runFailureMessage(run) {
  if (typeof run?.error?.message === 'string' && run.error.message.length > 0) return run.error.message
  if (typeof run?.cancellationReason === 'string' && run.cancellationReason.length > 0) return run.cancellationReason
  return 'run_terminal'
}

/**
 * Plan a bounded reconciliation of run.deliver Outbox effects from the current
 * aggregate. It never prompts a session and never changes the event log; it
 * only settles effects whose run is already terminal or whose in-flight lease
 * expired so the durable worker can retry with the same idempotency key.
 */
export function planDeliveryReconciliation(aggregate, now) {
  const snapshot = aggregate?.snapshot ?? {}
  const effects = Array.isArray(aggregate?.outbox) ? aggregate.outbox : []
  const nowMs = Date.parse(now)
  const updates = []
  const counts = { checked: 0, done: 0, failed: 0, requeued: 0, untouched: 0 }
  for (const effect of effects) {
    if (effect?.kind !== RUN_DELIVER_KIND) continue
    counts.checked += 1
    if (effect.state !== 'pending' && effect.state !== 'inflight') {
      counts.untouched += 1
      continue
    }
    const runId = effect.payload?.runId
    const run = typeof runId === 'string' ? snapshot.runs?.[runId] : undefined
    if (run === undefined || run.kind !== effect.payload?.kind) {
      updates.push({ id: effect.id, state: 'failed', leaseUntil: null, lastError: 'run_missing' })
      counts.failed += 1
      continue
    }
    const workItem = snapshot.workItems?.[run.workItemId]
    if (workItem === undefined) {
      updates.push({ id: effect.id, state: 'failed', leaseUntil: null, lastError: 'work_item_missing' })
      counts.failed += 1
      continue
    }
    if (FAILED_RUN_STATES.has(run.state)) {
      updates.push({ id: effect.id, state: 'failed', leaseUntil: null, lastError: runFailureMessage(run) })
      counts.failed += 1
      continue
    }
    if (ACCEPTED_RUN_STATES.has(run.state)) {
      updates.push({ id: effect.id, state: 'done', leaseUntil: null, lastError: null })
      counts.done += 1
      continue
    }
    if (effect.state === 'inflight' && ACTIVE_DISPATCH_STATES.has(run.state)) {
      const leaseUntil = Date.parse(effect.leaseUntil)
      const expired = !Number.isFinite(leaseUntil) || leaseUntil <= nowMs
      if (expired) {
        updates.push({ id: effect.id, state: 'pending', nextAttemptAt: now, leaseUntil: null })
        counts.requeued += 1
        continue
      }
    }
    counts.untouched += 1
  }
  return {
    effectUpdates: updates,
    summary: { reconciled: true, at: now, updated: updates.length, ...counts },
  }
}
