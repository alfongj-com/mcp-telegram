# Vercel Telegram MCP gateway

This isolated Next.js application serves two account-bound MCP resources:

- `https://YOUR_DOMAIN/mcp/work`
- `https://YOUR_DOMAIN/mcp/personal`

**Current checkpoint:** only `telegram_gateway_status` is registered. It cannot access Telegram. Owner/client allowlists are empty and the worker is unconditionally disabled. Vercel Standard Protection protects preview/deployment URLs, not the canonical production address: that address is internet-reachable but denies all MCP callers at the application boundary. Descope and Neon have been provisioned, but a real provider-issued login and Grok compatibility have not passed yet.

## Authentication

Each account has a separate Descope MCP Server, issuer, protected-resource URL, and owner/client allowlist. The US Descope project supplies signing keys at a fixed, derived URL. The generic `DESCOPE_ISSUER` injected by Marketplace is deliberately ignored.

The verifier requires:

- RS256 signature and the exact account-specific issuer;
- exactly one audience equal to the complete account endpoint (string or singleton array);
- integer `iat`/`exp`, expiry, plausible issue time, and a maximum one-hour lifetime;
- signed `sub` and `azp` matching explicit account allowlists;
- `mcp:read` scope (`openid` alone grants nothing).

`mcp:propose` is advertised as an optional, separate permission. It is not permission to send or approve. No proposal tool is active yet. Conflicting `azp`/`client_id`, multiple audiences, other JWT profiles, and malformed scopes are rejected. Self-reported MCP `clientInfo` is never authorization evidence.

See [AUTH-PROVIDER-REVIEW.md](./AUTH-PROVIDER-REVIEW.md) for source evidence and live-test gaps. Do not relax a failed claim check just to make a client connect.

## Routes

| Route | Purpose |
| --- | --- |
| `/mcp/work`, `/mcp/personal` | Account-specific Streamable HTTP endpoints |
| `/.well-known/oauth-protected-resource/mcp/work` | Work RFC 9728 metadata |
| `/.well-known/oauth-protected-resource/mcp/personal` | Personal RFC 9728 metadata |
| `/healthz` | Configuration readiness, not Telegram connectivity |

Clients discover the corresponding Descope issuer directly. The old, ambiguous single-issuer AuthKit proxy has been removed. No metadata URL is derived from caller-controlled forwarding headers.

## Configuration

Use `.env.example` as a template. Required configuration:

| Variable | Meaning |
| --- | --- |
| `MCP_PUBLIC_ORIGIN` | Stable HTTPS origin, without a path/query/credentials |
| `DESCOPE_PROJECT_ID` | US-region Descope project identifier |
| `MCP_WORK_DESCOPE_SERVER_ID` | Work MCP Server identifier |
| `MCP_PERSONAL_DESCOPE_SERVER_ID` | Different personal MCP Server identifier |
| `MCP_WORK_ALLOWED_SUBJECTS`, `MCP_PERSONAL_ALLOWED_SUBJECTS` | Exact signed subject allowlists |
| `MCP_WORK_ALLOWED_CLIENT_IDS`, `MCP_PERSONAL_ALLOWED_CLIENT_IDS` | Exact signed `azp` allowlists |
| `MCP_ALLOWED_ORIGINS` | Optional exact browser origins |

Missing or empty allowlists deny everyone before any signing-key fetch; they never mean unrestricted access. Missing/malformed provider or origin configuration returns `503`. Non-HTTPS public origins are allowed only on loopback in development/test mode.

Marketplace-injected `DATABASE_URL` is used only by explicit storage checks at this checkpoint. No HTTP handler imports the storage layer. Never place a Telegram API hash, session, phone number, login code, QR token, or 2FA password in Vercel.

## Storage foundation

[STORAGE-REVIEW.md](./STORAGE-REVIEW.md) documents the encrypted payload format, atomic single-use approval/outbox migration, and synthetic PostgreSQL tests. This is not an active approval or queue service: browser authentication, transaction-to-worker wiring, runtime least-privilege DB roles, lease management, and scheduled retention remain release gates.

## Verification and deployment

Use Node.js 22 and exact dependencies without lifecycle scripts:

```sh
npm ci --ignore-scripts
npm run verify
```

An explicit, synthetic live storage check requires a dedicated provisioned database. It creates a random test schema and removes that schema on exit; it never enables an application account:

```sh
node --env-file=.env.production.local --import tsx scripts/check-storage.ts
```

Vercel project settings: Root Directory `apps/vercel-gateway`, Next.js, Node 22.x. CLI deployments run from this directory. Keep Standard Deployment Protection enabled for preview/deployment URLs, but do not mistake it for production-domain authentication. The application must independently deny access until actual provider/client login is verified. Resource URLs always use the stable production domain, never changing preview URLs.

## Request protections

Authentication precedes tool execution. Bearer headers are strictly bounded, browser origins are exact allowlists, and CORS never permits cookies. POST requests require uncompressed JSON and a fixed 256 KiB body limit with a five-second absolute deadline. MCP responses are `no-store`. Unneeded subscription streams are disabled. Errors do not serialize tokens, JWT claims, message content, or upstream exceptions. Local secrets, migrations, test scripts, and Marketplace-generated editor assistance are excluded from deployment upload.
