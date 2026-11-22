# Phase status

| Phase | Status | Scope |
| --- | --- | --- |
| P0 | Scoped to development and deployment | Separate repositories and NodeDeck readiness. Environment audit document omitted per request. |
| P1 | Deployed and retained | Local clock, XML renderer, mock air and fan, multi-Surface WebSocket, reconnect and targeted expiry. |
| P2 | Navidrome and Home Assistant connected on NodeDeck | Live account-filtered playback and four read-only living room sensors, expiring cover access, manual hold, fallback and CO₂ hysteresis. |
| P3 | Real Pi pilot on Debian loopback | DeepSeek chat, typed speech and restart recovery passed. NodeDeck uses its fixture; a private NodeDeck text cutover is ready for approval. Production MCP reads remain open. |
| P4 | Offline Debian speech benchmark passed | SenseVoice warm P95 1.59 s and Kokoro warm P95 14.60 s. NodeDeck Chromium capture and ReSpeaker USB playback passed. The full Agent audio API path passed locally. Gateway deployment, physical playback, and echo cancellation are pending. |
| P5 | Deployed and verified on NodeDeck | Read-only pinned preview, persistent version history, activation and rollback. |
| P6 | Deferred | Isolated Micro-Driver execution, physical presence, wake word and AstrBot migration. |

Use [local integration configuration](INTEGRATIONS.md) to test the individual
provider boundaries. [NodeDeck acceptance](VALIDATION.md) records both
board deployments and the outstanding hardware checks.
