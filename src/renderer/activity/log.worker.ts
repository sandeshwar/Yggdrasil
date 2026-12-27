import { MAX_LOG_BYTES, LogError, parseActivity } from '../../shared/activity';

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  try {
    if (!file.size || file.size > MAX_LOG_BYTES)
      throw new LogError('Choose a non-empty activity log up to 2 MiB.');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    self.postMessage({ log: parseActivity(text) });
  } catch (e) {
    self.postMessage({
      error: e instanceof LogError ? e.message : 'Could not read this UTF-8 activity log.',
    });
  }
};
