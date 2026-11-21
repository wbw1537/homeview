import { z } from 'zod';
import type { Reading } from '@homeview/protocol';
import { providerUrl, readBytes } from './http';
import { serviceCredential } from '../credentials';

const sensorId = z.string().regex(/^sensor\.[a-z0-9_]+$/).max(160);
const mapping = z.strictObject({ co2: sensorId.optional(), pm25: sensorId.optional(),
  temperature: sensorId.optional(), humidity: sensorId.optional() })
  .refine(value => Object.keys(value).length > 0);
const entity = z.object({ entity_id: sensorId, state: z.string().max(70), last_updated: z.string() });
const ranges = { co2: [0, 20000], pm25: [0, 2000], temperature: [-50, 100], humidity: [0, 100] } as const;

export function homeAssistant(config: { url: string; token: string; sensors: z.infer<typeof mapping> }) {
  const base = providerUrl(config.url).href.replace(/\/$/, '');
  const requests = Object.entries(mapping.parse(config.sensors)) as [keyof typeof ranges, string][];
  async function poll(signal: AbortSignal) {
    const values: Record<string, Reading> = {};
    const now = Date.now();
    const result = await Promise.allSettled(requests.map(async ([name, id]) => {
      const response = await fetch(base + '/api/states/' + id, {
        headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
        signal, redirect: 'error',
      });
      if (!response.ok) throw new Error('HA sensor request failed');
      const state = entity.parse(JSON.parse(new TextDecoder().decode(await readBytes(response, 32_768))));
      const value = Number(state.state);
      const observedAt = Date.parse(state.last_updated);
      const [min, max] = ranges[name];
      if (state.entity_id !== id || !state.state.trim() || !Number.isFinite(value) || value < min || value > max
        || !Number.isFinite(observedAt) || observedAt > now + 60_000) return;
      values['air.' + name] = { value, source: 'homeassistant', observedAt, expiresAt: observedAt + 180_000 };
    }));
    const disconnected = result.every(item => item.status === 'rejected');
    if (disconnected) throw new Error('Home Assistant unavailable');
    const online = Object.keys(values).length;
    const status = online === requests.length ? 'Home Assistant readings' : 'Some Home Assistant readings are unavailable';
    values['air.updated_label'] = { value: status, source: 'homeassistant', observedAt: now };
    return values;
  }
  return { poll };
}

export async function homeAssistantFromEnv(env: NodeJS.ProcessEnv) {
  const url = env.HOMEVIEW_HA_URL;
  const token = url ? await serviceCredential(env, 'HOMEVIEW_HA_TOKEN', 'homeview-ha-token') : env.HOMEVIEW_HA_TOKEN;
  const raw = env.HOMEVIEW_HA_SENSORS;
  if (!url && !token && !raw) return;
  if (!url || !token || !raw) throw new Error('Incomplete Home Assistant configuration');
  let sensors: z.infer<typeof mapping>;
  try { sensors = mapping.parse(JSON.parse(raw)); } catch { throw new Error('Invalid Home Assistant sensor mapping'); }
  return homeAssistant({ url, token, sensors });
}
