# Hosted hardening checkpoint

Reviewed on 2026-08-31. This is a breaking security-foundation branch derived from upstream commit `8712a7a3f26263598d35276f8a05181a07f900fa`, not a usable Telegram connector yet.

## What can run now

The Vercel application contains a single status tool behind mandatory account-bound authentication. It has no Telegram credential, connection, message queue, or send path. Only a protected, locked test deployment is approved while real OAuth-provider compatibility is unresolved. Vercel automatically labels a project's first deployment as production; that platform label does not make this application ready for real accounts.

The worker and nine-tool contract are implemented and tested separately. The worker CLI is unconditionally blocked before configuration, Keychain reads, or networking. There is no environment-variable bypass. Removing that gate requires a reviewed code change after the remaining release gates pass.

## Original audit findings

| Findings | Implemented containment or replacement | Remaining work |
| --- | --- | --- |
| F-01/F-02: arbitrary upload/download paths | Removed legacy runtime and all media-transfer tools; closed v1 schemas expose media metadata only | Any future media capability needs a new design/review |
| F-03/F-06: excessive authority and missing approval | Exact nine-tool contract; only a harmless status tool is publicly registered; no direct send tool | Durable proposals/outbox and independent human approval UI are not implemented |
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

- The initial HTTP size check buffered a whole request before rejecting it. It now reads into a fixed buffer, cancels over-limit streams immediately, honors aborts, and checks an absolute monotonic deadline even when empty chunks starve timers. The same bounded reader protects authorization-server metadata.
- Browser CORS now admits only exact configured origins and the reviewed SDK headers. It never grants cookie credentials or bypasses token verification. Bearer scheme matching follows HTTP's case-insensitive rule.
- Archived GramJS contained direct payload console logs and unreliable reconnect controls. The worker now pins `teleproto@1.229.0`; the focused source and migration review is in `apps/telegram-worker/DEPENDENCY-REVIEW.md`. Its registry signature is present, but no build attestation is published for that package itself.
- Locally generated OAuth fixtures do not establish WorkOS's actual access-token claim shape. The current verifier's client/scope requirements remain fail-closed. A Vercel-native Descope MCP Auth integration was selected for evaluation on its Free plan, but requires owner consent and a reviewed provider adapter before use.

## Verification

- Shared contracts: 26 tests, typecheck, compiled Node runtime smoke, build, audit pass.
- Gateway: 39 tests, typecheck, production Next.js build, audit pass.
- Worker: 51 tests, typecheck, compiled Node runtime smoke, build, audit pass.
- All application dependency graphs currently report zero known npm advisories, including development dependencies.
- Registry signature checks passed: contracts 9 signatures/5 attestations; gateway 51/29; worker 30/11. These counts are installed-package coverage, not guarantees about every package's build provenance.
- Read-only gateway artifact scan checked 10 trace manifests, 963 traced files, and 161 code artifacts; no worker, Telegram, teleproto, or legacy-runtime matches were found.
- No real Telegram account, Keychain credential, provider access token, or message data was used in these tests.

This is evidence for the stated checkpoint, not a claim of zero security issues. See `SECURITY.md` for all activation gates. Existing upstream `main`/old revisions remain unsafe for the intended primary-account use; use this branch only for development of the replacement.
