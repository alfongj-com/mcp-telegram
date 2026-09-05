# Telegram hosted worker

This package is the pre-production fixed-account Mac-side worker for the hosted Telegram MCP architecture. It is intentionally **not** an MCP server and opens no listener. The intended deployment uses one `work` process and one `personal` process, each polling account-bound HTTPS job routes and owning exactly one Telegram session.

## Current status

This checkpoint is **not a functional Telegram connector**. The CLI unconditionally exits with `ACTIVATION_BLOCKED` before parsing configuration, reading Keychain, or making a network request. There is no environment-variable or command-line override. The modules remain testable with mocked account data and inert transport objects.

The Vercel gateway does not yet implement the private `/api/internal/worker/...` job routes. Activation needs a reviewed code change after those routes, their durable store, the independently authenticated human approval flow, worker-token provisioning, and end-to-end failure tests exist. No real Telegram session was used for this checkpoint.

The archived `telegram@2.26.22` dependency has been replaced with exact-pinned `teleproto@1.229.0`. The migration removes the inspected direct payload-logging paths and uses a transport that honors disabled reconnect and rejects pending requests on disconnect. Regression tests exercise those specific behaviors in the real installed modules without networking. Registry signature verification passed; npm does not publish a build provenance attestation for the teleproto release itself. See [dependency review](./DEPENDENCY-REVIEW.md) for evidence and remaining limits.

Run each account worker under a supervisor such as `launchd` **only after activation is reviewed**. A forced Telegram disconnect or unknown send outcome terminates the worker instead of claiming more jobs with a dead client. The independent lease watchdog disconnects even if a heartbeat request stalls. The local singleton is never auto-recovered after a crash or failed cleanup; an operator must verify that no account worker remains before removing only that account's stale lock directory.

## Verification

Build the shared contracts first, then run this package's `npm run verify`. It checks types, 51 mocked/offline tests, the compiled build, a real Node.js import smoke test, and all npm advisory severities. `npm run audit:signatures` separately verifies registry signatures where available. These checks do not log in, read user Keychain records, or call Telegram.

## Planned configuration — activation remains blocked

After the release gates are satisfied, the intended command uses exactly one immutable account argument:

```sh
telegram-hosted-worker --account=work
telegram-hosted-worker --account=personal
```

Required non-secret environment variables are account-specific:

```text
MCP_TELEGRAM_GATEWAY_URL=https://telegram.example.com
MCP_TELEGRAM_STATE_DIR=/absolute/private/state/directory
MCP_TELEGRAM_WORK_API_ID=12345
MCP_TELEGRAM_WORK_EXPECTED_USER_ID=123456789
MCP_TELEGRAM_WORK_INSTALLATION_ID=mac-mini-work-1
```

Use the corresponding `PERSONAL` names for the personal process. The state directory must be an absolute, non-symlinked directory owned by the current user with mode `0700`; its parent must already exist. Plaintext session, API hash, worker-token, and approval-receipt-key environment variables are rejected.

## Planned Keychain records

Do not provision real account credentials for this checkpoint. Once activation is reviewed, the runtime will read four generic-password records from macOS Keychain. The runtime has no Keychain write interface. For later operator provisioning, add or update each interactively; leaving `-w` last makes `/usr/bin/security` prompt instead of placing the secret in the process list or shell history:

```sh
/usr/bin/security add-generic-password -U -a work -s com.alfongj.mcp-telegram.work.api-hash -w
/usr/bin/security add-generic-password -U -a work -s com.alfongj.mcp-telegram.work.session -w
/usr/bin/security add-generic-password -U -a work -s com.alfongj.mcp-telegram.work.worker-token -w
/usr/bin/security add-generic-password -U -a work -s com.alfongj.mcp-telegram.work.approval-receipt-key -w
```

Repeat with `personal` in both `-a` and the service name. The approval receipt key is a separate per-account random value of at least 32 bytes encoded as base64url; it authenticates the gateway's approval receipt independently of the queue payload. The session must be provisioned by a separate trusted local login flow; this worker has no login, logout, account-management, media-transfer, or session-export interface.

## Private worker HTTP protocol

The future gateway must implement these authenticated `POST` routes beneath the fixed account path:

```text
/api/internal/worker/{work|personal}/lease
/api/internal/worker/{work|personal}/lease/heartbeat
/api/internal/worker/{work|personal}/jobs/poll
/api/internal/worker/{work|personal}/jobs/{jobId}/start
/api/internal/worker/{work|personal}/jobs/{jobId}/complete
/api/internal/worker/{work|personal}/jobs/{jobId}/fail
```

Every transition is bound to installation ID, instance ID, lease token, and lease epoch. The account in the URL and authenticated worker identity is authoritative; a payload account is only a consistency check. The gateway must never forward an MCP/OAuth bearer token to these routes.

Lease tokens must remain valid for their epoch while heartbeats and job transitions overlap. Lease epochs, job attempts, account binding, approval expiry, approval HMAC, and send payload digests must be verified atomically by the future store. A payload digest alone is not human approval. The HMAC binds the human approver, requesting user/client, account, peer, exact text/reply context, action, random ID, and expiry; the gateway must issue it only after independent human authentication and consent.

## Remaining operational limits

- The worker's capability restrictions do not narrow a stolen Telegram session. Compromise of the worker or a session credential can expose the full Telegram account; macOS and dependency integrity remain trust boundaries. Two account processes under one OS user are not isolation against compromise of that OS user.
- Sends reuse the persisted `random_id`, disable link previews, and never authorize Stars payments. This does not prove exactly-once delivery: an interrupted request may already have been accepted remotely. An unknown result must stay unknown until reconciled, never trigger a fresh unapproved send.
- Approval and lease checks occur before handing a request to the transport. They do not promise the time at which Telegram later accepts it. Network-loss, sleep/wake, crash-recovery, queue replay, and approval-revocation tests are release gates.
- Dialog cursors are random references to account-local in-memory state, never encoded access hashes. Only the latest 128 are retained; a restart or eviction invalidates them. Cold peer discovery scans at most 1,000 dialogs. The entity cache is bounded at 1,000 entries.
- Returned text, names, descriptions, and file metadata are untrusted external content. No file bytes, download URLs, access hashes, or media transfer operations are returned. An agent still needs to resist prompt injection in message text.
