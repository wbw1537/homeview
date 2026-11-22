# HomeView

HomeView is a local desk Surface for a 1920×1080 Chromium kiosk. P1 includes an offline-capable clock, an XML-authored living room air scene, and a short-lived ventilation note. The default readings and fan controls are simulated.

## Run locally

Use Node.js 22.12 or newer.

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

The Agent lives in the neighboring `homeview-agent` repository. Optional
Navidrome, HA, Agent and voice setup is documented in
[Local integrations](docs/INTEGRATIONS.md).
