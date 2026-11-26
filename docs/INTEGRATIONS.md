# Local integrations

HomeView runs on its own with the clock and mock air readings. Each integration
is optional. Set configuration in the process environment. Keep credentials out
of the repository and browser. Use a trusted network or TLS for providers.

## Read-only data

| Feature | Server environment | Behavior |
| --- | --- | --- |
| Navidrome | `HOMEVIEW_NAVIDROME_URL`, `HOMEVIEW_NAVIDROME_USER`, `HOMEVIEW_NAVIDROME_PASSWORD`; optional `HOMEVIEW_NAVIDROME_PLAYER_ID` | Polls the configured account's `getNowPlaying` report. A matching report may select Music after the manual hold. A report older than two minutes is stale. An observed cover receives an opaque, expiring local URL. |
| Home Assistant | `HOMEVIEW_HA_URL`, `HOMEVIEW_HA_TOKEN`, `HOMEVIEW_HA_SENSORS` | Reads only mapped `sensor.*` state endpoints. The mapping is a JSON object with any of `co2`, `pm25`, `temperature`, and `humidity`. Confirm entity IDs and native units before using the adapter. The fan remains a mock control. |

The CO₂ note uses 1100 ppm to enter and 950 ppm to reset, with a five-minute
cooldown. It targets the most recent non-absent connected Surface and uses a
pill during the 60-second manual hold. The media scene reads reported playback
metadata. It has no media control or extrapolated playhead.

## Separate Agent process

The Agent is a separate Git repository and listens on its own loopback port.
Start it first with a dedicated shared `HOMEVIEW_AGENT_TOKEN`, then set that
same value in HomeView together with `HOMEVIEW_AGENT_URL=http://127.0.0.1:4180`.
The local Agent panel supports text and cancel. The Agent repo documents
fixture mode and Pi model/MCP configuration. Turning the Agent off leaves
the Surface Runtime and its data adapters available.

For the planned separate Debian service, use a trusted private HTTPS base
as `HOMEVIEW_AGENT_URL`. HomeView appends `/v1/turn`, preserving any path
prefix. Remote HTTP is rejected. Keep the shared bearer in the server
credential store. Optionally set `HOMEVIEW_AGENT_SESSION_ID` to the operator's
stable conversation ID. The client still sends previews and temporary Scenes
only to the requesting Surface.

HTTPS Agent requests omit local provider readings by default. Set
`HOMEVIEW_AGENT_SHARE_STATE=1` only for an approved remote data path. Set
`HOMEVIEW_AGENT_TURN_CONTEXT=1` when the remote Agent supports origin and
delivery fields. The legacy loopback fixture can continue on the original
turn schema. HomeView requests SSE and accepts JSON turn responses.

HomeView also connects to `GET /v1/events/stream` when an Agent URL is
configured. The server reuses the Agent bearer and resumes with
`Last-Event-ID` after disconnects. Set `HOMEVIEW_AGENT_EVENTS=0` to disable the
subscription. An Agent that returns 404 for this path remains available for
interactive turns.

Set `HOMEVIEW_ARTIFACT_DIR` to an absolute directory dedicated to a single
HomeView process to enable pinned previews. **Preview pinned scene** creates a
temporary preview. **Save and pin** commits a read-only XML revision and
selects it on the current Surface. **Roll back current scene** selects the
previous revision or unpins the first revision. One file keeps up to eight
scenes and eight revisions each. On restart the catalog restores those saved
scenes, while a fresh Surface begins at its default scene.

## Browser audio

Set `HOMEVIEW_VOICE_VIA_AGENT=1` for the Personal Agent's two audio routes.
HomeView reuses the configured Agent address and service credential, and the
Agent forwards to its private Voice Gateway. Set `HOMEVIEW_AUDIO_OUTPUT=1`
on a terminal with playback. Typed and spoken turns then request speech
alongside text. The Surface plays streamed chunks in sequence and can play
proactive audio while idle. Use the corner **语音** control to start recording
from Chromium's selected microphone, including a ReSpeaker Lite configured
as the default input. Users can start a recording or submit a new prompt
during a reply to stop its audio and interrupt the turn.

For a standalone development provider, set `HOMEVIEW_VOICE_URL` to its API
base ending in `/v1`. Use
HTTPS for a separate host or HTTP on `127.0.0.1` for development. Requests
use the stable model aliases `homeview-stt` and `homeview-tts` and the
`default` voice. The gateway selects the underlying engines and maps voice
aliases. `HOMEVIEW_STT_MODEL`, `HOMEVIEW_TTS_MODEL`, `HOMEVIEW_TTS_VOICE`,
and `HOMEVIEW_STT_LANGUAGE` may override the request fields for development
providers or an alternate voice. `HOMEVIEW_VOICE_API_KEY` is the gateway
bearer. The Agent panel records at most 20 seconds in
Chromium, submits the transcript to the Agent, and offers Play answer and
Stop playback. Text input stays available if the microphone or voice provider
fails. The browser only calls the HomeView origin.

The browser fixture sends recorded fake microphone audio through the broker to
a local test provider. Its text transcription and silent WAV are deterministic
protocol fixtures. Real recognition quality, TTS latency, microphone access on
NodeDeck, and echo cancellation require hardware and a real provider.

## Fixture verification

Build both repos first. Export one temporary local token shared by both
processes. Start the Agent with `HOMEVIEW_AGENT_MODE=fixture` and start the
voice fixture with `node tests/voice-fixture.mjs` from HomeView. In the shell
running Playwright, set `HOMEVIEW_AGENT_URL=http://127.0.0.1:4180`,
`HOMEVIEW_VOICE_URL=http://127.0.0.1:4181/v1`, the three audio model/voice
variables to fixture values, and `HOMEVIEW_ARTIFACT_DIR` to an empty
temporary directory. Run `npm run test:browser`. Playwright launches the
Surface Runtime on 4174 and uses Chromium's fake audio input.

For a systemd deployment, the server can also read
`homeview-navidrome-username`, `homeview-navidrome-password`, and
`homeview-ha-token` from its credential directory. Keep the source files
root-owned and mode 0600, and use `LoadCredential=` in the service drop-in.
The URL and sensor mapping remain service settings. The adapters are opt-in
and continue to use environment values for local tests.

Navidrome requires OpenSubsonic's form POST extension. The Runtime submits
the salted authentication parameters in the form body of the playback and
cover reads. A deployed Navidrome endpoint should use HTTPS.
