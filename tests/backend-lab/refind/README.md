# reF1nd 手测

在面板「设置 → 后端管理」绑定并选择 **reF1nd**（例如 `http://host.docker.internal:19405`，本地代理端口 `19905`，运行 `sing-box 1.14.7-reF1nd`）。相关测试说明见[测试与验收](../../../docs/development/testing.md)。

## 查看规则是否生效

先运行以下命令，记下 `refind` 和 `egress` 两个容器的地址。每次代理请求返回的 `peer` 就是目标服务实际看到的出口。

```sh
docker inspect --format '{{.Name}} {{(index .NetworkSettings.Networks "hoprism-backend-lab").IPAddress}}' hoprism-backend-lab-refind-1 hoprism-backend-lab-egress-1
curl --noproxy '' --proxy http://127.0.0.1:19905 http://origin:8000/probe/refind-http
curl --noproxy '' --socks5-hostname 127.0.0.1:19905 http://origin:8000/probe/refind-socks
```

1. 使用 `Rule` 模式。在代理页的 `Lab Route` 组中选择 `Lab Direct` 后重跑请求，`peer` 应为 `refind` 的地址。选择 `Lab Egress` 后重跑，`peer` 应为 `egress` 的地址。
2. 在规则页能看到 `domain=origin → route(Lab Route)`。复测规则启停时，保持 `Lab Egress`，在规则设置中开启「详细列表（命中统计与操作）」，找到 `domain=origin`。停用它再请求，`peer` 应变为 `refind`。重新启用再请求，`peer` 应回到 `egress`。
3. 切到 `Global` 后重跑，`peer` 应为 `egress`。切到 `Direct` 后重跑，`peer` 应为 `refind`。测完后恢复 `Rule`，在 `Lab Route` 中选回 `Lab Direct`。

## 验证连接

打开连接页，再在终端执行下方命令。每次请求在目标端等待三秒，持续观察时可重复执行。连接详情应能看到 `domain=origin => route(Lab Route)`。在该请求返回前断开它，终端会得到代理错误；之后的新请求仍能返回 `marker` 和 `peer`。

```sh
curl --fail --show-error --noproxy '' --proxy http://127.0.0.1:19905 http://origin:8000/hold/refind-held
```

规则接口给可切换的规则提供 UUID，已启用时省略 `disabled`，已停用时返回 `disabled: true`。连接接口的 `rule` 是完整的「条件 => 动作」，`rulePayload` 为空。两边都可以直接从实验面板对应的控制 API 读回核实。详见[上游规则实现](https://github.com/reF1nd/sing-box/blob/e206853d1d7439d988181725c4fcb879dd9a0255/experimental/clashapi/rules.go)和[上游连接实现](https://github.com/reF1nd/sing-box/blob/e206853d1d7439d988181725c4fcb879dd9a0255/experimental/clashapi/connections.go)。

## 重跑浏览器验收

在仓库根目录执行 `node tests/backend-lab/refind/browser.mjs`。脚本会在 Chromium 中开启「停用时断开命中该规则的连接」，同时发出两条真实请求。它核对命中连接被断开、另一条连接正常完成，以及停用和启用后的出口。请在专用 reF1nd 实例空闲时运行，结束后会恢复规则、内核模式、组选项和规则页偏好。
