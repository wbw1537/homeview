import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { RequestListener, ServerResponse } from 'node:http';
import { once } from 'node:events';
import { test, type TestContext } from 'node:test';
import { WebSocket } from 'ws';
import { serverMessage } from '@homeview/protocol';
import type { ClientMessage, ServerMessage } from '@homeview/protocol';
import { createRuntime } from '../apps/server/src/runtime';
import { loadScenes } from '../apps/server/src/scene-registry';
import { agentFromEnv, type Agent, type ProactiveEvent } from '../apps/server/src/agent';
import { cardAction, createCard, deleteCard, updateCard } from './a2ui-fixture';

async function startRuntime(t: TestContext, runtime: ReturnType<typeof createRuntime>) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  server.on('upgrade', (req, socket, head) => {
    const browserSession = req.headers['x-test-browser-session'];
    if (runtime.authorize(req, origin)) runtime.upgrade(req, socket, head,
      typeof browserSession === 'string' ? browserSession : undefined);
    else socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  t.after(async () => { runtime.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const url = 'ws://127.0.0.1:' + addr.port + '/ws/surface';
  async function connect(id: string, browserSession?: string) {
    const ws = new WebSocket(url, { headers: { origin, cookie: runtime.sessionCookie,
      ...(browserSession && { 'x-test-browser-session': browserSession }) } });
    const inbox: ServerMessage[] = [];
    ws.on('message', message => {
      inbox.push(serverMessage.parse(JSON.parse(message.toString())));
      ws.emit('decoded');
    });
    await once(ws, 'open');
    const send = (message: ClientMessage) => ws.send(JSON.stringify(message));
    const next = async <T extends ServerMessage['type']>(type: T) => {
      if (inbox.length === 0) await once(ws, 'decoded', { signal: AbortSignal.timeout(3000) });
      const message = inbox.shift()!;
      assert.equal(message.type, type);
      return message as Extract<ServerMessage, { type: T }>;
    };
    send({ type: 'surface.hello', surfaceId: id, touch: true });
    return { ws, send, next, inbox };
  }
  return { origin, url, connect };
}

test('isolates surface scenes and delivers authenticated snapshot, sync, commands and targeted events', async t => {
  const runtime = createRuntime(await loadScenes('examples/scenes'), {
    agent: async ({ sessionId }) => ({ version: 1, text: sessionId }),
  });
  const { origin, url, connect } = await startRuntime(t, runtime);
  for (const headers of [{ origin }, { origin: 'http://example.org', cookie: runtime.sessionCookie }]) {
    const bad = new WebSocket(url, { headers });
    const [error] = await once(bad, 'error');
    assert.match(error.message, /403/);
  }
  const desk = await connect('desk-main');
  const lab = await connect('dev-preview');
  for (const [surface, id] of [[desk, 'desk-main'], [lab, 'dev-preview']] as const) {
    const hello = await surface.next('surface.welcome');
    const snap = await surface.next('state.snapshot');
    assert.equal(hello.surfaceId, id);
    assert.equal(hello.activeSceneId, 'clock');
    assert.equal(hello.stateSeq, snap.seq);
    assert.equal(snap.values['air.co2']?.value, 612);
  }
  desk.send({ type: 'scene.select', sceneId: 'study' });
  assert.equal((await desk.next('scene.activate')).sceneId, 'study');
  desk.send({ type: 'debug.event' });
  assert.deepEqual((await desk.next('scene.upsert')).scene.targets, ['desk-main']);
  desk.send({ type: 'surface.gesture', action: 'dismiss' });
  await desk.next('scene.dismiss');
  assert.equal(lab.inbox.length, 0);
  desk.send({ type: 'debug.fixture', fixture: 'unknown' });
  const before = await desk.next('state.snapshot');
  assert.equal(before.values['air.co2'], undefined);
  await lab.next('state.snapshot');
  const requestId = randomUUID();
  desk.send({ type: 'command.invoke', requestId, command: 'cmd:air.set_fan_speed', payload: { value: 103 } });
  assert.equal((await desk.next('command.result')).status, 'failed');
  const good = { type: 'command.invoke', requestId: randomUUID(), command: 'cmd:air.set_fan_speed', payload: { value: 60 } } as const;
  desk.send(good);
  assert.equal((await desk.next('command.result')).status, 'accepted');
  const patch = await desk.next('state.patch');
  assert.equal(patch.seq, before.seq + 1);
  assert.equal(patch.values['air.fan_speed']?.value, 60);
  assert.equal((await desk.next('command.result')).status, 'succeeded');
  assert.equal((await lab.next('state.patch')).seq, patch.seq);
  desk.send(good);
  assert.equal((await desk.next('command.result')).status, 'succeeded');
  assert.equal(runtime.recentCommands().length, 2);
  desk.send({ type: 'debug.gap' });
  assert.equal((await desk.next('state.patch')).seq, patch.seq + 2);
  desk.send({ type: 'state.resync' });
  assert.equal((await desk.next('state.snapshot')).seq, patch.seq);
  const reconnect = await connect('desk-main');
  const welcome = await reconnect.next('surface.welcome');
  assert.equal(welcome.activeSceneId, 'study');
  assert.equal(welcome.temporary, null);
  assert.equal((await reconnect.next('state.snapshot')).values['air.fan_speed']?.value, 60);

  const first = await connect('shared-surface', 'browser-one');
  const second = await connect('shared-surface', 'browser-two');
  for (const browser of [first, second]) {
    await browser.next('surface.welcome');
    await browser.next('state.snapshot');
  }
  first.send({ type: 'debug.event' });
  assert.deepEqual((await first.next('scene.upsert')).scene.targets, ['shared-surface']);
  const peer = await connect('shared-surface', 'browser-two');
  assert.equal((await peer.next('surface.welcome')).temporary, null);
  assert.equal(second.inbox.length, 0);

  for (const [browser, conversation] of [[first, 'browser-one'], [second, 'browser-two']] as const) {
    browser.send({ type: 'agent.input', requestId: randomUUID(), request: 'temporary', text: 'Hello' });
    assert.equal((await browser.next('agent.result')).status, 'thinking');
    assert.equal((await browser.next('agent.result')).text, conversation);
  }
});

const token = 'loopback-fixture-agent-token';
const streamHeaders = { 'Content-Type': 'text/event-stream; charset=utf-8' };
function frame(event: string, data: unknown) {
  return 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';
}
async function startAgentFixture(t: TestContext, handler: RequestListener, env: NodeJS.ProcessEnv = {}) {
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + token);
    handler(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert(address && typeof address !== 'string');
  const agent = await agentFromEnv({ HOMEVIEW_AGENT_URL: 'http://127.0.0.1:' + address.port, HOMEVIEW_AGENT_TOKEN: token, ...env });
  assert(agent);
  return agent;
}

test('forwards turn SSE immediately and fences the old stream during barge-in', { timeout: 7000 }, async t => {
  let first: ServerResponse | undefined;
  let replacement: ServerResponse | undefined;
  const openingCard = createCard('opening-card');
  const replacementCard = createCard('replacement-card');
  const audio = { seq: 0, mime: 'audio/mpeg', data: 'AA==' } as const;
  const turns: unknown[] = [];
  const agent = await startAgentFixture(t, async (req, res) => {
    assert.equal(req.url, '/v1/turn');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.accept, 'text/event-stream, application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    const { text, interrupt, replyModes, inputMode } = JSON.parse(body);
    turns.push({ text, interrupt, replyModes, inputMode });
    res.writeHead(200, streamHeaders);
    if (!first) {
      first = res;
      res.write(frame('status', { phase: 'queued' }) + frame('text_delta', { delta: 'Partial' })
        + frame('audio_chunk', { ...audio, text: 'Partial' })
        + frame('a2ui', { messages: [{ version: '0.9' }] })
        + frame('a2ui', { messages: [openingCard] }));
    } else {
      assert(!first.destroyed, 'The prior connection must remain open for steering');
      replacement = res;
      first.end(frame('text_delta', { delta: 'Stale' }) + frame('a2ui', { messages: [createCard('stale-card')] })
        + frame('done', { version: 1, text: 'Superseded', superseded: true }));
      res.write(frame('status', { phase: 'tool_start', tool: 'render_a2ui' }) + frame('a2ui', { messages: [replacementCard] }));
    }
  }, { HOMEVIEW_AGENT_EVENTS: '0', HOMEVIEW_VOICE_VIA_AGENT: '1' });
  const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, speaker: true });
  const { connect } = await startRuntime(t, runtime);
  const surface = await connect('streaming-surface');
  await surface.next('surface.welcome');
  await surface.next('state.snapshot');
  const requestId = randomUUID();
  surface.send({ type: 'agent.input', requestId, text: 'First', request: 'temporary' });
  assert.equal((await surface.next('agent.result')).status, 'thinking');
  assert.deepEqual(await surface.next('agent.status'), { type: 'agent.status', requestId, phase: 'queued' });
  assert.deepEqual(await surface.next('agent.delta'), { type: 'agent.delta', requestId, delta: 'Partial' });
  assert.deepEqual(await surface.next('agent.audio'), { type: 'agent.audio', requestId, ...audio });
  assert.equal((await surface.next('a2ui.upsert')).surfaceId, 'opening-card');

  surface.send({ type: 'agent.input', requestId: randomUUID(), text: 'Wait', request: 'temporary' });
  assert.match((await surface.next('agent.result')).text ?? '', /already running/);
  const interruptId = randomUUID();
  surface.send({ type: 'agent.input', requestId: interruptId, text: 'Replace', request: 'temporary',
    inputMode: 'speech', interrupt: true });
  const cancelled = await surface.next('agent.result');
  assert.equal(cancelled.requestId, requestId);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal((await surface.next('agent.result')).requestId, interruptId);
  assert.deepEqual(await surface.next('agent.status'),
    { type: 'agent.status', requestId: interruptId, phase: 'tool_start', tool: 'render_a2ui' });
  assert.equal((await surface.next('a2ui.upsert')).surfaceId, 'replacement-card');
  assert(replacement);
  replacement.end(frame('done', { version: 1, text: 'New answer', a2ui: [replacementCard] }));
  assert.deepEqual(await surface.next('agent.result'),
    { type: 'agent.result', requestId: interruptId, status: 'succeeded', text: 'New answer' });
  assert.deepEqual(turns, [
    { text: 'First', interrupt: undefined, replyModes: ['text', 'speech'], inputMode: 'text' },
    { text: 'Replace', interrupt: true, replyModes: ['text', 'speech'], inputMode: 'speech' },
  ]);
});

test('streams cumulative per-group A2UI, handles actions, replays, dismisses and expires', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const turns: Parameters<Agent>[0][] = [];
  type Result = Awaited<ReturnType<Agent>>;
  let live!: NonNullable<NonNullable<Parameters<Agent>[2]>['onA2ui']>;
  let finish!: (result: Result) => void;
  const agent: Agent = (turn, _signal, callbacks) => {
    turns.push(turn);
    live = callbacks!.onA2ui!;
    return new Promise(resolve => { finish = resolve; });
  };
  const now = Date.now();
  const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, speaker: true });
  const { connect } = await startRuntime(t, runtime);
  const open = async (id: string) => {
    const surface = await connect(id);
    const welcome = await surface.next('surface.welcome');
    assert.equal(welcome.activeSceneId, 'clock');
    await surface.next('state.snapshot');
    return surface;
  };
  let surface = await open('desk-main');
  const peer = await open('desk-main');
  const other = await open('other-room');
  const requestCard = () => surface.send({ type: 'agent.input', requestId: randomUUID(), request: 'temporary', text: 'Show card' });
  const action = (surfaceId: string) => surface.send({ type: 'a2ui.action', requestId: randomUUID(), a2uiAction: cardAction(surfaceId) });
  const create = createCard('controls');
  const update = updateCard('controls', 'Live');
  const final = updateCard('controls', 'Authoritative');
  requestCard();
  assert.equal((await surface.next('agent.result')).status, 'thinking');
  live([create]);
  const opening = await peer.next('a2ui.upsert');
  assert.deepEqual(await surface.next('a2ui.upsert'), opening);
  assert.deepEqual(opening.messages, [create]);
  assert.equal(opening.expiresAt, now + 60_000);

  t.mock.timers.tick(1000);
  live([updateCard('controls', '界'.repeat(90_000))]);
  live([update]);
  const streaming = await surface.next('a2ui.upsert');
  assert.deepEqual(await peer.next('a2ui.upsert'), streaming);
  assert.deepEqual(streaming.messages, [create, update]);
  assert.equal(streaming.expiresAt, opening.expiresAt + 1000);
  finish({ version: 1, text: 'Done', a2ui: [create, final] });
  const settled = await surface.next('a2ui.upsert');
  assert.deepEqual(await peer.next('a2ui.upsert'), settled);
  assert.deepEqual(settled.messages, [create, final]);
  assert.equal((await surface.next('agent.result')).status, 'succeeded');
  assert.equal(other.inbox.length, 0);

  const closed = once(surface.ws, 'close');
  surface.ws.close();
  await closed;
  surface = await open('desk-main');
  assert.deepEqual(await surface.next('a2ui.upsert'), settled);
  action('wrong-card');
  assert.equal((await surface.next('agent.result')).status, 'failed');
  assert.equal(turns.length, 1);

  t.mock.timers.tick(25_000);
  action('controls');
  const refreshed = await surface.next('a2ui.upsert');
  assert.deepEqual(await peer.next('a2ui.upsert'), refreshed);
  assert.equal(refreshed.expiresAt, settled.expiresAt + 25_000);
  assert.deepEqual(refreshed.messages, settled.messages);
  assert.equal((await surface.next('agent.result')).status, 'thinking');
  assert.deepEqual(turns[1]?.a2uiAction, cardAction('controls'));
  assert.equal(turns[1]?.text, undefined);
  assert.equal(turns[1]?.originSurfaceId, 'desk-main');
  assert.deepEqual(turns[1]?.replyModes, ['text']);
  const applied = updateCard('controls', 'Applied');
  live([applied]);
  assert.deepEqual((await surface.next('a2ui.upsert')).messages, [create, final, applied]);
  await peer.next('a2ui.upsert');
  const removed = deleteCard('controls');
  live([removed]);
  const dismissal = { type: 'a2ui.dismiss', surfaceId: 'controls' };
  assert.deepEqual(await surface.next('a2ui.dismiss'), dismissal);
  assert.deepEqual(await peer.next('a2ui.dismiss'), dismissal);
  finish({ version: 1, text: 'Deleted', a2ui: [applied, removed] });
  assert.equal((await surface.next('agent.result')).status, 'succeeded');

  requestCard();
  await surface.next('agent.result');
  live([create]);
  await surface.next('a2ui.upsert');
  await peer.next('a2ui.upsert');
  peer.send({ type: 'a2ui.dismiss', surfaceId: 'wrong-card' });
  peer.send({ type: 'state.resync' });
  await peer.next('state.snapshot');
  peer.send({ type: 'a2ui.dismiss' });
  assert.deepEqual(await surface.next('a2ui.dismiss'), dismissal);
  assert.deepEqual(await peer.next('a2ui.dismiss'), dismissal);
  live([create]);
  finish({ version: 1, text: 'Done after dismissal', a2ui: [create] });
  assert.equal((await surface.next('agent.result')).status, 'succeeded');

  requestCard();
  await surface.next('agent.result');
  finish({ version: 1, text: 'JSON', a2ui: [create] });
  await surface.next('a2ui.upsert');
  await peer.next('a2ui.upsert');
  await surface.next('agent.result');
  t.mock.timers.tick(59_999);
  peer.send({ type: 'state.resync' });
  await peer.next('state.snapshot');
  t.mock.timers.tick(1);
  assert.deepEqual(await surface.next('a2ui.dismiss'), dismissal);
  assert.deepEqual(await peer.next('a2ui.dismiss'), dismissal);
  const reconnected = await open('desk-main');
  reconnected.send({ type: 'state.resync' });
  await reconnected.next('state.snapshot');
});

test('subscribes to surface events, filters legacy channels, and resumes after 404 and disconnect',
  { timeout: 8000 }, async t => {
    const createdAt = Date.now();
    const notice = { id: 'weather', urgency: 'normal', title: 'Weather', text: 'Rain this afternoon.',
      speechText: 'Rain this afternoon.', quietDowngraded: false, createdAt,
      audio: { mime: 'audio/wav', data: 'AA==' } };
    let connections = 0;
    let closed!: () => void;
    const eventStreamClosed = new Promise<void>(resolve => { closed = resolve; });
    const agent = await startAgentFixture(t, (req, res) => {
      assert.equal(req.url, '/v1/events/stream?channel=surface');
      assert.equal(req.method, 'GET');
      assert.equal(req.headers.accept, 'text/event-stream');
      switch (++connections) {
        case 1:
          assert.equal(req.headers['last-event-id'], undefined);
          res.writeHead(404).end();
          break;
        case 2:
          assert.equal(req.headers['last-event-id'], undefined);
          res.writeHead(200, streamHeaders);
          res.end(frame('proactive', { ...notice, seq: 9, title: 'Desk only', channels: ['desk'] })
            + frame('proactive', { ...notice, seq: 10, urgency: 'invalid' })
            + 'id: 11\n' + frame('proactive', { ...notice, seq: 11 }));
          break;
        case 3:
          assert.equal(req.headers['last-event-id'], '11');
          res.once('close', closed);
          res.writeHead(200, streamHeaders);
          res.write(frame('proactive', { ...notice, seq: 12, id: 'next-weather', channels: [], audioRef: '/v1/events/12/audio' }));
          break;
        default:
          assert.fail('Unexpected events reconnect');
      }
    });
    const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, speaker: true });
    const { connect } = await startRuntime(t, runtime);
    const target = await connect('alert-surface');
    const other = await connect('absent-surface');
    for (const surface of [target, other]) {
      await surface.next('surface.welcome');
      await surface.next('state.snapshot');
    }
    other.send({ type: 'surface.presence', state: 'absent' });
    await other.next('surface.presence');
    assert.equal((await target.next('attention.pill')).label, notice.title);
    assert.deepEqual(await target.next('agent.notification'), { type: 'agent.notification', id: 'weather',
      title: notice.title, text: notice.text, createdAt, urgency: notice.urgency, audio: notice.audio });
    await target.next('attention.pill');
    const nextNotice = await target.next('agent.notification');
    assert.equal(nextNotice.id, 'next-weather');
    assert.deepEqual(nextNotice.audio, notice.audio);
    other.send({ type: 'state.resync' });
    await other.next('state.snapshot');
    runtime.close();
    await eventStreamClosed;
    assert.equal(connections, 3);
  });

test('shows the pill while fetching referenced audio, falls back to text, and aborts audio on close',
  { timeout: 8000 }, async t => {
    let openStream!: (response: ServerResponse) => void;
    let requestAudio!: (response: ServerResponse) => void;
    let requestPending!: (response: ServerResponse) => void;
    const stream = new Promise<ServerResponse>(resolve => { openStream = resolve; });
    const audioResponse = new Promise<ServerResponse>(resolve => { requestAudio = resolve; });
    const pendingRequested = new Promise<ServerResponse>(resolve => { requestPending = resolve; });
    const audio = { mime: 'audio/wav', data: 'AA==' };
    const agent = await startAgentFixture(t, (req, res) => {
      switch (req.url) {
        case '/v1/events/stream?channel=surface':
          res.writeHead(200, streamHeaders).flushHeaders();
          openStream(res);
          break;
        case '/v1/events/1/audio':
          requestAudio(res);
          break;
        case '/v1/events/2/audio':
          res.writeHead(503).end();
          break;
        case '/v1/events/3/audio':
          requestPending(res);
          break;
        default:
          assert.fail('Unexpected Agent request ' + req.url);
      }
    });
    const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, speaker: true });
    const { connect } = await startRuntime(t, runtime);
    const surface = await connect('audio-surface');
    await surface.next('surface.welcome');
    await surface.next('state.snapshot');
    const events = await stream;
    const createdAt = Date.now();
    function emit(seq: number, text: string) {
      events.write(frame('proactive', { seq, id: String(seq), text, urgency: 'normal', channels: ['desk', 'surface'],
        quietDowngraded: false, createdAt, audioRef: `/v1/events/${seq}/audio` }));
    }

    emit(1, 'Audio available.');
    assert.equal((await surface.next('attention.pill')).label, 'Audio available.');
    const response = await audioResponse;
    assert.deepEqual(surface.inbox, []);
    response.end(JSON.stringify(audio));
    assert.deepEqual(await surface.next('agent.notification'), { type: 'agent.notification', id: '1',
      text: 'Audio available.', urgency: 'normal', createdAt, audio });

    emit(2, 'Audio unavailable.');
    assert.equal((await surface.next('attention.pill')).label, 'Audio unavailable.');
    assert.deepEqual(await surface.next('agent.notification'), { type: 'agent.notification', id: '2',
      text: 'Audio unavailable.', urgency: 'normal', createdAt });

    emit(3, 'Audio pending.');
    await surface.next('attention.pill');
    const audioClosed = once(await pendingRequested, 'close');
    runtime.close();
    await audioClosed;
    assert.deepEqual(surface.inbox, []);
  });

test('skips proactive audio with speaker disabled or no present surface', async t => {
  for (const speaker of [false, true]) {
    await t.test(speaker ? 'absent surface' : 'speaker disabled', async t => {
      let emit!: (event: ProactiveEvent) => void;
      const agent: Agent = async () => ({ version: 1, text: '' });
      agent.subscribeEvents = async onEvent => { emit = onEvent; };
      const fetchProactiveAudio = t.mock.fn(async () => ({ mime: 'audio/wav' as const, data: 'AA==' }));
      agent.fetchProactiveAudio = fetchProactiveAudio;
      const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, speaker });
      const { connect } = await startRuntime(t, runtime);
      const surface = await connect('silent-surface');
      await surface.next('surface.welcome');
      await surface.next('state.snapshot');
      if (speaker) {
        surface.send({ type: 'surface.presence', state: 'absent' });
        await surface.next('surface.presence');
      }
      const createdAt = Date.now();
      emit({ seq: 1, id: 'notice', urgency: 'normal', text: 'Quiet alert.', createdAt,
        quietDowngraded: false, channels: ['surface'], audioRef: '/v1/events/1/audio' });
      if (!speaker) {
        assert.equal((await surface.next('attention.pill')).label, 'Quiet alert.');
        assert.deepEqual(await surface.next('agent.notification'), { type: 'agent.notification', id: 'notice',
          text: 'Quiet alert.', urgency: 'normal', createdAt });
      }
      surface.send({ type: 'state.resync' });
      await surface.next('state.snapshot');
      assert.equal(fetchProactiveAudio.mock.callCount(), 0);
    });
  }
});

  test('hands-free wake state and server-initiated voice utterances stream to the active surface', async t => {
    const seen: Record<string, unknown>[] = [];
    const agent = await startAgentFixture(t, async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      seen.push(body);
      res.writeHead(200, streamHeaders);
      res.end(frame('text_delta', { delta: '客厅温度24度。' })
        + frame('audio_chunk', { seq: 0, mime: 'audio/wav', data: 'AA==' })
        + frame('done', { version: 1, text: '客厅温度24度。' }));
    }, { HOMEVIEW_AGENT_EVENTS: '0', HOMEVIEW_VOICE_VIA_AGENT: '1' });
    const runtime = createRuntime(await loadScenes('examples/scenes'), { agent, voice: true, speaker: true });
    const { connect } = await startRuntime(t, runtime);
    const surface = await connect('desk-main');
    await surface.next('surface.welcome');
    await surface.next('state.snapshot');

    assert.equal(runtime.notifyVoiceState('listening', { keyword: '哈基米', partial: '客厅现在' }), true);
    assert.deepEqual(await surface.next('voice.state'), { type: 'voice.state', state: 'listening', keyword: '哈基米', partial: '客厅现在' });
    assert.equal(runtime.notifyVoiceState('transcribing'), true);
    assert.deepEqual(await surface.next('voice.state'), { type: 'voice.state', state: 'transcribing' });
    assert.equal(runtime.submitVoiceUtterance('。').ok, false);
    assert.equal(runtime.submitVoiceUtterance('  ！？ ').ok, false);

    const events: { type: string; requestId?: string; active?: boolean }[] = [];
    let resolveFollowup!: () => void;
    const followupFired = new Promise<void>(resolve => { resolveFollowup = resolve; });
    runtime.subscribeVoiceEvents(event => {
      events.push(event);
      if (event.type === 'followup') resolveFollowup();
    });

    const submitted = runtime.submitVoiceUtterance('客厅现在几度');
    assert.equal(submitted.ok, true);
    const idleState = await surface.next('voice.state');
    assert.equal(idleState.state, 'idle');
    assert.equal(idleState.transcript, '客厅现在几度');
    assert.equal(idleState.requestId, submitted.requestId);
    assert.equal((await surface.next('agent.result')).status, 'thinking');
    assert.equal((await surface.next('agent.delta')).delta, '客厅温度24度。');
    assert.equal((await surface.next('agent.audio')).seq, 0);
    const done = await surface.next('agent.result');
    assert.equal(done.status, 'succeeded');
    assert.equal(done.text, '客厅温度24度。');
    assert.equal(seen[0]?.inputMode, 'speech');
    assert.deepEqual(seen[0]?.replyModes, ['text', 'speech']);
    surface.send({ type: 'voice.playback', active: true, requestId: submitted.requestId });
    surface.send({ type: 'voice.playback', active: false, requestId: submitted.requestId });
    await followupFired;
    assert.equal(events.some(e => e.type === 'followup' && e.requestId === submitted.requestId), true);
  });
