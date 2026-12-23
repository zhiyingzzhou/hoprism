# 上游同步与完整性校验

Hoprism 可完全独立构建与部署，无需在本地克隆任何上游参考仓库。针对参考代码、固定测试镜像及逐字复用文件，仓库通过 [`tools/upstreams.json`](../../tools/upstreams.json) 与 [`tools/upstreams.mjs`](../../tools/upstreams.mjs) 锁定上游版本和 SHA-256 摘要。

## 上游基线

| 项目 | 锁定版本 / 提交 | 对应范围 |
| --- | --- | --- |
| Clash Verge Rev | `v2.5.10`（`c83f7ad529c7`） | 桌面操作语义、Verge ZIP 备份格式、`crates/clash-verge-media-unlock` 探测语义（已改写为纯 Go 实现 `apps/api/internal/media/`，`GPL-3.0-only`） |
| zashboard | `v3.30.0`（`bf4f00bb8d90`） | 代理页显示选项、搜索语法、触摸手势语义与 dae 协议回归参考 |
| Mihomo | `v1.19.33`（`3f27ef39f8c9`） | Go `common/convert` 订阅格式转换库与测试用固定容器镜像 |

## 校验命令

- 离线构建校验：`pnpm test:unit` 会自动核对所有在 `tools/upstreams.json` 中登记的本地副本及许可证原文 SHA-256，以及测试镜像版本声明。
- 如需对比本地克隆的上游新标签变化：
  ```sh
  node tools/upstreams.mjs verge /path/to/clash-verge-rev
  node tools/upstreams.mjs zashboard /path/to/zashboard
  node tools/upstreams.mjs mihomo /path/to/mihomo
  ```
- 若同步新版本上游或调整接口：涉及 HTTP 契约变更请先修改 [`packages/api-contract/openapi.yaml`](../../packages/api-contract/openapi.yaml) 并运行 `pnpm generate`；涉及界面控件调整请通过 `pnpm --filter @hoprism/web check:controls` 与跨浏览器回归。
