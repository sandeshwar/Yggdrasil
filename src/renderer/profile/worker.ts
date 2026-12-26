import { MAX_PROFILE_BYTES, parseProfile } from '../../shared/profiles';
import { aggregate, type Result } from './frames';

self.onmessage = async ({ data: file }: MessageEvent<File>) => {
  let result: Result;
  try {
    if (!file.size || file.size > MAX_PROFILE_BYTES) throw new Error('Choose a non-empty profile up to 16 MiB.');
    result = { data: aggregate(parseProfile(await file.text())) };
  } catch (error) {
    result = { error: error instanceof Error ? error.message : 'Failed to read this profile.' };
  }
  self.postMessage(result);
};
