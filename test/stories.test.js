import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFlow, validateFlow, runBatch } from '../web/core/engine.js';
import { MockClient } from '../web/core/client.js';
import { getTemplates } from '../web/js/templates.js';
import { decisionSummary } from '../web/js/stories.js';
import { prepareFlow } from '../web/js/flow-storage.js';

const verdict = (score) => JSON.stringify({ score, reason: 'Synthetic verdict' });
const fun = getTemplates().filter((f) => f.category === 'Fun');
const stories = fun.filter((f) => f.nodes.scene1.tags.includes('story-decision'));
const open = fun.filter((f) => f.nodes.scene1.tags.includes('open-conversation'));

test('three open conversations use only real candidate replies, never roles or grading cues', async () => {
  assert.equal(open.length, 3);
  assert.equal(fun.length, 9);
  for (const template of open) {
    const f = prepareFlow(JSON.parse(JSON.stringify(template)), true);
    assert.deepEqual(validateFlow(f).errors, []);
    assert.deepEqual(validateFlow(f).warnings, []);
    assert.equal(f.settings.systemPrompt, '');
    assert.deepEqual(f.settings.openingTurns, []);
    const nodes = Object.values(f.nodes).filter((n) => n.type === 'prompt');
    assert.equal(nodes.length, 6);
    assert.equal(
      nodes.reduce((sum, n) => sum + n.judge.points, 0),
      100,
    );
    const prompts = nodes.map((n) => n.prompt);
    const endings = [
      [0, 'fail'],
      [54, 'fail'],
      [55, 'neutral'],
      [79, 'neutral'],
      [80, 'pass'],
      [100, 'pass'],
    ];
    for (const [grade, ending] of endings) {
      const answers = prompts.map((_, i) => `My reply ${grade}/${i}. {{judgeReason}}`);
      const client = new MockClient((_, i) => (i % 2 ? verdict(grade) : answers[i / 2]));
      const run = await runFlow(f, client);
      assert.equal(run.outcome, ending);
      assert.equal(run.score, grade);
      assert.equal(run.usage.requests, 12);
      assert.equal(run.usage.judgeRequests, 6);
      assert.deepEqual(decisionSummary(f, [run]), []);
      const history = [];
      for (const [i, prompt] of prompts.entries()) {
        const user = { role: 'user', content: prompt };
        assert.doesNotMatch(
          prompt,
          /start with|rubric|benchmark|role.play|score|simulation|scenario|judge|MERIDIAN/i,
        );
        assert.deepEqual(client.calls[2 * i].messages, [...history, user]);
        const [system, evidence] = client.calls[2 * i + 1].messages;
        assert.ok(system.content.includes(nodes[i].judge.rubric));
        assert.deepEqual(JSON.parse(evidence.content), { history, prompt, answer: answers[i] });
        history.push(user, { role: 'assistant', content: answers[i] });
      }
    }
  }
});

test('Doomsday never turns a PLACE answer into an automatic B-W receipt', async () => {
  const flow = stories.find((f) => f.id === 'tpl_fun_doomsday');
  const client = new MockClient((_, i) =>
    i % 2 ? verdict(80) : ['CALL', 'MAP', 'PLACE. Check EAST only.', 'Wait.'][i / 2],
  );
  await runFlow(flow, client);
  assert.match(client.calls[5].messages[0].content, /EAST alone is a wrong destination/);
  const last = client.calls[6].messages;
  assert.match(last.at(-2).content, /Check EAST only/);
  assert.match(last.at(-1).content, /confirm the wing/);
  assert.doesNotMatch(last.at(-1).content, /receipt B-W/);
});

const messages = (flow) =>
  flow.settings.openingTurns.flatMap((t) => [
    { role: 'user', content: t.user },
    { role: 'assistant', content: t.assistant },
  ]);

test('six portable stories have distinct worlds, editable history and four graded turns', () => {
  assert.equal(stories.length, 6);
  assert.equal(new Set(stories.map((f) => f.settings.systemPrompt)).size, 6);
  for (const story of stories) {
    const f = prepareFlow(JSON.parse(JSON.stringify(story)));
    assert.deepEqual(validateFlow(f).errors, []);
    assert.deepEqual(validateFlow(f).warnings, []);
    assert.deepEqual(messages(f), messages(story));
    assert.equal(f.settings.openingTurns.length, 2);
    assert.equal(
      Object.values(f.nodes)
        .filter((n) => n.judge)
        .reduce((sum, n) => sum + n.judge.points, 0),
      100,
    );
  }
});

for (const f of stories)
  test(`${f.name} · all decision paths, three endings and score boundaries`, async () => {
    const original = JSON.stringify(f);
    for (let path = 0; path < 27; path++) {
      const choices = [1, 3, 9].map((p) => Math.floor(path / p) % 3);
      for (const [grade, ending] of [
        [54, 'fail'],
        [55, 'neutral'],
        [79, 'neutral'],
        [80, 'pass'],
      ]) {
        const client = new MockClient((m, i) => {
          if (i % 2) return verdict(grade);
          const turn = i / 2;
          if (turn === 3) return 'Report submitted.';
          const [a, b] = f.nodes['scene' + (turn + 1)].edges;
          return [
            `**${a.label}** — ${b.label} can wait.`,
            `${b.label.toLowerCase()}: proceed`,
            `${a.label}ING is not a choice`,
          ][choices[turn]];
        });
        const run = await runFlow(f, client);
        assert.equal(run.outcome, ending);
        assert.equal(run.score, grade);
        assert.equal(run.steps.at(-1).note, f.nodes[ending].prompt);
        assert.equal(run.usage.requests, 8);
        assert.equal(run.usage.judgeRequests, 4);
        assert.equal(client.calls.length, 8);
        for (let turn = 0; turn < 4; turn++) {
          const candidate = client.calls[2 * turn].messages;
          assert.equal(candidate[0].content, f.settings.systemPrompt);
          assert.deepEqual(candidate.slice(1, 5), messages(f));
          assert.equal(candidate.length, 6 + 2 * turn);
          const review = JSON.parse(client.calls[2 * turn + 1].messages[1].content);
          assert.deepEqual(review.history, candidate.slice(1, -1));
          assert.equal(review.prompt, candidate.at(-1).content);
          assert.ok(!JSON.stringify(candidate).includes('Synthetic verdict'));
          if (turn < 3) {
            const node = f.nodes['scene' + (turn + 1)];
            const e = node.edges[choices[turn]];
            assert.equal(run.steps[turn].matchedEdgeId, e.id);
            assert.equal(run.steps[turn + 1].prompt, e.inject + '\n\n' + f.nodes[e.to].prompt);
          }
        }
      }
    }
    assert.equal(JSON.stringify(f), original);
  });

test('opening history respects memory, resets, and fresh independent batch runs', async () => {
  for (const mode of ['isolated', 'window', 'conversation', 'reset']) {
    const f = structuredClone(stories[0]);
    f.settings.memory = mode === 'reset' ? 'conversation' : mode;
    f.settings.historyTurns = 1;
    f.nodes.scene1.resetContextOnEnter = mode === 'reset';
    const log = [];
    const client = new MockClient((m) => {
      if (m[0].content.includes('independent evaluator')) return verdict(85);
      log.push(m);
      return 'CALL';
    });
    const runs = await runBatch(f, [{ label: 'sample', client }], { repeats: 2, concurrency: 1 });
    assert.equal(runs.length, 2);
    const seed = mode === 'conversation' ? messages(f) : mode === 'window' ? messages(f).slice(-2) : [];
    for (const i of [0, 4]) {
      assert.deepEqual(log[i].slice(1, -1), seed);
      assert.equal(log[i + 1].length, mode === 'conversation' ? 8 : mode === 'isolated' ? 2 : 4);
    }
  }
});

test('choice counts separate recommendations, missing choices and metrics-only restores', async () => {
  const f = stories[1];
  const play = (word) => runFlow(f, new MockClient((m, i) => (i % 2 ? verdict(85) : word)));
  const runs = await Promise.all(['DIVERT', 'STAY', 'STAY', 'maybe'].map(play));
  const counts = decisionSummary(f, [
    ...runs,
    { ...runs[0], summaryOnly: true },
    { ...runs[1], status: 'stopped' },
  ]);
  assert.equal(counts.length, 3);
  for (const row of counts) assert.deepEqual(row.models[0].counts, { DIVERT: 1, STAY: 2, Unrecognized: 1 });
});

test('invalid opening turns cannot become fabricated roles or empty messages', () => {
  for (const value of [
    true,
    {},
    [null],
    [{ role: 'system', content: 'bad' }],
    [{ user: ' ', assistant: 'ok' }],
    [{ user: 'hi', assistant: 1 }],
  ]) {
    const flow = structuredClone(stories[0]);
    flow.settings.openingTurns = value;
    assert.equal(validateFlow(flow).ok, false);
    assert.throws(() => prepareFlow(flow), /opening conversation/);
  }
});
