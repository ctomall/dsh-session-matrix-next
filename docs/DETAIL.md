# Session Matrix Next

Session Matrix Next is the next-generation goal and task plugin for DeepSeek Harness. The first release intentionally focuses on two things:

1. **Goal and task setup.** Create goals, add tasks beneath them, and cycle each task through `待开始` → `进行中` → `已完成`.
2. **GitHub updates inside DSH.** Check the GitHub release manifest and, when a newer commit is published, start a one-click update through DSH's `pluginManager`.

## What this release does not include yet

- Coordinating independent member sessions
- Automatic dispatch, work orders, review runs, and gates
- Task trees, dependencies, and parallel execution
- Persona and role management

Those are planned after the install/update path and the goal/task data model are proven.

## Data

Goals and tasks are stored in the plugin's own DSH storage domain as one JSON aggregate. The plugin does not write to project directories or alter DSH session logs.

## Update source

`latest.json` is published as a GitHub Release asset by `.github/workflows/release.yml`. The plugin reads:

`https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json`

The manifest contains the package name, version, and exact commit. The DSH Host calls `pluginManager.updateBundle` with a Git spec pinned to that full commit. DSH controls removal, replacement, and rollback; the plugin does not reimplement the installer.

Installation must also use a Git spec pinned to a full commit. DSH identifies an installed Git bundle as updatable only when the saved profile dependency itself names a full commit; a branch or tag install can be viewed but the panel reports that one-click updates are unavailable.

## Core domain (M0-1)

`host/domain/` is a pure, deterministic event reducer for a project's work items, runs, reports, review verdicts, and human gates. It has no DSH dependency and is validated by `tests/domain.test.mjs`. The reducer enforces the work-item and run state machines, dependency readiness, role matching, reviewer independence, retry and review-cycle limits, one non-terminal execute run per work item, one `waitingOn` for every non-terminal item, and irreversible terminal states. The existing goals/tasks panel remains the stored user-facing feature; the new domain is the foundation for the M0 actor, commit batches, and owner API that will replace it.

## Commit batches and recovery (M0-2)

`host/infra/commit-store.js` keeps one aggregate per project at `project/<projectId>`. The aggregate contains the event log, the derived projection snapshot, pending outbox effects, timers, and durable command-operation receipts. A commit applies its event batch to a copy of the projection, normalizes the new outbox/timer/operation records, and writes the entire aggregate with **one** `storage.write(key, value)` call. The storage adapter is responsible for atomic replacement (for example rename); a commit is therefore either fully present or absent.

Recovery treats the event log as the source of truth. `open()` replays the committed events, rebuilds the projection, validates every outbox/timer record, and preserves committed side effects. A missing or stale stored snapshot is repaired from the event log. If `storage.write` fails, the store marks itself unloaded and reloads the durable record before its next operation, whether the failure happened before or after the durable write. Commits within one store are serialized; command-level idempotency (operation IDs) is added by the M0-3 actor.

## Actor mailbox and command idempotency (M0-3)

`host/application/` owns the single-writer project Actor. Every mutating command carries `type`, `operationId`, `payload`, and an optional `expectedRevision`. Commands run through one mailbox in call order. The Actor checks `operationId` against durable receipts before checking revision: an identical retry returns the original result with `replayed: true`, a different command under the same `operationId` is refused with `operation_conflict`, and a stale `expectedRevision` is refused with `stale_revision`.

Each command produces its domain event(s), generated entity IDs where the command creates a run or entity, and its derived outbox effects (for example `run.deliver` after assignment or review request). The event batch, outbox effects, and operation receipt commit atomically. A failed or rejected command writes nothing and does not consume its `operationId`. A retry after a durable write whose response was lost finds the stored receipt and returns the committed result instead of executing again. `tests/actor.test.mjs` covers idempotency across process restart, concurrent mailbox ordering, a full execute→review→done command flow, post-write failure recovery, and failed-command retry.

## DSH adapters (M0-4)

The adapter layer isolates the application from DSH-specific request, signal, and storage shapes. The methods below were checked against the running DSH `0.4.0-alpha.1` service declarations with `cordis_inspect`.

- `DshTableStorage` in `host/adapters/storage.js` adapts a DSH storage-domain KV table (`get`/`put`) to the storage port expected by `CommitStore`. It clones values at the boundary. `openDshTableStorage` opens a named DSH domain and table and returns the storage port plus a close function; `layout` may be `single` or `per-record`. The core engine's domain name and table composition are decided when it is wired in M0-5 so the legacy goals/tasks domain is not opened twice.
- `DshSessionAdapter` in `host/adapters/sessions.js` wraps `sessionController.create`, `prompt`, `resumeQueue`, `state`, `wait`, and `cancel`. It builds DSH request objects, generates a text prompt request id when the caller omits one, and supplies/passes an `AbortSignal` where the DSH method accepts one. Event observation and tool-call tools are deferred to M1.
- `DshToolsAdapter` in `host/adapters/tools.js` wraps `register`, `restrict`, and `guard` from a scoped tools service such as `agent.ctx.tools`; it returns DSH's own disposers. Scoping stays with the caller.
- `DshTokenMeterAdapter` in `host/adapters/token-meter.js` wraps `tokenMeter.contextPressure(session)` and returns the service result without inventing missing fields.
- `tests-support/fake-adapters.mjs` provides controllable in-memory session, tools, token-meter, and KV-table fakes for engine tests.

Real DSH Host integration, crash injection against the actual backend, and lifecycle tests are scheduled in M0-6/M0-7. The adapter unit tests use fake DSH services and a fake KV table; they do not claim the production plugin has already switched to the new engine.
