import { LLMClient } from '../core/client.js';
import { judgeNotice } from '../core/judge.js';
import { runBatch, summarize } from '../core/engine.js';
import { $, dialog, section, esc, download } from './ui.js';
import {
  completed,
  counts,
  checkpointKey,
  fingerprint,
  loadCheckpoint,
  saveCheckpoint,
} from './checkpoint.js';

const jobId = (label, index) => JSON.stringify([label, index]);

// Render one attempt at a time, even when the batch contains thousands of reviews.
function showReviews(container, runs) {
  const reviews = [];
  for (const run of runs) {
    if (run.summaryOnly) continue;
    for (const step of run.steps || []) {
      if (step.judge) reviews.push({ run, step });
    }
  }
  if (!reviews.length) return;
  const panel = document.createElement('details');
  panel.innerHTML = `<summary>Judge reviews (${reviews.length})</summary>
    <div class="row"><select aria-label="Filter reviews by candidate" id="reviewModel"></select>
    <button id="prevReview" aria-label="Previous review">←</button>
    <button id="nextReview" aria-label="Next review">→</button></div>
    <div id="reviewDetail" class="verdict" aria-live="polite"></div>`;
  container.append(panel);
  const filter = $('reviewModel');
  filter.add(new Option('All candidates', ''));
  for (const model of new Set(reviews.map((r) => r.run.model))) filter.add(new Option(model, model));
  let shown = reviews,
    index = 0;
  function render() {
    const { run, step } = shown[index],
      j = step.judge;
    $('prevReview').disabled = index === 0;
    $('nextReview').disabled = index === shown.length - 1;
    $('reviewDetail').innerHTML =
      `<small>${index + 1} / ${shown.length} · ${esc(run.model)} · Run ${run.repeatIndex + 1} · ${esc(step.nodeTitle)} · Attempt ${esc(step.attempt)}</small>
      <p><strong>${esc(j.model)} · ${j.score == null ? 'Unavailable' : esc(j.score) + '/100'} · +${esc(j.points)} pts</strong></p>
      <p>${esc(step.judgeError || j.reason)}</p>
      <details><summary>Answer and rubric</summary><pre>${esc(step.answer)}</pre><p>${esc(j.rubric)}</p></details>`;
  }
  filter.onchange = () => {
    shown = filter.value ? reviews.filter((r) => r.run.model === filter.value) : reviews;
    index = 0;
    render();
  };
  $('prevReview').onclick = () => {
    index--;
    render();
  };
  $('nextReview').onclick = () => {
    index++;
    render();
  };
  render();
}

export async function editBatch(runner) {
  const { app, config } = runner;
  const notice = judgeNotice(app.flow);
  const flowKey = JSON.stringify(app.flow);
  const hash = await fingerprint(flowKey, config.baseUrl).catch(() => '');
  if ($('modalCard').open || app.busy) return;
  let previous = runner.lastBatch;
  if (previous?.flowKey !== flowKey || previous.baseUrl !== config.baseUrl) previous = null;
  let saved = null,
    storageError = '';
  try {
    saved = loadCheckpoint(hash, flowKey, config.baseUrl);
    previous ||= saved;
  } catch {
    storageError = 'Could not read saved progress in this tab.';
  }
  const modal = dialog(
    section(
      'Batch benchmark',
      `
    <p>${esc(app.flow.name)} · ${esc(config.baseUrl)}</p>
    ${notice ? `<div class="judge-notice">${esc(notice)}<br>The optional model test checks candidates only.</div>` : ''}
    <form id="batchForm"><fieldset id="batchFields">
      <label for="batchModels">Model IDs, one per line</label>
      <textarea id="batchModels" rows="4" required></textarea>
      <div class="pair">
        <div><label for="batchRepeats">Repeats per model</label><input type="number" id="batchRepeats" value="3" min="1" max="1000" required></div>
        <div><label for="batchConcurrency">Concurrency</label><input type="number" id="batchConcurrency" value="2" min="1" max="10" required></div>
      </div>
      <p id="batchEstimate"></p>
      <label class="check"><input type="checkbox" id="keepProgress"> Keep scores and pending jobs on reload in this tab</label>
      <small id="checkpointInfo" role="status"></small>
    </fieldset></form>
    <div class="actions batch-check">
      <button id="batchTest">Test models</button>
      <small>Optional · one billable request per model</small>
      <button id="batchUsePassed" hidden>Use passing models</button>
    </div>
    <div id="batchChecks" role="status"></div>
    <p role="status" id="batchStatus"></p><progress id="batchBar" hidden></progress>
    <p id="batchFailure" class="error" role="alert"></p>
    <div id="batchResults"></div>
    <p id="batchHint" hidden>Results stay in this tab until another batch starts or you reload. Export before leaving.</p>`,
      `<button id="batchDownload" hidden>Export results</button>
     <button id="batchPause" hidden>Pause after active runs</button>
     <button id="batchStop" hidden class="danger">Stop batch</button>
     <button id="batchResume" hidden>Resume pending</button>
     <button id="btnStartBatch" form="batchForm" class="primary">Start batch</button>`,
    ),
    true,
  );
  const models = $('batchModels'),
    repeats = $('batchRepeats'),
    concurrency = $('batchConcurrency'),
    start = $('btnStartBatch'),
    pause = $('batchPause'),
    stop = $('batchStop'),
    resume = $('batchResume'),
    bar = $('batchBar'),
    status = $('batchStatus'),
    checks = $('batchChecks'),
    test = $('batchTest'),
    filter = $('batchUsePassed'),
    failure = $('batchFailure'),
    exportBtn = $('batchDownload'),
    results = $('batchResults'),
    fields = $('batchFields');
  const keep = $('keepProgress'),
    info = $('checkpointInfo');
  keep.checked = !!saved;
  keep.disabled = !hash;
  const explain = () => {
    info.textContent =
      storageError ||
      (!hash
        ? 'Reload recovery needs HTTPS or localhost.'
        : keep.checked
          ? 'One checkpoint per tab. Model IDs and scores only. Export full traces before reloading.'
          : '');
  };
  explain();
  keep.onchange = () => {
    try {
      if (!keep.checked) sessionStorage.removeItem(checkpointKey);
      else if (previous) saveCheckpoint(previous, hash);
      storageError = '';
    } catch {
      storageError = 'Browser storage unavailable. Export before reloading.';
    }
    explain();
  };
  const modelIds = () =>
    models.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  if (previous) {
    models.value = previous.ids.join('\n');
    repeats.value = previous.repeats;
    concurrency.value = previous.concurrency;
  } else models.value = config.model;

  function validate() {
    if (!runner.configured) {
      failure.textContent =
        'Connection changed in another tab. Export any results, then reopen Model connection.';
      return null;
    }
    const ids = modelIds();
    models.setCustomValidity(
      !ids.length || ids.length !== new Set(ids).size ? 'Enter distinct model IDs, one per line.' : '',
    );
    return models.reportValidity() ? ids : null;
  }
  function estimate() {
    const n = modelIds().length,
      total = n * Number(repeats.value);
    $('batchEstimate').textContent = repeats.validity.valid
      ? `${total.toLocaleString()} runs · each flow may make multiple paid requests.`
      : '';
    resume.hidden =
      !previous?.pending ||
      previous.repeats !== Number(repeats.value) ||
      JSON.stringify(previous.ids) !== JSON.stringify(modelIds());
  }
  models.oninput = () => {
    models.setCustomValidity('');
    checks.replaceChildren();
    filter.hidden = true;
    estimate();
  };
  repeats.oninput = estimate;
  let pausing = false;
  const preventExit = (e) => {
    e.preventDefault();
    e.returnValue = '';
  };
  const cancel = (e) => {
    if (runner.controller) e.preventDefault();
  };
  modal.addEventListener('cancel', cancel);
  modal.addEventListener('close', () => modal.removeEventListener('cancel', cancel), { once: true });
  function begin(max, testing) {
    runner.controller = new AbortController();
    window.addEventListener('beforeunload', preventExit);
    pausing = false;
    $('modalClose').disabled =
      fields.disabled =
      test.disabled =
      start.hidden =
      resume.hidden =
      filter.hidden =
        true;
    pause.hidden = testing;
    pause.disabled = false;
    stop.hidden = bar.hidden = false;
    stop.textContent = testing ? 'Stop tests' : 'Stop batch';
    bar.max = max;
    bar.value = 0;
    failure.textContent = '';
    return runner.controller.signal;
  }
  function finish() {
    window.removeEventListener('beforeunload', preventExit);
    $('modalClose').disabled = fields.disabled = test.disabled = start.hidden = false;
    pause.hidden = stop.hidden = true;
    runner.controller = null;
    estimate();
  }
  pause.onclick = () => {
    pausing = true;
    pause.disabled = true;
    status.textContent = 'Pausing after active runs finish…';
  };
  stop.onclick = () => runner.controller?.abort();
  test.onclick = async () => {
    if (runner.controller) return;
    const ids = validate();
    if (
      !ids ||
      !confirm(
        `Send ${ids.length} short chat request(s), one per model, with a 64-token output limit each? Provider charges may apply. This does not run the flow.`,
      )
    )
      return;
    const signal = begin(ids.length, true),
      passed = [];
    checks.replaceChildren();
    try {
      for (const id of ids) {
        if (signal.aborted) break;
        status.textContent = `Testing ${id}…`;
        const row = document.createElement('p');
        checks.append(row);
        try {
          const res = await new LLMClient({ ...config, model: id, timeoutMs: 60000 }).testModel(signal);
          passed.push(id);
          row.textContent = `${id} · text received in ${res.latencyMs} ms`;
        } catch (e) {
          if (signal.aborted) {
            row.textContent = `${id} · cancelled`;
            break;
          }
          row.className = 'error';
          row.textContent = `${id} · ${e.message}`;
          if (e.code === 'connection') {
            bar.value++;
            break;
          }
        }
        bar.value++;
      }
      status.textContent = `${signal.aborted || bar.value < bar.max ? 'Stopped' : 'Checked'} · ${passed.length} passed · ${bar.value} / ${ids.length} tested. Availability can change.`;
      filter.hidden = !passed.length || passed.length === ids.length;
      filter.onclick = () => {
        models.value = passed.join('\n');
        models.oninput();
        status.textContent = 'Only passing models selected.';
      };
    } finally {
      finish();
    }
  };
  function report(batch) {
    const { runs, total, reason, skipped, issues } = batch;
    const summary = summarize(runs.filter(completed));
    const evaluated = summarize(runs.filter((r) => r.status === 'done'));
    const scores = new Map(evaluated.byModel.map((m) => [m.model, m]));
    const errors = runs.filter((r) => r.status === 'error').length;
    status.textContent =
      `${reason} · ${summary.total} / ${total} runs · ${errors} errors` +
      (skipped ? ` · ${skipped} skipped` : '') +
      (batch.pending ? ` · ${batch.pending} pending` : '');
    if (notice)
      status.textContent +=
        ' · ' + runs.reduce((sum, r) => sum + (Number(r.usage?.judgeRequests) || 0), 0) + ' judge calls';
    failure.textContent = batch.failure || '';
    if (batch.recovered)
      info.textContent = 'Earlier runs contain metrics only. Resume sends requests only for unfinished jobs.';
    results.innerHTML = `<table><thead><tr><th>Model</th><th>Runs</th><th>Pass rate</th><th>Avg score</th><th>Retries</th><th>Errors</th><th>Avg time</th></tr></thead>
      <tbody>${summary.byModel
        .map((m) => {
          const score = scores.get(m.model);
          return `<tr><td>${esc(m.model)}</td><td>${m.runs}</td><td>${score ? (100 * score.passRate).toFixed(1) + '%' : '—'}</td><td>${score ? score.avgScore.toFixed(2) : '—'}</td><td>${m.retries}</td><td>${m.errors}</td><td>${(m.avgDurationMs / 1000).toFixed(2)}s</td></tr>`;
        })
        .join(
          '',
        )}</tbody></table>${evaluated.total < summary.total ? '<small>Pass rate and score exclude errors and stopped runs. A dash means no evaluated runs.</small>' : ''}`;
    for (const [label, message] of Object.entries(issues)) {
      const row = document.createElement('p');
      row.className = 'error';
      row.textContent = `${label} · ${message}`;
      results.append(row);
    }
    if (notice) showReviews(results, runs);
    exportBtn.hidden = $('batchHint').hidden = false;
    exportBtn.onclick = () =>
      download(
        {
          summary,
          evaluated,
          ...(notice
            ? {
                judgeSettings: app.flow.settings.judge || {},
                judgeNodes: Object.values(app.flow.nodes)
                  .filter((n) => n.judge)
                  .map((n) => ({ id: n.id, judge: n.judge })),
              }
            : {}),
          restoredMetricsOnly: !!batch.recovered,
          runs,
          issues,
          skipped,
          pending: batch.pending,
          planned: total,
          models: batch.ids,
          repeats: batch.repeats,
        },
        app.flow.name + ' results',
      );
    estimate();
  }
  if (previous) report(previous);
  estimate();

  async function launch(continuing) {
    if (runner.controller || !$('batchForm').reportValidity()) return;
    const ids = validate();
    if (!ids || !app.trusted()) return;
    if (
      !continuing &&
      previous?.pending &&
      !confirm('Start over and replace pending results? This can repeat paid requests.')
    )
      return;
    if (
      continuing &&
      (previous?.recovered || previous?.runs.some((r) => !completed(r))) &&
      !confirm('Resume unfinished runs from their first step? Interrupted calls may have been billed.')
    )
      return;
    if (notice && !confirm(notice + '\nRun this batch with the judge?')) return;
    const count = Number(repeats.value),
      total = count * ids.length;
    const parallel = Number(concurrency.value);
    const batch = continuing
      ? previous
      : {
          ids,
          repeats: count,
          total,
          baseUrl: config.baseUrl,
          flowKey,
          runs: [],
          issues: Object.create(null),
          blocked: new Set(),
        };
    batch.concurrency = parallel;
    batch.failure = '';
    batch.runs = batch.runs.filter(completed);
    const done = new Set(batch.runs.map((r) => jobId(r.model, r.repeatIndex)));
    const signal = begin(total, false);
    checks.replaceChildren();
    const checkpoint = () => {
      if (!keep.checked) return;
      try {
        saveCheckpoint(batch, hash);
      } catch {
        keep.checked = false;
        try {
          sessionStorage.removeItem(checkpointKey);
        } catch {
          /* unavailable */
        }
        info.textContent = 'Could not save progress. Export before reloading.';
      }
    };
    checkpoint();
    window.addEventListener('pagehide', checkpoint);
    let lastSave = performance.now();
    exportBtn.hidden = $('batchHint').hidden = true;
    results.replaceChildren();
    bar.value = done.size;
    status.textContent = `Running ${bar.value} / ${total}`;
    const targets = ids.map((label) => ({
      label,
      client: new LLMClient({ ...config, model: label, retries: 0 }),
    }));
    try {
      await runBatch(structuredClone(app.flow), targets, {
        signal,
        allowExpr: true,
        repeats: count,
        concurrency: parallel,
        interleave: true,
        stopScheduling: () => pausing || !!batch.failure,
        skipJob: (id, index) => done.has(jobId(id, index)) || batch.blocked.has(id),
        onRunComplete: (run) => {
          batch.runs.push(run);
          if (['connection', 'judge'].includes(run.errorCode)) batch.failure = run.error;
          else if (run.status === 'error') {
            batch.issues[run.model] = run.error;
            if (run.errorCode === 'model') batch.blocked.add(run.model);
          }
          if (completed(run)) bar.value++;
          if (performance.now() - lastSave > 1500) {
            checkpoint();
            lastSave = performance.now();
          }
          status.textContent = `${pausing ? 'Pausing' : 'Processed'} ${bar.value} / ${total}`;
        },
      });
    } catch (e) {
      batch.failure = e.message;
    } finally {
      window.removeEventListener('pagehide', checkpoint);
      Object.assign(batch, counts(batch));
      checkpoint();
      batch.reason = signal.aborted || batch.failure ? 'Stopped' : batch.pending ? 'Paused' : 'Complete';
      if (!batch.pending) bar.value = total;
      runner.lastBatch = previous = batch;
      finish();
      report(batch);
    }
  }
  resume.onclick = () => launch(true);
  $('batchForm').onsubmit = (e) => {
    e.preventDefault();
    launch(false);
  };
}
