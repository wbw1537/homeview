import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Reading } from '@homeview/protocol';
import { providerUrl, readBytes } from './http';
import { serviceCredential } from '../credentials';

const mime = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const report = z.object({
  title: z.string().trim().min(1).max(240),
  artist: z.string().max(240).optional(),
  username: z.string().max(240),
  playerId: z.number().int().nonnegative().optional(),
  minutesAgo: z.number().int().min(0).max(1440),
  coverArt: z.string().min(1).max(255).optional(),
});
const wrapper = z.object({ 'subsonic-response': z.object({
  status: z.literal('ok'), nowPlaying: z.object({ entry: z.array(z.unknown()).max(1000).optional() }),
}) });
const freshness = 120_000;

export function navidrome(config: { url: string; username: string; password: string; playerId?: number }) {
  const base = providerUrl(config.url).href.replace(/\/$/, '');
  let cover: { key: string; id: string; expires: number; cached?: { type: string; bytes: Uint8Array } } | undefined;

  function request(endpoint: 'getNowPlaying' | 'getCoverArt', signal: AbortSignal, query = {}) {
    const salt = randomBytes(12).toString('hex');
    const token = createHash('md5').update(config.password + salt).digest('hex');
    const body = new URLSearchParams({ u: config.username, t: token, s: salt, v: '1.16.1',
      c: 'HomeView', f: 'json', ...query });
    return fetch(base + '/rest/' + endpoint + '.view', { method: 'POST', body, signal, redirect: 'error' });
  }
  async function poll(signal: AbortSignal) {
    const response = await request('getNowPlaying', signal);
    if (!response.ok) throw new Error('Navidrome request failed');
    const body = wrapper.parse(JSON.parse(new TextDecoder().decode(await readBytes(response, 192_000))));
    const entries = body['subsonic-response'].nowPlaying.entry ?? [];
    const selected = entries.flatMap(item => {
      const parsed = report.safeParse(item);
      return parsed.success && parsed.data.username === config.username
        && (config.playerId === undefined || parsed.data.playerId === config.playerId) ? [parsed.data] : [];
    }).sort((a, b) => a.minutesAgo - b.minutesAgo)[0];
    const now = Date.now();
    const values: Record<string, Reading> = {};
    function put(key: string, value: string, observedAt = now, expiresAt?: number) {
      values['media.' + key] = { value, source: 'navidrome', observedAt, expiresAt };
    }
    if (!selected) {
      cover = undefined;
      put('status', 'No playback reported');
      return { values, fresh: false };
    }
    const observed = now - selected.minutesAgo * 60_000;
    const expiry = observed + freshness;
    const fresh = expiry > now;
    put('title', selected.title, observed, expiry);
    if (selected.artist) put('artist', selected.artist, observed, expiry);
    put('status', fresh ? 'Reported by Navidrome' : 'Report is stale', observed);
    put('reported_label', selected.minutesAgo === 0 ? 'Reported less than 1 minute ago'
      : 'Reported ' + selected.minutesAgo + (selected.minutesAgo === 1 ? ' minute ago' : ' minutes ago'), observed, expiry);
    if (selected.coverArt && fresh) {
      cover = cover?.id === selected.coverArt ? { ...cover, expires: expiry }
        : { id: selected.coverArt, key: randomBytes(16).toString('hex'), expires: expiry };
      put('cover', '/api/artwork/' + cover.key, observed, expiry);
    } else cover = undefined;
    return { values, fresh };
  }

  async function artwork(key: string, signal: AbortSignal) {
    const entry = cover;
    if (!entry || entry.key !== key || Date.now() > entry.expires) return;
    if (entry.cached) return entry.cached;
    const response = await request('getCoverArt', signal, { id: entry.id, size: '640' });
    const type = response.headers.get('content-type')?.split(';')[0] ?? '';
    if (!response.ok || !mime.has(type)) return;
    const bytes = await readBytes(response, 2_097_152);
    if (cover?.key !== key || Date.now() > entry.expires) return;
    return cover.cached = { type, bytes };
  }
  return { poll, artwork };
}

export async function navidromeFromEnv(env: NodeJS.ProcessEnv) {
  const url = env.HOMEVIEW_NAVIDROME_URL;
  const username = url ? await serviceCredential(env, 'HOMEVIEW_NAVIDROME_USER', 'homeview-navidrome-username')
    : env.HOMEVIEW_NAVIDROME_USER;
  const password = url ? await serviceCredential(env, 'HOMEVIEW_NAVIDROME_PASSWORD', 'homeview-navidrome-password')
    : env.HOMEVIEW_NAVIDROME_PASSWORD;
  if (!url && !username && !password) return;
  if (!url || !username || !password) throw new Error('Incomplete Navidrome configuration');
  const playerId = env.HOMEVIEW_NAVIDROME_PLAYER_ID === undefined ? undefined : Number(env.HOMEVIEW_NAVIDROME_PLAYER_ID);
  if (playerId !== undefined && (!Number.isSafeInteger(playerId) || playerId < 0)) throw new Error('Invalid Navidrome player ID');
  return navidrome({ url, username, password, playerId });
}
