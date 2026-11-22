import { createServer } from 'node:http';

const header = Buffer.alloc(44);
const samples = 24000 * 4;
header.write('RIFF');
header.writeUInt32LE(samples * 2 + 36, 4);
header.write('WAVEfmt ', 8);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(24000, 24);
header.writeUInt32LE(48000, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(samples * 2, 40);

const port = Number(process.env.HOMEVIEW_VOICE_FIXTURE_PORT ?? 4181);
createServer(async (request, response) => {
  let bytes = 0;
  for await (const chunk of request) bytes += chunk.length;
  if (request.method === 'GET' && request.url === '/healthz') return response.writeHead(204).end();
  if (request.method !== 'POST' || !bytes || bytes > 4_250_000) return response.writeHead(400).end();
  if (request.url === '/v1/audio/transcriptions') {
    return response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ text: '客厅空气怎么样？' }));
  }
  if (request.url === '/v1/audio/speech') {
    return response.writeHead(200, { 'Content-Type': 'audio/wav' }).end(Buffer.concat([header, Buffer.alloc(samples * 2)]));
  }
  response.writeHead(404).end();
}).listen(port, '127.0.0.1');
