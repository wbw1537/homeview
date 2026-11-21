import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { serverMessage } from '@homeview/protocol';
import type { ClientMessage, ServerMessage } from '@homeview/protocol';
import { createRuntime } from '../apps/server/src/runtime';
import { loadScenes } from '../apps/server/src/scene-registry';

test('isolates surface scenes and delivers authenticated snapshot, sync, commands and targeted events', async t => {
  const runtime = createRuntime(await loadScenes('examples/scenes'));
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  server.on('upgrade', (req, socket, head) => {
    if (runtime.authorize(req, origin)) runtime.upgrade(req, socket, head);
    else socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  t.after(async () => { runtime.close(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const url = 'ws://127.0.0.1:' + addr.port + '/ws/surface';
  for (const headers of [{ origin }, { origin: 'http://example.org', cookie: runtime.sessionCookie }]) {
    const bad = new WebSocket(url, { headers });
    const [error] = await once(bad, 'error');
    assert.match(error.message, /403/);
  }
  async function connect(id: string) {
    const ws = new WebSocket(url, { headers: { origin, cookie: runtime.sessionCookie } });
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
});
