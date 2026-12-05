# P1 Surface protocol

`packages/protocol/index.ts` is the wire contract. The browser and runtime use the same schemas. HTTP and WebSocket share the loopback origin. The runtime issues an HttpOnly, SameSite=Strict session cookie, then checks it and the exact Origin on `/ws/surface`. Surface IDs identify display state within that trusted local origin. A future LAN deployment needs its own access design.

## Scenes

XML is the authoring source. The runtime parses complete documents with Saxes and validates the resulting AST with Zod. Version 1 supports exactly `Scene`, `Split`, `Stack`, `Artwork`, `Text`, `Metric`, `Sparkline`, `Progress`, `Slider`, `Scrubber`, `ActionRow`, and `Button`. Scene files are limited to 16 KiB, 64 nodes, and 8 levels. The allowlists cover tags, attributes, appearance tokens, local artwork, signal names and types, and mock command handles. Vue renders text with interpolation and the chart from numeric points.

The release stores pinned XML on disk. Its validated records are rebuilt on startup. `surface.welcome` brings pinned records and the current selection, presence, and temporary record. The debug event sends `scene.upsert` to the requesting Surface's ID for up to 12 seconds. Either the user or expiry can dismiss it. Pinned scene history is the source repository and release history. Active selections and temporary records live in memory. `Scrubber` is read-only and displays the last supplied value.

## State and commands

A connection begins with `surface.hello`. `state.snapshot` replaces all readings, so a missing reading can clear an old one. A fan update produces a `state.patch` with the next sequence number. Patch gaps trigger `state.resync`. Reconnecting starts with a new welcome and snapshot and can recover from a server restart that resets the sequence counter. Each reading includes its source and observation time, with an optional expiration. The client supplies its clock from the browser.

`command.invoke` takes a UUID and a registered mock command. The mock fan accepts 0 to 100 in increments of five. A successful command produces an acceptance receipt, a patch, and a final success receipt. Invalid payloads receive a failed receipt. The runtime retains the latest 128 command outcomes in memory and deduplicates matching Surface ID and request ID within that window. The UI keeps one change in flight and falls back to the last confirmed reading after a failed change.

The venue is one local process on either Fedora or NodeDeck. It uses closed application inputs, read-only static resources, and deterministic fixtures. Each Surface has its own current scene, presence, and temporary event. The data fixtures and fan setting are shared within that process.

## Optional integrations

The welcome advertises the Agent, saved-scene rollback, and voice features. Navidrome and
Home Assistant publish namespaced typed readings with sources and timestamps.
The shell can show a transient `attention.pill`. A `scene.catalog` replaces
the pinned catalog and includes the current Surface's selection.

`agent.input` and `agent.cancel` use a request UUID. `agent.input` can identify
transcribed speech through `inputMode` and supersede an active request with
`interrupt: true`. The runtime maps the local Surface to the configured Agent
conversation and delivery modes. Local provider state travels to a remote
Agent only when explicitly enabled.

HomeView requests SSE from the Agent's `POST /v1/turn` and accepts JSON
responses. For a streamed turn, the runtime forwards `agent.status`,
`agent.delta` and, when speaker output is enabled, `agent.audio` to the
requesting connection. Each message carries the turn's request UUID. Audio
sequence numbers start at zero. The browser schedules decoded audio
consecutively, uses Blob URLs for media playback, and revokes them after
playback or cancellation. A turn can skip missing audio sequence numbers once
the final `agent.result` arrives. That result carries the terminal status, text,
and optional speech.

## Agent A2UI overlays

Personal Agent emits official A2UI v1.0 messages from the basic catalog.
`event: a2ui` carries incremental `{ messages }` batches during a turn.
`done.a2ui` is the authoritative message list for that turn. JSON replies
can carry the same `a2ui` array. HomeView checks envelopes, JSON depth and size
before relaying them. The browser uses the shared `@homeview/a2ui-kit` for
component validation, rendering and local form bindings. Image and media
sources follow the kiosk's same-origin Content Security Policy.

- Runtime → Surface `a2ui.upsert` carries `surfaceId`, a cumulative `messages`
  array, an epoch-millisecond `expiresAt`, and `dismissible: true`. The log
  starts with `createSurface` and includes accepted updates for the active
  overlay. HomeView bounds it to 256 messages and 256 KiB of UTF-8 JSON and
  replays it after the welcome and state snapshot on reconnect.
- Surface → Runtime `a2ui.action` carries a turn `requestId`, an `a2uiAction`
  envelope with `version: "1.0"`, and optional non-empty `text`. The action
  includes `name`, `surfaceId`, `sourceComponentId`, an ISO 8601 `timestamp`,
  and optional `context` (up to 8 KiB of UTF-8 JSON) and `userMessage`. The
  runtime accepts actions for the current overlay and sends a text-mode
  foreground turn using the group's ID as `originSurfaceId`. Updates are
  broadcast to the group and the requesting connection receives the turn receipt.
- `a2ui.dismiss` travels in either direction with an optional `surfaceId`.
  Closing the sheet, expiry, or an Agent `deleteSurface` clears the group
  overlay. The runtime refreshes its 60-second TTL on streamed updates and
  accepted actions. A dismissed or expired card stays closed for the remainder
  of its in-flight turn.

The selected pinned scene stays in place beneath the Agent sheet. The local
`window_hint` still uses `scene.upsert` and `scene.dismiss`. Previously saved
pinned XML can still be loaded and rolled back with `artifact.rollback`.

The Agent's proactive event stream routes `attention.pill` and
`agent.notification` to the connected, present Surface with the most recent
presence update. The attention pill appears immediately. The notification
includes its urgency and creation time, and uses inline audio when playback
is enabled. If playback is enabled and an event supplies an `audioRef` without
inline audio, the runtime waits up to five seconds to fetch the audio from the
Agent's `/v1/events/` path. If the audio is unavailable, the runtime sends a
text-only notification. The browser clears the notification after 15 seconds
or when the user dismisses it.
