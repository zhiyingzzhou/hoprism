# Hoprism

<p align="center">
  <img src="./apps/web/public/mark.svg" alt="Hoprism" width="88">
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a> · <a href="README.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/zhiyingzzhou/hoprism/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/zhiyingzzhou/hoprism/ci.yml?branch=main&style=flat-square&label=CI"></a>
  <a href="https://github.com/zhiyingzzhou/hoprism/releases"><img alt="Release" src="https://img.shields.io/github/v/release/zhiyingzzhou/hoprism?include_prereleases&style=flat-square"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-GPL--3.0--only-111827?style=flat-square"></a>
</p>

Hoprism is a self-hosted web panel for server-side proxy cores: **Mihomo**, **Mihomo Smart**, **sing-box (reF1nd)**, **Honk**, and **dae**.

Most web dashboards for headless Mihomo only switch nodes and show traffic, so changing subscriptions, writing overrides, or setting up proxy chains still means editing `config.yaml` by hand. Hoprism lets you manage subscriptions, overrides, and multi-hop chains directly in the browser over each core's controller API, without touching its config directory on disk. It runs as a single Docker container or a standalone binary.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/overview.webp">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/overview.webp">
    <img alt="Hoprism overview" src="./docs/assets/screenshots/en/light/overview.webp" width="100%">
  </picture>
</p>

## What You Get

- **Isolated multi-core workspace**: Manage multiple Mihomo, Mihomo Smart, sing-box (reF1nd), Honk, or dae instances side by side, each with its own subscriptions, overrides, chains, and history.
- **Subscriptions & overrides**: Import Clash YAML, Base64, or node links; edit raw YAML, rules, and QuickJS scripts; diff changes before publishing; and roll back at any time.
- **Proxy chains & diagnostics**: Build drag-and-drop multi-hop chains across subscriptions, run group latency checks, and test media unlock availability.
- **Live traffic, connections & maps**: Monitor live throughput, active/closed connections, logs, 2D/3D route maps, and offline GeoIP country lookups (with in-app or uploaded GeoIP updates).
- **Backups, WebDAV & auto-restore**: Export full snapshots or JSON/Clash Verge backups, sync to WebDAV, and automatically restore your last published config after a core restart.
- **In-app updates**: Check for releases, upgrade, and roll back directly from Settings.

## Screenshots

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/proxies.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/proxies.webp">
        <img alt="Proxy groups and latency testing" src="./docs/assets/screenshots/en/light/proxies.webp" width="100%">
      </picture>
      <p align="center"><sub><b>Proxy groups and latency testing</b></sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/chains.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/chains.webp">
        <img alt="Cross-subscription multi-hop proxy chains" src="./docs/assets/screenshots/en/light/chains.webp" width="100%">
      </picture>
      <p align="center"><sub><b>Cross-subscription multi-hop proxy chains</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/profiles-diff.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/profiles-diff.webp">
        <img alt="Subscriptions and pre-publish YAML diff" src="./docs/assets/screenshots/en/light/profiles-diff.webp" width="100%">
      </picture>
      <p align="center"><sub><b>Subscriptions and pre-publish YAML diff</b></sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/connections.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/connections.webp">
        <img alt="Live connections and rule matches" src="./docs/assets/screenshots/en/light/connections.webp" width="100%">
      </picture>
      <p align="center"><sub><b>Live connections and rule matches</b></sub></p>
    </td>
  </tr>
</table>

### Mobile interface

<table>
  <tr>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/mobile-overview.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/mobile-overview.webp">
        <img alt="Mobile overview" src="./docs/assets/screenshots/en/light/mobile-overview.webp" width="100%">
      </picture>
    </td>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/mobile-proxies.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/mobile-proxies.webp">
        <img alt="Mobile proxy groups" src="./docs/assets/screenshots/en/light/mobile-proxies.webp" width="100%">
      </picture>
    </td>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/mobile-connections.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/mobile-connections.webp">
        <img alt="Mobile connections" src="./docs/assets/screenshots/en/light/mobile-connections.webp" width="100%">
      </picture>
    </td>
  </tr>
</table>

<details>
  <summary>More screenshots</summary>

  <h4>3D route map with links</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/atlas-3d.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/atlas-3d.webp">
      <img alt="3D route map with links" src="./docs/assets/screenshots/en/light/atlas-3d.webp" width="100%">
    </picture>
  </p>

  <h4>Streaming and AI unlock tests</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/unlock.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/unlock.webp">
      <img alt="Streaming and AI unlock tests" src="./docs/assets/screenshots/en/light/unlock.webp" width="100%">
    </picture>
  </p>

  <h4>Multi-core backend management</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/en/dark/backends.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/en/light/backends.webp">
      <img alt="Multi-core backend management" src="./docs/assets/screenshots/en/light/backends.webp" width="100%">
    </picture>
  </p>

</details>

## Quick Start

Hoprism itself runs comfortably inside a 64 MiB container limit (about 6 MiB on cold start and ~14 MiB with offline GeoIP loaded). Sidecar Mihomo memory depends on your subscriptions and rulesets.

> **Public server note**: Hoprism listens on `0.0.0.0:9280` by default. On a public host, restrict port `9280` with a firewall, SSH tunnel, or HTTPS reverse proxy (or set `HOPRISM_BIND=127.0.0.1` / `HOPRISM_LISTEN=127.0.0.1:9280`) **before** completing first-run administrator setup. See [`SECURITY.md`](SECURITY.md) for details.

### Option 1: Existing proxy core (Mihomo / Mihomo Smart / sing-box (reF1nd) / Honk / dae)

```sh
mkdir -p hoprism && cd hoprism
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.yml -o docker-compose.yml
docker compose up -d
```

Open `http://<server-ip>:9280` (or `http://127.0.0.1:9280` locally), create an admin account, and enter your controller URL. To pin a release tag or pull from GHCR, set `HOPRISM_IMAGE=zhiyingzzhou/hoprism:0.1.0` or `ghcr.io/zhiyingzzhou/hoprism:0.1.0` in `.env`.

| Where is your core running? | Controller URL | Notes |
| --- | --- | --- |
| Another Docker container | `http://<container-name>:9090` | `docker network connect <net> hoprism` |
| Linux host (`127.0.0.1:9090`) | `http://127.0.0.1:9090` | Requires `--network host`; see [Deployment Guide](docs/guide/deployment.en.md#2-connect-a-proxy-core) |
| macOS / Windows host or LAN | `http://host.docker.internal:9090` | Listen on a non-loopback address with a secret |

### Option 2: Starting from scratch (Hoprism + Mihomo in one file)

```sh
mkdir -p hoprism && cd hoprism
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.mihomo.yml -o docker-compose.yml
docker compose up -d
docker compose logs mihomo
```

On first boot, `mihomo` generates a minimal `config.yaml` and a random controller secret while keeping port `9090` internal. Open `http://<server-ip>:9280` or `http://127.0.0.1:9280`; the URL is pre-filled with `http://mihomo:9090`. Paste the secret from the logs and activate a subscription.

> **Proxy port note**: Mihomo's mixed proxy port `7890` binds to `127.0.0.1` by default. To let LAN or remote clients connect to `<server-ip>:7890`, add `HOPRISM_MIHOMO_BIND=0.0.0.0` (or your LAN IP) to `.env` and recreate the container. If logs rotate later, recover the secret with `docker compose exec mihomo grep '^secret:' /root/.config/mihomo/config.yaml`.

### Option 3: Standalone binary (Linux / macOS)

Download the archive for your platform from [Releases](https://github.com/zhiyingzzhou/hoprism/releases), unpack it, and run `./hoprism`. It listens on `0.0.0.0:9280` by default — open `http://<server-ip>:9280` or `http://127.0.0.1:9280`, or set `HOPRISM_LISTEN=127.0.0.1:9280` for loopback-only access. On macOS, run `xattr -d com.apple.quarantine ./hoprism` if Gatekeeper blocks the binary. See the [Deployment Guide](docs/guide/deployment.en.md) for systemd and Windows source builds.

## Reverse Proxy & Upgrades

When exposing Hoprism over HTTPS behind Caddy, Nginx, or Traefik, add the following to `.env`. Add `HOPRISM_BIND=127.0.0.1` as well if only a local proxy should reach the container.

```env
HOPRISM_PUBLIC_ORIGIN=https://panel.example.com
HOPRISM_AUTH_TRUSTED_PROXY_CIDRS=127.0.0.1/32,172.16.0.0/12
```

- **Upgrade**: For floating `:latest` Compose files, run `docker compose pull && docker compose up -d`. If you installed from a Release ZIP (which pins `HOPRISM_IMAGE` in `.env`), bump `HOPRISM_IMAGE` first. You can also update or roll back in **Settings → Version & Updates**.
- **Backups**: Export snapshots in **Settings → Backups** (or configure WebDAV auto-backup) before major upgrades.
- **Common commands**: `docker compose ps`, `docker compose logs -f`, `docker compose down`
- **Operations & reference**: [`docs/guide/deployment.en.md`](docs/guide/deployment.en.md) ([中文](docs/guide/deployment.md)) — Caddy/Nginx configs, UID `65532` bind mounts, encryption at rest, `reset-password` CLI, systemd, and env vars.
- **More docs**: [`.env.example`](.env.example) · [`docs/README.md`](docs/README.md) · [`v0.1.0` Release Notes](docs/release-notes/v0.1.0-en.md) · [`中文`](docs/release-notes/v0.1.0-zh.md)

## Acknowledgements

Hoprism carries over the UI design and core workflows of [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev), adopts interaction conventions from [zashboard](https://github.com/Zephyruso/zashboard), and builds on the [Mihomo](https://github.com/MetaCubeX/mihomo) ecosystem. Many thanks to their maintainers and contributors. Third-party attributions and licenses live in [`NOTICE`](NOTICE) and [`docs/THIRD-PARTY.md`](docs/THIRD-PARTY.md).

## Contributing & License

Issues, bug reports, and pull requests are welcome. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for local setup and checks.

Hoprism is licensed under the [GNU General Public License v3.0 only (`GPL-3.0-only`)](LICENSE).
