import { z } from 'zod';
import { providerUrl, readBytes } from './adapters/http';

const transcription = z.object({ text: z.string().trim().min(1).max(2000) });
export const allowedAudio = new Set(['audio/webm', 'audio/ogg', 'audio/wav', 'audio/mp4']);

export function voiceFromEnv(env: NodeJS.ProcessEnv) {
  const url = env.HOMEVIEW_VOICE_URL;
  if (!url) return;
  const endpoint = providerUrl(url);
  if (endpoint.protocol !== 'https:' && endpoint.hostname !== '127.0.0.1') {
    throw new Error('Voice gateway must use HTTPS or local loopback');
  }
  const base = endpoint.href.replace(/\/$/, '');
  const sttModel = env.HOMEVIEW_STT_MODEL || 'homeview-stt';
  const ttsModel = env.HOMEVIEW_TTS_MODEL || 'homeview-tts';
  const voice = env.HOMEVIEW_TTS_VOICE || 'default';
  const auth = env.HOMEVIEW_VOICE_API_KEY ? { Authorization: 'Bearer ' + env.HOMEVIEW_VOICE_API_KEY } : undefined;
  const headers = new Headers(auth);
  return {
    async transcribe(bytes: Uint8Array, type: string, signal: AbortSignal) {
      const data = new FormData();
      const extension = type === 'audio/mp4' ? 'm4a' : type.slice('audio/'.length);
      data.append('file', new Blob([Buffer.from(bytes)], { type }), 'input.' + extension);
      data.append('model', sttModel);
      if (env.HOMEVIEW_STT_LANGUAGE) data.append('language', env.HOMEVIEW_STT_LANGUAGE);
      const response = await fetch(base + '/audio/transcriptions', { method: 'POST', headers,
        body: data, signal, redirect: 'error' });
      if (!response.ok) throw new Error('Transcription failed');
      return transcription.parse(JSON.parse(new TextDecoder().decode(await readBytes(response, 8192))));
    },
    async speak(text: string, signal: AbortSignal) {
      const response = await fetch(base + '/audio/speech', { method: 'POST', signal, redirect: 'error',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: text, model: ttsModel, voice,
          response_format: 'mp3' }) });
      const type = response.headers.get('Content-Type')?.split(';')[0] ?? '';
      if (!response.ok || !['audio/mpeg', 'audio/wav', 'audio/ogg'].includes(type)) throw new Error('Speech unavailable');
      return { type, bytes: await readBytes(response, 2_097_152) };
    },
  };
}
