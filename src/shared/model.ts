import type { Connection } from './assistant.js';

export const providers = {
  chat: {
    name: 'Ollama / Chat Completions',
    endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
    api: 'chat',
  },
  responses: {
    name: 'OpenAI · Responses API',
    endpoint: 'https://api.openai.com/v1/responses',
    api: 'responses',
  },
  'openai-chat': {
    name: 'OpenAI · Chat Completions',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    api: 'chat',
  },
  chatgpt: {
    name: 'ChatGPT · Sign in',
    endpoint: 'https://api.openai.com/v1/responses',
    api: 'responses',
  },
  anthropic: {
    name: 'Anthropic · Claude',
    endpoint: 'https://api.anthropic.com/v1/messages',
    api: 'messages',
  },
  opencode: {
    name: 'OpenCode · Zen',
    endpoint: 'https://opencode.ai/inference/openai/v1/chat/completions',
    api: 'chat',
  },
  'opencode-go': {
    name: 'OpenCode Go',
    endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
    api: 'chat',
  },
  openrouter: {
    name: 'OpenRouter',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    api: 'chat',
  },
} as const;
export type Provider = keyof typeof providers;
export type ModelSource = Pick<Connection, 'endpoint' | 'key' | 'provider' | 'savedKey'>;
export type ModelOption = { id: string; name?: string };
export const initialConnection: Connection = {
  provider: 'chat',
  endpoint: providers.chat.endpoint,
  model: '',
  key: '',
};
export function openCode(provider?: Provider) {
  return provider === 'opencode' || provider === 'opencode-go';
}
export function fixedEndpoint(provider?: Provider) {
  return provider === 'chatgpt' || openCode(provider);
}
const routes = { chat: '/chat/completions', responses: '/responses', messages: '/messages' };
export function endpointUrl({ endpoint, provider = 'chat' }: ModelSource) {
  if (typeof provider !== 'string' || !Object.prototype.hasOwnProperty.call(providers, provider))
    throw new Error('Unknown model provider.');
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || /[\x00-\x20?#]/.test(endpoint))
    throw new Error('Use a full endpoint without whitespace, query strings or fragments.');
  if (fixedEndpoint(provider) && endpoint !== providers[provider].endpoint)
    throw new Error('Use the selected provider’s endpoint.');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('Enter a full model endpoint.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) || url.username || url.password)
    throw new Error('Use HTTPS or loopback HTTP without credentials in the URL.');
  // Accept a server origin or a versioned API base. Preserve custom proxy paths.
  const path = url.pathname.replace(/\/+$/, '');
  const route = routes[providers[provider].api];
  if (!path || path.endsWith('/v1')) url.pathname = (path || '/v1') + route;
  else if (path.endsWith(route)) url.pathname = path;
  return url;
}
export function resolvedConnection(source: Connection): Connection {
  try {
    return { ...source, endpoint: endpointUrl(source).href };
  } catch {
    // Allow partial URLs while editing. Both configured() and the desktop validate before sending.
    return source;
  }
}
export function modelsUrl(source: ModelSource) {
  const url = endpointUrl(source);
  if (openCode(source.provider)) {
    url.pathname = url.pathname.replace('/openai/v1/chat/completions', '/v1/models');
  } else {
    url.pathname =
      url.pathname.replace(/\/(?:chat\/completions|responses|messages)\/?$/, '').replace(/\/$/, '') +
      '/models';
  }
  return url;
}
export function needsKey(source: ModelSource) {
  const { provider, endpoint } = source;
  return (
    provider === 'chatgpt' ||
    openCode(provider) ||
    /^https:\/\/(api\.openai\.com|api\.anthropic\.com|openrouter\.ai)(\/|$)/i.test(endpoint)
  );
}
export function configured(connection: Connection) {
  try {
    endpointUrl(connection);
    return (
      !!connection.model.trim() && (!needsKey(connection) || !!connection.key.trim() || !!connection.savedKey)
    );
  } catch {
    return false;
  }
}

// Use the same body for desktop requests and previews. Never spread credentials into it.
export function completionBody(
  { provider = 'chat', model }: Connection,
  messages: { role: string; content: string }[],
) {
  const api = providers[provider].api;
  const base = { model: model.trim(), stream: provider === 'chatgpt' };
  if (api === 'chat') return { ...base, messages };
  const instructions = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  const input = messages.filter((m) => m.role !== 'system');
  if (api === 'responses') return { ...base, store: false, instructions, input };
  return { ...base, system: instructions, max_tokens: 8192, messages: input };
}
