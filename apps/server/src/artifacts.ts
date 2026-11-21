import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import type { SceneRecord } from '@homeview/protocol';
import { parseReadOnlyScene } from './live-xml';

const history = z.array(z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/), active: z.number().int().nonnegative(),
  revisions: z.array(z.strictObject({ number: z.number().int().positive(), xml: z.string().max(16_384) })).min(1).max(8),
})).max(8);
type History = z.infer<typeof history>;

export async function loadArtifacts(directory: string | undefined, reserved: Set<string>) {
  if (!directory) return;
  if (!isAbsolute(directory)) throw new Error('Artifact directory must be absolute');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'scenes.json');
  let saved: History = [];
  try {
    const raw = await readFile(file, 'utf8');
    if (Buffer.byteLength(raw) > 1_100_000) throw new Error('Artifact history is too large');
    saved = history.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Invalid saved artifact history');
  }

  function validate(entries: History) {
    const ids = new Set(reserved);
    for (const entry of entries) {
      if (ids.has(entry.id)) throw new Error('Scene ID collision');
      ids.add(entry.id);
      if (entry.active && !entry.revisions.some(revision => revision.number === entry.active)) throw new Error('Invalid revision');
      for (const [i, revision] of entry.revisions.entries()) {
        const { ast } = parseReadOnlyScene(revision.xml);
        if (ast.id !== entry.id || ast.mode !== 'pinned' || revision.number <= (entry.revisions[i - 1]?.number ?? 0)) {
          throw new Error('Invalid scene revision');
        }
      }
    }
  }
  validate(saved);

  // Serialize writes through one Runtime. Each persistence update uses a same-directory atomic rename.
  let tail: Promise<void> = Promise.resolve();
  function transact(update: (entries: History) => void) {
    const result = tail.then(async () => {
      const next = structuredClone(saved);
      update(next);
      validate(history.parse(next));
      const tmp = join(directory!, '.scene-' + randomUUID());
      try {
        const handle = await open(tmp, 'wx', 0o600);
        try {
          await handle.writeFile(JSON.stringify(next));
          await handle.sync();
        } finally { await handle.close(); }
        await rename(tmp, file);
        saved = next;
      } finally { await rm(tmp, { force: true }); }
    });
    tail = result.catch(() => {});
    return result;
  }
  return {
    list(): SceneRecord[] {
      return saved.flatMap(entry => {
        const current = entry.revisions.find(revision => revision.number === entry.active);
        return current ? [{ ...parseReadOnlyScene(current.xml), revision: current.number,
          targets: [], source: 'agent', lifecycle: { mode: 'pinned' } }] : [];
      });
    },
    save(xml: string) {
      const { ast } = parseReadOnlyScene(xml);
      if (ast.mode !== 'pinned' || reserved.has(ast.id)) throw new Error('Scene cannot be pinned');
      return transact(entries => {
        let entry = entries.find(item => item.id === ast.id);
        if (!entry) {
          if (entries.length >= 8) throw new Error('Artifact capacity reached');
          entry = { id: ast.id, active: 0, revisions: [] };
          entries.push(entry);
        }
        const number = (entry.revisions.at(-1)?.number ?? 0) + 1;
        entry.revisions = [...entry.revisions.slice(-7), { number, xml }];
        entry.active = number;
      });
    },
    rollback(id: string) {
      return transact(entries => {
        const entry = entries.find(item => item.id === id && item.active);
        if (!entry) throw new Error('Scene is not active');
        entry.active = entry.revisions.filter(revision => revision.number < entry.active).at(-1)?.number ?? 0;
      });
    },
  };
}
