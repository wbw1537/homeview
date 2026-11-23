#!/usr/bin/env bash
set -euo pipefail
umask 077

node=${1:?Absolute Node executable}
state=${2:?Absolute preview state directory}
credentials=${CREDENTIALS_DIRECTORY:?Systemd preview credentials}
auth=${HOMEVIEW_LAN_PREVIEW_AUTH:-basic}
conversation=()
if [[ "$auth" != none ]]; then conversation+=(HOMEVIEW_AGENT_SESSION_ID=homeview-fedora-preview); fi
cd -- "${BASH_SOURCE[0]%/*}"

exec /usr/bin/env -i \
    CREDENTIALS_DIRECTORY="$credentials" NODE_EXTRA_CA_CERTS="$credentials/personal-agent-ca.pem" \
    HOMEVIEW_LAN_PREVIEW_IP=192.168.1.249 HOMEVIEW_LAN_PREVIEW_TLS=1 HOMEVIEW_PORT=8443 \
    HOMEVIEW_AGENT_URL=https://debian-notification.lan:4443 \
    HOMEVIEW_LAN_PREVIEW_AUTH="$auth" HOMEVIEW_AGENT_TURN_CONTEXT=1 HOMEVIEW_AGENT_SHARE_STATE=0 \
    HOMEVIEW_HA_URL=https://ha.wbw1537.dev:1537 \
    'HOMEVIEW_HA_SENSORS={"co2":"sensor.air_quality_sensor_scd40_co2","pm25":"sensor.air_quality_sensor_pm2_5","temperature":"sensor.air_quality_sensor_scd40_temperature","humidity":"sensor.air_quality_sensor_scd40_humidity"}' \
    HOMEVIEW_ARTIFACT_DIR="$state" "${conversation[@]}" "$node" ./dist/runtime.cjs
