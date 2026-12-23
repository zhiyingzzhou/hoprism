# dae 手测

在面板「设置 → 后端管理」绑定并选择 **dae**（运行 `dae v2.1.3` 原生 eBPF 数据面，例如 `http://host.docker.internal:19402`，控制器令牌保存在实验目录 `.data/secret`）。协议说明见[dae 原生控制器接入](../../../docs/guide/dae.md)。

## 验证真实代理流量

在宿主机执行以下命令。它在 dae 容器自己的实验网络中发起真实 HTTP 请求。`marker` 可自行更名，`peer` 是目标服务实际看到的来源地址。

```sh
docker exec hoprism-backend-lab-dae-1 nsenter --net=/run/lab-netns wget -T 5 -qO- http://origin:8000/probe/dae-before
docker inspect --format '{{.Name}} {{(index .NetworkSettings.Networks "hoprism-backend-lab").IPAddress}}' hoprism-backend-lab-egress-1 hoprism-backend-lab-dae-1
```

1. 在组 `lab` 中选择 `lab-http`，运行上述请求。`peer` 应匹配 `egress` 的地址。在面板的流记录中检查该请求的出口组和节点。再选回 `lab-socks`，把标记改成 `dae-socks` 重测。两个节点通过不同协议访问同一个出口，因此 `peer` 相同。
2. 在面板暂停 dae，把标记改成 `dae-suspended` 重测。此时 `peer` 应为 `dae` 容器的地址。在面板恢复 dae，再用 `dae-resumed` 发起请求，`peer` 应重新匹配 `egress`。
3. 要观察单条活动连接，在一个终端运行下方命令，随即在面板连接页找到目的端口 `8000` 的新连接，等待或手动断开。实验目标每次等待三秒才返回。

```sh
docker exec hoprism-backend-lab-dae-1 nsenter --net=/run/lab-netns wget -T 6 -qO- http://origin:8000/hold/dae-connection
```

## 重跑自动验收

以下专项脚本使用 `18874` 的 Hoprism，操作的是同一台 dae。第一条核对接口、配置和真实流量，会短暂切换节点并暂停、恢复 dae。第二条还会重启 dae 容器。验收结束后恢复原策略成员和配置内容。

```sh
node tests/backend-lab/dae/verify.mjs
node tests/backend-lab/dae/verify.mjs --restart
```

## 测试范围

本实验只将实验网络内目标端口 `8000` 的流量送往 `lab`，不影响宿主机或现有代理。`/run/lab-netns` 是启动 dae 前保留的容器网络命名空间；dae 启动后会建立自己的透明代理命名空间，单独运行 `docker exec ... wget` 会走不同的网络路径。

命名卷 `hoprism-backend-lab_dae-config` 保存原生配置文件。当前示例提供两个内联节点；控制 API 允许编辑路由等配置分片，入口 `config.dae` 只读，暂不支持新建配置文件、在线更新 Geo 数据和增删提供者。dae 的策略组选择保存在内存中，重载或重启后会恢复为配置里的首个节点 `lab-socks`。

测试环境只覆盖 Docker 内网 IPv4/TCP，不包含公网出口、IPv6 或 UDP 转发，流记录范围以 dae 自身上报为准。

独立部署需要 Linux 内核支持 eBPF，并赋予 `NET_ADMIN`、`BPF`、`PERFMON`、`SYS_ADMIN` 权限及私有 cgroup、网络命名空间和 bpffs。参考资料：[官方发布](https://github.com/daeuniverse/dae/releases/tag/v2.1.3) · [API 配置](https://github.com/daeuniverse/dae/blob/v2.1.3/docs/en/configuration/api.md) · [控制接口](https://github.com/daeuniverse/dae/blob/v2.1.3/docs/en/development/api.md)。
