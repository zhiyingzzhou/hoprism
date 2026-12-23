#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")/.."
scope="hoprism-lab-$(openssl rand -hex 6)"
scratch=$(mktemp -d "${TMPDIR:-/tmp}/hoprism-docker.XXXXXX")
unset MIHOMO_SECRET MIHOMO_URL HOPRISM_TRUSTED_SOURCE_HOSTS HOPRISM_PUBLIC_ORIGIN HOPRISM_PANEL_DATA HOPRISM_PANEL_BACKUPS COMPOSE_FILE
export HOPRISM_BIND=127.0.0.1
export HOPRISM_PORT=0
image=$(jq -er .mihomo.image tools/upstreams.json)
home=/root/.config/mihomo
override=''
held_pid=''
compose(){ if [ -n "$override" ]; then docker compose --env-file /dev/null -p "$scope" -f compose.yaml -f "$override" "$@"; else docker compose --env-file /dev/null -p "$scope" -f compose.yaml "$@"; fi; }
finish(){
  if [ -n "$held_pid" ]; then exec 3>&-; fi
  compose down --volumes --remove-orphans --rmi local >/dev/null 2>&1 || :
  docker rm -f "$scope-core" >/dev/null 2>&1 || :
  if [ -n "$held_pid" ]; then wait "$held_pid" 2>/dev/null || :; fi
  docker network rm "$scope" >/dev/null 2>&1 || :
  docker volume rm "$scope-data" >/dev/null 2>&1 || :
  rm -rf "$scratch"
}
trap finish EXIT
trap 'exit 1' INT TERM
http(){ curl --noproxy '*' -fsS -b "$scratch/cookies.txt" -c "$scratch/cookies.txt" -H 'X-Hoprism-Request: 1' -H 'Content-Type: application/json' "$@"; }
session_cookie(){ awk '$6=="hoprism_session" {print "hoprism_session=" $7}' "$scratch/cookies.txt"; }
url(){ origin="http://$(compose port api 9280)"; }
extract_module_entry(){
  entry=$(sed -n 's/.*<script type="module"[^>]* src="\([^"]*\)".*/\1/p')
  lines=$(printf '%s\n' "$entry" | wc -l | tr -d ' ')
  test -n "$entry" && test "$lines" = 1
  printf '%s\n' "$entry"
}
core_connections(){
  printf '%s\n' "$secret" | docker exec -i "$scope-core" sh -ec 'IFS= read -r token; timeout 3 wget -qO- --header "Authorization: Bearer $token" http://127.0.0.1:9191/connections'
}
secret=$(openssl rand -hex 24)
test "$(compose config --services)" = api
if [ -n "${HOPRISM_LAB_IMAGE:-}" ]; then
  docker image tag "$HOPRISM_LAB_IMAGE" "$scope-api"
  compose up -d --no-build --wait
else
  compose up -d --build --wait
fi
panel_id=$(compose ps -q api)
docker export -o "$scratch/panel.tar" "$panel_id"
tar -tf "$scratch/panel.tar" >"$scratch/panel-files"
if grep -Eq '(^|/)(sh|cat|wget|busybox|apk|mihomo|nginx)$' "$scratch/panel-files"; then
  printf 'Unexpected shell, system utility or upstream executable in panel image.\n' >&2
  exit 1
fi
docker cp "$panel_id:/etc/ssl/certs/ca-certificates.crt" "$scratch/ca-certificates.crt"
grep -q '^-----BEGIN CERTIFICATE-----$' "$scratch/ca-certificates.crt"
compose exec -T api /usr/local/bin/hoprism healthcheck
url
http "$origin/" | grep -q Hoprism
for notice in LICENSE NOTICE THIRD-PARTY.md; do
  grep -Fxq "usr/share/licenses/hoprism/$notice" "$scratch/panel-files"
done
test "$(docker inspect -f '{{.Config.User}}' "$panel_id")" = 65532:65532
test "$(curl --noproxy '*' -so /dev/null -w '%{http_code}' -H 'Host: untrusted.invalid' "$origin/api/backends")" = 403
test "$(curl --noproxy '*' -so /dev/null -w '%{http_code}' "$origin/api/backends")" = 401
http -X POST -d '{"username":"admin","password":"TestAdminPassword123!","displayName":"Administrator"}' "$origin/api/auth/setup" >/dev/null
test "$(curl --noproxy '*' -so /dev/null -w '%{http_code}' -b "$scratch/cookies.txt" "$origin/api/session")" = 404
snapshot=$(curl --noproxy '*' -fsS -b "$scratch/cookies.txt" -H 'X-Hoprism-Request: 1' -X POST "$origin/api/panel-snapshots" | jq -er .id)
http "$origin/api/panel-snapshots/$snapshot" > "$scratch/snapshot.sqlite"
test "$(head -c 15 "$scratch/snapshot.sqlite")" = 'SQLite format 3'
for path in / /rules /shell-appearance.js /sw.js; do
  curl --noproxy '*' -fsSI "$origin$path" | grep -iq '^Cache-Control: no-cache'
done
entry_asset=$(http "$origin/" | extract_module_entry)
curl --noproxy '*' -fsSI "$origin$entry_asset" | grep -Eiq '^Cache-Control: .*max-age=31536000.*immutable'
http "$origin/api/backends" | jq -e '.==[]' >/dev/null
http "$origin/api/workspace" | jq -e 'has("configMounted") == false and .trustedSourceHosts==[]' >/dev/null
printf 'PASS: auth setup, loopback protection, untrusted Host rejected, empty workspace.\n'
mkdir "$scratch/core"
printf 'external-controller: "0.0.0.0:9191"\nsecret: "%s"\nmode: rule\nmixed-port: 17890\nallow-lan: false\nproxies: []\nproxy-groups: [{ name: LAB, type: select, proxies: [DIRECT] }]\nrules: ["MATCH,LAB"]\n' "$secret" >"$scratch/core/config.yaml"
docker network create "$scope" >/dev/null
case ${HOPRISM_LAB_MOUNT:-bind} in
  bind) docker create --name "$scope-core" --network "$scope" -v "$scratch/core:$home" "$image" -d "$home" -f "$home/config.yaml" >/dev/null;;
  volume) docker volume create "$scope-data" >/dev/null; docker run --rm -i --network none --cap-drop ALL --mount "type=volume,source=$scope-data,target=/seed" --entrypoint /bin/sh "$image" -ce 'umask 077; cat >/seed/config.yaml' <"$scratch/core/config.yaml"; docker create --name "$scope-core" --network "$scope" --mount "type=volume,source=$scope-data,target=$home" "$image" -d "$home" -f "$home/config.yaml" >/dev/null;;
  *) exit 2;;
esac
docker start "$scope-core" >/dev/null
cat >"$scratch/network.yaml" <<EOF
{
  "services": {
    "api": {
      "networks": ["frontend", "core"]
    }
  },
  "networks": {
    "core": {
      "external": true,
      "name": "$scope"
    }
  }
}
EOF
jq -e '.services.api | has("volumes") | not' "$scratch/network.yaml" >/dev/null
override="$scratch/network.yaml"; compose up -d --wait; url
docker inspect "$(compose ps -q api)" | jq -e '([.[0].Mounts[].Destination]|sort) == ["/backups","/data"]' >/dev/null
controller="http://$scope-core:9191"
printf '{"url":"%s","name":"lab","kind":"mihomo","secret":"%s"}' "$controller" "$secret" >"$scratch/input"
version=$(http --retry 3 --retry-all-errors --data-binary @"$scratch/input" "$origin/api/backends/probe" | jq -er .version)
http "$origin/api/backends" | jq -e '.==[]' >/dev/null
http --data-binary @"$scratch/input" "$origin/api/backends" >/dev/null
backend=$(http "$origin/api/backends" | jq -er 'map(select(.name=="lab" and .managed)) | if length==1 then .[0].id else error("unexpected backend") end')
source=$(http "$origin/api/backends" | jq -er --arg id "$backend" '.[]|select(.id==$id)|.sourceVersion')
resource="$origin/api/backends/$backend"
instance(){ http -H "X-Hoprism-Source: $source" "$@"; }
state_version(){ instance "$resource/state" | jq -er .version; }
activation(){ jq -nc --arg id "$1" --arg version "$(state_version)" '{profile:$id,group:"",hops:[],expectedVersion:$version}'; }
id=$(instance -d '{"name":"isolated","content":"proxies: [{name: smoke-node, type: direct}]\nproxy-groups: [{name: SMOKE, type: select, proxies: [smoke-node]}]\nrules: [\"MATCH,SMOKE\"]","url":"","interval":0,"override":""}' "$resource/profiles" | jq -er .id)
instance "$resource/state" | jq -e '.syncStatus=="never-applied"' >/dev/null
instance -d '{"op":"proxies"}' "$resource/core" | jq -e '.proxies.LAB.now=="DIRECT" and (.proxies|has("SMOKE")|not)' >/dev/null
jq -n --rawfile content "$scratch/core/config.yaml" '{content:$content}' >"$scratch/baseline.json"
instance -X PUT -H "X-Hoprism-Revision: $(state_version)" --data-binary @"$scratch/baseline.json" "$resource/baseline" >/dev/null
activation "$id" | instance -X PUT --data-binary @- "$resource/state" | jq -e --arg id "$id" '.profile==$id and .syncStatus=="in-sync"' >/dev/null
printf 'PASS: network-only connector, actual version probe, passive import and explicit payload apply; no core directory mounted.\n'
attempts=0
until docker exec "$scope-core" nc -z -w 1 127.0.0.1 17890 >/dev/null 2>&1; do
  attempts=$((attempts + 1))
  if [ "$attempts" -ge 10 ]; then
    printf 'The fixture Mihomo mix port did not start listening.\n' >&2
    exit 1
  fi
  sleep 1
done
mkfifo "$scratch/held-input"
exec 3<>"$scratch/held-input"
docker exec -i "$scope-core" nc 127.0.0.1 17890 <"$scratch/held-input" 3>&- >"$scratch/held-reply" 2>&1 &
held_pid=$!
printf 'GET http://127.0.0.1:9191/traffic HTTP/1.1\r\nHost: 127.0.0.1:9191\r\nAuthorization: Bearer %s\r\n\r\n' "$secret" >&3
attempts=0
until flow=$(core_connections | jq -er 'first(.connections[]? | select(.metadata.destinationPort=="9191") | .id)'); do
  attempts=$((attempts + 1))
  if [ "$attempts" -ge 10 ] || ! kill -0 "$held_pid" 2>/dev/null; then
    printf 'The fixture did not establish a held connection in Mihomo. First response line:\n' >&2
    head -n 1 "$scratch/held-reply" >&2
    exit 1
  fi
  sleep 1
done
# Keep a real connection open while Mihomo rejects a candidate and the panel is replaced.
bad_profile=$(instance -d '{"name":"invalid config","content":"proxies: [{name: candidate-node, type: direct}]\nrules: [\"MATCH,unknown-smoke-target\"]","url":"","interval":0,"override":""}' "$resource/profiles" | jq -er .id)
revisions=$(instance "$resource/revisions" | jq -ce '[.[].id]')
status=$(activation "$bad_profile" | curl --noproxy '*' -sS -b "$scratch/cookies.txt" -H "X-Hoprism-Request: 1" -o "$scratch/rejected" -w '%{http_code}' -H "X-Hoprism-Source: $source" -H 'Content-Type: application/json' -X PUT --data-binary @- "$resource/state")
test "$status" = 422
docker cp "$scope-core:$home/config.yaml" "$scratch/post-rejection-config.yaml"
cmp "$scratch/core/config.yaml" "$scratch/post-rejection-config.yaml"
test "$(instance "$resource/revisions" | jq -ce '[.[].id]')" = "$revisions"
instance "$resource/state" | jq -e --arg id "$id" '.profile==$id and .syncStatus=="in-sync"' >/dev/null
HOPRISM_SESSION_COOKIE="$(session_cookie)" node tests/docker-connection.mjs "$origin" "$backend" "$flow" before-recreate
panel_id=$(compose ps -q api)
core_started=$(docker inspect -f '{{.State.StartedAt}}' "$scope-core")
compose up -d --force-recreate --no-build --wait api
test "$panel_id" != "$(compose ps -q api)"
test "$core_started" = "$(docker inspect -f '{{.State.StartedAt}}' "$scope-core")"
url
resource="$origin/api/backends/$backend"
http --retry 12 --retry-all-errors --retry-delay 1 "$origin/api/health" >/dev/null 2>"$scratch/wait-errors"
instance "$resource/unlock" | jq -e 'type=="array" and length>0' >/dev/null
HOPRISM_SESSION_COOKIE="$(session_cookie)" node tests/docker-connection.mjs "$origin" "$backend" "$flow" after-recreate
core_connections | jq -es --arg id "$flow" 'length==1 and any(.[0].connections[]; .id==$id and .metadata.destinationPort=="9191")' >/dev/null
entry=$(http "$origin/" | extract_module_entry)
http -H 'Accept-Encoding: gzip' -D "$scratch/headers" "$origin$entry" >"$scratch/entry.gz"
grep -Eiq '^Content-Encoding: gzip[[:space:]]*$' "$scratch/headers"
grep -Eiq '^Vary: Accept-Encoding[[:space:]]*$' "$scratch/headers"
gzip -dc "$scratch/entry.gz" >"$scratch/entry.js"
http -H 'Accept-Encoding: identity' "$origin$entry" | cmp "$scratch/entry.js" -
test "$(curl --noproxy '*' -so /dev/null -w '%{http_code}' "$origin/assets/does-not-exist.js")" = 404
printf 'PASS: panel WebSocket and REST matched one live Mihomo connection before and after panel replacement; entry JS gzip %d/%d bytes, missing asset 404.\n' "$(wc -c <"$scratch/entry.gz")" "$(wc -c <"$scratch/entry.js")"
instance "$resource/state" | jq -e --arg id "$id" '.profile==$id and .syncStatus=="in-sync"' >/dev/null
revision=$(instance "$resource/revisions" | jq -er '.[0].id')
instance -X POST -H "X-Hoprism-Revision: $(state_version)" "$resource/revisions/$revision" >/dev/null
instance -d '{"op":"proxies"}' "$resource/core" | jq -e '.proxies.LAB.now=="DIRECT"' >/dev/null
printf 'PASS: kernel-owned %s mount, explicit nonstandard control port; kernel %s, persistent panel, candidate rejection, revision rollback.\n' "${HOPRISM_LAB_MOUNT:-bind}" "$version"
