import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage, ServerMessage, Presence, SceneRecord, Reading } from '@homeview/protocol';
import { a2uiMessages, clientMessage } from '@homeview/protocol';
import { z } from 'zod';
import type { loadScenes } from './scene-registry';
import { StateBus } from './state';
import { configuredPoll } from './adapters/http';
import type { navidrome } from './adapters/navidrome';
import type { homeAssistant } from './adapters/homeassistant';
import { airAttention, manualHoldMs, mediaSelection } from './attention';
import type { Agent, ProactiveEvent } from './agent';
import type { loadArtifacts } from './artifacts';

type Scenes = Awaited<ReturnType<typeof loadScenes>>;
type Turn = { requestId: string; controller: AbortController; socket?: WebSocket; sessionId: string; overlayDismissed?: boolean };
type Overlay = Extract<ServerMessage, { type: 'a2ui.upsert' }>;
type Surface = { id: string; activeSceneId: string; presence: Presence; temporary: SceneRecord | null;
  turn?: Turn; superseded: Set<Turn>;
  overlay?: Overlay; overlayExpiry?: ReturnType<typeof setTimeout>;
  manualUntil: number; mediaSelected: boolean; lastPresenceAt: number;
  expiry?: ReturnType<typeof setTimeout>; sockets: Set<WebSocket> };
type CommandEvent = { surfaceId: string; requestId: string; command: string;
  status: 'succeeded' | 'failed'; at: number };

const fanPayload = z.strictObject({ value: z.number().int().min(0).max(100).multipleOf(5) });
const emptyPayload = z.strictObject({}).optional();
const temporaryTtl = 12_000;
const overlayTtl = 60_000;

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
  function clearOverlay(group: Surface) {
    const overlay = group.overlay;
    if (!overlay) return;
    clearTimeout(group.overlayExpiry);
    group.overlayExpiry = undefined;
    group.overlay = undefined;
    broadcast(group, { type: 'a2ui.dismiss', surfaceId: overlay.surfaceId });
  }
  function dismissOverlay(group: Surface, surfaceId?: string) {
    if (!group.overlay || (surfaceId !== undefined && surfaceId !== group.overlay.surfaceId)) return;
    if (group.turn) group.turn.overlayDismissed = true;
    clearOverlay(group);
  }
  function activeOverlay(group: Surface) {
    if (group.overlay && group.overlay.expiresAt <= Date.now()) dismissOverlay(group);
    return group.overlay;
  }
  function publishOverlay(group: Surface, surfaceId: string, messages: Overlay['messages']) {
    clearTimeout(group.overlayExpiry);
    group.overlay = { type: 'a2ui.upsert', surfaceId, messages, expiresAt: Date.now() + overlayTtl, dismissible: true };
    group.overlayExpiry = setTimeout(() => dismissOverlay(group), overlayTtl).unref();
    broadcast(group, group.overlay);
  }
  function applyA2ui(group: Surface, input: unknown, base: Overlay | undefined, final: boolean) {
    const batch = a2uiMessages.safeParse(input);
    if (!batch.success) return;
    let surfaceId = base?.surfaceId;
    let messages = [...(base?.messages ?? [])];
    let changed = false;
    let deletedActive = false;
    for (const message of batch.data) {
      if ('createSurface' in message) {
        surfaceId = message.createSurface.surfaceId;
        messages = [message];
        changed = true;
      } else if ('deleteSurface' in message) {
        deletedActive ||= message.deleteSurface.surfaceId === group.overlay?.surfaceId;
        if (message.deleteSurface.surfaceId === surfaceId) {
          surfaceId = undefined;
          messages = [];
          changed = true;
        }
      } else {
        const update = 'updateComponents' in message ? message.updateComponents : message.updateDataModel;
        if (update.surfaceId === surfaceId) {
          messages.push(message);
          changed = true;
        }
      }
    }
    if (!final && !changed) return;
    if (!surfaceId) {
      clearOverlay(group);
      return;
    }
    if (final && group.overlay?.surfaceId === surfaceId
      && JSON.stringify(messages) === JSON.stringify(group.overlay.messages)) return;
    if (!a2uiMessages.safeParse(messages).success) return;
    if (deletedActive) clearOverlay(group);
    publishOverlay(group, surfaceId, messages);
  }
  async function deliverProactive(event: ProactiveEvent, closeSignal: AbortSignal) {
    if (Array.isArray(event.channels) && event.channels.length > 0 && !event.channels.includes('surface')) return;
    if (closeSignal.aborted) return;
    const group = surfaceForAlert();
    if (!group) return;
    const { id, urgency, title, text, createdAt } = event;
    const label = (title || text).slice(0, 90);
    if (label) broadcast(group, { type: 'attention.pill', label, expiresAt: Date.now() + 15_000 });

    let { audio } = event;
    if (integrations.speaker && group.presence !== 'absent' && !audio && event.audioRef
      && integrations.agent?.fetchProactiveAudio) {
      const signal = AbortSignal.any([closeSignal, AbortSignal.timeout(5000)]);
      try {
        const fetched = await integrations.agent.fetchProactiveAudio(event.audioRef, signal);
        if (!signal.aborted) audio = fetched;
      } catch { /* Deliver text when audio is unavailable. */ }
    }
    if (closeSignal.aborted) return;
    broadcast(group, { type: 'agent.notification', id, urgency, title, text, createdAt,
      ...(audio && integrations.speaker && group.presence !== 'absent' && { audio }) });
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
    if (group.manualUntil > now || group.temporary || activeOverlay(group)) {
      broadcast(group, { type: 'attention.pill', label: 'CO₂ is elevated', expiresAt: now + temporaryTtl });
    } else windowNote(group.id, group);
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
    if (!catalog.some(scene => scene.ast.id === sceneId)) return false;
    if (group.activeSceneId !== sceneId) {
      group.activeSceneId = sceneId;
      broadcast(group, { type: 'scene.activate', sceneId });
    }
    return true;
  }
  function updateCatalog() {
    catalog = [...scenes.pinned, ...(artifacts?.list() ?? [])];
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
    message: Extract<ClientMessage, { type: 'agent.input' | 'a2ui.action' }>) {
    const { requestId } = message;
    const action = message.type === 'a2ui.action' ? message.a2uiAction : undefined;
    const inputMode = (message.type === 'agent.input' && message.inputMode) || 'text';
    const interrupt = message.type === 'a2ui.action' ? Boolean(group.turn) : message.interrupt;
    const agent = integrations.agent;
    const deliver = (payload: ServerMessage) => { if (ws) send(ws, payload); else broadcast(group, payload); };
    const result = (status: 'thinking' | 'failed' | 'cancelled', text?: string) =>
      deliver({ type: 'agent.result', requestId, status, text });
    if (!agent) return result('failed', 'Agent capability is unavailable.');
    const base = activeOverlay(group);
    if (action && (!base || action.action.surfaceId !== base.surfaceId)) return result('failed', 'This card has expired.');
    const previous = group.turn;
    if (previous?.requestId === requestId) return;
    if (previous && !interrupt) return result('failed', 'An Agent request is already running on this Surface.');
    const controller = new AbortController();
    const turn: Turn = { requestId, controller, socket: ws, sessionId };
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
    function forwardA2ui(messages: unknown, final = false) {
      if (!current()) return;
      const live = activeOverlay(group);
      // The terminal batch replaces this turn's live updates while keeping the previous turn's log.
      if (!turn.overlayDismissed) applyA2ui(group, messages, final ? base : live, final);
    }
    if (action && base) publishOverlay(group, base.surfaceId, base.messages);
    result('thinking');
    try {
      const state = Object.fromEntries(Object.entries(bus.values).filter(([key]) => key !== 'media.cover'));
      const replyModes: ('text' | 'speech')[] = ['text'];
      if (integrations.speaker && !action) replyModes.push('speech');
      const input = message.type === 'a2ui.action'
        ? { text: message.text, a2uiAction: message.a2uiAction } : { text: message.text };
      const output = await agent({ sessionId, ...input, request: 'temporary', state,
        originSurfaceId: group.id, inputMode, replyModes, ...(interrupt && { interrupt }) }, signal, {
        onStatus: status => forward({ type: 'agent.status', requestId, ...status }),
        onDelta: delta => forward({ type: 'agent.delta', requestId, delta }),
        onAudio: audio => {
          const vt = voiceTurns.get(requestId);
          if (vt) vt.sawAudio = true;
          if (integrations.speaker) forward({ type: 'agent.audio', requestId, ...audio });
        },
        onA2ui: forwardA2ui,
      });
      if (group.turn !== turn) return;
      signal.throwIfAborted();
      if (output.a2ui) forwardA2ui(output.a2ui, true);
      deliver({ type: 'agent.result', requestId, status: 'succeeded', text: output.text, speech: output.speech });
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
      else result('failed', 'Agent unavailable or returned an invalid response.');
    } finally {
      group.superseded.delete(turn);
      if (group.turn === turn) {
        group.turn = undefined;
        abortTurns(group);
      }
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
            // Keep unexpired overlays available for reconnects.
            const idle = [...surfaces].find(([, surface]) => !surface.sockets.size && !surface.temporary && !activeOverlay(surface));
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
        const overlay = activeOverlay(group);
        group.sockets.add(ws);
        send(ws, { type: 'surface.welcome', surfaceId: id, scenes: catalog,
          agent: Boolean(integrations.agent), artifacts: Boolean(artifacts), voice: Boolean(integrations.voice),
          airSource, activeSceneId: group.activeSceneId, stateSeq: bus.seq, presence: group.presence, temporary: group.temporary });
        snapshot(ws);
        if (overlay) send(ws, overlay);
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
        case 'a2ui.action':
          void askAgent(ws, browserSession ?? id, group, message);
          break;
        case 'agent.cancel':
          if (group.turn && group.turn.requestId === message.requestId && (!group.turn.socket || group.turn.socket === ws)) {
            abortTurns(group);
          }
          break;
        case 'a2ui.dismiss':
          dismissOverlay(group, message.surfaceId);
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
    void integrations.agent.subscribeEvents(event => {
      void deliverProactive(event, controller.signal).catch(() => {});
    }, controller.signal).catch(() => {});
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
        clearTimeout(surface.overlayExpiry);
        abortTurns(surface);
      }
      for (const ws of wss.clients) ws.terminate();
      wss.close();
    },
  };
}
