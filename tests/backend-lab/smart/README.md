# Mihomo Smart 手测

在面板「设置 → 后端管理」绑定并选择 **Mihomo Smart**（例如 `http://host.docker.internal:19404`，本地代理端口 `19904`，测试基线版本 `alpha-smart-1348c4d`）。相关测试说明见[测试与验收](../../../docs/development/testing.md)。

## 核对真实出口

```sh
docker inspect --format '{{.Name}} {{(index .NetworkSettings.Networks "hoprism-backend-lab").IPAddress}}' hoprism-backend-lab-smart-1 hoprism-backend-lab-egress-1
curl --noproxy '' --proxy http://127.0.0.1:19904 http://origin:8000/probe/smart-http
curl --noproxy '' --socks5-hostname 127.0.0.1:19904 http://origin:8000/probe/smart-socks
```

在规则模式下，从代理页 `Lab Route` 组选择 `DIRECT`，两条请求返回的 `peer` 应等于 `smart` 容器的地址。选回 `Ranked` 再运行，`peer` 应等于 `egress` 的地址。`Ranked` 的两个真实候选分别通过 SOCKS5、HTTP 访问同一台实验出口。每次请求只应命中其中一个。

## 观察 Smart 反馈

1. 保持 `Lab Route` 为 `Ranked`，先打开连接页。执行下面的命令，打开目标为 `origin:8000` 的活动连接详情。为方便点选，可以重复执行。
2. 详情中应出现 `Ranked` 的链路。对正在运行的这条连接点「Smart 降权」并确认，终端应收到代理错误。在反馈后重新执行普通 `/probe/` 请求，仍应收到自己的 `marker` 和出口 `peer`。
3. 在代理页设置的「生效路径」选择 `Ranked`。上游有排名时，「Smart 节点权重」会显示各节点的数据。上游约每五分钟调度排名更新，另有独立的目标预取与缓存周期。清空 Smart 权重后，排名需要随真实请求重新积累。

```sh
curl --fail --show-error --noproxy '' --proxy http://127.0.0.1:19904 http://origin:8000/hold/smart-feedback
```

延迟测试与业务请求使用同一实验目标的两个 Docker 名称。Smart 会跳过与测速 URL 主机名相同的连接统计，业务演练请使用上方命令里的 `origin`。详见[上游 Smart 组实现](https://github.com/vernesong/mihomo/blob/1348c4d2dee81f6941443b3d8b8a78a602b3d89c/adapter/outboundgroup/smart.go)和[连接反馈实现](https://github.com/vernesong/mihomo/blob/1348c4d2dee81f6941443b3d8b8a78a602b3d89c/hub/route/connections.go)。

要在隔离实验面板（默认 `http://127.0.0.1:18874`）重跑降权操作，在规则模式下从仓库根目录执行 `node tests/backend-lab/smart/browser.mjs`。测试在 Chromium 的连接详情中先取消、再确认对自己建立的 HTTP CONNECT 隧道降权，核对内核连接和客户端都已断开，然后通过 HTTP 和 SOCKS5 分别发出新请求，核对实际出口并恢复原组选项。
