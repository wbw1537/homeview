#!/usr/bin/env bash
set -euo pipefail
umask 077

node=${1:?Absolute Node executable}
address=${2:?Private IPv4 address}
state=${3:?Absolute preview state directory}
cd -- "${BASH_SOURCE[0]%/*}"
token=$("$node" -p 'require("node:crypto").randomBytes(32).toString("hex")')

/usr/bin/env -i HOMEVIEW_AGENT_TOKEN="$token" HOMEVIEW_AGENT_PORT=4187 \
    "$node" ./fixture-agent.mjs &
agent=$!
trap 'kill "$agent" "${surface:-}" 2>/dev/null || true; wait || true' EXIT
trap 'exit 0' TERM INT

/usr/bin/env -i HOMEVIEW_LAN_PREVIEW_IP="$address" HOMEVIEW_PORT=4173 \
    HOMEVIEW_AGENT_URL=http://127.0.0.1:4187 HOMEVIEW_AGENT_TOKEN="$token" \
    HOMEVIEW_ARTIFACT_DIR="$state" "$node" ./dist/runtime.cjs &
surface=$!
wait -n "$agent" "$surface"
