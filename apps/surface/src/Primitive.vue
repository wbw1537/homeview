<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { artworkUrl, type Reading, type SceneNode } from '@homeview/protocol';

const props = defineProps<{
  node: SceneNode;
  readings: Record<string, Reading>;
  now: number;
  clock: { time: string; date: string };
  busy: boolean;
  commandReceipt?: string;
}>();
const emit = defineEmits<{ command: [handle: 'cmd:air.set_fan_speed' | 'cmd:air.reset_fan', value?: number] }>();

const gradId = 'spark-' + useId();

function read(path: string) {
  return props.readings[path.slice(1)];
}

function humanizeStatus(raw: string): string {
  switch (raw) {
    case 'Mock sensor readings': return '当前读数';
    case 'Home Assistant readings': return '客厅传感器在线';
    case 'Some Home Assistant readings are unavailable': return '部分传感器离线';
    case 'Awaiting readings': return '等待传感器读数';
    case 'Last observed 5 minutes before fixture load': return '5 分钟前更新';
    case 'No playback reported': return '当前未在播放';
    case 'Navidrome is not configured': return '暂无音乐播放';
    case 'Reported by Navidrome': return '正在同步播放状态';
    case 'Report is stale': return '播放状态已过期';
    case 'Reported less than 1 minute ago': return '刚刚更新';
    default: {
      const m = /^Reported (\d+) minutes? ago$/.exec(raw);
      return m ? `${m[1]} 分钟前更新` : raw;
    }
  }
}

const input = computed(() => 'value' in props.node ? props.node.value : undefined);
const numeric = computed(() => {
  const v = input.value;
  if (typeof v === 'number') return v;
  const value = v ? read(v)?.value : undefined;
  return typeof value === 'number' ? value : undefined;
});
const formattedMetric = computed(() => {
  if (props.node.kind !== 'Metric' || numeric.value === undefined) return '—';
  if (props.node.unit === '°C') return numeric.value.toFixed(1);
  return String(Math.round(numeric.value));
});
const stale = computed(() => {
  const path = input.value;
  const reading = typeof path === 'string' ? read(path) : undefined;
  return reading?.expiresAt !== undefined && reading.expiresAt <= props.now;
});
const metricTick = ref(false);
let metricTimer: ReturnType<typeof setTimeout> | undefined;
watch(formattedMetric, (next, prev) => {
  if (prev === undefined || next === prev || next === '—') return;
  metricTick.value = false;
  clearTimeout(metricTimer);
  metricTimer = setTimeout(() => { metricTick.value = true; }, 16);
});
const clockTick = ref(false);
let clockTimer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.node.kind === 'Text' && props.node.bind === '$clock.time' ? props.clock.time : undefined, (next, prev) => {
  if (!prev || next === prev) return;
  clockTick.value = false;
  clearTimeout(clockTimer);
  clockTimer = setTimeout(() => { clockTick.value = true; }, 16);
});
const co2Chip = computed(() => {
  if (props.node.kind !== 'Metric' || props.node.unit !== 'ppm' || stale.value || numeric.value === undefined) return;
  return numeric.value >= 1100
    ? { label: '偏高 · 建议开窗', cls: 'amber' }
    : { label: '空气清新', cls: 'sage' };
});

const text = computed(() => {
  if (props.node.kind !== 'Text') return '';
  if (props.node.bind === '$clock.time') return props.clock.time;
  if (props.node.bind === '$clock.date') return props.clock.date;
  const reading = props.node.bind ? read(props.node.bind) : undefined;
  const value = reading?.value ?? props.node.text;
  if (typeof value !== 'string') return '—';
  return props.node.bind ? humanizeStatus(value) : value;
});
const imageUrl = computed(() => {
  if (props.node.kind !== 'Artwork') return;
  const reading = props.node.bind ? read(props.node.bind) : undefined;
  if (reading?.expiresAt !== undefined && reading.expiresAt <= props.now) return;
  return artworkUrl.safeParse(reading?.value ?? props.node.src).data;
});
const textStale = computed(() => {
  if (props.node.kind !== 'Text' || !props.node.bind) return false;
  const expiry = read(props.node.bind)?.expiresAt;
  return expiry !== undefined && expiry <= props.now;
});

function smoothPath(pts: [number, number][]): string {
  if (pts.length < 2) return '';
  let d = `M${pts[0]![0].toFixed(1)},${pts[0]![1].toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  return d;
}

const spark = computed(() => {
  if (props.node.kind !== 'Sparkline') return;
  const reading = read(props.node.data);
  if (!reading || !Array.isArray(reading.value) || reading.value.length < 2) return;
  const series = reading.value;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const width = 510;
  const pts: [number, number][] = series.map((value, i) => [
    (i / (series.length - 1)) * width,
    138 - ((value - min) / span) * 116,
  ]);
  const line = smoothPath(pts);
  const last = pts[pts.length - 1]!;
  const area = `${line} L${last[0].toFixed(1)},158 L0,158 Z`;
  return {
    line, area, lastX: last[0], lastY: last[1],
    first: Math.round(series[0]!), latest: Math.round(series[series.length - 1]!),
    min: Math.round(min), max: Math.round(max),
    stale: reading.expiresAt !== undefined && reading.expiresAt <= props.now,
  };
});

const readOnlyPct = computed(() => {
  if (props.node.kind !== 'Progress' && props.node.kind !== 'Scrubber') return 0;
  if (numeric.value === undefined) return 0;
  const span = props.node.max - props.node.min;
  if (span <= 0) return 0;
  return Math.max(0, Math.min(100, ((numeric.value - props.node.min) / span) * 100));
});

/* Tactile Recessed Liquid-Glass Slider (pointer drag + keyboard arrows) */
const draft = ref<number>();
const dragging = ref(false);
const trackRef = ref<HTMLElement>();
watch([numeric, () => props.busy], () => {
  if (!dragging.value) draft.value = undefined;
});
const sliderDisabled = computed(() => props.busy || numeric.value === undefined || stale.value);
const sliderValue = computed(() => draft.value ?? numeric.value);
const sliderPct = computed(() => {
  if (props.node.kind !== 'Slider' || sliderValue.value === undefined) return 0;
  return Math.max(0, Math.min(100, ((sliderValue.value - props.node.min) / (props.node.max - props.node.min)) * 100));
});

function snap(raw: number) {
  if (props.node.kind !== 'Slider') return raw;
  const { min, max, step } = props.node;
  const clamped = Math.max(min, Math.min(max, raw));
  return Math.round((clamped - min) / step) * step + min;
}
function valueFromPointer(event: PointerEvent) {
  if (props.node.kind !== 'Slider' || !trackRef.value) return;
  const rect = trackRef.value.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  return snap(props.node.min + ratio * (props.node.max - props.node.min));
}
function onSliderDown(event: PointerEvent) {
  if (props.node.kind !== 'Slider' || sliderDisabled.value || !trackRef.value) return;
  event.stopPropagation();
  dragging.value = true;
  trackRef.value.setPointerCapture(event.pointerId);
  const next = valueFromPointer(event);
  if (next !== undefined) draft.value = next;
}
function onSliderMove(event: PointerEvent) {
  if (!dragging.value) return;
  event.stopPropagation();
  const next = valueFromPointer(event);
  if (next !== undefined) draft.value = next;
}
function onSliderUp(event: PointerEvent) {
  if (!dragging.value || props.node.kind !== 'Slider') return;
  event.stopPropagation();
  dragging.value = false;
  const next = draft.value;
  if (next !== undefined && next !== numeric.value) emit('command', props.node.onChange, next);
  else draft.value = undefined;
}
function onSliderKey(event: KeyboardEvent) {
  if (props.node.kind !== 'Slider' || sliderDisabled.value) return;
  const current = sliderValue.value ?? props.node.min;
  let next: number | undefined;
  if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next = snap(current + props.node.step);
  else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next = snap(current - props.node.step);
  else if (event.key === 'Home') next = props.node.min;
  else if (event.key === 'End') next = props.node.max;
  if (next !== undefined) {
    event.preventDefault();
    if (next !== numeric.value) {
      draft.value = next;
      emit('command', props.node.onChange, next);
    }
  }
}
</script>

<template>
  <div v-if="'children' in node" :class="[
    node.kind.toLowerCase(),
    node.kind === 'Split' ? 'ratio-' + node.ratio.replace(':', '-') : '',
    node.kind === 'Stack' ? ['gap-' + node.gap, 'align-' + node.align, 'direction-' + node.direction, node.variant] : '',
  ]">
    <Primitive v-for="(child, index) in node.children" :key="index"
      v-bind="{ node: child, readings, now, clock, busy, commandReceipt }"
      @command="(handle, value) => emit('command', handle, value)" />
  </div>

  <template v-else-if="node.kind === 'Artwork'">
    <div v-if="imageUrl" class="artwork-frame">
      <img class="artwork" :src="imageUrl" :alt="node.alt" />
    </div>
    <div v-else class="artwork-empty" aria-hidden="true">
      <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/></svg>
    </div>
  </template>

  <component v-else-if="node.kind === 'Text'" :is="node.role === 'title' ? 'h1' : 'p'"
    :class="['text', 'text-' + node.role, 'lines-' + node.maxLines, { 'value-tick': clockTick }]">
    {{ text }}<small v-if="textStale" class="freshness"> · 已过期</small>
  </component>

  <div v-else-if="node.kind === 'Metric'" class="metric" :class="{ stale }">
    <div class="metric-head">
      <span class="metric-label">{{ node.label }}</span>
      <span v-if="co2Chip" class="status-pill" :class="co2Chip.cls">{{ co2Chip.label }}</span>
    </div>
    <div class="metric-reading" :class="{ 'value-tick': metricTick }">{{ formattedMetric }}<span>{{ node.unit }}</span></div>
    <span v-if="stale" class="freshness">已过期</span>
    <span v-else-if="numeric === undefined" class="freshness">暂无数据</span>
  </div>

  <figure v-else-if="node.kind === 'Sparkline'" class="sparkline">
    <figcaption>
      <span class="spark-title">{{ node.label }}</span>
      <span v-if="spark?.stale" class="freshness">已过期</span>
      <span v-else-if="spark" class="spark-range">{{ spark.first }} → {{ spark.latest }}</span>
    </figcaption>
    <template v-if="spark">
      <svg viewBox="0 0 520 160" preserveAspectRatio="xMidYMid meet" role="img"
        :aria-label="'范围 ' + spark.min + ' 至 ' + spark.max">
        <defs>
          <linearGradient :id="gradId" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--spark-stroke)" stop-opacity="0.28" />
            <stop offset="100%" stop-color="var(--spark-stroke)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="0" y1="32" x2="510" y2="32" class="spark-grid" />
        <line x1="0" y1="86" x2="510" y2="86" class="spark-grid" />
        <line x1="0" y1="138" x2="510" y2="138" class="spark-base" />
        <path :d="spark.area" :fill="'url(#' + gradId + ')'" class="spark-area" />
        <path :d="spark.line" class="spark-path" pathLength="100" />
        <circle :cx="spark.lastX" :cy="spark.lastY" r="6" class="spark-dot" />
      </svg>
    </template>
    <p v-else class="freshness">暂无趋势数据</p>
  </figure>

  <div v-else-if="node.kind === 'Slider'" class="slider">
    <div class="slider-head">
      <span class="slider-label">{{ node.label }}</span>
      <output class="slider-value">{{ sliderValue ?? '—' }}%</output>
    </div>
    <div ref="trackRef" class="slider-track" :class="{ dragging }" role="slider"
      :tabindex="sliderDisabled ? -1 : 0" :aria-label="node.label"
      :aria-valuemin="node.min" :aria-valuemax="node.max" :aria-valuenow="sliderValue ?? node.min"
      :aria-disabled="sliderDisabled ? 'true' : undefined"
      @pointerdown="onSliderDown" @pointermove="onSliderMove" @pointerup="onSliderUp"
      @pointercancel="dragging = false" @keydown="onSliderKey">
      <div class="slider-fill" :style="{ width: sliderPct + '%' }"></div>
    </div>
    <Transition name="fade">
      <span v-if="commandReceipt" class="slider-caption" role="status">{{ commandReceipt }}</span>
    </Transition>
  </div>

  <div v-else-if="node.kind === 'Progress' || node.kind === 'Scrubber'" class="read-only">
    <div class="read-only-head">
      <span>{{ node.label }} <small v-if="stale" class="freshness">已过期</small></span>
      <span>{{ numeric !== undefined && numeric >= node.min && numeric <= node.max ? numeric : '—' }}</span>
    </div>
    <div class="read-only-track">
      <div class="read-only-fill" :style="{ width: readOnlyPct + '%' }"></div>
    </div>
  </div>

  <button v-else-if="node.kind === 'Button'" type="button" class="scene-button" :disabled="busy"
    @click="emit('command', node.onPress)">{{ node.label }}</button>
</template>
