<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { fixture as fixtureSchema, type Presence } from '@homeview/protocol';
import AgentPanel from './AgentPanel.vue';
import Primitive from './Primitive.vue';
import { useSurface } from './connection';

const { id, connected, airSource, pill, presence, active, scenes, temporary, readings, fixture, command, recovered,
  send, setOffline, setLatency, invoke, features, agent, artifactMessage, ask, savePreview, rollback, cancelAgent } = useSurface();
const debug = ref(false);
const agentPanel = ref(false);
const forcedOffline = ref(false);
const slow = ref(false);
const now = ref(Date.now());
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const clock = computed(() => ({ time: timeFormat.format(now.value), date: dateFormat.format(now.value) }));
const scene = computed(() => scenes.value.find(record => record.ast.id === active.value)?.ast);
const overlay = computed(() => temporary.value?.lifecycle.mode === 'temporary'
  && temporary.value.lifecycle.expiresAt > now.value ? temporary.value.ast : null);
const busy = computed(() => command.value?.status === 'pending' || command.value?.status === 'accepted');
const nav = computed(() => scenes.value.length > 0 ? scenes.value.map(record => record.ast)
  : [{ id: 'clock', label: 'Clock' }]);
const commandLabel = computed(() => {
  switch (command.value?.status) {
    case 'pending': return 'Sending mock command…';
    case 'accepted': return 'Mock command accepted…';
    case 'succeeded': return 'Mock fan updated';
    case 'failed': return command.value.error;
  }
});
let ticker: ReturnType<typeof setInterval>;
function beginTick() {
  now.value = Date.now();
  clearInterval(ticker);
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
}
onMounted(beginTick);
onUnmounted(() => clearInterval(ticker));
let pointer: { id: number; x: number; y: number } | undefined;
function pointerDown(event: PointerEvent) {
  if (!event.isPrimary || (event.target as HTMLElement).closest('button, input, select, label')) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
}
function pointerUp(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return;
  const x = event.clientX - pointer.x;
  const y = event.clientY - pointer.y;
  pointer = undefined;
  if (overlay.value && y > 65 && y > Math.abs(x)) send({ type: 'surface.gesture', action: 'dismiss' });
  else if (Math.abs(x) > 70 && Math.abs(x) > 1.4 * Math.abs(y)) {
    send({ type: 'surface.gesture', action: x < 0 ? 'next' : 'prev' });
  }
}
function loadFixture(event: Event) {
  const parsed = fixtureSchema.safeParse((event.target as HTMLSelectElement).value);
  if (parsed.success) send({ type: 'debug.fixture', fixture: parsed.data });
}
function choosePresence(event: Event) {
  send({ type: 'surface.presence', state: (event.target as HTMLSelectElement).value as Presence });
}
function toggleOffline() {
  forcedOffline.value = !forcedOffline.value;
  setOffline(forcedOffline.value);
}
function toggleDelay() {
  slow.value = !slow.value;
  setLatency(slow.value);
}
</script>

<template>
  <main class="surface" :class="[scene?.backdrop === 'ambient:study' ? 'study-backdrop' : 'lake-backdrop',
    'presence-' + presence, 'tone-' + (scene?.tone ?? 'neutral')]" @pointerdown="pointerDown" @pointerup="pointerUp"
    @pointercancel="pointer = undefined">
    <header class="header">
      <div class="brand"><span class="brand-mark" aria-hidden="true"></span><span>HomeView</span></div>
      <div class="header-right">
        <div class="status" role="status"><i :class="{ online: connected }"></i>
          {{ connected ? (airSource === 'mock' ? 'Mock runtime' : 'Home Assistant readings') : 'Offline · local clock' }}</div>
        <button v-if="features.agent" type="button" class="scene-button" :aria-expanded="agentPanel"
          @click="agentPanel = !agentPanel; debug = false">Agent</button>
        <button class="icon-button debug-toggle" type="button" aria-label="Debug controls" :aria-expanded="debug"
          @click="debug = !debug; agentPanel = false">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.8"/><circle cx="15" cy="17" r="2.8"/></svg>
        </button>
      </div>
    </header>
    <section class="canvas" :class="{ 'clock-canvas': active === 'clock' }" :aria-label="scene?.label ?? 'Clock'">
      <template v-if="scene">
        <Primitive v-for="(node, index) in scene.children" :key="scene.id + '-' + index"
          v-bind="{ node, readings, now, clock, busy: busy || !connected }" @command="invoke" />
      </template>
      <div v-else class="stack gap-sm direction-column">
        <p class="text text-eyebrow">Ambient clock</p>
        <p class="text text-clock">{{ clock.time }}</p>
        <p class="text text-body">{{ clock.date }}</p>
      </div>
    </section>
    <footer class="footer">
      <nav aria-label="Scenes">
        <button v-for="item in nav" :key="item.id" :aria-current="item.id === active ? 'page' : undefined"
          :disabled="!connected && item.id !== 'clock'" @click="send({ type: 'scene.select', sceneId: item.id })">
          <span class="nav-dot" aria-hidden="true"></span>{{ item.label }}
        </button>
      </nav>
      <p v-if="pill && pill.expiresAt > now" class="status" role="status">{{ pill.label }}</p>
      <p v-else-if="commandLabel" class="receipt" role="status">{{ commandLabel }}</p>
      <div v-else class="surface-label">{{ id }}</div>
    </footer>
    <Transition>
      <aside v-if="overlay" class="overlay glass" aria-label="Temporary event">
        <button type="button" class="icon-button close" aria-label="Dismiss event"
          @click="send({ type: 'surface.gesture', action: 'dismiss' })">×</button>
        <Primitive v-for="(node, index) in overlay.children" :key="index"
          v-bind="{ node, readings, now, clock, busy }" @command="invoke" />
      </aside>
    </Transition>
    <AgentPanel v-if="agentPanel" :enabled="connected" :allow-preview="features.artifacts" :voice="features.voice"
      :busy="agent?.status === 'thinking'" :answer="agent?.text" :speech="agent?.speech"
      :preview="Boolean(agent?.preview && overlay)" :artifact-message="artifactMessage"
      :rollback="features.artifacts && scenes.some(record => record.ast.id === active && record.source === 'agent')"
      @send="ask" @cancel="cancelAgent" @save="savePreview" @rollback="rollback" />
    <aside v-if="debug" class="debug glass" aria-label="Debug controls">
      <h2>Surface debug</h2>
      <label>Fixture
        <select :value="fixture" :disabled="!connected || airSource !== 'mock'" @change="loadFixture">
          <option value="clear">Fresh air</option><option value="window_closed">Window closed</option>
          <option value="stale">Stale readings</option><option value="unknown">Missing readings</option>
        </select>
      </label>
      <label>Presence
        <select :value="presence" :disabled="!connected" @change="choosePresence">
          <option value="absent">Absent</option><option value="ambient">Ambient</option><option value="near">Near</option>
        </select>
      </label>
      <div class="debug-actions">
        <button type="button" :disabled="!connected" @click="send({ type: 'debug.event' })">Temporary event</button>
        <button type="button" :disabled="!connected" @click="send({ type: 'debug.gap' })">Inject sequence gap</button>
        <button type="button" :aria-pressed="slow" @click="toggleDelay">850 ms delay</button>
        <button type="button" :aria-pressed="forcedOffline" @click="toggleOffline">{{ forcedOffline ? 'Reconnect' : 'Disconnect' }}</button>
      </div>
      <p role="status">Resyncs {{ recovered }}</p>
    </aside>
  </main>
</template>
