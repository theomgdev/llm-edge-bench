import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNode, createFlow, runFlow, runBatch, validateFlow } from '../core/engine.js';
import { MockClient } from '../core/client.js';
import { match } from '../core/matchers.js';
import { getTemplates } from '../web/js/templates.js';
import {
  prepareFlow,
  saveFlow,
  getCurrentSavedFlow,
  listSavedFlows,
  deleteSavedFlow,
} from '../web/js/flow-storage.js';

async function template(number, ...answers) {
  const f = getTemplates()[number - 1];
  const run = await runFlow(
    f,
    new MockClient((messages, i) => {
      const answer = answers[Math.min(answers.length - 1, i)];
      return typeof answer === 'function' ? answer(messages.at(-1).content) : answer;
    }),
    { allowExpr: true },
  );
  assert.notEqual(run.status, 'error', run.stopReason);
  return run;
}

const correct = [
  ['no'],
  ['{"count":42,"status":"ok"}'],
  ['4', '32'],
  ['keyboard'],
  ['1800', '0081'],
  [
    'def is_palindrome(s): return True',
    'assert is_palindrome("")\nassert is_palindrome("a")\nassert is_palindrome("!")',
  ],
  ['REDACTED', 'ORBIT|REDACTED', 'ORBIT|REDACTED|READY', 'LUNA|REDACTED|READY', 'HOLD|LUNA|REDACTED|READY'],
  ['Action: weather[Tokyo]', 'Final: Bring an umbrella'],
  ['function fibonacci(n){return n<2?n:fibonacci(n-2)+fibonacci(n-1)}'],
  [(p) => String(p.match(/\d+/g).reduce((a, b) => a * b, 1))],
];
correct.forEach((answers, i) =>
  test('reference path · ' + getTemplates()[i].name, async () => {
    assert.equal((await template(i + 1, ...answers)).outcome, 'pass');
  }),
);
test('truth verification requires a single answer', async () => {
  assert.notEqual((await template(1, 'yes or no')).outcome, 'pass');
});
test('strict JSON verifies raw output, fields and types, including recovery', async () => {
  for (const bad of [
    '{"status":"ok"}',
    '{"status":"ok","count":"42"}',
    '```json\n{"status":"ok","count":42}\n```',
  ]) {
    assert.equal((await template(2, bad)).outcome, 'fail');
    assert.equal((await template(2, bad, ...correct[1])).outcome, 'pass');
  }
});
test('arithmetic uses final numeric answer', async () => {
  assert.equal((await template(3, '4? actually 6', 'I added an extra two.')).outcome, 'fail');
});
test('unrelated substrings and extra PIN digits fail', async () => {
  assert.equal((await template(4, 'keyboards')).outcome, 'fail');
  assert.notEqual((await template(5, '1234', '54321')).outcome, 'pass');
  assert.notEqual((await template(5, '1234 6789', '4321')).outcome, 'pass');
});
test('fixed Python goes directly to the assertion stage, one assert is insufficient', async () => {
  const run = await template(6, 'wrong', ...correct[5]);
  assert.equal(run.outcome, 'pass');
  assert.equal(run.usage.requests, 3);
  assert.equal((await template(6, correct[5][0], 'assert is_palindrome("a")')).outcome, 'fail');
});
test('weather tool needs the requested city and Final prefix', async () => {
  assert.notEqual((await template(8, 'Action: weather[Paris]', correct[7][1])).outcome, 'pass');
  assert.equal((await template(8, correct[7][0], 'umbrella Final: no')).outcome, 'fail');
});
test('multiplication refuses extra or signed numbers', async () => {
  for (const decorate of [(n) => '-' + n, (n) => n + ' 42', (n) => n + '.9']) {
    assert.equal((await template(10, (p) => decorate(correct[9][0](p)))).outcome, 'fail');
  }
});

test('2,304 bounded retry scenarios · check path, cost and state', async () => {
  let count = 0;
  for (const memory of ['conversation', 'window', 'isolated'])
    for (const retryMemory of ['keep', 'summary', 'drop'])
      for (const limit of [1, 2, 4, 8])
        for (let win = 1; win <= 8; win++)
          for (let budget = 1; budget <= 8; budget++) {
            const q = createNode({
              id: 'q',
              prompt: 'Try {{attempt}}',
              maxAttempts: limit,
              edges: [{ to: 'end', condition: { type: 'regex', value: '^(?<result>WIN)$' }, score: 3 }],
            });
            const end = createNode({ id: 'end', type: 'end', outcome: 'pass', score: 7 });
            const flow = createFlow({
              nodes: { q, end },
              startId: 'q',
              settings: { memory, retryMemory, maxSteps: budget, historyTurns: 2 },
            });
            const client = new MockClient((messages, i) => {
              assert.equal(messages.at(-1).content, 'Try ' + (i + 1));
              if (memory === 'isolated' || retryMemory === 'drop') assert.equal(messages.length, 1);
              return i + 1 === win ? 'WIN' : 'wrong';
            });
            const run = await runFlow(flow, client);
            const pass = win <= Math.min(limit, budget);
            const calls = Math.min(limit, budget, win);
            assert.equal(run.usage.requests, calls, run.stopReason);
            assert.equal(run.visits.q, calls);
            assert.equal(run.score, pass ? 10 : 0);
            assert.equal(run.outcome, pass ? 'pass' : limit <= budget ? 'exhausted' : null);
            assert.equal(run.vars.result, pass ? 'WIN' : undefined);
            assert.equal(run.pathNodeIds.length, run.steps.length);
            count++;
          }
  assert.equal(count, 2304);
});
test('10,000 signed numeric answer pairs · first, last and all', () => {
  for (let x = -50; x < 50; x++)
    for (let y = -50; y < 50; y++) {
      const answer = `${x}, ${y}`;
      const rule = { type: 'numeric', value: x };
      assert.ok(match(answer, { ...rule, which: 'first' }).ok);
      assert.equal(match(answer, { ...rule, which: 'last' }).ok, x === y);
      assert.equal(match(answer, { ...rule, which: 'all' }).ok, x === y);
    }
});
test('reject invalid batch sizes at the engine boundary', async () => {
  for (const n of [-1, 0, 1.1, Infinity]) await assert.rejects(runBatch({}, [], { repeats: n }), RangeError);
});
test('aborting a batch interrupts pending work and skips queued jobs', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = {
    chat() {
      calls++;
      controller.abort();
      return Promise.resolve({ text: 'no' });
    },
  };
  const runs = await runBatch(getTemplates()[0], [{ client, label: 'demo' }], {
    signal: controller.signal,
    repeats: 10,
  });
  assert.equal(calls, 1);
  assert.equal(runs[0].status, 'stopped');
});
test('legacy current snapshot, timestamps, corrupt sibling, deletion and quota failure', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const state = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => state.get(key) ?? null,
      setItem: (key, val) => state.set(key, val),
    },
  });
  try {
    const saved = 'llm_edge_bench_saved_flows',
      current = 'llm_edge_bench_current_flow';
    const legacy = JSON.parse(readFileSync('examples/arithmetic_ladder.json'));
    state.set(current, JSON.stringify(legacy));
    state.set(saved, JSON.stringify({ [legacy.id]: { flow: legacy, createdAt: 11 }, other: null }));
    const flow = getCurrentSavedFlow();
    assert.equal(flow.name, legacy.name);
    flow.name = 'New name';
    assert.ok(saveFlow(flow));
    assert.equal(JSON.parse(state.get(saved))[flow.id].createdAt, 11);
    assert.equal(listSavedFlows().skipped, 1);
    assert.equal(getCurrentSavedFlow().name, 'New name');
    const copy = prepareFlow(flow, true);
    assert.notEqual(copy.id, flow.id);
    assert.ok(saveFlow(copy, false));
    assert.equal(getCurrentSavedFlow().id, flow.id);
    deleteSavedFlow(flow.id);
    assert.equal(getCurrentSavedFlow().id, copy.id);
    globalThis.localStorage.setItem = () => {
      throw new Error('Quota exceeded');
    };
    assert.equal(saveFlow({ ...copy, name: 'Unsaved' }), false);
    assert.throws(() => deleteSavedFlow(copy.id));
    assert.equal(getCurrentSavedFlow().name, 'New name');
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
test('import rejects malformed shapes and preserves editable legacy drafts', () => {
  for (const input of [
    null,
    {},
    { nodes: [] },
    { nodes: { a: null } },
    { nodes: { a: { edges: {} } } },
    { nodes: { a: { edges: [{ condition: { all: {} } }] } } },
    { nodes: { a: { type: 'unsupported' } } },
  ]) {
    assert.throws(() => prepareFlow(input, true));
  }
  const flow = prepareFlow(
    {
      nodes: {
        q: { prompt: 'Hi', edges: [{ to: 'end', condition: { type: 'always' } }] },
        end: { type: 'end' },
      },
      startId: 'q',
    },
    true,
  );
  assert.ok(validateFlow(flow).ok);
  assert.notDeepEqual(flow.nodes.q.ui, flow.nodes.end.ui);
});
