# Security Policy

## Supported versions

The latest `2.x` release receives security fixes.

## Reporting a vulnerability

Please report security issues privately via GitHub Security Advisories
("Report a vulnerability" on the repository's Security tab) or by email to
security@novacortex.dev. Do not open a public issue for vulnerabilities. We aim to
acknowledge within 72 hours.

## Secure self-hosting

- **Secrets are generated**, not configured: the first start writes `secrets.json` and
  the admin token into the data directory with mode 0600. The server stops at startup
  when a secret file or the data directory has unsafe permissions or another owner.
- **Auth is locked down by default**: every data route requires a token (random,
  SHA-256–hashed; never stored in cleartext). The first admin token is printed once in
  the start log and stored in `<data>/admin-token`.
- **Network**: the container publishes one port (3001) for the Web UI, the REST API and
  the MCP endpoint. The database is embedded in the process and listens on no port. Put
  the port behind a TLS reverse proxy for internet exposure. `CORS_ORIGINS` is empty by
  default; set it only for browser origins on another site.
- **Embeddings/privacy**: embeddings are computed by a model inside the container by
  default, so no memory text leaves the server. Setting `EMBEDDING_URL` or
  `LLM_BASE_URL` sends memory text to that endpoint.
- **Never commit** `.env`, the data directory or a license key file (all are gitignored).

## Known hardening follow-ups (tracked)

- Default application-level rate limiting on the data plane (currently on auth/admin
  routes; rely on a reverse proxy for the rest).
- Asymmetric (ed25519) license signing to replace the HMAC scheme.
