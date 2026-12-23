# Changelog

All notable changes to Hoprism will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-21

Initial open-source release of Hoprism. See the full release notes in [English](docs/release-notes/v0.1.0-en.md) and [简体中文](docs/release-notes/v0.1.0-zh.md).

### Added

- Isolated multi-core web console for Mihomo, Mihomo Smart, Honk, reF1nd, and `dae` over controller APIs without mounting core config directories.
- Built-in multi-user authentication with web-based initial admin setup, per-controller RBAC permissions, CLI password reset, and optional master-key encryption at rest.
- Subscription management (Clash YAML, Base64, node links), raw YAML/rule/merge/QuickJS script overrides, pre-publish diff preview, and revision rollback.
- Cross-subscription multi-hop proxy chains, latency testing, live traffic/connections/logs/memory streams, 2D/3D route maps, offline GeoIP lookup and updates, and media/AI unlock checks.
- Full snapshots, JSON/Clash Verge ZIP backups, WebDAV sync, webhook notifications, audit logs, Prometheus metrics, and signed in-app updates with rollback.
- Multi-arch Docker image (`linux/amd64`, `linux/arm64`) and standalone Linux/macOS (`amd64`/`arm64`) binary archives.
