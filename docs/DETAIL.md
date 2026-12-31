# Session Matrix Next

Session Matrix Next is the next-generation goal and task plugin for DeepSeek Harness. The published v0.1.1 release provides goal/task setup and in-DSH GitHub updates. The repository `main` now contains the completed M0 core engine, an owner-only project workbench, M1-1 validated plan submission, M1-2 role/capability-based deterministic automatic assignment, M1-3 persistent Outbox delivery with delivery receipts, M1-4 structured work orders with agent reports, M1-5 independent review runs and verdicts, and M1-6 task dependencies with automatic unlocking; gates, timers and exception handling are still in progress.

## What the workbench does not include yet

The workbench can record objectives, work items, seats, and assignments. M1-3's Outbox worker delivers queued `run.deliver` work orders to bound DSH sessions and records delivery receipts; M1-4 lets a bound agent read its work order and submit a structured report; M1-5 consumes that report, settles the execute run, starts an independent review run and records the reviewer's verdict; M1-6 unlocks dependent items after a prerequisite completes and immediately dispatches them in auto mode. Gates, timers and exception handling remain in progress.

Still in progress:

- Automatic creation of member sessions
- Gates and exception handling
- Task trees and parallel execution
- Model-driven end-to-end execution and crash-recovery drills (M1-8)
- The full mobile 390px workflow, gate inbox, and diagnostic views

## Data

The plugin uses its own DSH storage domains and does not write to project directories or alter DSH session logs.

- **Legacy goals and tasks** remain in domain `dsh_session_matrix_next`, table `state`, key `current`. This is the data shown in the "目标与任务" tab and is backward compatible with the first release.
- **Core project state (M0)** lives in domain `dsh_session_matrix_next_core`, table `projects`, key `project/project_default`. The value is one schema-versioned project aggregate containing the event log, projection snapshot, outbox, timers, and durable command receipts. Project IDs default to `project_default`; the default project is created once on first open.
- **Accepted plans (M1-1)** are stored inside the same core aggregate under `snapshot.plans`. Replaying `plan.accepted` reconstructs the plan record and its work items; older snapshots without `plans` are rebuilt from their event logs on recovery.
- **Role catalog and assignment policy (M1-2)** live in `project.roleCatalog` and `policy.assignment.mode` in the project aggregate. Older aggregates replay with the default catalog and `auto` mode.
- **Outbox records (M1-3)** live in the same aggregate. Their state, attempts, lease and last error are updated atomically with run events or through an eventless internal Outbox update that does not advance `commitSeq`/`lastSeq`.
- **Structured reports (M1-4)** live in `snapshot.reports`, keyed by execute run id. Each report stores `status`, `summary`, `artifacts[]` (`path` plus optional `description`), `checks[]` (`name`, `status`, optional `detail`), `blockedReason`, `idempotencyKey` and `createdAt`; the run also records `startedAt`, `reportedAt` and `reportIdempotencyKey`. Work orders are assembled deterministically from the persisted work item, run and delivery id rather than stored as separate documents.
- **Review runs and verdicts (M1-5)** live in `snapshot.runs` (kind `review`) and `snapshot.verdicts`, keyed by review run id. A verdict stores `runId`, `verdict` (`pass`/`fail`), `findings[]`, optional `severity`, `idempotencyKey` and `createdAt`; the review run records `startedAt`, `reportedAt` and `reportIdempotencyKey`. Reported runs are automatically settled once their result is consumed.
- **Dependencies (M1-6)** are stored in each work item's `dependencies[]`; automatic unlock events are part of the same aggregate commit. A successor's work-order dependency snapshot (title, state, latest report) is derived from the persisted dependency work items rather than stored separately.

## Update source

`latest.json` is published as a GitHub Release asset by `.github/workflows/release.yml`. The plugin reads:

`https://github.com/ctomall/dsh-session-matrix-next/releases/latest/download/latest.json`

The manifest contains the package name, version, and exact commit. The DSH Host calls `pluginManager.updateBundle` with a Git spec pinned to that full commit. DSH controls removal, replacement, and rollback; the plugin does not reimplement the installer.

Installation must also use a Git spec pinned to a full commit. DSH identifies an installed Git bundle as updatable only when the saved profile dependency itself names a full commit; a branch or tag install can be viewed but the panel reports that one-click updates are unavailable.

## Core domain (M0-1)

`host/domain/` is a pure, deterministic event reducer for a project's accepted plans, work items, runs, reports, review verdicts, and human gates. It has no DSH dependency and is validated by `tests/domain.test.mjs`. The reducer enforces the work-item and run state machines, dependency readiness, role matching, reviewer independence, retry and review-cycle limits, one non-terminal execute run per work item, one `waitingOn` for every non-terminal item, and irreversible terminal states. The legacy goals/tasks panel remains available as a separate tab while the M0 actor, commit store, adapters, and owner workbench built on this domain are developed.

## Commit batches and recovery (M0-2)

`host/infra/commit-store.js` keeps one aggregate per project at `project/<projectId>`. The aggregate contains the event log, the derived projection snapshot, pending outbox effects, timers, and durable command-operation receipts. A commit applies its event batch to a copy of the projection, normalizes the new outbox/timer/operation records, and writes the entire aggregate with **one** `storage.write(key, value)` call. The storage adapter is responsible for atomic replacement (for example rename); a commit is therefore either fully present or absent.

Recovery treats the event log as the source of truth. `open()` replays the committed events, rebuilds the projection, validates every outbox/timer record, and preserves committed side effects. A missing or stale stored snapshot is repaired from the event log. If `storage.write` fails, the store marks itself unloaded and reloads the durable record before its next operation, whether the failure happened before or after the durable write. Commits within one store are serialized; command-level idempotency (operation IDs) is added by the M0-3 actor.

## Actor mailbox and command idempotency (M0-3)

`host/application/` owns the single-writer project Actor. Every mutating command carries `type`, `operationId`, `payload`, and an optional `expectedRevision`. Commands run through one mailbox in call order. The Actor checks `operationId` against durable receipts before checking revision: an identical retry returns the original result with `replayed: true`, a different command under the same `operationId` is refused with `operation_conflict`, and a stale `expectedRevision` is refused with `stale_revision`.

Each command produces its domain event(s), generated entity IDs where the command creates a run or entity, and its derived outbox effects (for example `run.deliver` after assignment or review request). The event batch, outbox effects, and operation receipt commit atomically. A failed or rejected command writes nothing and does not consume its `operationId`. A retry after a durable write whose response was lost finds the stored receipt and returns the committed result instead of executing again. `tests/actor.test.mjs` covers idempotency across process restart, concurrent mailbox ordering, a full execute→review→done command flow, post-write failure recovery, and failed-command retry.

## DSH adapters (M0-4)

The adapter layer isolates the application from DSH-specific request, signal, and storage shapes. The methods below were checked against the running DSH `0.4.0-alpha.1` service declarations with `cordis_inspect`.

- `DshTableStorage` in `host/adapters/storage.js` adapts a DSH storage-domain KV table (`get`/`put`) to the storage port expected by `CommitStore`. It clones values at the boundary. `openDshTableStorage` opens a named DSH domain and table and returns the storage port plus a close function; `layout` may be `single` or `per-record`. `CoreService` (M0-5) uses this adapter to open `dsh_session_matrix_next_core`/`projects`; the legacy goals/tasks domain is not opened twice.
- `DshSessionAdapter` in `host/adapters/sessions.js` wraps `sessionController.create`, `prompt`, `resumeQueue`, `state`, `wait`, `cancel`, and `list`. It builds DSH request objects, generates a text prompt request id when the caller omits one, and supplies/passes an `AbortSignal` where the DSH method accepts one. `listSessions()` is used by the M0-5 seat binding UI. Event observation and tool-call tools are deferred to M1.
- `DshToolsAdapter` in `host/adapters/tools.js` wraps `register`, `restrict`, and `guard` from a scoped tools service such as `agent.ctx.tools`; it returns DSH's own disposers. Scoping stays with the caller.
- `DshTokenMeterAdapter` in `host/adapters/token-meter.js` wraps `tokenMeter.contextPressure(session)` and returns the service result without inventing missing fields.
- `tests-support/fake-adapters.mjs` provides controllable in-memory session, tools, token-meter, and KV-table fakes for engine tests.

## Owner API and workbench (M0-5)

`host/core-service.js` composes the new engine for one project. On plugin start it opens `dsh_session_matrix_next_core` through the DSH storage-domain adapter, recovers the project aggregate, creates the default project with the idempotent `bootstrap-project` operation if absent, and exposes one `ProjectActor`. `bootstrap()` returns the project, revision, event sequence, snapshot, outbox, and timers. `listSessions()` delegates to the session adapter. `submitCommand()` accepts only the owner allowlist, requires a non-negative integer `expectedRevision`, and forces the actor to `{ kind: 'owner', id: 'owner' }`; it never trusts a client-supplied actor.

The owner-only HTTP routes are:

- `GET /session-matrix-next/api/core/bootstrap`
- `GET /session-matrix-next/api/core/sessions`
- `POST /session-matrix-next/api/core/commands`

A command body is `{ type, operationId, expectedRevision, payload }`. The allowlist covers project role-catalog updates, assignment-policy updates, seat binding and role/capacity updates, objective creation, plan submission, and work-item create/ready/assign/gateResolve/unblock/cancel/supersede. Conflicts such as `stale_revision`, `operation_conflict`, and seat capacity conflicts map to HTTP 409; role and capability failures map to 400; owner violations to 403; missing or unknown commands to 400/404; and an unavailable engine to 503. The legacy routes and the legacy goals/tasks panel remain available.

`client.js` now renders two tabs. The default "工作台" tab loads `/core/bootstrap` and `/core/sessions`, shows the default project, a work-item state rail grouped by lifecycle state, objective cards with their work items, bound seats, and runs/pending deliveries. It supports:

- Creating an objective.
- Adding a work item with a title, one acceptance criterion, and an optional required role; the role options come from the project role catalog.
- Binding a top-level, unbound DSH session as a seat with one or more roles (the UI submits one `member` role by default until edited).
- Viewing the assignment mode (`auto` by default) and switching between automatic and manual assignment.
- Assigning a `ready` work item to an eligible seat in manual mode. The page filters candidates by role, capabilities, execution capability, and free capacity; assignment creates a queued `execute` run and a pending `run.deliver` outbox effect. Since M1-3 the Outbox worker delivers that work order and records the delivery receipt; since M1-4 the bound agent can report through `matrix_work`; since M1-5 the report consumes the execute run and starts an independent review run, whose pass completes the work item or whose fail returns it to rework; since M1-6 completion unlocks dependency-gated successors and immediately dispatches them in auto mode.

Every command uses the latest bootstrap revision and a fresh UI-generated `operationId`; success reloads bootstrap and the session list, and a stale-revision or operation-conflict error triggers a reload before showing the conflict. The legacy "目标与任务" tab keeps the original goal/task operations and data. The update banner is shared across both tabs.

The page follows the `ui-motion` and `unslop` skills: a transform-only 220ms segmented-tab indicator, 4px spacing, one brand accent, semantic state dots, primary-action hierarchy, and explicit empty, loading, and error states. Details and measured acceptance results are in `docs/UI-MOTION.md`.

### M0-5 verification

The core domain was exercised in a real DSH `0.4.0-alpha.1` Host in an isolated profile, not only against the fake adapters. The browser flow bound an existing top-level session as a seat, created an objective and a work item, assigned the item, and saw a queued run with a pending `run.deliver` effect. The core storage file contained the default project aggregate with revision 5, and the item/run/seat remained after a browser reload. A goal and a task were also created in the legacy tab and the task was cycled through its statuses. The shell was checked at 375, 768, and 1280 widths with no horizontal overflow and no console errors. Raw browser verification records and the local-install update-banner caveat are in `docs/VERIFICATION-M0-5.md`.

## Crash injection and recovery (M0-6)

`tests-support/atomic-file-storage.mjs` is a test-only storage with the same atomic replacement shape as the DSH JSON backend: create a sibling temp file exclusively, write it, fsync the file, rename it over the target, and fsync the directory on POSIX. It can terminate its own process with `SIGKILL` at `before-write`, `after-temp`, or `after-rename`. `tests-support/crash-child.mjs` composes that storage with `CommitStore` and `ProjectActor`; `tests/crash-recovery.test.mjs` runs each boundary in a fresh child and then opens the file from another child.

The actor drill seeds four commands (revision 4), then invokes `workItem.assign` with the same operation ID and expected revision while injecting a kill. At `before-write` and `after-temp`, the target remains byte-identical to the seed and contains no revision-5 operation or outbox; a leftover temp file is ignored. Retrying executes the assignment once and ends at revision 5. At `after-rename`, the target already contains the complete event, outbox effect, operation receipt, and projection; retrying with the same operation ID returns `replayed: true` and does not write again. All paths end with five contiguous event sequences and exactly one `deliver:run_crash` effect.

A second direct-commit drill puts an event, an outbox effect, and a `run.sla` timer in one batch. The batch is absent at the two pre-rename boundaries and fully present after rename; a fresh `CommitStore` recovery sees the same state. The timer drill uses a direct store batch because M0 commands do not emit timers yet.

The drill does not execute external side effects: delivery, session prompts, and delivery receipts belong to M1. The harness mirrors the observed atomic-write shape of DSH's JSON backend (`@deepseek-ai/dsh-storage-json/lib/index.js`: temp sibling, file fsync, rename, directory fsync). M0-5 already exercised the real DSH core storage domain and page flow; M0-7 covers lifecycle and real-process integration. Details are in `docs/VERIFICATION-M0-6.md`.

## Plugin lifecycle and real-DSH integration (M0-7)

An isolated `DSH_HOME` created from the shipped web template installed commit `68738c6539e55686bf8f91e386ac117248848f67` from GitHub with a full commit pin. The plugin loaded in a real DSH `0.4.0-alpha.1` Web page, and the owner API exercised the list → bind → objective → work item → assign flow against a top-level DSH session. The real `dsh_session_matrix_next_core` domain held revision 5. A full process restart (stop and start with the same `DSH_HOME`) preserved the plugin and the revision-5 state.

The Plugins page's bundle switch disabled the plugin: the sidebar entry and HTTP route disappeared (the route returned 404 with an empty body). Enabling it again restored the entry and route and reopened the same storage domain with the revision-5 data, without an `already-open` failure. This verifies the `ctx.effect` disposer path and the route/slot cleanup.

For a real hot update, a temporary branch commit `f879f4c7ee544afa2c2c617d3333b8f5bcf5c4b7` with version `0.1.2-m07.1` was installed through the plugin's own one-click update path. The manifest URL was pointed at a local test server through the existing `SESSION_MATRIX_NEXT_UPDATE_URL` test override; the target spec was still the real GitHub commit and the call chain was `UpdateManager` → `pluginManager.updateBundle` → HMR. The old plugin was removed, the route briefly returned 404, and the target loaded without a DSH process restart. The API then returned the target version and the same revision-5 data. The plugin-manager dependency moved to the target commit. The test branch was deleted.

Uninstall through the Plugins page removed the profile dependency and package and removed the sidebar entry and HTTP route; the installed row and switch were gone. The core data file was retained by design (owner data is not silently deleted). The legacy plugin and production profile were not touched, and no public release was created. Details are in `docs/VERIFICATION-M0-7.md`.

## Plan submission and schema validation (M1-1)

`plan.submit` is an owner command that emits a `plan.accepted` event. The event creates one plan record and all its work items in one commit; the ProjectActor keeps its single-writer mailbox, operation idempotency, and revision check. The Host always generates the plan ID and every work-item ID and overwrites any caller-supplied `planId` or `workItemId`. Each plan item has a required local `key`; dependencies may reference another item's key or an existing work-item ID, and the result returns `items: [{ key, workItemId }]`. Stored work-item dependencies are resolved to actual work-item IDs.

Validation rejects unknown fields and requires:

- 1–20 items; unique keys and generated IDs that do not collide with existing work items or with each other; reserved object keys are rejected.
- A non-empty title up to 160 characters, an optional brief up to 4000 characters, 1–10 unique non-empty acceptance criteria up to 500 characters each, and a risk of `low`, `medium`, or `high`.
- An existing objective; a null/absent required role or one present in the project role catalog; up to 20 unique dependencies with no unknown, self, or cyclic references.

Items whose dependencies are all already `done` start `ready`; items depending on a new plan item or an unfinished existing item start `open`. All issues are collected and returned as `invalid_plan` with `details.issues` (`path`, `code`, `message`; cycles also carry `cycle`). A failed plan changes no projection, writes no event, and consumes no `operationId`; HTTP maps it to 400 with the issues preserved.

The M1-1 role check was initially the union of roles on bound seats; M1-2 replaced it with the explicit project role-capability catalog and added `requiredCapabilities` plus automatic assignment. There is still no coordinator plan run, `matrix_plan` tool, automatic dependency unlocking, or plan-submission UI. Details and real-DSH evidence are in `docs/VERIFICATION-M1-1.md`.

## Role capabilities and deterministic automatic assignment (M1-2)

The project now stores an explicit `roleCatalog` and `policy.assignment.mode` (default `auto`). Default roles are `backend`, `frontend`, `qa`, `review`, `coordinator`, and `member`; `review` has `review`/`testing` but no `execute`. `project.created` can start with custom roles and assignment policy. Owner commands `project.update` (roles), `policy.update` (assignment mode), and `seat.roles` (seat roles and capacity) emit `project.updated`, `policy.updated`, and `seat.rolesUpdated`. Work items now carry optional `requiredCapabilities`.

Seat binding, work-item creation, and plan acceptance validate roles and capabilities against the catalog and reject unsatisfiable role/capability combinations. Execution assignment requires `execute`, the required role, all required capabilities, and free capacity. Review requests require `review` capability and free capacity. Capacity counts active runs through `reported`; capacity changes cannot fall below current load, and seat role changes cannot invalidate active assigned or review work. Role-catalog updates reject removing roles used by seats, making a nonterminal item unsatisfiable, invalidating an assigned seat, or removing `review` from a reviewer of a nonterminal item. Unknown fields, duplicate roles/capabilities, and reserved object keys are rejected.

ProjectActor now supports multi-event commits. After applying a command's base events, it runs `planAutoAssignments` on the post-base projection when the mode is `auto`, then appends `workItem.assigned` events and their `run.deliver` outbox effects in the same commit. The operation receipt includes `data.autoAssignments`. Eligibility is an eligible bound seat with `activeRuns < capacity.maxRuns`; ranking is fewer active runs, fewer historical execute runs, then lexicographically smaller seat ID. Ready items are ordered by creation time then work-item ID. Manual mode disables the added assignment events and leaves `workItem.assign` explicit; switching back to `auto` can dispatch existing ready items in the same command. The workbench reads role options from the catalog, shows and toggles the mode, displays capability requirements, and computes manual eligibility from roles, capabilities, execution capability, and capacity.

No role-catalog editor, review-run selection, coordinator plan run, `matrix_plan`, claim mode, or dependency unlock is implemented yet. Outbox delivery and receipts are covered in M1-3. Details and real-DSH evidence are in `docs/VERIFICATION-M1-2.md`.

## Persistent Outbox delivery, receipts and reconciliation (M1-3)

`CommitStore` can update existing Outbox records in the same atomic write as an event batch. Effect updates validate state transitions (`pending → inflight/failed`, `inflight → done/failed/pending`), monotonic attempts, lease time and last error. An internal `updateEffects` path updates Outbox only for stale-effect cleanup and worker bookkeeping; it does not add events or operations and does not advance `commitSeq`/`lastSeq`.

ProjectActor remains the only writer. It derives Outbox changes from run events: `run.dispatching` marks the delivery effect `inflight`, increments attempts and writes a lease; `run.delivered` marks it `done`; transitions of a run to `failed`/`cancelled` mark a still-pending/inflight effect `failed`. The worker submits internal commands (`run.dispatching`, `run.delivered`, `run.fail`) through a CoreService path that is not exposed by the Owner API and forces the system actor. Runs now store `deliveryId`, `messageId` and `receiptSeq`; `run.delivered` records the DSH delivery receipt.

`DshSessionAdapter.findPromptReceipt` scans bounded pages of DSH session history through `sessionController.events`, looking for a `user/message` or `agent/inbox/spliced` message whose `source.rpcId` matches the stable delivery request id. It returns the message id and event sequence when found.

`OutboxWorker` starts with the plugin and stops through the plugin disposer. It polls pending effects (default 500 ms), claims one at a time through the Actor, and calls DSH `sessionController.prompt` with mode `queue` and a stable `requestId = smn-deliver:<effectId>`. DSH's prompt admission is idempotent for the same requestId and wakes the target agent. After acceptance the worker submits `run.delivered`, completing the effect and storing the receipt found in session history. For an already-inflight effect it checks history first: a found receipt is completed without re-prompting; an absent receipt re-prompts with the same requestId after refreshing attempts/lease. Effects whose run is missing, cancelled or failed, or whose work item is missing, are marked failed without delivery. Delivery exceptions are submitted as `run.fail`; session-not-found, bad-request and unbound-session failures are marked non-retryable. The work-order text carries identifiers, the expected tool protocol, title, a 1200-character-bounded brief, all acceptance criteria and role/capability requirements.

The M1-3 worker stops at DSH acceptance and the delivery receipt; M1-4 adds run activation and structured reports on top of that receipt. Review runs, timed retry/backoff, exception inbox, and persisted timers are not implemented yet. The worker is a single instance per plugin; lease fields are persisted but multi-worker fencing is not implemented. Eventless Outbox cleanup does not change the event revision, so clients see it on the next bootstrap/refresh. Details and real-DSH evidence are in `docs/VERIFICATION-M1-3.md`.

## Structured work orders, agent work tools and required reports (M1-4)

The work-order module separates the structured payload from its message projection. `buildWorkOrder` returns project/objective/work item/run/delivery identifiers, kind, title, full brief, acceptance criteria, latest report artifacts, `reportHistory`, `reviewHistory`, budget/deadline placeholders, the expected tool protocol (`matrix_work`, `matrix_review` or `matrix_plan`), and role/capability requirements. `buildWorkOrderForRun` derives the report/verdict histories from the work item's execute reports and review verdicts; M1-6 adds `dependencies[]` with prerequisite state and latest report context. `renderWorkOrderText` bounds the message brief, report summary, dependencies and findings while stating the reporting contract; `OutboxWorker` and `matrix_work read` use the same builder. `matrix_work read` returns that payload together with the current work item, run, report or verdict, and `latestReport`. Work orders are derived from persisted work items and runs; the control state continues to live in the project aggregate, not in project files.

`matrix_work` (and, since M1-5, `matrix_review`) is registered in the scoped tool registry of each agent whose session is bound to a seat. `SeatToolManager` listens to `agent/created`, `agent/disposed`, and CoreService seat change notifications for `seat.bind` and `seat.roles`; plugin shutdown disposes all registrations. The manager starts after the core opens and keeps existing registrations if the `agents` service is temporarily unavailable during a refresh. `matrix_work` actions are `list`, `read` and `report`. The session identity comes only from `exec.agent.id`; CoreService resolves the active bound seat, filters `list` to that seat's runs, and rejects reads or reports for another seat's run or for an unbound session. The schema does not accept a model-supplied projectId or seatId. `list` shows assigned/delivered/active/reported/settled plus terminal runs with `canReport`, `verdictResult` and `reviewCycles`; `read` exposes review runs with their report and review history; `report` accepts only execute runs.

Reports are normalized and validated in the pure domain model. A `done` report requires a non-empty summary, at least one artifact and at least one check. Each artifact is `{ path, description? }`; paths must be relative, stay inside the project (no absolute paths or `..` segments), be unique, and are bounded in count and length. Each check is `{ name, status: pass|fail|skipped, detail? }` with unique names and bounded lengths. A `blocked` report requires a non-empty `blockedReason`; artifacts and checks are optional there. Report and artifact/check objects reject unknown fields. M1-4 validates structure and path shape only; M2-3 adds constraint-specific required items, file existence and hashes. A completed report is not required to contain a passing check at this stage.

`CoreService.agentWorkReport` validates the report before changing run state, then, for a delivered execute run, submits `run.activated` with the agent actor and finally submits `run.reported`. If the run is already active it skips activation. Existing reports are returned unchanged, and a per-run lock serializes concurrent submissions so only one report is stored while the others replay its receipt. Agent commands (`run.activate`, `run.report`, `review.complete`) use a separate CoreService path and are not exposed as owner HTTP commands. Since M1-5 the Actor consumes each accepted result: it settles every `reported` run, creates an independent review run for a done execute report when a reviewer is available, and the workbench shows the execute run, review run, reviewer seat, review cycles and latest verdict. A report summary/check detail view remains later work.

Details and real-DSH evidence are in `docs/VERIFICATION-M1-4.md`.

## Independent review runs and verdicts (M1-5)

`planAutoReviews(state)` selects a reviewer for every work item in `review` whose `waitingOn.refId` and `reviewerSeatId` are still empty. A candidate must be bound, have the `review` capability, not be any seat that executed the item, and have free capacity. Selection is deterministic by active run count, historical review-run count and seat id. The review selection is independent of `policy.assignment.mode`; rework execution runs still follow that assignment mode, so manual mode leaves a rejected item `ready` for the owner to reassign.

ProjectActor now consumes accepted results inside the same command batch. After base events it settles every `reported` run, then performs M1-2 execution auto-assignment, then asks `planAutoReviews` for reviewer choices and appends `review.requested` events. The command result includes `autoSettled` and `autoReviews`; review effects are created by the same Outbox planning path. A done report therefore creates a review run, and a review verdict consumes its review run. If no reviewer is currently available the item stays in `review`; a later seat bind or capacity/role update can start the review in that command. When `policy.review.maxCycles` (default 2) is reached without a pass, the item moves to `waiting_human` with reason `review_cycles_exhausted`.

`matrix_review` is installed beside `matrix_work` on each bound agent and is single-purpose: `runId`, `verdict` (`pass|fail`), `findings[]` and optional `severity`. `CoreService.agentReview` resolves the bound seat from the session, rejects non-review runs and runs assigned to another seat, validates the verdict before activation, activates a delivered review run, and submits `review.complete`. Existing verdicts return the original receipt; a per-run lock serializes concurrent submissions. Review findings are non-empty strings with bounded count/length; `severity` is optional and bounded. `review.completed` rejects unknown fields.

Work-order context now carries `reportHistory` and `reviewHistory` as well as `latestReport`. A review run's work order includes the report summary, artifacts and checks being reviewed; a rework execute run's work order includes the previous report and the failed review findings. The message text shows bounded excerpts and points the agent at `matrix_work read` for the full context. The workbench shows the execute seat, reviewer seat, review cycles and latest verdict; it does not yet show full report or finding details. `review.maxCycles` is read from persisted policy but owner configuration/UI is a later policy task. Findings coverage for required constraints remains M2-3, and model-driven tool use remains M1-8.

Details and real-DSH evidence are in `docs/VERIFICATION-M1-5.md`.

## Task dependencies and automatic unlock (M1-6)

Dependencies are already validated when work items are created or accepted from a plan: references must exist, cannot be duplicated or self-referential, and plan-level references must form a DAG. `planDependencyUnlocks(state)` returns every `open` work item waiting on `dependency` whose prerequisites are all `done`, in stable creation order. The reducer's `workItem.ready` event re-checks that all dependencies are done; an item that requires approval moves to `waiting_human` with the execution gate instead of becoming ready.

ProjectActor now runs dependency unlocking inside each command batch after settling `reported` runs and before execution auto-assignment. It appends `workItem.ready` events for newly satisfied successors, then `planAutoAssignments` can create their execute runs and `run.deliver` effects in the same atomic commit. A review pass, a completion gate approval, or any other command that makes a prerequisite `done` therefore unlocks and (in `auto` assignment mode) immediately dispatches successors; manual mode stops them at `ready` for the owner. The command result exposes `autoUnlocked` alongside `autoSettled`, `autoAssignments` and `autoReviews`. A cancelled or superseded prerequisite is not `done`, so its dependents remain `open`; escalation of such stranded dependencies belongs to the exception/timer work in M1-7.

`workOrderContext` and `buildWorkOrderForRun` now add `dependencies[]` to the structured WorkOrder: each entry has `workItemId`, `title`, `state` and the prerequisite's latest execute report (`latestReport`). The rendered work order shows bounded dependency titles, states, report summaries and artifact paths; `matrix_work read` returns the full dependency context. This gives a successor agent the accepted output of its prerequisites without reading another session's conversation. The workbench displays dependency titles in the work-item metadata; a dependency editor is not part of this milestone (dependencies are written through `workItem.create` or `plan.submit`).

Details and real-DSH evidence are in `docs/VERIFICATION-M1-6.md`.

## Verification status

The adapter unit tests still use fake DSH services. M0-5 adds real-Host evidence for opening the core domain and running the owner/page commands; M0-6 adds process-level crash drills at the commit boundary; M0-7 adds real-DSH install, restart, disable/enable, one-click hot update, and uninstall evidence. M1-1 adds real-DSH owner-API evidence for a rejected plan, a corrected plan, idempotent retry, and the persisted `plan.accepted` event. M1-2 adds real-DSH evidence for role-catalog updates, automatic dispatch within a cancel command, manual mode, capacity refill, policy switching, and the workbench mode toggle. M1-3 adds real-DSH evidence for the plugin-started Outbox worker delivering three queued runs, recording real DSH message ids and receipt sequences, and cleaning two stale canceled-run effects. M1-4 adds real-DSH evidence for agent-scoped `matrix_work` registration, unbound-session isolation, rejected invalid reports, a stored report with artifacts/checks, and an idempotent replay; the tool was invoked through a temporary probe plugin rather than a model turn. M1-5 adds real-DSH evidence for a dedicated reviewer session, a seat binding that auto-settles the prior M1-4 reported run and auto-creates a review run, `matrix_work` reading the reviewed report, `matrix_review` passing the review, duplicate verdict replay, and the workbench showing completion, reviewer and cycles; it was also invoked through a temporary probe plugin rather than a model turn. M1-6 adds real-DSH evidence for a dependency-gated successor, a dependency report and review, a `matrix_review` command returning `autoUnlocked` and a successor `autoAssignments`, Worker delivery of the successor, the successor work order carrying the prerequisite report/artifacts, and the workbench showing dependency labels; it was also invoked through a temporary probe plugin rather than a model turn. `pnpm test` currently runs 94 passing tests. M0 is complete and M1 is in progress on `main`; neither has been published as a new release.
