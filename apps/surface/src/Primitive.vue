<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { artworkUrl, type Reading, type SceneNode } from '@homeview/protocol';

const props = defineProps<{
  node: SceneNode;
  readings: Record<string, Reading>;
  now: number;
  clock: { time: string; date: string };
  busy: boolean;
}>();
const emit = defineEmits<{ command: [handle: 'cmd:air.set_fan_speed' | 'cmd:air.reset_fan', value?: number] }>();

function read(path: string) {
  return props.readings[path.slice(1)];
}
const input = computed(() => 'value' in props.node ? props.node.value : undefined);
const numeric = computed(() => {
  const v = input.value;
  if (typeof v === 'number') return v;
  const value = v ? read(v)?.value : undefined;
  return typeof value === 'number' ? value : undefined;
});
const stale = computed(() => {
  const path = input.value;
  const reading = typeof path === 'string' ? read(path) : undefined;
  return reading?.expiresAt !== undefined && reading.expiresAt <= props.now;
});
const text = computed(() => {
  if (props.node.kind !== 'Text') return '';
  if (props.node.bind === '$clock.time') return props.clock.time;
  if (props.node.bind === '$clock.date') return props.clock.date;
  const reading = props.node.bind ? read(props.node.bind) : undefined;
  const value = reading?.value ?? props.node.text;
  return typeof value === 'string' ? value : '—';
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
const spark = computed(() => {
  if (props.node.kind !== 'Sparkline') return;
  const reading = read(props.node.data);
  if (!reading || !Array.isArray(reading.value)) return;
  const series = reading.value;
  const min = Math.min(...series);
  const max = Math.max(...series);
  const span = max - min || 1;
  const points = series.map((value, i) => [(i / (series.length - 1)) * 400, 94 - ((value - min) / span) * 83]);
  return { points: points.map(point => point.join(',')).join(' '), min, max,
    stale: reading.expiresAt !== undefined && reading.expiresAt <= props.now };
});

const draft = ref<number>();
watch([numeric, () => props.busy], () => { draft.value = undefined; });
function commit(event: Event) {
  if (props.node.kind !== 'Slider') return;
  const value = Number((event.target as HTMLInputElement).value);
  if (value !== numeric.value) emit('command', props.node.onChange, value);
  draft.value = undefined;
}
</script>

<template>
  <div v-if="'children' in node" :class="[
    node.kind.toLowerCase(),
    node.kind === 'Split' ? 'ratio-' + node.ratio.replace(':', '-') : '',
    node.kind === 'Stack' ? ['gap-' + node.gap, 'align-' + node.align, 'direction-' + node.direction, node.variant] : '',
  ]">
    <Primitive v-for="(child, index) in node.children" :key="index" v-bind="{ node: child, readings, now, clock, busy }"
      @command="(handle, value) => emit('command', handle, value)" />
  </div>
  <template v-else-if="node.kind === 'Artwork'">
    <img v-if="imageUrl" class="artwork" :src="imageUrl" :alt="node.alt" />
  </template>
  <component v-else-if="node.kind === 'Text'" :is="node.role === 'title' ? 'h1' : 'p'"
    :class="['text', 'text-' + node.role, 'lines-' + node.maxLines]">{{ text }}<small v-if="textStale" class="freshness"> · Stale</small></component>
  <div v-else-if="node.kind === 'Metric'" class="metric" :class="{ stale }">
    <div class="metric-label">{{ node.label }}</div>
    <div class="metric-reading">{{ numeric ?? '—' }} <span>{{ node.unit }}</span></div>
    <span v-if="stale" class="freshness">Stale</span>
    <span v-else-if="numeric === undefined" class="freshness">Unknown</span>
  </div>
  <figure v-else-if="node.kind === 'Sparkline'" class="sparkline">
    <figcaption>{{ node.label }} <span v-if="spark?.stale" class="freshness">Stale</span></figcaption>
    <template v-if="spark">
      <svg viewBox="0 0 400 107" preserveAspectRatio="none" role="img" :aria-label="'Range ' + spark.min + ' to ' + spark.max">
        <path d="M0 27H400 M0 63H400 M0 100H400" class="spark-grid" />
        <polygon :points="'0,107 ' + spark.points + ' 400,107'" class="spark-fill" />
        <polyline :points="spark.points" class="spark-path" vector-effect="non-scaling-stroke" />
      </svg>
      <div class="spark-axis"><span>Earlier</span><span>Latest sample</span></div>
    </template>
    <p v-else class="freshness">No readings</p>
  </figure>
  <label v-else-if="node.kind === 'Slider'" class="slider">
    <span>{{ node.label }} <output>{{ draft ?? numeric ?? '—' }}%</output></span>
    <input type="range" :min="node.min" :max="node.max" :step="node.step" :value="draft ?? numeric ?? node.min"
      :disabled="busy || numeric === undefined || stale"
      @input="draft = Number(($event.target as HTMLInputElement).value)" @change="commit" />
  </label>
  <label v-else-if="node.kind === 'Progress' || node.kind === 'Scrubber'" class="read-only">
    <span>{{ node.label }} <small v-if="stale">Stale</small></span>
    <progress :max="node.max - node.min"
      :value="numeric === undefined || numeric < node.min || numeric > node.max ? undefined : numeric - node.min" />
    <span>{{ numeric !== undefined && numeric >= node.min && numeric <= node.max ? numeric : 'Unknown' }}</span>
  </label>
  <button v-else-if="node.kind === 'Button'" type="button" class="scene-button" :disabled="busy"
    @click="emit('command', node.onPress)">{{ node.label }}</button>
</template>
