import { watch } from 'chokidar';
import { EventEmitter } from 'events';
import type { AnalysisResult } from '../../shared/types.js';

export interface FileWatcherEvents {
  'change': (filePath: string, type: 'add' | 'change' | 'unlink') => void;
  'error': (error: Error) => void;
  'ready': () => void;
}

/**
 * File watcher for detecting project changes
 */
export class FileWatcher extends EventEmitter {
  private watcher?: ReturnType<typeof watch>;
  private projectPath: string;
  private isRunning: boolean = false;

  constructor(projectPath: string) {
    super();
    this.projectPath = projectPath;
  }

  /**
   * Starts watching the project directory
   */
  start(options: {
    ignored?: string[];
    debounce?: number;
  } = {}): void {
    if (this.isRunning) {
      return;
    }

    const { ignored = ['**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**'], debounce = 300 } = options;

    this.watcher = watch(this.projectPath, {
      ignored,
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: true
    });

    let changeTimeout: NodeJS.Timeout | undefined;

    this.watcher.on('add', (path) => {
      if (changeTimeout) clearTimeout(changeTimeout);
      changeTimeout = setTimeout(() => {
        this.emit('change', path, 'add');
      }, debounce);
    });

    this.watcher.on('change', (path) => {
      if (changeTimeout) clearTimeout(changeTimeout);
      changeTimeout = setTimeout(() => {
        this.emit('change', path, 'change');
      }, debounce);
    });

    this.watcher.on('unlink', (path) => {
      if (changeTimeout) clearTimeout(changeTimeout);
      changeTimeout = setTimeout(() => {
        this.emit('change', path, 'unlink');
      }, debounce);
    });

    this.watcher.on('error', (error) => {
      this.emit('error', error);
    });

    this.watcher.on('ready', () => {
      this.isRunning = true;
      this.emit('ready');
    });
  }

  /**
   * Stops watching
   */
  stop(): void {
    if (this.watcher) {
      this.watcher.close();
      this.watcher = undefined;
    }
    this.isRunning = false;
  }

  /**
   * Checks if watcher is running
   */
  isActive(): boolean {
    return this.isRunning;
  }
}

/**
 * Creates a file watcher instance
 */
export function createFileWatcher(projectPath: string): FileWatcher {
  return new FileWatcher(projectPath);
}
