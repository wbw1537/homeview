import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage, ServerMessage, Presence, SceneRecord, Reading } from '@homeview/protocol';
import { clientMessage } from '@homeview/protocol';
import { z } from 'zod';
import type { loadScenes } from './scene-registry';
import { StateBus } from './state';
import { configuredPoll } from './adapters/http';
import type { navidrome } from './adapters/navidrome';
import type { homeAssistant } from './adapters/homeassistant';
import { airAttention, manualHoldMs, mediaSelection } from './attention';
import type { Agent, ProactiveEvent } from './agent';
import type { loadArtifacts } from './artifacts';
import { parseReadOnlyScene } from './live-xml';

type Scenes = Awaited<ReturnType<typeof loadScenes>>;
type Turn = { requestId: string; controller: AbortController; socket?: WebSocket; sessionId: string };
type Surface = { id: string; activeSceneId: string; presence: Presence; temporary: SceneRecord | null;
  turn?: Turn; superseded: Set<Turn>;
  preview?: { xml: string; requestId: string };
  manualUntil: number; mediaSelected: boolean; lastPresenceAt: number;
  expiry?: ReturnType<typeof setTimeout>; sockets: Set<WebSocket> };
type CommandEvent = { surfaceId: string; requestId: string; command: string;
  status: 'succeeded' | 'failed'; at: number };

const fanPayload = z.strictObject({ value: z.number().int().min(0).max(100).multipleOf(5) });
const emptyPayload = z.strictObject({}).optional();
const temporaryTtl = 12_000;

type Integrations = {
  music?: ReturnType<typeof navidrome>;
  home?: ReturnType<typeof homeAssistant>;
  agent?: Agent;
  artifacts?: Awaited<ReturnType<typeof loadArtifacts>>;
  voice?: boolean;
  speaker?: boolean;
};

export function createRuntime(scenes: Scenes, integrations: Integrations = {}) {
  const airSource = integrations.home ? 'homeassistant' : 'mock';
  const bus = new StateBus(airSource);
  const checkAirAttention = airAttention();
  let musicFresh = false;
  const stop: (() => void)[] = [];
  const artifacts = integrations.artifacts;
  const reserved = new Set([...scenes.pinned.map(scene => scene.ast.id), scenes.windowScene.ast.id]);
  let catalog = [...scenes.pinned, ...(artifacts?.list() ?? [])];
  const surfaces = new Map<string, Surface>();
  const commandEvents = new Map<string, CommandEvent & { error?: string }>();
  const voiceListeners = new Set<(event: { type: 'followup' | 'playback'; requestId?: string; active?: boolean }) => void>();
  const voiceTurns = new Map<string, { finished: boolean; playing: boolean; sawAudio: boolean; fallback?: ReturnType<typeof setTimeout> }>();
  function emitVoiceEvent(event: { type: 'followup' | 'playback'; requestId?: string; active?: boolean }) {
    for (const listener of voiceListeners) {
      try { listener(event); } catch {}
    }
  }
  function triggerFollowup(requestId: string) {
    const entry = voiceTurns.get(requestId);
    if (!entry) return;
    clearTimeout(entry.fallback);
    voiceTurns.delete(requestId);
    emitVoiceEvent({ type: 'followup', requestId });
  }
  const wss = new WebSocketServer({ noServer: true, maxPayload: 12_288, perMessageDeflate: false });
  const token = randomUUID();
  const alive = new WeakSet<WebSocket>();

  function send(ws: WebSocket, message: ServerMessage) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > 1_048_576) {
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
  function broadcastSnapshot() {
    for (const surface of surfaces.values()) {
      for (const socket of surface.sockets) snapshot(socket);
    }
  }
  function showTemporary(group: Surface, record: SceneRecord) {
    if (record.lifecycle.mode !== 'temporary') return;
    clearTimeout(group.expiry);
    group.preview = undefined;
    group.temporary = record;
    broadcast(group, { type: 'scene.upsert', scene: record });
    group.expiry = setTimeout(() => dismiss(group), Math.max(0, record.lifecycle.expiresAt - Date.now()));
  }
  function windowNote(id: string, group: Surface) {
    showTemporary(group, { ...scenes.windowScene, source: 'fixture', revision: 1, targets: [id],
      lifecycle: { mode: 'temporary', expiresAt: Date.now() + temporaryTtl, dismissible: true } });
  }
  function surfaceForAlert() {
    return [...surfaces.values()].filter(surface => surface.sockets.size && surface.presence !== 'absent')
      .sort((a, b) => b.lastPresenceAt - a.lastPresenceAt)[0];
  }
  function surfaceForVoice() {
    return surfaceForAlert()
      ?? [...surfaces.values()].filter(surface => surface.sockets.size)
        .sort((a, b) => b.lastPresenceAt - a.lastPresenceAt)[0];
  }
  function showAgentScene(group: Surface, scene: { xml: string; ttlSeconds?: number }, preview = false) {
    const { ast, bindings } = parseReadOnlyScene(scene.xml);
    if (reserved.has(ast.id) || ast.mode !== (preview ? 'pinned' : 'temporary')
      || (!preview && catalog.some(record => record.ast.id === ast.id))) {
      return;
    }
    const expiresAt = Date.now() + (preview ? 120_000 : (scene.ttlSeconds ?? 12) * 1000);
    const record: SceneRecord = { ast: { ...ast, mode: 'temporary' }, bindings, revision: 1, source: 'agent',
      targets: [group.id], lifecycle: { mode: 'temporary', expiresAt, dismissible: true } };
    showTemporary(group, record);
    return record;
  }
  function deliverProactive(event: ProactiveEvent) {
    const group = surfaceForAlert();
    if (!group) return;
    if (event.scene) {
      try { showAgentScene(group, event.scene); } catch { /* Text delivery is independent of scene validation. */ }
    }
    const { id, urgency, title, text, audio, createdAt } = event;
    const label = (title || text).slice(0, 90);
    if (label) broadcast(group, { type: 'attention.pill', label, expiresAt: Date.now() + 15_000 });
    broadcast(group, { type: 'agent.notification', id, urgency, title, text, createdAt,
      ...(integrations.speaker && group.presence !== 'absent' && { audio }) });
  }
  function updateMusic() {
    for (const group of surfaces.values()) {
      if (group.presence === 'absent') continue;
      const next = mediaSelection(group, musicFresh, Date.now());
      if (next && activate(group, next)) group.mediaSelected = next === 'music';
    }
  }
  function inspectAir(values: Record<string, Reading>) {
    const now = Date.now();
    const co2 = values['air.co2'];
    const group = surfaceForAlert();
    if (!checkAirAttention(typeof co2?.value === 'number' && (co2.expiresAt ?? 0) > now ? co2.value : undefined, now)) return;
    if (!group) return;
    if (group.manualUntil > now || group.temporary) {
      broadcast(group, { type: 'attention.pill', label: 'CO₂ is elevated', expiresAt: now + temporaryTtl });
    } else windowNote(group.id, group);
  }
  function dismiss(group: Surface) {
    if (!group.temporary) return;
    const sceneId = group.temporary.ast.id;
    group.temporary = null;
    group.preview = undefined;
    clearTimeout(group.expiry);
    group.expiry = undefined;
    broadcast(group, { type: 'scene.dismiss', sceneId });
  }
  function activate(group: Surface, sceneId: string) {
    if (!catalog.some(scene => scene.ast.id === sceneId)) return false;
    if (group.activeSceneId !== sceneId) {
      group.activeSceneId = sceneId;
      broadcast(group, { type: 'scene.activate', sceneId });
    }
    return true;
  }
  function updateCatalog(target?: Surface, selected?: string) {
    catalog = [...scenes.pinned, ...(artifacts?.list() ?? [])];
    if (target && selected && catalog.some(record => record.ast.id === selected)) {
      target.activeSceneId = selected;
      target.manualUntil = Date.now() + manualHoldMs;
      target.mediaSelected = false;
    }
    for (const group of surfaces.values()) {
      if (!catalog.some(record => record.ast.id === group.activeSceneId)) group.activeSceneId = 'clock';
      broadcast(group, { type: 'scene.catalog', scenes: catalog, activeSceneId: group.activeSceneId });
    }
  }

  function abortTurns(group: Surface) {
    group.turn?.controller.abort();
    for (const turn of group.superseded) turn.controller.abort();
    group.superseded.clear();
  }

  async function askAgent(ws: WebSocket | undefined, sessionId: string, group: Surface,
    message: Extract<ClientMessage, { type: 'agent.input' }>) {
    const { requestId, text, request, inputMode = 'text', interrupt } = message;
    const agent = integrations.agent;
    const deliver = (payload: ServerMessage) => { if (ws) send(ws, payload); else broadcast(group, payload); };
    const result = (status: 'thinking' | 'failed' | 'cancelled', text?: string) =>
      deliver({ type: 'agent.result', requestId, status, text });
    if (!agent || (request === 'preview' && !artifacts)) return result('failed', 'Agent capability is unavailable.');
    const previous = group.turn;
    if (previous?.requestId === requestId) return;
    if (previous && !interrupt) return result('failed', 'An Agent request is already running on this Surface.');
    const controller = new AbortController();
    const turn = { requestId, controller, socket: ws, sessionId };
    group.turn = turn;
    if (previous) {
      const cancelMsg: ServerMessage = { type: 'agent.result', requestId: previous.requestId, status: 'cancelled',
        text: 'Agent request interrupted.' };
      if (previous.socket) send(previous.socket, cancelMsg);
      else broadcast(group, cancelMsg);
      // The Agent needs the original HTTP stream alive to steer the same conversation.
      if (previous.sessionId === sessionId) group.superseded.add(previous);
      else previous.controller.abort();
    }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(95_000)]);
    const current = () => group.turn === turn && !signal.aborted;
    const forward = (message: ServerMessage) => { if (current()) deliver(message); };
    const preview = request === 'preview';
    let shown: { xml: string; record: SceneRecord } | undefined;
    function applyScene(scene: { xml: string; ttlSeconds?: number }) {
      if (shown?.xml === scene.xml) return true;
      const record = showAgentScene(group, scene, preview);
      if (!record) return false;
      shown = { xml: scene.xml, record };
      return true;
    }
    result('thinking');
    try {
      const state = Object.fromEntries(Object.entries(bus.values).filter(([key]) => key !== 'media.cover'));
      const replyModes: ('text' | 'speech')[] = ['text'];
      if (integrations.speaker) replyModes.push('speech');
      const output = await agent({ sessionId, text, request, state,
        originSurfaceId: group.id, inputMode, replyModes, ...(interrupt && { interrupt }) }, signal, {
        onStatus: status => forward({ type: 'agent.status', requestId, ...status }),
        onDelta: delta => forward({ type: 'agent.delta', requestId, delta }),
        onAudio: audio => {
          const vt = voiceTurns.get(requestId);
          if (vt) vt.sawAudio = true;
          if (integrations.speaker) forward({ type: 'agent.audio', requestId, ...audio });
        },
        onScene: scene => {
          if (!current()) return;
          try { applyScene(scene); } catch { /* A later scene or the final result can still be valid. */ }
        },
      });
      if (group.turn !== turn) return;
      signal.throwIfAborted();
      if (output.scene) {
        if (!applyScene(output.scene)) return result('failed', 'Agent scene violates the requested scope.');
        if (preview && group.temporary === shown?.record) {
          group.preview = { xml: output.scene.xml, requestId };
        }
      }
      deliver({ type: 'agent.result', requestId, status: 'succeeded', text: output.text, speech: output.speech,
        preview: preview && Boolean(output.scene) && group.preview?.requestId === requestId });
      const vt = voiceTurns.get(requestId);
      if (vt) {
        vt.finished = true;
        if (!integrations.speaker || (!vt.playing && !vt.sawAudio)) {
          vt.fallback = setTimeout(() => triggerFollowup(requestId), 350);
        } else if (!vt.playing) {
          vt.fallback = setTimeout(() => triggerFollowup(requestId), 1500);
        }
      }
    } catch {
      const vt = voiceTurns.get(requestId);
      if (vt) { clearTimeout(vt.fallback); voiceTurns.delete(requestId); }
      if (group.turn !== turn) return;
      if (controller.signal.aborted) result('cancelled', 'Agent request cancelled.');
      else result('failed', 'Agent unavailable or returned invalid scene XML.');
    } finally {
      group.superseded.delete(turn);
      if (group.turn === turn) {
        group.turn = undefined;
        abortTurns(group);
      }
    }
  }

  async function saveArtifact(ws: WebSocket, group: Surface, requestId: string) {
    const candidate = group.preview;
    const reply = (ok: boolean, text: string) => send(ws, { type: 'artifact.result', requestId, ok, text });
    if (!artifacts || !candidate || candidate.requestId !== requestId) return reply(false, 'Preview expired.');
    const shown = group.temporary;
    group.preview = undefined;
    try {
      await artifacts.save(candidate.xml);
      updateCatalog(group, parseReadOnlyScene(candidate.xml).ast.id);
      if (group.temporary === shown) dismiss(group);
      reply(true, 'Scene saved and pinned.');
    } catch {
      if (group.temporary === shown) group.preview = candidate;
      reply(false, 'Scene could not be saved.');
    }
  }

  function accept(ws: WebSocket, browserSession?: string) {
    let id: string | undefined;
    let surfaceKey: string | undefined;
    let group: Surface | undefined;
    const helloDeadline = setTimeout(() => ws.close(1008, 'hello required'), 4000);
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearTimeout(helloDeadline);
      group?.sockets.delete(ws);
      if (group?.turn?.socket === ws) abortTurns(group);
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
        surfaceKey = browserSession ? browserSession + '/' + id : id;
        group = surfaces.get(surfaceKey);
        if (!group) {
          if (surfaces.size >= 32) {
            // Reclaim an idle preview before refusing a new Surface.
            const idle = [...surfaces].find(([, surface]) => !surface.sockets.size && !surface.temporary);
            if (!idle) return ws.close(1013, 'surface capacity');
            surfaces.delete(idle[0]);
          }
          group = { id, activeSceneId: scenes.pinned[0]!.ast.id, presence: 'ambient', temporary: null, sockets: new Set(),
            superseded: new Set(),
            manualUntil: 0, mediaSelected: false, lastPresenceAt: Date.now() };
          if (musicFresh && scenes.pinned.some(scene => scene.ast.id === 'music')) {
            group.activeSceneId = 'music';
            group.mediaSelected = true;
          }
          surfaces.set(surfaceKey, group);
        }
        clearTimeout(helloDeadline);
        group.sockets.add(ws);
        send(ws, { type: 'surface.welcome', surfaceId: id, scenes: catalog,
          agent: Boolean(integrations.agent), artifacts: Boolean(artifacts), voice: Boolean(integrations.voice),
          airSource, activeSceneId: group.activeSceneId, stateSeq: bus.seq, presence: group.presence, temporary: group.temporary });
        snapshot(ws);
        return;
      }
      if (!group || !id || !surfaceKey) return ws.close(1008, 'hello required');
      switch (message.type) {
        case 'state.resync':
          snapshot(ws);
          break;
        case 'surface.presence':
          group.presence = message.state;
          group.lastPresenceAt = Date.now();
          broadcast(group, { type: 'surface.presence', state: group.presence });
          break;
        case 'surface.gesture': {
          if (message.action === 'dismiss') {
            dismiss(group);
            break;
          }
          const index = catalog.findIndex(scene => scene.ast.id === group!.activeSceneId);
          const next = (index + (message.action === 'next' ? 1 : -1) + catalog.length) % catalog.length;
          group.manualUntil = Date.now() + manualHoldMs;
          group.mediaSelected = false;
          activate(group, catalog[next]!.ast.id);
          break;
        }
        case 'scene.select':
          if (activate(group, message.sceneId)) {
            group.manualUntil = Date.now() + manualHoldMs;
            group.mediaSelected = false;
          }
          break;
        case 'debug.fixture':
          if (airSource === 'mock') {
            bus.load(message.fixture);
            broadcastSnapshot();
          }
          break;
        case 'debug.event':
          windowNote(id, group);
          break;
        case 'debug.gap':
          send(ws, { type: 'state.patch', seq: bus.seq + 2, values: {} });
          break;
        case 'agent.input':
          void askAgent(ws, browserSession ?? id, group, message);
          break;
        case 'agent.cancel':
          if (group.turn && group.turn.requestId === message.requestId && (!group.turn.socket || group.turn.socket === ws)) {
            abortTurns(group);
          }
          break;
        case 'artifact.save':
          void saveArtifact(ws, group, message.requestId);
          break;
        case 'artifact.rollback':
          if (artifacts && group.activeSceneId === message.sceneId) {
            const { requestId, sceneId } = message;
            void artifacts.rollback(sceneId).then(() => {
              updateCatalog();
              send(ws, { type: 'artifact.result', requestId, ok: true, text: 'Scene rolled back.' });
            }, () => send(ws, { type: 'artifact.result', requestId, ok: false, text: 'Scene could not be rolled back.' }));
          }
          break;
        case 'voice.playback': {
          const { active, requestId } = message;
          emitVoiceEvent({ type: 'playback', active, requestId });
          if (requestId) {
            const vt = voiceTurns.get(requestId);
            if (vt) {
              vt.playing = active;
              clearTimeout(vt.fallback);
              if (!active && vt.finished) {
                vt.fallback = setTimeout(() => triggerFollowup(requestId), 180);
              }
            }
          }
          break;
        }
        case 'command.invoke': {
          const { requestId, command, payload } = message;
          const key = surfaceKey + '/' + requestId;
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

  if (integrations.agent?.subscribeEvents) {
    const controller = new AbortController();
    stop.push(() => controller.abort());
    void integrations.agent.subscribeEvents(deliverProactive, controller.signal).catch(() => {});
  }
  if (integrations.music) {
    const music = integrations.music;
    stop.push(configuredPoll(async signal => {
      try {
        const result = await music.poll(signal);
        if (signal.aborted) return;
        musicFresh = result.fresh;
        bus.replace('media', result.values);
      } catch {
        bus.disconnected('media', 'navidrome');
        musicFresh = false;
      }
      broadcastSnapshot();
      updateMusic();
    }, 15_000));
  }
  if (integrations.home) {
    const home = integrations.home;
    stop.push(configuredPoll(async signal => {
      try {
        const values = await home.poll(signal);
        if (signal.aborted) return;
        bus.replace('air', values);
        broadcastSnapshot();
        inspectAir(values);
      } catch {
        bus.disconnected('air', 'homeassistant');
        broadcastSnapshot();
      }
    }, 15_000));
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
      return request.headers.origin === origin
        && request.headers.cookie?.split(';').some(cookie => cookie.trim() === 'homeview_session=' + token);
    },
    upgrade(request: IncomingMessage, socket: Parameters<typeof wss.handleUpgrade>[1], head: Buffer, browserSession?: string) {
      wss.handleUpgrade(request, socket, head, ws => accept(ws, browserSession));
    },
    recentCommands: () => [...commandEvents.values()],
    notifyVoiceState(state: 'idle' | 'listening' | 'transcribing',
      options: { keyword?: string; partial?: string; transcript?: string; requestId?: string; interrupt?: boolean } = {}) {
      const group = surfaceForVoice();
      if (!group) return false;
      if (options.interrupt || state === 'listening') {
        for (const [oldId, oldEntry] of voiceTurns) {
          clearTimeout(oldEntry.fallback);
          voiceTurns.delete(oldId);
        }
      }
      if (options.interrupt && group.turn) {
        abortTurns(group);
      }
      broadcast(group, {
        type: 'voice.state',
        state,
        ...(options.keyword && { keyword: options.keyword.slice(0, 80) }),
        ...(options.partial && { partial: options.partial.slice(0, 2000) }),
        ...(options.transcript && { transcript: options.transcript.slice(0, 2000) }),
        ...(options.requestId && { requestId: options.requestId }),
      });
      return true;
    },
    submitVoiceUtterance(text: string) {
      const trimmed = text.trim().slice(0, 2000);
      const meaningful = trimmed.replace(/[\p{P}\p{S}\s]+/gu, '');
      if (!trimmed || !meaningful) return { ok: false as const, error: 'Empty transcript' };
      const group = surfaceForVoice();
      if (!group) return { ok: false as const, error: 'No connected surface' };
      if (!integrations.agent) return { ok: false as const, error: 'Agent capability is unavailable' };
      const requestId = randomUUID();
      for (const [oldId, oldEntry] of voiceTurns) {
        clearTimeout(oldEntry.fallback);
        voiceTurns.delete(oldId);
      }
      voiceTurns.set(requestId, { finished: false, playing: false, sawAudio: false });
      broadcast(group, { type: 'voice.state', state: 'idle', transcript: trimmed, requestId });
      void askAgent(undefined, group.id, group, {
        type: 'agent.input',
        requestId,
        text: trimmed,
        request: 'temporary',
        inputMode: 'speech',
        ...(group.turn && { interrupt: true }),
      });
      return { ok: true as const, requestId, surfaceId: group.id };
    },
    subscribeVoiceEvents(listener: (event: { type: 'followup' | 'playback'; requestId?: string; active?: boolean }) => void) {
      voiceListeners.add(listener);
      return () => { voiceListeners.delete(listener); };
    },
    close() {
      for (const entry of voiceTurns.values()) clearTimeout(entry.fallback);
      voiceTurns.clear();
      voiceListeners.clear();
      stop.forEach(close => close());
      clearInterval(heartbeat);
      for (const surface of surfaces.values()) {
        clearTimeout(surface.expiry);
        abortTurns(surface);
      }
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
