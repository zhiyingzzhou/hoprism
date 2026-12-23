# 测试指南

## 自动化测试

在仓库根目录执行 `pnpm check` 可运行完整质量检查。下表列出单独排查时可用的命令。`pnpm build` 已检查 Web 类型，整套检查只额外检查 Node 配置。

| 层次 | 命令 | 覆盖范围 |
| --- | --- | --- |
| 格式与 Lint | `pnpm lint` | Biome 格式、导入排序与代码检查 |
| 工作流 | `pnpm check:workflows` | actionlint 校验 GitHub Actions 工作流 |
| 控件与类型检查 | `pnpm --filter @hoprism/web check:controls && pnpm --filter @hoprism/web check:i18n && pnpm typecheck` | 禁用 `components/ui/` 之外的原生控件、i18n 键对称性以及 TypeScript 类型检查 |
| 契约一致性 | `pnpm check:contract` | 重新生成 OpenAPI TypeScript 与 Go 代码并与仓库提交产物逐字节比对 |
| 前端领域单测 | `pnpm test:unit` | Node `--experimental-strip-types` 运行流快照归并、拓扑几何、DNS 序列化、i18n、代理访问与上游校验等单元测试 |
| Go 后端测试 | `pnpm check:api` | Go 静态分析、数据库、SSRF/来源隔离、发布与备份回滚全量并发竞态测试 |
| Python 脚本测试 | `python3 -B tests/test_remote_lab_readiness.py -v` | 远端实验就绪检查测试 |
| 生产构建与产物检查 | `pnpm build` | Vite 8 生产构建与 PWA 离线清单生成 |

## GitHub Actions 运行范围

质量检查、部署验收和浏览器验收并行执行。部署验收覆盖实际打包的程序、Docker 挂载、备份、冷迁移和真实内核。浏览器验收先检查实时网络，某一步失败后停止后续测试，保留已生成的报告和失败截图。

- `main` 的普通推送和普通 PR 运行 [Chromium 核心流程](../../tests/browser/smoke.txt)，并用 Firefox 和 WebKit 验证节点选择、设置持久化和实时连接。
- `release/**` 分支、涉及该分支的 PR、发布标签和手动运行执行完整回归。Chromium 回归后单独运行[性能与日志保留测试](../../tests/browser/performance.txt)，兼容性阶段只跑 Firefox 和 WebKit。
- 手动运行还会重复验证 PWA 升级与回滚，可按需开启 30 分钟日志保留和 Docker TUN 测试。浏览器与联网报告在 `acceptance-evidence`，真实内核与迁移报告在 `deployment-evidence`。

## 真实内核与 Playwright 浏览器验收

> 以下测试只使用临时 SQLite、模拟服务或独立的测试 Mihomo 进程（`MIHOMO_BIN`），不会改动宿主机的真实配置目录。

1. **安装构建产物与浏览器引擎**：
   ```sh
   pnpm build
   export HOPRISM_ALTERNATE_WEB_DIST="$PWD/.artifacts/alternate-web"
   pnpm --filter @hoprism/web exec vite build --assetsDir assets/alternate --outDir "$HOPRISM_ALTERNATE_WEB_DIST"
   (cd apps/api && go build -o hoprism ./cmd/hoprism && go test -tags browserfixture -c -o hoprism-source.test ./internal/server)
   pnpm exec playwright install --no-shell chromium firefox webkit
   ```
2. **真实内核转发与回滚集成测试**：
   ```sh
   export MIHOMO_BIN=/absolute/path/to/mihomo
   export HOPRISM_API_BIN="$PWD/apps/api/hoprism"
   node tests/real-core.mjs
   ```
3. **Playwright 桌面/移动及跨引擎兼容测试**：
   ```sh
   pnpm test:e2e:smoke       # 日常 Chromium 桌面与移动端
   pnpm test:e2e:acceptance  # Chromium 完整回归，随后串行运行性能与日志保留测试
   pnpm test:compat --project=firefox --project=webkit --workers=2  # 完整兼容性补充检查
   pnpm test:live-network  # 隔离 Docker 容器内的实时日志与 2D/3D 链路验证
   ```

单独排查组件时可用 `pnpm test:e2e form-validation.spec.mjs --project=mobile`。新增 `*.spec.mjs` 自动进入完整回归。只有日常关键流程和需要单独测量的性能用例才需要加入对应清单。要复查额外的 Chromium 视口，可直接运行 `pnpm test:compat`。

更多端到端测试脚本说明请参阅 [`tests/browser/README.md`](../../tests/browser/README.md) 与 [`tests/live-network/README.md`](../../tests/live-network/README.md)。
