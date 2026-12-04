<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { artworkUrl, fixture as fixtureSchema, type Presence } from '@homeview/protocol';
import AgentPanel from './AgentPanel.vue';
import Primitive from './Primitive.vue';
import { useSurface } from './connection';

const { id, connected, airSource, pill, presence, active, scenes, temporary, readings, fixture, command, recovered,
  send, setOffline, setLatency, invoke, features, agent, artifactMessage, ask, rollback, cancelAgent,
  a2uiOverlay, a2uiPending, a2uiError, dismissA2ui,
  notification, dismissNotification, voiceState, onAgentAudio } = useSurface();

const query = new URLSearchParams(location.search);
const hasTouch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
const debugQuery = query.get('debug') === '1';
const debug = ref(false);
const agentPanel = ref(false);
const agentPanelRef = ref<InstanceType<typeof AgentPanel>>();
const voiceActive = ref(false);
const forcedOffline = ref(false);
const slow = ref(false);
const theme = ref<'light' | 'night'>(
  query.get('theme') === 'night' ? 'night'
    : query.get('theme') === 'light' ? 'light'
      : (localStorage.getItem('homeview-theme') === 'night' ? 'night' : 'light'),
);
const now = ref(Date.now());

const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
const clock = computed(() => {
  const parts = dateFormat.formatToParts(now.value);
  const month = parts.find(p => p.type === 'month')?.value ?? '';
  const day = parts.find(p => p.type === 'day')?.value ?? '';
  const weekday = parts.find(p => p.type === 'weekday')?.value ?? '';
  return {
    time: timeFormat.format(now.value),
    date: month && day && weekday ? `${month}月${day}日 · ${weekday}` : dateFormat.format(now.value),
  };
});

const scene = computed(() => scenes.value.find(record => record.ast.id === active.value)?.ast);
const overlayRecord = computed(() => temporary.value?.lifecycle.mode === 'temporary'
  && temporary.value.lifecycle.expiresAt > now.value ? temporary.value : null);
const overlay = computed(() => overlayRecord.value?.ast ?? null);
const a2uiCard = computed(() => overlay.value ? undefined : a2uiOverlay.value);
const a2uiClose = ref<HTMLButtonElement>();
const showingA2ui = computed(() => Boolean(a2uiCard.value));
watch(showingA2ui, showing => { if (showing) a2uiClose.value?.focus({ preventScroll: true }); }, { flush: 'post' });
function dismissOnEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || !a2uiCard.value) return;
  event.preventDefault();
  dismissA2ui();
}
const overlayTtlStart = ref(0);
watch(overlayRecord, record => {
  overlayTtlStart.value = record ? Date.now() : 0;
});
const overlayTtlPct = computed(() => {
  const record = overlayRecord.value;
  if (!record || record.lifecycle.mode !== 'temporary') return 0;
  const total = Math.max(1000, record.lifecycle.expiresAt - overlayTtlStart.value);
  const remain = Math.max(0, record.lifecycle.expiresAt - now.value);
  return Math.max(0, Math.min(100, (remain / total) * 100));
});

const busy = computed(() => command.value?.status === 'pending' || command.value?.status === 'accepted');
const nav = computed(() => scenes.value.length > 0 ? scenes.value.map(record => record.ast)
  : [{ id: 'clock', label: '时钟' }]);

const commandLabel = computed(() => {
  switch (command.value?.status) {
    case 'pending': return '正在调节风速…';
    case 'accepted': return '已接收调节指令…';
    case 'succeeded': return `已调至 ${readings.value['air.fan_speed']?.value ?? ''}%`;
    case 'failed': return command.value.error;
  }
});

/* Live readings summary for Clock Ambient Companion Pane + Adaptive Tone + Top-Right Music Pill */
function freshNumber(key: string) {
  const r = readings.value[key];
  if (!r || typeof r.value !== 'number') return;
  if (r.expiresAt !== undefined && r.expiresAt <= now.value) return;
  return r.value;
}
function freshString(key: string) {
  const r = readings.value[key];
  if (!r || typeof r.value !== 'string') return;
  if (r.expiresAt !== undefined && r.expiresAt <= now.value) return;
  return r.value;
}

const co2Value = computed(() => freshNumber('air.co2'));
const tempValue = computed(() => freshNumber('air.temperature'));
const humValue = computed(() => freshNumber('air.humidity'));
const co2Display = computed(() => co2Value.value !== undefined ? String(Math.round(co2Value.value)) : '—');
const tempDisplay = computed(() => tempValue.value !== undefined ? tempValue.value.toFixed(1) : '—');
const humDisplay = computed(() => humValue.value !== undefined ? String(Math.round(humValue.value)) : '—');
const co2Elevated = computed(() => co2Value.value !== undefined && co2Value.value >= 1100);
const hasAirCompanion = computed(() => connected.value && (co2Value.value !== undefined || tempValue.value !== undefined));

const mediaTitle = computed(() => freshString('media.title'));
const mediaArtist = computed(() => freshString('media.artist'));
const mediaCover = computed(() => {
  const raw = freshString('media.cover');
  return raw ? artworkUrl.safeParse(raw).data : undefined;
});
const hasMediaCompanion = computed(() => connected.value && Boolean(mediaTitle.value));
const showClockCompanion = computed(() => active.value === 'clock' && (hasAirCompanion.value || hasMediaCompanion.value));

const topPill = computed(() => {
  if (pill.value && pill.value.expiresAt > now.value) {
    return { kind: 'attention' as const, text: pill.value.label };
  }
  if (hasMediaCompanion.value && active.value !== 'music' && active.value !== 'clock') {
    const label = mediaArtist.value ? `${mediaArtist.value} · ${mediaTitle.value}` : mediaTitle.value!;
    return { kind: 'music' as const, text: label, cover: mediaCover.value };
  }
  return null;
});

const effectiveTone = computed(() => {
  if (active.value === 'study' && co2Elevated.value) return 'amber';
  return scene.value?.tone ?? 'neutral';
});

/* Pre-blurred low-res 64x36 offscreen canvas for Music album backdrop wash (60fps software compositing!) */
const washCanvas = ref<HTMLCanvasElement>();
const washReady = ref(false);
watch([mediaCover, () => active.value === 'music', theme], ([url, isMusic]) => {
  if (!url || !isMusic) {
    washReady.value = false;
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const canvas = washCanvas.value;
    if (!canvas) return;
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.filter = theme.value === 'night' ? 'blur(5px) saturate(0.8) brightness(0.62)' : 'blur(6px) saturate(0.88) brightness(1.32)';
    ctx.drawImage(img, -8, -8, 80, 52);
    washReady.value = true;
  };
  img.onerror = () => { washReady.value = false; };
  img.src = url;
}, { immediate: true });

/* Clock ticker */
let ticker: ReturnType<typeof setInterval>;
onMounted(() => {
  now.value = Date.now();
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
  window.addEventListener('keydown', dismissOnEscape);
});
onUnmounted(() => {
  clearInterval(ticker);
  window.removeEventListener('keydown', dismissOnEscape);
});

/* Direction-aware scene transition tracking */
const slideDir = ref<'next' | 'prev'>('next');
watch(active, (nextId, prevId) => {
  if (!prevId || nextId === prevId) return;
  const list = nav.value.map(item => item.id);
  const fromIdx = list.indexOf(prevId);
  const toIdx = list.indexOf(nextId);
  if (fromIdx !== -1 && toIdx !== -1) {
    if (fromIdx === list.length - 1 && toIdx === 0 && list.length > 2) slideDir.value = 'next';
    else if (fromIdx === 0 && toIdx === list.length - 1 && list.length > 2) slideDir.value = 'prev';
    else slideDir.value = toIdx >= fromIdx ? 'next' : 'prev';
  }
});

/* Drag-following horizontal swipe + live vertical overlay swipe-down dismiss */
const dragX = ref(0);
const isDragging = ref(false);
const overlayDragY = ref(0);
const overlayDragging = ref(false);
let pointer: { id: number; x: number; y: number } | undefined;

function pointerDown(event: PointerEvent) {
  if (showingA2ui.value || (event.target as Element).closest('.overlay-sheet, hv-a2ui-surface')) return;
  beginDrag(event);
}
function beginDrag(event: PointerEvent) {
  if (!event.isPrimary || (event.target as HTMLElement).closest('button, input, select, textarea, label, [role="slider"], .drawer')) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
}
function pointerMove(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return;
  if (showingA2ui.value) { pointerCancel(); return; }
  const dx = event.clientX - pointer.x;
  const dy = event.clientY - pointer.y;
  if (overlay.value) {
    if (!overlayDragging.value && dy > 10 && dy > Math.abs(dx)) overlayDragging.value = true;
    if (overlayDragging.value) overlayDragY.value = Math.max(0, Math.min(260, dy * 0.72));
    return;
  }
  if (!isDragging.value && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
    isDragging.value = true;
  }
  if (isDragging.value) {
    dragX.value = Math.max(-180, Math.min(180, dx * 0.48));
  }
}
function pointerUp(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return;
  if (showingA2ui.value) { pointerCancel(); return; }
  const x = event.clientX - pointer.x;
  const y = event.clientY - pointer.y;
  pointer = undefined;
  isDragging.value = false;
  dragX.value = 0;
  overlayDragging.value = false;
  overlayDragY.value = 0;
  if (overlay.value && y > 65 && y > Math.abs(x)) send({ type: 'surface.gesture', action: 'dismiss' });
  else if (!overlay.value && Math.abs(x) > 70 && Math.abs(x) > 1.4 * Math.abs(y)) {
    slideDir.value = x < 0 ? 'next' : 'prev';
    send({ type: 'surface.gesture', action: x < 0 ? 'next' : 'prev' });
  }
}
function pointerCancel() {
  pointer = undefined;
  isDragging.value = false;
  dragX.value = 0;
  overlayDragging.value = false;
  overlayDragY.value = 0;
}

function toggleTheme() {
  theme.value = theme.value === 'light' ? 'night' : 'light';
  try { localStorage.setItem('homeview-theme', theme.value); } catch {}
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
function selectScene(sceneId: string) {
  if (connected.value || sceneId === 'clock') send({ type: 'scene.select', sceneId });
}
</script>

<template>
  <main class="surface" :class="[
    scene?.backdrop === 'ambient:study' ? 'study-backdrop' : 'lake-backdrop',
    'theme-' + theme,
    'presence-' + presence,
    'tone-' + effectiveTone,
    { 'is-dragging': isDragging, 'has-overlay': Boolean(overlay || a2uiCard), 'a2ui-open': showingA2ui,
      'has-voice': voiceActive, 'has-top-pill': Boolean(topPill) },
  ]" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerCancel">

    <div class="backdrop-stack" aria-hidden="true">
      <div class="bg-layer bg-lake" :class="{ active: scene?.backdrop !== 'ambient:study' }"></div>
      <div class="bg-layer bg-study" :class="{ active: scene?.backdrop === 'ambient:study' && effectiveTone !== 'amber' }"></div>
      <div class="bg-layer bg-amber" :class="{ active: scene?.backdrop === 'ambient:study' && effectiveTone === 'amber' }"></div>
    </div>
    <canvas ref="washCanvas" class="album-wash-canvas" :class="{ visible: washReady }" aria-hidden="true"></canvas>
    <div class="album-wash-veil" :class="{ visible: washReady }" aria-hidden="true"></div>
    <div class="grain-layer" aria-hidden="true"></div>
    <div class="presence-veil" aria-hidden="true"></div>

    <!-- Discreet Top-Left Corner Triggers (quiet at rest, revealed on hover / ?debug=1 / near / drawer open) -->
    <div class="corner-controls" :class="{ revealed: debugQuery || debug || agentPanel }">
      <button v-if="features.agent" type="button" class="corner-btn" :aria-expanded="agentPanel"
        @click="agentPanel = !agentPanel; debug = false">助手</button>
      <button v-if="features.voice && connected" type="button" class="corner-btn corner-voice"
        @click="agentPanelRef?.triggerRecord()">语音</button>
      <button type="button" class="corner-btn" :aria-label="theme === 'light' ? '切换夜间模式' : '切换日间模式'"
        @click="toggleTheme">{{ theme === 'light' ? '日间' : '夜间' }}</button>
      <button type="button" class="corner-btn icon-only" aria-label="调试控制" :aria-expanded="debug"
        @click="debug = !debug; agentPanel = false">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.6"/><circle cx="15" cy="17" r="2.6"/></svg>
      </button>
    </div>

    <Transition name="pill">
      <div v-if="!connected" class="offline-chip" role="status">离线 · 本地时钟</div>
    </Transition>
    <Transition name="pill">
      <aside v-if="connected && notification" class="agent-notification" :data-urgency="notification.urgency"
        aria-label="助手通知">
        <div class="agent-notification-content" role="status">
          <strong v-if="notification.title">{{ notification.title }}</strong>
          <p>{{ notification.text }}</p>
        </div>
        <button class="sheet-close" type="button" aria-label="关闭通知" @click="dismissNotification">×</button>
      </aside>
    </Transition>

    <!-- Underlying Full-Bleed Stage -->
    <div class="stage-wrapper" :inert="showingA2ui">
      <!-- Top-Right Background Activity / Music Micro-Pill -->
      <Transition name="pill">
        <button v-if="topPill && connected && !notification" type="button" class="top-pill"
          @click="topPill.kind === 'music' ? selectScene('music') : undefined">
          <img v-if="topPill.kind === 'music' && topPill.cover" :src="topPill.cover" alt="" />
          <span v-if="topPill.kind === 'music'" class="eq-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <span class="pill-text">{{ topPill.text }}</span>
        </button>
      </Transition>

      <section class="canvas" :aria-label="scene?.label ?? '时钟'"
        :style="dragX ? { transform: `translate3d(${dragX}px, 0, 0) scale(${1 - Math.abs(dragX) / 2600})` } : undefined">

        <Transition :name="'scene-' + slideDir">
          <div :key="active" class="scene-layer">
            <!-- Clock Scene: Pure Live XML left + Unified Liquid Glass Ambient Companion right -->
            <div v-if="active === 'clock'" class="clock-stage" :class="{ 'has-companion': showClockCompanion }">
              <div class="clock-primary">
                <template v-if="scene">
                  <Primitive v-for="(node, index) in scene.children" :key="scene.id + '-' + index"
                    v-bind="{ node, readings, now, clock, busy: busy || !connected, commandReceipt: commandLabel }"
                    @command="invoke" />
                </template>
                <div v-else class="stack gap-sm direction-column">
                  <p class="text text-clock">{{ clock.time }}</p>
                  <p class="text text-body">{{ clock.date }}</p>
                </div>
              </div>

              <aside v-if="showClockCompanion" class="clock-companion glass" aria-label="环境与媒体概览">
                <button v-if="hasAirCompanion" type="button" class="companion-zone" @click="selectScene('study')">
                  <div class="companion-head">
                    <span class="companion-head-left">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.59 4.59A2 2 0 1 1 11 8H2m10.59 11.41A2 2 0 1 0 14 16H2m15.73-8.27A2.5 2.5 0 1 1 19.5 12H2"/></svg>
                      <span>客厅环境</span>
                    </span>
                    <span class="status-pill" :class="co2Elevated ? 'amber' : 'sage'">
                      {{ co2Elevated ? 'CO₂ 偏高' : '空气清新' }}
                    </span>
                  </div>
                  <div class="companion-stats">
                    <div class="companion-stat">
                      <span class="companion-stat-val">{{ co2Display }}<span>ppm</span></span>
                      <span class="companion-stat-lbl">二氧化碳</span>
                    </div>
                    <div class="companion-stat">
                      <span class="companion-stat-val">{{ tempDisplay }}<span>°C</span></span>
                      <span class="companion-stat-lbl">温度</span>
                    </div>
                    <div class="companion-stat">
                      <span class="companion-stat-val">{{ humDisplay }}<span>%</span></span>
                      <span class="companion-stat-lbl">湿度</span>
                    </div>
                  </div>
                </button>

                <div v-if="hasAirCompanion && hasMediaCompanion" class="companion-divider"></div>

                <button v-if="hasMediaCompanion" type="button" class="companion-zone" @click="selectScene('music')">
                  <div class="companion-music">
                    <img v-if="mediaCover" class="companion-cover" :src="mediaCover" alt="" />
                    <div v-else class="companion-cover companion-cover-empty" aria-hidden="true">♪</div>
                    <div class="companion-music-meta">
                      <span class="companion-music-kicker">
                        <span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i></span>
                        <span>正在播放</span>
                      </span>
                      <span class="companion-music-title">{{ mediaTitle }}</span>
                      <span v-if="mediaArtist" class="companion-music-artist">{{ mediaArtist }}</span>
                    </div>
                  </div>
                </button>
              </aside>
            </div>

            <!-- All Other Scenes: 100% Generic Live XML Primitive Renderer -->
            <template v-else-if="scene">
              <Primitive v-for="(node, index) in scene.children" :key="scene.id + '-' + index"
                v-bind="{ node, readings, now, clock, busy: busy || !connected, commandReceipt: commandLabel }"
                @command="invoke" />
            </template>
          </div>
        </Transition>
      </section>

      <!-- Whisper-Thin Bottom Page Indicator Dots -->
      <nav class="page-dots" aria-label="场景切换">
        <button v-for="item in nav" :key="item.id" type="button" :aria-label="item.label"
          :aria-current="item.id === active ? 'page' : undefined"
          :disabled="!connected && item.id !== 'clock'" @click="selectScene(item.id)">
          <span></span>
        </button>
      </nav>
    </div>

    <!-- Local temporary window hint and Agent overlay share the sheet layout. -->
    <Transition name="fade">
      <div v-if="overlay" class="overlay-scrim" @click="send({ type: 'surface.gesture', action: 'dismiss' })"></div>
      <div v-else-if="a2uiCard" class="overlay-scrim" @click="dismissA2ui"></div>
    </Transition>
    <Transition name="sheet">
      <aside v-if="overlay" class="overlay-sheet" :class="{ 'sheet-dragging': overlayDragging }"
        :style="overlayDragY ? { transform: `translate3d(-50%, ${overlayDragY}px, 0)`, opacity: Math.max(0.35, 1 - overlayDragY / 260) } : undefined"
        aria-label="临时卡片" @pointerdown="beginDrag">
        <div class="ttl-bar" :style="{ width: overlayTtlPct + '%' }"></div>
        <div v-if="hasTouch" class="sheet-grabber" aria-hidden="true"></div>
        <div class="sheet-top">
          <span class="sheet-meta">
            <span>{{ overlay.label }}</span>
            <template v-if="hasTouch">
              <span style="opacity:0.4">·</span>
              <span style="opacity:0.65">向下轻扫关闭</span>
            </template>
          </span>
          <button type="button" class="sheet-close" aria-label="关闭卡片"
            @click="send({ type: 'surface.gesture', action: 'dismiss' })">×</button>
        </div>
        <div class="overlay-body">
          <Primitive v-for="(node, index) in overlay.children" :key="overlay.id + '-' + index"
            v-bind="{ node, readings, now, clock, busy, commandReceipt: commandLabel }" @command="invoke" />
        </div>
      </aside>
      <aside v-else-if="a2uiCard" class="overlay-sheet a2ui-sheet" role="dialog" aria-label="助手卡片">
        <div class="sheet-top">
          <span class="sheet-meta">
            助手
            <span v-if="a2uiPending" role="status">正在更新…</span>
            <span v-else-if="a2uiError" role="status">{{ a2uiError }}</span>
          </span>
          <button ref="a2uiClose" type="button" class="sheet-close" aria-label="关闭卡片" @click="dismissA2ui">×</button>
        </div>
        <div class="overlay-body" :aria-busy="a2uiPending">
          <hv-a2ui-surface data-theme="homeview" :surface.prop="a2uiCard"></hv-a2ui-surface>
        </div>
      </aside>
    </Transition>

    <!-- Ambient Voice Layer + Collapsible Ask Drawer -->
    <AgentPanel ref="agentPanelRef" :open="agentPanel" :enabled="connected" :voice="features.voice"
      :request-id="agent?.requestId" :status="agent?.status" :phase="agent?.phase" :tool-name="agent?.toolName"
      :answer="agent?.text" :speech="agent?.speech" :on-audio="onAgentAudio" :notification="notification" :wake-state="voiceState"
      :artifact-message="artifactMessage"
      :rollback="features.artifacts && scenes.some(record => record.ast.id === active && record.source === 'agent')"
      @send="ask" @cancel="cancelAgent" @rollback="rollback"
      @voice-active="voiceActive = $event"
      @playback-change="(active, requestId) => send({ type: 'voice.playback', active, ...(requestId && { requestId }) })" />

    <!-- Collapsible Liquid Glass Debug Drawer -->
    <Transition name="drawer">
      <aside v-if="debug" class="drawer" aria-label="调试控制">
        <h2>表面调试</h2>
        <div class="drawer-meta" role="status">
          <span>{{ connected ? (airSource === 'mock' ? '模拟运行态' : '实时传感器') : '离线 · 本地时钟' }}</span>
          <span>{{ id }}</span>
        </div>
        <label>数据场景
          <select :value="fixture" :disabled="!connected || airSource !== 'mock'" @change="loadFixture">
            <option value="clear">空气清新</option>
            <option value="window_closed">CO₂ 偏高</option>
            <option value="stale">数据已过期</option>
            <option value="unknown">传感器缺失</option>
          </select>
        </label>
        <label>存在状态
          <select :value="presence" :disabled="!connected" @change="choosePresence">
            <option value="absent">离开 (absent)</option>
            <option value="ambient">余光 (ambient)</option>
            <option value="near">近场 (near)</option>
          </select>
        </label>
        <div class="drawer-grid">
          <button type="button" class="drawer-btn" :disabled="!connected" @click="send({ type: 'debug.event' })">触发临时卡片</button>
          <button type="button" class="drawer-btn" :disabled="!connected" @click="send({ type: 'debug.gap' })">注入序列缺口</button>
          <button type="button" class="drawer-btn" :aria-pressed="slow" @click="toggleDelay">850 ms 延迟</button>
          <button type="button" class="drawer-btn" :aria-pressed="forcedOffline" @click="toggleOffline">
            {{ forcedOffline ? '重新连接' : '模拟断网' }}
          </button>
          <button type="button" class="drawer-btn" :aria-pressed="theme === 'night'" @click="toggleTheme">
            {{ theme === 'night' ? '切回日间浅雾' : '切换夜间暗雾' }}
          </button>
        </div>
        <p role="status">重同步次数 {{ recovered }}</p>
      </aside>
    </Transition>
  </main>
</template>
