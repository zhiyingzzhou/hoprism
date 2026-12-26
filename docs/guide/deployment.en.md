# Deployment, Reverse Proxy, Auth & Backups

English deployment guide for Hoprism. Chinese version: [`deployment.md`](deployment.md).

## 1. Deploy Hoprism

### Docker Compose (Recommended)

Download `hoprism-docker-vX.Y.Z.zip` from [GitHub Releases](https://github.com/zhiyingzzhou/hoprism/releases) (contains pinned `docker-compose.yml`, `docker-compose.mihomo.yml`, and `env.example`), unpack it, and start:

```sh
cp env.example .env
docker compose up -d
```

From a source checkout, use [`deploy/docker-compose.yml`](../../deploy/docker-compose.yml):

```sh
docker compose --project-directory . -f deploy/docker-compose.yml up -d
```

- Listens on **`0.0.0.0:9280`** by default. Set `HOPRISM_BIND=127.0.0.1` in `.env` if only a local reverse proxy should reach the container.
- Data is stored in the `hoprism-data` named volume (`/data`) and snapshots in `hoprism-backups` (`/backups`).
- If switching to host bind mounts (`HOPRISM_PANEL_DATA=./hoprism-data`, `HOPRISM_PANEL_BACKUPS=./hoprism-backups`), the container runs as UID/GID `65532`:

```sh
install -d -m 700 -o 65532 -g 65532 ./hoprism-data ./hoprism-backups
```

### Standalone Binary & systemd (Linux)

Create a dedicated system user and place the binary in a directory writable by `hoprism` if you want in-app self-updates:

```sh
sudo useradd -r -s /sbin/nologin hoprism
sudo install -d -o hoprism -g hoprism /opt/hoprism /etc/hoprism
sudo install -m 0755 -o hoprism -g hoprism ./hoprism /opt/hoprism/hoprism
```

Create `/etc/systemd/system/hoprism.service`:

```ini
[Unit]
Description=Hoprism Proxy Dashboard
After=network-online.target

[Service]
Type=simple
User=hoprism
Group=hoprism
StateDirectory=hoprism
WorkingDirectory=/var/lib/hoprism
Environment=HOPRISM_DATA=/var/lib/hoprism
Environment=HOPRISM_BACKUPS=/var/lib/hoprism/backups
EnvironmentFile=-/etc/hoprism/hoprism.env
ExecStart=/opt/hoprism/hoprism
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

To enable one-click update & restart in the UI, add `HOPRISM_SELF_UPDATE_ENABLED=true` and `HOPRISM_SUPERVISED=true` to `/etc/hoprism/hoprism.env`.

### Upgrading

Back up the panel first. Retain the data and backup volumes, `session.key` and any external master key. Stop the panel before copying its SQLite data directory. A binary rollback cannot undo a database migration.

For a panel-only upgrade with the official Compose files, set `HOPRISM_IMAGE` in the existing project’s `.env` to the full target image tag. Keep the `-rc.N` suffix for a candidate. From that same directory, run the following commands to leave the core running.

```sh
docker compose pull api
docker compose up -d --no-deps api
```

Version checks honor `HTTPS_PROXY` and `NO_PROXY`. Without an explicit HTTPS proxy, Hoprism can use the primary Mihomo or Mihomo Smart controller’s proxy when its URL matches `HOPRISM_SUGGESTED_URL`. Some network failures trigger a direct retry. Package downloads still require access to the release assets.

- **In-app**: **Settings → Version & Updates** (works for both Docker via `hoprism-init` and supervised standalone binaries).

## 2. Connect a Proxy Core

### Existing Core (Mihomo / Mihomo Smart / sing-box (reF1nd) / Honk / dae)

| Where is the core running? | Controller URL | Notes |
| --- | --- | --- |
| Another Docker container | `http://<container-name>:9090` | Attach Hoprism to the same network: `docker network connect <net> hoprism` |
| Linux host (`127.0.0.1:9090`) | `http://127.0.0.1:9090` | Use `--network host` and `-e HOPRISM_LISTEN=127.0.0.1:9280` |
| macOS / Windows host or LAN | `http://host.docker.internal:9090` | Bind the core controller to a non-loopback address with a strong secret |

After connecting an existing Mihomo instance, open **Profiles** to see the proxy providers loaded by the controller. No import or config mount is needed. **Selected source** identifies the provider of the node selected in the home dashboard’s proxy group. **Reload file** reads a local file on the core. **Update subscription** fetches an HTTP provider from its remote source. Traffic and expiry each use controller data when available and fall back to labels from node names independently. These labels may be outdated and are never used to calculate a percentage.

Hoprism stores imported and locally created profiles separately. Global overrides and scripts take effect when you publish a profile. After publication, **Profiles** shows the active profile. You can still inspect its providers under **Proxies → Proxy Providers**.

Select **Proxy** when importing a URL to use the current controller’s proxy for the import and future updates. The panel must be able to reach its HTTP or mixed proxy port. The controller API port is for management only. A zero port is disabled. Check the suggested PAC address from the client device.

**Current configuration** shows the original YAML when available and runtime parameters otherwise. Register a trusted startup configuration when prompted for a baseline. Registration during a preview resumes that preview without activation. Clients of `GET /api/backends/{backend}/runtime-profile` should accept both a YAML string and an object containing `runtime`.

### Bundled Hoprism + Mihomo (`deploy/docker-compose.mihomo.yml`)

```sh
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.mihomo.yml -o docker-compose.yml
docker compose up -d
docker compose logs mihomo
```

- On first start, `mihomo` generates a minimal `config.yaml` and a random controller secret (or pass `HOPRISM_MIHOMO_SECRET` via `.env`). Port `9090` stays on the internal `core` network.
- **Mixed proxy port `7890` binds to `127.0.0.1` by default.** Set `HOPRISM_MIHOMO_BIND=0.0.0.0` (or your LAN IP) in `.env` so LAN/remote clients can connect to `<server-ip>:7890`.
- If container logs have rotated, retrieve the secret with:
  ```sh
  docker compose exec mihomo grep '^secret:' /root/.config/mihomo/config.yaml
  ```
- To enable TUN mode on Linux, uncomment `NET_ADMIN` and `devices:` under the `mihomo` service only.

## 3. Reverse Proxy & Authentication

When exposing Hoprism over HTTPS behind Caddy, Nginx, or Traefik, set:

```env
HOPRISM_PUBLIC_ORIGIN=https://panel.example.com
HOPRISM_AUTH_TRUSTED_PROXY_CIDRS=127.0.0.1/32,172.16.0.0/12
```

### Resetting a Forgotten Password

Stop the running container first so the CLI can acquire `hoprism.lock` (and run via `hoprism-init` so self-updated binaries are used):

```sh
docker compose stop api
printf '%s\n' 'new-password' | docker compose run --rm -T api reset-password <username>
docker compose start api
```

### Caddy Example

```caddyfile
panel.example.com {
	reverse_proxy 127.0.0.1:9280
}
```

### Nginx Example

Pass `Host $http_host`, WebSocket upgrade headers, and a long read timeout:

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name panel.example.com;

    location / {
        proxy_pass http://127.0.0.1:9280;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
}
```

## 4. Environment Variables

### Memory planning

The default `GOMEMLIMIT=48MiB` is a Go runtime soft limit. `GOGC` defaults to 100. Leave room in the container for scripts, large subscriptions and snapshots. Depending on CPU concurrency, the panel allows two to four isolated QuickJS executions at once, with a 24 MiB heap limit each. SQLite requests a 2,000 KiB page cache for the writer and 1,000 KiB per reader. Set `HOPRISM_BACKGROUND_LOGS=false` to disable continuous background log collection on small hosts.

### Docker Compose `.env`

| Variable | Default | Description |
| --- | --- | --- |
| `HOPRISM_IMAGE` | `zhiyingzzhou/hoprism:latest` | Image tag for `deploy/docker-compose*.yml` (or `ghcr.io/zhiyingzzhou/hoprism:<version>`). |
| `HOPRISM_BIND` | `0.0.0.0` | Host bind address (`127.0.0.1` for local reverse proxy only). |
| `HOPRISM_PORT` | `9280` | Host port mapped to container port `9280`. |
| `HOPRISM_PANEL_DATA` | `hoprism-data` | Named volume or host path for `/data` (UID/GID `65532`). |
| `HOPRISM_PANEL_BACKUPS` | `hoprism-backups` | Named volume or host path for `/backups` (UID/GID `65532`). |
| `HOPRISM_MIHOMO_SECRET` | _(random)_ | Pre-set controller secret for the bundled Mihomo sidecar. |
| `HOPRISM_MIHOMO_CONFIG` | `hoprism-mihomo-config` | Named volume or host path for Mihomo config (never mounted by Hoprism). |
| `HOPRISM_MIHOMO_BIND` | `127.0.0.1` | Host bind address for Mihomo proxy port. |
| `HOPRISM_MIHOMO_PORT` | `7890` | Host port mapped to Mihomo mixed proxy port. |
| `HOPRISM_MIHOMO_MIXED_PORT` | `7890` | Mixed proxy port inside Mihomo's config. |
| `HOPRISM_MIHOMO_CONTROLLER_PORT` | `9090` | Internal controller port on the `core` network. |
| `HOPRISM_MIHOMO_IMAGE` | `metacubex/mihomo:latest` | Sidecar Mihomo image. |

### Runtime & Security

- `HOPRISM_LISTEN` (`0.0.0.0:9280`), `HOPRISM_DATA` (`.data`), `HOPRISM_BACKUPS` (`.data/backups`), `HOPRISM_WEB_DIR`, `HOPRISM_SUGGESTED_URL`, `HOPRISM_PUBLIC_ORIGIN`, `HOPRISM_AUTH_TRUSTED_PROXY_CIDRS`.
- `HOPRISM_MASTER_KEY` / `HOPRISM_MASTER_KEY_FILE` (AES-256-GCM encryption at rest; run `hoprism encrypt-credentials` when migrating an existing database).
- `HOPRISM_SESSION_SECRET`, `HOPRISM_BACKGROUND_LOGS` (`true`), `HOPRISM_METRICS_ENABLED`, `HOPRISM_METRICS_LISTEN`, `HOPRISM_METRICS_TOKEN`.
- `HOPRISM_SELF_UPDATE_ENABLED`, `HOPRISM_SELF_UPDATE_CHECK_ENABLED` (`true`), `HOPRISM_SELF_UPDATE_REPO`, `HOPRISM_SUPERVISED`.

For the full Chinese reference of every runtime flag and security detail, see [`deployment.md`](deployment.md#6-环境变量参考).
