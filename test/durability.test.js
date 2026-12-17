import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { scriptApproval } from '../web/js/trust.js';
import { getTemplates } from '../web/js/templates.js';
import { baseProblem } from '../web/js/endpoints.js';
import { createBridge } from '../web/bridge.mjs';
import { LLMClient } from '../web/core/client.js';
import { runBatch, createFlow, createNode } from '../web/core/engine.js';
import {
  prepareCredentials,
  commitCredentials,
  restoreCredentials,
  scopeOf,
  seal,
  unseal,
} from '../web/js/credentials.js';
import { counts, fingerprint, saveCheckpoint, loadCheckpoint } from '../web/js/checkpoint.js';

if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
const config = {
  baseUrl: 'https://api.example/v1',
  model: 'demo',
  route: 'worker',
  workerUrl: 'https://relay.example',
  workerToken: 'worker-fixture',
  apiKey: 'provider-fixture',
  bridgeCode: 'pairing-fixture',
};
const secrets = { apiKey: config.apiKey, workerToken: config.workerToken };
test('LAN IP limits match the standalone bridge and the connection dialog', () => {
  for (const host of ['127.0.0.9', '10.0.1.1', '172.16.0.1', '172.31.255.255', '192.168.0.8', '[fd00::8]']) {
    const url = 'http://' + host + ':11434/v1';
    assert.equal(baseProblem(url, true), '');
    assert.equal(createBridge(url).target, url);
  }
  for (const host of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '192.168.0.1.example', '[2001:db8::1]']) {
    const url = 'http://' + host + '/v1';
    assert.ok(baseProblem(url, true));
    assert.throws(() => createBridge(url));
  }
});

test('script trust follows executable content, model selection and destination', () => {
  const templates = getTemplates();
  const trusted = scriptApproval(templates);
  const flow = templates.find((f) => f.id === 'tpl_dynamic_puzzle');
  const approve = (f = flow, m = 'demo', url = config.baseUrl) => trusted(f, [m], url, () => false);
  assert.ok(approve());
  assert.ok(!approve(templates.find((f) => f.id === 'tpl_code_unit_test')));
  flow.nodes.puzzle_gen.code += ' ';
  assert.ok(!approve());
  assert.ok(trusted(flow, ['demo'], config.baseUrl, () => true));
  assert.ok(approve());
  assert.ok(!approve(flow, 'other'));
  assert.ok(!approve(flow, 'demo', 'https://other.example'));
  flow.nodes.puzzle_gen.edges.push({ condition: { any: [{ type: 'expr', value: 'true' }] } });
  assert.ok(!approve());
});

test('model probes can override the token limit or leave it up to the provider', async (t) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  const client = new LLMClient({ baseUrl: config.baseUrl, model: 'demo' });
  await client.testModel(undefined, 128);
  await client.testModel(undefined, null);
  await assert.rejects(client.testModel(undefined, 1.5), /positive/);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].max_tokens, 128);
  assert.ok(!('max_tokens' in bodies[1]));
});

const pass = 'local test passphrase';
const scope = scopeOf(config);
const storage = () => {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
  };
};
test('vault binds secrets to the remote address, transport and Worker and rejects corrupted ciphertext', async () => {
  const vault = await seal(secrets, pass, scope);
  const second = await seal(secrets, pass, scope);
  assert.notEqual(vault.iv, second.iv);
  assert.notEqual(vault.salt, second.salt);
  assert.notEqual(vault.data, second.data);
  assert.deepEqual(await unseal(vault, pass, scope), secrets);
  await assert.rejects(unseal(vault, 'incorrect', scope));
  for (const change of [
    { baseUrl: 'https://other.example' },
    { route: 'direct' },
    { workerUrl: 'https://other.example' },
  ])
    await assert.rejects(unseal(vault, pass, scopeOf({ ...config, ...change })));
  await assert.rejects(unseal({ ...vault, data: 'invalid' }, pass, scope));
  await assert.rejects(seal(secrets, '   ', scope));
  assert.deepEqual(await unseal(await seal(secrets, 'short', scope), 'short', scope), secrets);
});
test('vault changes require a passphrase and metadata-only edits preserve encrypted content', async () => {
  const entry = await prepareCredentials({ ...config, storage: 'vault' }, {}, pass);
  const text = JSON.stringify(entry);
  for (const forbidden of [pass, config.apiKey, config.workerToken, config.bridgeCode])
    assert.ok(!text.includes(forbidden));
  const previous = { ...config, ...entry.record };
  const next = await prepareCredentials({ ...previous, model: 'changed' }, previous, '');
  assert.deepEqual(next.record.vault, entry.record.vault);
  await assert.rejects(prepareCredentials({ ...previous, apiKey: 'changed' }, previous, ''));
  const restored = {};
  restoreCredentials(restored, entry.record);
  assert.equal(restored.locked, true);
  assert.equal(restored.apiKey, undefined);
});
test('memory and session preferences never include API keys or bridge codes', async () => {
  for (const mode of ['memory', 'session']) {
    const { record } = await prepareCredentials({ ...config, storage: mode }, {}, '');
    for (const forbidden of [config.apiKey, config.workerToken, config.bridgeCode])
      assert.ok(!JSON.stringify(record).includes(forbidden));
  }
});
test('changing provider or transport does not restore a device key', async () => {
  const { record } = await prepareCredentials({ ...config, storage: 'device' }, {}, '');
  for (const overrides of [
    { route: 'server' },
    { baseUrl: 'https://other.example' },
    { workerUrl: 'https://relay.example.evil' },
  ]) {
    const target = { ...record, ...overrides };
    restoreCredentials(target, record);
    assert.equal(target.apiKey, undefined);
    assert.equal(target.workerToken, undefined);
  }
});
test('a quota error during a session write rolls back both stores', async () => {
  globalThis.localStorage = storage();
  globalThis.sessionStorage = storage();
  const first = await prepareCredentials({ ...config, storage: 'session' }, {}, '');
  commitCredentials(first);
  const raw = localStorage.getItem('edge_connection');
  localStorage.setItem = () => {
    throw new Error('quota');
  };
  const next = await prepareCredentials({ ...config, storage: 'session', apiKey: 'changed' }, {}, '');
  assert.throws(() => commitCredentials(next));
  assert.equal(localStorage.getItem('edge_connection'), raw);
  const restored = { ...first.record };
  restoreCredentials(restored, first.record);
  assert.equal(restored.apiKey, config.apiKey);
});
test('check access and discovery do not submit a chat; a real probe never retries a rate limit', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'GET') return Response.json({ data: [{ id: 'demo' }] });
    const body = JSON.parse(init.body);
    assert.equal(body.max_completion_tokens, 64);
    assert.equal(body.messages.length, 1);
    return new Response('rate limit', { status: 429 });
  });
  const client = new LLMClient({ baseUrl: 'https://api.openai.com/v1', model: 'demo' });
  assert.equal((await client.checkAccess()).status, 200);
  assert.deepEqual(await client.listModels(), ['demo']);
  await assert.rejects(client.testModel(), { code: 'model', status: 429 });
  assert.equal(f.mock.callCount(), 3);
});
test('bad results and removed models do not pass an availability test', async (t) => {
  const f = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '   ' } }] }),
  );
  const client = new LLMClient({ model: 'unknown' });
  await assert.rejects(client.testModel(), /no text/);
  f.mock.mockImplementation(async () => Response.json({ error: { code: 'model_decommissioned' } }));
  await assert.rejects(client.testModel(), { code: 'model' });
  f.mock.mockImplementation(async () => new Response('', { status: 401 }));
  await assert.rejects(client.testModel(), { code: 'connection' });
});
test('a large batch stops scheduling immediately without constructing millions of jobs', async () => {
  const flow = createFlow({
    startId: 'end',
    nodes: { end: createNode({ id: 'end', type: 'end', outcome: 'pass' }) },
  });
  let stopped = false;
  const runs = await runBatch(flow, [{ label: 'test', client: {} }], {
    repeats: 100000000,
    stopScheduling: () => stopped,
    onRunComplete: () => {
      stopped = true;
    },
  });
  assert.equal(runs.length, 1);
});
test('checkpoint excludes sensitive data, matches flow and API, and accounts for skipped models', async () => {
  globalThis.sessionStorage = storage();
  const flow = 'sensitive-prompt',
    hash = await fingerprint(flow, config.baseUrl);
  const batch = {
    total: 6,
    repeats: 3,
    ids: ['bad', 'good'],
    concurrency: 2,
    blocked: new Set(['bad']),
    runs: [
      {
        model: 'bad',
        repeatIndex: 0,
        status: 'error',
        score: 0,
        durationMs: 1,
        steps: [{ prompt: flow, answer: 'secret-answer' }],
        vars: secrets,
      },
      { model: 'good', repeatIndex: 0, status: 'done', outcome: 'pass', score: 5, durationMs: 2, steps: [] },
    ],
  };
  assert.deepEqual(counts(batch), { pending: 2, skipped: 2 });
  saveCheckpoint(batch, hash);
  const saved = sessionStorage.getItem('edge_batch_checkpoint');
  for (const value of [flow, config.apiKey, config.workerToken, 'secret-answer'])
    assert.ok(!saved.includes(value));
  assert.equal(loadCheckpoint(await fingerprint('other', config.baseUrl), flow, config.baseUrl), null);
  assert.equal(loadCheckpoint(await fingerprint(flow, 'https://other.example'), flow, config.baseUrl), null);
  const restored = loadCheckpoint(hash, flow, config.baseUrl);
  assert.equal(restored.pending, 2);
  assert.equal(restored.runs[1].score, 5);
});
