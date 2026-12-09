# HomeView

HomeView is the Surface Runtime and Vue kiosk for [Personal Agent](https://github.com/wbw1537/personal-agent). It owns local
state, pinned Live XML scenes, device commands and audio playback. Personal Agent
turns can open interactive A2UI v1.0 overlays (`@homeview/a2ui-kit`) in the kiosk
and deliver channel-filtered proactive notifications (`?channel=surface`) with
on-demand `audioRef` playback. The local quickstart uses fixtures by default.
See the [system architecture](https://github.com/wbw1537/personal-agent/blob/codex/homeview-agent/ARCHITECTURE.md)
for Agent, [Voice Gateway](https://github.com/wbw1537/voice-gateway) and
[NodeDeck wake service](https://github.com/wbw1537/My_Server/tree/main/services/nodedeck/wake)
dependencies, and [NodeDeck operations](https://github.com/wbw1537/My_Server/blob/main/OPERATIONS.md#nodedeck)
for the installed feature set.

## Run locally

Use Node.js 22.12 or newer. Place the Personal Agent checkout with the shared
`packages/a2ui-kit` source at `../homeview-agent`. The build bundles the
renderer and styles into `dist/public`. The release runs from `dist` without
the sibling checkout.

```sh
npm ci
npm run build
npm start
```

Open [HomeView](http://127.0.0.1:4173/?surface=dev-preview). Open a second tab with [desk-main](http://127.0.0.1:4173/?surface=desk-main) to test independent selection and presence. Both Surfaces see the same mock readings. Set `HOMEVIEW_PORT=4174` when you already use port 4173.

Use the scene tabs or swipe horizontally. The sliders icon opens debug controls for fixtures, presence, temporary events, simulated delay, disconnect, and forced sequence gaps. In Living room air, move the fan slider or use **Reset fan** to see a command receipt. Once the service worker has finished caching the first visit, the clock and local photograph continue to work across an offline reload.

```sh
npm run check
npm test
npx playwright install chromium
npm run test:browser
```

The browser tests expect a build and use a separate loopback port. Set `HOMEVIEW_CHROMIUM` to a compatible installed Chromium executable if needed.

## Source layout

- `apps/server` runs HTTP and WebSocket, validates vocabulary and bindings, loads the filesystem scene registry, and hosts Mock State Bus and mock commands.
- `apps/surface` contains the Vue shell, generic primitive renderer, touch input, and reconnecting client.
- `packages/protocol` defines the shared versioned AST and Zod message schemas.
- `examples/scenes` contains the XML sources. `examples/fixtures` contains mock readings.
- `deploy` contains the NodeDeck systemd unit and kiosk URL override.

To change a pinned scene, edit an XML file and rebuild. Add an XML file that sorts after `clock.xml`, with a unique ID and `mode="pinned"`, to add a scene without changing Vue. Read [the protocol](docs/PROTOCOL.md), [the phase status](docs/ROADMAP.md), or [the deployment guide](deploy/README.md). See [verification and board screenshots](docs/VALIDATION.md).

## Change the UI

- Edit `examples/scenes/*.xml` for scene content, labels, bindings and primitive layout.
- Edit `apps/surface/src/theme.css` for typography defaults, palette, backgrounds and materials.
- Edit `apps/surface/src/surface.css` for spacing, sizing and shell layout. `App.vue` owns the shell and `Primitive.vue` owns rendering behavior.

The Agent lives in [wbw1537/personal-agent](https://github.com/wbw1537/personal-agent/tree/codex/homeview-agent)
(typically checked out locally at `../homeview-agent`). Optional Navidrome, HA,
Agent and voice setup is documented in [Local integrations](docs/INTEGRATIONS.md).

## Related repositories

| Repository | Active branch | Role |
| --- | --- | --- |
| [wbw1537/personal-agent](https://github.com/wbw1537/personal-agent) | [`codex/homeview-agent`](https://github.com/wbw1537/personal-agent/tree/codex/homeview-agent) | Core Pi SDK agent, Web Console SPA, `@homeview/a2ui-kit`, memory/episodes and automation ([architecture](https://github.com/wbw1537/personal-agent/blob/codex/homeview-agent/ARCHITECTURE.md)) |
| [wbw1537/homeview](https://github.com/wbw1537/homeview) | [`codex/homeview-p1`](https://github.com/wbw1537/homeview/tree/codex/homeview-p1) | This repository: Vue kiosk, local Surface Runtime and A2UI v1.0 overlays |
| [wbw1537/voice-gateway](https://github.com/wbw1537/voice-gateway) | [`main`](https://github.com/wbw1537/voice-gateway) | Stateless STT/TTS gateway (OpenRouter Qwen cloud speech + SenseVoice/Kokoro fallback) |
| [wbw1537/knowledge-service](https://github.com/wbw1537/knowledge-service) | [`main`](https://github.com/wbw1537/knowledge-service) | Multi-domain SQLite+FTS5 semantic knowledge graph MCP |
| [wbw1537/worker-orchestrator-mcp](https://github.com/wbw1537/worker-orchestrator-mcp) | [`main`](https://github.com/wbw1537/worker-orchestrator-mcp) | Multi-backend coding worker MCP (`codex`, `agy`, `pi`) |
| [wbw1537/astrbot_plugin_personal_agent_bridge](https://github.com/wbw1537/astrbot_plugin_personal_agent_bridge) | [`main`](https://github.com/wbw1537/astrbot_plugin_personal_agent_bridge) | AstrBot IM channel bridge for Personal Agent |
| [wbw1537/My_Server](https://github.com/wbw1537/My_Server) *(private)* | [`main`](https://github.com/wbw1537/My_Server) | NodeDeck deployment, [`homeview-wake`](https://github.com/wbw1537/My_Server/tree/main/services/nodedeck/wake), kiosk/ALSA configs and homelab runbooks |
