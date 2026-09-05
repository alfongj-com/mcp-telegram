# Descope adapter checkpoint — 2026-09-05

The previous status gateway assumed WorkOS `client_id`, `openid`, and an origin-only issuer. Those were fixture assumptions, not evidence of a working provider. They have been replaced, not silently accepted as compatible with Descope.

## Verified configuration, not yet verified login

Vercel Marketplace provisioned the Free `telegram-mcp-auth` integration. Its default generic issuer advertised `full-access`; that metadata alone did not establish least-privilege MCP resources. Two separate MCP Servers were created with `mcp:read` mandatory and `mcp:propose` optional. CIMD and DCR remain disabled and there are no application grants or allowlisted identities.

Public discovery was fetched successfully for both servers:

- Project: `P3ItymEG1A2aKBJBhSqTj8bcrcyQ`
- Work: `RS3Iu0LUBZYJWWNRbZRK0Ol3jiOGC`
- Personal: `RS3Iu1MbqdEbzBfFLWIUpzy4BrEeN`

These are public identifiers, not credentials. Both live documents advertise the expected separate full issuer, the same project JWKS URL, both intended scopes, authorization-code flow, and S256 PKCE. No Telegram credentials, real OAuth bearer token, or message content was involved.

## Source-backed adapter choices

- [Descope discovery documentation](https://docs.descope.com/agentic-identity-hub/core-components/mcp-servers/discovery-url) specifies per-server issuers and project-shared signing keys. Signature validation alone therefore cannot isolate accounts; the issuer and resource audience are both mandatory.
- [Descope's own bearer middleware](https://github.com/descope/mcp-express/blob/main/src/middleware/bearerAuth.ts) uses signed `azp` for the OAuth client identity and `scope` for permissions. This gateway uses that profile without accepting client-supplied identity substitutes.
- [Registration documentation](https://docs.descope.com/agentic-identity-hub/mcp-servers/registration-methods) distinguishes automatic registration from pre-registration. The latter needs an explicit resource policy. Registration is not a substitute for this gateway's owner/client allowlists.

## Still required before public activation

1. Choose and verify the owner's login identity; console-admin SSO is not an MCP-user login.
2. Register the actual target client with exact callbacks, explicit user consent, short-lived access tokens, and PKCE. Any automatic registration change must be reviewed; don't auto-allowlist newly registered clients.
3. Verify an actual signed token's subject, authorized party, type, issuer, audience shape, lifetime, and scopes without exposing the token in logs or Git. A singleton audience array is allowed; additional project/resource audiences are not.
4. Exercise discovery, code exchange, refresh, revocation, and both account grants with the real agent. Test cross-account, wrong-client, missing-scope, expired, and revoked credentials.
5. Configure independent human browser authorization for approvals. MCP tokens must never authorize the approval endpoint, and an owner session alone must not approve without an explicit CSRF-protected action over the exact immutable payload.

All local JWT tests use generated signing keys. Passing them verifies enforcement logic, not Descope or Grok end-to-end compatibility.
