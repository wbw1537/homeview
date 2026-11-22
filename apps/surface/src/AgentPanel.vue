<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';

const props = defineProps<{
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
}>();
const text = ref('');
const voiceStatus = ref<'idle' | 'recording' | 'transcribing' | 'speaking'>('idle');
const voiceError = ref('');
const audioBusy = computed(() => voiceStatus.value !== 'idle');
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
    emit('send', text.value.trim(), request, inputMode);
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
    capture.onerror = () => { stopVoice(); voiceError.value = 'Recording failed. You can still type.'; };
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
        if (epoch === generation) voiceError.value = 'Transcription unavailable. You can still type.';
      } finally {
        if (epoch === generation) { transfer = undefined; voiceStatus.value = 'idle'; }
      }
    };
    capture.start();
    voiceStatus.value = 'recording';
    cap = setTimeout(finish, 20_000);
  } catch {
    if (epoch === generation) { stopVoice(); voiceError.value = 'Microphone unavailable. You can still type.'; }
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
    audio.onerror = () => { stopVoice(); voiceError.value = 'Playback failed.'; };
    await audio.play();
  } catch {
    if (epoch === generation) { stopVoice(); voiceError.value = 'Speech unavailable. The text answer is still visible.'; }
  }
}
watch(() => props.enabled, enabled => { if (!enabled) stopVoice(); });
onBeforeUnmount(() => { alive = false; stopVoice(); });
</script>

<template>
  <aside class="agent-panel glass" aria-label="Agent panel">
    <form @submit.prevent="submit('temporary')">
      <label for="agent-prompt">Ask Agent</label>
      <textarea id="agent-prompt" v-model="text" maxlength="2000" rows="3" :disabled="!enabled"></textarea>
      <div class="agent-actions">
        <button type="submit" :disabled="!enabled || busy || !text.trim()">Send</button>
        <button v-if="allowPreview" type="button" :disabled="!enabled || busy || !text.trim()" @click="submit('preview')">Preview pinned scene</button>
        <button v-if="busy" type="button" @click="emit('cancel')">Cancel</button>
        <button v-if="voice" type="button" :disabled="busy || !enabled || (audioBusy && voiceStatus !== 'recording')" @click="record">
          {{ voiceStatus === 'recording' ? 'Stop and send' : 'Record' }}
        </button>
      </div>
    </form>
    <p v-if="busy" role="status">Agent is thinking…</p>
    <p v-if="voiceStatus === 'transcribing'" role="status">Transcribing…</p>
    <p v-if="answer" role="status">{{ answer }}</p>
    <p v-if="speech && speech !== answer" class="agent-speech">{{ speech }}</p>
    <p v-if="voiceError" role="status">{{ voiceError }}</p>
    <div class="agent-actions">
      <button v-if="voice && speech && voiceStatus !== 'speaking'" type="button" :disabled="audioBusy || !enabled" @click="speak">Play answer</button>
      <button v-if="voiceStatus === 'speaking'" type="button" @click="stopVoice">Stop playback</button>
      <button v-if="preview" type="button" :disabled="!enabled || busy" @click="emit('save')">Save and pin</button>
      <button v-if="rollback" type="button" :disabled="!enabled || busy" @click="emit('rollback')">Roll back current scene</button>
    </div>
    <p v-if="artifactMessage" role="status">{{ artifactMessage }}</p>
  </aside>
</template>
