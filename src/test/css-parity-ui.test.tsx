import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Workbench, type Snapshot } from '../renderer/Workbench';
import { download, IndexRevision } from '../renderer/ui';
import type { CssFinding, CssParityQuery, CssParityReport } from '../shared/cssParity/types';
import type { Query, Workspace } from '../shared/platform';
import { useDomMethods } from './domMethods';

vi.mock('../renderer/map/DependencyMap', () => ({ default: () => null }));
vi.mock('../renderer/systems/Systems', () => ({ Systems: () => <p>System contracts</p> }));
vi.mock('../renderer/simulation/Simulator', () => ({ Simulator: () => <p>Simulation plan</p> }));
vi.mock('../renderer/review/Timeline', () => ({ Timeline: () => <p>Revision timeline</p> }));
vi.mock('../renderer/Source', () => ({ default: () => null }));
vi.mock('../renderer/assistant/Assistant', () => ({ default: () => null }));
vi.mock('../renderer/ui', async (original) => ({
  ...(await original<typeof import('../renderer/ui')>()),
  download: vi.fn(),
}));

useDomMethods();
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const file = 'src/card.css';
const finding: CssFinding = {
  ruleId: 'hardcoded-color',
  category: 'tokens',
  severity: 'error',
  file,
  line: 12,
  column: 9,
  selector: '.card',
  property: 'color',
  actual: '#fff',
  expected: 'var(--paper)',
  message: 'Raw color literal',
  confidence: 'high',
  autoFixable: true,
  patch: { file, oldText: '#fff', newText: '<img src="example">', startOffset: 100, endOffset: 104 },
  agentGuidance: 'Use the paper token.',
  fingerprint: 'first',
};
const report: CssParityReport = {
  tool: 'css-parity',
  schemaVersion: '1.2',
  warnings: [],
  partial: false,
  summary: {
    filesScanned: 2,
    stylesheetsScanned: 2,
    markupFilesScanned: 0,
    tokensDefined: 3,
    themesDetected: ['dark'],
    totalFindings: 2,
    truncated: false,
    suppressedByBaseline: 0,
    parityScore: 87,
    error: 1,
    warning: 1,
    info: 0,
    autoFixable: 1,
    byRule: { 'hardcoded-color': 1, 'important-override': 1 },
  },
  tokenInventory: { colors: [], spacing: [] },
  findings: [
    finding,
    {
      ...finding,
      file: 'src/nav.css',
      ruleId: 'important-override',
      category: 'cascade',
      message: 'Override found',
      severity: 'warning',
      patch: null,
      autoFixable: false,
      fingerprint: 'second',
      agentGuidance: 'Check specificity.',
    },
  ],
};

const button = (name: string) => screen.getByText(name, { selector: 'button' });
const click = (name: string) => fireEvent.click(button(name));
const back = () => fireEvent.click(screen.getByTitle('Back (Alt+Left)'));
const edit = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const result = () => screen.findByText(finding.message, {}, { timeout: 5000 });

async function setup(desktop = false) {
  const path = 'index.ts';
  const workspace: Workspace = {
    id: 'project',
    entry: path,
    location: 'repo',
    name: 'Project',
    summary: { files: 3, symbols: 0, edges: 0, skipped: 0, languages: [], updated: 1 },
  };
  const scan = vi.fn(async (_input: CssParityQuery) => report);
  vi.stubGlobal('innerWidth', 720);
  vi.stubGlobal('yggdrasil', {
    query: async (q: Query) => {
      if (q.type === 'cssParity') return scan(q);
      if (q.type === 'detail')
        return {
          path: q.path,
          imports: [],
          dependents: [],
          symbols: [],
          language: 'CSS',
          lines: 20,
          bytes: 200,
        };
      throw new Error('Unexpected query ' + q.type);
    },
  });
  const selected: { current?: Snapshot } = {};
  const show = (revision: number) => (
    <IndexRevision.Provider value={revision}>
      <Workbench
        workspace={workspace}
        desktop={desktop}
        selected={selected}
        blocked={false}
        choose={vi.fn()}
        refresh={vi.fn()}
        pick={vi.fn()}
        start={{
          mode: '2d',
          current: {
            view: desktop ? 'Review' : 'Architecture',
            timeline: desktop,
            root: path,
            path,
            line: 1,
            depth: 1,
          },
        }}
      />
    </IndexRevision.Provider>
  );
  const panel = render(show(1));
  await screen.findByText(desktop ? 'Revision timeline' : 'System contracts', {}, { timeout: 5000 });
  expect(scan).not.toHaveBeenCalled();
  return { selected, scan, update: (revision: number) => panel.rerender(show(revision)) };
}

it('opens one Architecture panel from desktop Review and restores the previous section with Back', async () => {
  const { scan } = await setup(true);
  click('CSS parity');
  await result();
  expect(button('Architecture')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByRole('region', { name: 'CSS parity' })).toHaveLength(1);
  expect(scan).toHaveBeenCalledExactlyOnceWith({ type: 'cssParity', dir: '' });
  back();
  await screen.findByText('Revision timeline');
  expect(button('Timeline')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByTitle('Forward (Alt+Right)'));
  await result();
  expect(button('CSS parity')).toHaveAttribute('aria-pressed', 'true');
});

it('keeps browser tabs exclusive and preserves the finding filters through Auri, Source and Back', async () => {
  const { selected } = await setup();
  expect(screen.queryByText('Review', { selector: 'button' })).toBeNull();
  click('Boundaries');
  await screen.findByText('Import boundaries', {}, { timeout: 5000 });
  click('CSS parity');
  await result();
  expect(button('Boundaries')).toHaveAttribute('aria-pressed', 'false');
  edit('Filter by file or text', 'CARD.CSS');
  click('Ask Auri');
  expect(selected.current?.auri).toMatchObject({ path: file, line: 12 });
  expect(selected.current?.current.view).toBe('Architecture');
  fireEvent.click(screen.getByTitle('Hide Auri'));
  click('src/card.css:12:9');
  expect(selected.current?.current).toMatchObject({ view: 'Source', path: file, line: 12 });
  back();
  await result();
  expect(screen.getByLabelText('Filter by file or text')).toHaveValue('CARD.CSS');
  click('Refactoring simulator');
  await screen.findByText('Simulation plan');
  expect(button('CSS parity')).toHaveAttribute('aria-pressed', 'false');
  click('Systems');
  await screen.findByText('System contracts');
  expect(button('Systems')).toHaveAttribute('aria-pressed', 'true');
  back();
  await screen.findByText('Simulation plan');
  back();
  await result();
});

it('filters the 13 rules locally, previews untrusted text and exports the unfiltered report', async () => {
  const { scan } = await setup();
  click('CSS parity');
  await result();
  expect(screen.getByText('Parity score 87/100')).toBeVisible();
  expect(within(screen.getByLabelText('Rule')).getAllByRole('option')).toHaveLength(14);
  fireEvent.click(
    within(screen.getByLabelText('Filter findings')).getByRole('button', { name: /warning 1/i }),
  );
  expect(screen.queryByText(finding.message)).toBeNull();
  edit('Rule', 'hardcoded-color');
  expect(screen.getByText('No findings match these filters.')).toBeVisible();
  click('All severities');
  expect(screen.getByText(finding.agentGuidance)).toBeVisible();
  expect(screen.queryByText('Override found')).toBeNull();
  fireEvent.click(screen.getByText('Preview replacement'));
  expect(screen.getByLabelText('Original')).toHaveTextContent('#fff');
  const preview = screen.getByLabelText('Proposed');
  expect(preview).toHaveTextContent('<img src="example">');
  expect(preview.querySelector('img')).toBeNull();
  click('Export JSON');
  expect(download).toHaveBeenCalledWith('css-parity.json', JSON.stringify(report, null, 2));
  click('Clear filters');
  edit('Filter by file or text', 'Specificity');
  expect(screen.getByText('Override found')).toBeVisible();
  expect(screen.queryByText(finding.message)).toBeNull();
  expect(scan).toHaveBeenCalledOnce();
});

it('scans submitted folders only, clears stale results on index changes and ignores late responses', async () => {
  const { scan, update } = await setup();
  click('CSS parity');
  await result();
  edit('Folder', '../private');
  expect(button('Scan folder')).toBeDisabled();
  edit('Folder', 'src/');
  expect(scan).toHaveBeenCalledOnce();
  let finish!: (report: CssParityReport) => void;
  scan.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  click('Scan folder');
  await waitFor(() => expect(scan).toHaveBeenLastCalledWith({ type: 'cssParity', dir: 'src' }));
  expect(screen.getByText('Checking CSS parity…')).toBeVisible();
  expect(screen.queryByText(/Parity score/)).toBeNull();
  scan.mockResolvedValueOnce({ ...report, partial: true, warnings: ['File limit reached'] });
  update(2);
  await screen.findByText('File limit reached');
  expect(scan).toHaveBeenCalledTimes(3);
  expect(scan).toHaveBeenLastCalledWith({ type: 'cssParity', dir: 'src' });
  await act(async () => finish(report));
  expect(screen.getByText(/Partial scan/)).toHaveTextContent('unused tokens');
  expect(screen.getByText('undefined-var (not checked)')).toBeInTheDocument();
  edit('Rule', 'undefined-var');
  expect(screen.getByText('This rule requires a complete scan.')).toBeVisible();
  edit('Rule', '');
  expect(screen.queryByText(/Parity score/)).toBeNull();
  scan.mockResolvedValueOnce({
    ...report,
    summary: { ...report.summary, truncated: true, totalFindings: 40 },
  });
  update(3);
  await screen.findByText(/Results truncated/);
  expect(screen.queryByText(/Parity score/)).toBeNull();
});

it('recovers from scan errors and distinguishes an empty folder from a clean scan', async () => {
  const { scan } = await setup();
  scan.mockRejectedValueOnce(new Error('Failed to read styles'));
  click('CSS parity');
  expect(await screen.findByRole('alert')).toHaveTextContent('Failed to read styles');
  const clean = {
    ...report,
    findings: [],
    summary: {
      ...report.summary,
      totalFindings: 0,
      error: 0,
      warning: 0,
      autoFixable: 0,
      byRule: {},
      parityScore: 100,
    },
  };
  scan.mockResolvedValueOnce({
    ...clean,
    summary: { ...clean.summary, filesScanned: 0, stylesheetsScanned: 0 },
  });
  click('Rescan');
  await screen.findByText(/No indexed stylesheets/);
  expect(screen.queryByText(/Parity score/)).toBeNull();
  scan.mockResolvedValueOnce(clean);
  click('Rescan');
  await screen.findByText('No CSS parity issues found.');
  expect(screen.getByText('Parity score 100/100')).toBeVisible();
});

it('rejects excluded folders and never revives a previous report during a new scan of the same folder', async () => {
  const { scan } = await setup();
  click('CSS parity');
  await result();
  edit('Folder', 'app/node_modules/lib');
  expect(button('Scan folder')).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Excluded folders');
  let resolveFolder!: (value: CssParityReport) => void;
  let resolveWorkspace!: (value: CssParityReport) => void;
  scan.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFolder = resolve;
      }),
  );
  scan.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveWorkspace = resolve;
      }),
  );
  edit('Folder', 'src');
  click('Scan folder');
  await waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
  expect(button('Rescan')).toBeDisabled();
  fireEvent.submit(button('Rescan').closest('form')!);
  click('All folders');
  await waitFor(() => expect(scan).toHaveBeenCalledTimes(3));
  expect(scan).toHaveBeenLastCalledWith({ type: 'cssParity', dir: '' });
  expect(screen.queryByText('Export JSON')).toBeNull();
  expect(screen.queryByText(finding.message)).toBeNull();
  await act(async () => resolveWorkspace({ ...report, findings: [report.findings[1]] }));
  await act(async () => resolveFolder(report));
  expect(screen.getByText('Override found')).toBeVisible();
  expect(screen.queryByText(finding.message)).toBeNull();
  expect(scan).toHaveBeenCalledTimes(3);
});

it('finds omitted rules in a capped report and keeps text search local to the selected results', async () => {
  const { scan } = await setup();
  const base = {
    ...report,
    summary: { ...report.summary, totalFindings: 501, error: 500, truncated: true },
    findings: Array.from({ length: 500 }, (_, i) => ({ ...finding, line: i + 1, fingerprint: 'f' + i })),
  };
  scan.mockResolvedValueOnce(base).mockResolvedValueOnce({
    ...base,
    summary: { ...base.summary, matchedFindings: 1, truncated: false },
    findings: [report.findings[1]],
  });
  click('CSS parity');
  await screen.findByText(/Results truncated/);
  expect(screen.getAllByRole('article')).toHaveLength(25);
  edit('Rule', 'important-override');
  expect(screen.queryByText('No findings match these filters.')).toBeNull();
  await screen.findByText('Override found');
  expect(scan).toHaveBeenLastCalledWith({ type: 'cssParity', dir: '', ruleId: 'important-override' });
  edit('Filter by file or text', 'nav.css:12');
  expect(screen.getByText('Override found')).toBeVisible();
  expect(scan).toHaveBeenCalledTimes(2);
  click('Clear filters');
  expect(screen.getAllByRole('article')).toHaveLength(25);
  expect(scan).toHaveBeenCalledTimes(2);
});

it('preserves keyboard focus, page and replacement preview through source navigation', async () => {
  const { scan } = await setup();
  scan.mockResolvedValue({
    ...report,
    summary: { ...report.summary, totalFindings: 51, error: 51, warning: 0 },
    findings: Array.from({ length: 51 }, (_, i) => ({
      ...finding,
      file: 'src/row' + (i + 1) + '.css',
      fingerprint: 'row' + i,
    })),
  });
  click('CSS parity');
  await screen.findByText('1–25 of 51 findings');
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByText('26–50 of 51 findings')).toHaveFocus();
  const location = 'src/row43.css:12:9';
  const preview = () => screen.getByLabelText('Preview replacement at ' + location);
  fireEvent.click(preview());
  click(location);
  back();
  await screen.findByText('26–50 of 51 findings');
  expect(button(location)).toHaveFocus();
  expect(preview().closest('details')).toHaveAttribute('open');
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByText('51–51 of 51 findings')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(1);
  edit('Filter by file or text', 'row3.css');
  expect(button('src/row3.css:12:9')).toBeVisible();
  expect(screen.queryByTitle('Next page')).toBeNull();
});

it('keeps the search input and caret during reindexing while hiding stale matches', async () => {
  const { scan, update } = await setup();
  click('CSS parity');
  await result();
  const field = screen.getByLabelText('Filter by file or text') as HTMLInputElement;
  field.focus();
  edit('Filter by file or text', 'card');
  field.setSelectionRange(2, 2);
  update(2);
  expect(field).toHaveFocus();
  expect(field.selectionStart).toBe(2);
  expect(screen.queryByText(finding.message)).toBeNull();
  await result();
  expect(field).toHaveFocus();
  expect(scan).toHaveBeenCalledTimes(2);
});
