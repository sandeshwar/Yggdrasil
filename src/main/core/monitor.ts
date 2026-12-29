import { watch, type FSWatcher, realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import { EXCLUDED_FILE } from '../../shared/exclusions.js';

// Register only the directories discovery actually enters. Recursive fs.watch
// can allocate one watch per *file* on Linux and enter ignored directories.
export class DirectoryMonitor {
  private handles = new Set<FSWatcher>();
  private hints = new Set<string>();
  private full = false;
  private timer?: ReturnType<typeof setTimeout>;
  private sweep?: ReturnType<typeof setTimeout>;
  private start = 0;
  private errors = false;
  private running = true;
  constructor(
    private root: string,
    private notify: (paths: string[]) => void,
    private health: () => void,
    private limit = 16000,
  ) {}
  state() {
    return { enabled: this.running, watching: this.handles.size, limited: this.errors };
  }
  private enqueue(file?: string) {
    if (!this.running) return;
    if (!file || this.hints.size >= 256) this.full = true;
    else this.hints.add(file);
    if (!this.timer) this.start = Date.now();
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        const batch = this.full ? [] : [...this.hints];
        this.full = false;
        this.hints.clear();
        this.notify(batch);
      },
      Math.max(0, Math.min(450, this.start + 2500 - Date.now())),
    );
  }
  begin = () => {
    for (const h of this.handles) h.close();
    this.handles.clear();
    this.errors = false;
    clearTimeout(this.sweep);
  };
  watch = (directory: string) => {
    if (!this.running || this.errors) return;
    if (this.handles.size >= this.limit) {
      this.errors = true;
      return;
    }
    try {
      const dir = relative(this.root, directory).split(sep).join('/');
      if (realpathSync.native(directory) !== directory) throw new Error('Directory changed.');
      const handle = watch(directory, { persistent: false }, (event, name) => {
        if (!this.handles.has(handle)) return;
        if (!name || /[\\/\x00-\x1f:\uFFFD]/.test(name) || name === '.' || name === '..') this.enqueue();
        // A rename can add or remove a directory such as schema.db. Only
        // discovery knows whether file or directory exclusions should apply.
        else if (event === 'rename' || !EXCLUDED_FILE.test(name)) this.enqueue(dir ? dir + '/' + name : name);
      });
      this.handles.add(handle);
      handle.on('error', () => {
        if (!this.handles.delete(handle)) return;
        handle.close();
        this.errors = true;
        this.health();
        this.reconcile();
      });
    } catch {
      this.errors = true;
    }
  };
  private reconcile() {
    clearTimeout(this.sweep);
    this.sweep = setTimeout(
      () => {
        this.enqueue();
        this.reconcile();
      },
      this.errors ? 60000 : 300000,
    );
    this.sweep.unref?.();
  }
  end = (complete = true) => {
    if (!this.running) return;
    // Discovery can fail after only a subset of directories was registered.
    if (!complete) this.errors = true;
    this.reconcile();
  };
  enable(enabled: boolean) {
    if (this.running === enabled) return;
    this.running = enabled;
    if (enabled) {
      this.enqueue();
      this.reconcile();
    } else {
      this.begin();
      clearTimeout(this.timer);
      this.timer = undefined;
      this.full = false;
      this.hints.clear();
    }
  }
}
