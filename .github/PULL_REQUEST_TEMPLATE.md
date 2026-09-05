## Change and trust boundary

Describe the change, affected capabilities, and why it preserves `AGENTS.md` and `SECURITY.md`.

## Security verification

- [ ] Exact package/lock versions reviewed; release notes, migrations and security advisories checked (link evidence for auth/crypto/DB/MCP upgrades).
- [ ] `npm run verify` and the synthetic PostgreSQL OAuth check pass; no production credentials or Telegram data used.
- [ ] Authentication changes exercise real provider-issued tokens, PKCE/code replay, signed passkey user verification, revocation and both directions of account isolation.
- [ ] Public routes, origins/callbacks, owner/client allowlists, secrets, DB permissions and deployed artifacts reviewed.
- [ ] Residual risks, schema/key rotation, rollback and deployment/enrollment requirements documented.
- [ ] No automatic merge based only on updater/audit success; no relaxation of activation gates.

If a check does not apply, explain why. A checked box is not a substitute for test evidence or review.
