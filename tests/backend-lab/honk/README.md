# Honk 手动测试

在面板「设置 → 后端管理」绑定并选择 **Honk**（例如 `http://host.docker.internal:19403`，密钥保存在实验目录 `.data/secret`）。Honk 用 eBPF 捕获容器里的出站请求，测试时在容器内发起；面板可查看并断开指定连接，首页模式按钮按协议语义禁用。相关测试说明见[测试与验收](../../../docs/development/testing.md)。

| 操作                                                     | 可以看到什么                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 在规则模式下打开「代理」，展开 `Lab`                     | 当前节点为 `lab-socks`。测速地址可用 `http://origin:8000/probe/honk-latency`。                                                                |
| 打开「连接」，运行下方第一条命令                         | 请求保持约 3 秒。活动连接显示 `wget`、目标端口 `8000`、规则 `dip` 和链路 `lab-socks → Lab`。自然完成时，返回的 `peer` 等于实验出口容器的 IP。 |
| 再发一次请求，在这 3 秒内点该行的「断开」                | 这一行消失，终端里的 `wget` 以失败退出。首页「Honk 出站统计」显示 `Lab` 的累计连接数与字节数。                                                |
| 切到「直连」，重新请求，再切回「规则」后重试             | 直连时 `peer` 为 Honk 自己的容器 IP。规则模式下恢复为出口容器 IP。地址会随 Docker 网络变化，可用下方第二条命令核对。                          |
| 切到「全局」，在 `GLOBAL` 中选择 `lab-socks` 或 `direct` | 同一请求分别返回出口或 Honk 自己的 IP。手测结束后可把 `GLOBAL` 选回 `Lab`，模式切回「规则」。                                                 |

```sh
docker exec hoprism-backend-lab-honk-1 wget -Y off -T 6 -qO- http://origin:8000/hold/honk
docker inspect -f '{{.Name}} {{(index .NetworkSettings.Networks "hoprism-backend-lab").IPAddress}}' hoprism-backend-lab-{honk,egress}-1
```

在仓库根目录运行 `node tests/backend-lab/honk/verify.mjs` 可重测鉴权、真实转发、出站统计、定向断开、模式恢复及节点和组测速。运行前请选择「规则」，期间让脚本独占这台实验内核。

测试环境使用官方 `v0.1.0-beta.7` 镜像验证 IPv4 TCP（`lab-socks` SOCKS5 出口；HTTP/SOCKS/mixed 端口均为 0，`/stats` 与 `/memory` 来自真实内核；未覆盖 UDP/IPv6/QUIC）。Honk 的 Clash 接口支持在 Selector 中选直系成员，自动策略组由内核自动选择，配置写入仅开放内核支持的运行模式。

容器使用私有 cgroup 和网络命名空间，eBPF 只绑定该容器的 `eth0`。需要 Linux 内核允许 eBPF、网络命名空间和本服务声明的 capabilities。如果启动日志报告创建 eBPF 或挂载 proc 失败，请先核对所用 Docker Linux 虚拟机的能力。`net.core` 在此实验内保持只读，启动时设置两个 socket 缓冲区上限可能留下警告，可用真实请求验证 TCP 转发。

上游控制接口说明见 [Honk v0.1.0-beta.7 API](https://github.com/daeuniverse/honk/blob/v0.1.0-beta.7/doc/en/reference/api.md)。
