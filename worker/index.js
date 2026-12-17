// Standalone Cloudflare Worker for a personal LLM Edge Bench deployment.
// One origin, one private relay token, fixed HTTPS destinations. No logs or response cache.
const providers = new Set([
  'https://api.openai.com/v1',
  'https://generativelanguage.googleapis.com/v1beta/openai',
  'https://api.anthropic.com/v1',
  'https://openrouter.ai/api/v1',
  'https://api.groq.com/openai/v1',
  'https://api.deepseek.com',
  'https://api.deepseek.com/v1',
]);

const MAX_BODY = 8 * 1024 * 1024;
async function readJson(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) throw new SyntaxError();
  const decoder = new TextDecoder();
  let text = '',
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > MAX_BODY) {
      await reader.cancel();
      throw new RangeError();
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function allowed(base, env) {
  const pinned = env.API_BASE?.trim().replace(/\/+$/, '');
  if (!pinned) return !env.PROVIDER_KEY && providers.has(base);
  if (base !== pinned) return false;
  const url = new URL(pinned);
  return (
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !/[?#]/.test(pinned) &&
    url.hostname.includes('.') &&
    !/^(?:\d+\.){3}\d+$/.test(url.hostname) &&
    !/\.(localhost|local|internal)\.?$/i.test(url.hostname)
  );
}

export default {
  async fetch(request, env) {
    const origin = env.ALLOWED_ORIGIN || 'https://theomgdev.github.io';
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
    });
    const fail = (status, reason) => {
      headers.set('X-Edge-Error', reason);
      return new Response(JSON.stringify({ error: reason }), { status, headers });
    };
    if (request.headers.get('Origin') !== origin || origin === '*' || origin === 'null')
      return fail(403, 'origin');
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Expose-Headers', 'X-Edge-Error, Retry-After');
    const url = new URL(request.url);
    if (url.pathname !== '/api/llm' || url.search) return fail(404, 'route');
    if (request.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Methods', 'POST');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Edge-Token');
      headers.set('Access-Control-Max-Age', '600');
      return new Response(null, { status: 204, headers });
    }
    if (request.method !== 'POST') return fail(405, 'method');
    if (!env.WORKER_TOKEN || env.WORKER_TOKEN.length < 24) return fail(503, 'setup');
    if (request.headers.get('X-Edge-Token') !== env.WORKER_TOKEN) return fail(401, 'token');
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return fail(415, 'json');
    let input;
    try {
      input = await readJson(request);
    } catch (e) {
      return fail(e instanceof RangeError ? 413 : 400, 'body');
    }
    if (!input || typeof input.baseUrl !== 'string') return fail(400, 'body');
    const { baseUrl, path, method, apiKey, payload } = input;
    try {
      if (!allowed(baseUrl, env)) return fail(403, 'target');
    } catch {
      return fail(503, 'setup');
    }
    if (method === 'CHECK' && path === '/check')
      return new Response(JSON.stringify({ service: 'llm-edge-bench', storedKey: !!env.PROVIDER_KEY }), {
        headers,
      });
    const chat = method === 'POST' && path === '/chat/completions';
    if (!chat && !(method === 'GET' && path === '/models')) return fail(404, 'route');
    if (chat && (!Array.isArray(payload?.messages) || typeof payload.model !== 'string' || payload.stream))
      return fail(400, 'body');
    if (env.PROVIDER_KEY && apiKey) return fail(400, 'two-keys');
    const key = env.PROVIDER_KEY || apiKey;
    const upstream = new Headers({ accept: 'application/json', 'content-type': 'application/json' });
    if (key) {
      if (typeof key !== 'string' || /[^\x21-\x7e]/.test(key)) return fail(400, 'key');
      upstream.set('Authorization', 'Bearer ' + key);
    }
    try {
      const response = await fetch(baseUrl + path, {
        method,
        headers: upstream,
        redirect: 'manual',
        cache: 'no-store',
        signal: request.signal,
        body: chat ? JSON.stringify(payload) : undefined,
      });
      if (response.status >= 300 && response.status < 400) return fail(502, 'redirect');
      const retry = response.headers.get('retry-after');
      if (retry) headers.set('Retry-After', retry);
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return fail(502, 'upstream');
    }
  },
};
