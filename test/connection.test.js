import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createBridge } from '../web/bridge.mjs';
import { LLMClient, parsePairingCode } from '../web/core/client.js';
import { providers, baseProblem, bridgeCommand } from '../web/js/endpoints.js';

const site = 'https://theomgdev.github.io';
const answer = { choices: [{ message: { content: '4' } }] };
for (const [name, baseUrl] of providers) {
  test(name + ' uses compatible discovery and chat routes', async (t) => {
    assert.equal(baseProblem(baseUrl, true), '');
    const apiKey = name === 'Ollama' ? '' : 'fixture';
    const client = new LLMClient({ baseUrl: baseUrl + '/', apiKey, model: 'demo' });
    const mock = t.mock.method(globalThis, 'fetch', async (url, req) => {
      assert.equal(req.headers.authorization, apiKey ? 'Bearer fixture' : undefined);
      if (req.method === 'GET') {
        assert.equal(url, baseUrl + '/models');
        assert.equal(req.headers['content-type'], undefined);
        return Response.json({ data: [{ id: 'demo' }] });
      }
      assert.equal(url, baseUrl + '/chat/completions');
      assert.equal(JSON.parse(req.body).model, 'demo');
      return Response.json(answer);
    });
    assert.deepEqual(await client.listModels(), ['demo']);
    assert.equal((await client.chat([])).text, '4');
    assert.equal(mock.mock.callCount(), 2);
  });
}

test('base validation guides mixed content, native routes and misplaced credentials', () => {
  for (const invalid of [
    'http://remote.test',
    'https://key@host',
    'https://host?key=x',
    'https://host/#key',
    'file:///dev/null',
    'http://localhost:11434/api',
    'https://api.openai.com/v1/responses',
    'https://api.anthropic.com/v1/messages',
    'https://generativelanguage.googleapis.com/v1beta',
    'https://host/v1/chat/completions/',
  ]) {
    assert.ok(baseProblem(invalid, true), invalid);
  }
  assert.equal(baseProblem('http://[::1]:11434/v1/', true), '');
  assert.equal(baseProblem('http://lan.test/v1', false), '');
  assert.equal(bridgeCommand(providers[0][1], site), 'node bridge.mjs');
  assert.equal(bridgeCommand('https://example.com/path&other', site), '');
  assert.equal(bridgeCommand('https://example.com/path', 'https://host;bad'), '');
  for (const code of ['1234', '0.' + 'a'.repeat(32), '65536.' + 'a'.repeat(32), '443.evil.example'])
    assert.ok(!parsePairingCode(code));
});

for (const [status, body, hint] of [
  [401, '', /API key/],
  [403, '', /permissions/],
  [404, '', /model ID/],
  [405, '', /route/],
  [413, '', /too long/],
  [400, 'context_length_exceeded', /history/],
  [422, '', /sampling/],
  [429, 'insufficient_quota', /quota/],
  [500, '', /provider/],
  [502, '', /provider/],
  [503, '', /provider/],
  [504, '', /provider/],
  [200, '<html>login</html>', /JSON/],
  [200, '{"error":"x"}', /gateway/],
  [200, '{"candidates":[]}', /Chat Completions/],
  [200, '{"choices":[{"finish_reason":"length"}]}', /Token limit/],
  [200, '{"choices":[{"finish_reason":"content_filter"}]}', /declined/],
]) {
  test('actionable HTTP ' + status + ' ' + hint, async (t) => {
    const f = t.mock.method(globalThis, 'fetch', async () => new Response(body, { status }));
    await assert.rejects(new LLMClient().chat([]), hint);
    assert.equal(f.mock.callCount(), 1);
  });
}
test('opaque failures and timeouts never replay a completion', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  const client = new LLMClient({ timeoutMs: 20 });
  await assert.rejects(client.chat([]), /model may have run/);
  f.mock.mockImplementation(
    (_, { signal }) =>
      new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
  );
  await assert.rejects(client.chat([]), /timed out/);
  assert.equal(f.mock.callCount(), 2);
  assert.equal(client.usage.errors, 2);
});
test('cancellation propagates and discovery failures never imply a model ran', async (t) => {
  const signal = AbortSignal.abort();
  const f = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('Failed to fetch');
  });
  const client = new LLMClient();
  await assert.rejects(client.chat([], {}, signal), { name: 'AbortError' });
  await assert.rejects(client.listModels(signal), { name: 'AbortError' });
  await assert.rejects(
    client.listModels(),
    (e) => e.code === 'connection' && !e.message.includes('model may'),
  );
  assert.equal(f.mock.callCount(), 1);
});
test('bridge rejects unsafe targets and site configuration', () => {
  for (const url of [
    'https://user:pass@host',
    'http://remote.example',
    'file:///tmp',
    'http://localhost:81/?key=secret',
  ])
    assert.throws(() => createBridge(url));
  for (const origin of ['*', 'http://remote.example', 'https://site/path', 'https://user@host'])
    assert.throws(() => createBridge(undefined, origin));
});
async function start(server, t) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('bridge pins origin, code, routes and target, strips untrusted headers and refuses redirects', async (t) => {
  const calls = [];
  const endpoint = await start(
    createServer((req, res) => {
      calls.push({ url: req.url, headers: req.headers });
      if (req.url.endsWith('/models')) res.writeHead(302, { location: '/redirect' });
      res.end(JSON.stringify(answer));
    }),
    t,
  );
  const { server, token, target } = createBridge(endpoint + '/v1', site, 'terminal-key');
  const proxy = (await start(server, t)) + '/api/llm';
  const payload = {
    baseUrl: target,
    method: 'POST',
    path: '/chat/completions',
    apiKey: 'browser',
    headers: { cookie: 'untrusted' },
    payload: { messages: [] },
  };
  const submit = (changes = {}, headers = {}) =>
    fetch(proxy, {
      method: 'POST',
      headers: { origin: site, 'x-edge-bridge': token, 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ ...payload, ...changes }),
    });
  const preflight = await fetch(proxy, { method: 'OPTIONS', headers: { origin: site } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), site);
  const denied = await submit({}, { origin: site + '.example' });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('access-control-allow-origin'), null);
  assert.equal((await submit({}, { 'x-edge-bridge': 'incorrect' })).status, 403);
  assert.equal((await submit({ baseUrl: endpoint })).status, 409);
  assert.equal((await submit({ path: '/admin' })).status, 404);
  assert.equal((await submit({ method: 'GET' })).status, 404);
  assert.equal(calls.length, 0);
  const result = await submit();
  assert.equal(result.headers.get('access-control-allow-origin'), site);
  assert.deepEqual(await result.json(), answer);
  assert.equal(calls[0].url, '/v1/chat/completions');
  assert.equal(calls[0].headers.authorization, 'Bearer terminal-key');
  for (const name of ['origin', 'cookie', 'x-edge-bridge']) assert.equal(calls[0].headers[name], undefined);
  const redirect = await submit({ method: 'GET', path: '/models' });
  assert.equal(redirect.status, 502);
  assert.equal(redirect.headers.get('access-control-allow-origin'), site);
  assert.equal(calls.length, 2);
});
