#!/bin/sh
set -eu
umask 077
image=${HOPRISM_PANEL_IMAGE:?specify a locally built Hoprism panel image}
workspace=$(mktemp -d)
runtime=
cleanup() {
  if [ -n "$runtime" ]; then docker rm -f "$runtime" >/dev/null 2>&1 || :; fi
  rm -rf "$workspace"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
mkdir "$workspace/original" "$workspace/fresh" "$workspace/backups"
cookie_jar="$workspace/cookies.txt"
api_curl() { curl --noproxy '*' -b "$cookie_jar" -c "$cookie_jar" "$@"; }
setup_auth() {
  : > "$cookie_jar"
  api_curl -fsS -H "X-Hoprism-Request: 1" -H 'Content-Type: application/json' \
    -X POST --data '{"username":"admin","password":"TestAdminPassword123!","displayName":"Administrator"}' \
    "$origin/auth/setup" >/dev/null
}
login_auth() {
  : > "$cookie_jar"
  api_curl -fsS -H "X-Hoprism-Request: 1" -H 'Content-Type: application/json' \
    -X POST --data '{"username":"admin","password":"TestAdminPassword123!"}' \
    "$origin/auth/login" >/dev/null
}
start() {
  data=$1
  shift
  runtime=$(docker run -d --read-only --user "$(id -u):$(id -g)" --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges -p 127.0.0.1::9280 \
    --mount "type=bind,source=$workspace/$data,target=/data" "$@" "$image")
  origin="http://$(docker port "$runtime" 9280/tcp)/api"
  curl --noproxy '*' -fsS --retry-all-errors --retry 12 --retry-delay 1 "$origin/health" >/dev/null
}
stop() { docker rm -f "$runtime" >/dev/null; runtime=; }
write() {
  generation=$(api_curl -fsS -D - -o /dev/null "$origin/workspace" | awk 'tolower($1)=="x-hoprism-generation:" {gsub("\r","",$2); print $2}')
  api_curl -H "X-Hoprism-Request: 1" -H "X-Hoprism-Generation: $generation" "$@"
}
backup="type=bind,source=$workspace/backups,target=/backups"
start original --mount "$backup"
setup_auth
write -fsS -X PUT -H 'Content-Type: application/json' --data '{"proof":"bind-recreate"}' "$origin/settings" >/dev/null
id=$(write -fsS -X POST "$origin/panel-snapshots" | jq -er .id)
file="$workspace/backups/hoprism-$id.sqlite"
test -s "$file"
api_curl -fsS "$origin/panel-snapshots/$id" > "$workspace/download.sqlite"
cmp "$file" "$workspace/download.sqlite"
stop
start original --mount "$backup"
api_curl -fsS "$origin/settings" | jq -e '.proof == "bind-recreate"' >/dev/null
stop
start fresh --mount "$backup"
setup_auth
api_curl -fsS "$origin/settings" | jq -e 'has("proof") | not' >/dev/null
api_curl -fsS "$origin/panel-snapshots" | jq -e --arg id "$id" 'any(.[]; .id == $id)' >/dev/null
write -fsS -X POST "$origin/panel-snapshots/$id/restore" >/dev/null
login_auth
api_curl -fsS "$origin/settings" | jq -e '.proof == "bind-recreate"' >/dev/null
stop
start original --mount "$backup,readonly"
login_auth
test "$(write -sS -o /dev/null -w '%{http_code}' -X POST "$origin/panel-snapshots")" = 500
api_curl -fsS "$origin/panel-snapshots/$id" | cmp - "$workspace/download.sqlite"
stop
bytes=$(wc -c < "$file")
start original --tmpfs "/backups:rw,size=$((((bytes + 65535) / 65536) * 65536)),mode=0700,uid=$(id -u),gid=$(id -g)"
small_id=$(write -fsS -X POST "$origin/panel-snapshots" | jq -er .id)
api_curl -fsS "$origin/panel-snapshots/$small_id" > "$workspace/tmpfs.sqlite"
test "$(write -sS -o /dev/null -w '%{http_code}' -X POST "$origin/panel-snapshots")" = 500
api_curl -fsS "$origin/panel-snapshots" | jq -e --arg id "$small_id" 'length == 1 and .[0].id == $id' >/dev/null
api_curl -fsS "$origin/panel-snapshots/$small_id" | cmp - "$workspace/tmpfs.sqlite"
write -fsS -X POST "$origin/panel-snapshots/$small_id/restore" >/dev/null
login_auth
api_curl -fsS "$origin/settings" | jq -e '.proof == "bind-recreate"' >/dev/null
printf 'PASS: host binds, byte-identical download, container recreation, fresh restore, read-only mount and full tmpfs both reject new snapshots without damaging the previous one. No core controllers.\n'
