import { Buffer } from 'node:buffer';
import { SaxesParser } from 'saxes';
import { sceneAst } from '@homeview/protocol';
import type { SceneAST, SceneNode } from '@homeview/protocol';

const tags = new Set(['Scene', 'Split', 'Stack', 'Artwork', 'Text', 'Metric',
  'Sparkline', 'Progress', 'Slider', 'Scrubber', 'ActionRow', 'Button']);
const numeric = new Set(['maxLines', 'min', 'max', 'step', 'value']);
const decimal = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;

export const signalTypes = {
  '$media.status': 'string',
  '$media.title': 'string',
  '$media.artist': 'string',
  '$media.reported_label': 'string',
  '$media.cover': 'artwork',
  '$clock.time': 'string',
  '$clock.date': 'string',
  '$air.co2': 'number',
  '$air.co2_series': 'series',
  '$air.pm25': 'number',
  '$air.temperature': 'number',
  '$air.humidity': 'number',
  '$air.updated_label': 'string',
  '$air.summary': 'string',
  '$air.fan_speed': 'number',
} as const;

interface Element {
  kind: string;
  attrs: Record<string, string | number>;
  children: unknown[];
  text: string;
}

export function parseScene(xml: string): { ast: SceneAST; bindings: string[] } {
  if (Buffer.byteLength(xml) > 16_384) throw new Error('Scene exceeds 16 KiB');
  const parser = new SaxesParser({ xmlns: false });
  const stack: Element[] = [];
  let root: unknown;
  let nodes = 0;
  const unsupported = () => { throw new Error('Unsupported XML construct'); };
  parser.on('doctype', unsupported);
  parser.on('processinginstruction', unsupported);
  parser.on('cdata', unsupported);
  parser.on('error', () => { throw new Error('Malformed scene XML'); });
  parser.on('opentag', tag => {
    if (!tags.has(tag.name) || (tag.name === 'Scene') !== (stack.length === 0)) {
      throw new Error('Unsupported scene element');
    }
    if (++nodes > 64 || stack.length >= 8) throw new Error('Scene structure exceeds limits');
    const attrs: Element['attrs'] = Object.create(null);
    for (const [key, raw] of Object.entries(tag.attributes)) {
      if (!/^[a-z][a-zA-Z]*$/.test(key) || ['kind', 'children', 'text', 'schemaVersion'].includes(key)) {
        throw new Error('Unsupported attribute');
      }
      attrs[key] = numeric.has(key) && decimal.test(raw) ? Number(raw) : raw;
    }
    stack.push({ kind: tag.name, attrs, children: [], text: '' });
  });
  parser.on('text', text => {
    const node = stack.at(-1);
    if (node) node.text += text;
  });
  parser.on('closetag', () => {
    const node = stack.pop()!;
    const entry: Record<string, unknown> = { kind: node.kind, ...node.attrs };
    const text = node.text.trim();
    if (text && node.kind !== 'Text') throw new Error('Only Text accepts literal content');
    if (text) entry.text = text;
    if (node.children.length) entry.children = node.children;
    const parent = stack.at(-1);
    if (parent) parent.children.push(entry);
    else root = { ...entry, schemaVersion: 1 };
  });
  parser.write(xml).close();
  const result = sceneAst.safeParse(root);
  if (!result.success) throw new Error('Scene violates the Live XML schema');
  const bindings = new Set<string>();
  function requireSignal(path: string | number, kind: 'string' | 'number' | 'series' | 'artwork') {
    if (typeof path === 'number') return;
    if (signalTypes[path as keyof typeof signalTypes] !== kind) throw new Error('Unknown or incompatible binding');
    bindings.add(path);
  }
  function visit(node: SceneNode) {
    if ('children' in node) node.children.forEach(visit);
    if (node.kind === 'Text' && node.bind) requireSignal(node.bind, 'string');
    if (node.kind === 'Artwork' && node.bind) requireSignal(node.bind, 'artwork');
    if (node.kind === 'Sparkline') requireSignal(node.data, 'series');
    if ('value' in node) requireSignal(node.value, 'number');
    if (node.kind === 'Slider' && node.value !== '$air.fan_speed') throw new Error('Slider must bind its command output');
  }
  result.data.children.forEach(visit);
  return { ast: result.data, bindings: [...bindings].sort() };
}

export function parseReadOnlyScene(xml: string) {
  const parsed = parseScene(xml);
  function visit(node: SceneNode) {
    if (node.kind === 'Slider' || node.kind === 'Button' || node.kind === 'ActionRow') {
      throw new Error('Agent scenes are read-only');
    }
    if ('children' in node) node.children.forEach(visit);
  }
  parsed.ast.children.forEach(visit);
  return parsed;
}
