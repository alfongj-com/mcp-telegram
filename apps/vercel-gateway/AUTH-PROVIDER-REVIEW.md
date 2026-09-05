# Self-hosted Better Auth review — 2026-09-05

The owner requested open-source authentication without a mandatory hosted identity
vendor. This branch replaces Descope with exact-pinned `better-auth`,
`@better-auth/mcp`, `@better-auth/oauth-provider`, and `@better-auth/passkey` 1.7.2
(MIT), using ordinary PostgreSQL through `pg`. Auth has no Neon/Descope API
dependency. The separate inactive approval store still uses the Neon driver; this
is not a claim that the entire project is portable.

**Not an activated login service.** Production auth schemas/roles/keys, trusted owner
enrollment/recovery, browser sign-in/consent pages, and actual client registration
remain release gates. No email identity has been created or verified. Configured
login/consent URLs are reserved for that work, not working UI pages. Do not open
owner/client allowlists before those gates pass. Source migration does not modify
old deployments or delete the provisioned Descope integration.

## Implemented boundaries

- Work/personal have separate issuers, JWKS, encrypted signing keys, cookies, fixed
  DB schemas and distinct runtime-role configuration. Resource URLs remain
  `/mcp/work` and `/mcp/personal`. These are logical boundaries, not isolation from
  a compromised shared process or database administrator.
- Tokens require RS256, `typ=at+jwt`, exact issuer, singleton exact account audience,
  allowlisted `sub` and `client_id`, matching `azp`, `sid`, `jti`, `iat`, `exp`,
  and required scope. Maximum access lifetime: **300 seconds**. Proof-bound tokens
  are rejected; request-proof verification is not implemented.
- Every accepted MCP token also checks durable owner-session expiry/revocation,
  client enablement/scopes/PKCE/consent policy, resource enablement/scopes,
  client-resource linkage and matching consent. DB errors deny access. This does
  not cancel already-running requests or implement individual JWT revocation:
  token-only revocation is bounded by the five-minute expiry.
- Authorization code + S256 PKCE only, exact pre-registered callbacks and consent.
  DCR/CIMD, client/resource administration, machine grants, generic session JWT
  endpoints, signup, passwords, social login and account linking are disabled.
  There is no first-user-wins bootstrap or administrator fallback.
- Passkey hooks enforce the cryptographically verified user-verification flag
  before session creation or credential storage. Registration is not public.
  Upstream 1.7.2 sets `requireUserVerification: false` in both verifiers, and
  authentication options default to `preferred`; setting only
  `authenticatorSelection` is insufficient. Our wrapper returns `required`
  options and server-side hooks reject missing/false signed UV.
- Owner cookies are HttpOnly, secure on HTTPS, SameSite=Lax, one-hour lifetime,
  account-namespaced, with cookie-cache authentication disabled. Owner API writes
  require the canonical Origin and reject bearer authentication. Browser JSON
  omits the session token. OAuth consent does NOT approve a Telegram send.
- The HTTP wrapper allows only reviewed endpoints; checks origins, methods,
  clients/resources/grants before initialization; strips forwarding/IP headers;
  bounds JSON/form bodies to 32 KiB and five-second reads; normalizes errors; and
  prevents caching/framing. Logs are content-free.
- Rate limits use durable DB rows and a fixed private-account bucket, not a
  spoofable IP header. An attacker can exhaust that global bucket; edge protection,
  DB cleanup and load tests remain availability gates. Exact concurrent quota
  enforcement by the upstream rate limiter has not been established.

## Refresh is deliberately disabled

The [rotation advisory](https://github.com/better-auth/better-auth/security/advisories/GHSA-392p-2q2v-4372)
documents a now-fixed concurrent-redemption flaw. Separately, installed 1.7.2 still
has an `invalidate-family-race` TODO: multiple deletes in the invalidation
path are not atomic with concurrent token minting. This caveat is not a claim that
1.7.2 is affected by the advisory's original fixed vulnerability.

We expose neither `offline_access` nor refresh grants, and reject refresh at the
HTTP boundary. Agents must reauthorize after five minutes; actual Grok/ChatGPT
handling is unverified. Restore refresh only after source review and real PG tests
of rotation, replay, concurrent mint/revocation, scope narrowing and cross-account
rejection. Do not quietly lengthen access lifetimes to work around this limitation.

## Evidence and maintenance

- [Current MCP plugin](https://better-auth.com/docs/plugins/mcp), not the deprecated
  embedded plugin; [OAuth provider](https://better-auth.com/docs/plugins/oauth-provider).
- [Passkey hooks](https://better-auth.com/docs/plugins/passkey), checked against
  installed source. Tests use signed ES256 WebAuthn assertions with and without UV.
- [PostgreSQL adapter](https://better-auth.com/docs/adapters/postgresql). Runtime
  uses durable PG; tests inject isolated SQLite or explicit synthetic PG only.
- [Resource-widening advisory](https://github.com/better-auth/better-auth/security/advisories/GHSA-p2fr-6hmx-4528):
  reviewed newer implementation plus gateway resource/scope regression checks.

`npm test` exercises real provider discovery, consent, PKCE, JWT issuance, invalid
verifier/redirect/resource/scope, concurrent code redemption/replay, revocation and
both account directions. Synthetic SQL/authenticator tests are not real browser,
device or agent compatibility. `npm run test:auth:postgres` additionally exercises
migrations and code redemption using independent PG pools and account schemas.
The additional CI service/job is prepared locally with a digest-pinned PostgreSQL
image and no production secrets. Publishing that workflow change is pending GitHub
workflow permissions/browser access; the explicit live synthetic PG check has
passed manually. Existing CI runs the expanded default component suite.

Source typechecking remains strict. `skipLibCheck` applies to third-party
declarations: the current package family references unused Bun/Cloudflare types
and has unrelated declaration errors. It does not disable application checks or
runtime validation. Reassess this exception on upgrades.

## Remaining deployment and activation work

1. Review generated SQL offline. Provision separately owned schemas and DML-only
   runtime roles `telegram_auth_work` / `telegram_auth_personal`, without
   ownership/DDL, cross-schema access or admin memberships. Test actual grants,
   not just role names. Never migrate from HTTP, builds or imports.
2. Install distinct random 32-byte auth secrets and role-specific DB URLs using
   `sslmode=verify-full`, with no ambient `DATABASE_URL` fallback. Review Fluid
   Compute pool cleanup/ceilings. Rotating the auth secret can invalidate sessions
   and encrypted signing keys; plan key rotation/export/restore explicitly.
3. Implement trusted passkey enrollment, second-device/security-key recovery,
   browser login/consent and expiry/CSRF tests. Email may be an owner contact/label,
   not an authorization ID or mandatory email-delivery service.
4. Pre-register actual agents with exact callbacks and independent grants; test
   complete remote MCP flows before allowlisting. DCR/CIMD stay off unless a
   client needs them and the additional attack surface is separately reviewed.
5. Test migrations, revocation, backup/restore, quotas under contention,
   expired-row/key cleanup and alerts. Verify updater coverage of nested locks
   and CI image/action pins. Never auto-merge security-sensitive dependencies
   solely because an updater or audit passes.
6. Cut over an application-locked deployment and verify live challenges/metadata
   and denied requests. Then disconnect only this project's obsolete Descope
   resources/environment values; do not delete unrelated integration data.

See root `AGENTS.md`, `SECURITY.md`, and the PR checklist. Automatic updates do not
make risk assessment, upgrade testing or recovery automatic.
