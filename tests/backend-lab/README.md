# 多内核测试实验环境

`tests/backend-lab/` 提供基于 Docker Compose 的隔离实验网络，用于在真实代理内核下验证协议兼容、策略切换、规则启停、流量断开与状态回读。

## 目录说明

- [`dae/`](./dae/README.md)：基于 `dae v2.1.3`（原生 eBPF 数据面与控制接口）的测试说明与自动化校验脚本 `verify.mjs`
- [`honk/`](./honk/README.md)：基于 `Honk v0.1.0-beta.7`（eBPF + Clash 控制接口）的测试说明与 `verify.mjs`
- [`refind/`](./refind/README.md)：基于 `sing-box 1.14.7-reF1nd`（规则启停与连接断开）的测试说明与 Playwright 脚本 `browser.mjs`
- [`smart/`](./smart/README.md)：基于 `Mihomo Smart`（权重排序与连接降权反馈）的测试说明与 `browser.mjs`

各子目录的启动与校验命令见对应的 `README.md`；通用多后端 `remote-lab` 就绪测试位于仓库根目录的 `tests/test_remote_lab_readiness.py`。
