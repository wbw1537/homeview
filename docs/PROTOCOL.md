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

The welcome advertises the Agent, artifact, and voice features. Navidrome and
Home Assistant publish namespaced typed readings with sources and timestamps.
The shell can show a transient `attention.pill`. A `scene.catalog` replaces
the pinned catalog and includes the current Surface's selection.

`agent.input` and `agent.cancel` use a request UUID. `agent.input` can also
identify transcribed speech through `inputMode`. The runtime maps the local
Surface to the configured Agent conversation and delivery modes. Local
provider state travels to a remote Agent only when explicitly enabled.
HomeView calls the Agent's versioned `POST /v1/turn`, verifies the result,
and validates read-only XML before publication. `agent.result` returns
the status, text, and optional speech. An approved pinned preview is temporarily
visible only on the requesting Surface. `artifact.save` identifies the
preview by its request UUID, and `artifact.rollback` identifies the active saved
scene. Changes are written atomically before the catalog is updated.
