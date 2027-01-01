# M3-2 capacity, crash and concurrency drill

Run the deterministic 2000-work-item / 100k-event drill:

```bash
pnpm run test:e2e:m3-2
```

The runner builds a compacted aggregate through the real domain reducer, verifies
recovery, bounded workbench payloads, all three atomic-write crash points with a
real `SIGKILL`, an 8-way concurrent owner command drill, and a read-model rebuild.
Evidence is written to `tests-e2e/m3-2/evidence/m3-2-evidence.json`.

To seed an isolated DSH profile for the real-UI check, write the aggregate into
that profile's storage file before starting DSH:

```bash
node tests-e2e/m3-2/seed-storage.mjs <DSH_HOME>/storages/dsh_session_matrix_next_core.json
```

The seed defaults to project id `project_default` so the default profile reads it.
The browser check used an isolated `next-m32` profile and Chromium/Playwright from
the local DSH installation; its evidence is recorded in
`tests-e2e/m3-2/evidence/m3-2-ui-evidence.json` and summarized in
`docs/VERIFICATION-M3-2.md`.
