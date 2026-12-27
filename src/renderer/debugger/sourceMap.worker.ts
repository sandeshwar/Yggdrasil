import { maxMapBytes, type MapRequest, type MapResponse } from './mapTypes';
import { loadSourceMap, MapError } from './sourceMap';

let lookup: ReturnType<typeof loadSourceMap> | undefined;
const reply = (data: MapResponse) => self.postMessage(data);
self.onmessage = async ({ data }: MessageEvent<MapRequest>) => {
  try {
    if (data.kind === 'load') {
      const { file, script } = data;
      if (!file.size || file.size > maxMapBytes) throw new MapError('Choose a source map up to 4 MiB.');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      lookup = loadSourceMap(text, file.name, script);
      reply({ kind: 'ready' });
    } else if (lookup) {
      reply({ kind: 'point', key: data.key, point: lookup(data.line, data.column) });
    }
  } catch (e) {
    reply({ kind: 'error', message: e instanceof MapError ? e.message : 'Could not read the source map.' });
  }
};
