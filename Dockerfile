FROM --platform=$BUILDPLATFORM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS web-build
WORKDIR /src
RUN npm install --global pnpm@10.32.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/package.json
COPY packages/api-contract/package.json packages/api-contract/package.json
RUN --mount=type=cache,target=/pnpm/store pnpm install --store-dir /pnpm/store --frozen-lockfile
COPY apps/web/ apps/web/
COPY packages/api-contract/ packages/api-contract/
ARG HOPRISM_WEB_ASSETS_DIR
RUN pnpm build ${HOPRISM_WEB_ASSETS_DIR:+--assetsDir "$HOPRISM_WEB_ASSETS_DIR"}

FROM scratch AS web-dist
COPY --from=web-build /src/apps/web/dist/ /

FROM web-build AS license-files
ARG HOPRISM_VERSION=v0.1.0
COPY tools/release.mjs tools/release.mjs
COPY docs/THIRD-PARTY.md docs/THIRD-PARTY.md
COPY LICENSE NOTICE ./
COPY docs/licenses/ docs/licenses/
RUN node tools/release.mjs third-party --version "$HOPRISM_VERSION" --output-dir /licenses

FROM web-build AS web-assets
RUN find apps/web/dist/"${HOPRISM_WEB_ASSETS_DIR:-assets}" -type f \( -name '*.js' -o -name '*.css' -o -name '*.svg' \) -exec gzip -9n '{}' ';'

FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS go-deps
WORKDIR /src
COPY apps/api/go.mod apps/api/go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY apps/api/ ./

FROM go-deps AS build
ARG TARGETOS
ARG TARGETARCH
ARG HOPRISM_VERSION=v0.1.0
ARG HOPRISM_COMMIT=dev
ARG HOPRISM_BUILD_TIME=
ARG HOPRISM_BUILD_TYPE=dev
ARG HOPRISM_RELEASE_PUBLIC_KEY=
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -trimpath -ldflags="-s -w -X hoprism/internal/systemupdate.ReleasePublicKey=${HOPRISM_RELEASE_PUBLIC_KEY} -X hoprism/internal/sysinfo.Version=${HOPRISM_VERSION} -X hoprism/internal/sysinfo.Commit=${HOPRISM_COMMIT} -X hoprism/internal/sysinfo.BuildTime=${HOPRISM_BUILD_TIME} -X hoprism/internal/sysinfo.BuildType=${HOPRISM_BUILD_TYPE}" -o /hoprism ./cmd/hoprism

FROM go-deps AS panel-build
ARG TARGETOS
ARG TARGETARCH
ARG HOPRISM_VERSION=v0.1.0
ARG HOPRISM_COMMIT=dev
ARG HOPRISM_BUILD_TIME=
ARG HOPRISM_BUILD_TYPE=dev
ARG HOPRISM_RELEASE_PUBLIC_KEY=
COPY --from=web-assets /src/apps/web/dist/ ./internal/webui/dist/
RUN test -s ./internal/webui/dist/index.html && test -s ./internal/webui/dist/sw.js
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -tags embedweb -trimpath -ldflags="-s -w -X hoprism/internal/systemupdate.ReleasePublicKey=${HOPRISM_RELEASE_PUBLIC_KEY} -X hoprism/internal/sysinfo.Version=${HOPRISM_VERSION} -X hoprism/internal/sysinfo.Commit=${HOPRISM_COMMIT} -X hoprism/internal/sysinfo.BuildTime=${HOPRISM_BUILD_TIME} -X hoprism/internal/sysinfo.BuildType=${HOPRISM_BUILD_TYPE}" -o /hoprism-panel ./cmd/hoprism \
    && CGO_ENABLED=0 GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} go build -trimpath -ldflags="-s -w -X hoprism/internal/systemupdate.ReleasePublicKey=${HOPRISM_RELEASE_PUBLIC_KEY} -X main.ImageVersion=${HOPRISM_VERSION}" -o /hoprism-init ./cmd/hoprism-init

FROM --platform=$BUILDPLATFORM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 AS runtime-files
RUN apk add --no-cache ca-certificates \
    && mkdir -p /rootfs/etc/ssl/certs \
    && install -d -m 1777 /rootfs/tmp \
    && install -d -m 0700 -o 65532 -g 65532 /rootfs/data \
    && install -d -m 0700 -o 65532 -g 65532 /rootfs/backups \
    && cp /etc/os-release /etc/nsswitch.conf /etc/services /etc/protocols /rootfs/etc/ \
    && printf 'root:x:0:0:root:/root:/sbin/nologin\nhoprism:x:65532:65532:hoprism:/data:/sbin/nologin\n' > /rootfs/etc/passwd \
    && printf 'root:x:0:\nhoprism:x:65532:\n' > /rootfs/etc/group \
    && cp /etc/ssl/certs/ca-certificates.crt /rootfs/etc/ssl/certs/ \
    && cp -a /etc/ssl/cert.pem /rootfs/etc/ssl/

FROM scratch AS panel
ARG HOPRISM_VERSION=v0.1.0
ARG HOPRISM_COMMIT=dev
ARG HOPRISM_BUILD_TIME=
LABEL org.opencontainers.image.title="Hoprism" \
    org.opencontainers.image.description="Self-hosted Web workspace for Mihomo, Smart, Honk, reF1nd, and dae proxy cores" \
    org.opencontainers.image.source="https://github.com/zhiyingzzhou/hoprism" \
    org.opencontainers.image.version="${HOPRISM_VERSION}" \
    org.opencontainers.image.revision="${HOPRISM_COMMIT}" \
    org.opencontainers.image.created="${HOPRISM_BUILD_TIME}" \
    org.opencontainers.image.licenses="GPL-3.0-only"
COPY --from=runtime-files /rootfs/ /
COPY --from=license-files /licenses/ /usr/share/licenses/hoprism/
COPY --from=panel-build /hoprism-panel /usr/local/bin/hoprism
COPY --from=panel-build /hoprism-init /usr/local/bin/hoprism-init
USER 65532:65532
WORKDIR /data
ENV HOPRISM_SUGGESTED_URL=http://host.docker.internal:9090 HOPRISM_LISTEN=0.0.0.0:9280 HOPRISM_DATA=/data HOPRISM_BACKUPS=/backups HOPRISM_SELF_UPDATE_ENABLED=true GOMEMLIMIT=48MiB GOGC=100
EXPOSE 9280
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 CMD ["/usr/local/bin/hoprism", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/hoprism-init"]
