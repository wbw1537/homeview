# HomeView development

Start with the [Personal Agent system architecture](https://github.com/wbw1537/personal-agent/blob/codex/homeview-agent/ARCHITECTURE.md)
for related repositories and contracts. This repo owns the kiosk and Live XML.
When changing turn, audio, or proactive events, check the Agent and Voice
Gateway. For hands-free changes, check the [wake client](https://github.com/wbw1537/My_Server/tree/main/services/nodedeck/wake)
against HomeView's `/internal/voice/*` handlers and runtime tests.

The product interface is defined in `docs/PROTOCOL.md`. Update the shared schemas together with the XML parser, the runtime, and the Vue consumer when changing the wire contract. Run the focused tests and build before packaging a release.

Development starts on loopback with deterministic mock fixtures. Keep production credentials out of the build, browser, and repository. Deployment on NodeDeck follows the My_Server operating contract and an exact change request for the intended target.
