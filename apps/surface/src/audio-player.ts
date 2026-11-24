type Clip = { blob: Blob; url: string; stop?: () => void };
type Playback = {
  key: string;
  next: number;
  complete: boolean;
  pumping: boolean;
  scheduledUntil: number;
  waiting: Map<number, Clip>;
  owned: Set<Clip>;
  scheduled: Set<Clip>;
};

export function audioBlob({ mime, data }: { mime: string; data: string }) {
  const decoded = atob(data);
  const bytes = new Uint8Array(decoded.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

export function createAudioPlayer(onActive: (active: boolean) => void, onError: () => void) {
  let playback: Playback | undefined;
  let context: AudioContext | undefined;

  function unlock() {
    try {
      context ??= new AudioContext();
      if (context.state === 'suspended') void context.resume().catch(() => {});
    } catch { /* Native playback remains available. */ }
  }

  function release(run: Playback, clip: Clip) {
    if (!run.owned.delete(clip)) return;
    run.scheduled.delete(clip);
    URL.revokeObjectURL(clip.url);
  }
  function stop() {
    const run = playback;
    playback = undefined;
    if (run) {
      for (const clip of run.owned) {
        clip.stop?.();
        release(run, clip);
      }
      run.waiting.clear();
    }
    onActive(false);
  }
  function update(run: Playback) {
    if (playback === run) onActive(run.pumping || run.scheduled.size > 0);
  }

  function playNative(clip: Clip) {
    return new Promise<void>((resolve, reject) => {
      const media = new Audio(clip.url);
      const cleanup = () => {
        media.onended = media.onerror = null;
        media.pause();
        media.removeAttribute('src');
      };
      const fail = () => { cleanup(); reject(new Error('Audio playback failed')); };
      clip.stop = () => { cleanup(); resolve(); };
      media.onended = clip.stop;
      media.onerror = fail;
      void media.play().catch(fail);
    });
  }

  async function pump(run: Playback) {
    if (run.pumping) return;
    run.pumping = true;
    try {
      while (playback === run && run.waiting.size) {
        let seq = run.next;
        if (!run.waiting.has(seq) && run.complete) {
          // After done, a missing sequence means that upstream synthesis failed.
          seq = Infinity;
          for (const pending of run.waiting.keys()) seq = Math.min(seq, pending);
        }
        const clip = run.waiting.get(seq);
        if (!clip) break;
        run.waiting.delete(seq);
        run.next = seq + 1;
        update(run);
        const output = context?.state === 'running' ? context : undefined;
        if (!output) {
          await playNative(clip);
          release(run, clip);
          continue;
        }
        let buffer: AudioBuffer;
        try {
          // Decode the Blob directly so CSP needs only media-src blob: for the native path.
          buffer = await output.decodeAudioData(await clip.blob.arrayBuffer());
        } catch {
          if (playback === run) onError();
          release(run, clip);
          continue;
        }
        if (playback !== run) return;
        const source = output.createBufferSource();
        source.buffer = buffer;
        source.connect(output.destination);
        source.onended = () => {
          source.disconnect();
          release(run, clip);
          update(run);
        };
        const start = run.scheduledUntil > output.currentTime ? run.scheduledUntil : output.currentTime + 0.025;
        source.start(start);
        clip.stop = () => {
          source.onended = null;
          source.stop();
          source.disconnect();
        };
        run.scheduledUntil = start + buffer.duration;
        run.scheduled.add(clip);
      }
    } catch {
      if (playback === run) {
        stop();
        onError();
      }
    } finally {
      run.pumping = false;
      update(run);
    }
  }

  return {
    unlock,
    enqueue(key: string, seq: number, blob: Blob) {
      unlock();
      if (playback?.key !== key) {
        stop();
        playback = { key, next: 0, complete: false, pumping: false, scheduledUntil: 0,
          waiting: new Map(), owned: new Set(), scheduled: new Set() };
      }
      const run = playback!;
      if (seq < run.next || run.waiting.has(seq)) return;
      const clip = { blob, url: URL.createObjectURL(blob) };
      run.waiting.set(seq, clip);
      run.owned.add(clip);
      void pump(run);
    },
    finish(key: string) {
      if (playback?.key !== key) return;
      playback.complete = true;
      void pump(playback);
    },
    stop,
    close() {
      stop();
      void context?.close().catch(() => {});
    },
  };
}
