import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Reading } from '@homeview/protocol';
import { providerUrl, readBytes } from './adapters/http';

const output = z.strictObject({
  version: z.literal(1), text: z.string().max(3000), speech: z.string().min(1).max(500).optional(),
  scene: z.strictObject({ xml: z.string().min(1).max(16_384),
    ttlSeconds: z.number().int().min(5).max(120).optional() }).optional(),
});
export interface AgentTurn {
  sessionId: string;
  text: string;
  request: 'temporary' | 'preview';
  state: Record<string, Reading>;
}
export type Agent = (turn: AgentTurn, signal: AbortSignal) => Promise<z.infer<typeof output>>;

export async function agentFromEnv(env: NodeJS.ProcessEnv): Promise<Agent | undefined> {
  const url = env.HOMEVIEW_AGENT_URL;
  const token = env.HOMEVIEW_AGENT_TOKEN ?? (url && env.CREDENTIALS_DIRECTORY
    ? (await readFile(join(env.CREDENTIALS_DIRECTORY, 'homeview-agent-token'), 'utf8')).trim() : undefined);
  if (!url && !token) return;
  if (!url || !token || token.length < 24 || !/^[!-~]+$/.test(token)) throw new Error('Incomplete Agent configuration');
  const base = providerUrl(url);
  if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.pathname !== '/') {
    throw new Error('Agent URL must be a dedicated loopback HTTP origin');
  }
  const endpoint = new URL('/v1/turn', base);
  return async (turn, signal) => {
    const response = await fetch(endpoint, { method: 'POST', signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ version: 1, ...turn }) });
    if (!response.ok) throw new Error('Agent service unavailable');
    return output.parse(JSON.parse(new TextDecoder().decode(await readBytes(response, 32_768))));
  };
}
