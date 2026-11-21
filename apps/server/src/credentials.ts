import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function serviceCredential(env: NodeJS.ProcessEnv, key: string, name: string) {
  if (env[key] !== undefined) return env[key];
  const directory = env.CREDENTIALS_DIRECTORY;
  if (!directory) return;
  try {
    return (await readFile(join(directory, name), 'utf8')).replace(/\r?\n$/, '');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}
