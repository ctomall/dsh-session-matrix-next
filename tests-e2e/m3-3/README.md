# M3-3 observability verification

The M3-3 behavior is verified by `pnpm test` (`tests/observability.test.mjs` and
`tests/http.test.mjs`) and by an isolated real-DSH run. Evidence from the isolated
run is stored in `tests-e2e/m3-3/evidence/m3-3-ui-evidence.json` and summarized in
`docs/VERIFICATION-M3-3.md`.

Runtime configuration (environment variables):

| Variable | Default | Meaning |
|---|---|---|
| `SMN_LOG_FILE` | `<dshHome>/logs/session-matrix-next.log` | Append-only structured JSON-line log file |
| `SMN_COMMAND_RATE_MAX` | `600` | Max accepted commands per window; `0` disables the rate limit |
| `SMN_COMMAND_RATE_WINDOW_MS` | `60000` | Rate window in milliseconds |
| `SMN_COMMAND_QUEUE_LIMIT` | `64` | Max queued writes before `rate_limited` queue shedding; `0` disables |
| `SMN_NOTIFY_WEBHOOK_URL` | unset (disabled) | Optional webhook channel for exception summaries |
| `SMN_NOTIFY_TIMEOUT_MS` | `2000` | Webhook request timeout |
| `SMN_NOTIFY_MAX_QUEUE` | `50` | Pending notification queue bound |

The optional webhook receives a minimal JSON summary for `exception.opened`
events only (gate, blocked, budget, retry/review exhaustion and similar). It
never receives report bodies, work-item briefs, acceptance criteria, credentials,
session messages or raw event payloads. The inbox remains the source of truth;
notification failures and queue drops never change project state or block a
command.

For the isolated verification, DSH ran with:

```bash
SMN_NOTIFY_WEBHOOK_URL=http://127.0.0.1:45620/hook \
SMN_NOTIFY_TIMEOUT_MS=1000 \
SMN_COMMAND_RATE_MAX=10 \
SMN_COMMAND_RATE_WINDOW_MS=3000 \
SMN_COMMAND_QUEUE_LIMIT=8
```

A local HTTP listener on port 45620 recorded the webhook request; no external
network or model provider was used.
