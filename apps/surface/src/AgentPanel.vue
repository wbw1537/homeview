<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{
  open: boolean;
  enabled: boolean;
  allowPreview: boolean;
  voice: boolean;
  busy: boolean;
  answer?: string;
  speech?: string;
  preview?: boolean;
  rollback: boolean;
  artifactMessage?: string;
}>();
const emit = defineEmits<{
  send: [text: string, request: 'temporary' | 'preview', inputMode?: 'text' | 'speech'];
  cancel: [];
  save: [];
  rollback: [];
  voiceActive: [active: boolean];
}>();

const text = ref('');
const lastPrompt = ref('');
const voiceStatus = ref<'idle' | 'recording' | 'transcribing' | 'speaking'>('idle');
const voiceError = ref('');
const audioBusy = computed(() => voiceStatus.value !== 'idle');
const showCapsule = computed(() => props.busy || voiceStatus.value !== 'idle');
const phaseLabel = computed(() => {
  if (voiceStatus.value === 'recording') return '正在聆听 · 点按发送';
  if (voiceStatus.value === 'transcribing') return '正在识别…';
  if (voiceStatus.value === 'speaking') return '正在播报 · 停止';
  if (props.busy) return '正在思考 · 取消';
  return '';
});

watch(showCapsule, active => emit('voiceActive', active), { immediate: true });

let alive = true;
let recorder: MediaRecorder | undefined;
let stream: MediaStream | undefined;
let cap: ReturnType<typeof setTimeout> | undefined;
let transfer: AbortController | undefined;
let audio: HTMLAudioElement | undefined;
let url: string | undefined;
let generation = 0;

function submit(request: 'temporary' | 'preview', inputMode?: 'speech') {
  if (text.value.trim() && props.enabled && !props.busy) {
    lastPrompt.value = text.value.trim();
    emit('send', lastPrompt.value, request, inputMode);
    text.value = '';
  }
}
function stopVoice() {
  generation++;
  clearTimeout(cap);
  transfer?.abort();
  if (recorder?.state === 'recording') recorder.stop();
  recorder = undefined;
  stream?.getTracks().forEach(track => track.stop());
  stream = undefined;
  audio?.pause();
  if (url) URL.revokeObjectURL(url);
  audio = undefined;
  url = undefined;
  voiceStatus.value = 'idle';
}
function finish() {
  if (recorder?.state === 'recording') recorder.stop();
}
function onCapsuleAction() {
  if (voiceStatus.value === 'recording') finish();
  else if (voiceStatus.value === 'speaking' || voiceStatus.value === 'transcribing') stopVoice();
  else if (props.busy) emit('cancel');
}

async function record() {
  if (voiceStatus.value === 'recording') return finish();
  if (audioBusy.value || !props.voice || !props.enabled || !navigator.mediaDevices?.getUserMedia) return;
  voiceError.value = '';
  const epoch = ++generation;
  try {
    const input = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!alive || epoch !== generation) { input.getTracks().forEach(track => track.stop()); return; }
    stream = input;
    const capture = new MediaRecorder(input);
    recorder = capture;
    const chunks: Blob[] = [];
    capture.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
    capture.onerror = () => { stopVoice(); voiceError.value = '录音失败，你仍可以文字输入。'; };
    capture.onstop = async () => {
      clearTimeout(cap);
      input.getTracks().forEach(track => track.stop());
      if (generation !== epoch) return;
      recorder = undefined;
      stream = undefined;
      voiceStatus.value = 'transcribing';
      const controller = new AbortController();
      transfer = controller;
      try {
        const recording = new Blob(chunks, { type: capture.mimeType || 'audio/webm' });
        if (!recording.size || recording.size > 4_194_304) throw new Error();
        const response = await fetch('/api/voice/transcribe', { method: 'POST', body: recording, signal: controller.signal });
        if (!response.ok) throw new Error();
        const result: { text: string } = await response.json();
        if (epoch !== generation) return;
        text.value = result.text;
        submit('temporary', 'speech');
      } catch {
        if (epoch === generation) voiceError.value = '语音识别暂不可用，你仍可以文字输入。';
      } finally {
        if (epoch === generation) { transfer = undefined; voiceStatus.value = 'idle'; }
      }
    };
    capture.start();
    voiceStatus.value = 'recording';
    cap = setTimeout(finish, 20_000);
  } catch {
    if (epoch === generation) { stopVoice(); voiceError.value = '无法访问麦克风，你仍可以文字输入。'; }
  }
}

async function speak() {
  if (!props.voice || !props.speech) return;
  stopVoice();
  voiceError.value = '';
  const epoch = generation;
  const controller = new AbortController();
  transfer = controller;
  voiceStatus.value = 'speaking';
  try {
    const result = await fetch('/api/voice/speech', { method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: props.speech }) });
    if (!result.ok) throw new Error();
    const blob = await result.blob();
    if (epoch !== generation) return;
    url = URL.createObjectURL(blob);
    audio = new Audio(url);
    audio.onended = stopVoice;
    audio.onerror = () => { stopVoice(); voiceError.value = '语音播报失败。'; };
    await audio.play();
  } catch {
    if (epoch === generation) { stopVoice(); voiceError.value = '语音播报暂不可用，文字回复仍可见。'; }
  }
}

watch(() => props.enabled, enabled => { if (!enabled) stopVoice(); });
onBeforeUnmount(() => { alive = false; stopVoice(); });
</script>

<template>
  <!-- Ambient Voice Horizon Glow + Floating Liquid Glass Voice Capsule -->
  <Transition name="fade">
    <div v-if="showCapsule" class="voice-horizon-glow" aria-hidden="true"></div>
  </Transition>
  <Transition name="sheet">
    <div v-if="showCapsule" class="voice-capsule" role="status" aria-label="语音状态">
      <button type="button" class="voice-orb" :aria-label="phaseLabel" @click="onCapsuleAction">
        <span></span><span></span><span></span>
      </button>
      <div class="voice-text-col">
        <div v-if="lastPrompt" class="voice-transcript">“{{ lastPrompt }}”</div>
        <div class="voice-reply">
          <template v-if="voiceStatus === 'recording'">正在聆听你的指令…</template>
          <template v-else-if="voiceStatus === 'transcribing'">正在转写语音…</template>
          <template v-else-if="voiceStatus === 'speaking'">{{ speech || answer || '正在播报回复…' }}</template>
          <template v-else>助手正在处理…</template>
        </div>
      </div>
      <button type="button" class="voice-phase-btn" @click="onCapsuleAction">{{ phaseLabel }}</button>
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
          <button type="submit" class="drawer-btn primary" :disabled="!enabled || busy || !text.trim()">发送</button>
          <button v-if="allowPreview" type="button" class="drawer-btn"
            :disabled="!enabled || busy || !text.trim()" @click="submit('preview')">预览常驻场景</button>
          <button v-if="busy" type="button" class="drawer-btn" @click="emit('cancel')">取消</button>
          <button v-if="voice" type="button" class="drawer-btn"
            :disabled="busy || !enabled || (audioBusy && voiceStatus !== 'recording')" @click="record">
            {{ voiceStatus === 'recording' ? '停止并发送' : '语音输入' }}
          </button>
        </div>
      </form>
      <p v-if="busy" role="status">正在思考…</p>
      <p v-if="voiceStatus === 'transcribing'" role="status">正在识别语音…</p>
      <p v-if="answer" role="status">{{ answer }}</p>
      <p v-if="speech && speech !== answer">{{ speech }}</p>
      <p v-if="voiceError" role="status">{{ voiceError }}</p>
      <div class="drawer-actions">
        <button v-if="voice && speech && voiceStatus !== 'speaking'" type="button" class="drawer-btn"
          :disabled="audioBusy || !enabled" @click="speak">朗读回复</button>
        <button v-if="voiceStatus === 'speaking'" type="button" class="drawer-btn" @click="stopVoice">停止播报</button>
        <button v-if="preview" type="button" class="drawer-btn primary" :disabled="!enabled || busy"
          @click="emit('save')">保存为常驻场景</button>
        <button v-if="rollback" type="button" class="drawer-btn" :disabled="!enabled || busy"
          @click="emit('rollback')">回滚当前场景</button>
      </div>
      <p v-if="artifactMessage" role="status">{{ artifactMessage }}</p>
    </aside>
  </Transition>
</template>
