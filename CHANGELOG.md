# Changelog

All notable changes to Hoprism will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - Unreleased

Release notes in [English](docs/release-notes/v0.1.1-en.md) and [简体中文](docs/release-notes/v0.1.1-zh.md).

### Added

- View existing Mihomo providers and the selected node’s source without importing a profile. Traffic and expiry can each fall back to labeled node metadata.
- Save the current proxy choice for subscription imports and updates. Suggest a proxy address for PAC clients and show runtime settings when the original YAML is unavailable.
- Stream batch probes, distinguish failed probes from timeouts and report closed, missing and failed connections separately.

### Changed

- Combine startup requests, support incremental connection updates, and reuse rule summaries, search indexes and cached views. Reduce repeated work in logs, large editors and publication previews.
- Prefer the eligible deployment proxy for version checks, honor environment proxy settings and retry selected network failures directly.
- Register startup configuration on demand. Stabilize dialog sizing, allow group header clicks and identify disabled ports.
- The runtime-profile endpoint can return an object containing `runtime` in addition to the existing YAML string. Integrations should handle both.
- Verify release notes, signing keys, candidate contents and published multi-platform version tags.

### Fixed

- Keep preview and activation separate when resuming after registration or recovery.
- Rebuild name-dependent scripts on profile rename without refetching unchanged subscriptions. Preserve JavaScript property semantics and isolate each execution.
- Record failed batch disconnects in the audit log and avoid replaying requests on controller or network errors.

## [0.1.0] - 2026-12-21

Initial open-source release of Hoprism. See the full release notes in [English](docs/release-notes/v0.1.0-en.md) and [简体中文](docs/release-notes/v0.1.0-zh.md).

### Added

- Isolated multi-core web console for Mihomo, Mihomo Smart, Honk, reF1nd, and `dae` over controller APIs without mounting core config directories.
- Built-in multi-user authentication with web-based initial admin setup, per-controller RBAC permissions, CLI password reset, and optional master-key encryption at rest.
- Subscription management (Clash YAML, Base64, node links), raw YAML/rule/merge/QuickJS script overrides, pre-publish diff preview, and revision rollback.
- Cross-subscription multi-hop proxy chains, latency testing, live traffic/connections/logs/memory streams, 2D/3D route maps, offline GeoIP lookup and updates, and media/AI unlock checks.
- Full snapshots, JSON/Clash Verge ZIP backups, WebDAV sync, webhook notifications, audit logs, Prometheus metrics, and signed in-app updates with rollback.
- Multi-arch Docker image (`linux/amd64`, `linux/arm64`) and standalone Linux/macOS (`amd64`/`arm64`) binary archives.
