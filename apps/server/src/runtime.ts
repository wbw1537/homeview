import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ServerMessage, Presence, SceneRecord } from '@homeview/protocol';
import { clientMessage } from '@homeview/protocol';
import { z } from 'zod';
import type { loadScenes } from './scene-registry';
import { MockStateBus } from './state';

type Scenes = Awaited<ReturnType<typeof loadScenes>>;
type Surface = { activeSceneId: string; presence: Presence; temporary: SceneRecord | null;
  expiry?: ReturnType<typeof setTimeout>; sockets: Set<WebSocket> };
type CommandEvent = { surfaceId: string; requestId: string; command: string;
  status: 'succeeded' | 'failed'; at: number };

const fanPayload = z.strictObject({ value: z.number().int().min(0).max(100).multipleOf(5) });
const emptyPayload = z.strictObject({}).optional();
const temporaryTtl = 12_000;

export function createRuntime(scenes: Scenes) {
  const bus = new MockStateBus();
  const surfaces = new Map<string, Surface>();
  const commandEvents = new Map<string, CommandEvent & { error?: string }>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const token = randomUUID();
  const alive = new WeakSet<WebSocket>();

  function send(ws: WebSocket, message: ServerMessage) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 131_072) {
      ws.terminate();
      return;
    }
    ws.send(JSON.stringify(message));
  }
  function broadcast(group: Surface, message: ServerMessage) {
    for (const ws of group.sockets) send(ws, message);
  }
  function snapshot(ws: WebSocket) {
    send(ws, { type: 'state.snapshot', seq: bus.seq, values: bus.values, fixture: bus.fixture });
  }
  function dismiss(group: Surface) {
    if (!group.temporary) return;
    const sceneId = group.temporary.ast.id;
    group.temporary = null;
    clearTimeout(group.expiry);
    group.expiry = undefined;
    broadcast(group, { type: 'scene.dismiss', sceneId });
  }
  function activate(group: Surface, sceneId: string) {
    if (!scenes.pinned.some(scene => scene.ast.id === sceneId)) return;
    group.activeSceneId = sceneId;
    broadcast(group, { type: 'scene.activate', sceneId });
  }

  function accept(ws: WebSocket) {
    let id: string | undefined;
    let group: Surface | undefined;
    const helloDeadline = setTimeout(() => ws.close(1008, 'hello required'), 4000);
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearTimeout(helloDeadline);
      group?.sockets.delete(ws);
    });
    ws.on('message', (data, binary) => {
      let raw: unknown;
      try {
        if (binary) throw new Error('Text required');
        raw = JSON.parse(data.toString());
      } catch {
        ws.close(1007, 'invalid JSON');
        return;
      }
      const valid = clientMessage.safeParse(raw);
      if (!valid.success) {
        ws.close(1008, 'invalid message');
        return;
      }
      const message = valid.data;
      if (message.type === 'surface.hello') {
        if (group) return ws.close(1008, 'duplicate hello');
        id = message.surfaceId;
        group = surfaces.get(id);
        if (!group) {
          if (surfaces.size >= 32) {
            // Reclaim an idle preview before refusing a new Surface.
            const idle = [...surfaces].find(([, surface]) => !surface.sockets.size && !surface.temporary);
            if (!idle) return ws.close(1013, 'surface capacity');
            surfaces.delete(idle[0]);
          }
          group = { activeSceneId: scenes.pinned[0]!.ast.id, presence: 'ambient', temporary: null, sockets: new Set() };
          surfaces.set(id, group);
        }
        clearTimeout(helloDeadline);
        group.sockets.add(ws);
        send(ws, { type: 'surface.welcome', surfaceId: id, scenes: scenes.pinned,
          activeSceneId: group.activeSceneId, stateSeq: bus.seq, presence: group.presence, temporary: group.temporary });
        snapshot(ws);
        return;
      }
      if (!group || !id) return ws.close(1008, 'hello required');
      switch (message.type) {
        case 'state.resync':
          snapshot(ws);
          break;
        case 'surface.presence':
          group.presence = message.state;
          broadcast(group, { type: 'surface.presence', state: group.presence });
          break;
        case 'surface.gesture': {
          if (message.action === 'dismiss') {
            dismiss(group);
            break;
          }
          const index = scenes.pinned.findIndex(scene => scene.ast.id === group!.activeSceneId);
          const next = (index + (message.action === 'next' ? 1 : -1) + scenes.pinned.length) % scenes.pinned.length;
          activate(group, scenes.pinned[next]!.ast.id);
          break;
        }
        case 'scene.select':
          activate(group, message.sceneId);
          break;
        case 'debug.fixture':
          bus.load(message.fixture);
          for (const surface of surfaces.values()) {
            for (const socket of surface.sockets) snapshot(socket);
          }
          break;
        case 'debug.event': {
          clearTimeout(group.expiry);
          group.temporary = { ...scenes.windowScene, source: 'fixture', revision: 1, targets: [id],
            lifecycle: { mode: 'temporary', expiresAt: Date.now() + temporaryTtl, dismissible: true } };
          broadcast(group, { type: 'scene.upsert', scene: group.temporary });
          const target = group;
          group.expiry = setTimeout(() => dismiss(target), temporaryTtl);
          break;
        }
        case 'debug.gap':
          send(ws, { type: 'state.patch', seq: bus.seq + 2, values: {} });
          break;
        case 'command.invoke': {
          const { requestId, command, payload } = message;
          const key = id + '/' + requestId;
          const previous = commandEvents.get(key);
          if (previous) {
            send(ws, { type: 'command.result', requestId, status: previous.status, error: previous.error });
            break;
          }
          const parsed = command === 'cmd:air.set_fan_speed' ? fanPayload.safeParse(payload) : emptyPayload.safeParse(payload);
          const error = parsed.success ? undefined : 'Invalid mock fan command payload';
          if (parsed.success) {
            send(ws, { type: 'command.result', requestId, status: 'accepted' });
            const patch = bus.setFan(parsed.data?.value ?? 25);
            for (const surface of surfaces.values()) broadcast(surface, patch);
          }
          const status = error ? 'failed' : 'succeeded';
          commandEvents.set(key, { surfaceId: id, requestId, command, status, at: Date.now(), error });
          if (commandEvents.size > 128) commandEvents.delete(commandEvents.keys().next().value!);
          send(ws, { type: 'command.result', requestId, status, error });
          break;
        }
      }
    });
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!alive.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, 10_000);
  heartbeat.unref();

  return {
    sessionCookie: 'homeview_session=' + token,
    authorize(request: IncomingMessage, origin: string) {
      return request.url === '/ws/surface' && request.headers.origin === origin
        && request.headers.cookie?.split(';').some(cookie => cookie.trim() === 'homeview_session=' + token);
    },
    upgrade(request: IncomingMessage, socket: Parameters<typeof wss.handleUpgrade>[1], head: Buffer) {
      wss.handleUpgrade(request, socket, head, accept);
    },
    recentCommands: () => [...commandEvents.values()],
    close() {
      clearInterval(heartbeat);
      for (const surface of surfaces.values()) clearTimeout(surface.expiry);
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
