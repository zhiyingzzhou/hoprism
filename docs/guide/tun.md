# TUN 虚拟网卡管理

首页的「网络设置」卡片和「设置 → 虚拟网卡模式」页面会读取当前代理内核真实的 TUN 状态，支持直接开启、关闭和调整参数。

## 参数说明与生效范围

- 对支持细粒度参数编辑的内核（如 Mihomo、Mihomo Smart），点「虚拟网卡模式」旁边的设置图标即可修改：协议栈（`stack`）、网卡名（`device`）、`mtu`、`auto-route`、`auto-redirect`、`strict-route`、`auto-detect-interface`、`dns-hijack` 和自定义排除网段 `route-exclude-address`。
- 如果当前接入的内核只提供布尔开关，界面只保留启停控制；未开启 TUN 控制接口的精简版内核则不显示开关行。
- 页面里修改的 TUN 参数通过控制接口实时热更新到内核并立即回读确认；如果想让内核容器重建后仍保留这些设置，可在「设置 → 备份设置」导出完整配置写回内核启动文件，或在订阅覆写里固定 `tun` 字段。

## Docker 容器运行内核时的权限要求

当代理内核跑在 Docker 容器里时，虚拟网卡和路由规则建在**内核容器自己的网络命名空间**中，需要给内核容器挂载设备与网络权限（面板容器不需要这些权限）：

```yaml
services:
  mihomo:
    devices:
      - /dev/net/tun:/dev/net/tun
    cap_add:
      - NET_ADMIN
```

如果开启 TUN 后面板报错或内核日志出现 `Start TUN listening error`，检查内核容器是否已经挂载 `/dev/net/tun`、宿主机是否加载了 `tun` 内核模块。
