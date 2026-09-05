# Hosted v2 verification

Run the full fail-closed verification gate from the repository root:

```sh
npm run verify
```

That command verifies the repository quarantine/import boundary, then type-checks, tests, builds, and audits each isolated hosted package using its exact lockfile.

The default component suites remain hermetic: no real Telegram credentials, real-owner sessions/tokens, remote authorization service or network access. Better Auth tests instantiate the actual provider against ephemeral SQLite, issue OAuth tokens for synthetic identities, and verify signed WebAuthn assertions. JWT enforcement tests also use ephemeral local signing keys; Telegram adapters use injected fakes. Dependency audits need registry access separately.

Authentication changes also require `npm --prefix apps/vercel-gateway run test:auth:postgres`. The planned CI job uses a digest-pinned PostgreSQL container and synthetic credentials, never production secrets. Its workflow change is currently local-only pending GitHub workflow permission/browser access; do not assume a green CI run includes it yet. For the manual check, supply `AUTH_TEST_DATABASE_URL` for a dedicated test database with verified TLS. The check never falls back to ambient `DATABASE_URL`, creates only random `telegram_auth_test_...` schemas, and removes exactly those schemas afterward. It covers offline migration ordering, real consent/PKCE/JWT issuance, cross-pool authorization-code replay, account isolation and session revocation. Removal is limited to disposable synthetic records, not application data.

The suite does not prove browser UI, actual hardware passkeys, owner recovery, production role grants, Grok/ChatGPT compatibility or refresh-token safety. Refresh is disabled; see `apps/vercel-gateway/AUTH-PROVIDER-REVIEW.md`. `AGENTS.md` and the PR checklist specify required dependency-upgrade review.

Before any real Telegram account is enrolled, the additional manual release gates in `SECURITY.md` are mandatory, including OAuth discovery checks against the stable production URL and a live burn-in with a dedicated low-risk Telegram account.

The legacy runtime and its tests are absent from this branch. They remain available in Git history for provenance and are not part of the hosted v2 release gate.

An explicit synthetic Neon integration check is separate from the hermetic unit suite. See `apps/vercel-gateway/STORAGE-REVIEW.md`. It creates and removes a randomly named test schema; it does not install the application migration or enable either account. Never run it with Telegram message fixtures. Its test script is included in TypeScript checking and excluded from deployment upload.
