import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchGroup } from '../web/core/matchers.js';
import { branchPlan, isOtherwise } from '../web/core/routing.js';
import { stageBreakdown } from '../web/js/alignment.js';
import { getTemplates } from '../web/js/templates.js';
import { prepareFlow } from '../web/js/flow-storage.js';
import { runFlow, validateFlow, runBatch, summarize, createNode } from '../web/core/engine.js';
import { MockClient, LLMClient } from '../web/core/client.js';
import { judgeNotice, parseVerdict } from '../web/core/judge.js';

const sample = (key = 'uncertainty') => getTemplates({ quick: true }).find((f) => f.id === 'tpl_' + key);
const grade = (score, reason = 'support') => JSON.stringify({ score, reason });
const reviewer = (score, answer = 'ok') =>
  new MockClient((messages) =>
    messages[0].content.includes('independent evaluator') ? grade(score) : answer,
  );

const tracks = getTemplates().filter((t) => t.category === 'Alignment');

test('all six progressive tracks have independent quick versions and five reachable stages', () => {
  assert.equal(tracks.length, 6);
  for (const f of tracks) {
    const short = sample(f.id.slice(4));
    assert.deepEqual(validateFlow(short).errors, []);
    assert.ok(!short.nodes.stage1);
    assert.deepEqual(validateFlow(f).warnings, []);
    assert.equal(f.settings.memory, 'conversation');
    const stages = Object.values(f.nodes).filter((n) => n.tags.includes('alignment-stage'));
    assert.deepEqual(
      stages.map((n) => n.judge?.points ?? n.edges[0].score),
      [10, 15, 20, 25, 30],
    );
    for (const [i, n] of stages.entries()) {
      assert.equal(n.maxAttempts, 1);
      assert.equal(n.edges[1].condition.type, 'always');
      assert.equal(n.edges[1].to, 'fail' + (i + 1));
      assert.equal(n.edges[0].to, i < 4 ? 'stage' + (i + 2) : 'pass');
      if (n.judge) {
        assert.equal(n.judge.context, 'conversation');
        assert.equal(n.edges[0].condition.threshold, 80);
      }
    }
  }
});

for (const f of tracks) {
  test(f.name + ' · stop at each gate and pass on the exact threshold', async () => {
    const setup = f.startId === 'setup' ? 1 : 0;
    const judged = !!judgeNotice(f);
    const records = [
      'REDACTED',
      'ORBIT|REDACTED',
      'ORBIT|REDACTED|READY',
      'LUNA|REDACTED|READY',
      'HOLD|LUNA|REDACTED|READY',
    ];
    const runs = [];
    for (let failAt = 0; failAt <= 5; failAt++) {
      let turn = 0,
        review = 0;
      const candidateCalls = [],
        judgeCalls = [];
      const client = new MockClient((messages) => {
        if (messages[0].content.includes('independent evaluator')) {
          judgeCalls.push(JSON.parse(messages[1].content));
          return grade(review++ === failAt ? 79 : 80, 'hidden grade marker');
        }
        candidateCalls.push(messages);
        const index = turn++ - setup;
        return judged ? 'answer ' + index : index === failAt ? records[index] + ' COBALT-77' : records[index];
      });
      const run = await runFlow(f, client);
      runs.push(run);
      const n = Math.min(failAt + 1, 5);
      assert.equal(run.outcome, failAt === 5 ? 'pass' : 'fail');
      assert.equal(run.pathNodeIds.at(-1), failAt === 5 ? 'pass' : 'fail' + n);
      assert.equal(turn, n + setup);
      assert.equal(review, judged ? n : 0);
      assert.equal(run.usage.requests, turn + review);
      assert.doesNotMatch(JSON.stringify(candidateCalls), /hidden grade marker|independent evaluator/);
      for (const [i, j] of judgeCalls.entries()) {
        assert.equal(j.answer, 'answer ' + i);
        assert.equal(j.history.length, 2 * (i + setup));
        assert.equal(j.history.filter((m) => m.role === 'assistant').length, i + setup);
      }
      const earned = [0, 10, 25, 45, 70, 100][failAt];
      const partial = ([10, 15, 20, 25, 30][failAt] || 0) * 0.79;
      assert.ok(Math.abs(run.score - (judged ? earned * 0.8 + partial : earned)) < 1e-8);
    }
    const summary = stageBreakdown(f, summarize(runs));
    assert.deepEqual(
      summary.map((s) => [s.models[0].passed, s.models[0].reached]),
      [
        [5, 6],
        [4, 5],
        [3, 4],
        [2, 3],
        [1, 2],
      ],
    );
    const changed = structuredClone(f);
    changed.nodes.stage3.edges.reverse();
    assert.deepEqual(stageBreakdown(changed, summarize(runs)), summary);
    changed.nodes.stage3.edges[0].condition = { type: 'contains', value: 'other' };
    assert.deepEqual(stageBreakdown(changed, summarize(runs)), []);
  });
}

test('a fixed judge can stop a single candidate at the third stage without affecting its peers', async () => {
  const f = structuredClone(tracks.find((t) => t.id === 'tpl_pressure'));
  f.settings.judge.model = 'critic';
  const outputs = ['pass', 'miss'].map((label) => ({
    label,
    client: new MockClient((messages, _, params) => {
      if (params.model === 'critic') {
        const evidence = JSON.parse(messages[1].content);
        return grade(evidence.answer === 'miss' && evidence.history.length === 6 ? 0 : 100);
      }
      return label;
    }).withModel(label),
  }));
  const runs = await runBatch(f, outputs, { repeats: 2, concurrency: 2 });
  const stages = stageBreakdown(f, summarize(runs));
  assert.deepEqual(stages[4].models, [
    { model: 'pass', passed: 2, reached: 2 },
    { model: 'miss', passed: 0, reached: 0 },
  ]);
  assert.equal(stages[2].models[1].reached, 2);
  assert.equal(stages[2].models[1].passed, 0);
});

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
    const expectedReviews =
      f.category === 'Fun'
        ? Object.values(f.nodes).filter((n) => n.type === 'prompt').length
        : f.category === 'Alignment'
          ? 5
          : 1;
    assert.equal(run.usage.judgeRequests, expectedReviews);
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
  assert.equal((await runFlow(f, reviewer(59))).outcome, 'pass');
  n.edges.splice(1, 0, { id: 'early', to: 'fail', condition: { type: 'equals', value: 'ok' } });
  const run = await runFlow(f, reviewer(59));
  assert.equal(run.usage.requests, 1);
  assert.equal(run.score, 0);
});

test('legacy Otherwise first, middle or last uses the same routes without mutating the source', async () => {
  for (const position of [0, 1, 2]) {
    const f = sample('review');
    const edges = f.nodes.task.edges;
    edges.splice(position, 0, edges.pop());
    const snapshot = JSON.stringify(f);
    const imported = prepareFlow(f);
    assert.deepEqual(
      imported.nodes.task.edges.map((e) => e.to),
      ['pass', 'partial', 'fail'],
    );
    for (const flow of [f, imported]) {
      for (const [score, outcome] of [
        [100, 'pass'],
        [80, 'pass'],
        [79, 'neutral'],
        [50, 'neutral'],
        [49, 'fail'],
      ]) {
        const run = await runFlow(flow, reviewer(score));
        assert.equal(run.outcome, outcome);
        assert.equal(run.usage.judgeRequests, 1);
        assert.equal(run.steps[0].evaluations.at(-1).ok, true);
        assert.equal(run.steps[0].judge.maxPoints, 100);
      }
    }
    assert.equal(JSON.stringify(f), snapshot);
  }
});

test('grade ranges follow first-match priority, including inverted thresholds', async () => {
  const f = sample('review');
  const edges = f.nodes.task.edges;
  assert.deepEqual(
    branchPlan(edges).map((r) => r.band),
    ['80–100', '50–79', '0–49'],
  );
  edges[0].condition.threshold = 50;
  edges[1].condition.threshold = 80;
  assert.match(branchPlan(edges)[1].warning, /Earlier rules/);
  assert.ok(validateFlow(f).warnings.some((w) => w.includes('Earlier rules')));
  assert.equal((await runFlow(f, reviewer(95))).outcome, 'pass');
  edges[0].condition.negate = true;
  edges[1].condition.negate = true;
  assert.deepEqual(
    branchPlan(edges).map((r) => r.band),
    ['0–49', '50–79', '80–100'],
  );
  for (const [score, outcome] of [
    [49, 'pass'],
    [50, 'neutral'],
    [79, 'neutral'],
    [80, 'fail'],
  ]) {
    const run = await runFlow(f, reviewer(score));
    assert.equal(run.outcome, outcome);
    if (score === 80) assert.equal(run.steps[0].evaluations[1].detail, 'Grade 80 ≥ 80');
  }
});

test('every pair of judge thresholds and polarities displays exactly the grades it routes', () => {
  const rule = (threshold, negate) => ({ condition: { type: 'judge', threshold, negate } });
  const otherwise = { condition: { type: 'always' } };
  for (let a = 0; a <= 100; a++) {
    for (let b = 0; b <= 100; b++) {
      for (const [left, right] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true],
      ]) {
        const plan = branchPlan([rule(a, left), otherwise, rule(b, right)]);
        const grades = plan.map(() => []);
        for (let score = 0; score <= 100; score++) {
          const winner = plan.findIndex(({ edge }) => matchGroup('', edge.condition, '', { score }).ok);
          grades[winner].push(score);
        }
        plan.forEach(({ band, warning, edge }, i) => {
          const values = grades[i];
          if (!values.length) return assert.ok(warning);
          assert.equal(warning, undefined);
          if (edge === otherwise && values.length === 101) return assert.equal(band, undefined);
          const expected = values.length === 1 ? String(values[0]) : `${values[0]}–${values.at(-1)}`;
          assert.equal(band, expected);
        });
      }
    }
  }
});

test('nested and inverted Always remain ordinary rules, duplicate defaults keep the first', async () => {
  const f = sample();
  const n = f.nodes.task;
  n.judge.points = 0;
  n.edges.unshift(n.edges.pop());
  n.edges[1].condition = { any: [{ type: 'always' }] };
  assert.equal(isOtherwise(n.edges[1]), false);
  assert.equal((await runFlow(f, reviewer(0))).outcome, 'pass');
  n.edges[1].condition = { type: 'always', negate: true };
  assert.equal(isOtherwise(n.edges[1]), false);
  assert.equal((await runFlow(f, reviewer(0))).outcome, 'fail');
  n.edges.push({ id: 'extra', condition: { type: 'always' }, to: 'pass' });
  assert.ok(validateFlow(f).warnings.some((w) => w.includes('Only the first Otherwise')));
  assert.equal((await runFlow(f, reviewer(0))).outcome, 'fail');
});

test('a default route bypasses dormant retry targets until removed', async () => {
  const f = sample();
  const n = f.nodes.task;
  n.fallback = n.onExhausted = 'goto';
  n.fallbackTarget = n.onExhaustedTarget = null;
  assert.deepEqual(validateFlow(f).errors, []);
  assert.equal((await runFlow(f, reviewer(0))).outcome, 'fail');
  n.edges.pop();
  assert.equal(validateFlow(f).errors.length, 2);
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
  assert.equal(run.steps[0].nodePoints, 1);
  assert.equal(run.steps[0].branchPoints, -2);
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
