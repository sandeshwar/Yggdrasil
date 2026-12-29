import asset from '../../shared/cssParity/engine.wasm?url&inline';

// Vite keeps the local asset in this lazy worker chunk. No fetch, installed
// runtime or user-selected path participates in loading the analyzer.
export const engine = new WebAssembly.Module(
  Uint8Array.from(atob(asset.slice(asset.indexOf(',') + 1)), (c) => c.charCodeAt(0)),
);
