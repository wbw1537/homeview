import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { a2uiMessages, agentAudio, agentPhase, maxA2uiBytes } from '@homeview/protocol';
import type { A2uiActionInput, Reading } from '@homeview/protocol';
import { providerUrl, readBytes } from './adapters/http';
import { serviceCredential } from './credentials';

const output = z.object({
  version: z.literal(1), text: z.string().max(3000), speech: z.string().min(1).max(500).optional(),
  a2ui: a2uiMessages.optional().catch(undefined),
  usage: z.strictObject({ input: z.number(), output: z.number(), cacheRead: z.number() }).optional(),
  superseded: z.boolean().optional(),
});
const status = z.object({
  phase: agentPhase, tool: z.string().max(120).optional(),
});
const delta = z.strictObject({ delta: z.string().max(4000) });
const audio = agentAudio.extend({ seq: z.number().int().nonnegative(), text: z.string().optional() });
const done = output.extend({ turnId: z.uuid().optional() });
const a2uiFrame = z.strictObject({ messages: a2uiMessages });
const timestampMs = z.union([
  z.number().int().positive(),
  z.iso.datetime({ offset: true }).transform(value => Date.parse(value)).pipe(z.number().int().positive()),
]);
const proactive = z.object({
  seq: z.number().int().nonnegative(),
  id: z.string().min(1).max(80),
  principalId: z.string().min(1).max(80).optional(),
  urgency: z.enum(['low', 'normal', 'critical']),
  title: z.string().max(160).transform(value => value.slice(0, 120)).optional(),
  text: z.string().max(3000).transform(value => value.slice(0, 1500)),
  speechText: z.string().max(500).optional(),
  audio: agentAudio.optional(),
  audioRef: z.string().min(1).max(256).optional(),
  channels: z.array(z.string().min(1).max(64)).max(8).optional(),
  quietDowngraded: z.boolean(),
  createdAt: timestampMs,
});

export type ProactiveEvent = z.infer<typeof proactive>;
export interface AgentTurnCallbacks {
  onStatus?: (update: z.infer<typeof status>) => void;
  onDelta?: (delta: string) => void;
  onAudio?: (chunk: Omit<z.infer<typeof audio>, 'text'>) => void;
  onA2ui?: (messages: z.infer<typeof a2uiMessages>) => void;
}
export type AgentTurn = {
  sessionId: string;
  request: 'temporary';
  state: Record<string, Reading>;
  originSurfaceId?: string;
  inputMode?: 'text' | 'speech';
  replyModes?: ('text' | 'speech')[];
  interrupt?: boolean;
} & ({ text: string; a2uiAction?: A2uiActionInput } | { text?: string; a2uiAction: A2uiActionInput });
export type Agent = ((turn: AgentTurn, signal: AbortSignal, callbacks?: AgentTurnCallbacks) =>
  Promise<Omit<z.infer<typeof output>, 'usage' | 'superseded'>>) & {
  subscribeEvents?: (onEvent: (event: ProactiveEvent) => void, signal: AbortSignal) => Promise<void>;
  fetchProactiveAudio?: (audioRef: string, signal: AbortSignal) => Promise<z.infer<typeof agentAudio> | undefined>;
};

function isEventStream(response: Response) {
  return response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream';
}

const maxFrameLength = 3_000_000;
async function* frames(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing Agent event stream');
  const decoder = new TextDecoder();
  let line = '';
  let event = '';
  let id: string | undefined;
  let data: string[] = [];
  let frameLength = 0;
  let afterCR = false;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return;
      const decoded = decoder.decode(chunk.value, { stream: true });
      if (!decoded) continue;
      let offset = afterCR && decoded.startsWith('\n') ? 1 : 0;
      const endings = /\r\n|\r|\n/g;
      endings.lastIndex = offset;
      for (let end = endings.exec(decoded); end; end = endings.exec(decoded)) {
        line += decoded.slice(offset, end.index);
        offset = endings.lastIndex;
        frameLength += line.length + 1;
        if (frameLength > maxFrameLength) throw new Error('Agent event exceeds the size limit');
        if (!line) {
          if (data.length) yield { event, id, data: data.join('\n') };
          event = '';
          id = undefined;
          data = [];
          frameLength = 0;
        } else {
          const colon = line.indexOf(':');
          const field = colon < 0 ? line : line.slice(0, colon);
          const value = colon < 0 ? '' : line.slice(colon + (line[colon + 1] === ' ' ? 2 : 1));
          if (field === 'event') event = value;
          if (field === 'data') data.push(value);
          if (field === 'id' && !value.includes('\0')) id = value;
        }
        line = '';
      }
      line += decoded.slice(offset);
      if (line.length + frameLength > maxFrameLength) throw new Error('Agent event exceeds the size limit');
      afterCR = decoded.endsWith('\r');
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function streamOutput(response: Response, callbacks: AgentTurnCallbacks = {}) {
  for await (const frame of frames(response)) {
    switch (frame.event) {
      case 'status': {
        const { phase, tool } = status.parse(JSON.parse(frame.data));
        callbacks.onStatus?.({ phase, ...(tool !== undefined && { tool }) });
        break;
      }
      case 'text_delta':
        callbacks.onDelta?.(delta.parse(JSON.parse(frame.data)).delta);
        break;
      case 'audio_chunk': {
        const { seq, mime, data } = audio.parse(JSON.parse(frame.data));
        callbacks.onAudio?.({ seq, mime, data });
        break;
      }
      case 'a2ui': {
        if (frame.data.length > maxA2uiBytes + 1024) break;
        let raw: unknown;
        try { raw = JSON.parse(frame.data); } catch { break; }
        const batch = a2uiFrame.safeParse(raw);
        if (batch.success) callbacks.onA2ui?.(batch.data.messages);
        break;
      }
      case 'done': {
        const { turnId: _id, usage: _usage, superseded: _superseded, ...result } = done.parse(JSON.parse(frame.data));
        return result;
      }
      case 'error':
        throw new Error('Agent reported a turn error');
      // Meta and speech_override carry Agent metadata. Audio and final speech have their own frames.
    }
  }
  throw new Error('Agent stream ended before done');
}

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
  const endpoint = new URL(base);
  endpoint.pathname = base.pathname.replace(/\/$/, '') + '/v1/turn';
  const includeContext = env.HOMEVIEW_AGENT_TURN_CONTEXT === '1' || env.HOMEVIEW_VOICE_VIA_AGENT === '1';
  const includeReplyModes = includeContext || env.HOMEVIEW_AUDIO_OUTPUT === '1';
  const includeState = env.HOMEVIEW_AGENT_SHARE_STATE === '1' ||
    (base.protocol === 'http:' && env.HOMEVIEW_AGENT_SHARE_STATE !== '0');
  const headers = { Authorization: 'Bearer ' + token };
  const agent: Agent = async ({ originSurfaceId, inputMode, replyModes, interrupt, ...turn }, signal, callbacks) => {
    const response = await fetch(endpoint, { method: 'POST', signal, redirect: 'error',
      headers: { ...headers, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify({ version: 1, ...turn, sessionId: sessionId ?? turn.sessionId, state: includeState ? turn.state : {},
        originSurfaceId, ...(interrupt && { interrupt }), ...((includeContext || turn.a2uiAction) && { inputMode }),
        ...((includeReplyModes || turn.a2uiAction) && { replyModes }) }) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Agent service unavailable');
    }
    if (isEventStream(response)) return streamOutput(response, callbacks);
    const { usage: _usage, superseded: _superseded, ...result } = output.parse(
      JSON.parse(new TextDecoder().decode(await readBytes(response, maxA2uiBytes + 32_768))));
    return result;
  };
  agent.fetchProactiveAudio = async (audioRef, signal) => {
    try {
      const endpoint = new URL(audioRef, base);
      // Reject encoded path separators and double escapes that a proxy might normalize again.
      if (endpoint.origin !== base.origin || endpoint.username || endpoint.password
        || !endpoint.pathname.startsWith('/v1/events/') || /%(?:2f|5c|25)/i.test(endpoint.pathname)) return;
      const response = await fetch(endpoint, { method: 'GET', signal, headers, redirect: 'error' });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      const parsed = agentAudio.safeParse(JSON.parse(new TextDecoder().decode(await readBytes(response, maxFrameLength))));
      return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
  };
  if (env.HOMEVIEW_AGENT_EVENTS !== '0') {
    const eventsEndpoint = new URL(base);
    eventsEndpoint.pathname = base.pathname.replace(/\/$/, '') + '/v1/events/stream';
    eventsEndpoint.searchParams.set('channel', 'surface');
    agent.subscribeEvents = async (onEvent, signal) => {
      let lastEventId: string | undefined;
      let backoff = 1000;
      while (!signal.aborted) {
        const started = performance.now();
        try {
          const response = await fetch(eventsEndpoint, { method: 'GET', signal, redirect: 'error',
            headers: { ...headers, Accept: 'text/event-stream', ...(lastEventId && { 'Last-Event-ID': lastEventId }) } });
          if (response.ok && isEventStream(response)) {
            for await (const frame of frames(response)) {
              if (signal.aborted) return;
              if (frame.event !== 'proactive') continue;
              let raw: unknown;
              try { raw = JSON.parse(frame.data); } catch { continue; }
              const event = proactive.safeParse(raw);
              if (!event.success) continue;
              lastEventId = frame.id && /^[!-~]{1,120}$/.test(frame.id) ? frame.id : String(event.data.seq);
              backoff = 1000;
              onEvent(event.data);
            }
          } else await response.body?.cancel();
        } catch { /* Retry disconnects and unavailable Agents, including JSON-only versions. */ }
        if (signal.aborted) return;
        if (performance.now() - started >= 30_000) backoff = 1000;
        await delay(backoff, undefined, { signal, ref: false }).catch(() => {});
        backoff = Math.min(backoff * 2, 30_000);
      }
    };
  }
  return agent;
}
