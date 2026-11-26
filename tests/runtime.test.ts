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
import { agentFromEnv } from '../apps/server/src/agent';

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
function agentScene(id: string, mode = 'temporary') {
  return { xml: `<Scene id="${id}" label="Agent card" mode="${mode}" tone="cyan" backdrop="ambient:study"><Text role="title">Agent card</Text></Scene>`,
    ttlSeconds: 30 };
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
  const openingScene = agentScene('opening_scene');
  const finalScene = agentScene('replacement_scene');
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
        + frame('scene', { xml: agentScene('interactive').xml.replace('<Text role="title">Agent card</Text>',
          '<Button label="Reset" onPress="cmd:air.reset_fan"/>') })
        + frame('scene', openingScene));
    } else {
      assert(!first.destroyed, 'The prior connection must remain open for steering');
      replacement = res;
      first.end(frame('text_delta', { delta: 'Stale' }) + frame('scene', agentScene('stale_scene'))
        + frame('done', { version: 1, text: 'Superseded', superseded: true }));
      res.write(frame('status', { phase: 'tool_start', tool: 'present_scene' }) + frame('scene', finalScene));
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
  assert.equal((await surface.next('scene.upsert')).scene.ast.id, 'opening_scene');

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
    { type: 'agent.status', requestId: interruptId, phase: 'tool_start', tool: 'present_scene' });
  assert.equal((await surface.next('scene.upsert')).scene.ast.id, 'replacement_scene');
  assert(replacement);
  replacement.end(frame('done', { version: 1, text: 'New answer', scene: finalScene }));
  assert.deepEqual(await surface.next('agent.result'),
    { type: 'agent.result', requestId: interruptId, status: 'succeeded', text: 'New answer', preview: false });
  assert.deepEqual(turns, [
    { text: 'First', interrupt: undefined, replyModes: ['text', 'speech'], inputMode: 'text' },
    { text: 'Replace', interrupt: true, replyModes: ['text', 'speech'], inputMode: 'speech' },
  ]);
});

test('resumes proactive events after 404 and disconnect, validates scenes and stops on runtime close',
  { timeout: 8000 }, async t => {
    const createdAt = Date.now();
    const notice = { id: 'weather', urgency: 'normal', title: 'Weather', text: 'Rain this afternoon.',
      speechText: 'Rain this afternoon.', quietDowngraded: false, createdAt,
      audio: { mime: 'audio/wav', data: 'AA==' } };
    let connections = 0;
    let closed!: () => void;
    const eventStreamClosed = new Promise<void>(resolve => { closed = resolve; });
    const agent = await startAgentFixture(t, (req, res) => {
      assert.equal(req.url, '/v1/events/stream');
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
          res.end(frame('proactive', { ...notice, seq: 10, extra: true })
            + 'id: 11\n' + frame('proactive', { ...notice, seq: 11, scene: agentScene('weather_card') }));
          break;
        case 3:
          assert.equal(req.headers['last-event-id'], '11');
          res.once('close', closed);
          res.writeHead(200, streamHeaders);
          res.write(frame('proactive', { ...notice, seq: 12, id: 'unsafe', scene: { xml: '<script>bad()</script>' } })
            + frame('proactive', { ...notice, seq: 13, id: 'reserved', scene: agentScene('clock') })
            + frame('proactive', { ...notice, seq: 14, id: 'pinned', scene: agentScene('agent_pin', 'pinned') }));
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
    assert.deepEqual((await target.next('scene.upsert')).scene.targets, ['alert-surface']);
    assert.equal((await target.next('attention.pill')).label, notice.title);
    assert.deepEqual(await target.next('agent.notification'), { type: 'agent.notification', id: 'weather',
      title: notice.title, text: notice.text, createdAt, urgency: notice.urgency, audio: notice.audio });
    for (const id of ['unsafe', 'reserved', 'pinned']) {
      await target.next('attention.pill');
      assert.equal((await target.next('agent.notification')).id, id);
    }
    other.send({ type: 'state.resync' });
    await other.next('state.snapshot');
    runtime.close();
    await eventStreamClosed;
    assert.equal(connections, 3);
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
