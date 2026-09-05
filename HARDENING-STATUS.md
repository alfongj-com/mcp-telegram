# Hosted hardening checkpoint

Reviewed on 2026-09-05. This is a breaking security-foundation branch derived from upstream commit `8712a7a3f26263598d35276f8a05181a07f900fa`, not a usable Telegram connector yet.

## What can run now

The Vercel application contains a single status tool behind mandatory account-bound authentication. It has no Telegram credential, connection, message queue, or send path. The canonical production address is internet-reachable but denies every MCP caller because owner/client allowlists are empty. Vercel Standard Protection covers preview/deployment URLs, not that production address; earlier wording implying otherwise was incorrect. Real OAuth-provider compatibility is unresolved, and no deployment label makes the connector ready for real accounts.

The worker and nine-tool contract are implemented and tested separately. The worker CLI is unconditionally blocked before configuration, Keychain reads, or networking. There is no environment-variable bypass. Removing that gate requires a reviewed code change after the remaining release gates pass.

## Original audit findings

| Findings | Implemented containment or replacement | Remaining work |
| --- | --- | --- |
| F-01/F-02: arbitrary upload/download paths | Removed legacy runtime and all media-transfer tools; closed v1 schemas expose media metadata only | Any future media capability needs a new design/review |
| F-03/F-06: excessive authority and missing approval | Exact nine-tool contract; only a harmless status tool is publicly registered; encrypted, atomic approval/outbox foundation is synthetic-tested | No authenticated approval UI, read queue, or transaction-to-worker wiring yet |
| F-04: root Docker/systemd deployment | Removed both deployment paths | Separate unprivileged Mac worker identities and supervisor setup before activation |
| F-05: cross-wired accounts | Fixed account URLs/audiences, credentials, worker identity, expected Telegram ID, and account-specific locks | Live two-account OAuth and worker isolation tests |
| F-07: ambiguous recipients | Typed canonical peers; no display-name/bare-ID dispatch; actual message/reply peer checks | Chat/recipient policy must also be enforced by the future gateway/store |
| F-08/F-09: ambient environment and raw IPC | Removed local daemon/IPC and implicit worker dotenv loading; strict revalidation at the worker boundary | Implement the matching authenticated worker API |
| F-10/F-16: session and login exposure | Keychain-only secret source, bounded reads, strict state-directory checks, no MCP login/logout/QR/session tools | Trusted local enrollment, OS isolation, FileVault/Keychain operational checks |
| F-11/F-12/F-15: dependency/release drift | Removed stale Bun/binary/npm/registry publishing paths; private packages, exact locks, SHA-pinned CI, lifecycle-script-free Vercel installation | Future releases need their own reviewed provenance and publishing policy |
| F-13: resource exhaustion | Bounded schemas, pagination, caches, HTTP body memory/deadlines, serialized worker calls, lease watchdog | Durable quotas, rate limiting, monitoring and load/failure testing |
| F-14/F-17: sensitive outputs/errors | Strict minimal result schemas, untrusted-content labels, content-free logs and stable errors | Live log canaries and verification of each newly reachable dependency path |

Removed source and deployment artifacts remain recoverable in Git history. No unrelated user files or Telegram data were deleted.

## Issues found during implementation

- The initial HTTP size check buffered a whole request before rejecting it. It now reads into a fixed buffer, cancels over-limit streams immediately, honors aborts, and checks an absolute monotonic deadline even when empty chunks starve timers. Re-review extended the same guarantees to worker responses, with strict UTF-8 and exact content-length validation.
- Browser CORS now admits only exact configured origins and the reviewed SDK headers. It never grants cookie credentials or bypasses token verification. Bearer scheme matching follows HTTP's case-insensitive rule.
- Archived GramJS contained direct payload console logs and unreliable reconnect controls. The worker now pins `teleproto@1.229.0`; the focused source and migration review is in `apps/telegram-worker/DEPENDENCY-REVIEW.md`. Its registry signature is present, but no build attestation is published for that package itself.
- The prior deployed checkpoint provisioned Descope MCP Auth and Neon on Free plans. At the owner's request, this branch now replaces Descope with self-hosted Better Auth 1.7.2 and portable PostgreSQL auth. Issuers, cookies, signing keys and runtime DB roles/schemas are separate per account. Actual provider-issued consent/PKCE tokens are tested; owner enrollment/browser UI and real agent compatibility remain incomplete. The old deployment and integration are not migrated by a source commit.
- Review of Better Auth passkey source found that requesting user verification did not enforce it server-side. Explicit post-verification hooks now reject a cryptographically valid assertion lacking the signed UV flag. Real signed ES256 tests cover both outcomes. Refresh/offline access remains disabled because a separate refresh-family invalidation race is documented in the installed upstream source; five-minute token expiry is explicit, not hidden.
- Outbound text now rejects unpaired Unicode surrogates so serialization cannot silently alter approved text. Message IDs are restricted to Telegram's signed 32-bit range. Send status now has an explicit `unknown` outcome instead of suggesting an uncertain send failed and is safe to retry.
- The new atomic approval store passed real PostgreSQL concurrency and replay checks using synthetic records. Review also caught and fixed a retention foreign-key edge case: proposal tombstones must outlive their associated outbox records. Storage remains unreachable from HTTP and no application schema is installed.
- Deployment verification corrected a platform-protection assumption. Standard Vercel protection does not cover the canonical production address. The application remains deny-all and now short-circuits locked accounts before even fetching signing keys. No paid protection add-on or access grant was enabled.

## Verification

- Shared contracts: 27 tests, typecheck, compiled Node runtime smoke, build, audit pass.
- Gateway: 68 tests, typecheck, production build, audit and artifact checks pass locally for the Better Auth migration. The PostgreSQL CI service/job is prepared locally but not yet published: the Git connection lacks workflow scope and browser access needs the Mac unlocked. Existing CI still runs the expanded component suite; the PostgreSQL check has passed manually.
- The new live synthetic PostgreSQL OAuth check passed offline migrations, actual consent/PKCE/JWT issuance, cross-pool authorization-code replay, account isolation and owner-session revocation. Its two randomly named schemas were removed; application schemas were untouched.
- Worker: 53 tests, typecheck, compiled Node runtime smoke, build, audit pass.
- The explicit live Neon check passed account isolation, disabled defaults, concurrent approval/replay, rollback, decline, expiry, proposal quotas, unknown outcomes, and ciphertext/tombstone retention. Only random synthetic schemas were created and removed.
- All application dependency graphs currently report zero known npm advisories, including development dependencies.
- Gateway registry checks now verify 114 package signatures and 67 available attestations. Unchanged contracts/worker previously passed at 9/5 and 30/11. Coverage is not a guarantee about every dependency's build provenance.
- The read-only gateway artifact scan and source/import boundary checks must pass before deployment. Neither the Telegram worker nor the unconnected storage tests/migrations are part of the deployed HTTP surface.
- No real Telegram account, Keychain credential, real-owner/provider token or message data was used. New Better Auth tests issue actual signed tokens for synthetic identities only.

This is evidence for the stated checkpoint, not a claim of zero security issues. See `SECURITY.md` for all activation gates. Existing upstream `main`/old revisions remain unsafe for the intended primary-account use; use this branch only for development of the replacement.
