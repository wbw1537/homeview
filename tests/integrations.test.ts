import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { airAttention, mediaSelection } from '../apps/server/src/attention';
import { homeAssistant, homeAssistantFromEnv } from '../apps/server/src/adapters/homeassistant';
import { navidrome, navidromeFromEnv } from '../apps/server/src/adapters/navidrome';
import { loadArtifacts } from '../apps/server/src/artifacts';
import { agentFromEnv } from '../apps/server/src/agent';
import { parseReadOnlyScene } from '../apps/server/src/live-xml';
import { StateBus } from '../apps/server/src/state';
import { serviceCredential } from '../apps/server/src/credentials';
import { voiceFromEnv } from '../apps/server/src/voice';
import { cardAction, createCard, updateCard } from './a2ui-fixture';

async function stub(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  return { url: 'http://127.0.0.1:' + address.port, close: () => server.close() };
}
const signal = () => AbortSignal.timeout(3000);

test('uses an HTTPS Agent route and a configured conversation independent of the Surface', async t => {
  const token = 'example-only-internal-agent-token';
  const bodies: Record<string, unknown>[] = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (input: URL, request: RequestInit) => {
    assert.equal(input.href, 'https://agent.invalid/internal/personal/v1/turn');
    assert.equal(request.redirect, 'error');
    assert.equal(new Headers(request.headers).get('authorization'), 'Bearer ' + token);
    assert.equal(new Headers(request.headers).get('accept'), 'text/event-stream, application/json');
    const body = JSON.parse(String(request.body));
    bodies.push(body);
    assert.equal(body.sessionId, 'local-owner');
    return Response.json({ version: 1, text: 'Test answer.', ...(body.a2uiAction && { a2ui: [createCard('controls')] }) });
  });
  const config = { HOMEVIEW_AGENT_TOKEN: token, HOMEVIEW_AGENT_SESSION_ID: 'local-owner' };
  const agent = await agentFromEnv({ ...config, HOMEVIEW_AGENT_URL: 'https://agent.invalid/internal/personal/' });
  assert(agent);
  const state = { 'air.co2': { value: 1000, source: 'homeassistant', observedAt: Date.now() } } as const;
  assert.deepEqual(await agent({ sessionId: 'desk-main', text: 'Hello', request: 'temporary', state, inputMode: 'text' },
    signal(), { onDelta: () => assert.fail('Legacy JSON must not emit deltas') }), { version: 1, text: 'Test answer.' });
  const updated = await agentFromEnv({ ...config, HOMEVIEW_AGENT_URL: 'https://agent.invalid/internal/personal/',
    HOMEVIEW_AGENT_TURN_CONTEXT: '1', HOMEVIEW_AGENT_SHARE_STATE: '1' });
  assert(updated);
  await updated({ sessionId: 'dev-preview', text: 'Follow up', request: 'temporary', state,
    originSurfaceId: 'dev-preview', inputMode: 'speech', replyModes: ['text', 'speech'] }, signal());
  const a2uiAction = cardAction('controls');
  assert.deepEqual(await agent({ sessionId: 'desk-main', request: 'temporary', state, originSurfaceId: 'desk-main',
    replyModes: ['text'], a2uiAction }, signal()), { version: 1, text: 'Test answer.', a2ui: [createCard('controls')] });
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(bodies[2]?.a2uiAction, a2uiAction);
  assert.equal(bodies[2]?.text, undefined);
  assert.equal(bodies[2]?.originSurfaceId, 'desk-main');
  assert.deepEqual(bodies[2]?.replyModes, ['text']);
  assert.deepEqual(bodies[0]?.state, {});
  assert.equal(bodies[0]?.inputMode, undefined);
  assert.deepEqual(bodies[1]?.state, state);
  assert.equal(bodies[1]?.originSurfaceId, 'dev-preview');
  assert.equal(bodies[1]?.inputMode, 'speech');
  assert.deepEqual(bodies[1]?.replyModes, ['text', 'speech']);
  await assert.rejects(agentFromEnv({ ...config, HOMEVIEW_AGENT_URL: 'http://agent.invalid/' }), /HTTPS/);
});

test('decodes fragmented SSE frames before done and validates the final Agent output', { timeout: 4000 }, async t => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let posted: unknown;
  const encoder = new TextEncoder();
  const write = (frame: string) => encoder.encode(frame).forEach(byte => stream.enqueue(Uint8Array.of(byte)));
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    posted = JSON.parse(String(init.body));
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }),
      { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  });
  const agent = await agentFromEnv({ HOMEVIEW_AGENT_URL: 'http://127.0.0.1:4180', HOMEVIEW_AGENT_EVENTS: '0',
    HOMEVIEW_AGENT_TOKEN: 'example-only-internal-agent-token' });
  assert(agent);
  assert.equal(agent.subscribeEvents, undefined);
  const a2uiAction = cardAction('controls');
  const turn = { sessionId: 'dev-preview', originSurfaceId: 'desk-main', text: 'Apply', request: 'temporary', state: {}, a2uiAction } as const;
  const updates: unknown[] = [];
  let onA2ui!: () => void;
  const received = new Promise<void>(resolve => { onA2ui = resolve; });
  const result = agent(turn, signal(), {
    onStatus: status => updates.push(status),
    onDelta: delta => updates.push(delta),
    onAudio: audio => updates.push(audio),
    onA2ui: messages => { updates.push(messages); onA2ui(); },
  });
  await Promise.resolve();
  write('\uFEFF: keepalive\r\n\r\nevent: meta\r\ndata: {}\r\n\r\n');
  write('event: status\r\ndata: {"phase":"tool_end","tool":"present_scene","isError":false}\r\n\r\n');
  write('event: text_delta\r\ndata: {\r\ndata: "delta":"客厅"}\r\n\r\n');
  write('event: audio_chunk\ndata: {"seq":0,"text":"客厅","mime":"audio/wav","data":"AA=="}\n\n');
  const created = createCard('controls');
  write('event: a2ui\ndata: {malformed}\n\n');
  write('event: a2ui\ndata: {"messages":[{"version":"0.9"}]}\n\n');
  write('event: a2ui\ndata: ' + JSON.stringify({ messages: [created] }) + '\n\n');
  await received;
  assert.deepEqual(updates, [{ phase: 'tool_end', tool: 'present_scene' }, '客厅',
    { seq: 0, mime: 'audio/wav', data: 'AA==' }, [created]]);
  assert.deepEqual(posted, { version: 1, ...turn });
  const answer = { version: 1, text: '客厅', a2ui: [created, updateCard('controls', 'Applied')] };
  write('event: done\ndata: ' + JSON.stringify({
    ...answer, turnId: '00000000-0000-4000-8000-000000000000', usage: { input: 1, output: 2, cacheRead: 0 },
  }) + '\n\n');
  assert.deepEqual(await result, answer);

  for (const [frame, expected] of [
    ['event: error\ndata: {"category":"model_error"}\n\n', /Agent reported a turn error/],
    ['event: done\ndata: {"version":1,"text":"unfinished"}\n', /ended before done/],
    ['event: done\ndata: {"version":1,"text":123}\n\n', /expected string/i],
  ] as const) {
    const result = agent(turn, signal());
    const rejected = assert.rejects(result, expected);
    await Promise.resolve();
    write(frame);
    stream.close();
    await rejected;
  }
});

test('fetches and validates proactive audio only from the authenticated Agent events path', async t => {
  const token = 'example-only-internal-agent-token';
  const audio = { mime: 'audio/mpeg', data: 'AA==' };
  const requests: { url?: string; method?: string; authorization?: string }[] = [];
  const mock = await stub((req, res) => {
    requests.push({ url: req.url, method: req.method, authorization: req.headers.authorization });
    switch (req.url) {
      case '/v1/events/notice/audio':
        res.end(JSON.stringify(audio));
        break;
      case '/v1/events/malformed':
        res.end('{');
        break;
      case '/v1/events/invalid':
        res.end(JSON.stringify({ ...audio, mime: 'audio/ogg' }));
        break;
      case '/v1/events/redirect':
        res.writeHead(302, { Location: '/v1/turn' }).end();
        break;
      default:
        res.writeHead(404).end(JSON.stringify(audio));
    }
  });
  t.after(mock.close);
  let offOriginRequests = 0;
  const unrelated = await stub((_req, res) => {
    offOriginRequests++;
    res.end(JSON.stringify(audio));
  });
  t.after(unrelated.close);
  const agent = await agentFromEnv({ HOMEVIEW_AGENT_URL: mock.url, HOMEVIEW_AGENT_TOKEN: token });
  assert(agent?.fetchProactiveAudio);
  assert.deepEqual(await agent.fetchProactiveAudio('/v1/events/notice/audio', signal()), audio);
  for (const ref of ['/v1/events/missing', '/v1/events/malformed', '/v1/events/invalid', '/v1/events/redirect']) {
    assert.equal(await agent.fetchProactiveAudio(ref, signal()), undefined, ref);
  }
  for (const ref of [unrelated.url + '/v1/events/notice/audio', '/v1/events-extra/notice/audio',
    '/v1/events/%2e%2e/turn', '/v1/events/..%2Fturn', '/v1/events/%252e%252e%252fturn', 'http://[']) {
    assert.equal(await agent.fetchProactiveAudio(ref, signal()), undefined, ref);
  }
  assert.deepEqual(requests, ['/v1/events/notice/audio', '/v1/events/missing', '/v1/events/malformed',
    '/v1/events/invalid', '/v1/events/redirect'].map(url => ({ url, method: 'GET', authorization: 'Bearer ' + token })));
  assert.equal(offOriginRequests, 0);
});

test('Navidrome filters reports by account/player and proxies only an expiring observed cover', async t => {
  let age = 0;
  let artCalls = 0;
  const requests: string[] = [];
  const mock = await stub(async (req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    assert.equal(req.method, 'POST');
    assert.equal(url.search, '');
    assert.match(req.headers['content-type'] ?? '', /^application\/x-www-form-urlencoded/);
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const params = new URLSearchParams(raw);
    assert.equal(params.get('u'), 'demo');
    assert.equal(params.get('t'), createHash('md5').update('fixture' + params.get('s')).digest('hex'));
    requests.push(url.pathname);
    if (url.pathname === '/rest/getCoverArt.view') {
      artCalls++;
      assert.equal(params.get('id'), 'album-1');
      res.writeHead(200, { 'Content-Type': 'image/png' }).end('fixture');
      return;
    }
    res.end(JSON.stringify({ 'subsonic-response': { status: 'ok', nowPlaying: { entry: [
      { username: 'other', title: 'Other user', minutesAgo: 0, coverArt: 'forbidden', playerId: 7 },
      { username: 'demo', title: 'Other player', minutesAgo: 0, playerId: 2 },
      { username: 'demo', title: 'Track', artist: 'Band', minutesAgo: age, coverArt: 'album-1', playerId: 7 },
    ] } } }));
  });
  t.after(mock.close);
  const adapter = navidrome({ url: mock.url, username: 'demo', password: 'fixture', playerId: 7 });
  const first = await adapter.poll(signal());
  assert.equal(first.values['media.title']?.value, 'Track');
  assert(first.fresh);
  assert.equal(await adapter.artwork('0'.repeat(32), signal()), undefined);
  const key = String(first.values['media.cover']?.value).split('/').at(-1)!;
  assert.equal((await adapter.artwork(key, signal()))?.type, 'image/png');
  await adapter.artwork(key, signal());
  assert.equal(artCalls, 1);
  age = 5;
  const stale = await adapter.poll(signal());
  assert.equal(stale.fresh, false);
  assert.equal(await adapter.artwork(key, signal()), undefined);
  assert.deepEqual(requests, ['/rest/getNowPlaying.view', '/rest/getCoverArt.view', '/rest/getNowPlaying.view']);
});

test('HA adapter reads only configured sensor IDs and keeps mocked controls separate', async t => {
  let disconnected = false;
  const requests: string[] = [];
  const mock = await stub((req, res) => {
    requests.push(req.method + ' ' + req.url);
    assert.equal(req.headers.authorization, 'Bearer fixture');
    if (disconnected) return res.writeHead(503).end();
    const state = req.url === '/api/states/sensor.study_co2' ? '1095' : 'unavailable';
    res.end(JSON.stringify({ entity_id: req.url!.split('/').at(-1), state, last_updated: new Date().toISOString() }));
  });
  t.after(mock.close);
  const adapter = homeAssistant({ url: mock.url, token: 'fixture',
    sensors: { co2: 'sensor.study_co2', humidity: 'sensor.study_humidity' } });
  const bus = new StateBus('homeassistant');
  assert.equal(Object.hasOwn(bus.values, 'air.co2'), false);
  bus.replace('air', await adapter.poll(signal()));
  assert.equal(bus.values['air.co2']?.value, 1095);
  assert.equal(bus.values['air.humidity'], undefined);
  bus.load('clear');
  assert.equal(bus.values['air.co2']?.source, 'homeassistant');
  assert.equal(bus.setFan(60).values['air.fan_speed'].source, 'mock');
  disconnected = true;
  await assert.rejects(adapter.poll(signal()));
  bus.disconnected('air', 'homeassistant');
  assert((bus.values['air.co2']?.expiresAt ?? Infinity) <= Date.now());
  assert.deepEqual(new Set(requests), new Set(['GET /api/states/sensor.study_co2', 'GET /api/states/sensor.study_humidity']));
});

test('attention applies a 60-second manual hold, fallback, hysteresis and cooldown', () => {
  const group = { activeSceneId: 'study', manualUntil: 60_000, mediaSelected: false };
  assert.equal(mediaSelection(group, true, 59_999), undefined);
  assert.equal(mediaSelection(group, true, 60_000), 'music');
  assert.equal(mediaSelection({ ...group, activeSceneId: 'music', mediaSelected: true }, false, 60_000), 'clock');
  assert.equal(mediaSelection({ ...group, activeSceneId: 'music', mediaSelected: false }, false, 60_000), undefined);
  const evaluate = airAttention();
  assert.equal(evaluate(1150, 1), true);
  assert.equal(evaluate(1080, 3), false);
  assert.equal(evaluate(1110, 301_000), false);
  assert.equal(evaluate(940, 302_000), false);
  assert.equal(evaluate(1150, 302_100), true);
  assert.equal(evaluate(900, 302_200), false);
  assert.equal(evaluate(1150, 302_300), false);
});

const xml = (text: string) => '<Scene id="agent_demo" label="Demo" mode="pinned" tone="cyan" backdrop="ambient:study"><Text role="title">'
  + text + '</Text></Scene>';

test('loads saved pinned XML revisions and persists rollback', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homeview-artifacts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'scenes.json'), JSON.stringify([{ id: 'agent_demo', active: 2,
    revisions: [{ number: 1, xml: xml('First') }, { number: 2, xml: xml('Second') }] }]));
  await assert.rejects(loadArtifacts(directory, new Set(['agent_demo'])), /collision/i);
  const store = await loadArtifacts(directory, new Set(['clock']));
  assert(store);
  assert.equal(store.list()[0]?.revision, 2);
  await store.rollback('agent_demo');
  const next = await loadArtifacts(directory, new Set(['clock']));
  assert(next);
  assert.equal(next.list()[0]?.revision, 1);
  await next.rollback('agent_demo');
  assert.equal(next.list().length, 0);
  assert.throws(() => parseReadOnlyScene(xml('x').replace('<Text role="title">x</Text>',
    '<Button label="Reset" onPress="cmd:air.reset_fan"/>')));
});

test('voice adapter uses OpenAI-style multipart STT and bounded TTS response', async t => {
  const modelFields: string[] = [];
  const server = await stub(async (request, response) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, 'Bearer fixture');
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.url === '/v1/audio/transcriptions') {
      assert.match(request.headers['content-type']!, /multipart\/form-data/);
      assert.match(body, /input.webm/);
      assert.match(body, /fixture-opus/);
      modelFields.push(body.match(/name="model"\r\n\r\n([^\r]+)\r\n/)?.[1] ?? '');
      return response.end(JSON.stringify({ text: '客厅空气怎么样？' }));
    }
    const input = JSON.parse(body);
    assert.equal(input.input, '空气数据');
    modelFields.push(input.model, input.voice);
    response.writeHead(200, { 'Content-Type': 'audio/wav' }).end('test-wav');
  });
  t.after(server.close);
  const adapter = voiceFromEnv({ HOMEVIEW_VOICE_URL: server.url + '/v1', HOMEVIEW_VOICE_API_KEY: 'fixture',
    HOMEVIEW_STT_MODEL: 'demo-stt', HOMEVIEW_TTS_MODEL: 'demo-tts', HOMEVIEW_TTS_VOICE: 'demo-voice' });
  assert(adapter);
  assert.equal((await adapter.transcribe(Buffer.from('fixture-opus'), 'audio/webm', signal())).text, '客厅空气怎么样？');
  assert.equal((await adapter.speak('空气数据', signal())).type, 'audio/wav');
  const gateway = voiceFromEnv({ HOMEVIEW_VOICE_URL: server.url + '/v1', HOMEVIEW_VOICE_API_KEY: 'fixture' });
  assert(gateway);
  await gateway.transcribe(Buffer.from('fixture-opus'), 'audio/webm', signal());
  await gateway.speak('空气数据', signal());
  assert.deepEqual(modelFields, ['demo-stt', 'demo-tts', 'demo-voice', 'homeview-stt', 'homeview-tts', 'default']);
  assert.throws(() => voiceFromEnv({ HOMEVIEW_VOICE_URL: 'http://voice.invalid/v1' }), /HTTPS/);
});

test('supports optional systemd credentials without changing local environment-based setup', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homeview-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { CREDENTIALS_DIRECTORY: directory };
  assert.equal(await navidromeFromEnv(env), undefined);
  assert.equal(await homeAssistantFromEnv(env), undefined);
  await writeFile(join(directory, 'homeview-navidrome-password'), ' fixture password \n', { mode: 0o600 });
  await writeFile(join(directory, 'homeview-navidrome-username'), 'demo\n', { mode: 0o600 });
  await writeFile(join(directory, 'homeview-ha-token'), 'fixture-token\r\n', { mode: 0o600 });
  assert.equal(await serviceCredential(env, 'HOMEVIEW_NAVIDROME_PASSWORD', 'homeview-navidrome-password'), ' fixture password ');
  assert.equal(await serviceCredential({ ...env, HOMEVIEW_HA_TOKEN: 'fixture-env' }, 'HOMEVIEW_HA_TOKEN', 'homeview-ha-token'), 'fixture-env');
  assert(await navidromeFromEnv({ ...env, HOMEVIEW_NAVIDROME_URL: 'https://example.invalid' }));
  assert(await homeAssistantFromEnv({ ...env, HOMEVIEW_HA_URL: 'https://example.invalid',
    HOMEVIEW_HA_SENSORS: '{"co2":"sensor.example_co2"}' }));
  await assert.rejects(homeAssistantFromEnv({ HOMEVIEW_HA_URL: 'https://example.invalid', HOMEVIEW_HA_SENSORS: '{"co2":"sensor.example_co2"}' }),
    /Incomplete Home Assistant configuration/);
});
