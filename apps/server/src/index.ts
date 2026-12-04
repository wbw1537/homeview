import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { BlockList, isIPv4 } from 'node:net';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createRuntime } from './runtime';
import { loadScenes } from './scene-registry';
import { homeAssistantFromEnv } from './adapters/homeassistant';
import { navidromeFromEnv } from './adapters/navidrome';
import { agentFromEnv } from './agent';
import { loadArtifacts } from './artifacts';
import { voiceFromEnv, allowedAudio } from './voice';
import { serviceCredential } from './credentials';
import { z } from 'zod';
import type { IncomingMessage, RequestListener } from 'node:http';

async function readBody(req: IncomingMessage, max: number) {
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length <= 0 || length > max) throw new Error('Bad length');
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > max) throw new Error('Bad length');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const digest = (value: string) => createHash('sha256').update(value).digest();

const speechInput = z.strictObject({ text: z.string().trim().min(1).max(500) });
const wakeStateInput = z.strictObject({
  state: z.enum(['idle', 'listening', 'transcribing']),
  keyword: z.string().trim().min(1).max(80).optional(),
  partial: z.string().trim().min(1).max(2000).optional(),
  interrupt: z.boolean().optional(),
});
const wakeTextInput = z.strictObject({
  text: z.string().trim().min(1).max(2000),
});

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp', '.svg': 'image/svg+xml',
};

async function main() {
  const port = Number(process.env.HOMEVIEW_PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid HOMEVIEW_PORT');
  const previewIp = process.env.HOMEVIEW_LAN_PREVIEW_IP;
  let previewClients: BlockList | undefined;
  if (previewIp !== undefined) {
    const privateAddresses = new BlockList();
    privateAddresses.addSubnet('10.0.0.0', 8);
    privateAddresses.addSubnet('172.16.0.0', 12);
    privateAddresses.addSubnet('192.168.0.0', 16);
    if (!isIPv4(previewIp) || !privateAddresses.check(previewIp)) {
      throw new Error('HOMEVIEW_LAN_PREVIEW_IP must be a private IPv4 address');
    }
    previewClients = new BlockList();
    previewClients.addSubnet(previewIp.split('.').slice(0, 3).join('.') + '.0', 24);
  }
  const address = previewIp ?? '127.0.0.1';
  const host = address + ':' + port;
  const securePreview = process.env.HOMEVIEW_LAN_PREVIEW_TLS === '1';
  const credentialDir = process.env.CREDENTIALS_DIRECTORY;
  if (securePreview && (!previewIp || !credentialDir)) throw new Error('HTTPS preview requires a LAN IP and credentials');
  const openPreview = process.env.HOMEVIEW_LAN_PREVIEW_AUTH === 'none';
  if (openPreview && (!securePreview || process.env.HOMEVIEW_AGENT_SESSION_ID !== undefined)) {
    throw new Error('Open preview requires HTTPS and a separate Agent session for each browser');
  }
  const security = securePreview && credentialDir ? await Promise.all([
    readFile(join(credentialDir, 'homeview-preview-cert.pem')),
    readFile(join(credentialDir, 'homeview-preview-key.pem')),
    openPreview ? undefined : readFile(join(credentialDir, 'homeview-preview-password'), 'utf8'),
  ]) : undefined;
  let browserAuthorization: Buffer | undefined;
  if (security?.[2] !== undefined) {
    const password = security[2].trim();
    if (!/^[!-~]{24,128}$/.test(password)) throw new Error('Configure the dedicated preview password');
    browserAuthorization = digest('Basic ' + Buffer.from('homeview:' + password).toString('base64'));
  }

  // The cookie identifies an anonymous browser for routing only. It does not restrict LAN access.
  const cookieKey = randomBytes(32);
  const previewCookieName = 'homeview_preview_session';
  const sign = (nonce: string) => createHmac('sha256', cookieKey).update(nonce).digest();
  function browserNonce(request: IncomingMessage) {
    const cookie = request.headers.cookie?.split(';').find(part => part.trim().startsWith(previewCookieName + '='));
    const token = cookie?.trim().slice(previewCookieName.length + 1);
    const parts = token?.match(/^([a-f0-9]{32})\.([a-f0-9]{64})$/);
    if (parts && timingSafeEqual(sign(parts[1]!), Buffer.from(parts[2]!, 'hex'))) return parts[1];
  }
  const origin = (securePreview ? 'https://' : 'http://') + host;
  const socketOrigin = (securePreview ? 'wss://' : 'ws://') + host;
  const [music, home] = await Promise.all([
    navidromeFromEnv(process.env).catch(() => {
      console.warn('Navidrome integration unavailable. Check its endpoint and service credential.');
      return undefined;
    }),
    homeAssistantFromEnv(process.env).catch(() => {
      console.warn('Home Assistant integration unavailable. Check sensor bindings and service credential.');
      return undefined;
    }),
  ]);
  const agent = await agentFromEnv(process.env).catch(() => {
    console.warn('Agent integration unavailable. Check the endpoint, session ID and service credential.');
    return undefined;
  });
  if (securePreview && (!home || !agent)) throw new Error('Configure Home Assistant and the Personal Agent for HTTPS preview');
  let voice: ReturnType<typeof voiceFromEnv>;
  try {
    if (agent && process.env.HOMEVIEW_VOICE_VIA_AGENT === '1') {
      const url = new URL(process.env.HOMEVIEW_AGENT_URL ?? '');
      url.pathname = url.pathname.replace(/\/$/, '') + '/v1';
      voice = voiceFromEnv({ ...process.env, HOMEVIEW_VOICE_URL: url.href,
        HOMEVIEW_VOICE_API_KEY: await serviceCredential(process.env, 'HOMEVIEW_AGENT_TOKEN', 'homeview-agent-token') });
    } else voice = agent && voiceFromEnv(process.env);
  } catch {
    voice = undefined;
    console.warn('Voice integration unavailable. Check the Voice Gateway endpoint.');
  }
  const scenes = await loadScenes(join(__dirname, 'scenes'));
  const artifacts = await loadArtifacts(process.env.HOMEVIEW_ARTIFACT_DIR,
    new Set([...scenes.pinned.map(scene => scene.ast.id), scenes.windowScene.ast.id])).catch(() => {
    console.warn('Saved scenes unavailable. Check the artifact directory and stored history.');
    return undefined;
  });
  const runtime = createRuntime(scenes, { music, home, agent, artifacts, voice: Boolean(voice),
    speaker: Boolean(voice) && process.env.HOMEVIEW_AUDIO_OUTPUT === '1' });
  const wakeTokenRaw = await serviceCredential(process.env, 'HOMEVIEW_WAKE_TOKEN', 'homeview-wake-token').catch(() => undefined);
  const wakeAuthorization = !previewIp && wakeTokenRaw && /^[!-~]{24,128}$/.test(wakeTokenRaw)
    ? digest('Bearer ' + wakeTokenRaw) : undefined;
  const authorized = (request: IncomingMessage) => openPreview
    ? request.headers.origin === origin && browserNonce(request) !== undefined
    : runtime.authorize(request, origin);
  const wakeAuthorized = (request: IncomingMessage) => Boolean(wakeAuthorization)
    && timingSafeEqual(wakeAuthorization!, digest(request.headers.authorization ?? ''));
  let voiceInFlight = 0;
  const handleRequest: RequestListener = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; connect-src 'self' " + socketOrigin
      + "; style-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    if (req.headers.host !== host) {
      res.writeHead(421).end();
      return;
    }
    if (browserAuthorization && !timingSafeEqual(browserAuthorization, digest(req.headers.authorization ?? ''))) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="HomeView preview"' }).end();
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'POST' && (path === '/internal/voice/state' || path === '/internal/voice/utterance' || path === '/internal/voice/text')) {
      if (!wakeAuthorization) { res.writeHead(404).end(); return; }
      if (!wakeAuthorized(req)) { res.writeHead(401).end(); return; }
      const type = req.headers['content-type']?.split(';')[0] ?? '';
      if (path === '/internal/voice/state') {
        if (type !== 'application/json') { res.writeHead(415).end(); return; }
        try {
          const input = wakeStateInput.parse(JSON.parse((await readBody(req, 4096)).toString('utf8')));
          const delivered = runtime.notifyVoiceState(input.state, {
            keyword: input.keyword, partial: input.partial, interrupt: input.interrupt,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, delivered }));
        } catch {
          res.writeHead(400).end();
        }
        return;
      }
      if (path === '/internal/voice/text') {
        if (type !== 'application/json') { res.writeHead(415).end(); return; }
        if (!agent) { res.writeHead(503).end(); return; }
        try {
          const input = wakeTextInput.parse(JSON.parse((await readBody(req, 4096)).toString('utf8')));
          const submitted = runtime.submitVoiceUtterance(input.text);
          if (!submitted.ok) {
            runtime.notifyVoiceState('idle');
            const code = submitted.error === 'Empty transcript' ? 422 : 503;
            res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: submitted.error }));
            return;
          }
          res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            ok: true, requestId: submitted.requestId, text: input.text,
          }));
        } catch {
          runtime.notifyVoiceState('idle');
          res.writeHead(400).end();
        }
        return;
      }
      if (!voice || !agent) { res.writeHead(503).end(); return; }
      if (!allowedAudio.has(type)) { res.writeHead(415).end(); return; }
      if (voiceInFlight >= 4) { res.writeHead(429).end(); return; }
      voiceInFlight++;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
      res.once('close', () => controller.abort());
      try {
        const audio = await readBody(req, 4_194_304);
        const result = await voice.transcribe(audio, type, signal);
        const submitted = runtime.submitVoiceUtterance(result.text);
        if (!submitted.ok) {
          runtime.notifyVoiceState('idle');
          if (!res.destroyed) {
            const code = submitted.error === 'Empty transcript' ? 422 : 503;
            res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: submitted.error }));
          }
          return;
        }
        if (!res.destroyed) {
          res.writeHead(202, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            ok: true, requestId: submitted.requestId, text: result.text,
          }));
        }
      } catch {
        runtime.notifyVoiceState('idle');
        if (!res.destroyed) res.writeHead(502).end();
      } finally {
        voiceInFlight--;
      }
      return;
    }
    if (req.method === 'POST' && (path === '/api/voice/transcribe' || path === '/api/voice/speech')) {
      if (!voice || !authorized(req)) { res.writeHead(403).end(); return; }
      if (voiceInFlight >= 4) { res.writeHead(429).end(); return; }
      voiceInFlight++;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
      res.once('close', () => controller.abort());
      try {
        const type = req.headers['content-type']?.split(';')[0] ?? '';
        if (path === '/api/voice/transcribe' && allowedAudio.has(type)) {
          const audio = await readBody(req, 4_194_304);
          const result = await voice.transcribe(audio, type, signal);
          if (!res.destroyed) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
        } else if (path === '/api/voice/speech' && type === 'application/json') {
          const input = speechInput.parse(JSON.parse((await readBody(req, 4096)).toString('utf8')));
          const audio = await voice.speak(input.text, signal);
          if (!res.destroyed) res.writeHead(200, { 'Content-Type': audio.type }).end(audio.bytes);
        } else res.writeHead(415).end();
      } catch {
        if (!res.destroyed) res.writeHead(502).end();
      } finally {
        voiceInFlight--;
      }
      return;
    }
    if (req.method === 'GET' && path === '/internal/voice/events') {
      if (!wakeAuthorization) { res.writeHead(404).end(); return; }
      if (!wakeAuthorized(req)) { res.writeHead(401).end(); return; }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const unsubscribe = runtime.subscribeVoiceEvents(event => {
        if (!res.destroyed) {
          res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
        }
      });
      const keepalive = setInterval(() => {
        if (!res.destroyed) res.write(': ping\n\n');
      }, 25_000);
      keepalive.unref();
      res.once('close', () => {
        clearInterval(keepalive);
        unsubscribe();
      });
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    if (path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        status: 'ready', source: music || home ? 'configured' : 'mock',
      }));
      return;
    }
    if (path === '/api/session') {
      let cookie = runtime.sessionCookie;
      if (openPreview) {
        const nonce = browserNonce(req) ?? randomBytes(16).toString('hex');
        cookie = previewCookieName + '=' + nonce + '.' + sign(nonce).toString('hex');
      }
      res.writeHead(204, { 'Set-Cookie': cookie + '; HttpOnly; SameSite=Strict; Path=/' + (securePreview ? '; Secure' : '') }).end();
      return;
    }
    const cover = path?.match(/^\/api\/artwork\/([a-f0-9]{32})$/)?.[1];
    if (cover) {
      try {
        const art = await music?.artwork(cover, AbortSignal.timeout(4000));
        if (art) {
          res.writeHead(200, { 'Content-Type': art.type }).end(art.bytes);
          return;
        }
      } catch {}
      res.writeHead(404).end();
      return;
    }
    const staticFile = path === '/' ? '/index.html' : path;
    if (!staticFile || !/^\/(?:index\.html|sw\.js|art\/(?:lake\.webp|grain\.svg)|assets\/[a-zA-Z0-9_.-]+\.(?:js|css))$/.test(staticFile)) {
      res.writeHead(404).end();
      return;
    }
    try {
      const file = await readFile(join(__dirname, 'public', staticFile));
      const cache = staticFile.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      res.writeHead(200, { 'Content-Type': mime[extname(staticFile)]!, 'Cache-Control': cache }).end(file);
    } catch {
      res.writeHead(404).end();
    }
  };
  const timeouts = { requestTimeout: 12000, headersTimeout: 5000 };
  const server = security
    ? createTlsServer({ ...timeouts, cert: security[0], key: security[1], minVersion: 'TLSv1.2' }, handleRequest)
    : createServer(timeouts, handleRequest);
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws/surface' || request.headers.host !== host || !authorized(request)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const nonce = openPreview ? browserNonce(request) : undefined;
    runtime.upgrade(request, socket, head, nonce && ('homeview-fedora-lan-' + nonce));
  });
  if (previewClients) {
    const allowed = previewClients;
    server.on('connection', socket => {
      if (!socket.remoteAddress || !allowed.check(socket.remoteAddress)) socket.destroy();
    });
  }
  server.listen(port, address, () => console.log('HomeView available at ' + origin));
  process.once('SIGTERM', () => {
    runtime.close();
    server.close();
  });
}
main().catch(error => {
  console.error('HomeView startup failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
