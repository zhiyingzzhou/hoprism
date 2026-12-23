# 实时日志与地球链路实测

从仓库根目录运行 `pnpm test:live-network`。需要 Linux/macOS 上可通过本地 Unix socket 使用的 Docker、已安装的 pnpm 依赖、Go 1.27.4+ 及缓存的模块、已安装的 Playwright Chromium。已安装其他 Chromium 时，可指定 `CHROMIUM_PATH`。内核镜像使用 `tools/upstreams.json` 中的固定摘要，须提前导入本地 Docker。测试本身不会拉镜像、下载浏览器、解析公共网站或访问已有面板。

测试编译当前 Go 源码，使用 Vite 提供当前 Web 源码。Mihomo 与 HTTP 回显服务在 `--network none` 的短时容器内运行；HTTP/SOCKS 流量都在容器的 127/8 回环网络内。测试通过受控的本机回环转发连接内核 API，不注入 HTTP 或 WebSocket 响应，也不改主机 TUN、订阅、代理设置或现有容器。

- **日志**：核对订阅前后的行为、原生日志与 Go 转发和 UI 收包、等级/文本/RE2 筛选、详情、JSON 导出、排序、卡片、暂停/继续、真实停机和重启后的重连。
- **链路**：保持实际连接打开。未执行 GeoIP 规则时，两端地区为 `null`，地球不能画线；执行两端规则时内核报告 `cn` 和 `jp`，浏览器分别在 2D/3D 画出一条。同一连接关闭后线消失。`GeoIP.dat` 是本地生成的 32 字节最小测试库，对环回地址赋予的代码**不是公网地理定位**。

退出时清理测试容器、Go/Vite 进程、浏览器和临时配置。`test-results/live-network-*/` 只留下不含真实面板数据的 JSON 和截图。3D 链路会同时校验原生底图和渲染连线；详情见[拓扑与诊断边界](../../docs/guide/network-views.md)。
