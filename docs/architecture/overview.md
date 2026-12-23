# 架构概览与状态边界

Hoprism 默认以单容器或单进程部署：Go 服务在同一端口同时提供构建后的 React 静态面板与 `/api` 管理接口，后台运行调度器、可用性采样和 WebSocket/SSE 流分发；代理流量始终直接进出用户独立部署的代理内核，面板不挂载、读取或覆盖内核的配置目录。

## 部署拓扑

![Hoprism 部署拓扑](topology.png)

* 原始图文件：[topology.mmd](topology.mmd) · [topology.svg](topology.svg)

面板通过控制器 HTTP/WebSocket/SSE 接口连接各后端实例，每个受管工作区由单个 Go 进程独占一份 SQLite WAL 数据库（`/data/hoprism.db`），各后端实例的订阅库、发布状态和修订记录彼此隔离。

## 代码与模块分层

| 层级 | 目录 / 入口 | 职责 |
| --- | --- | --- |
| 面板入口与装配 | [`apps/api/cmd/hoprism/main.go`](../../apps/api/cmd/hoprism/main.go) | 解析环境变量配置、运行子命令（`healthcheck` / `reset-password` / `encrypt-credentials`）、装配服务并处理信号退出 |
| HTTP 路由与业务逻辑 | [`apps/api/internal/server/`](../../apps/api/internal/server/) | 控制器代理、订阅库 CRUD、配置变换与发布、PAC 托管、备份快照、WebDAV、Webhook 与审计日志 |
| 持久化与安全 | [`apps/api/internal/store/`](../../apps/api/internal/store/) · [`security/`](../../apps/api/internal/security/) | SQLite WAL 读写连接池与表结构、bcrypt/代理鉴权、PBKDF2-SHA256 密钥派生、Origin/CSRF 防护、AES-256-GCM 凭据加密 |
| 协议与订阅源防护 | [`apps/api/internal/coreclient/`](../../apps/api/internal/coreclient/) · [`dae/`](../../apps/api/internal/dae/) · [`subscription/`](../../apps/api/internal/subscription/) | 控制器请求封装、dae 接口探测与异步任务等待、DNS 固定与私网/Fake-IP 拦截 |
| 流分发与平台基础 | [`apps/api/internal/stream/`](../../apps/api/internal/stream/) · [`platform/`](../../apps/api/internal/platform/) · [`observability/`](../../apps/api/internal/observability/) | 多订阅方共享 WebSocket/SSE 上游转发、统一 HTTP 客户端池、结构化脱敏日志、RFC 9457 错误响应与 Prometheus 指标 |
| API 契约 | [`packages/api-contract/openapi.yaml`](../../packages/api-contract/openapi.yaml) | 统一接口定义，通过 `pnpm generate` 同步生成 [`contract.gen.go`](../../apps/api/internal/contract/contract.gen.go) 与 [`schema.ts`](../../packages/api-contract/schema.ts) |
| 前端 SPA | [`apps/web/src/`](../../apps/web/src/) | `styles/` 主题 Token 与 Tailwind CSS 4；`lib/queries/` 数据查询；`shell/` 控制台外壳；`views/` 与 `visual/` 业务视图及拓扑诊断 |
| 媒体解锁探测 | [`apps/api/internal/media/`](../../apps/api/internal/media/) | 内置纯 Go 探测实现（`GPL-3.0-only`），经由当前实例混合代理端口执行解锁检测 |

## 状态归属与并发一致性

| 数据类别 | 存放位置 | 并发与恢复策略 |
| --- | --- | --- |
| 运行时代理选择、规则、连接、TUN | 当前代理控制器 | 写入后即时向控制器回读核验（如切链回读、TUN 状态校验） |
| 订阅库、覆写、基线、历史修订、偏好、凭据 | Go 服务独占 SQLite WAL | 偏好采用事务内字段级合并；原文编辑与发布携带版本/SHA-256 校验，冲突返回 HTTP `409`（RFC 9457 `application/problem+json`） |
| 自动代理配置（PAC） | SQLite 按实例存储 | 发布保存参数、脚本与访问令牌；更换控制器来源时在同一事务内使旧 PAC 失效 |
| 完整面板备份快照 | `/backups` 目录（默认命名卷 `hoprism-backups`） | 通过 SQLite `VACUUM INTO` 生成在线一致性快照；恢复时替换工作区并轮换 `X-Hoprism-Generation` 与所有来源标识 |
| 页面局部布局与列偏好 | 浏览器本地存储 | 列宽、排序方向、日志视图选项按设备本地保存 |
| PWA 静态外壳 | 浏览器 Cache Storage | 构建清单覆盖静态入口与依赖，私有 `/api` 响应不写入离线缓存 |

## 配置发布与故障恢复

![配置发布时序](publication.png)

* 原始图文件：[publication.mmd](publication.mmd) · [publication.svg](publication.svg)

1. 导入、编辑与自动刷新只更新当前实例的订阅库，不会自动修改正在运行的内核。
2. 极简空内核在首次启用订阅时会自动从运行态合成并校验最小启动基线；对于已有自定义策略组或非标准规则集的 Mihomo 实例，首次执行整套 YAML 发布前须提供当前正在使用的启动配置作为基线（因为内核控制器仅暴露部分运行字段，不能代替完整 `config.yaml`）。
3. 确认发布后，服务端先在本地完成序列改写、YAML Merge 覆写与 QuickJS 扩展渲染，并通过 `PUT /configs` 提交配置后再回读策略组与规则核对；断线或结果不确定时显式标记状态并**禁止静默重发或偷偷回退**。

## 实时流复用与来源隔离

- 同一浏览标签页对同一实例、同一来源版本与同一主题共享一条 WebSocket（[`apps/web/src/lib/stream.ts`](../../apps/web/src/lib/stream.ts)），日志页另由会话级日志存储（[`apps/web/src/lib/log-store.ts`](../../apps/web/src/lib/log-store.ts)）复用当前来源缓存；Go 服务端 [`stream.Hub`](../../apps/api/internal/stream/hub.go) 对同一 `FeedKey` 复用上游连接（Mihomo WebSocket / dae SSE）。
- 快照类主题（`connections`、`memory`）仅向慢读端保留最新 1 帧，在最后一个订阅者断开时释放上游连接；`traffic` 在默认开启分钟级统计聚合（`HOPRISM_METRICS_ROLLUP_ENABLED=true`）时由后台采集器对 Clash 系内核（`mihomo`、`smart`、`honk`、`refind`，排除 `dae`）保持订阅，关闭该开关后恢复按需释放；事件流 `events` 为每个订阅者提供 64 帧背压发送缓冲（满时丢弃慢消费帧，断线续接依赖上游 SSE `Last-Event-ID`）；`logs` 由后台采集器维护双层环形缓冲（[`stream.LogRing`](../../apps/api/internal/stream/logring.go)，常规日志与 `debug`/`trace` 分开限额），前端通过 `?replay=1&since=<seq>` 回放并增量续传。
- 每条控制器记录均绑定随机生成的 `sourceVersion`。若后端更换了地址、类型或凭据，服务端会轮换 `sourceVersion` 并以关闭码 `4009` 终止旧订阅流；携带过期 `X-Hoprism-Source` 的请求收到 HTTP `409`，前端随即清除旧缓存与流订阅并提示刷新控制器。

## 重新生成架构图

如修改 `topology.mmd` 或 `publication.mmd`，可在仓库根目录重绘 SVG 与双倍分辨率 PNG：

```sh
for name in topology publication; do
  pnpm dlx @mermaid-js/mermaid-cli@11.12.0 \
    -i "docs/architecture/$name.mmd" -o "docs/architecture/$name.svg" -b white
  pnpm dlx @mermaid-js/mermaid-cli@11.12.0 \
    -i "docs/architecture/$name.mmd" -o "docs/architecture/$name.png" -w 1600 -s 2 -b white
done
```
