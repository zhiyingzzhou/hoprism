# Hoprism Documentation / 文档

- **English**: [Deployment Guide](guide/deployment.en.md) · [Release Notes (v0.1.0)](release-notes/v0.1.0-en.md) · [Contributing](../CONTRIBUTING.md) · [Third-Party Licenses](THIRD-PARTY.md) · [Security Policy](../SECURITY.md)

## 安装与使用（中文）

- [部署、反向代理、认证与备份](guide/deployment.md)：Docker Compose、宿主机/伴生 Mihomo 接入、Caddy/Nginx 反代配置、登录认证、完整备份与升级
- [版本发布说明（v0.1.0）](release-notes/v0.1.0-zh.md)：当前版本变化与升级说明
- [订阅导入、覆写与 DNS](guide/subscriptions.md)：订阅导入与安全校验、QuickJS 扩展脚本、Verge 备份迁移与 DNS 覆写
- [TUN 虚拟网卡](guide/tun.md)：开启 TUN 模式、Docker 权限配置与参数修改
- [dae 原生接入](guide/dae.md)：连接 dae 控制接口、支持的页面能力与断线重连
- [流量、连接、地图与诊断](guide/network-views.md)：实时流量、2D/3D 路由地图、离线 GeoIP 与出口 IP 查询

## 设计与开发

- [架构概览](architecture/overview.md)：前后端分工、SQLite 存储与配置发布流程
- [开发指南](../CONTRIBUTING.md)：环境准备、接口代码生成、检查脚本与提交流程
- [测试说明](development/testing.md)：单元测试、Go `-race`、Playwright 浏览器测试与真实内核测试
- [发版与签名](development/releasing.md)：Ed25519 发布签名与维护者发版步骤
- [上游同步](development/upstream-sync.md)：用 `tools/upstreams.json` 跟踪并核对上游文件
- [第三方组件与许可](THIRD-PARTY.md)：开源许可证与上游致谢
- [安全策略](../SECURITY.md)：安全边界与漏洞反馈方式
