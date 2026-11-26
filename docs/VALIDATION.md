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
These local checks preceded the NodeDeck fixture rollout below. Real provider
credentials and measured provider latency are still required for live acceptance.


## NodeDeck fixture Agent rollout

CR-20261122-002 deployed Surface commit `2d8ce090ba0db5ddefd111c0885f91a6aa54b95a`
and independent fixture Agent commit `5116aa87f353af95e3f819badea050dd2cdcb0e5`.
On ARM64, the fixture Agent returned a targeted temporary XML card, Chromium
displayed it on the existing 1920×1080 Cage output, and dismissal worked.
The secondary Surface received no temporary Scene.
[Actual board output](screenshots/nodedeck-agent.webp).

A second board runtime with temporary state verified preview, pin, process
restart, rollback, and fallback to the clock with corrupt artifact history.
The kiosk's new saved-scene registry started empty. Ports 4173 and 4180 were
bound to loopback. The two service cgroups used about 24.6 MiB and 18.1 MiB
at the acceptance sample. Chromium memory is separate.

The board runs the fixture Agent. Navidrome, HA, model inference and voice
providers require separate live configuration. Physical touch, microphones,
acoustic measurements, and an actual board reboot remain unverified.

## Live provider checks

NodeDeck reached the existing Navidrome LAN and TLS ping endpoints with
HTTP 200. Home Assistant's API responded with its expected unauthenticated
401. Account-scoped playback and HA entity readings require approved service
credentials. The systemd credential path passed a focused test and all five
browser regressions. The updated HomeView unit/integration suite passed ten
tests.

The separate Agent's real Pi SDK generated valid Live XML through the local
Qwen3-1.7B llama.cpp endpoint for a directed request. Chromium displayed the
bound fixture in 11.9 s. A less specific request failed to produce a valid
card within its deadline. The benchmark ran on Fedora; NodeDeck uses the
fixture Agent.

A disposable Speaches CPU instance, pinned to digest
`sha256:21e3df06d842fb7802ab470dd77c25f0e8c0d22950e8d8c6ae886e851af53ef8`,
ran with a 3-CPU and 2-GiB limit. `Systran/faster-whisper-base` in CPU int8
mode returned Mandarin through HomeView's authenticated voice endpoint.
Two requests used the [same public 16 kHz test clip](https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2023-03-28/blob/main/test_wavs/0.wav).
They took 2.28 s cold and 1.30 s warm after the model installation.
The STT-only container used about 375 MiB at the final sample.

Mandarin speech synthesis remains unverified. The tested Kokoro voice hit
the [upstream Mandarin phonemizer failure](https://github.com/speaches-ai/speaches/issues/647).
Piper huayan returned HTTP 200 and only 2092 bytes of WAV for the test
sentence. Whisper returned an empty transcript for that output. HomeView
rejected the empty transcript and preserved text input. The tests used a
public prerecorded clip and did not exercise a physical microphone, speaker,
echo cancellation, or real-room latency.

A Fedora follow-up used sherpa-onnx 1.12.39 and the upstream
[VITS models](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/vits.html)
with two CPU threads. AISHELL-3 produced 3.37 s of 8 kHz audio in 0.19 s
of synthesis. MeloTTS zh/en produced 3.22 s of 44.1 kHz audio in 1.97 s.
Both spoke the same fixed living-room air and temperature sentence.
Faster-Whisper base mistranscribed the room in both clips and the
temperature in the AISHELL-3 clip. A shorter MeloTTS sentence preserved
the temperature but still missed the room. These single-clip offline
checks excluded speaker acoustics and listener evaluation. Mandarin
voice quality and end-to-end acceptance remain open.

## NodeDeck Navidrome rollout

CR-20261122-003 deployed Surface commit
`feef43732d97a6ca89513b58d345205ab4084536`. The board authenticated over
the existing TLS route and consumed the account-filtered playback response.
At acceptance no current playback report matched the selected account.
HomeView's live state showed `No playback reported`. The focused Chromium
fixture verified title rendering and cover proxying. Live title and artwork
still require a current report. The kiosk and independent fixture Agent
remained active while HomeView restarted.

## Living room scene

The operator confirmed that the air sensor belongs to the living room.
HomeView and its independent Agent now use that room in the scene prompts and
labels. The NodeDeck drop-in binds the confirmed CO₂, PM2.5, temperature and
humidity entities. Ten Surface tests, two Agent tests and five Chromium
cases passed. The browser rendered all four fixture readings in Living room
air and used the independent Agent for the living room preview. The live NodeDeck deployment passed under CR-20261122-004.


## Live living room deployment and USB audio check

CR-20261122-004 deployed HomeView `4ad7245` and the independent fixture
Agent `92f88b8` on NodeDeck. The dedicated local-only non-admin HA account
passed TLS authentication from NodeDeck. HomeView published four fresh
living-room values with Home Assistant as their source, kept its fan command
simulated, and retained the existing Navidrome integration. The pinned
Living room air scene and targeted living room Agent preview passed.

After the operator attached a ReSpeaker Lite, NodeDeck's kernel recorded two
short enumerations of Seeed USB ID `2886:0019` on bus path `7-1`, followed
by disconnects and descriptor or setup errors `-71`. At recheck the device
was absent from USB and ALSA, and HDMI was the only ALSA card. The existing
kiosk account could read the HDMI capture descriptor. Stable USB enumeration
is required before ReSpeaker capture or browser access can be verified.

A later readback found ReSpeaker Lite on USB device 012. Three polls over
eight seconds retained the same enumeration. ALSA exposed duplex
`hw:CARD=Lite,DEV=0` with 16 kHz, stereo, signed 16-bit little-endian PCM
for both directions. The existing `nodedeck-kiosk` account had read/write
access to both PCM nodes.

On 2026-11-22, a three-second ALSA capture as `nodedeck-kiosk` returned
48,000 stereo frames at 16 kHz. Both channels measured −30.9 dBFS RMS
and −10.9 dBFS peak, with zero clipped samples. NodeDeck computed the
levels in memory and returned only the metrics.

CR-20261122-005 verified Chromium 156 on NodeDeck as the kiosk account,
using a temporary browser profile and the HomeView loopback origin. The
permission moved from prompt to granted only in that session. MediaRecorder
captured 47,627 bytes of WebM/Opus during the three-second test. The ReSpeaker
USB capture stream reported Running, and the audio stayed in memory.

ALSA sent one second of 440 Hz, stereo 16 kHz PCM at −32 dBFS peak to
`hw:CARD=Lite,DEV=0`. The ReSpeaker playback stream reported Running and
`aplay` exited 0. The operator confirmed that no speaker was connected.
Audible output and acoustic echo cancellation remain open. USB capture and
playback both returned to Stop. The temporary browser profile was removed,
the existing kiosk and HomeView processes kept their PIDs, and the Surface
health endpoint returned HTTP 200 before and after.

## Personal Agent and Voice Gateway development checks

The separate Pi Agent works as a headless chat service. Fedora verified the
HomeView HTTPS adapter against a temporary TLS proxy and the local Agent
fixture, including delegated conversation ID and strict Live XML validation.
The live DeepSeek checks are recorded in the independent Agent repository.

The HomeView voice adapter called the independent CPU Gateway over Fedora
loopback using its default public aliases. The gateway transcribed the
public Mandarin clip in 0.54 s and synthesized a short fixed Mandarin
sentence to MP3 in 4.06 s. All eleven unit and integration tests passed.
These development checks preceded the NodeDeck text cutover.

CR-20261122-007 ran the offline Debian CPU benchmark using two cores.
SenseVoice measured 9.84% character errors on twelve public Mandarin clips
with warm P50/P95 1.056/1.592 s. Kokoro warm P50/P95 was 7.871/14.599 s for
six synthetic clips. The temporary unit and its files were removed.

CR-20261122-006 deployed the actual Pi process to Debian loopback at
127.0.0.1:4180. DeepSeek chat and `speak`, same-session recall after the
planned container restart, and separate-session isolation passed.

### Audio through the Personal Agent API

The development build passed eleven unit and integration tests and all five
Chromium tests. The browser test kept the Surface on the Agent audio API during
recording, recognition, and playback. A separate Fedora loopback smoke test used
actual SenseVoice and Kokoro models behind the Agent HTTP process. An upstream
public Mandarin clip preserved all three reference phrases in 0.527 s. A fixed
Mandarin sentence returned a 9,069-byte MP3 in 4.063 s. After stopping the
Gateway, the Surface audio endpoint returned 502 while authenticated text
returned 200. This did not use a production microphone, speaker, or cloud API.

### NodeDeck text cutover

CR-20261122-008 with amendment A1 deployed HomeView
`aba8dfac30ad825ab3709635db4d0dd6c66a1b35` on NodeDeck and connected its text
turns to the existing Debian Pi Agent over private HTTPS. Systemd delivered
the dedicated public CA without opening the protected credential directory.
Fedora received 403 at the source-IP guard. NodeDeck verified TLS and
received 401 without a bearer. Both audio routes returned 404.

Chromium submitted two synthetic turns through the deployed UI. The Chinese
reply arrived in 462 ms. A targeted temporary Live XML card arrived in
1,275 ms, rendered the local CO₂ binding, and left a second Surface untouched.
Four HA signals and the Navidrome source stayed available, with the fan still
simulated. Chromium dismissed the temporary card. The existing fixture
process remains available for rollback.

### Debian production MCP and Voice Gateway

CR-20261122-009 verified one on-demand real Pi tool execution against
Windmill. The scoped Navidrome probe returned HTTP 200 in 6 ms. HomeView
continues reading its own provider bindings on NodeDeck.

CR-20261122-010 started the standalone local Gateway on Debian and verified
the two authenticated Personal Agent audio routes on Debian loopback.
The public Mandarin recording took 987 ms to transcribe. Short synthesis
took 5,962 ms and produced 2.138 s of 24 kHz WAV. An audio request during
inference returned 429. With the Gateway stopped, speech returned 502 while
the real text turn returned HTTP 200 in 799 ms. The restored Gateway was
healthy. NodeDeck retains its text-only private route.
