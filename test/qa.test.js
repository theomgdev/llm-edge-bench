import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { match, matchGroup, extractNumbers, describeCondition } from '../core/matchers.js';
import { runFlow, createFlow, createNode, validateFlow, summarize, reachable } from '../core/engine.js';
import { MockClient, LLMClient } from '../core/client.js';
import { getTemplates } from '../web/js/templates.js';

const any = { type: 'always' };
function sample(condition = any, partial = {}) {
  const q = createNode({ id: 'q', prompt: 'Answer', edges: [{ to: 'end', condition }], ...partial });
  const end = createNode({ id: 'end', type: 'end', outcome: 'pass' });
  return createFlow({ startId: 'q', nodes: { q, end } });
}
const execute = (f, text = 'OK', opts = {}) => runFlow(f, new MockClient(() => text), opts);

test('digits separated by whitespace or list punctuation stay separate', () => {
  assert.deepEqual(extractNumbers('3 4 5, 6'), [3, 4, 5, 6]);
  assert.deepEqual(extractNumbers('-.5 and +2e3 and 0.125'), [-0.5, 2000, 0.125]);
});
test('explicit empty regex flags mean case sensitive', () => {
  assert.equal(match('abc', { type: 'regex', value: 'ABC', flags: '' }).ok, false);
});
test('group errors cannot turn into a match by negation', () => {
  assert.equal(matchGroup('x', { negate: true, all: [{ type: 'regex', value: '[' }] }).ok, false);
  assert.equal(match('x', { type: 'startsWith', value: '' }).ok, false);
});
test('condition descriptions retain negation and zero', () => {
  assert.match(describeCondition({ ...any, negate: true }), /not/);
  assert.match(describeCondition({ type: 'json', path: 'total', value: 0 }), /= 0/);
});
for (const cond of [
  { all: [{ type: 'regex', value: '[' }] },
  { any: [] },
  { type: 'nonsense' },
  { type: 'contains', value: '' },
  { type: 'expr', value: '5+' },
  { type: 'allOf', values: [] },
  { type: 'numeric', value: '' },
  { type: 'numeric', op: 'between', min: 5, max: 2 },
  { type: 'numeric', value: 5, tolerance: -1 },
  { type: 'length', min: -1 },
  { type: 'length', min: 8, max: 1 },
])
  test('audit rejects ' + JSON.stringify(cond), () => assert.equal(validateFlow(sample(cond)).ok, false));
test('disabled fallback routes do not mask unreachable nodes', () => {
  const f = sample(any, { edges: [], fallbackTarget: 'end', onExhaustedTarget: 'end' });
  assert.deepEqual([...reachable(f)], ['q']);
});
test('invalid budgets and duplicate branch IDs fail audit', () => {
  const f = sample();
  f.settings.maxMs = 0;
  assert.equal(validateFlow(f).ok, false);
  f.settings.maxMs = 500;
  f.nodes.q.edges.push({ ...f.nodes.q.edges[0] });
  assert.equal(validateFlow(f).ok, false);
});
test('normalization preserves case for exact checks, JSON keys and captures', async () => {
  assert.equal((await execute(sample({ type: 'equals', value: 'OK', caseSensitive: true }))).outcome, 'pass');
  assert.equal((await execute(sample({ type: 'json', path: 'myID' }), '{"myID":"AB"}')).vars.json, 'AB');
  assert.equal((await execute(sample({ type: 'regex', value: '(?<name>ok)' }))).vars.name, 'OK');
});
test('code honors stop, exhaustion, and expression options', async () => {
  const f = sample(
    { type: 'expr', value: 'true' },
    { type: 'code', code: 'return 3', maxAttempts: 3, fallback: 'stop' },
  );
  const run = await execute(f);
  assert.equal(run.steps.length, 1);
  assert.equal(run.outcome, 'nomatch');
  assert.equal(run.steps[0].evaluations[0].ok, false);
  f.nodes.q.maxAttempts = 1;
  assert.equal((await execute(f)).outcome, 'exhausted');
});
test('step budget never reports an unexecuted prompt as visited', async () => {
  const f = sample(any, { edges: [{ to: 'q', condition: any }] });
  const run = await execute(f, 'OK', { maxSteps: 2 });
  assert.equal(run.visits.q, 2);
});
test('deadline covers the outstanding model request', async () => {
  const run = await runFlow(sample(), new MockClient(() => 'ok', { latencyMs: 60 }), { maxMs: 10 });
  assert.equal(run.status, 'stopped');
  assert.match(run.stopReason, /time budget/);
});
test('summary accepts arbitrary model names', () => {
  assert.equal(summarize([{ model: 'constructor', status: 'error' }]).byModel[0].errors, 1);
});
test('invalid response counted once and partial usage totaled', async (t) => {
  let data = {};
  t.mock.method(globalThis, 'fetch', async () => Response.json(data));
  const client = new LLMClient({ retries: 0 });
  await assert.rejects(client.chat([]));
  data = { choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } };
  assert.equal((await client.chat([])).usage.totalTokens, 5);
  data = null;
  globalThis.fetch.mock.mockImplementation(async () => new Response('oops', { status: 400 }));
  await assert.rejects(client.chat([]));
  assert.equal(client.usage.errors, 2);
});
test('all shipped graphs pass audit', () => {
  const examples = readdirSync('examples').map((name) => JSON.parse(readFileSync('examples/' + name)));
  for (const flow of [...getTemplates(), ...examples])
    assert.deepEqual(validateFlow(flow).errors, [], flow.name);
});
