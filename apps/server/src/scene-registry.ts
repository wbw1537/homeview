import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SceneRecord } from '@homeview/protocol';
import { parseScene } from './live-xml';

export async function loadScenes(directory: string) {
  const seeds = new Map<string, ReturnType<typeof parseScene>>();
  for (const name of (await readdir(directory)).sort()) {
    if (!name.endsWith('.xml')) continue;
    const xml = await readFile(join(directory, name), 'utf8');
    const scene = parseScene(xml);
    if (seeds.has(scene.ast.id)) throw new Error('Duplicate scene id');
    seeds.set(scene.ast.id, scene);
  }
  const pinned: SceneRecord[] = [];
  for (const scene of seeds.values()) {
    if (scene.ast.mode === 'pinned') pinned.push({ ...scene, source: 'fixture', revision: 1,
      targets: [], lifecycle: { mode: 'pinned' } });
  }
  if (pinned.length > 16 || pinned[0]?.ast.id !== 'clock') throw new Error('Expected clock as the first pinned scene');
  const windowScene = seeds.get('window_hint');
  if (!windowScene || windowScene.ast.mode !== 'temporary') throw new Error('Missing temporary demo scene');
  return { pinned, windowScene };
}
