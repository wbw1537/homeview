import { createHash } from 'node:crypto';
import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

await build({
  entryPoints: ['apps/server/src/index.ts'],
  outfile: 'dist/runtime.cjs',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  bundle: true,
  define: { 'process.env.WS_NO_BUFFER_UTIL': '"1"', 'process.env.WS_NO_UTF_8_VALIDATE': '"1"' },
  external: ['bufferutil', 'utf-8-validate'],
});
await cp('examples/scenes', 'dist/scenes', { recursive: true });

const files = ['index.html', ...(await readdir('dist/public/assets')).map(name => `assets/${name}`),
  ...(await readdir('dist/public/art')).map(name => `art/${name}`)];
const hash = createHash('sha256');
for (const name of files.sort()) hash.update(name).update(await readFile(`dist/public/${name}`));
const key = `homeview-${hash.digest('hex').slice(0, 16)}`;
await writeFile('dist/public/sw.js', `
const key = ${JSON.stringify(key)};
const assets = ${JSON.stringify(files.map(name => '/' + name))};
self.addEventListener('install', event => event.waitUntil(
  caches.open(key).then(cache => cache.addAll(assets)).then(() => self.skipWaiting()),
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(name => name.startsWith('homeview-') && name !== key)
    .map(name => caches.delete(name)))).then(() => self.clients.claim()),
));
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(event.request).catch(() => caches.open(key).then(cache => cache.match('/index.html'))));
  } else if (assets.includes(url.pathname)) {
    event.respondWith(caches.open(key).then(cache => cache.match(url.pathname)).then(hit => hit || fetch(event.request)));
  }
});
`);
