# Hosted v2 verification

Run the full fail-closed verification gate from the repository root:

```sh
npm run verify
```

That command verifies the repository quarantine/import boundary, then type-checks, tests, builds, and audits each isolated hosted package using its exact lockfile.

The deployable test suites must remain hermetic. They do not use Telegram credentials, sessions, OAuth tokens, a live authorization server, or network access. JWT tests use an ephemeral local signing key; Telegram adapter tests use injected fakes.

Before any real Telegram account is enrolled, the additional manual release gates in `SECURITY.md` are mandatory, including OAuth discovery checks against the stable production URL and a live burn-in with a dedicated low-risk Telegram account.

The legacy runtime and its tests are absent from this branch. They remain available in Git history for provenance and are not part of the hosted v2 release gate.
