# Phase status

| Phase | Status | Scope |
| --- | --- | --- |
| P0 | Scoped to development and deployment | Standalone Git repo and NodeDeck readiness checks. Environment audit document omitted per request. |
| P1 | Mock demo deployed and verified | Local clock, versioned Live XML and Vue renderer, mock air and fan, fixture controls, multi-Surface WebSocket, reconnect and targeted expiry. |
| P2 | Pending | Read-only Navidrome display with freshness and scoped artwork; approved HA read binding; deterministic attention rules. |
| P3 | Pending | Pi SDK text loop, approved MCP reads, scene publication and tool receipts. |
| P4 | Pending | Browser push-to-talk and a measured STT/TTS provider spike. |
| P5 | Pending | Durable Agent-authored artifacts with preview, activation and rollback. |
| P6 | Pending | Optional isolated driver execution and physical presence sensors. |

P2's first end-to-end target is one reported Navidrome track in a new XML scene with explicit source freshness. The existing Navidrome ping responded over the LAN. Authenticated playback metadata, credentials, and the active client need separate validation during that phase.

The [validation record](VALIDATION.md) includes the NodeDeck captures and the
remaining physical-device checks.
