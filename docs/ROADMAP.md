# Original HomeView rollout phases

This table records the initial rollout. The follow-on [voice and automation rollout](https://github.com/wbw1537/My_Server/blob/main/audit/2026/2026-11-24__homeview-phase3b-phase4/audit.md)
and [wake and barge-in rollout](https://github.com/wbw1537/My_Server/blob/main/audit/2026/2026-11-24__openrouter-stt-and-bargein/audit.md)
supersede the early pending entries. See [NodeDeck operations](https://github.com/wbw1537/My_Server/blob/main/OPERATIONS.md#nodedeck)
for current homelab intent.

| Phase | Status | Scope |
| --- | --- | --- |
| P0 | Scoped to development and deployment | Separate repositories and NodeDeck readiness. Environment audit document omitted per request. |
| P1 | Deployed and retained | Local clock, XML renderer, mock air and fan, multi-Surface WebSocket, reconnect and targeted expiry. |
| P2 | Navidrome and Home Assistant connected on NodeDeck | Live account-filtered playback and four read-only living room sensors, expiring cover access, manual hold, fallback and CO₂ hysteresis. |
| P3 | NodeDeck text connected to the real Pi Agent on Debian | DeepSeek chat, restart recovery, private HTTPS, targeted Live XML and the scoped production Windmill Navidrome probe passed. |
| P4 | Debian Voice Gateway deployed through the Agent loopback API | Public Mandarin STT, short 24 kHz TTS and text continuity passed. NodeDeck voice ingress and physical playback remain pending. |
| P5 | Deployed and verified on NodeDeck | Read-only pinned preview, persistent version history, activation and rollback. |
| P6 | Deferred | Isolated Micro-Driver execution, physical presence, wake word and AstrBot migration. |

Use [local integration configuration](INTEGRATIONS.md) to test the individual
provider boundaries. [NodeDeck acceptance](VALIDATION.md) records both
board deployments and the outstanding hardware checks.
