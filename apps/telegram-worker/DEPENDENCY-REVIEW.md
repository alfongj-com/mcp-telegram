# Telegram transport dependency checkpoint

Reviewed 2026-08-31. This is a targeted migration review, not a proof that the library or Telegram integration has no vulnerabilities. The worker's entry point remains unconditionally `ACTIVATION_BLOCKED` before any account configuration, Keychain read, or network operation.

## Migration decision

The former exact dependency, `telegram@2.26.22`, is marked archived in npm's metadata. Reviewing the installed package found:

- `client/dialogs.js` directly logged a whole message on message-initialization failure, even with the library logger disabled.
- `tl/api.js` directly logged serialization type errors containing the offending value.
- `network/MTProtoSender.js` assigned `autoReconnect` but did not consult it in its reconnect path. A scheduled reconnect/retry therefore undermined an application-level assumption that disabling reconnect fences old work.

The worker now pins `teleproto@1.229.0` exactly, following the maintainer's [migration documentation](https://docs.teleproto.dev/migrating-from-gramjs). The published package identifies [sanyok12345/teleproto](https://github.com/sanyok12345/teleproto) as its source repository and reports git head `9b0ebd11151af3e362842b826e704e97ab398fa5`.

The published [1.229.0 package archive](https://registry.npmjs.org/teleproto/-/teleproto-1.229.0.tgz) was inspected without installation or execution first; installation then used disabled lifecycle scripts. npm's package metadata contains no install scripts for this release. The worker lockfile records its SHA-512 integrity value and all transitive versions.

## Verified narrow improvements

- Inspected equivalent dialog, user, message, runtime serializer, and sender paths no longer directly print payloads. Dialog failure logging goes through the disabled logger.
- The actual installed sender checks `autoReconnect === false`, marks its lifecycle dead, and rejects queued/pending requests. Its explicit disconnect also rejects pending and subsequently queued work.
- Offline tests instantiate that real sender with an inert connection and test disabled reconnect, pending-work cancellation, refusal of later sends, and suppression of error payload logs. A real serializer regression test rejects malformed text without direct console output.
- The adapter still avoids high-level dialog/message initialization by using narrow raw dialog requests. It validates returned peers, validates reply context, bounds in-memory caches, disables link previews, and never supplies an `allowPaidStars` authorization.
- Shared-contract validation, explicit lease/deadline checks, independent heartbeat watchdogs, and account-specific HMAC receipts remain outside the Telegram dependency.
- The migration needed a new required `unreadPollVotesCount` field in mock dialog fixtures for the newer schema. This field is not exposed through the v1 metadata contract.

## Verification result

Type checking, 51 mocked/offline tests, compiled build, and Node.js runtime imports passed. npm advisory audit reported zero vulnerabilities. `npm audit signatures` verified 30 registry signatures and 11 attestations in the installed dependency tree. The teleproto package itself advertises a registry signature but no build provenance attestation; registry signing must not be described as independent verification that its published artifact was built from the claimed source commit.

## Gates still open

- A maintained package is still privileged code handling full-account sessions. This narrow review does not cover its whole protocol implementation, cryptography, supply chain, or future releases. Keep the exact pin and review updates deliberately.
- Real network lifecycle races, Telegram acceptance around expiry, session migration compatibility, crash/retry behavior, and sleep/wake recovery need controlled end-to-end testing before activation. No real Telegram account was contacted here.
- Durable account/lease/job fencing and a single-use human approval authority do not exist in the current status-only gateway. Do not replace these with trust in a job payload or a client-side approval annotation.
- Account-wide permissions belong to a Telegram session, not to this tool allowlist. Theft of that session or compromise of the worker host can bypass the application's narrow operations.
