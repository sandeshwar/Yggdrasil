import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SentinelResult } from '../shared/sentinel';
import { countSentinelFindings, Sentinel } from '../renderer/assistant/Sentinel';

const sampleResult: SentinelResult = {
  targets: ['src/new.ts'],
  reinventions: [
    {
      path: 'src/new.ts',
      symbol: 'sanitizeUploadPath',
      kind: 'function',
      line: 4,
      existingPath: 'src/shared/paths.ts',
      existingSymbol: 'normalizeWorkspacePath',
      existingKind: 'function',
      existingLine: 12,
      similarity: 84,
      basis: 'hybrid',
      sharedTerms: ['segments', 'traversal'],
      reason: '84% meaning + implementation match with existing function',
    },
  ],
  twins: [
    {
      path: 'src/new.ts',
      twinPath: 'src/new.schema.ts',
      confidence: 80,
      coChanges: 4,
      totalChanges: 5,
    },
  ],
  decisions: [],
  contracts: [],
  partial: false,
  reasons: [],
};

afterEach(() => {
  cleanup();
  delete (window as unknown as { yggdrasil?: unknown }).yggdrasil;
});

function Harness({ autoResult }: { autoResult?: SentinelResult }) {
  const [muted, setMuted] = useState<Set<string>>(() => new Set());
  const draft = vi.fn();
  const go = vi.fn();
  return (
    <div>
      <span data-testid="count">{countSentinelFindings(autoResult, muted)}</span>
      <Sentinel
        pinnedPath="src/new.ts"
        autoResult={autoResult}
        hasChanges={false}
        muted={muted}
        onMute={(key) => setMuted((prev) => new Set(prev).add(key))}
        onResetMuted={() => setMuted(new Set())}
        go={go}
        locked={false}
        draft={draft}
      />
    </div>
  );
}

describe('Sentinel Auri panel UI', () => {
  it('renders similarity percentages, allows collapsing, dismissing, and restoring alerts', () => {
    render(<Harness autoResult={sampleResult} />);

    expect(screen.getByTestId('count').textContent).toBe('2');
    expect(screen.getByText('84% · hybrid')).toBeTruthy();
    expect(screen.getByText('80% · 4/5')).toBeTruthy();

    // Dismissing one alert updates count and shows restore button.
    const dismissButtons = screen.getAllByRole('button', { name: 'Dismiss' });
    fireEvent.click(dismissButtons[0]);
    expect(screen.getByTestId('count').textContent).toBe('1');
    expect(screen.getByText('1 dismissed alert hidden.')).toBeTruthy();

    // Restoring muted alerts brings both back.
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(screen.getByTestId('count').textContent).toBe('2');
  });

  it('runs on-demand Scan this file and drafts reuse prompt', async () => {
    const query = vi.fn(async () => sampleResult);
    const draft = vi.fn();
    const go = vi.fn();
    (window as unknown as { yggdrasil: unknown }).yggdrasil = { query };

    render(
      <Sentinel
        pinnedPath="src/new.ts"
        hasChanges={false}
        muted={new Set()}
        onMute={() => {}}
        go={go}
        locked={false}
        draft={draft}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Scan this file/i }));
    await waitFor(() => expect(screen.getByText(/sanitizeUploadPath/)).toBeTruthy());
    expect(query).toHaveBeenCalledWith({ type: 'sentinel', paths: ['src/new.ts'] });

    fireEvent.click(screen.getByRole('button', { name: 'Ask Auri to reuse' }));
    expect(draft).toHaveBeenCalledWith(expect.stringContaining('sanitizeUploadPath'));
    expect(draft).toHaveBeenCalledWith(expect.stringContaining('normalizeWorkspacePath'));

    fireEvent.click(screen.getByRole('button', { name: /Open existing/i }));
    expect(go).toHaveBeenCalledWith('src/shared/paths.ts', 'Source', 12);
  });
});
