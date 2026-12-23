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

Hoprism 是一个用来管理服务端代理内核的 Web 面板，支持 **Mihomo**、**Mihomo Smart**、**sing-box (reF1nd)**、**Honk** 和 **dae**。

在服务器、软路由或 Docker 里跑 Mihomo 这类独立内核时，常见 Web 面板大多只能切节点和看流量，换订阅、改覆写规则或者配链式代理还是得手动改配置文件。做 Hoprism 就是为了直接在网页里管好订阅、覆写和跨订阅链式代理，只通过内核的控制接口通信，不碰它本机的配置目录；一个 Docker 容器或单文件二进制就能跑起来。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/overview.webp">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/overview.webp">
    <img alt="Hoprism 概览页" src="./docs/assets/screenshots/zh/light/overview.webp" width="100%">
  </picture>
</p>

## 主要功能

- **多内核独立管理**：同时接入多个 Mihomo、Mihomo Smart、sing-box (reF1nd)、Honk 或 dae 实例，订阅、覆写、代理链和历史版本互不干扰。
- **订阅与覆写**：导入 Clash YAML、Base64 或节点链接；在线编辑原文、规则和 QuickJS 脚本；发布前先看 YAML 差异，随时回滚。
- **多跳代理链与测速**：拖拽编排跨订阅代理链，分组批量测速，检测流媒体解锁情况。
- **流量、连接与路由地图**：实时流量曲线、活跃/已关闭连接、实时日志、2D/3D 路由地图、离线 GeoIP 归属地查询与更新。
- **备份与自动恢复**：导出完整快照、JSON 或 Clash Verge 备份，支持 WebDAV 自动同步；内核重启回退到初始配置后可手动或自动恢复上次发布状态。
- **页面内更新**：直接在「设置 → 版本与更新」检查新版本、升级或回滚。

## 界面预览

<table>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/proxies.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/proxies.webp">
        <img alt="代理分组与延迟测速" src="./docs/assets/screenshots/zh/light/proxies.webp" width="100%">
      </picture>
      <p align="center"><sub><b>代理分组与延迟测速</b></sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/chains.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/chains.webp">
        <img alt="跨订阅多跳代理链编排" src="./docs/assets/screenshots/zh/light/chains.webp" width="100%">
      </picture>
      <p align="center"><sub><b>跨订阅多跳代理链编排</b></sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/profiles-diff.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/profiles-diff.webp">
        <img alt="订阅覆写与发布前 YAML Diff" src="./docs/assets/screenshots/zh/light/profiles-diff.webp" width="100%">
      </picture>
      <p align="center"><sub><b>订阅覆写与发布前 YAML Diff</b></sub></p>
    </td>
    <td width="50%">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/connections.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/connections.webp">
        <img alt="实时连接与规则命中监控" src="./docs/assets/screenshots/zh/light/connections.webp" width="100%">
      </picture>
      <p align="center"><sub><b>实时连接与规则命中监控</b></sub></p>
    </td>
  </tr>
</table>

### 移动端界面

<table>
  <tr>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/mobile-overview.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/mobile-overview.webp">
        <img alt="移动端概览" src="./docs/assets/screenshots/zh/light/mobile-overview.webp" width="100%">
      </picture>
    </td>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/mobile-proxies.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/mobile-proxies.webp">
        <img alt="移动端代理" src="./docs/assets/screenshots/zh/light/mobile-proxies.webp" width="100%">
      </picture>
    </td>
    <td width="33.3%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/mobile-connections.webp">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/mobile-connections.webp">
        <img alt="移动端连接" src="./docs/assets/screenshots/zh/light/mobile-connections.webp" width="100%">
      </picture>
    </td>
  </tr>
</table>

<details>
  <summary>更多界面截图</summary>

  <h4>3D 路由地图与链路</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/atlas-3d.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/atlas-3d.webp">
      <img alt="3D 路由地图与链路" src="./docs/assets/screenshots/zh/light/atlas-3d.webp" width="100%">
    </picture>
  </p>

  <h4>流媒体与 AI 解锁检测</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/unlock.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/unlock.webp">
      <img alt="流媒体与 AI 解锁检测" src="./docs/assets/screenshots/zh/light/unlock.webp" width="100%">
    </picture>
  </p>

  <h4>多内核管理</h4>
  <p align="center">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/screenshots/zh/dark/backends.webp">
      <source media="(prefers-color-scheme: light)" srcset="./docs/assets/screenshots/zh/light/backends.webp">
      <img alt="多内核管理" src="./docs/assets/screenshots/zh/light/backends.webp" width="100%">
    </picture>
  </p>

</details>

## 快速部署

面板本体常驻约 6–15 MiB（冷启动约 6 MiB，加载离线 GeoIP 后约 14 MiB），64 MiB 内存限额即可稳定运行；伴生 Mihomo 的占用取决于订阅与规则集大小。

> **公网部署提示**：面板默认监听 `0.0.0.0:9280`。如果在公网服务器上部署，请先通过防火墙、SSH 端口转发或 HTTPS 反向代理限制 `9280` 端口访问（或设置 `HOPRISM_BIND=127.0.0.1` / `HOPRISM_LISTEN=127.0.0.1:9280`），再完成首次启动的管理员账号初始化。详见 [`SECURITY.md`](SECURITY.md)。

### 方式一：已经有代理内核（Mihomo / Mihomo Smart / sing-box (reF1nd) / Honk / dae）

```sh
mkdir -p hoprism && cd hoprism
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.yml -o docker-compose.yml
docker compose up -d
```

打开 `http://<服务器IP>:9280` 或本机 `http://127.0.0.1:9280`，创建管理员账号后填入控制器地址。如需锁定版本或从 GHCR 拉取，在 `.env` 里设置 `HOPRISM_IMAGE=zhiyingzzhou/hoprism:0.1.0` 或 `ghcr.io/zhiyingzzhou/hoprism:0.1.0`。

| 内核位置 | 控制器地址 | 备注 |
| --- | --- | --- |
| 另一个 Docker 容器 | `http://<容器名>:9090` | `docker network connect <网络名> hoprism` |
| Linux 宿主机（`127.0.0.1:9090`） | `http://127.0.0.1:9090` | 需启用 `--network host`，详见[部署指南](docs/guide/deployment.md#2-接入代理内核) |
| macOS / Windows 宿主机或局域网 | `http://host.docker.internal:9090` | 宿主机内核需监听非回环地址并设密钥 |

### 方式二：从零开始（Hoprism + Mihomo 单文件启动）

```sh
mkdir -p hoprism && cd hoprism
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.mihomo.yml -o docker-compose.yml
docker compose up -d
docker compose logs mihomo
```

首次启动时，`mihomo` 会生成最小 `config.yaml` 和随机控制密钥，`9090` 端口仅在内部网络暴露。打开 `http://<服务器IP>:9280` 或 `http://127.0.0.1:9280`，地址已预填为 `http://mihomo:9090`，粘贴日志里的密钥即可连接。

> **代理端口提示**：伴生 Mihomo 的混合代理端口 `7890` 默认只绑定宿主机 `127.0.0.1`。如需局域网或客户端连接 `<服务器IP>:7890`，请在 `.env` 中设置 `HOPRISM_MIHOMO_BIND=0.0.0.0`（或局域网 IP）后重建容器；若日志已滚动覆盖，可通过 `docker compose exec mihomo grep '^secret:' /root/.config/mihomo/config.yaml` 找回密钥。

### 方式三：单文件二进制（Linux / macOS）

去 [Releases](https://github.com/zhiyingzzhou/hoprism/releases) 下载对应架构压缩包，解压后运行 `./hoprism`。默认监听 `0.0.0.0:9280`，本机打开 `http://127.0.0.1:9280`；仅限本机访问时可设 `HOPRISM_LISTEN=127.0.0.1:9280`。macOS 若被 Gatekeeper 拦截，先执行 `xattr -d com.apple.quarantine ./hoprism`。systemd 托管与 Windows 源码构建见[部署指南](docs/guide/deployment.md)。

## 反向代理与升级

挂载公网 HTTPS 域名时，在 `.env` 中加入以下配置。若仅由本机反代转发，可同时设置 `HOPRISM_BIND=127.0.0.1`。

```env
HOPRISM_PUBLIC_ORIGIN=https://panel.example.com
HOPRISM_AUTH_TRUSTED_PROXY_CIDRS=127.0.0.1/32,172.16.0.0/12
```

- **升级**：使用浮动 `:latest` 编排文件时执行 `docker compose pull && docker compose up -d`；若从 Release 压缩包部署（`.env` 中锁定了 `HOPRISM_IMAGE` 版本），请先更新 `.env` 里的版本号再拉取。也可直接在「设置 → 版本与更新」内升级或回滚。
- **备份**：升级前建议在「设置 → 备份设置」导出快照，或配置 WebDAV 自动备份。
- **常用命令**：`docker compose ps`、`docker compose logs -f`、`docker compose down`
- **进阶运维**：[`docs/guide/deployment.md`](docs/guide/deployment.md) — 涵盖 Caddy / Nginx 配置、宿主机目录 UID `65532` 权限、AES-256-GCM 凭据加密、密码重置 CLI、单文件自更新与全部环境变量。
- **更多文档**：[`.env.example`](.env.example) · [`docs/README.md`](docs/README.md) · [`v0.1.0` 发布说明](docs/release-notes/v0.1.0-zh.md) · [`English`](docs/release-notes/v0.1.0-en.md)

## 致谢

Hoprism 沿用了 [Clash Verge Rev](https://github.com/clash-verge-rev/clash-verge-rev) 的界面设计与核心交互流程，借鉴了 [zashboard](https://github.com/Zephyruso/zashboard) 的部分操作习惯，并依托 [Mihomo](https://github.com/MetaCubeX/mihomo) 生态构建，特此向这些开源项目的维护者与贡献者致谢。第三方组件与许可声明见 [`NOTICE`](NOTICE) 与 [`docs/THIRD-PARTY.md`](docs/THIRD-PARTY.md)。

## 贡献与开源协议

欢迎提交 Issue、文档改进或 Pull Request，开发环境与检查说明见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

Hoprism 基于 [`GPL-3.0-only`](LICENSE) 协议开源。
