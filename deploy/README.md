# NodeDeck deployment templates

This guide contains the initial install and pilot templates. For a homelab
release, use the [NodeDeck operations index](https://github.com/wbw1537/My_Server/blob/main/OPERATIONS.md#nodedeck) and its
accepted release records. The [My_Server Agent drop-in](https://github.com/wbw1537/My_Server/blob/main/services/nodedeck/homeview/agent.conf)
includes the later voice flags and wake credential reference.

Build the release on a development host with `npm ci` and `npm run build`. The build bundles all server dependencies into `dist/runtime.cjs` and copies the scene XML and browser files into `dist`. The ARM64 board can run the resulting package with an independently pinned Linux ARM64 Node.js binary. Keep the Node.js license alongside the binary.

Use a new, versioned directory under `/opt/homeview/releases/`. Put `dist/` and `node` in it, and point `/opt/homeview/current` to that release. The [systemd unit](homeview.service) runs the server on loopback using a dynamic service user. It requires no writable app directory. Install the unit as `/etc/systemd/system/homeview.service`, verify it with `systemd-analyze verify`, reload, and enable the service. Check `curl -fsS http://127.0.0.1:4173/healthz` before switching the existing Cage kiosk.

Install [the URL override](nodedeck-kiosk.default) at `/etc/default/nodedeck-kiosk` after checking for existing settings. Restart `nodedeck-kiosk.service` and verify a screenshot of the actual Wayland output. Roll back by restoring the previous kiosk URL and restarting its unit. For the initial install the override was absent, so remove that HomeView-specific override to restore the built-in start page. Stop and disable `homeview.service` after restoring the kiosk. Release files can be retained for recovery.

For a workstation preview of the board runtime, forward its loopback port with the existing operator SSH route.

```sh
ssh -N -L 4173:127.0.0.1:4173 root@display-host.example.lan
```

Then open [the board preview](http://127.0.0.1:4173/?surface=dev-preview). Use a separate Surface ID to keep the kiosk's current view independent. The debug fixtures remain shared.

## Optional local Agent demo

The independent Agent repo builds a fixture-only module with
`npm run build:fixture`. Install that module in a versioned release under
`/opt/homeview-agent/releases/`, link `/opt/homeview-agent/current` to it,
and install the Agent repo's unit as `/etc/systemd/system/homeview-agent.service`.

Create `/etc/homeview/agent-token` as a new root-owned, mode-0600 file with a
dedicated random token. Both units read it through the systemd credential
directory. Install [the Surface drop-in](homeview-agent.conf) as
`/etc/systemd/system/homeview.service.d/agent.conf`. It pulls in the local
Agent on port 4180 and gives HomeView a private state directory for saved
scenes. Keep /var/lib/homeview with the board's writable application data.
The fixture release starts without a model provider or an external network
dependency.

For rollback to the P1 release, restore the previous HomeView release link
and remove the Agent drop-in before restarting HomeView. Then stop the fixture
unit. Keep saved-scene data for recovery. Reload Chromium once after switching
between protocol releases.

## Private Debian Agent pilot

The [NodeDeck drop-in](nodedeck-debian-agent.conf) targets the private TLS
route on agent-host and keeps HomeView's existing saved-scene
directory. Use it only after the route and credential transfer are approved.
The public CA file and the separate bearer are provisioned under the protected
`/etc/homeview` directory. Systemd loads both into the HomeView credential
mount, and Node adds only the supplied CA to its trust store. Keep the
previous Agent drop-in and release link for fallback to the local fixture.
The pilot explicitly disables sending live Surface readings upstream.

## Optional Navidrome integration

Copy [the Navidrome drop-in](homeview-navidrome.conf) to
`/etc/systemd/system/homeview.service.d/navidrome.conf` after the selected
account passes an authenticated read over TLS. Install its two root-owned,
mode-0600 source credential files under `/etc/homeview`. Reload systemd and
restart only HomeView. Verify playback status independently of the service
readiness endpoint. Removing the drop-in disables the integration.

## Optional living room Home Assistant integration

[The Home Assistant drop-in](homeview-ha.conf) maps the living room Air Quality
Sensor's CO₂, PM2.5, temperature and humidity over the existing TLS route.
Use a dedicated non-admin account credential as the root-owned mode-0600
`/etc/homeview/ha-token`. The HomeView adapter uses only the four mapped GET
state endpoints. Home Assistant account permissions are configured separately.
After the credential and entity reads pass, install the drop-in at
`/etc/systemd/system/homeview.service.d/home-assistant.conf`, reload systemd,
and restart HomeView. Check all four reading sources and freshness.

## Fedora LAN preview

For an isolated development session, set `HOMEVIEW_LAN_PREVIEW_IP` to
the host's private IPv4 address in a trusted /24 subnet. Open the numeric
IP and configured `HOMEVIEW_PORT` from a client in that subnet. HTTP and
WebSocket use the same origin. The default without the setting is loopback.

Use mock state and a separate local fixture Agent with a disposable bearer.
Place the built `dist/`, the Agent repo’s `fixture-agent.mjs`, and
[the launcher](start-lan-preview.sh) together in a release directory.
Pass the launcher the absolute Node path, private IPv4 address, and a
dedicated absolute scene state directory. It uses port 4173, binds the
fixture to loopback on 4187, and starts each process with a clean
environment. Use an explicitly limited service lifetime. The plain HTTP preview supports text, scenes, and fixtures.
Browser microphone capture and offline service workers require a secure
context.

For a LAN preview with live providers, the
[Fedora launcher](start-fedora-live-preview.sh) uses the HTTPS mode and
a dedicated Agent conversation. TLS mode requires a configured HA adapter,
an Agent, and the systemd credential directory. The directory supplies
`homeview-preview-cert.pem`, `homeview-preview-key.pem`,
`homeview-preview-password`, the Agent's public CA, the Agent bearer and
the HA bearer. The browser authenticates as `homeview` using the preview
password. WebSocket connections use WSS, exact Origin and the secure session
cookie issued to authenticated clients. The application sends entered text
to the Agent while leaving live Surface readings in the Runtime.

For an explicitly open LAN demo, start the same HTTPS preview with
`HOMEVIEW_LAN_PREVIEW_AUTH=none` and a new scene state directory. The
browser opens the page directly without a password. The Runtime assigns
a random signed routing cookie to each browser, using independent Agent
conversations and temporary scenes. Saved scenes belong to the shared
preview catalog. The authenticated preview's state and credentials should
stay separate.
