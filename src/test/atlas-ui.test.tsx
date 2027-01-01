// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AtlasResult } from '../shared/atlas';
import type { Platform, Workspace } from '../shared/platform';
import { LiveFeed } from '../renderer/activity/liveFeed';
import { Atlas } from '../renderer/atlas/Atlas';

const workspace: Workspace = {
  id: 'demo',
  name: 'demo-project',
  location: '/demo',
  entry: 'src/App.tsx',
  summary: { files: 1, symbols: 1, edges: 0, skipped: 0, languages: [], updated: 0 },
};

const sampleAtlas: AtlasResult = {
  dir: '',
  totalFiles: 1,
  truncated: false,
  edges: [],
  nodes: [
    {
      path: 'src/App.tsx',
      language: 'TSX',
      lines: 20,
      bytes: 400,
      inDeg: 0,
      outDeg: 0,
      symbolCount: 1,
      symbols: [{ name: 'App', kind: 'function', line: 5 }],
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.yggdrasil;
});

describe('Atlas UI states', () => {
  it('shows a graceful WebGL2 fallback and triggers onFallback', async () => {
    const query = vi.fn().mockResolvedValue(sampleAtlas);
    window.yggdrasil = { query } as unknown as Platform;
    const onFallback = vi.fn();
    render(
      <Atlas
        workspace={workspace}
        path="src/App.tsx"
        mode="3d"
        onMode={vi.fn()}
        go={vi.fn()}
        onFallback={onFallback}
      />,
    );
    expect(await screen.findByText('Atlas requires WebGL2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Map view' }));
    expect(onFallback).toHaveBeenCalledTimes(1);
  });

  it('shows an empty workspace state when zero files are indexed', async () => {
    const query = vi.fn().mockResolvedValue({ ...sampleAtlas, nodes: [], totalFiles: 0 });
    window.yggdrasil = { query } as unknown as Platform;
    render(<Atlas workspace={workspace} path="" mode="3d" onMode={vi.fn()} go={vi.fn()} />);
    expect(await screen.findByText('No indexed files')).toBeTruthy();
  });

  it('renders query errors cleanly', async () => {
    const query = vi.fn().mockRejectedValue(new Error('Index unavailable'));
    window.yggdrasil = { query } as unknown as Platform;
    render(<Atlas workspace={workspace} path="src/App.tsx" mode="3d" onMode={vi.fn()} go={vi.fn()} />);
    expect(await screen.findByText('Index unavailable')).toBeTruthy();
  });

  it('subscribes stably to desktop LiveFeed without triggering React update loops', async () => {
    const query = vi.fn().mockResolvedValue(sampleAtlas);
    const request = vi.fn().mockResolvedValue({
      agents: [],
      events: [],
      total: 0,
    });
    const onChange = vi.fn().mockReturnValue(() => {});
    window.yggdrasil = { query, feed: { request, onChange } } as unknown as Platform;
    const feed = new LiveFeed(workspace.id);
    render(
      <Atlas workspace={workspace} path="src/App.tsx" mode="3d" onMode={vi.fn()} feed={feed} go={vi.fn()} />,
    );
    expect(await screen.findByText('Atlas requires WebGL2')).toBeTruthy();
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});
