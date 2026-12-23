# Browser Acceptance Suite

The standard fixture starts a temporary Hoprism server and a private SQLite database for each test.

| Scope                                                              | Command                                                                                    |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Everyday Chromium checks                                           | `pnpm test:e2e:smoke`                                                                      |
| Everyday Firefox and WebKit checks                                 | `pnpm test:compat --project=firefox --project=webkit --workers=2 cross-browser.compat.mjs` |
| Full Chromium regression, then isolated performance and retention  | `pnpm test:e2e:acceptance`                                                                 |
| Full Firefox and WebKit checks                                     | `pnpm test:compat --project=firefox --project=webkit --workers=2`                          |
| All compatibility projects, including the extra Chromium viewports | `pnpm test:compat`                                                                         |
| One file on one device                                             | `pnpm test:e2e onboarding.spec.mjs --project=mobile`                                       |
| Two Docker images for PWA upgrade and rollback                     | `pnpm test:pwa-docker`                                                                     |

Ordinary pushes to `main` and pull requests run the everyday checks. Release branches, pull requests from or into those branches, release tags and manual CI runs use the full suites. CI already covers Chromium in the first pass, so the compatibility step runs Firefox and WebKit only. Manual runs also repeat PWA upgrades and rollbacks.

New `*.spec.mjs` files enter full regression automatically. Add a filename to [smoke.txt](smoke.txt) only for critical everyday workflows. List timing-sensitive files in [performance.txt](performance.txt) to run them serially after regression. Keep the two lists disjoint. Use `pnpm test:e2e:smoke --list` to inspect the selection without launching browsers.

## Local Setup

```sh
pnpm install --frozen-lockfile
pnpm build
export HOPRISM_ALTERNATE_WEB_DIST="$PWD/.artifacts/alternate-web"
pnpm --filter @hoprism/web exec vite build --assetsDir assets/alternate --outDir "$HOPRISM_ALTERNATE_WEB_DIST"
(cd apps/api && go build -o hoprism ./cmd/hoprism && go test -tags browserfixture -c -o hoprism-source.test ./internal/server)
pnpm exec playwright install --no-shell chromium firefox webkit
export MIHOMO_BIN=/absolute/path/to/test-mihomo
pnpm test:e2e:smoke
```

- `HOPRISM_WEB_DIST` defaults to `apps/web/dist`. PWA deployment tests require a second build with distinct asset URLs. Missing `HOPRISM_ALTERNATE_WEB_DIST` skips them locally and fails setup on GitHub Actions.
- `MIHOMO_BIN` enables real-core chain, backup, scheduler and forwarding specs. Missing it skips real-core tests locally and fails setup in CI.
- `HOPRISM_API_BIN` overrides the compiled Go API binary path.
- `HOPRISM_SOURCE_TEST_BIN` points to the isolated TLS/DNS test binary used by `subscription-source.spec.mjs` and `insights.spec.mjs`.
- `HOPRISM_DOCKER_TUN_TEST=1` enables Docker TUN cases (see [the TUN guide](../../docs/guide/tun.md)).
- `HOPRISM_FULL_SOAK=1` enables the 30-minute log retention soak test (`soak.spec.mjs`).
- `HOPRISM_EVIDENCE_DIR` exports individual JSON attachments. `HOPRISM_PLAYWRIGHT_OUTPUT` selects the output directory for a single suite. CI uploads reports, failure screenshots and live-network evidence in `acceptance-evidence`.

Run `pnpm test:e2e:performance` on an idle machine. With 10,000 connections, desktop filter input-to-paint P95 must stay below 200 ms. The 4× CPU slowdown reports the same target as a warning because the effective speed depends on the host. Both workloads check the displayed results, every snapshot's order and counters, and the mean send and receive intervals (700–1,300 ms).

## Key Suites

- **Subscriptions & deployment**: `subscription-source.spec.mjs`, `pwa.spec.mjs`, `pwa-update.spec.mjs`, `pwa-deployment.spec.mjs`, `lazy-route-recovery.spec.mjs`, `restricted-storage.spec.mjs`.
- **Core control & concurrency**: `onboarding.spec.mjs`, `source-refresh-race.spec.mjs`, `source-version.spec.mjs`, `controller-edit-race.spec.mjs`, `stream-lifecycle.spec.mjs`, `connection-churn.spec.mjs`, `real-connections.spec.mjs`, `chains.spec.mjs`.
- **UI & performance**: `performance.spec.mjs`, `shell-layout.spec.mjs`, `field-and-proxy-layout.spec.mjs`, `home-settings-layout.spec.mjs`, `stream-list-visual.spec.mjs`, `mobile-gestures.spec.mjs`, `large-log.spec.mjs`, `geoip-database.spec.mjs`, `baseline-recovery.spec.mjs`.
- **Backups & maintenance**: `profile-storage.spec.mjs`, `verge-zip.spec.mjs` ([Verge ZIP scope](../../docs/guide/subscriptions.md#3-从-clash-verge-rev-迁移verge-zip)), `backup-history.spec.mjs`, `webdav-backup.spec.mjs`, `settings-proxy-access.spec.mjs`, `settings-navigation.spec.mjs`.

## Test Conventions

- **Selector & accessibility checks**: Tests locate UI controls by ARIA role and accessible name, and verify keyboard navigation (`controlTabKeys(browserName)` handles macOS WebKit `Option-Tab`), scroll containers, and narrow-screen layouts.
- **Layout assertions**: Visual and skeleton specs compare relative alignment and container bounds rather than hardcoding pixel coordinates.
- **Headless shell on macOS**: Playwright uses full Chromium (`channel: 'chromium'`) rather than the legacy headless shell so `requestAnimationFrame` timers advance normally.
- **Offline isolation**: External media endpoints are mocked locally in unit/browser fixtures; live-network container tests live separately in `tests/live-network/`.
