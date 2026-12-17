import test from 'node:test';
import assert from 'node:assert/strict';
import relay from '../worker/index.js';
import { LLMClient, workerOrigin } from '../web/core/client.js';
import { providers, routeFor, cloudTarget } from '../web/js/endpoints.js';

const site = 'https://theomgdev.github.io';
const origin = 'https://personal.example';
const token = 'private-test-relay-access-token';
const env = { WORKER_TOKEN: token };
const api = 'https://api.openai.com/v1';
const request = (body = {}, options = {}) =>
  new Request(origin + '/api/llm', {
    method: 'POST',
    body: JSON.stringify({ baseUrl: api, method: 'CHECK', path: '/check', ...body }),
    headers: { origin: site, 'content-type': 'application/json', 'x-edge-token': token, ...options },
  });

test('auto respects hosting, explicit methods stay selected', () => {
  assert.equal(routeFor('auto', '/api/llm'), 'server');
  assert.equal(routeFor('auto', null), 'direct');
  for (const mode of ['bridge', 'worker', 'direct', 'server']) assert.equal(routeFor(mode, '/api/llm'), mode);
});
test('reject non-HTTPS Worker URLs, embedded keys, paths and fragments', () => {
  for (const value of [
    'http://relay.example',
    'https://user:secret@test.example',
    'https://test.example/path',
    'https://test.example/?key=s',
    'https://test.example/#s',
    'data:text/plain,hello',
  ])
    assert.equal(workerOrigin(value), '');
  assert.equal(workerOrigin(origin + '/'), origin);
  assert.throws(() => new LLMClient({ workerUrl: origin }));
});
test('CORS is scoped to the configured site and no secrets are required by OPTIONS', async () => {
  const options = new Request(origin + '/api/llm', { method: 'OPTIONS', headers: { origin: site } });
  const res = await relay.fetch(options, env);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), site);
  assert.match(res.headers.get('access-control-allow-headers'), /X-Edge-Token/);
  for (const bad of ['null', site + '.example', 'https://example.org']) {
    const result = await relay.fetch(request({}, { origin: bad }), env);
    assert.equal(result.status, 403);
    assert.equal(result.headers.has('access-control-allow-origin'), false);
  }
  assert.equal((await relay.fetch(request(), { ...env, ALLOWED_ORIGIN: '*' })).status, 403);
});
test('no forwarding before valid token, exact route, target and body checks', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  for (const [req, config, issue] of [
    [request(), {}, 'setup'],
    [request({}, { 'x-edge-token': 'wrong' }), env, 'token'],
    [request({ path: '/admin', method: 'GET' }), env, 'route'],
    [request({ baseUrl: api + '.evil' }), env, 'target'],
    [request({ method: 'GET', path: '/chat/completions' }), env, 'route'],
    [request({ method: 'POST', path: '/chat/completions', payload: { stream: true } }), env, 'body'],
    [request({}, { 'content-type': 'text/plain' }), env, 'json'],
    [request({}, { 'content-length': '10000000' }), env, 'body'],
    [request(), { ...env, PROVIDER_KEY: 'pin-me' }, 'target'],
    [
      request({ method: 'GET', path: '/models', apiKey: 'browser' }),
      { ...env, PROVIDER_KEY: 'stored', API_BASE: api },
      'two-keys',
    ],
  ]) {
    const res = await relay.fetch(req, config);
    assert.equal(res.headers.get('x-edge-error'), issue);
    assert.equal(res.headers.get('access-control-allow-origin'), site);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  assert.equal(mock.mock.callCount(), 0);
});
test('every hosted preset passes the Worker check, local and private APIs stay local', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  for (const [, baseUrl] of providers) {
    const res = await relay.fetch(request({ baseUrl }), env);
    assert.equal(res.ok, cloudTarget(new URL(baseUrl)), baseUrl);
  }
  for (const baseUrl of [
    'https://127.0.0.1',
    'https://[::1]',
    'https://printer.local',
    'http://gateway.example',
  ]) {
    assert.equal(cloudTarget(new URL(baseUrl)), false);
    assert.equal((await relay.fetch(request({ baseUrl }), { ...env, API_BASE: baseUrl })).status, 403);
  }
  assert.equal(f.mock.callCount(), 0);
});
test('a stored key can only reach the pinned provider and redirects are rejected', async (t) => {
  const baseUrl = 'https://vendor.example/v2',
    config = { ...env, API_BASE: baseUrl, PROVIDER_KEY: 'fixture' };
  const f = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 307, headers: { location: 'https://other.example' } }),
  );
  const cmd = { method: 'GET', path: '/models' };
  assert.equal((await relay.fetch(request(cmd), config)).status, 403);
  const res = await relay.fetch(request({ ...cmd, baseUrl }), config);
  assert.equal(res.headers.get('x-edge-error'), 'redirect');
  assert.equal(f.mock.callCount(), 1);
  const [url, init] = f.mock.calls[0].arguments;
  assert.equal(url, baseUrl + '/models');
  assert.equal(init.headers.get('authorization'), 'Bearer fixture');
  assert.equal(init.redirect, 'manual');
});
test('client through Worker checks, discovers, chats and never forwards the Worker token', async (t) => {
  const outbound = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === origin + '/api/llm') {
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers['x-edge-token'], token);
      if (JSON.parse(init.body).method === 'CHECK') assert.ok(!init.body.includes('model-secret'));
      return relay.fetch(new Request(url, { ...init, headers: { ...init.headers, origin: site } }), env);
    }
    outbound.push([url, init]);
    return init.method === 'GET'
      ? Response.json({ data: [{ id: 'demo' }] })
      : Response.json({ choices: [{ message: { content: '4' } }] });
  });
  const client = new LLMClient({
    workerUrl: origin,
    workerToken: token,
    baseUrl: api,
    apiKey: 'model-secret',
  });
  assert.equal(await client.checkWorker(), false);
  assert.equal(outbound.length, 0);
  assert.deepEqual(await client.listModels(), ['demo']);
  assert.equal((await client.withModel('demo').chat([{ role: 'user', content: '2+2' }])).text, '4');
  assert.deepEqual(
    outbound.map(([url]) => url),
    [api + '/models', api + '/chat/completions'],
  );
  for (const [, init] of outbound) {
    assert.equal(init.headers.get('authorization'), 'Bearer model-secret');
    assert.equal(init.headers.has('x-edge-token'), false);
    assert.equal(init.headers.has('origin'), false);
    assert.equal(init.cache, 'no-store');
    assert.ok(!String(init.body).includes(token));
  }
});
test('Worker errors give specific guidance and never fall back to direct or replay', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async () =>
    relay.fetch(request({}, { 'x-edge-token': 'invalid' }), env),
  );
  const client = new LLMClient({ workerUrl: origin, workerToken: token, baseUrl: api, model: 'demo' });
  await assert.rejects(client.chat([]), /WORKER_TOKEN/);
  assert.equal(f.mock.callCount(), 1);
  assert.equal(f.mock.calls[0].arguments[0], origin + '/api/llm');
});
