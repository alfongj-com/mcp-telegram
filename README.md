# Secure hosted Telegram MCP

This fork is being rebuilt around a deliberately small security boundary for two fixed Telegram accounts: `work` and `personal`.

> **Important:** the upstream v1 server has been removed from this hardened branch. Its reviewed source remains recoverable in Git history, but it is not an approved deployment, package export, binary, Docker image, or default command. Do not run an earlier revision with a real Telegram session.

## Architecture

```text
Grok / ChatGPT
      |
      | public Streamable HTTP + OAuth 2.1
      v
Vercel gateway
  /mcp/work
  /mcp/personal
      |
      | outbound-only authenticated job polling
      v
Mac mini workers
  work worker       personal worker
  one MTProto owner one MTProto owner
```

Vercel is the public MCP resource server and approval/control plane. It never receives a Telegram API hash or session. A fixed-account worker on the Mac mini is the only process allowed to own each Telegram MTProto session.

## Version 1 capability policy

The eventual authenticated MCP surface is limited to:

- list/search/read chats and messages;
- read group/channel metadata and members;
- return metadata indicating that a message contains media, without transferring media bytes;
- propose a plain-text send or reply;
- inspect proposal/send status.

Every send/reply requires a separate, server-side human approval. There is no direct send tool. The account is fixed by the resource URL and OAuth audience; callers never provide an account selector.

Explicitly excluded from v1: media upload/download, filesystem or URL inputs, group/channel administration, contact or account mutation, privacy/session management, payments/Stars, stories, business features, calls, forwarding, editing, deleting, reactions, and login/logout MCP tools.

## Repository layout

- `apps/vercel-gateway/` — isolated MCP SDK v2 / Vercel resource server.
- `apps/telegram-worker/` — fixed-account Mac worker; no inbound listener.
- `packages/hosted-contracts/` — strict, versioned allowlist and wire schemas.
- Git history — upstream v1 provenance; the broad runtime itself is absent from this branch.

Each secure application has its own exact lockfile and verification commands. Run all checks from the repository root with:

```sh
npm run verify
```

## Deployment status

The first Vercel milestone intentionally exposes only an authenticated, read-only gateway status tool. It exists to verify OAuth discovery, audience isolation, protocol negotiation, and Grok/ChatGPT compatibility before any Telegram account or message data is connected.

This branch now uses **self-hosted Better Auth with portable PostgreSQL authentication**, not a mandatory hosted identity vendor. Work/personal grants, issuers, keys, cookies and DB role/schema configuration remain separate. See [the auth review](./apps/vercel-gateway/AUTH-PROVIDER-REVIEW.md) for the five-minute access-token limit, disabled refresh tokens, and pending trusted owner enrollment/login UI.

The earlier Vercel deployment is **status-only and denies all MCP access**. This source change does not itself migrate that deployment or remove the provisioned Descope integration. Telegram is disconnected and worker startup remains blocked. The production address is internet-reachable; Vercel Standard Protection covers preview/deployment URLs, not that address. The encrypted approval/outbox foundation is synthetic-tested but not wired to HTTP. Read jobs, the worker API, human approval UI, and live failure-injection tests remain. This is a security foundation, not a working connector yet.

[AGENTS.md](./AGENTS.md) and the PR checklist require advisory/source review, exact compatible auth pins, real provider/PostgreSQL tests, and documented migration/recovery plans for dependency updates. An updater opening a PR is not sufficient evidence to merge it.

See [SECURITY.md](./SECURITY.md) for the trust boundaries and release gates.

## License and provenance

This fork derives from [`mcp-telegram/mcp-telegram`](https://github.com/mcp-telegram/mcp-telegram) under the MIT license. Git history and `CHANGELOG.md` preserve upstream provenance.
