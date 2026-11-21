# P1 validation

Verified 2026-11-22, Asia/Shanghai. NodeDeck is running source commit
`8ef9bdaeea30f326e0e15fc974e2e5cadc279324` under CR-20261122-001.

| Check | Observed result |
| --- | --- |
| Clean install, types, build | `npm ci`, `npm run check`, and `npm run build` succeeded in the standalone repo. The rebuilt server matched the deployed bundle's SHA-256. |
| Unit and integration | 4 passed. All twelve primitives, XML safety limits, cookie and Origin checks, strict mock commands, snapshot/patch, and per-Surface isolation. |
| Fedora Chromium at 1920×1080 | 3 passed. Simulated touch swipe, fixtures, stale/missing state, command receipt and reset, 850 ms delay, sequence gap recovery, reconnect, offline reload, and targeted expiry. |
| NodeDeck runtime | ARM64 Node.js v22.23.5. Both systemd units active and enabled. `/healthz` returned ready. Port 4173 was loopback-only. No HomeView unit restarts or recent warning entries at acceptance. |
| NodeDeck Cage HDMI output | 1920×1080, mode 60 Hz. Captured the clock, Study air with 1248 ppm and mock fan at 60%, and the desk-targeted temporary event. The WebSocket probe saw acceptance, patch, and success. The kiosk was returned to Clock with the default fixture and fan setting. |

The HomeView service cgroup used 20,729,856 bytes at the acceptance snapshot.
This excludes Chromium. The HDMI refresh mode is the connector setting. Device
animation frame timing, long-run behavior, and physical touch remain open.
The board enumerated HDMI audio and a USB mouse/keyboard receiver.

## Actual board output

- [Ambient clock](screenshots/clock.webp)
- [Study air](screenshots/air.webp)
- [Temporary ventilation note](screenshots/event.webp)

## Included artwork

`apps/surface/public/art/lake.webp` was created with the built-in ImageGen
tool and converted to a bundled 1600-pixel-wide WebP. Generation prompt:

> Create a wide 16:9 photographic wallpaper for a 7-inch personalized ambient clock. No typography, interface, graphics, people or buildings. A remote Japanese or Pacific Northwest mountain lake in the last light of a muted amber dusk, dense fir trees at the banks, layers of deep smoky spruce and slate ridges, mist above still water, soft subdued highlights, subtle fine analog grain. A large darker uncluttered area at left and center-left for a cream-colored clock to be overlaid; framing and rich detail at the right, with the warm horizon and reflections around the right third, natural landscape photography, refined editorial color grade. Asset will be compressed to WebP and bundled offline.

## P2–P5 local verification

Both repositories passed type checking and build on Fedora. HomeView passed
9 unit and integration tests and 5 Chromium end-to-end tests. The browser
suite verified the Music scene and scoped artwork against a local Navidrome
fixture, HA sensor rendering against a local API fixture, and the separate
Agent's text, recording, playback stop, scene preview, pin and rollback.
Persistence and reopening the scene registry were also exercised.

The independent Agent repo passed 2 tests. One test runs the installed Pi SDK
against a local OpenAI-compatible model fixture and a local MCP server, then
checks the exact offered tool list, approved Windmill read, and tool-generated
scene response.

These fixtures did not carry production data or call actual providers.
NodeDeck remains on the separately verified P1 release. Real credentials and
provider latency are still required for live acceptance.
