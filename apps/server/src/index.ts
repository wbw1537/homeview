import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { createRuntime } from './runtime';
import { loadScenes } from './scene-registry';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.webp': 'image/webp',
};

async function main() {
  const port = Number(process.env.HOMEVIEW_PORT ?? 4173);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid HOMEVIEW_PORT');
  const host = '127.0.0.1:' + port;
  const origin = 'http://' + host;
  const runtime = createRuntime(await loadScenes(join(__dirname, 'scenes')));
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self'; connect-src 'self' ws://" + host
      + "; style-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    if (req.headers.host !== host) {
      res.writeHead(421).end();
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    const path = (req.url ?? '').split('?')[0];
    if (path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ready","source":"mock"}');
      return;
    }
    if (path === '/api/session') {
      res.writeHead(204, { 'Set-Cookie': runtime.sessionCookie + '; HttpOnly; SameSite=Strict; Path=/' }).end();
      return;
    }
    const staticFile = path === '/' ? '/index.html' : path;
    if (!staticFile || !/^\/(?:index\.html|sw\.js|art\/lake\.webp|assets\/[a-zA-Z0-9_.-]+\.(?:js|css))$/.test(staticFile)) {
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
  });
  server.on('upgrade', (request, socket, head) => {
    if (request.headers.host !== host || !runtime.authorize(request, origin)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    runtime.upgrade(request, socket, head);
  });
  server.listen(port, '127.0.0.1', () => console.log('HomeView available at ' + origin));
  process.once('SIGTERM', () => {
    runtime.close();
    server.close();
  });
}
main().catch(error => {
  console.error('HomeView startup failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
