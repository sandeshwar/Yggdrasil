import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ModelSetup } from '../renderer/assistant/ModelSetup';
import { initialConnection, providers, type ModelOption } from '../shared/model';
import type { AssistantBridge } from '../shared/assistant';

function setup() {
  const listModels = vi.fn<AssistantBridge['listModels']>();
  const chatGPT = vi.fn(async (action: string) =>
    action === 'accounts' ? [] : { account: 'Sample', key: 'opaque' },
  );
  const disconnectChatGPT = vi.fn(async () => true);
  const bridge = { listModels, chatGPT, disconnectChatGPT } as unknown as AssistantBridge;
  function Form() {
    const [connection, configure] = useState(initialConnection);
    return <ModelSetup {...{ connection, configure, bridge, changeEndpoint: configure, locked: false }} />;
  }
  render(<Form />);
  fireEvent.click(screen.getByText('Set up a model'));
  return { listModels, chatGPT, disconnectChatGPT };
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (label: string) => fireEvent.click(screen.getByText(label));

it('starts with manual entry, lists on demand, preserves an unlisted choice and clears stale credentials', async () => {
  const { listModels } = setup();
  expect(listModels).not.toHaveBeenCalled();
  expect(screen.getByText('Done')).toBeDisabled();
  change('Provider', 'anthropic');
  expect(screen.getByText('Fetch models')).toBeDisabled();
  change('API key', 'first');
  listModels.mockResolvedValueOnce([{ id: 'one' }]).mockResolvedValueOnce([{ id: 'two' }]);
  click('Fetch models');
  await screen.findByText('one');
  expect(listModels).toHaveBeenCalledWith({
    provider: 'anthropic',
    endpoint: providers.anthropic.endpoint,
    key: 'first',
  });
  change('Model', 'one');
  click('Refresh models');
  await screen.findByText('two');
  expect(screen.getByLabelText('Model')).toHaveValue('one');
  click('Enter ID manually');
  change('Model', 'different');
  expect(screen.getByText('Done')).toBeEnabled();
  change('Provider', 'opencode-go');
  expect(screen.getByLabelText('API key')).toHaveValue('');
  expect(screen.getByLabelText('Model')).toHaveValue('');
  expect(screen.getByText('Done')).toBeDisabled();
  expect(screen.queryByText('two')).toBeNull();
});

it('ignores results from an old endpoint and allows manual setup on errors and empty lists', async () => {
  const { listModels } = setup();
  let send!: (models: ModelOption[]) => void;
  listModels
    .mockReturnValueOnce(
      new Promise((resolve) => {
        send = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce([]);
  click('Fetch models');
  expect(screen.getByText('Fetching…')).toBeDisabled();
  change('Chat Completions endpoint', 'http://localhost:8080/v1/chat/completions');
  await act(async () => send([{ id: 'old' }]));
  expect(screen.queryByText('old')).toBeNull();
  click('Fetch models');
  await screen.findByText('Unavailable');
  change('Model', 'mine');
  click('Fetch models');
  await screen.findByText(/No models found/);
  expect(screen.getByLabelText('Model')).toHaveValue('mine');
  click('Done');
  expect(screen.getByText('Model connection').closest('details')).not.toHaveAttribute('open');
});

it('uses a desktop account session for ChatGPT and disconnects on clear', async () => {
  const { listModels, chatGPT, disconnectChatGPT } = setup();
  change('Provider', 'chatgpt');
  expect(chatGPT).toHaveBeenCalledWith('accounts');
  expect(screen.getByText('Fetch models')).toBeDisabled();
  expect(screen.queryByLabelText(/API key/)).toBeNull();
  click('Continue with ChatGPT');
  await screen.findByText('Sample');
  listModels.mockResolvedValueOnce([{ id: 'available' }]);
  click('Fetch models');
  await screen.findByText('available');
  expect(listModels).toHaveBeenCalledWith({
    provider: 'chatgpt',
    endpoint: providers.chatgpt.endpoint,
    key: 'opaque',
  });
  click('Clear settings');
  expect(disconnectChatGPT).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Sample')).toBeNull();
});
