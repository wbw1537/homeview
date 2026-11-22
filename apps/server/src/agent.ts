import { z } from 'zod';
import type { Reading } from '@homeview/protocol';
import { providerUrl, readBytes } from './adapters/http';
import { serviceCredential } from './credentials';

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
  const token = url ? await serviceCredential(env, 'HOMEVIEW_AGENT_TOKEN', 'homeview-agent-token') : env.HOMEVIEW_AGENT_TOKEN;
  if (!url && !token) return;
  if (!url || !token || token.length < 24 || !/^[!-~]+$/.test(token)) throw new Error('Incomplete Agent configuration');
  const sessionId = z.string().regex(/^[a-z0-9-]{1,80}$/).optional().parse(env.HOMEVIEW_AGENT_SESSION_ID);
  const base = providerUrl(url);
  if (base.protocol !== 'https:' && !(base.hostname === '127.0.0.1' && base.pathname === '/')) {
    throw new Error('Agent URL must use HTTPS or the local loopback origin');
  }
  const endpoint = new URL(base.href.replace(/\/$/, '') + '/v1/turn');
  return async (turn, signal) => {
    const response = await fetch(endpoint, { method: 'POST', signal, redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ version: 1, ...turn, sessionId: sessionId ?? turn.sessionId }) });
    if (!response.ok) throw new Error('Agent service unavailable');
    return output.parse(JSON.parse(new TextDecoder().decode(await readBytes(response, 32_768))));
  };
}
