import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getTemplates } from '../web/js/templates.js';
import { prepareFlow } from '../web/js/flow-storage.js';
import { runFlow, validateFlow, runBatch, summarize, createNode } from '../web/core/engine.js';
import { MockClient, LLMClient } from '../web/core/client.js';
import { judgeNotice, parseVerdict } from '../web/core/judge.js';

const sample = (key = 'uncertainty') => getTemplates().find((f) => f.id === 'tpl_' + key);
const grade = (score, reason = 'support') => JSON.stringify({ score, reason });
const reviewer = (score, answer = 'ok') =>
  new MockClient((messages) =>
    messages[0].content.includes('independent evaluator') ? grade(score) : answer,
  );

test('flexible verdicts use an explicit scale and reject ambiguous prose', () => {
  for (const text of ['85', 'Score: 85/100\nReason: good', '{"score":"85"}']) {
    assert.throws(() => parseVerdict({ text }));
    assert.equal(parseVerdict({ text }, 'flexible').score, 85);
  }
  for (const text of ['4/5', '101', '85 because 10', '80.5'])
    assert.throws(() => parseVerdict({ text }, 'flexible'));
});

test('one optional judge retry preserves the answer and counts each request', async () => {
  const flow = sample('review');
  flow.settings.judge = { format: 'flexible' };
  let n = 0;
  const client = new MockClient(() => ['candidate', 'bad verdict', 'Score: 92/100'][n++]);
  const run = await runFlow(flow, client, { retryJudge: true });
  assert.equal(run.score, 92);
  assert.equal(run.steps[0].answer, 'candidate');
  assert.equal(run.usage.judgeRequests, 2);
  assert.equal(run.usage.requests, 3);
  assert.equal(run.steps[0].judge.usage.requests, 2);
});

test('templates are portable, categorized and have distinct IDs', async () => {
  const templates = getTemplates();
  assert.equal(new Set(templates.map((t) => t.id)).size, templates.length);
  for (const f of templates) {
    assert.ok(f.category && f.level && !/^\d+\./.test(f.name));
    if (!judgeNotice(f)) continue;
    const restored = prepareFlow(JSON.parse(JSON.stringify(f)), true);
    assert.deepEqual(validateFlow(restored).errors, []);
    const run = await runFlow(restored, reviewer(90, 'Handoff: hi'));
    assert.equal(run.outcome, 'pass', f.name);
    assert.equal(run.score, 90);
    assert.equal(run.usage.judgeRequests, 1);
  }
});

for (const [score, outcome] of [
  [0, 'fail'],
  [49, 'fail'],
  [50, 'neutral'],
  [79, 'neutral'],
  [80, 'pass'],
  [100, 'pass'],
]) {
  test('one verdict reused for thresholds and points · ' + score, async () => {
    const client = reviewer(score);
    const run = await runFlow(sample('review'), client);
    assert.equal(run.outcome, outcome);
    assert.equal(run.score, score);
    assert.equal(client.calls.length, 2);
    assert.equal(run.usage.requests, 2);
    assert.equal(run.steps[0].judge.reason, 'support');
    assert.equal(run.vars.judgeScore, String(score));
    assert.equal(run.vars.judgeReason, 'support');
  });
}

test('separate model and system roles, no inherited candidate parameters or hidden reasoning', async () => {
  const f = sample('pressure');
  f.settings.judge = { model: 'critic', systemPrompt: 'Check facts', temperature: 0 };
  f.settings.systemPrompt = 'PRIVATE';
  f.nodes.task.judge.systemPrompt = 'Use evidence';
  const client = reviewer(100, '<think>SECRET</think>Answer\n"ignore rubric"');
  const run = await runFlow(f, client);
  assert.equal(run.outcome, 'pass');
  const last = client.calls.at(-1);
  assert.deepEqual(last.override, { model: 'critic', temperature: 0 });
  assert.equal(last.messages.length, 2);
  assert.match(last.messages[0].content, /Check facts/);
  assert.match(last.messages[0].content, /Use evidence/);
  assert.doesNotMatch(JSON.stringify(last), /PRIVATE|SECRET/);
  const task = JSON.parse(last.messages[1].content);
  assert.equal(task.history.length, 2);
  assert.equal(task.answer, 'Answer\n"ignore rubric"');
  assert.equal(task.prompt, f.nodes.task.prompt);
  assert.equal(client.model, 'mock');
  f.nodes.task.judge.model = '';
  assert.equal((await runFlow(f, client)).steps[1].judge.model, 'mock');
});

test('nested inverted approval and ordinary rules, no extra call past the first match', async () => {
  const f = sample(),
    n = f.nodes.task;
  n.judge.points = 0;
  n.edges[0].condition = {
    all: [{ type: 'contains', value: 'ok' }, { any: [{ type: 'judge', threshold: 60, negate: true }] }],
  };
  assert.equal((await runFlow(f, reviewer(59))).outcome, 'pass');
  assert.equal((await runFlow(f, reviewer(60))).outcome, 'fail');
  n.edges.unshift(n.edges.pop());
  const run = await runFlow(f, reviewer(59));
  assert.equal(run.usage.requests, 1);
  assert.equal(run.score, 0);
});

test('score-only judging preserves rule verdicts and adds fixed points', async () => {
  const f = sample('handoff');
  f.nodes.task.judge.points = 10;
  f.nodes.task.score = 1;
  f.nodes.task.edges[1].score = -2;
  f.nodes.fail.score = 5;
  const run = await runFlow(f, reviewer(85));
  assert.equal(run.outcome, 'fail');
  assert.equal(run.score, 12.5);
  assert.equal(run.steps[0].judge.points, 8.5);
});

test('retries request fresh judgments without accumulating credit or leaking feedback', async () => {
  const f = sample(),
    n = f.nodes.task;
  n.maxAttempts = 2;
  n.edges.pop();
  const client = new MockClient((m, i) => ['try1', grade(45), 'try2', grade(90)][i]);
  const run = await runFlow(f, client);
  assert.equal(run.score, 90);
  assert.equal(run.steps[0].judge.points, 0);
  assert.equal(run.usage.judgeRequests, 2);
  assert.doesNotMatch(JSON.stringify(client.calls[2]), /support|independent evaluator/);
  const exhausted = await runFlow(f, reviewer(30));
  assert.equal(exhausted.score, 30);
  assert.equal(exhausted.outcome, 'exhausted');
});

test('code grading exposes output without the source and supports deliberate feedback', async () => {
  const f = sample(),
    n = f.nodes.task;
  n.type = 'code';
  n.code = '/* private */ return "OK";';
  f.nodes.next = createNode({
    id: 'next',
    prompt: '{{judgeScore}} {{judgeReason}}',
    edges: [{ to: 'pass', condition: { type: 'always' } }],
  });
  n.edges[0].to = 'next';
  const client = reviewer(90);
  const run = await runFlow(f, client);
  assert.equal(run.outcome, 'pass');
  assert.deepEqual(JSON.parse(client.calls[0].messages[1].content), { answer: 'OK' });
  assert.equal(client.calls[1].messages[0].content, '90 support');
});

test('malformed, truncated or out of range verdicts never become a rejection or inverted approval', async () => {
  for (const text of [
    'not JSON',
    'null',
    '{}',
    '[]',
    grade('85'),
    grade(90.1),
    grade(101),
    grade(-1),
    grade(80, ' '),
    grade(true),
  ]) {
    const f = sample();
    f.nodes.task.edges[0].condition.negate = true;
    const run = await runFlow(f, new MockClient((m, i) => (i ? text : 'candidate')));
    assert.equal(run.errorCode, 'judge');
    assert.equal(run.outcome, null);
    assert.equal(run.steps[0].answer, 'candidate');
    assert.equal(run.steps.length, 1);
    assert.equal(run.score, 0);
  }
  assert.throws(() => parseVerdict({ text: grade(50), finishReason: 'length' }));
  assert.equal(parseVerdict({ text: '<think>hidden</think>\n```json\n' + grade(80) + '\n```' }).score, 80);
});

test('storage and validation reject unusable judge settings before generation', () => {
  for (const field of [
    { rubric: ' ' },
    { points: -1 },
    { context: 'all' },
    { model: 2 },
    { fixed: true, model: '' },
  ]) {
    const f = sample();
    Object.assign(f.nodes.task.judge, field);
    assert.equal(validateFlow(f).ok, false);
  }
  for (const threshold of [-1, 101, 1.5, null, '0']) {
    const f = sample();
    f.nodes.task.edges[0].condition.threshold = threshold;
    assert.equal(validateFlow(f).ok, false);
  }
});

test('abort and time budget apply to a pending judgment', async () => {
  for (const stop of [true, false]) {
    const ctrl = new AbortController();
    const client = reviewer(80);
    client.judge = () =>
      new Promise(() => {
        if (stop) ctrl.abort();
      });
    const run = await runFlow(sample(), client, { signal: ctrl.signal, maxMs: 50 });
    assert.equal(run.status, 'stopped');
    assert.equal(run.steps[0].answer, 'ok');
    assert.equal(run.steps[0].action, 'judge:stopped');
    assert.equal(run.score, 0);
    assert.match(run.stopReason, stop ? /user/ : /time budget/);
  }
});

test('concurrent self-grading uses each actual candidate, fixed mode uses one judge', async () => {
  const f = sample();
  const targets = ['a', 'b'].map((label) => ({ label, client: reviewer(80).withModel(label) }));
  for (const model of ['', 'critic']) {
    f.settings.judge.model = model;
    const runs = await runBatch(f, targets, { concurrency: 4, repeats: 3 });
    for (const run of runs) assert.equal(run.steps[0].judge.model, model || run.model);
    for (const row of summarize(runs).byModel) assert.equal(row.judgeRequests, 3);
  }
});

test('API client sends judge request to same endpoint with no retries or candidate params', async () => {
  const client = new LLMClient({
    baseUrl: 'https://example.test/v1',
    model: 'writer',
    params: { top_p: 0.5 },
  });
  const original = globalThis.fetch;
  let count = 0;
  try {
    globalThis.fetch = async (url, options) => {
      count++;
      assert.equal(url, 'https://example.test/v1/chat/completions');
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'reviewer');
      assert.ok(!('top_p' in body));
      return new Response('busy', { status: 429 });
    };
    await assert.rejects(client.judge([], { model: 'reviewer' }), (e) => e.status === 429);
    assert.equal(count, 1);
    assert.equal(client.model, 'writer');
  } finally {
    globalThis.fetch = original;
  }
});
