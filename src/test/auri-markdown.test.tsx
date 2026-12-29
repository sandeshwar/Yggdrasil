import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatMarkdown } from '../renderer/assistant/ChatMarkdown';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('formats explanations with lists, inline code and tables', () => {
  const text = [
    '# Review',
    '',
    'Check **both** `id` values.',
    '',
    '2. Verify',
    '3. Retest',
    '',
    '| Site | Risk |',
    '| --- | --- |',
    '| A | *High* |',
  ].join('\n');
  render(<ChatMarkdown text={text} />);
  expect(screen.getByRole('heading')).toHaveTextContent('Review');
  expect(screen.getByText('both').tagName).toBe('STRONG');
  expect(screen.getByText('id').tagName).toBe('CODE');
  expect(screen.getByRole('list')).toHaveAttribute('start', '2');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(screen.getByRole('cell', { name: 'High' })).toBeInTheDocument();
});

it('copies the code verbatim without its fence and copies the original response separately', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const code = 'const x = 1;\n\n  console.log(x);';
  const text = ['Example', '', '~~~ts', code, '~~~'].join('\n');
  render(<ChatMarkdown text={text} />);
  expect(screen.getByText('ts')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
  await screen.findByText('Copied');
  expect(writeText).toHaveBeenLastCalledWith(code);
  fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));
  expect(writeText).toHaveBeenLastCalledWith(text);
  await waitFor(() => expect(screen.getAllByText('Copied')).toHaveLength(2));
});

it('keeps model-provided HTML, scripts, URLs and images inert and reports clipboard failures', async () => {
  vi.stubGlobal('navigator', {});
  const text =
    '<script>alert(1)</script>\n\n[click](javascript:alert(1)) ![pixel](https://example.com/pixel)\n\n<img src=x onerror=alert(1)>';
  const { container } = render(<ChatMarkdown text={text} />);
  expect(container.querySelector('a, script, img, iframe, [src], [href]')).toBeNull();
  expect(container.textContent).toContain('<script>alert(1)</script>');
  fireEvent.click(screen.getByRole('button', { name: 'Copy response' }));
  expect(await screen.findByText('Copy failed')).toBeInTheDocument();
});

it('keeps empty table cells in place and escaped pipes inside formatted values', () => {
  const text = [
    '| File | Before | After |',
    '| --- | --- | --- |',
    '| cart | | fail |',
    '| | pass | **a\\|b** |',
    '| orders | | |',
    'api | pass | fail',
  ].join('\n');
  const { container } = render(<ChatMarkdown text={text} />);
  const rows = Array.from(container.querySelectorAll('tbody tr'), (row) =>
    Array.from(row.querySelectorAll('td'), (cell) => cell.textContent),
  );
  expect(rows).toEqual([
    ['cart', '', 'fail'],
    ['', 'pass', 'a|b'],
    ['orders', '', ''],
    ['api', 'pass', 'fail'],
  ]);
  expect(screen.getByText('a|b').tagName).toBe('STRONG');
});
