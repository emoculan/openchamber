#!/usr/bin/env bash
# Run from the checkout root after installing the workspace dependencies.
set -eu
test -f packages/web/scripts/run-tests.mjs
if [[ $# == 0 ]]; then
  set -- server/lib/spaces/gatekeeper-program.test.js \
    server/lib/spaces/host.test.js \
    server/lib/spaces/places/ssh-connections.test.js
fi
node=$(realpath "$(command -v node)")
system=()
for directory in /usr /etc /bin /lib /lib64; do
  if [[ -d $directory ]]; then system+=(--ro-bind "$directory" "$directory"); fi
done

# Mount only the needed host paths. Binding the host's / as the namespace
# root can leave its owner unmapped and correctly disable SSH sharing.
# Resolve both forms of localhost from files without contacting a DNS server.
exec bwrap --die-with-parent --unshare-net --unshare-pid \
  --perms 0755 --tmpfs / "${system[@]}" --proc /proc --dev /dev \
  --ro-bind-data 3 /etc/nsswitch.conf --ro-bind-data 4 /etc/hosts \
  --tmpfs /tmp --dir /tmp/home --clearenv --setenv HOME /tmp/home \
  --setenv PATH /tools:/usr/bin:/bin --setenv LANG C.UTF-8 \
  --ro-bind "$node" /tools/node --bind "$PWD" "$PWD" --chdir "$PWD/packages/web" \
  -- /tools/node scripts/run-tests.mjs "$@" \
  3<<<'hosts: files' 4<<<$'127.0.0.1 localhost localhost.\n::1 localhost'
