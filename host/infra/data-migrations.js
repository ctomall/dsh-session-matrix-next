import { createHash } from 'node:crypto'
import { AGGREGATE_SCHEMA_VERSION, migrationSteps } from './data-version.js'
import { stableStringify } from './retention.js'

export const MIGRATION_RECORD_FORMAT = 'smn-data-migration/1'
export const MIGRATION_BACKUP_FORMAT = 'smn-migration-backup/1'

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function migrationRecordKey(projectId) {
  return 'data-migration/' + projectId
}

export function migrationBackupKey(projectId) {
  return 'data-migration-backup/' + projectId
}

export function valueDigest(value) {
  return 'sha256:' + createHash('sha256').update(stableStringify(value)).digest('hex')
}

/**
 * A pre-migration backup keeps the exact raw aggregate record as it existed
 * before the first write of the migration, so restoring it needs no replay of
 * the old plugin's code.
 */
export function createMigrationBackup(raw, {
  projectId,
  fromVersion,
  toVersion = AGGREGATE_SCHEMA_VERSION,
  at,
  pluginVersion = null,
} = {}) {
  const cloned = structuredClone(raw)
  const text = stableStringify(cloned)
  return {
    format: MIGRATION_BACKUP_FORMAT,
    projectId,
    fromVersion,
    toVersion,
    at,
    pluginVersion,
    digest: 'sha256:' + createHash('sha256').update(text).digest('hex'),
    bytes: Buffer.byteLength(text, 'utf8'),
    raw: cloned,
  }
}

export function createMigrationRecord({
  projectId,
  fromVersion,
  toVersion = AGGREGATE_SCHEMA_VERSION,
  fromCommitSeq,
  fromLastSeq,
  toCommitSeq,
  toLastSeq,
  startedAt,
  pluginVersion = null,
  backup,
  outboxDigest = null,
  timersDigest = null,
}) {
  return {
    format: MIGRATION_RECORD_FORMAT,
    projectId,
    status: 'in_progress',
    fromVersion,
    toVersion,
    steps: migrationSteps(fromVersion, toVersion),
    startedAt,
    completedAt: null,
    pluginVersion,
    backup: {
      key: backup.key,
      digest: backup.digest,
      bytes: backup.bytes,
    },
    fromCommitSeq,
    fromLastSeq,
    toCommitSeq,
    toLastSeq,
    outboxDigest,
    timersDigest,
  }
}

export async function readMigrationRecord(storage, projectId) {
  const value = await storage.read(migrationRecordKey(projectId))
  if (!isPlainObject(value) || value.format !== MIGRATION_RECORD_FORMAT) return null
  return value
}

export async function writeMigrationRecord(storage, projectId, record) {
  await storage.write(migrationRecordKey(projectId), structuredClone(record))
}

// Background/audit events that may trail the migration without changing the
// project's business state. They are safe to drop by restoring the pre-migration
// backup: timer reconciliation has no domain effect and budget sampling only
// records token usage. Any other commit requires a DSH_HOME backup restore.
export const SAFE_POST_MIGRATION_EVENT_TYPES = Object.freeze(['timer.reconciled', 'budget.sampled'])

/**
 * In-plugin rollback is only safe while the aggregate is still effectively the
 * migrated state. Startup timer reconciliation and budget sampling are the
 * audit/background events allowed after migration; any other commit means the
 * owner must restore a DSH_HOME backup instead.
 */
export function rollbackAvailability(aggregate, record) {
  if (!isPlainObject(record)) return { available: false, reason: 'no_migration_record' }
  if (record.status === 'rolled_back') return { available: false, reason: 'already_rolled_back' }
  if (record.status !== 'complete') return { available: false, reason: 'migration_not_complete' }
  if (!isPlainObject(record.backup) || typeof record.backup.key !== 'string') return { available: false, reason: 'no_backup' }
  if (!Number.isSafeInteger(record.toCommitSeq) || !Number.isSafeInteger(record.toLastSeq)) {
    return { available: false, reason: 'incomplete_migration_record' }
  }
  const commitDelta = aggregate.commitSeq - record.toCommitSeq
  const baseSeq = Number.isSafeInteger(aggregate.baseSeq) ? aggregate.baseSeq : 0
  const compactedPrefix = baseSeq > record.toLastSeq
  const trailing = Array.isArray(aggregate.events)
    ? aggregate.events.filter(event => Number.isSafeInteger(event?.seq) && event.seq > record.toLastSeq)
    : []
  // Startup timer reconciliation and budget sampling are audit/background
  // events allowed after migration. Any other commit, or compaction that
  // hides the trailing events, makes the in-plugin rollback unsafe.
  const onlySafeTrailing = commitDelta > 0
    && !compactedPrefix
    && trailing.length === commitDelta
    && trailing.every(event => SAFE_POST_MIGRATION_EVENT_TYPES.includes(event?.type))
  if ((aggregate.commitSeq !== record.toCommitSeq || aggregate.lastSeq !== record.toLastSeq) && !onlySafeTrailing) {
    return {
      available: false,
      reason: 'new_commits_after_migration',
      currentCommitSeq: aggregate.commitSeq,
      currentLastSeq: aggregate.lastSeq,
      migratedCommitSeq: record.toCommitSeq,
      migratedLastSeq: record.toLastSeq,
    }
  }
  if (compactedPrefix) {
    return { available: false, reason: 'events_compacted_after_migration' }
  }
  if (typeof record.outboxDigest === 'string' && record.outboxDigest !== valueDigest(aggregate.outbox ?? [])) {
    return { available: false, reason: 'outbox_changed_after_migration' }
  }
  if (typeof record.timersDigest === 'string' && record.timersDigest !== valueDigest(aggregate.timers ?? [])) {
    return { available: false, reason: 'timers_changed_after_migration' }
  }
  return { available: true, reason: null, fromVersion: record.fromVersion, toVersion: record.toVersion }
}

export function summarizeMigrationRecord(record) {
  if (!isPlainObject(record)) return null
  return {
    status: record.status ?? null,
    fromVersion: record.fromVersion ?? null,
    toVersion: record.toVersion ?? null,
    steps: Array.isArray(record.steps) ? record.steps : [],
    startedAt: record.startedAt ?? null,
    completedAt: record.completedAt ?? null,
    pluginVersion: record.pluginVersion ?? null,
    backup: isPlainObject(record.backup)
      ? { digest: record.backup.digest ?? null, bytes: record.backup.bytes ?? null }
      : null,
    fromCommitSeq: record.fromCommitSeq ?? null,
    fromLastSeq: record.fromLastSeq ?? null,
    toCommitSeq: record.toCommitSeq ?? null,
    toLastSeq: record.toLastSeq ?? null,
    rolledBackAt: record.rolledBackAt ?? null,
    rollbackReason: record.rollbackReason ?? null,
  }
}
