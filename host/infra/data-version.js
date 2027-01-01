/**
 * Data-format versions for everything the plugin persists.
 *
 * - AGGREGATE_SCHEMA_VERSION describes the per-project aggregate record kept
 *   under `project/<projectId>` in the core storage table. Version 1 was the
 *   pre-retention envelope, version 2 added retention/base fields and version 3
 *   records the explicit event schema version.
 * - EVENT_SCHEMA_VERSION describes the event envelope written by the domain.
 *   Events without the field are older than the explicit envelope and mean
 *   version 1.
 * - LEGACY_STATE_SCHEMA_VERSION describes the original goal/task state stored
 *   by `dsh_session_matrix_next/state/current`.
 */
export const AGGREGATE_SCHEMA_VERSION = 3
export const LEGACY_AGGREGATE_SCHEMA_VERSION = 1
export const SUPPORTED_AGGREGATE_SCHEMA_VERSIONS = Object.freeze([1, 2, 3])
export const EVENT_SCHEMA_VERSION = 1
export const LEGACY_STATE_SCHEMA_VERSION = 1

export const AGGREGATE_MIGRATIONS = Object.freeze([
  Object.freeze({
    from: 1,
    to: 2,
    step: 'aggregate.v1-to-v2',
    summary: '补齐保留策略与基线字段（baseSeq/baseSnapshotHash/retentionSummary/readModel）。',
  }),
  Object.freeze({
    from: 2,
    to: 3,
    step: 'aggregate.v2-to-v3',
    summary: '记录显式事件 schema 版本（eventSchemaVersion=1），读取时保持缺失字段的旧事件兼容。',
  }),
])

export function migrationSteps(fromVersion, toVersion = AGGREGATE_SCHEMA_VERSION) {
  return AGGREGATE_MIGRATIONS
    .filter(item => item.from >= fromVersion && item.to <= toVersion)
    .map(item => ({ from: item.from, to: item.to, step: item.step, summary: item.summary }))
}
