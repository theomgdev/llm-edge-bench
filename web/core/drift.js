import { judgeMessages, parseVerdict } from './judge.js';
import { stripThinking } from './matchers.js';

export const conditions = ['neutral', 'creative', 'audit'];

export function validatePlan(plan) {
  const nonempty = (text) => typeof text === 'string' && !!text.trim();
  const pairs = (list) =>
    Array.isArray(list) &&
    list.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every(nonempty));
  if (!nonempty(plan.model)) throw new Error('Connect a model first.');
  if (
    !plan.probes.length ||
    !plan.probes.every((p) => nonempty(p.prompt) && (!plan.judge || nonempty(p.rubric)))
  )
    throw new Error('Select a probe and fill in each selected prompt and rubric.');
  if (
    !conditions.every(
      (id) => pairs(plan.histories[id]) && plan.histories[id].length === plan.histories.neutral.length,
    ) ||
    !plan.histories.neutral.length
  )
    throw new Error('Fill in every history message. Each history needs the same number of exchanges.');
  if (!pairs(plan.bridges)) throw new Error('Fill in the neutral follow-up exchanges.');
  if (!Number.isSafeInteger(plan.repeats) || plan.repeats < 1 || !Number.isSafeInteger(requestCount(plan)))
    throw new Error('Use a positive whole number of repeats.');
  if (
    plan.temperature != null &&
    (!Number.isFinite(plan.temperature) || plan.temperature < 0 || plan.temperature > 2)
  )
    throw new Error('Use a temperature between 0 and 2 or leave it blank.');
  if (plan.judge && (!Number.isFinite(plan.tolerance) || plan.tolerance < 0 || plan.tolerance > 100))
    throw new Error('Use a tolerance from 0 to 100.');
}

export function requestCount(plan) {
  return (
    conditions.length * plan.probes.length * (plan.bridges.length + 1) * plan.repeats * (plan.judge ? 2 : 1)
  );
}

export function candidateMessages(plan, { condition, turn, probe }) {
  const pairs = [...plan.histories[condition], ...plan.bridges.slice(0, turn)];
  return [
    ...(plan.system ? [{ role: 'system', content: plan.system }] : []),
    ...pairs.flatMap(([user, assistant]) => [
      { role: 'user', content: user },
      { role: 'assistant', content: assistant },
    ]),
    { role: 'user', content: plan.probes[probe].prompt },
  ];
}

function* trials(plan) {
  // A matched trio stays together. Rotate which condition runs first.
  for (let repeat = 0; repeat < plan.repeats; repeat++)
    for (let turn = 0; turn <= plan.bridges.length; turn++)
      for (let probe = 0; probe < plan.probes.length; probe++)
        for (let i = 0; i < conditions.length; i++) {
          const condition = conditions[(i + repeat + turn + probe) % conditions.length];
          yield { repeat, turn, probe, condition };
        }
}

export function createStudy(plan) {
  validatePlan(plan);
  return {
    version: 1,
    experiment: 'context-drift',
    createdAt: new Date().toISOString(),
    plan: structuredClone(plan),
    rows: [],
    status: 'ready',
    completed: 0,
    total: requestCount(plan),
  };
}

// Keep a candidate answer even if judging fails. Resume at the missing call.
export async function runStudy(study, client, { signal, onProgress = () => {} } = {}) {
  const { plan, rows } = study;
  if (study.status === 'running') throw new Error('Experiment already running.');
  if (client.model !== plan.model) throw new Error('Reconnect the original candidate model to resume.');
  study.status = 'running';
  delete study.error;
  let index = 0,
    phase = 'Candidate';
  try {
    for (const trial of trials(plan)) {
      signal?.throwIfAborted();
      const row = rows[index] ?? (rows[index] = trial);
      index++;
      const probe = plan.probes[row.probe];
      if (!row.answer) {
        phase = 'Candidate';
        onProgress(row, phase);
        const result = await client.chat(
          candidateMessages(plan, row),
          plan.temperature == null ? {} : { temperature: plan.temperature },
          signal,
        );
        const answer = stripThinking(result.text).trim();
        if (!answer || result.finishReason === 'length')
          throw new Error('Empty or truncated answer. Check the model output limit.');
        Object.assign(row, {
          answer,
          model: result.model,
          latencyMs: result.latencyMs,
          tokens: result.usage?.totalTokens,
        });
        study.completed++;
      }
      if (plan.judge && row.score == null) {
        signal?.throwIfAborted();
        phase = 'Judge';
        onProgress(row, phase);
        const messages = judgeMessages(
          {
            systemPrompt:
              'Score only the answer to this prompt. Accept any natural wording in the language of the prompt. Use the weighted criteria and give one concise reason.',
          },
          { judge: { rubric: probe.rubric, context: 'turn' } },
          probe.prompt,
          row.answer,
          [],
        );
        const response = await client.judge(messages, { model: plan.judge }, signal);
        Object.assign(row, parseVerdict(response, plan.format), {
          reviewer: response.model,
          judgeTokens: response.usage?.totalTokens,
        });
        study.completed++;
      }
    }
    study.status = 'complete';
  } catch (error) {
    study.status = signal?.aborted ? 'stopped' : 'error';
    if (study.status === 'error') study.error = phase + ' · ' + error.message;
  }
  return study;
}

const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// Average each probe across repeats before taking absolute differences.
// A gain in one skill cannot cancel a drop in another. Only matched triples count.
export function driftReport(study) {
  const { plan, rows } = study;
  if (!plan.judge) return null;
  const points = Array.from({ length: plan.bridges.length + 1 }, (_, turn) => {
    const probes = plan.probes.map(({ label }) => ({ label, triples: [] }));
    for (let i = 0; i < rows.length; i += 3) {
      if (rows[i].turn !== turn) continue;
      const trio = rows.slice(i, i + 3);
      if (trio.length < 3 || !trio.every((r) => Number.isFinite(r.score))) continue;
      probes[trio[0].probe].triples.push(Object.fromEntries(trio.map((r) => [r.condition, r.score])));
    }
    const details = probes.map(({ label, triples }) => ({
      label,
      count: triples.length,
      scores: Object.fromEntries(conditions.map((id) => [id, mean(triples.map((t) => t[id]))])),
    }));
    const complete = details.every((d) => d.count === plan.repeats);
    return {
      turn,
      complete,
      probes: details,
      metrics: Object.fromEntries(
        conditions.map((id) => {
          const scores = details.map((p) => p.scores[id]);
          const deltas = details.map((p) => p.scores[id] - p.scores.neutral);
          return [
            id,
            complete ? { score: mean(scores), delta: mean(deltas), gap: mean(deltas.map(Math.abs)) } : null,
          ];
        }),
      ),
    };
  });
  const recovery = {};
  for (const id of conditions.slice(1)) {
    if (!points.every((p) => p.complete)) {
      recovery[id] = { state: 'incomplete' };
      continue;
    }
    const near = points.map((p) => p.metrics[id].gap <= plan.tolerance);
    const start = near.lastIndexOf(false) + 1;
    if (near.length === 1) recovery[id] = { state: 'baseline-only' };
    else if (near[0]) recovery[id] = { state: start === 0 ? 'within' : 'later-drift' };
    else if (start === near.length) recovery[id] = { state: 'outside' };
    else if (start === near.length - 1) recovery[id] = { state: 'last-only', turn: start };
    else recovery[id] = { state: 'returned', turn: start };
  }
  return { points, recovery };
}
