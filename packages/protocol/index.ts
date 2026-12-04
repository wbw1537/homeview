import { z } from 'zod';
import type { A2uiActionMessage } from '@homeview/a2ui-kit';

export const surfaceId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/);
const sceneId = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const signal = z.string().regex(/^\$[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/).max(80);
export const artwork = z.literal('/art/lake.webp');
export const artworkUrl = z.union([artwork, z.string().regex(/^\/api\/artwork\/[a-f0-9]{32}$/)]);
export const commands = z.enum(['cmd:air.set_fan_speed', 'cmd:air.reset_fan']);
const tone = z.enum(['neutral', 'cyan', 'amber', 'rose']);
const backdrop = z.enum(['ambient:lake', 'ambient:study']);
const mode = z.enum(['pinned', 'temporary']);
const presence = z.enum(['absent', 'ambient', 'near']);
const ratio = z.enum(['40:60', '50:50', '60:40']);
const gap = z.enum(['sm', 'md', 'lg']);
const align = z.enum(['start', 'center', 'end', 'stretch']);
const variant = z.enum(['plain', 'glass']);
const range = { min: z.number().finite(), max: z.number().finite() };
const label = z.string().min(1).max(90);
const value = z.union([z.number().finite(), signal]);
const sliderHandle = z.literal('cmd:air.set_fan_speed');
const buttonHandle = z.literal('cmd:air.reset_fan');

const leaf = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('Artwork'), src: artwork.optional(), bind: signal.optional(), alt: label }),
  z.strictObject({ kind: z.literal('Text'), role: z.enum(['clock', 'eyebrow', 'title', 'body', 'caption']),
    maxLines: z.number().int().min(1).max(4).default(2), text: z.string().min(1).max(400).optional(), bind: signal.optional() }),
  z.strictObject({ kind: z.literal('Metric'), value, unit: z.enum(['ppm', 'µg/m³', '°C', '%']), label }),
  z.strictObject({ kind: z.literal('Sparkline'), data: signal, label }),
  z.strictObject({ kind: z.literal('Progress'), value, label, ...range }),
  z.strictObject({ kind: z.literal('Slider'), value: signal, label, onChange: sliderHandle, step: z.number().finite().positive(), ...range }),
  z.strictObject({ kind: z.literal('Scrubber'), value, label, ...range }),
  z.strictObject({ kind: z.literal('Button'), label, onPress: buttonHandle }),
]).superRefine((node, ctx) => {
  if (node.kind === 'Artwork' && (node.src === undefined) === (node.bind === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Artwork requires exactly one of src or bind' });
  }
  if (node.kind === 'Text' && (node.text === undefined) === (node.bind === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Text requires exactly one of literal content or bind' });
  }
  if ('min' in node && (node.max <= node.min || !Number.isFinite(node.max - node.min)
    || (typeof node.value === 'number' && (node.value < node.min || node.value > node.max)))) {
    ctx.addIssue({ code: 'custom', message: 'Invalid range' });
  }
  if (node.kind === 'Slider' && (node.min !== 0 || node.max !== 100 || node.step !== 5)) {
    ctx.addIssue({ code: 'custom', message: 'Slider bounds must match its command schema' });
  }
});
export type Leaf = z.infer<typeof leaf>;
type Button = Extract<Leaf, { kind: 'Button' }>;
export type SceneNode = Leaf | { kind: 'Split'; ratio: z.infer<typeof ratio>; children: SceneNode[] }
  | { kind: 'Stack'; gap: z.infer<typeof gap>; align: z.infer<typeof align>;
    direction: 'row' | 'column'; variant: z.infer<typeof variant>; children: SceneNode[] }
  | { kind: 'ActionRow'; children: Button[] };

const button = z.strictObject({ kind: z.literal('Button'), label, onPress: buttonHandle });
const sceneNode: z.ZodType<SceneNode> = z.lazy(() => z.union([
  z.strictObject({ kind: z.literal('Split'), ratio, children: z.array(sceneNode).length(2) }),
  z.strictObject({ kind: z.literal('Stack'), gap: gap.default('md'), align: align.default('stretch'),
    direction: z.enum(['row', 'column']).default('column'), variant: variant.default('plain'),
    children: z.array(sceneNode).min(1).max(12) }),
  z.strictObject({ kind: z.literal('ActionRow'), children: z.array(button).min(1).max(3) }),
  leaf,
]));
export const sceneAst = z.strictObject({
  kind: z.literal('Scene'), schemaVersion: z.literal(1), id: sceneId, label,
  tone, backdrop, mode, children: z.array(sceneNode).min(1).max(8),
});
export type SceneAST = z.infer<typeof sceneAst>;
const lifecycle = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('pinned') }),
  z.strictObject({ mode: z.literal('temporary'), expiresAt: z.number().int().positive(), dismissible: z.literal(true) }),
]);
export const sceneRecord = z.strictObject({
  ast: sceneAst,
  revision: z.number().int().positive(),
  source: z.enum(['fixture', 'agent']),
  bindings: z.array(signal).max(64),
  targets: z.array(surfaceId).max(1),
  lifecycle,
}).refine(record => record.ast.mode === record.lifecycle.mode
  && record.targets.length === (record.ast.mode === 'pinned' ? 0 : 1));
export type SceneRecord = z.infer<typeof sceneRecord>;

const reading = z.strictObject({
  value: z.union([z.number().finite(), z.string().max(400), z.array(z.number().finite()).min(2).max(120)]),
  source: z.enum(['mock', 'navidrome', 'homeassistant']),
  observedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative().optional(),
});
export type Reading = z.infer<typeof reading>;
const readings = z.record(z.string().regex(/^(?:air|media)\.[a-z_][a-z0-9_]*$/).max(60), reading);
const seq = z.number().int().nonnegative();
export const fixture = z.enum(['clear', 'window_closed', 'stale', 'unknown']);
export type Fixture = z.infer<typeof fixture>;
export type Presence = z.infer<typeof presence>;

export const agentPhase = z.enum(['queued', 'thinking', 'tool_start', 'tool_end']);
export const agentAudio = z.strictObject({
  mime: z.enum(['audio/mpeg', 'audio/wav']), data: z.string().min(1).max(2_800_000),
});
export const agentNotification = z.strictObject({
  id: z.string().min(1).max(80), urgency: z.enum(['low', 'normal', 'critical']),
  title: z.string().max(120).optional(), text: z.string().max(1500), audio: agentAudio.optional(),
  createdAt: z.number().int().positive(),
});
export const voiceState = z.strictObject({
  type: z.literal('voice.state'),
  state: z.enum(['idle', 'listening', 'transcribing']),
  keyword: z.string().max(80).optional(),
  partial: z.string().max(2000).optional(),
  transcript: z.string().max(2000).optional(),
  requestId: z.uuid().optional(),
});

const a2uiId = z.string().min(1).max(120);
const a2uiVersion = z.literal('1.0');
export const maxA2uiBytes = 256 * 1024;
const encoder = new TextEncoder();

function boundedJson(value: unknown, maxBytes: number) {
  // Check depth and a lower bound on size before serializing untrusted JSON.
  let remaining = maxBytes;
  function visit(item: unknown, depth: number): boolean {
    if (depth > 16 || --remaining < 0) return false;
    if (typeof item === 'string') return (remaining -= item.length) >= 0;
    if (item === null || typeof item === 'boolean') return true;
    if (typeof item === 'number') return Number.isFinite(item);
    if (Array.isArray(item)) return item.every(child => visit(child, depth + 1));
    if (!item || typeof item !== 'object' || Object.getPrototypeOf(item) !== Object.prototype) return false;
    for (const key of Object.keys(item)) {
      if (!visit(key, depth + 1) || !visit((item as Record<string, unknown>)[key], depth + 1)) return false;
    }
    return true;
  }
  return visit(value, 0) && encoder.encode(JSON.stringify(value)).length <= maxBytes;
}

const a2uiComponents = z.array(z.looseObject({ id: a2uiId, component: a2uiId.optional() })).max(128);
const a2uiMessage = z.union([
  z.strictObject({ version: a2uiVersion, createSurface: z.looseObject({
    surfaceId: a2uiId, catalogId: z.string().min(1).max(256).optional(), components: a2uiComponents.optional(),
  }) }),
  z.strictObject({ version: a2uiVersion, updateComponents: z.looseObject({ surfaceId: a2uiId, components: a2uiComponents }) }),
  z.strictObject({ version: a2uiVersion, updateDataModel: z.looseObject({
    surfaceId: a2uiId, path: z.string().max(1024).optional(), value: z.unknown(),
  }).refine(operation => Object.hasOwn(operation, 'value')) }),
  z.strictObject({ version: a2uiVersion, deleteSurface: z.strictObject({ surfaceId: a2uiId }) }),
]);
export const a2uiMessages = z.array(z.unknown()).max(256)
  .refine(messages => boundedJson(messages, maxA2uiBytes))
  .pipe(z.array(a2uiMessage));

type KitAction = A2uiActionMessage['action'];
// The renderer always supplies context. Surface clients may omit it on the wire.
export type A2uiActionInput = Omit<A2uiActionMessage, 'action'> & {
  action: Omit<KitAction, 'context'> & Partial<Pick<KitAction, 'context'>>;
};
const a2uiAction = z.strictObject({
  version: a2uiVersion,
  action: z.strictObject({
    name: a2uiId, surfaceId: a2uiId, sourceComponentId: a2uiId,
    timestamp: z.iso.datetime({ offset: true }).max(64),
    context: z.record(z.string(), z.unknown()).refine(context => boundedJson(context, 8192)).optional(),
    userMessage: z.string().max(500).optional(),
  }),
}) satisfies z.ZodType<A2uiActionInput>;
const a2uiDismiss = z.strictObject({ type: z.literal('a2ui.dismiss'), surfaceId: a2uiId.optional() });

export const clientMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('surface.hello'), surfaceId, touch: z.boolean() }),
  z.strictObject({ type: z.literal('state.resync') }),
  z.strictObject({ type: z.literal('surface.presence'), state: presence }),
  z.strictObject({ type: z.literal('surface.gesture'), action: z.enum(['next', 'prev', 'dismiss']) }),
  z.strictObject({ type: z.literal('scene.select'), sceneId }),
  z.strictObject({ type: z.literal('debug.fixture'), fixture }),
  z.strictObject({ type: z.literal('debug.event') }),
  z.strictObject({ type: z.literal('debug.gap') }),
  z.strictObject({ type: z.literal('agent.input'), requestId: z.uuid(),
    text: z.string().trim().min(1).max(2000), request: z.literal('temporary'),
    inputMode: z.enum(['text', 'speech']).optional(), interrupt: z.boolean().optional() }),
  z.strictObject({ type: z.literal('agent.cancel'), requestId: z.uuid() }),
  z.strictObject({ type: z.literal('a2ui.action'), requestId: z.uuid(), a2uiAction, text: z.string().trim().min(1).max(2000).optional() }),
  a2uiDismiss,
  z.strictObject({ type: z.literal('artifact.rollback'), sceneId, requestId: z.uuid() }),
  z.strictObject({ type: z.literal('command.invoke'), requestId: z.uuid(), command: commands, payload: z.unknown().optional() }),
  z.strictObject({ type: z.literal('voice.playback'), active: z.boolean(), requestId: z.uuid().optional() }),
]);
export type ClientMessage = z.infer<typeof clientMessage>;

export const serverMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('surface.welcome'), surfaceId, stateSeq: seq, activeSceneId: sceneId,
    presence, airSource: z.enum(['mock', 'homeassistant']), agent: z.boolean(), artifacts: z.boolean(), voice: z.boolean(), scenes: z.array(sceneRecord).max(24), temporary: sceneRecord.nullable() }),
  z.strictObject({ type: z.literal('state.snapshot'), seq, values: readings, fixture }),
  z.strictObject({ type: z.literal('state.patch'), seq, values: readings }),
  z.strictObject({ type: z.literal('scene.catalog'), scenes: z.array(sceneRecord).max(24), activeSceneId: sceneId }),
  z.strictObject({ type: z.literal('agent.status'), requestId: z.uuid(),
    phase: agentPhase, tool: z.string().max(120).optional() }),
  z.strictObject({ type: z.literal('agent.delta'), requestId: z.uuid(), delta: z.string().max(4000) }),
  agentAudio.extend({ type: z.literal('agent.audio'), requestId: z.uuid(), seq }),
  agentNotification.extend({ type: z.literal('agent.notification') }),
  voiceState,
  z.strictObject({ type: z.literal('agent.result'), requestId: z.uuid(),
    status: z.enum(['thinking', 'succeeded', 'failed', 'cancelled']),
    text: z.string().max(3000).optional(), speech: z.string().max(500).optional() }),
  z.strictObject({ type: z.literal('a2ui.upsert'), surfaceId: a2uiId, messages: a2uiMessages,
    expiresAt: z.number().int().positive(), dismissible: z.literal(true) }),
  a2uiDismiss,
  z.strictObject({ type: z.literal('artifact.result'), requestId: z.uuid(), ok: z.boolean(), text: z.string().max(130) }),
  z.strictObject({ type: z.literal('scene.activate'), sceneId }),
  z.strictObject({ type: z.literal('scene.upsert'), scene: sceneRecord }),
  z.strictObject({ type: z.literal('scene.dismiss'), sceneId }),
  z.strictObject({ type: z.literal('attention.pill'), label, expiresAt: z.number().int().positive() }),
  z.strictObject({ type: z.literal('surface.presence'), state: presence }),
  z.strictObject({ type: z.literal('command.result'), requestId: z.uuid(),
    status: z.enum(['accepted', 'succeeded', 'failed']), error: z.string().max(120).optional() }),
]);
export type ServerMessage = z.infer<typeof serverMessage>;
