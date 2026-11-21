# Phase status

| Phase | Status | Scope |
| --- | --- | --- |
| P0 | Scoped to development and deployment | Separate repositories and NodeDeck readiness. Environment audit document omitted per request. |
| P1 | Deployed | Local clock, XML renderer, mock air and fan, multi-Surface WebSocket, reconnect and targeted expiry. |
| P2 | Local adapters and scheduler | Navidrome report, expiring cover access, whitelisted HA sensors, manual hold, fallback and CO₂ hysteresis. Production accounts and entity bindings are pending. |
| P3 | Local end-to-end | Standalone Pi Agent, restricted MCP reads, text, cancellation and targeted temporary XML. Live model and Homelab MCP credentials are pending. |
| P4 | Local browser and HTTP fixtures | Record/transcribe/Agent/speech and playback stop. Real provider and acoustic measurements are pending. |
| P5 | Local end-to-end | Read-only pinned preview, persistent version history, activation and rollback. |
| P6 | Deferred | Isolated Micro-Driver execution, physical presence, wake word and AstrBot migration. |

Use [local integration configuration](INTEGRATIONS.md) to test the individual
provider boundaries. The original [NodeDeck acceptance](VALIDATION.md) records
the P1 deployment and the outstanding board tests.
