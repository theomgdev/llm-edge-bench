// Presets use Chat Completions, including compatibility routes on other providers.
export const providers = [
  ['OmniRoute', 'http://127.0.0.1:20128/v1', 'Use your OmniRoute key if browser access requires it.'],
  [
    'Ollama',
    'http://127.0.0.1:11434/v1',
    'Start Ollama, then select an installed model. Local access usually works without a key.',
  ],
  ['OpenAI', 'https://api.openai.com/v1', 'Choose a model that supports Chat Completions.'],
  [
    'Google Gemini',
    'https://generativelanguage.googleapis.com/v1beta/openai',
    'Use your Gemini API key and a Gemini model ID.',
  ],
  [
    'Anthropic Claude',
    'https://api.anthropic.com/v1',
    'Use a Claude Developer API key with workspace access. Some native features are unavailable.',
  ],
];

export function isLocal(url) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
}

export function baseProblem(value, hosted) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return 'Enter the full API base URL including http:// or https://.';
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || /[?#]/.test(url.href))
    return 'Use HTTP or HTTPS without credentials, query or fragment.';
  if (hosted && url.protocol === 'http:' && !isLocal(url))
    return 'Use HTTPS for remote APIs. For a private HTTP server, run the workbench locally with npm start.';
  const path = url.pathname.replace(/\/+$/, '');
  if (isLocal(url) && url.port === '11434' && ['', '/api', '/api/chat', '/api/generate'].includes(path))
    return 'For Ollama, use ' + url.origin + '/v1 and start the Ollama server.';
  if (/\/(chat\/completions|models|responses|messages|api\/chat)$/i.test(path))
    return 'Enter the base URL only. The workbench adds /models or /chat/completions.';
  const known = providers.find(([, base]) => url.origin === new URL(base).origin);
  if (known && !isLocal(url) && path !== new URL(known[1]).pathname)
    return `Use ${known[1]} for the ${known[0]} Chat Completions API.`;
  return '';
}

export function bridgeCommand(target, origin) {
  // Never interpolate untrusted punctuation into a terminal command.
  if (![target, origin].every((s) => /^[a-z0-9.:/_[\]-]+$/i.test(s))) return '';
  const customSite = origin !== 'https://theomgdev.github.io';
  return (
    'node bridge.mjs' +
    (customSite || target !== providers[0][1] ? ' ' + target : '') +
    (customSite ? ' ' + origin : '')
  );
}
