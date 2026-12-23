#!/bin/sh
set -eu
umask 077
mount -t bpf bpffs /sys/fs/bpf
mount -o bind /proc/sys/net /proc/sys/net
mount -o remount,bind,rw /proc/sys/net
touch /run/lab-netns
mount -o bind /proc/self/ns/net /run/lab-netns
if [ ! -f /etc/dae/.lab-initialized ]; then
  mkdir -p /etc/dae/config.d
  for source in /lab/seed/config.dae /lab/seed/config.d/*.dae; do
    target=/etc/dae/${source#/lab/seed/}
    if [ ! -f "$target" ]; then
      cp "$source" "$target.tmp"
      chmod 600 "$target.tmp"
      mv "$target.tmp" "$target"
    fi
  done
  touch /etc/dae/.lab-initialized
fi
secret=$(cat /lab/secret)
cat > /etc/dae/api.dae <<EOF
api {
    enabled: true
    listen: '0.0.0.0:9527'
    allowed_hosts: 'dae:9527,127.0.0.1:19402,localhost:19402,host.docker.internal:19402'
    secret: '$secret'
    config_write: true
}
EOF
exec dae run --disable-sudo -c /etc/dae/config.dae
