# Security Policy

## Trust Boundaries & Security Defaults

Hoprism is designed for private networks or deployments behind an authenticated HTTPS reverse proxy:

1. **Listen address & public exposure**
   - Docker Compose and the standalone binary listen on `0.0.0.0:9280` by default for local and LAN access.
   - Set `HOPRISM_BIND=127.0.0.1` (Compose) or `HOPRISM_LISTEN=127.0.0.1:9280` (binary) to bind loopback only.
   - On a public host, restrict port `9280` with a firewall or place it behind an HTTPS reverse proxy **before** completing first-run administrator setup.
   - When using the bundled `deploy/docker-compose.mihomo.yml` sidecar, note that the auto-generated controller secret is printed to container logs on first boot; set `HOPRISM_MIHOMO_SECRET` explicitly in production.

2. **Built-in multi-user authentication**
   - Create the initial admin account on first launch via the web setup screen; manage users and per-controller permissions in Settings.
   - Passwords are stored with bcrypt (cost 12, SHA-256 pre-hashed).
   - Sessions use HMAC-signed `HttpOnly`, `SameSite=Strict` cookies backed by `<HOPRISM_DATA>/session.key` (or explicit `HOPRISM_SESSION_SECRET`).
   - Login rate limiting honors `X-Forwarded-For` and `X-Forwarded-Proto` only from `HOPRISM_AUTH_TRUSTED_PROXY_CIDRS`.
   - Reset a forgotten password via `hoprism reset-password <username>` (reads `HOPRISM_PASSWORD` or stdin).

3. **Origin, CSRF & response headers**
   - Requests validate `Host`, `Origin`, and `Sec-Fetch-Site` against `localhost`, private/CGNAT IPs, or `HOPRISM_PUBLIC_ORIGIN` (comma-separated exact origins).
   - Untrusted domains and (when `HOPRISM_PUBLIC_ORIGIN` is set) unlisted public IP literals are rejected.
   - Writes require a matching `Origin`, `Sec-Fetch-Site: same-origin`, or `X-Hoprism-Request: 1` for non-browser API clients.
   - Conflicting `Origin` or `Sec-Fetch-Site: cross-site` requests are always rejected.
   - The read-only PAC URL is protected by its own capability token.
   - Responses set `Content-Security-Policy`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, and `X-Content-Type-Options: nosniff`.

4. **Encryption at rest**
   - Stored credentials are unencrypted by default, protected by `/data/hoprism.db` permissions (`0600`).
   - Set `HOPRISM_MASTER_KEY_FILE` (recommended, stored outside `/data`) or `HOPRISM_MASTER_KEY` (32-byte key or passphrase) to enable AES-256-GCM encryption for controller secrets, dae credentials, WebDAV passwords, and webhook secrets.
   - Passphrase keys and encrypted snapshots derive keys via PBKDF2-SHA256 (600,000 iterations).
   - Full `.sqlite` snapshots include user accounts (bcrypt hashes) and stored credentials; protect downloaded snapshots accordingly.

5. **SSRF & DNS pinning**
   - GeoIP, WebDAV, and webhook requests require HTTPS for public hosts.
   - Subscription and provider imports also accept plain HTTP, reject HTTPS downgrades, restrict redirects, and verify resolved addresses when dialing.
   - Private and Fake-IP ranges require an explicit trusted source policy; literal loopback latency probes require a matching trusted source entry.

6. **Script sandbox & redaction**
   - Enhancement scripts (`main(config, profileName)`) execute in an embedded QuickJS WASM sandbox with timeout and memory limits.
   - Structured logs and API error responses redact Bearer tokens and URL credentials.

## Enabling Encryption on an Existing Installation

1. Stop Hoprism and back up the entire data directory (including `session.key`).
2. Set `HOPRISM_MASTER_KEY_FILE` or `HOPRISM_MASTER_KEY` in `compose.override.yaml` or the service environment.
3. Run `hoprism encrypt-credentials` with the same `HOPRISM_DATA` directory (for Docker Compose, `api` is the service name for container `hoprism`: `docker compose run --rm api encrypt-credentials`).
4. Restart the service with the same key. An interrupted migration can be safely retried with that key.
5. Keep earlier backups protected separately; they retain their previous encryption state.

## Reporting a Vulnerability

Please do not open a public GitHub issue for security vulnerabilities.

Report issues privately through **GitHub Security Advisories** (`https://github.com/zhiyingzzhou/hoprism/security/advisories/new`) with:

- Affected version/commit and deployment setup (Docker / standalone, reverse proxy, topology)
- Minimal reproduction steps or proof of concept
- Impact summary (auth bypass, SSRF, XSS, secret exposure, etc.)
