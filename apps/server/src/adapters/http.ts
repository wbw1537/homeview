export function providerUrl(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Provider URL must be HTTP(S) without credentials, query, or fragment');
  }
  return url;
}

export async function readBytes(response: Response, max: number) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.byteLength;
      if (length > max) throw new Error('Provider response exceeds the size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function configuredPoll(run: (signal: AbortSignal) => Promise<void>, delay: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function tick() {
    try {
      await run(AbortSignal.any([controller.signal, AbortSignal.timeout(5500)]));
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(tick, delay);
    }
  }
  void tick();
  return () => {
    controller.abort();
    clearTimeout(timer);
  };
}
