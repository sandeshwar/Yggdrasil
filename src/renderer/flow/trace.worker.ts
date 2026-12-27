import { MAX_TRACE_BYTES, parseOTLP, TraceError } from '../../shared/otlp';

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    if (!file.size || file.size > MAX_TRACE_BYTES)
      throw new TraceError('Choose a non-empty OTLP trace up to 8 MiB.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    self.postMessage({ traces: parseOTLP(text) });
  } catch (error) {
    self.postMessage({
      error: error instanceof TraceError ? error.message : 'Could not read this UTF-8 OTLP file.',
    });
  }
};
