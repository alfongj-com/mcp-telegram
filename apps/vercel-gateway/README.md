# Vercel Telegram MCP gateway

Two fixed resources: `https://YOUR_DOMAIN/mcp/work` and `/mcp/personal`.

**Current source checkpoint:** self-hosted Better Auth replaces Descope. Only
`telegram_gateway_status` is registered; it cannot access Telegram. Empty
owner/client allowlists deny all access and the worker remains blocked. New owner
enrollment, login/consent pages and production DB roles/keys are not provisioned.
The earlier locked Vercel deployment is a separate checkpoint, not evidence this
source has been deployed or that an agent can sign in.

## Authentication

Work/personal have separate issuer paths `/api/auth/work` and
`/api/auth/personal`, keys, cookie namespaces and PostgreSQL schemas/roles.
No hosted auth subscription or Descope project is required by this source.

Bearer verification enforces RS256, `at+jwt`, exact issuer/account audience,
allowlisted owner and signed client identity, required scopes and a five-minute
maximum lifetime. Durable checks reject revoked sessions, disabled clients or
resources, removed resource links and withdrawn consent. Errors deny access.

`mcp:read` is required; `mcp:propose` is optional and never means permission to
send or approve. No proposal tool is active. Owner APIs reject agent bearer tokens.
Passkey verification, origin/CSRF checks and PKCE are enforced server-side.
Signup, password recovery, account linking, DCR/CIMD and machine grants are disabled.

**Refresh tokens are currently disabled.** Agents must reauthorize after five
minutes; their actual behavior has not been tested. Read
[AUTH-PROVIDER-REVIEW.md](./AUTH-PROVIDER-REVIEW.md) for the upstream caveat,
verification evidence and remaining enrollment/deployment work.

## Routes

| Route | Purpose |
| --- | --- |
| `/mcp/work`, `/mcp/personal` | Account-bound Streamable HTTP |
| `/.well-known/oauth-protected-resource/mcp/{account}` | RFC 9728 discovery |
| `/.well-known/oauth-authorization-server/api/auth/{account}` | Path-aware issuer metadata |
| `/api/auth/{account}/jwks` | Separate signing keys |
| `/api/auth/{account}/…` | Reviewed OAuth/owner endpoint allowlist |
| `/healthz` | Basic configuration only, not DB/login/Telegram readiness |

Issuer metadata/key routes return a generic unavailable response until their
backend is provisioned. Login/consent URLs are reserved, not implemented UI.
URLs never derive from caller-controlled Host/forwarding headers.

## Configuration

Use [.env.example](./.env.example). Each account needs its own
`MCP_WORK_AUTH_SECRET` / `MCP_PERSONAL_AUTH_SECRET` and
`MCP_WORK_AUTH_DATABASE_URL` / `MCP_PERSONAL_AUTH_DATABASE_URL`.
Use distinct cryptographically random 32-byte base64url secrets, verified TLS
(`sslmode=verify-full`), reviewed offline migrations, and DML-only runtime roles
named `telegram_auth_work` and `telegram_auth_personal`.

`MCP_PUBLIC_ORIGIN` is the fixed HTTPS origin. Owner allowlists contain stable
enrolled user IDs, not emails. Client allowlists contain pre-registered OAuth
client IDs, not self-reported MCP client names. Missing lists deny everyone before
key lookup. No admin `DATABASE_URL` fallback exists. Do not populate allowlists to
work around incomplete setup.

No Telegram API hash, session, phone, QR, login code or 2FA secret belongs in Vercel.

## Verification

Node 22; exact locks and no lifecycle scripts:

```sh
npm ci --ignore-scripts
npm run verify
```

The explicit `npm run test:auth:postgres` check uses
`AUTH_TEST_DATABASE_URL` for a dedicated synthetic-test database, or
`AUTH_TEST_LOCAL_POSTGRES=1` for the planned job-local CI service. Publishing the
additional CI workflow job is pending; its manual PG check passed. It never falls back to
production environment values. It creates/removes random schemas only, testing
real issuance, cross-pool code replay and account/session isolation. Default unit
tests use ephemeral SQLite and real provider-issued JWTs/signed WebAuthn assertions.

## Inactive Telegram storage foundation

[STORAGE-REVIEW.md](./STORAGE-REVIEW.md) covers encrypted approval/outbox data and
the separately invoked `scripts/check-storage.ts` synthetic check. That store is
not wired to HTTP. Human send approval, read jobs, worker API/leases, runtime grants
and retention remain release gates.

## Deployment and request limits

Vercel Root Directory: `apps/vercel-gateway`, Next.js, Node 22.x. Use the stable
production domain for resource/issuer/passkey RP URLs. Standard protection covers
preview/deployment URLs, not the public production address; application auth must
enforce denial independently. Do not remove Descope's provisioned integration
until a reviewed cutover verifies the replacement.

MCP POSTs require uncompressed JSON, at most 256 KiB and five-second bounded reads.
Auth JSON/form bodies are capped at 32 KiB. Exact-origin CORS never grants MCP
cookie credentials. Responses are no-store; errors and logs omit credentials and
upstream details. Secrets, tests, migrations and offline scripts are excluded from
deployment upload.
