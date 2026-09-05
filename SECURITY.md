# Security policy

## Current status

The hosted v2 implementation is pre-production. It must not be connected to either primary Telegram account until all release gates below pass and a focused re-review finds no unresolved critical or high-severity issue in the deployable graph.

The current deployable checkpoint is an application-locked, status-only gateway. It contains no Telegram credentials or live data. Standard Vercel protection covers preview/deployment URLs but NOT the canonical production address, which is internet-reachable and denies all MCP callers through empty owner/client allowlists. A production-slot label is not permission to activate Telegram. Descope and Neon are provisioned; a reviewed Descope-specific verifier and synthetic-tested encrypted approval/outbox foundation now exist, but no storage code is reachable from HTTP handlers. Fixture-based OAuth tests are not evidence of actual provider/agent login. See the gateway's authentication and storage review documents for remaining gates.

The worker's live entry point remains disabled pending the durable backend, independent approval authority, and live transport failure-injection tests. Review found direct payload-logging paths and uncertain reconnect controls in archived GramJS. The worker has been migrated to the exact-pinned maintained `teleproto` fork, with narrow RPC calls and a focused source review. Registry signatures verify package integrity, not absence of bugs; the replacement itself currently has no published build attestation. A zero-advisory npm audit is not a complete dependency audit.

The upstream v1 implementation is removed from this branch and remains available only through Git history. It exposed broad Telegram mutation, filesystem/media operations, model-visible authentication, generic IPC dispatch, and deployment modes that are outside this fork's approved threat model. The root package is private and has no executable, export, start, publish, binary, Docker, or MCP Registry configuration.

## Non-negotiable boundaries

- Vercel contains no Telegram API hash, session, QR token, phone number, or MTProto connection.
- `work` and `personal` are separate MCP resources, OAuth audiences, worker credentials, sessions, locks, and expected Telegram user IDs.
- Each account has exactly one long-lived MTProto owner. Losing the local or server lease disconnects it fail-closed.
- The public MCP gateway accepts only strict, bounded, closed-world schemas. Unknown keys and operations fail.
- Telegram-derived text, names, usernames, filenames, and media claims are untrusted external content.
- V1 never accepts a local path, remote URL, file bytes, download destination, raw Telegram entity, access hash, file reference, callback payload, or arbitrary method name.
- Send and reply are proposal operations. Approval requires an independent authenticated browser action over an immutable payload digest, expires quickly, and is single-use.
- An approved send is executed with a persisted Telegram `random_id`; retries never mint a new ID.
- Public responses and audit events use stable error codes and metadata minimization. Tokens, sessions, message bodies, search text, phone numbers, and raw upstream errors are never logged.

## Release gates

Before real-account use:

1. The Vercel artifact imports only the gateway and hosted contracts, and advertises the exact approved tool set.
2. OAuth verifies signature, issuer, exact path-specific audience, expiry, scope, owner subject, and client allowlist. Cross-account tokens fail before application code.
3. Unauthenticated requests receive RFC 9728 discovery challenges; oversized bodies, malformed bearer credentials, and disallowed browser origins fail closed.
4. Worker startup verifies `getMe().id` against its immutable expected account, and wrong-account jobs never reach Telegram.
5. Approval replay, expiry, payload changes, concurrent approval, worker retries, and crash-recovery tests demonstrate at-most-one logical send.
6. Tests, type checks, production builds, exact-lock dependency audits, secret scans, and an import/bundle allowlist pass in CI.
7. A dedicated low-risk Telegram account completes a live burn-in before either primary account is enrolled.
8. The actual provider-issued token shape, browser login, refresh, client identity, and two-account grants pass a no-data compatibility test; no identity or audience check is removed to accommodate a client.
9. The maintained MTProto dependency passes live payload-log canaries, reconnection, cancellation, and duplicate-send failure-injection checks before worker activation. The initial source review and mock-driven migration tests are not substitutes for that gate.
10. Durable queue/outbox storage, worker API authentication, independent browser approval, quotas/rate limits, operational monitoring, revocation, and recovery are implemented and tested. An encrypted transactional approval/outbox foundation exists but is not wired to the status-only gateway; the rest remains incomplete.

## Reporting

Do not open a public issue containing a token, Telegram session, phone number, message content, deployment secret, or exploit detail. Revoke or rotate exposed credentials immediately, preserve only redacted evidence, and contact the repository owner privately through GitHub.
