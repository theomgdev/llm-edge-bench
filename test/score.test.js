import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFlow, createNode, runFlow, runBatch, validateFlow } from '../web/core/engine.js';
import { matchGroup } from '../web/core/matchers.js';
import { branchPlan } from '../web/core/routing.js';
import { MockClient } from '../web/core/client.js';
import { getTemplates } from '../web/js/templates.js';
import { prepareFlow } from '../web/js/flow-storage.js';

const adaptive = () =>
  prepareFlow(JSON.parse(JSON.stringify(getTemplates().find((f) => f.id === 'tpl_score_gate'))));
const score = (value, op = 'gte', basis = 'current') => ({ type: 'score', value, op, basis });
const mock = (...answers) => new MockClient((_, i) => answers[i] ?? 'unexpected');
const verdict = (grade) => JSON.stringify({ score: grade, reason: 'sample' });

function simple(condition, extra = {}) {
  const task = createNode({
    id: 'task',
    prompt: 'Question',
    edges: [
      { condition, to: 'pass' },
      { condition: { type: 'always' }, to: 'fail' },
    ],
    ...extra,
  });
  const end = (outcome) => createNode({ id: outcome, type: 'end', outcome });
  return createFlow({ nodes: { task, pass: end('pass'), fail: end('fail') }, startId: 'task' });
}

test('adaptive example takes the early, standard and hinted paths at exact boundaries', async () => {
  for (const [answers, target, points, hint] of [
    [['4', '12'], 'early', 20, false],
    [['4', '0', '4'], 'passed', 20, false],
    [['0', '12', '0'], 'missed', 10, false],
    [['0', '0', '4'], 'passed', 10, true],
  ]) {
    const client = mock(...answers);
    const run = await runFlow(adaptive(), client);
    assert.equal(run.pathNodeIds.at(-1), target);
    assert.equal(run.usage.requests, answers.length);
    assert.equal(run.score, points);
    assert.equal(run.steps[2].type, 'score');
    assert.equal(run.steps[2].answer, undefined);
    assert.equal(run.steps[2].evaluations[0].checkedScore, run.steps[2].scoreBefore);
    assert.equal(client.calls.at(-1).messages.at(-1).content.includes('Hint:'), hint);
  }
});

test('decimal and negative comparisons and inversions never read numbers from answer text', () => {
  for (const points of [-3.5, -2.5, 0, 1, 1.5, 2.5, 3.5]) {
    for (const [op, pass] of Object.entries({
      eq: points === -2.5,
      ne: points !== -2.5,
      lt: points < -2.5,
      lte: points <= -2.5,
      gt: points > -2.5,
      gte: points >= -2.5,
      between: points >= -2.5 && points <= 2.5,
    })) {
      for (const negate of [true, false]) {
        const c = { ...score(-2.5, op), min: -2.5, max: 2.5, negate };
        assert.equal(matchGroup('9999', c, '9999', null, { current: points }).ok, negate ? !pass : pass);
      }
    }
  }
  assert.equal(matchGroup('1', { ...score(1), negate: true }).ok, false);
});

test('judge and node points count before branching, branch and outcome points only afterwards', async () => {
  const f = simple(score(10.5, 'eq'), { score: 2, judge: { rubric: 'Test', points: 10 } });
  f.nodes.task.edges[0].score = -4;
  f.nodes.pass.score = 1;
  const run = await runFlow(f, mock('999', verdict(85)));
  assert.equal(run.outcome, 'pass');
  assert.equal(run.usage.judgeRequests, 1);
  assert.equal(run.steps[0].evaluations[0].checkedScore, 10.5);
  assert.equal(run.steps[0].totalScore, 6.5);
  assert.equal(run.steps[1].totalScore, 7.5);
  assert.equal(run.score, 7.5);
  f.nodes.task.edges[0].condition = score(10.5, 'eq', 'entry');
  assert.equal((await runFlow(f, mock('999', verdict(85)))).outcome, 'fail');
});

test('a group shares one verdict and both timing options with other rules', async () => {
  const c = {
    all: [
      score(0, 'eq', 'entry'),
      { any: [score(7), { type: 'equals', value: 'exception' }] },
      { type: 'judge', threshold: 70 },
    ],
  };
  const f = simple(c, { judge: { rubric: 'Check', points: 10 } });
  const run = await runFlow(f, mock('ok', verdict(70)));
  assert.equal(run.outcome, 'pass');
  assert.equal(run.usage.requests, 2);
  assert.equal(run.score, 7);
  assert.equal((await runFlow(f, mock('ok', 'invalid'))).errorCode, 'judge');
});

test('score-based retries discard provisional points', async () => {
  const f = simple(score(8), { judge: { rubric: 'Check', points: 10 }, maxAttempts: 2, score: 1 });
  f.nodes.task.edges.pop();
  const run = await runFlow(f, mock('x', verdict(60), 'y', verdict(70)));
  assert.equal(run.outcome, 'pass');
  assert.deepEqual(
    run.steps.map((s) => s.totalScore),
    [0, 8, 8],
  );
  assert.deepEqual(
    run.steps.slice(0, 2).map((s) => s.evaluations[0].checkedScore),
    [7, 8],
  );
});

test('score gate keeps history, previous answer and both prefixes, with decimal totals and no extra call', async () => {
  const f = adaptive();
  f.settings.memory = 'conversation';
  f.nodes.unit.edges[0].score = 0.1;
  f.nodes.bulk.edges[0].score = 0.2;
  f.nodes.bulk.edges[0].inject = 'Before {{flowScore}}';
  const gate = f.nodes.checkpoint;
  gate.edges = [
    {
      id: 'conditional',
      to: 'transfer',
      condition: score(0.3, 'eq'),
      score: -1.5,
      inject: 'After {{flowScore}}',
    },
  ];
  f.nodes.transfer.prompt = '{{lastAnswer}} / {{prevNode}} / {{flowScore}}';
  const client = mock('4', '12', '4');
  const run = await runFlow(f, client);
  assert.equal(run.outcome, 'pass');
  assert.equal(client.calls.length, 3);
  const messages = client.calls[2].messages;
  assert.equal(messages.length, 5);
  assert.equal(messages.at(-1).content, 'Before 0.3\nAfter -1.2\n\n12 / bulk / -1.2');
  assert.equal(run.score, 8.8);
});

test('score gate with no match stops once, and a gate loop respects max steps', async () => {
  const f = simple(score(1), { type: 'score' });
  const n = f.nodes.task;
  n.edges.pop();
  const run = await runFlow(f, mock());
  assert.equal(run.outcome, 'nomatch');
  assert.equal(run.usage.requests, 0);
  assert.equal(run.steps.length, 1);
  n.edges[0].condition = score(0);
  n.edges[0].to = 'task';
  const loop = await runFlow(f, mock(), { maxSteps: 5 });
  assert.equal(loop.status, 'stopped');
  assert.equal(loop.steps.length, 5);
  assert.equal(loop.usage.requests, 0);
});

test('batch totals stay per run even when candidates take different paths', async () => {
  const runs = await runBatch(
    adaptive(),
    [
      { label: 'quick', client: new MockClient((m) => (m.at(-1).content.includes('pens') ? '12' : '4')) },
      { label: 'slow', client: new MockClient(() => '0') },
    ],
    { concurrency: 4, repeats: 3 },
  );
  for (const r of runs) {
    assert.equal(r.score, r.model === 'quick' ? 20 : 0);
    assert.equal(r.usage.requests, r.model === 'quick' ? 2 : 3);
  }
});

test('score validation catches invalid conditions and flags hidden paths without confusing the timings', () => {
  for (const c of [
    score(null),
    score(Infinity),
    score('5'),
    score(2, 'fake'),
    score(2, 'gte', 'fake'),
    { type: 'score', op: 'between', min: 5, max: 2 },
  ]) {
    assert.equal(validateFlow(simple(c)).ok, false);
  }
  assert.equal(validateFlow(simple({ type: 'equals', value: 'hi' }, { type: 'score' })).ok, false);
  const plan = (...rules) => branchPlan(rules.map((condition) => ({ condition })));
  assert.ok(plan(score(10), score(20))[1].warning);
  assert.ok(plan(score(10, 'lte'), score(10, 'lt'))[1].warning);
  assert.ok(!plan(score(10, 'lt'), score(10, 'lte'))[1].warning);
  assert.ok(!plan(score(10), score(20, 'gte', 'entry'))[1].warning);
});
