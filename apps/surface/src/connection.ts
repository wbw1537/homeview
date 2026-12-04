import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { A2uiStore, type A2uiSurfaceModel } from '@homeview/a2ui-kit';
import { clientMessage, serverMessage, surfaceId } from '@homeview/protocol';
import type { ClientMessage, Fixture, Presence, Reading, SceneRecord, ServerMessage } from '@homeview/protocol';

type TurnStatus = Extract<ServerMessage, { type: 'agent.status' }>;
export type AgentAudioChunk = Extract<ServerMessage, { type: 'agent.audio' }>;
export type AgentNotification = Extract<ServerMessage, { type: 'agent.notification' }>;
export type VoiceState = Extract<ServerMessage, { type: 'voice.state' }>;
type AgentState = Extract<ServerMessage, { type: 'agent.result' }> & {
  phase?: TurnStatus['phase'];
  toolName?: string;
};

export function useSurface() {
  const query = new URLSearchParams(location.search);
  const id = surfaceId.safeParse(query.get('surface')).data ?? 'dev-preview';
  const connected = ref(false);
  const features = ref({ agent: false, artifacts: false, voice: false });
  const agent = shallowRef<AgentState>();
  const notification = shallowRef<AgentNotification>();
  const voiceState = shallowRef<VoiceState>({ type: 'voice.state', state: 'idle' });
  const audioListeners = new Set<(chunk: AgentAudioChunk) => void>();
  let notificationTimer: ReturnType<typeof setTimeout> | undefined;
  const artifactMessage = ref('');
  let agentRequest: string | undefined;
  let artifactRequest: string | undefined;
  const airSource = ref<'mock' | 'homeassistant'>('mock');
  const pill = shallowRef<{label: string; expiresAt: number} | null>(null);
  let notificationPill: typeof pill.value = null;
  const presence = ref<Presence>('ambient');
  const active = ref('clock');
  const scenes = shallowRef<SceneRecord[]>([]);
  const temporary = shallowRef<SceneRecord | null>(null);
  const a2uiOverlay = shallowRef<A2uiSurfaceModel>();
  const a2uiPending = ref(false);
  const a2uiError = ref('');
  let actionRequest: string | undefined;
  const a2uiStore = new A2uiStore(a2uiAction => {
    if (!connected.value || a2uiPending.value
      || a2uiAction.action.surfaceId !== a2uiOverlay.value?.id) return;
    const requestId = crypto.randomUUID();
    const action = clientMessage.safeParse({ type: 'a2ui.action', requestId, a2uiAction });
    if (!action.success) {
      a2uiError.value = '无法提交卡片操作。';
      return;
    }
    if (send(action.data)) {
      actionRequest = requestId;
      a2uiPending.value = true;
      a2uiError.value = '';
    }
  });
  const readings = shallowRef<Record<string, Reading>>({});
  const fixture = ref<Fixture>('clear');
  const recovered = ref(0);
  const command = ref<{ status: 'pending' | 'accepted' | 'succeeded' | 'failed'; error?: string }>();
  let pending: string | undefined;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  let ws: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let latency = 0;
  let offline = false;
  let alive = true;
  let generation = 0;
  let attempts = 0;
  let seq: number | undefined;
  let waiting = false;
  const delayed = new Set<ReturnType<typeof setTimeout>>();

  function send(message: ClientMessage) {
    const socket = ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }
  function dismissNotification() {
    clearTimeout(notificationTimer);
    if (pill.value === notificationPill) pill.value = null;
    notificationPill = null;
    notification.value = undefined;
  }
  function clearA2ui() {
    a2uiStore.clearOverlay();
    a2uiOverlay.value = undefined;
    a2uiError.value = '';
  }
  function dismissA2ui() {
    const overlay = a2uiOverlay.value;
    if (overlay) send({ type: 'a2ui.dismiss', surfaceId: overlay.id });
  }
  function loseConnection() {
    connected.value = false;
    active.value = 'clock';
    temporary.value = null;
    clearA2ui();
    actionRequest = undefined;
    a2uiPending.value = false;
    pill.value = null;
    dismissNotification();
    voiceState.value = { type: 'voice.state', state: 'idle' };
    readings.value = {};
    agentRequest = undefined;
    artifactRequest = undefined;
    agent.value = undefined;
    artifactMessage.value = '';
    if (pending) finishCommand('failed', 'Connection lost. Reconnecting to confirm fan state.');
  }
  function finishCommand(status: 'succeeded' | 'failed', error?: string) {
    pending = undefined;
    clearTimeout(receiptTimer);
    command.value = { status, error };
  }
  function schedule() {
    if (offline || !alive) return;
    clearTimeout(retry);
    retry = setTimeout(connect, Math.min(750 * 2 ** attempts++, 8000));
  }
  async function connect() {
    if (offline || !alive) return;
    const epoch = ++generation;
    try {
      const session = await fetch('/api/session', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (!session.ok) throw new Error('Session unavailable');
    } catch {
      if (epoch === generation) schedule();
      return;
    }
    if (epoch !== generation) return;
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(scheme + '//' + location.host + '/ws/surface');
    ws = socket;
    seq = undefined;
    waiting = false;
    const deadline = setTimeout(() => socket.close(), 6000);
    socket.onopen = () => {
      send({ type: 'surface.hello', surfaceId: id, touch: navigator.maxTouchPoints > 0 });
    };
    socket.onclose = () => {
      clearTimeout(deadline);
      if (epoch !== generation) return;
      for (const timer of delayed) clearTimeout(timer);
      delayed.clear();
      loseConnection();
      ws = undefined;
      schedule();
    };
    socket.onmessage = event => {
      function apply() {
        if (ws !== socket || epoch !== generation) return;
        let raw: unknown;
        try { raw = JSON.parse(event.data); } catch { socket.close(); return; }
        const parsed = serverMessage.safeParse(raw);
        if (!parsed.success) { socket.close(); return; }
        const message = parsed.data;
        switch (message.type) {
          case 'surface.welcome':
            if (message.surfaceId !== id) { socket.close(); return; }
            scenes.value = message.scenes;
            airSource.value = message.airSource;
            features.value = { agent: message.agent, artifacts: message.artifacts, voice: message.voice };
            active.value = message.activeSceneId;
            presence.value = message.presence;
            temporary.value = message.temporary;
            seq = message.stateSeq;
            break;
          case 'state.snapshot':
            if (seq === undefined || message.seq < seq) { socket.close(); return; }
            clearTimeout(deadline);
            if (waiting) recovered.value++;
            waiting = false;
            seq = message.seq;
            readings.value = message.values;
            fixture.value = message.fixture;
            attempts = 0;
            connected.value = true;
            break;
          case 'state.patch':
            if (waiting || seq === undefined || message.seq <= seq) break;
            if (message.seq !== seq + 1) {
              waiting = true;
              send({ type: 'state.resync' });
              break;
            }
            seq = message.seq;
            readings.value = { ...readings.value, ...message.values };
            break;
          case 'scene.catalog':
            scenes.value = message.scenes;
            active.value = message.activeSceneId;
            break;
          case 'agent.result':
            if (actionRequest === message.requestId && message.status !== 'thinking') {
              actionRequest = undefined;
              a2uiPending.value = false;
              if (a2uiOverlay.value && message.status === 'failed') a2uiError.value = '卡片操作失败，请重试。';
            }
            if (agentRequest === message.requestId) {
              if (message.status === 'thinking') agent.value = { ...agent.value, ...message, phase: 'thinking' };
              else agent.value = { ...message, text: message.text ?? agent.value?.text };
            }
            break;
          case 'agent.status':
            if (agent.value?.requestId === message.requestId && agent.value.status === 'thinking') {
              agent.value = { ...agent.value, phase: message.phase, toolName: message.tool };
            }
            break;
          case 'agent.delta':
            if (agent.value?.requestId === message.requestId && agent.value.status === 'thinking') {
              agent.value = { ...agent.value, text: (agent.value.text ?? '') + message.delta };
            }
            break;
          case 'agent.audio':
            if (agent.value?.requestId === message.requestId && agent.value.status === 'thinking') {
              for (const listener of audioListeners) listener(message);
            }
            break;
          case 'agent.notification':
            clearTimeout(notificationTimer);
            notificationPill = pill.value?.label === (message.title || message.text).slice(0, 90) ? pill.value : null;
            notification.value = message;
            notificationTimer = setTimeout(dismissNotification, 15_000);
            break;
          case 'voice.state':
            voiceState.value = message;
            if (message.requestId) {
              agentRequest = message.requestId;
              artifactMessage.value = '';
              agent.value = { type: 'agent.result', requestId: message.requestId, status: 'thinking', phase: 'queued' };
            }
            break;
          case 'artifact.result':
            if (artifactRequest === message.requestId) {
              artifactRequest = undefined;
              artifactMessage.value = message.text;
            }
            break;
          case 'scene.activate':
            active.value = message.sceneId;
            break;
          case 'scene.upsert':
            if (message.scene.targets.includes(id)) temporary.value = message.scene;
            break;
          case 'scene.dismiss':
            if (temporary.value?.ast.id === message.sceneId) temporary.value = null;
            break;
          case 'a2ui.upsert': {
            if (a2uiOverlay.value && a2uiOverlay.value.id !== message.surfaceId) clearA2ui();
            const model = a2uiStore.applyOverlay(message.messages);
            a2uiOverlay.value = model?.id === message.surfaceId ? model : undefined;
            break;
          }
          case 'a2ui.dismiss':
            if (message.surfaceId === undefined || message.surfaceId === a2uiOverlay.value?.id) clearA2ui();
            break;
          case 'attention.pill':
            pill.value = message;
            break;
          case 'surface.presence':
            presence.value = message.state;
            break;
          case 'command.result':
            if (message.requestId !== pending) break;
            if (message.status === 'accepted') command.value = { status: 'accepted' };
            else finishCommand(message.status, message.error);
            break;
        }
      }
      // Preserve WebSocket ordering when the delay toggle changes during a burst.
      if (latency || delayed.size) {
        const timer = setTimeout(() => {
          delayed.delete(timer);
          apply();
        }, latency || 850);
        delayed.add(timer);
      } else apply();
    };
  }

  function setOffline(enabled: boolean) {
    offline = enabled;
    generation++;
    clearTimeout(retry);
    for (const timer of delayed) clearTimeout(timer);
    delayed.clear();
    ws?.close();
    ws = undefined;
    loseConnection();
    if (!offline) void connect();
  }

  function invoke(handle: 'cmd:air.set_fan_speed' | 'cmd:air.reset_fan', value?: number) {
    if (pending) return;
    const requestId = crypto.randomUUID();
    if (!send({ type: 'command.invoke', command: handle, requestId,
      ...(value !== undefined && { payload: { value } }) })) {
      command.value = { status: 'failed', error: 'Runtime unavailable' };
      return;
    }
    pending = requestId;
    command.value = { status: 'pending' };
    receiptTimer = setTimeout(() => finishCommand('failed', 'No command confirmation received'), 4000);
  }

  function ask(text: string, inputMode?: 'text' | 'speech', interrupt?: boolean) {
    const requestId = crypto.randomUUID();
    if (send({ type: 'agent.input', text, request: 'temporary', requestId, inputMode,
      ...((interrupt || a2uiPending.value || agent.value?.status === 'thinking') && { interrupt: true }) })) {
      agentRequest = requestId;
      artifactMessage.value = '';
      agent.value = { type: 'agent.result', requestId, status: 'thinking', phase: 'queued' };
    }
  }
  function rollback() {
    const requestId = crypto.randomUUID();
    if (!artifactRequest && send({ type: 'artifact.rollback', sceneId: active.value, requestId })) artifactRequest = requestId;
  }
  function cancelAgent() {
    if (agentRequest) send({ type: 'agent.cancel', requestId: agentRequest });
  }

  onMounted(connect);
  onUnmounted(() => {
    alive = false;
    setOffline(true);
    a2uiStore.dispose();
    clearTimeout(receiptTimer);
  });
  return {
    id, connected, airSource, pill, presence, features, agent, artifactMessage, ask, rollback, cancelAgent, active, scenes,
    temporary, readings, fixture, command, recovered, a2uiOverlay, a2uiPending, a2uiError, dismissA2ui,
    notification, dismissNotification, voiceState,
    onAgentAudio(listener: (chunk: AgentAudioChunk) => void) {
      audioListeners.add(listener);
      return () => { audioListeners.delete(listener); };
    },
    send, setOffline, invoke,
    setLatency: (enabled: boolean) => { latency = enabled ? 850 : 0; },
  };
}
