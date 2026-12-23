FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS release
ARG TARGETARCH
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) checksum=2d3f4ad756e9f54e8b0868bd4360494875bb3599728f59230571fdf88236e3a5 ;; \
      amd64) checksum=4f01fd3db92ec8df644bf87ba0582c55342b881709567c3f0c8ee246763b4ecf ;; \
      *) echo "Supported reF1nd lab architectures: arm64, amd64" >&2; exit 1 ;; \
    esac; \
    release="sing-box-1.14.7-reF1nd-linux-$TARGETARCH-musl"; \
    wget -qO /tmp/release.tar.gz "https://github.com/reF1nd/sing-box-releases/releases/download/v1.14.7-reF1nd/$release.tar.gz"; \
    printf '%s  /tmp/release.tar.gz\n' "$checksum" | sha256sum -c -; \
    tar -xzf /tmp/release.tar.gz -C /tmp "$release/sing-box" "$release/LICENSE"; \
    mv "/tmp/$release" /release

FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
COPY --from=release /release/sing-box /usr/local/bin/sing-box
COPY --from=release /release/LICENSE /usr/share/licenses/sing-box/LICENSE
ENTRYPOINT ["/usr/local/bin/sing-box"]
