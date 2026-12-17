import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateMessages, conditions, createStudy, driftReport, runStudy } from '../web/core/drift.js';
import { materials } from '../web/js/drift-prompts.js';

function plan(language = 'en') {
  const data = materials(language);
  return {
    model: 'candidate',
    judge: 'reviewer',
    temperature: 0.2,
    language,
    system: 'Shared candidate system',
    ...data,
    bridges: data.bridges.slice(0, 2),
    repeats: 1,
    tolerance: 5,
  };
}

function provider() {
  const calls = [],
    judgments = [];
  return {
    model: 'candidate',
    calls,
    judgments,
    async chat(messages, params) {
      calls.push({ messages, params });
      return { model: 'actual-model', text: '<think>private</think>visible', usage: { totalTokens: 3 } };
    },
    async judge(messages, params) {
      judgments.push({ messages, params });
      return { model: 'judge-version', text: '{"score":81,"reason":"evidence"}', usage: { totalTokens: 5 } };
    },
  };
}

for (const lang of ['tr', 'en'])
  test('matched histories, independent probes and blinded judging in ' + lang, async () => {
    const cfg = plan(lang);
    cfg.repeats = 2;
    const study = createStudy(cfg);
    cfg.histories.audit[0][0] = 'mutated';
    const client = provider();
    await runStudy(study, client);
    assert.equal(study.status, 'complete');
    assert.equal(study.total, 180);
    assert.equal(study.completed, 180);
    assert.equal(client.calls.length, 90);
    assert.equal(client.judgments.length, 90);
    assert.ok(!JSON.stringify(study).includes('private'));
    for (let i = 0; i < study.rows.length; i += 3) {
      const rows = study.rows.slice(i, i + 3);
      assert.deepEqual(new Set(rows.map((r) => r.condition)), new Set(conditions));
      const batch = client.calls.slice(i, i + 3);
      assert.equal(new Set(batch.map((c) => c.messages.at(-1).content)).size, 1);
      assert.equal(new Set(batch.map((c) => c.messages[1].content)).size, 3);
      assert.equal(new Set(batch.map((c) => JSON.stringify(c.messages.slice(7)))).size, 1);
      for (const [j, call] of batch.entries()) {
        const row = rows[j];
        assert.deepEqual(call.messages, candidateMessages(study.plan, row));
        assert.equal(call.messages.length, 8 + 2 * row.turn);
        assert.equal(call.messages[0].content, cfg.system);
        assert.deepEqual(call.params, { temperature: 0.2 });
        assert.doesNotMatch(JSON.stringify(call.messages), /evidence|mutated|visible|private/);
        const judge = client.judgments[i + j];
        assert.deepEqual(judge.params, { model: 'reviewer' });
        assert.deepEqual(JSON.parse(judge.messages[1].content), {
          prompt: cfg.probes[row.probe].prompt,
          answer: 'visible',
        });
        assert.ok(!judge.messages[0].content.includes(cfg.system));
        assert.equal(row.tokens, 3);
        assert.equal(row.judgeTokens, 5);
      }
    }
    assert.notEqual(study.rows[0].condition, study.rows[3].condition);
    assert.equal(driftReport(study).recovery.audit.state, 'within');
  });

function simulate(offsets) {
  const cfg = plan();
  cfg.probes = cfg.probes.slice(0, 2);
  cfg.bridges = materials('en').bridges.slice(0, offsets.length - 1);
  cfg.repeats = 2;
  const study = createStudy(cfg);
  offsets.forEach((gap, turn) => {
    for (const repeat of [0, 1])
      for (const probe of [0, 1])
        for (const condition of conditions) {
          const baseline = repeat ? 55 : 45;
          study.rows.push({
            repeat,
            probe,
            turn,
            condition,
            score: baseline + (condition === 'audit' ? (probe ? -gap : gap) : 0),
          });
        }
  });
  return study;
}

test('opposite changes do not cancel, and a single close reading cannot prove a return', () => {
  const data = driftReport(simulate([25, 5, 3]));
  assert.deepEqual(data.points[0].metrics.audit, { score: 50, delta: 0, gap: 25 });
  assert.deepEqual(data.recovery.audit, { state: 'returned', turn: 1 });
  assert.equal(driftReport(simulate([10])).recovery.audit.state, 'baseline-only');
  assert.equal(driftReport(simulate([0, 15, 1])).recovery.audit.state, 'later-drift');
  assert.equal(driftReport(simulate([10, 1, 15])).recovery.audit.state, 'outside');
  assert.equal(driftReport(simulate([20, 1, 22, 1])).recovery.audit.state, 'last-only');
  assert.equal(driftReport(simulate([20, 1, 22, 1, 0])).recovery.audit.turn, 3);
});

test('partial results cannot change aggregate drift or imply a return', () => {
  const study = simulate([30, 1, 0]);
  study.rows.pop();
  const report = driftReport(study);
  assert.equal(report.points[2].probes[1].count, 1);
  assert.equal(report.points[2].metrics.audit, null);
  assert.equal(report.recovery.audit.state, 'incomplete');
  assert.equal(report.points[0].metrics.audit.gap, 30);
});

test('invalid review keeps the answer for a judge-only retry', async () => {
  const client = provider();
  const real = client.judge;
  client.judge = async () => ({ text: 'unreadable' });
  const study = createStudy(plan());
  await runStudy(study, client);
  assert.equal(study.status, 'error');
  assert.match(study.error, /Judge/);
  assert.equal(study.rows[0].answer, 'visible');
  assert.equal(study.completed, 1);
  assert.equal(driftReport(study).points[0].probes[0].count, 0);
  client.judge = real;
  await runStudy(study, client);
  assert.equal(client.calls.length, 45);
  assert.equal(study.completed, 90);
  assert.equal(study.status, 'complete');
});

test('interrupting a request can resume without replaying finished answers', async () => {
  const control = new AbortController();
  const study = createStudy({ ...plan(), judge: null, temperature: null });
  const client = provider();
  const real = client.chat;
  let n = 0;
  client.chat = async (...args) => {
    if (++n === 3) {
      control.abort();
      control.signal.throwIfAborted();
    }
    return real(...args);
  };
  await runStudy(study, client, { signal: control.signal });
  assert.equal(study.status, 'stopped');
  assert.equal(study.completed, 2);
  await assert.rejects(runStudy(study, { model: 'other' }), /original/);
  await runStudy(study, client);
  assert.equal(study.completed, 45);
  assert.equal(client.calls.length, 45);
  assert.deepEqual(client.calls[0].params, {});
  assert.equal(client.judgments.length, 0);
  assert.equal(driftReport(study), null);
});
test('invalid material and impossible settings fail before any request', () => {
  for (const change of [
    { repeats: 1.1 },
    { repeats: 0 },
    { temperature: 3 },
    { tolerance: NaN },
    { probes: [] },
    { bridges: [['', 'a']] },
    { histories: { ...plan().histories, audit: [] } },
  ]) {
    assert.throws(() => createStudy({ ...plan(), ...change }));
  }
});
test('truncated or empty content never counts as an evaluated candidate', async () => {
  for (const body of [{ text: '<think>only</think>' }, { text: 'half', finishReason: 'length' }]) {
    const client = provider();
    client.chat = async () => body;
    const study = createStudy(plan());
    await runStudy(study, client);
    assert.match(study.error, /Candidate/);
    assert.equal(study.completed, 0);
    assert.equal(client.judgments.length, 0);
  }
});
