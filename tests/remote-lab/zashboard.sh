#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
root="$PWD/.artifacts/remote-lab"
tag=$(jq -er '.zashboard.tag' tools/upstreams.json)
repository=$(jq -er '.zashboard.repository' tools/upstreams.json)
digest=$(jq -er '.zashboard.archiveSha256' tools/upstreams.json)
archive="$root/zashboard-$tag.zip"
mkdir -p "$root/zashboard"
if [ ! -f "$archive" ]; then
  curl -fL --retry 2 --max-time 600 -o "$archive.part" "$repository/releases/download/$tag/dist-no-fonts.zip"
  mv "$archive.part" "$archive"
fi
if command -v sha256sum >/dev/null; then
  printf '%s  %s\n' "$digest" "$archive" | sha256sum -c -
else
  printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c -
fi
unzip -qo "$archive" -d "$root/zashboard"
docker compose -p hoprism-remote-lab -f tests/remote-lab/compose.yaml up -d zashboard
