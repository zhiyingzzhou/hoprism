#!/bin/sh
set -eu
umask 077
mount -t bpf bpf /sys/fs/bpf
mkdir /run/proc
mount -t proc -o nosuid,nodev,noexec proc /run/proc
mount --bind /run/proc/sys/net /proc/sys/net
mount --bind /proc/sys/net/core /proc/sys/net/core
mount -o remount,bind,ro /proc/sys/net/core
umount /run/proc
egress=$(getent hosts egress | awk 'NR == 1 { print $1 }')
origin=$(getent hosts origin | awk 'NR == 1 { print $1 }')
test -n "$egress" && test -n "$origin"
sed -e "s/@EGRESS@/$egress/g" -e "s/@ORIGIN@/$origin/g" /lab/template.dae > /run/config.dae
{
  printf "experimental {\n clash_api {\n external_controller: '0.0.0.0:9090'\n external_ui: ''\n secret: '"
  cat /lab/secret
  printf "'\n }\n}\n"
} >> /run/config.dae
exec honk-core --config /run/config.dae --data-dir /var/lib/honk
