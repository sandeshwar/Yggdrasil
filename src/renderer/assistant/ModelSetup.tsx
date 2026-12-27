import { useEffect, useRef, useState } from 'react';
import { Check, PlugZap, RefreshCw } from 'lucide-react';
import type { AssistantBridge, Connection } from '../../shared/assistant';
import {
  configured,
  fixedEndpoint,
  initialConnection,
  modelsUrl,
  needsKey,
  openCode,
  providers,
  resolvedConnection,
  type ModelOption,
  type Provider,
} from '../../shared/model';
import { message } from '../ui';

type Props = {
  connection: Connection;
  bridge: AssistantBridge;
  configure: (connection: Connection) => void;
  changeEndpoint: (connection: Connection) => void;
  locked: boolean;
};

function Account({
  bridge,
  connection,
  changeEndpoint,
}: Pick<Props, 'bridge' | 'connection' | 'changeEndpoint'>) {
  const [accounts, setAccounts] = useState<ModelOption[]>([]);
  const [client, select] = useState('');
  const [pending, wait] = useState(false);
  const [error, fail] = useState('');
  const login = useRef(false);
  useEffect(() => {
    if (connection.key) return;
    let disposed = false;
    bridge.chatGPT('accounts').then(
      (rows) => {
        if (disposed) return;
        setAccounts(rows);
        select(rows[0]?.id ?? '');
      },
      (e) => {
        if (!disposed) fail(message(e));
      },
    );
    return () => {
      disposed = true;
      if (login.current) bridge.disconnectChatGPT();
      login.current = false;
    };
  }, [bridge, connection.key]);
  async function signIn() {
    wait(true);
    fail('');
    login.current = true;
    try {
      const session = await bridge.chatGPT('login', client || undefined);
      if (login.current) changeEndpoint({ ...connection, ...session, model: '' });
    } catch (e) {
      if (login.current) fail(message(e));
    } finally {
      login.current = false;
      wait(false);
    }
  }
  return (
    <>
      {connection.key ? (
        <div className="spread">
          <span className="wrap">{connection.account}</span>
          <button
            className="small"
            onClick={() => {
              changeEndpoint({ ...connection, account: undefined, key: '', model: '' });
              bridge.disconnectChatGPT().then(
                (confirmed) => {
                  if (!confirmed)
                    fail(
                      'Signed out locally. To confirm revocation, disconnect Yggdrasil in ChatGPT settings.',
                    );
                },
                () => fail('Check your connection and disconnect Yggdrasil in ChatGPT settings.'),
              );
            }}
          >
            Sign out
          </button>
        </div>
      ) : (
        <>
          {!!accounts.length && (
            <label>
              ChatGPT account
              <select value={client} onChange={(e) => select(e.target.value)} disabled={pending}>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
                <option value="">Add an account</option>
              </select>
            </label>
          )}
          {pending ? (
            <div className="spread">
              <span role="status">Waiting for browser sign-in…</span>
              <button className="small" onClick={() => bridge.disconnectChatGPT()}>
                Cancel sign-in
              </button>
            </div>
          ) : (
            <button className="primary" onClick={signIn}>
              Continue with ChatGPT
            </button>
          )}
          <p>Use your ChatGPT plan for eligible requests. Sign in through your browser.</p>
        </>
      )}
      {error && (
        <p role="alert" className="warning wrap">
          {error}
        </p>
      )}
    </>
  );
}

const labels = {
  chat: 'Chat Completions endpoint',
  responses: 'Responses endpoint',
  messages: 'Messages endpoint',
};

export function ModelSetup({ connection, bridge, configure, changeEndpoint, locked }: Props) {
  const { provider = 'chat', model, key, savedKey, endpoint } = connection;
  const preset = providers[provider];
  const destination = resolvedConnection(connection).endpoint;
  const ready = configured(connection);
  const [models, setModels] = useState<ModelOption[]>();
  const [manual, setManual] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, fail] = useState('');
  const serial = useRef(0);
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    setModels(undefined);
    setManual(false);
    setLoading(false);
    fail('');
    return () => {
      serial.current++;
    };
  }, [provider, key, savedKey, endpoint]);
  let catalog = '',
    invalid = '';
  try {
    catalog = modelsUrl(connection).href;
  } catch (error) {
    invalid = message(error);
  }
  async function fetchModels() {
    const request = ++serial.current;
    setLoading(true);
    fail('');
    try {
      const rows = await bridge.listModels({
        provider,
        endpoint: destination,
        key,
        ...(savedKey ? { savedKey } : {}),
      });
      if (request !== serial.current) return;
      setModels(rows);
      setManual(false);
    } catch (error) {
      if (request === serial.current) fail(message(error));
    } finally {
      if (request === serial.current) setLoading(false);
    }
  }
  function reset(next?: Provider) {
    serial.current++;
    setLoading(false);
    setManual(false);
    if (provider === 'chatgpt') bridge.disconnectChatGPT();
    changeEndpoint(
      next ? { ...initialConnection, provider: next, endpoint: providers[next].endpoint } : initialConnection,
    );
    setModels(undefined);
    fail('');
  }
  const missing = !!model && !models?.some((m) => m.id === model);
  return (
    <details className={'auri-connect' + (ready ? '' : ' needs-model')} ref={panel}>
      <summary>
        <span className="connection-icon">{ready ? <Check size={16} /> : <PlugZap size={18} />}</span>
        <span className="connection-label">
          <strong>{ready ? 'Model connection' : 'Set up a model'}</strong>
          <span className={ready ? 'clip' : ''} title={ready ? model : undefined}>
            {ready
              ? preset.name + ' · ' + model
              : 'Connect a model to ask Auri. Local checks work without one.'}
          </span>
        </span>
      </summary>
      <fieldset disabled={locked}>
        <label>
          Provider
          <select value={provider} onChange={(e) => reset(e.target.value as Provider)}>
            {Object.entries(providers).map(([value, item]) => (
              <option key={value} value={value}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        {fixedEndpoint(provider) ? (
          <code className="wrap">{endpoint}</code>
        ) : (
          <label>
            {labels[preset.api]}
            <input
              aria-label={labels[preset.api]}
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              value={endpoint}
              placeholder={preset.endpoint}
              onChange={(e) =>
                changeEndpoint({
                  ...connection,
                  endpoint: e.target.value,
                  key: '',
                  savedKey: undefined,
                  model: '',
                })
              }
            />
          </label>
        )}
        {destination !== endpoint && (
          <p className="wrap">
            Requests go to <b>{destination}</b>
          </p>
        )}
        {invalid && (
          <p className="warning" role="alert">
            {invalid}
          </p>
        )}
        {provider === 'chatgpt' ? (
          <Account {...{ bridge, connection, changeEndpoint }} />
        ) : (
          <label>
            {needsKey(connection) ? 'API key' : 'API key · optional'}
            <input
              type="password"
              autoComplete="off"
              maxLength={8192}
              value={key}
              placeholder={
                savedKey
                  ? 'Saved API key · type to replace'
                  : openCode(provider)
                    ? 'OpenCode API key'
                    : undefined
              }
              onChange={(e) => configure({ ...connection, key: e.target.value, savedKey: undefined })}
            />
          </label>
        )}
        {savedKey && (
          <button
            className="auri-link"
            onClick={() => configure({ ...connection, key: '', savedKey: undefined })}
          >
            Remove saved key
          </button>
        )}
        <div className="spread">
          <span>Model</span>
          <button
            className="small"
            onClick={fetchModels}
            disabled={
              loading ||
              !!invalid ||
              (!key.trim() && !savedKey && needsKey(connection) && !openCode(provider))
            }
            title={catalog ? 'Fetch model IDs from ' + catalog : undefined}
          >
            <RefreshCw size={13} />
            {loading ? 'Fetching…' : models ? 'Refresh models' : 'Fetch models'}
          </button>
        </div>
        {models?.length && !manual ? (
          <select
            aria-label="Model"
            value={model}
            onChange={(e) => configure({ ...connection, model: e.target.value })}
          >
            <option value="">Choose a model</option>
            {missing && <option value={model}>{model} (unlisted)</option>}
            {models.map(({ id, name }) => (
              <option key={id} value={id}>
                {name ? name + ' · ' + id : id}
              </option>
            ))}
          </select>
        ) : (
          <input
            placeholder="Model identifier"
            aria-label="Model"
            autoComplete="off"
            spellCheck={false}
            maxLength={256}
            value={model}
            onChange={(e) => configure({ ...connection, model: e.target.value })}
          />
        )}
        {models && (
          <div className="spread">
            <span role="status">
              {models.length
                ? models.length + (models.length === 1 ? ' model' : ' models')
                : 'No models found. Enter a model ID.'}
            </span>
            {!!models.length && (
              <button className="auri-link" onClick={() => setManual(!manual)}>
                {manual ? 'Choose from list' : 'Enter ID manually'}
              </button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="warning wrap">
            {error}
          </p>
        )}
        <p>
          Auri remembers this connection across workspaces and restarts. Fetching models sends no project
          data.
        </p>
        <div className="spread">
          <button className="small" onClick={() => reset()}>
            Clear settings
          </button>
          <button
            className="primary"
            disabled={!ready}
            onClick={() => {
              if (panel.current) {
                panel.current.open = false;
                panel.current.querySelector('summary')?.focus();
              }
            }}
          >
            Done
          </button>
        </div>
      </fieldset>
    </details>
  );
}
