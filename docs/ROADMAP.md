# Phase status

| Phase | Status | Scope |
| --- | --- | --- |
| P0 | Scoped to development and deployment | Separate repositories and NodeDeck readiness. Environment audit document omitted per request. |
| P1 | Deployed and retained | Local clock, XML renderer, mock air and fan, multi-Surface WebSocket, reconnect and targeted expiry. |
| P2 | Navidrome and Home Assistant connected on NodeDeck | Live account-filtered playback and four read-only living room sensors, expiring cover access, manual hold, fallback and CO₂ hysteresis. |
| P3 | Fixture Agent on NodeDeck, local Pi model tested | Standalone Pi Agent, restricted MCP reads, text, cancellation and targeted temporary XML. Production model and Homelab MCP credentials are pending. |
| P4 | Real Mandarin transcription verified on Fedora | NodeDeck Chromium capture and ReSpeaker USB playback verified. Audible playback awaits a speaker. Mandarin voice quality, deployed push-to-talk and echo cancellation remain pending. |
| P5 | Deployed and verified on NodeDeck | Read-only pinned preview, persistent version history, activation and rollback. |
| P6 | Deferred | Isolated Micro-Driver execution, physical presence, wake word and AstrBot migration. |

Use [local integration configuration](INTEGRATIONS.md) to test the individual
provider boundaries. [NodeDeck acceptance](VALIDATION.md) records both
board deployments and the outstanding hardware checks.
