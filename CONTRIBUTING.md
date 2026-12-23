# Contributing to Hoprism

Thank you for your interest in contributing to Hoprism!

## Prerequisites

- **Node.js**: 24+ and **pnpm** `10.32.1`
- **Go**: 1.27.5 with CGO enabled and a C compiler (`gcc` or `clang`, required by `go test -race`)
- **Python**: 3.10+ (used by helper and readiness test scripts under `tests/`)
- **`zip` / `unzip`**: required by Docker deployment bundle packaging tests
- **Docker** (optional): required for container smoke checks, multi-instance tests, or running Go checks in isolated toolchains

## Repository Structure

```text
hoprism/
├── apps/
│   ├── api/                 # Go backend (cmd/hoprism, cmd/hoprism-init, internal/)
│   └── web/                 # React 19 + TypeScript + Vite 8 + Tailwind CSS 4 SPA
├── packages/
│   └── api-contract/        # OpenAPI 3.0.3 spec + generated TS/Go contract bindings
├── deploy/                  # Prebuilt Docker Compose files and env example
├── docs/                    # Architecture, guides, development, and attribution docs
├── tests/                   # Unit, real-core, live-network, and Playwright suites
└── tools/                   # Release packaging, GeoIP DB builder, and upstream verification
```

## Development Workflow

### 1. OpenAPI Contract

HTTP routes, request/response schemas, and RFC 9457 Problem Details are defined in [`packages/api-contract/openapi.yaml`](packages/api-contract/openapi.yaml).
Do **not** edit `packages/api-contract/schema.ts`, `apps/api/internal/server/routes.gen.go` or `apps/api/internal/contract/contract.gen.go` by hand. Whenever you modify the API specification:

```sh
pnpm generate
pnpm check:contract
```

### 2. Code Style & Static Checks

- **Formatting & Linting**: Root `.editorconfig` and [Biome](biome.json) govern TypeScript, React, CSS and JSON formatting. Run:
  ```sh
  pnpm format
  pnpm format:check
  pnpm lint
  ```
- **UI Controls Check**: Raw `<button>`, `<input>`, `<select>`, `<textarea>`, `<form>`, `<dialog>`, and browser `alert`/`confirm`/`prompt` calls are forbidden outside `apps/web/src/components/ui/`:
  ```sh
  pnpm --filter @hoprism/web check:controls
  ```
- **TypeScript**:
  ```sh
  pnpm typecheck
  ```
- **Go**: Configured via [`apps/api/.golangci.yml`](apps/api/.golangci.yml) (excludes `*.gen.go`):
  ```sh
  pnpm build
  pnpm check:api
  ```

### 3. Running Locally

Target `main` for pull requests (unless a release branch is explicitly active). Set `HOPRISM_DEV_API` to override the Vite API proxy target.

Start the Go API and Vite dev server in two terminals:

```sh
# Terminal 1 (API listens on http://0.0.0.0:9280 by default)
cd apps/api && go run ./cmd/hoprism

# Terminal 2 (Vite listens on http://127.0.0.1:4178 and proxies /api)
pnpm dev
```

### 4. Testing Before Opening a Pull Request

Run the full check suite from the repository root:

```sh
pnpm check
```

`pnpm check` validates the contract, remote lab readiness tests, formatting, workflows, UI controls, translations and types. It builds the web app, runs Node tests, and checks Go code with the pinned linter, `go vet`, embedded asset tests and `go test -race`.

For UI, routing, or runtime changes, build and run Playwright end-to-end tests (`pnpm test:e2e`; see [`tests/browser/README.md`](tests/browser/README.md)).

## Upstream Attribution & Licensing

Hoprism is licensed under **GPL-3.0-only** ([LICENSE](LICENSE)). Any third-party verbatim files tracked in [`tools/upstreams.json`](tools/upstreams.json) and license notices in [`docs/THIRD-PARTY.md`](docs/THIRD-PARTY.md) must keep intact checksums and attribution.

Maintainers cutting releases should follow [`docs/development/releasing.md`](docs/development/releasing.md).
