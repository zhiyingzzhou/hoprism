# 部署、反向代理、认证与备份

## 1. 部署面板

### 方式 A：官方 Docker 镜像（推荐）

从 GitHub Releases 下载对应版本的 `hoprism-docker-vX.Y.Z.zip`（里面包含固定好版本号的 `docker-compose.yml`、`docker-compose.mihomo.yml` 和 `env.example`），解压后直接启动：

```sh
cp env.example .env
docker compose up -d
```

如果在源码目录里运行，可以指定 [`deploy/docker-compose.yml`](../../deploy/docker-compose.yml)：

```sh
docker compose --project-directory . -f deploy/docker-compose.yml up -d
```

- 默认监听宿主机 **`0.0.0.0:9280`**（容器内部同样监听 `9280`），本机或局域网/公网 IP 可直接访问；若仅通过同机反代暴露，可在 `.env` 中设 `HOPRISM_BIND=127.0.0.1`。
- 面板数据存在命名卷 `hoprism-data`（容器 `/data`），备份快照存在命名卷 `hoprism-backups`（容器 `/backups`）。
- 如果改用宿主机目录（在 `.env` 里设置 `HOPRISM_PANEL_DATA=./hoprism-data`、`HOPRISM_PANEL_BACKUPS=./hoprism-backups`），容器进程默认以 UID/GID `65532` 运行，Linux 下请提前创建并授权目录：

```sh
install -d -m 700 -o 65532 -g 65532 ./hoprism-data ./hoprism-backups
```

远端服务器尚未配置域名反代时，可先通过 SSH 端口转发在本机打开面板：

```sh
ssh -N -L 9280:127.0.0.1:9280 user@server
```

### 方式 B：单文件与 systemd 托管（Linux）

从 Releases 下载并解压对应架构的二进制文件后，可用下面这样的 systemd 服务单元托管（放在 `/etc/systemd/system/hoprism.service`）：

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

如果在 `/etc/hoprism/hoprism.env` 里同时配置 `HOPRISM_SELF_UPDATE_ENABLED=true` 和 `HOPRISM_SUPERVISED=true`，systemd 会在面板内点击「更新并重启」后自动拉起新版本。请先创建 `hoprism` 系统用户（如 `useradd -r -s /sbin/nologin hoprism`），并把可执行文件放在 `hoprism` 可写的目录（如 `/opt/hoprism/hoprism`），以便自更新在同一目录写入临时文件。

### 方式 C：从源码构建 Docker 镜像

仓库根目录的 [`compose.yaml`](../../compose.yaml) 会从源码构建并启动单容器版 Hoprism：

```sh
docker compose up -d --build
```

Windows 用户推荐通过 Docker Desktop 运行；如需从源码编译原生可执行文件：

```sh
pnpm build && pnpm prepare:embedweb && cd apps/api && CGO_ENABLED=0 go build -tags embedweb -o hoprism.exe ./cmd/hoprism
```

## 2. 接入代理内核

### 情况一：已有 Mihomo / Smart / reF1nd / Honk / dae

根据内核所在位置填写控制器地址：

- **同机另一个 Docker 容器**：把 Hoprism 加入同一个 Docker 网络后，地址填 `http://<容器名>:9090`：
  ```sh
  docker network connect <网络名> hoprism
  ```
- **Linux 宿主机且只监听 `127.0.0.1:9090`**：容器默认桥接网络访问不到宿主机的 `127.0.0.1`。请改用 `--network host`，并显式指定 `-e HOPRISM_LISTEN=127.0.0.1:9280` 避免直接暴露公网端口：
  ```sh
  docker run -d --name hoprism --restart unless-stopped \
    --network host \
    -e HOPRISM_LISTEN=127.0.0.1:9280 \
    -e HOPRISM_SUPERVISED=true \
    -v hoprism-data:/data \
    -v hoprism-backups:/backups \
    zhiyingzzhou/hoprism:latest
  ```
  之后面板地址仍是 `http://127.0.0.1:9280`，控制器填 `http://127.0.0.1:9090`。
- **macOS / Windows 宿主机或局域网机器**：让内核监听 `0.0.0.0:9090` 并设好强密钥，地址填 `http://host.docker.internal:9090`（另一台机器则填 `http://<局域网IP>:9090`）。

连接已有的 Mihomo 后，打开「订阅」即可查看控制器加载的代理集合，无须重复导入或挂载配置目录。「当前节点来源」对应首页所选代理组的节点。文件集合的「重新读取文件」只读取内核本地文件，HTTP 集合的「更新订阅」会向订阅源请求新内容。流量和到期日分别优先采用控制器数据，缺失的字段会尝试从节点名称提取并标为「节点标注」。这些文字可能已过时，不用于计算使用率。

Hoprism 单独保存你导入或新建的订阅。全局覆写和脚本仅在面板发布配置时生效。发布后，订阅页显示已启用的配置，仍可在「代理 → 代理集合」查看其节点来源。

导入链接时勾选「走代理」，本次导入和后续更新都会使用当前控制器的代理。面板必须能访问内核的 HTTP 或混合代理端口。控制器 API 端口只用于管理。端口值为 `0` 表示未启用。为其他设备生成 PAC 时，确认建议的地址从客户端可达。

「当前配置」有原文时显示 YAML，缺少原文时显示运行参数。仅在预览、启用或恢复需要基准配置时，按提示登记可信的启动配置。预览中完成登记后仍停留在预览。调用 `GET /api/backends/{backend}/runtime-profile` 的客户端应同时支持 YAML 字符串和含 `runtime` 的对象。

### 情况二：还没装内核，和 Mihomo 伴生容器一起跑

直接使用单文件 [`deploy/docker-compose.mihomo.yml`](../../deploy/docker-compose.mihomo.yml) 即可一键拉起双容器（两个容器完全隔离，面板不会挂载内核配置目录）：

```sh
curl -fsSL https://raw.githubusercontent.com/zhiyingzzhou/hoprism/main/deploy/docker-compose.mihomo.yml -o docker-compose.yml
docker compose up -d
docker compose logs mihomo
```

首次启动时 `mihomo` 会自动生成 `config.yaml` 和随机控制密钥（也可通过环境变量 `HOPRISM_MIHOMO_SECRET` 预先指定）；控制器端口 `9090` 只走内部 `core` 网络，不暴露到宿主机，代理端口 `7890` 默认仅绑定宿主机 `127.0.0.1`（可通过 `HOPRISM_MIHOMO_BIND` 和 `HOPRISM_MIHOMO_PORT` 修改）。如果日志已滚动覆盖，可通过 `docker compose exec mihomo grep '^secret:' /root/.config/mihomo/config.yaml` 重新查看密钥。首次启用订阅时面板会自动登记最小启动基线，无需手工导出或粘贴 `config.yaml`。

> 如需在 Linux 上开启 TUN 虚拟网卡，取消 [`deploy/docker-compose.mihomo.yml`](../../deploy/docker-compose.mihomo.yml) 中 `mihomo` 服务下方的 `# - NET_ADMIN` 与 `devices:` 注释即可（仅授予 `mihomo` 容器 `NET_ADMIN` 和 `/dev/net/tun`，面板容器保持最小权限）。

- 默认使用 `metacubex/mihomo:latest`。生产环境如需锁定版本（如 `metacubex/mihomo:v1.19.33`）或换用兼容 Mihomo 命令行与配置格式的分支镜像（如 Mihomo Smart），在 `.env` 里改 `HOPRISM_MIHOMO_IMAGE` 后重建 `mihomo` 容器即可；其他内核（Honk、reF1nd、dae）请自行启动后按「情况一」接入。

### 内核重启后保留配置

- **手动恢复**：独立内核因重启回到最小启动配置时，首页和「订阅」页都会提示，点「恢复上次发布」就能重新推回配置（不会覆盖你在内核外部手工改过的配置）。
- **自动恢复**：新建 Mihomo 实例默认开启「内核重启后自动恢复上次配置」（可在「设置 → 后端管理」中关闭或切换）。只有当 Hoprism 确认内核回到了已登记的基线、且上一次发布已确认成功时，才会自动恢复并写入审计日志。

### 需要从零手动起一个独立 Mihomo 容器

```sh
core_dir="$HOME/.config/hoprism-mihomo"
(
  set -euC
  umask 077
  mkdir -p "$core_dir"
  controller_secret=$(openssl rand -hex 32)
  cat > "$core_dir/config.yaml" <<EOF
mixed-port: 7890
allow-lan: true
external-controller: 0.0.0.0:9090
secret: "$controller_secret"
mode: rule
rules:
  - MATCH,DIRECT
EOF
)

docker network create mihomo-net
docker run -d --name mihomo --restart unless-stopped \
  --network mihomo-net -p 127.0.0.1:7890:7890 \
  --mount type=bind,source="$core_dir",target=/root/.config/mihomo \
  metacubex/mihomo:latest \
  -d /root/.config/mihomo
```

## 3. 公网反向代理与身份认证

Hoprism 内置账号与权限管理，首次启动打开页面即可创建初始管理员账号，无需通过环境变量预生成密码哈希。未设置 `HOPRISM_PUBLIC_ORIGIN` 时，通过 IP 地址（本机、局域网、Tailscale 或服务器 IP）直接访问即可使用；通过域名反代访问时，请务必配置 `HOPRISM_PUBLIC_ORIGIN` 和可信代理网段（配置后仅允许白名单域名与内网/CGNAT IP，未列出的公网 IP 直连将被拒绝）：

```env
HOPRISM_PUBLIC_ORIGIN=https://panel.example.com
HOPRISM_AUTH_TRUSTED_PROXY_CIDRS=127.0.0.1/32,172.16.0.0/12
```

- 忘记密码时需先停止正在运行的服务再重置并解锁（避免 `hoprism.lock` 冲突，并经由 `hoprism-init` 使用自更新后的最新二进制）：
  ```sh
  docker compose stop api
  printf '%s\n' '新密码' | docker compose run --rm -T api reset-password <username>
  docker compose start api
  ```
  （也可通过环境变量 `HOPRISM_PASSWORD` 传入。）

### Caddy 示例

Caddy 会自动申请 HTTPS 证书并透传 WebSocket / SSE 长连接：

```caddyfile
panel.example.com {
	reverse_proxy 127.0.0.1:9280
}
```

### Nginx 示例

Nginx 需要显式透传 `Host $http_host`（否则会触发 `HOPRISM_PUBLIC_ORIGIN` 校验失败）、放开 WebSocket 升级头并加长读超时：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name panel.example.com;

    # ssl_certificate / ssl_certificate_key 按你的证书路径填写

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

如果脚本需要调用写入接口（如 `PUT` / `POST` / `DELETE`），请携带 `X-Hoprism-Request: 1` 请求头或匹配的 `Origin`。

### 前后端分开托管（可选）

自己从源码执行 `pnpm build` 生成 `apps/web/dist/` 后，可以由 Nginx / Caddy 直接托管静态文件，并把 `/api/` 和 `/proxy.pac`（如需对外分享 PAC）转发给 Go 后端：`index.html` 与 `sw.js` 保持 `Cache-Control: no-cache`，带内容哈希的 `assets/` 可长期缓存。

## 4. 备份、加密与监控指标

### 为已有的部署开启凭据加密

默认情况下，数据库内的后端凭据以明文保存（仅依赖 `/data/hoprism.db` 的 `0600` 文件权限保护；只有会话签名密钥 `/data/session.key` 会在首次启动时自动生成）。如需开启静态加密（AES-256-GCM），请在 `/data` 目录之外准备一个 32 字节主密钥，通过 `compose.override.yaml`（或服务环境变量）注入 `HOPRISM_MASTER_KEY_FILE`（推荐）或 `HOPRISM_MASTER_KEY`。

为已有部署开启加密前，先停服并备份整个数据目录（含 `session.key`），再执行一次离线迁移把现有数据加密：

```sh
docker compose run --rm api encrypt-credentials
```

之后使用同一主密钥正常启动即可。如果中途中断，用原数据目录和同一主密钥重跑一次即可继续。

### 备份与迁移对照

| 想要做的事 | 建议操作 | 需要注意什么 |
| --- | --- | --- |
| 日常更新或重建容器 | 保留 `/data` 卷 | 不要运行 `docker compose down -v`，否则数据卷会被一起删掉。 |
| 整站迁移到新机器 | 「设置 → 备份设置 → 面板完整备份」导出 `.sqlite` | 在线一致性快照包含用户账号与密码哈希、后端凭据、图标及 PAC 设置，下载后请加密保存。 |
| 迁移单个内核的订阅和规则 | 导出 JSON、Verge ZIP 或配置 WebDAV | 只覆盖当前选中的后端，不影响其他内核或全局外观。 |
| 迁移内核的启动配置文件 | 导出当前实例的原生 `config.yaml` | 手动放到新内核的配置目录即可启动。 |

> 不要在容器运行期间直接复制宿主机上的 `hoprism.db`（WAL 日志可能还没落盘），务必走页面里的在线完整备份，或停服后再复制整个数据目录。

### Prometheus 指标

在服务环境变量中（Docker Compose 可写在 `compose.override.yaml` 的 `services.api.environment` 下）设置 `HOPRISM_METRICS_ENABLED=true` 开启 `/metrics`：

- `HOPRISM_METRICS_LISTEN` 留空时，指标直接挂在面板主端口上（复用面板认证和同源校验）。
- 设为独立地址（例如 `127.0.0.1:9281`）则只暴露 `/metrics`；如果监听在非回环地址上，**必须**设置 `HOPRISM_METRICS_TOKEN` 进行 Bearer 鉴权。

## 5. 页面内更新与回滚

升级前先备份面板数据，保留原有的 `/data`、`/backups` 卷、`session.key` 和外部主密钥。需要复制 SQLite 数据目录时，先停止面板服务。使用官方 Compose 时，在原项目目录的 `.env` 中将 `HOPRISM_IMAGE` 指向目标发布的完整镜像标签，候选版保留 `-rc.N`。只更新面板可执行以下命令，已有内核继续运行。

```sh
docker compose pull api
docker compose up -d --no-deps api
```

版本检查遵循 `HTTPS_PROXY` 和 `NO_PROXY`。未显式指定 HTTPS 代理时，如果主控制器是 Mihomo 或 Mihomo Smart，且地址与 `HOPRISM_SUGGESTED_URL` 一致，面板会尝试使用该控制器的代理。部分网络错误可回退直连。检查成功后，下载更新包仍需能访问发布附件。

官方发布版（Docker 镜像与单文件二进制）都支持在「设置 → 版本与更新」查看新版本并直接更新或回滚：

- **Docker 镜像**：容器内默认开启 `HOPRISM_SELF_UPDATE_ENABLED=true`，下载的更新文件与最多 5 份带校验和的备份放在 `/data/.hoprism-update`。`hoprism-init` 会在启动时检查签名与摘要并加载目标版本；如果用 `docker compose pull` 拉了更高版本的新镜像，`hoprism-init` 会自动清理旧覆盖并改用镜像自带的新版。
- **单文件二进制**：发布版默认只检查版本，把 `HOPRISM_SELF_UPDATE_ENABLED=true` 加到环境变量里即可开启面板内升级；正式构建会用内置 Ed25519 公钥验证 `checksums.txt.sig` 和文件 SHA-256。
- **数据库兼容边界**：回滚只能把程序本身切回兼容同一个数据库结构的旧版本，无法自动降级已迁移的表结构。如果大版本更新前希望保留无损退回旧版的可能，升级前先停服备份整个数据目录。

## 6. 环境变量参考

默认的 `compose.yaml` / `deploy/docker-compose.yml` 与 `.env.example` 只保留高频部署项，默认监听 `0.0.0.0:9280` 且无需任何环境变量即可启动（仅限本机时设 `HOPRISM_BIND=127.0.0.1`）。Docker Compose 用户如需覆盖日志、Prometheus、主密钥、自更新等进阶选项，建议在同目录新建 `compose.override.yaml` 注入（无需改动官方 Compose 文件，升级时也不会冲突）：

```yaml
services:
  api:
    environment:
      HOPRISM_LOG_LEVEL: debug
      HOPRISM_METRICS_ENABLED: "true"
      # 静态加密推荐挂载外部密钥文件（不要放在 /data 内）
      HOPRISM_MASTER_KEY_FILE: /run/secrets/hoprism-master-key
    volumes:
      - ./secrets/master.key:/run/secrets/hoprism-master-key:ro
```

### 内存占用与低内存配置

- 默认 `GOMEMLIMIT=48MiB` 是 Go 运行时的软限制，`GOGC=100`。容器需要额外内存，尤其是在并发运行脚本、导入大订阅或处理快照时。
- 按可用 CPU 并发度，面板允许同时运行 2 到 4 个隔离的 QuickJS 脚本，每个脚本的堆上限为 24 MiB。SQLite 写连接和每个读连接的建议页缓存分别为 2,000 KiB 和 1,000 KiB。GeoIP 在线更新采用流式解析。
- 若在 128–256 MiB 小内存 VPS 或软路由上运行，可在 `compose.override.yaml` 中进一步关闭后台常驻日志采集：

```yaml
services:
  api:
    environment:
      GOMEMLIMIT: "48MiB"
      HOPRISM_BACKGROUND_LOGS: "false"
```

> 若同时运行伴生 Mihomo 容器，内核内存占用取决于加载的订阅、规则集与活跃连接数（最小空配置实测约 15–25 MiB）。

### Docker Compose `.env` 变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOPRISM_IMAGE` | `zhiyingzzhou/hoprism:latest` | `deploy/docker-compose.yml` 与 `deploy/docker-compose.mihomo.yml` 使用的镜像与版本标签（也可换为 `ghcr.io/zhiyingzzhou/hoprism:<version>`）。 |
| `HOPRISM_BIND` | `0.0.0.0` | 面板在宿主机上绑定的地址（仅本机反代时可设为 `127.0.0.1`）。 |
| `HOPRISM_PORT` | `9280` | 面板在宿主机上映射的端口（容器内固定监听 `9280`）。 |
| `HOPRISM_PANEL_DATA` | `hoprism-data` | `/data` 对应的 Docker 命名卷或宿主机目录；改用宿主机目录时需授权给 UID/GID `65532`。 |
| `HOPRISM_PANEL_BACKUPS` | `hoprism-backups` | `/backups` 对应的 Docker 命名卷或宿主机目录；改用宿主机目录时需授权给 UID/GID `65532`。 |
| `HOPRISM_PUBLIC_ORIGIN` | 空 | 公网反向代理或局域网域名的完整 Origin（如 `https://panel.example.com`，多个地址用逗号分隔），挂域名对外提供服务时必填。 |
| `HOPRISM_AUTH_TRUSTED_PROXY_CIDRS` | 空 | 可信反向代理网段（逗号分隔 CIDR），用于安全解析真实客户端 IP 与 `X-Forwarded-Proto`。 |
| `HOPRISM_MIHOMO_IMAGE` | `metacubex/mihomo:latest` | 伴生容器（`deploy/docker-compose.mihomo.yml`）使用的内核镜像；生产环境可锁定具体版本标签或替换为兼容分支镜像。 |
| `HOPRISM_MIHOMO_SECRET` | 首次启动自动随机生成 | 预先指定伴生 Mihomo 控制密钥（留空时自动生成 64 位随机十六进制密钥并写入日志）。 |
| `HOPRISM_MIHOMO_CONFIG` | `hoprism-mihomo-config` | 仅挂载到伴生 Mihomo 容器的命名卷或配置目录，面板容器不会挂载。 |
| `HOPRISM_MIHOMO_BIND` | `127.0.0.1` | 伴生 Mihomo 混合代理端口绑定的宿主机地址。 |
| `HOPRISM_MIHOMO_PORT` | `7890` | 伴生 Mihomo 混合代理端口在宿主机上映射的端口。 |
| `HOPRISM_MIHOMO_CONTROLLER_PORT` | `9090` | 伴生容器内部控制端口（通常无需改动）。 |
| `HOPRISM_MIHOMO_MIXED_PORT` | `7890` | 伴生容器内部混合代理端口（通常无需改动）。 |

### 服务端网络与路径（单文件二进制 / 高级覆盖）

以下路径与监听变量在官方 Docker 镜像内已预设默认值，仅单文件二进制、源码运行或特殊容器网络（如 `--network host`）需要设置：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOPRISM_LISTEN` | `0.0.0.0:9280` | 后端 HTTP 监听地址；仅通过同机反代暴露或使用 Docker `--network host` 时建议显式设为 `127.0.0.1:9280`。 |
| `HOPRISM_DATA` | `.data`（镜像内 `/data`） | SQLite 数据库、`session.key` 与更新缓存所在目录。 |
| `HOPRISM_BACKUPS` | `<HOPRISM_DATA>/backups`（镜像内 `/backups`） | 备份文件存放目录。 |
| `HOPRISM_WEB_DIR` | 空（使用内嵌前端） | 外部静态前端目录（如 `apps/web/dist`），仅前后端分离托管或开发调试时使用。 |
| `HOPRISM_SUGGESTED_URL` | `http://127.0.0.1:9090`（镜像内 `http://host.docker.internal:9090`） | 首次接入后端时表单里的预填控制器地址；`deploy/docker-compose.mihomo.yml` 会自动设为 `http://mihomo:9090`。 |

### 认证与静态加密

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOPRISM_PUBLIC_ORIGIN` | 空 | 同上，用于 Host / Origin / Cookie 安全校验。 |
| `HOPRISM_AUTH_TRUSTED_PROXY_CIDRS` | 空 | 同上，未配置时反向代理后的登录限流与审计日志会共享同一个代理 IP。 |
| `HOPRISM_SESSION_SECRET` | 自动生成并存至 `<HOPRISM_DATA>/session.key` | 会话签名密钥（至少 16 字节，不能含空白字符）。 |
| `HOPRISM_MASTER_KEY` | 空（不加密） | 可选的 32 字节主密钥（hex 或 base64；也支持口令派生），用于 AES-256-GCM 静态加密数据库凭据。 |
| `HOPRISM_MASTER_KEY_FILE` | 空（不加密） | 推荐替代 `HOPRISM_MASTER_KEY`：指向存放主密钥的文件路径（优先于 `HOPRISM_MASTER_KEY`）。 |

### 日志、诊断与 Prometheus 指标

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOPRISM_LOG_LEVEL` | `info` | 日志级别：`debug` \| `info` \| `warn` \| `error`。 |
| `HOPRISM_LOG_FORMAT` | `text` | 日志输出格式：`text` \| `json`。 |
| `HOPRISM_METRICS_ENABLED` | `false` | 是否启用 Prometheus `/metrics` 指标端点。 |
| `HOPRISM_METRICS_LISTEN` | 空（复用主监听端口） | 独立指标监听地址（如 `127.0.0.1:9281`）；绑定非回环地址时必须同时设置 `HOPRISM_METRICS_TOKEN`。 |
| `HOPRISM_METRICS_TOKEN` | 空 | 访问 `/metrics` 所需的 Bearer Token。 |
| `HOPRISM_METRICS_ROLLUP_ENABLED` | `true` | 是否在后台聚合 Clash 系内核的分钟级流量统计（通常保持开启）。 |
| `HOPRISM_BACKGROUND_LOGS` | `true` | 是否在后台常驻收集各内核实时日志流（通常保持开启）。 |
| `HOPRISM_GEOIP_DETECT_LOCAL_IP` | `false` | 是否允许后端主动请求外部回显服务探测本机公网出口国家。 |

### 页面内更新与托管重启

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOPRISM_SELF_UPDATE_CHECK_ENABLED` | `true` | 是否检查 GitHub Releases 新版本（设为 `false` 可禁用出站检查）。 |
| `HOPRISM_SELF_UPDATE_ENABLED` | `false`（官方镜像内 `true`） | 是否允许在页面内下载并安装更新；单文件发布版需显式开启。 |
| `HOPRISM_SUPERVISED` | 未设置（官方 Compose 内固定 `true`） | 仅当进程以退出码 `0` 退出后确认会被外部守护进程（如 Docker `restart: unless-stopped` 或 systemd `Restart=always`）自动拉起时设为 `true`。 |
| `HOPRISM_SELF_UPDATE_REPO` | `zhiyingzzhou/hoprism` | 自更新检查使用的 GitHub 仓库（`owner/repo`）。 |
| `HOPRISM_SELF_UPDATE_FEED_URL` | 空 | 自定义 Atom Release Feed URL（用于私有镜像或测试）。 |
| `HOPRISM_SELF_UPDATE_RUNTIME_DIR` | `<HOPRISM_DATA>/.hoprism-update` | 自更新下载与运行时文件目录。 |
| `HOPRISM_SELF_UPDATE_BACKUP_DIR` | `<HOPRISM_SELF_UPDATE_RUNTIME_DIR>/backups` | 自更新历史版本备份目录。 |
| `HOPRISM_SELF_UPDATE_BINARY` | 空（自动检测） | 单文件部署时显式指定要替换的可执行文件路径。 |

> [!NOTE]
> `HOPRISM_IMAGE_VERSION`、`HOPRISM_IMAGE_SHA256` 和 `HOPRISM_INIT_CAPS` 由官方容器入口 `hoprism-init` 在启动时自动注入，供内部升级与自愈逻辑使用，请勿手动设置。
