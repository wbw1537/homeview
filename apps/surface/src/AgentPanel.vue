<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { ServerMessage } from '@homeview/protocol';
import { audioBlob, createAudioPlayer } from './audio-player';
import type { AgentAudioChunk, AgentNotification, VoiceState } from './connection';

const props = defineProps<{
  open: boolean;
  enabled: boolean;
  allowPreview: boolean;
  voice: boolean;
  requestId?: string;
  status?: Extract<ServerMessage, { type: 'agent.result' }>['status'];
  phase?: Extract<ServerMessage, { type: 'agent.status' }>['phase'];
  toolName?: string;
  answer?: string;
  speech?: string;
  preview?: boolean;
  rollback: boolean;
  artifactMessage?: string;
  notification?: AgentNotification;
  wakeState?: VoiceState;
  onAudio: (listener: (chunk: AgentAudioChunk) => void) => () => void;
}>();
const emit = defineEmits<{
  send: [text: string, request: 'temporary' | 'preview', inputMode?: 'text' | 'speech', interrupt?: boolean];
  cancel: [];
  save: [];
  rollback: [];
  voiceActive: [active: boolean];
  playbackChange: [active: boolean, requestId?: string];
}>();

const text = ref('');
const lastPrompt = ref('');
const captureStatus = ref<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
const voiceError = ref('');
const playing = ref(false);
const notificationAudioText = ref('');
const pendingSpeech = ref(false);
const busy = computed(() => props.status === 'thinking');
const speaking = computed(() => playing.value || pendingSpeech.value);
const effectiveCapture = computed<'idle' | 'starting' | 'recording' | 'transcribing'>(() => {
  if (captureStatus.value !== 'idle') return captureStatus.value;
  const wake = props.wakeState?.state ?? 'idle';
  if (wake === 'listening') return 'recording';
  if (wake === 'transcribing') return 'transcribing';
  return 'idle';
});
const showCapsule = computed(() => busy.value || speaking.value || effectiveCapture.value !== 'idle');
const turnLabel = computed(() => {
  if (props.phase === 'queued') return '正在排队…';
  if (props.phase === 'tool_start') return props.toolName ? `正在使用工具… ${props.toolName}` : '正在使用工具…';
  return '正在思考…';
});
const actionLabel = computed(() => {
  if (captureStatus.value === 'recording') return '停止并发送';
  if (captureStatus.value !== 'idle' || busy.value && !speaking.value) return '取消';
  return '停止播报';
});
watch(showCapsule, active => emit('voiceActive', active), { immediate: true });

let activeAudioRequestId: string | undefined;
const player = createAudioPlayer(active => {
  const prev = playing.value;
  playing.value = active;
  if (!active) notificationAudioText.value = '';
  if (active !== prev) {
    emit('playbackChange', active, activeAudioRequestId);
    if (!active) activeAudioRequestId = undefined;
  }
},
  () => { voiceError.value = '语音播报暂不可用，文字回复仍可见。'; });
let recorder: MediaRecorder | undefined;
let stream: MediaStream | undefined;
let cap: ReturnType<typeof setTimeout> | undefined;
let transfer: AbortController | undefined;
let generation = 0;
let mutedTurn: string | undefined;

function stopVoice() {
  generation++;
  clearTimeout(cap);
  transfer?.abort();
  transfer = undefined;
  if (recorder?.state === 'recording') recorder.stop();
  recorder = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  mutedTurn = props.requestId;
  player.stop();
  pendingSpeech.value = false;
  captureStatus.value = 'idle';
}
function sendPrompt(prompt: string, request: 'temporary' | 'preview', inputMode?: 'speech', interrupt?: boolean) {
  const message = prompt.trim();
  if (!message || !props.enabled) return;
  stopVoice();
  if (props.voice) player.unlock();
  voiceError.value = '';
  lastPrompt.value = message;
  emit('send', message, request, inputMode, interrupt);
}
function submit(request: 'temporary' | 'preview') {
  if (!text.value.trim() || !props.enabled) return;
  sendPrompt(text.value, request);
  text.value = '';
}
function finish() {
  if (recorder?.state === 'recording') recorder.stop();
}
function cancelTurn() {
  stopVoice();
  emit('cancel');
}
function onCapsuleAction() {
  if (captureStatus.value === 'recording') finish();
  else if (captureStatus.value !== 'idle' || speaking.value) stopVoice();
  else if (busy.value) cancelTurn();
}

async function triggerRecord() {
  if (captureStatus.value === 'recording') return finish();
  if (captureStatus.value === 'starting' || !props.voice || !props.enabled) return;
  const interrupt = busy.value;
  stopVoice();
  player.unlock();
  voiceError.value = '';
  const epoch = generation;
  captureStatus.value = 'starting';
  try {
    const input = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (epoch !== generation) { input.getTracks().forEach(track => track.stop()); return; }
    stream = input;
    const capture = new MediaRecorder(input);
    recorder = capture;
    const chunks: Blob[] = [];
    capture.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    capture.onerror = () => {
      if (epoch !== generation) return;
      stopVoice();
      voiceError.value = '录音失败，你仍可以文字输入。';
    };
    capture.onstop = async () => {
      input.getTracks().forEach(track => track.stop());
      if (generation !== epoch) return;
      clearTimeout(cap);
      recorder = undefined;
      stream = undefined;
      captureStatus.value = 'transcribing';
      const controller = new AbortController();
      transfer = controller;
      try {
        const recording = new Blob(chunks, { type: capture.mimeType || 'audio/webm' });
        if (!recording.size || recording.size > 4_194_304) throw new Error();
        const response = await fetch('/api/voice/transcribe', { method: 'POST', body: recording, signal: controller.signal });
        if (!response.ok) throw new Error();
        const result: { text: string } = await response.json();
        if (epoch === generation) sendPrompt(result.text, 'temporary', 'speech', interrupt);
      } catch {
        if (epoch === generation) voiceError.value = '语音识别暂不可用，你仍可以文字输入。';
      } finally {
        if (epoch === generation) { transfer = undefined; captureStatus.value = 'idle'; }
      }
    };
    capture.start();
    captureStatus.value = 'recording';
    cap = setTimeout(finish, 20_000);
  } catch {
    if (epoch === generation) { stopVoice(); voiceError.value = '无法访问麦克风，你仍可以文字输入。'; }
  }
}
defineExpose({ triggerRecord });

function playNotification(notification: AgentNotification) {
  if (!notification.audio || !props.enabled || busy.value || speaking.value || effectiveCapture.value !== 'idle') return;
  const key = 'notification:' + notification.id;
  try {
    player.enqueue(key, 0, audioBlob(notification.audio));
    if (playing.value) notificationAudioText.value = notification.title || notification.text;
    player.finish(key);
  } catch {
    voiceError.value = '语音播报失败。';
  }
}
async function speak() {
  if (!props.voice || !props.speech || busy.value) return;
  stopVoice();
  player.unlock();
  voiceError.value = '';
  const epoch = generation;
  const controller = new AbortController();
  transfer = controller;
  pendingSpeech.value = true;
  try {
    const result = await fetch('/api/voice/speech', { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: props.speech }) });
    if (!result.ok) throw new Error();
    const blob = await result.blob();
    if (epoch !== generation) return;
    player.enqueue('speech', 0, blob);
    player.finish('speech');
  } catch {
    if (epoch === generation) voiceError.value = '语音播报暂不可用，文字回复仍可见。';
  } finally {
    if (epoch === generation) { pendingSpeech.value = false; transfer = undefined; }
  }
}

const unsubscribeAudio = props.onAudio(chunk => {
  if (!props.enabled || chunk.requestId === mutedTurn || effectiveCapture.value !== 'idle') return;
  try {
    activeAudioRequestId = chunk.requestId;
    player.enqueue(chunk.requestId, chunk.seq, audioBlob(chunk));
  } catch {
    voiceError.value = '语音播报失败。';
  }
});
watch(() => props.requestId, () => { player.stop(); mutedTurn = undefined; });
watch(() => props.status, status => {
  if (status === 'succeeded' && props.requestId) player.finish(props.requestId);
  if (status === 'failed' || status === 'cancelled') player.stop();
});
watch(() => props.wakeState, wake => {
  if (!wake) return;
  if (wake.state === 'listening') {
    player.stop();
    mutedTurn = props.requestId;
    notificationAudioText.value = '';
    voiceError.value = '';
    if (wake.partial) lastPrompt.value = wake.partial;
    else if (wake.keyword) lastPrompt.value = wake.keyword;
  } else if (wake.state === 'transcribing') {
    if (wake.partial) lastPrompt.value = wake.partial;
    voiceError.value = '';
  } else if (wake.transcript) {
    lastPrompt.value = wake.transcript;
    voiceError.value = '';
  }
});
watch(() => props.notification, notification => { if (notification) playNotification(notification); });
watch(() => props.enabled, enabled => { if (!enabled) stopVoice(); });
onBeforeUnmount(() => { unsubscribeAudio(); stopVoice(); player.close(); });
</script>

<template>
  <!-- Ambient Voice Horizon Glow + Floating Liquid Glass Voice Capsule -->
  <Transition name="fade">
    <div v-if="showCapsule" class="voice-horizon-glow" aria-hidden="true"></div>
  </Transition>
  <Transition name="sheet">
    <div v-if="showCapsule" class="voice-capsule" role="status" aria-label="语音状态">
      <button type="button" class="voice-orb" :aria-label="voice ? '语音麦克风' : actionLabel"
        @click="voice ? triggerRecord() : onCapsuleAction()">
        <span></span><span></span><span></span>
      </button>
      <div class="voice-text-col">
        <div v-if="lastPrompt" class="voice-transcript">“{{ lastPrompt }}”</div>
        <div class="voice-reply">
          <template v-if="effectiveCapture === 'starting'">正在开启麦克风…</template>
          <template v-else-if="effectiveCapture === 'recording'">
            {{ wakeState?.partial || (wakeState?.keyword === '继续对话' ? '继续聆听… 说「好了」或静默退出' : '正在聆听你的指令…') }}
          </template>
          <template v-else-if="effectiveCapture === 'transcribing'">正在识别语音…</template>
          <template v-else-if="busy">{{ answer || turnLabel }}</template>
          <template v-else-if="notificationAudioText">{{ notificationAudioText }}</template>
          <template v-else>{{ answer || speech || '正在播报回复…' }}</template>
        </div>
        <div v-if="busy && answer && effectiveCapture === 'idle'" class="voice-transcript">
          {{ speaking && phase !== 'tool_start' ? '正在播报…' : turnLabel }}
        </div>
      </div>
      <button type="button" class="voice-phase-btn" :aria-label="actionLabel === '停止播报' ? '停止语音播报' : undefined"
        @click="onCapsuleAction">
        {{ captureStatus === 'recording' ? '点按发送' : actionLabel === '停止播报' ? '停止' : actionLabel }}
      </button>
    </div>
  </Transition>

  <!-- Collapsible Liquid Glass Ask Drawer -->
  <Transition name="drawer">
    <aside v-if="open" class="drawer" aria-label="助手面板">
      <h2>助手</h2>
      <form @submit.prevent="submit('temporary')">
        <label for="agent-prompt" style="display:block; margin-bottom:4px;">输入指令或问题</label>
        <textarea id="agent-prompt" v-model="text" maxlength="2000" rows="3"
          placeholder="例如：客厅现在空气怎么样？或 帮我做一张常驻空气卡片"
          :disabled="!enabled" @keydown.ctrl.enter.prevent="submit('temporary')"></textarea>
        <div class="drawer-actions">
          <button type="submit" class="drawer-btn primary" :disabled="!enabled || !text.trim()">发送</button>
          <button v-if="allowPreview" type="button" class="drawer-btn"
            :disabled="!enabled || !text.trim()" @click="submit('preview')">预览常驻场景</button>
          <button v-if="busy" type="button" class="drawer-btn" @click="cancelTurn">取消</button>
          <button v-if="voice" type="button" class="drawer-btn"
            :disabled="!enabled || captureStatus === 'starting'" @click="triggerRecord">
            {{ captureStatus === 'recording' ? '停止并发送' : '语音输入' }}
          </button>
        </div>
      </form>
      <p v-if="busy" role="status">{{ turnLabel }}</p>
      <p v-if="captureStatus === 'transcribing'" role="status">正在识别语音…</p>
      <p v-if="answer" class="agent-answer" role="status">{{ answer }}</p>
      <p v-if="speech && speech !== answer">{{ speech }}</p>
      <p v-if="voiceError" role="status">{{ voiceError }}</p>
      <div class="drawer-actions">
        <button v-if="voice && speech && !speaking" type="button" class="drawer-btn"
          :disabled="busy || captureStatus !== 'idle' || !enabled" @click="speak">朗读回复</button>
        <button v-if="speaking" type="button" class="drawer-btn" @click="stopVoice">停止播报</button>
        <button v-if="preview" type="button" class="drawer-btn primary" :disabled="!enabled || busy"
          @click="emit('save')">保存为常驻场景</button>
        <button v-if="rollback" type="button" class="drawer-btn" :disabled="!enabled || busy"
          @click="emit('rollback')">回滚当前场景</button>
      </div>
      <p v-if="artifactMessage" role="status">{{ artifactMessage }}</p>
    </aside>
  </Transition>
</template>
