import { includedReviewPath } from '../review.js';

export const configName = 'css-parity.config.json';

// Discovery and the audit must agree on which missing sources can affect
// tokens, including script-created properties and uses in components.
export function cssGroup(path: string) {
  if (/\.(min\.(css|js)|d\.ts)$/i.test(path)) return;
  if (/\.(css|scss|sass|less)$/i.test(path)) return 0;
  if (/\.(jsx|tsx|vue|svelte|astro|html?)$/i.test(path)) return 1;
  if (/\.[cm]?[jt]s$/i.test(path)) return 2;
}

// Keep omitted names private to the index. If the list overflows, every
// scope must assume there could be missing evidence.
export class CssOmissions {
  paths: string[] | null = [];
  private remaining = 32 * 1024;

  add(path: string) {
    if (
      !this.paths ||
      (cssGroup(path) === undefined && path !== configName && !path.endsWith('/package.json'))
    )
      return;
    if (!includedReviewPath(path)) return;
    this.remaining -= path.length;
    if (this.remaining < 0 || this.paths.length >= 512) this.paths = null;
    else this.paths.push(path);
  }
}
