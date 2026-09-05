# Durable approval foundation — 2026-09-05

The Free Vercel-managed Neon resource `telegram-mcp-jobs` is provisioned in `iad1`. No application tables are installed yet. The current status-only HTTP handlers do not import this storage code, and no Telegram data has entered the database.

## Implemented and tested

- AES-256-GCM, independent account master keys, random 96-bit nonces, and authenticated account/purpose/record-ID context. HKDF separates encryption and keyed identity pseudonyms. Ciphertexts cannot be transplanted between accounts, records, or purposes.
- Strict key/ciphertext sizes and encoding; no plaintext or crypto/SQL exception details in errors. Keys are never stored in PostgreSQL. No production keys have been generated yet.
- An offline migration with disabled-by-default account rows, composite account/object keys, immutable proposal insertion, bounded lifetimes, unique approval and Telegram random IDs, and PUBLIC privileges revoked.
- Per-account row locks serialize approval, decline, and durable proposal quotas. Approval consumes the pending proposal and inserts one outbox entry in one transaction. Constraint failures roll back the entire decision. Replay cannot replace a persisted random ID.
- Six proposals per account per minute, at most twelve unexpired pending proposals, and explicit expiry/decline handling. These are proposal quotas, not yet general MCP request or worker rate limits.
- A retention function clears ciphertext five minutes after expiry and keeps seven-day metadata tombstones. Expired executing sends become `unknown`, never automatically requeued.

The live synthetic test exercised eight concurrent approvals (exactly one succeeded), cross-account and changed-digest rejection, replay, rollback after a duplicate random ID, decline, expiry, concurrent quota enforcement, uncertain outcome preservation, and ciphertext purge. Its random test schema was removed afterward. No real message was sent or read.

## Remaining release gates

This migration is **not** an active send service. It does not verify a browser identity or HMAC receipt itself: those checks belong to the still-unwired authenticated approval service and worker. Database parameters must come from validated shared contracts and authenticated server context, not raw requests.

Before connecting it:

1. Provision least-privilege runtime DB roles distinct from the migration owner. Runtime cannot perform DDL, and only the approval service may consume proposals.
2. Add the exact-payload browser review, independently authenticated approval authority, CSRF/replay protection, signing-key provisioning, and deployment-safe secret rotation.
3. Implement read jobs, account-bound worker API credentials, durable worker leases/fencing, and start/completion/failure transitions. An ambiguous send must remain visibly unknown; never mint a new random ID on retry.
4. Recheck account/client revocation and peer policy when dispatching, not only at proposal creation.
5. Schedule and verify retention, including backups/PITR behavior; this SQL function does not run automatically. Ciphertext retention in provider backups is distinct from live-table deletion.
6. Run the database race/failure checks in isolated CI storage as well as live pre-release checks. The ordinary unit suite currently tests encryption but does not provision a database.
7. Measure whole-response and storage bounds, read quotas, fair polling, outage recovery, log redaction, and cost controls before exposure.

The database is not a trust anchor for plaintext: a compromised application with the account keys can decrypt payloads. Per-account encryption narrows a database-only disclosure but does not make a compromised gateway safe.
