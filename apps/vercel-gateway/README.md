# Vercel Telegram MCP gateway compatibility spike

This nested Next.js application proves the remote MCP and OAuth boundary before any Telegram session is connected. It deploys as a Vercel project with two isolated protected-resource URLs:

- `https://YOUR_DOMAIN/mcp/work`
- `https://YOUR_DOMAIN/mcp/personal`

It exposes exactly one harmless read-only tool, `telegram_gateway_status`. The tool only confirms that MCP protocol negotiation and authentication work. It cannot read, search, send, reply, administer, upload, download, or otherwise access Telegram.

**Deployment checkpoint:** only a protected, locked preview is approved at present. OAuth tests use locally signed fixtures, not an enrolled provider or a real Grok login. WorkOS's published Connect access-token schema does not currently establish the `client_id` and `scope` claims required by this verifier. Do not remove those checks to make a token pass. A native Descope MCP Auth integration is being evaluated, but provisioning is waiting on the owner's Marketplace consent; it is not installed or wired into this code. It requires a reviewed provider adapter and a no-data live compatibility test before any public activation.

## Why this is a separate app

Telegram client sessions need a durable, stateful worker. Vercel Functions are a good fit for an authenticated, stateless MCP gateway, but they are not the place to store Telegram session material or maintain Telegram's long-lived connection. A later phase can connect this gateway to the separately authenticated worker contract in `src/backend/types.ts`.

No Telegram API ID, API hash, phone number, login code, 2FA password, or session string belongs in this Vercel project.

## Routes

| Route | Purpose |
| --- | --- |
| `/mcp/work` | Work-account Streamable HTTP MCP endpoint |
| `/mcp/personal` | Personal-account Streamable HTTP MCP endpoint |
| `/.well-known/oauth-protected-resource/mcp/work` | RFC 9728 metadata for the work resource |
| `/.well-known/oauth-protected-resource/mcp/personal` | RFC 9728 metadata for the personal resource |
| `/.well-known/oauth-authorization-server` | Compatibility proxy to AuthKit's authorization-server metadata |
| `/healthz` | Configuration-only readiness check; it exposes no secrets |

The work and personal endpoints are different OAuth resources and require tokens whose single `aud` claim exactly matches the requested endpoint. A token for one account is rejected by the other even when the same user and agent are allowed to connect to both.

## AuthKit design reference (not a verified activation guide)

1. Create or select a WorkOS environment and configure its custom AuthKit domain.
2. In **Connect → Configuration**, enable Client ID Metadata Document (CIMD). Enable Dynamic Client Registration (DCR) as a compatibility fallback for clients that do not yet support CIMD.
3. Add both canonical production MCP URLs as Resource Indicators:
   - `https://YOUR_DOMAIN/mcp/work`
   - `https://YOUR_DOMAIN/mcp/personal`
4. Do not use a changing Vercel preview URL as a Resource Indicator. Bind a stable production domain first.
5. Decide whether to set a default Resource Indicator. A default helps clients that omit the OAuth `resource` parameter, but it can only default to one account. Such clients cannot safely select both accounts; prefer clients that implement resource indicators.
6. Bootstrap without weakening the verifier: put known-invalid placeholders in the allowlists, start one authorization from the target agent, and let AuthKit complete login/client registration. The final MCP call will be denied, as intended. Read the newly created WorkOS user ID and registered OAuth `client_id` in the WorkOS dashboard, replace the placeholders with those exact values, and redeploy. Never log or decode a bearer token to discover them. The same reviewed values may appear in both lists if one user or agent legitimately needs both accounts.

The current verifier requires all of the following; their end-to-end availability must still be established with the chosen provider:

- RS256 signature from the issuer's `oauth2/jwks` endpoint
- exact issuer
- exact, single account-specific audience
- non-expired `exp` and plausible `iat`
- exact subject allowlist membership
- exact OAuth client ID allowlist membership
- `openid` scope

The OAuth client's self-reported MCP `clientInfo` is never treated as an identity or authorization signal.

## Environment variables

Copy `.env.example` to `.env.local` for local development and configure the same values in Vercel's Production environment:

| Variable | Meaning |
| --- | --- |
| `MCP_PUBLIC_ORIGIN` | Stable HTTPS origin only, with no path, query, fragment, or credentials |
| `MCP_AUTH_ISSUER` | AuthKit HTTPS issuer origin |
| `MCP_WORK_ALLOWED_SUBJECTS` | Comma-separated exact user IDs allowed to reach the work endpoint |
| `MCP_PERSONAL_ALLOWED_SUBJECTS` | Comma-separated exact user IDs allowed to reach the personal endpoint |
| `MCP_WORK_ALLOWED_CLIENT_IDS` | Comma-separated exact OAuth client IDs allowed for work |
| `MCP_PERSONAL_ALLOWED_CLIENT_IDS` | Comma-separated exact OAuth client IDs allowed for personal |
| `MCP_ALLOWED_ORIGINS` | Optional comma-separated browser origins; server-to-server clients normally omit `Origin` |

The application fails closed with `503` when required configuration is missing. Never put real values in `.env.example` or commit `.env.local`.

## Local verification

Use Node.js 22:

```sh
npm ci
npm run typecheck
npm test
npm run build
npm audit --omit=dev
```

For a manual local run, set a localhost `MCP_PUBLIC_ORIGIN` and start `npm run dev`. Production mode rejects plaintext origins; only loopback development/test origins may use HTTP.

## Vercel project settings

Import the repository as a new Vercel project and set:

- **Root Directory:** `apps/vercel-gateway`
- **Framework Preset:** Next.js (normally detected automatically)
- **Node.js:** 22.x
- **Fluid Compute:** enabled by `vercel.json`
- **Production environment variables:** all required variables above

Keep Deployment Protection enabled for previews. The OAuth Resource Indicators and `MCP_PUBLIC_ORIGIN` must point only at the stable production domain, not a protected preview URL.

## Implemented boundary protections

- dependency versions are exact and committed through a nested lockfile
- authentication is required before MCP messages reach tools
- work/personal resources, audiences, metadata, handlers, and allowlists are static and separate
- no dynamic account path or caller-selected Telegram account
- strict bearer JWT syntax and bounded authorization headers
- exact Origin allowlist when an Origin header is present
- exact-origin CORS/preflight without cookies; HTTP Bearer scheme matching is case-insensitive
- JSON-only, uncompressed POST bodies, canceled immediately over 256 KiB or after a five-second absolute read deadline
- no-store and defensive response headers on the MCP surface
- fixed, timeout-bounded AuthKit metadata proxy with issuer and endpoint validation
- errors never serialize tokens, claims, JOSE errors, or upstream response bodies
- Vercel installs the exact lock with dependency lifecycle scripts disabled; local environment files are excluded from upload

This spike deliberately does **not** claim that Telegram access is production-ready. The next phase still needs a durable worker, secret/session storage, a mutually authenticated gateway-to-worker channel, account-specific read/search tools, media-presence metadata without download, and a human approval mechanism for every send/reply operation.
