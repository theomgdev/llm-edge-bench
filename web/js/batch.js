import { stripThinking } from '../core/matchers.js';
import { decisionSummary } from './stories.js';
import { stageBreakdown } from './alignment.js';
import { stamp, saveHistory, historyEntries, readHistory, forgetHistory } from './batch-history.js';
import { LLMClient } from '../core/client.js';
import { judgeNotice } from '../core/judge.js';
import { runBatch, summarize } from '../core/engine.js';
import { $, dialog, section, esc, download, scoreBreakdown } from './ui.js';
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
      <p><strong>${esc(j.model)} · ${j.score == null ? 'Unavailable' : 'Grade ' + esc(j.score) + '/100'}</strong></p><small>${esc(scoreBreakdown(step))}</small>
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

// Pair the same repeat only when every user message matches, including after edits.
function compareReplies(container, flow, runs) {
  const groups = new Map();
  for (const run of runs) {
    if (run.status !== 'done' || run.summaryOnly) continue;
    const turns = run.steps.filter((s) => s.type === 'prompt');
    if (!turns.length || !turns.every((s) => flow.nodes[s.nodeId]?.tags?.includes('open-conversation')))
      continue;
    const key = JSON.stringify([run.repeatIndex, turns.map((t) => [t.nodeId, t.prompt])]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ run, turns });
  }
  const pairs = [...groups.values()]
    .filter((g) => g.length > 1)
    .sort((a, b) => a[0].run.repeatIndex - b[0].run.repeatIndex);
  if (!pairs.length) return;
  for (const group of pairs) {
    for (let i = group.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [group[i], group[j]] = [group[j], group[i]];
    }
  }
  const panel = document.createElement('details');
  panel.id = 'compareReplies';
  panel.innerHTML = `<summary>Compare replies</summary>
    <small>Names and scores start hidden. Reply order stays the same within each run.</small>
    <div class="row">
      <select id="replyRun" aria-label="Comparison run"></select>
      <select id="replyTurn" aria-label="Conversation turn"></select>
      <button id="revealReplies" aria-pressed="false">Reveal models</button>
    </div>
    <div id="replyContent" aria-live="polite"></div>`;
  container.prepend(panel);
  panel.open = true;
  const repeat = $('replyRun'),
    turn = $('replyTurn'),
    reveal = $('revealReplies');
  pairs.forEach((g) => repeat.add(new Option('Run ' + (g[0].run.repeatIndex + 1))));
  repeat.hidden = pairs.length === 1;

  function render() {
    const group = pairs[repeat.selectedIndex];
    const i = turn.selectedIndex;
    const named = reveal.getAttribute('aria-pressed') === 'true';
    panel.classList.toggle('anonymous', !named);
    $('replyContent').innerHTML = `<p>${esc(group[0].turns[i].prompt)}</p><div class="reply-grid">${group
      .map(({ run, turns }, n) => {
        const { answer, judge } = turns[i];
        const label = named ? esc(run.model) : 'Reply ' + (n + 1);
        const grade =
          named && judge ? `<small>Grade ${esc(judge.score)}/100 · Judge ${esc(judge.model)}</small>` : '';
        return `<article><strong>${label}</strong>${grade}<p>${esc(stripThinking(answer).trim() || 'No visible reply')}</p></article>`;
      })
      .join('')}</div>`;
  }
  function loadRun() {
    turn.replaceChildren();
    pairs[repeat.selectedIndex][0].turns.forEach((s) => turn.add(new Option(s.nodeTitle)));
    reveal.setAttribute('aria-pressed', 'false');
    reveal.textContent = 'Reveal models';
    render();
  }
  reveal.onclick = () => {
    const named = reveal.getAttribute('aria-pressed') === 'true';
    reveal.setAttribute('aria-pressed', String(!named));
    reveal.textContent = named ? 'Reveal models' : 'Hide models';
    render();
  };
  repeat.onchange = loadRun;
  turn.onchange = render;
  loadRun();
}

export async function editBatch(runner) {
  const { app, config } = runner;
  const flow = structuredClone(app.flow);
  const notice = judgeNotice(flow);
  const destination = () => JSON.stringify([config.baseUrl, config.route, config.workerUrl]);
  const originalDestination = destination();
  const flowKey = JSON.stringify(flow);
  const [hash, group] = await Promise.all(
    [flowKey, flow.id].map((k) => fingerprint(k, config.baseUrl).catch(() => '')),
  );
  if (
    document.querySelector('dialog[open]') ||
    app.busy ||
    runner.controller ||
    flowKey !== JSON.stringify(app.flow)
  )
    return;
  const entries = new Map(
    [...runner.batches].filter(([, b]) => b.flowId === flow.id && b.baseUrl === config.baseUrl),
  );
  const matches = (b) => (b.flowKey != null ? b.flowKey === flowKey : b.hash === hash);
  let previous = [...entries.values()].filter(matches).at(-1);
  let saved = null,
    storageError = '';
  try {
    saved = loadCheckpoint(hash, flowKey, config.baseUrl);
    if (saved && !entries.has(stamp(saved).id)) {
      saved.flowId = flow.id;
      entries.set(saved.id, saved);
    }
    previous ||= saved;
  } catch {
    storageError = 'Could not read saved progress in this tab.';
  }
  const modal = dialog(
    section(
      'Batch benchmark',
      `
    <p>${esc(flow.name)} · ${esc(config.baseUrl)}</p>
    <details id="batchHistory" hidden>
      <summary>Batch history</summary>
      <div class="row">
        <select id="historyList" aria-label="Previous batches"></select>
        <button id="historyOpen">Open</button><button id="historyDelete" class="danger">Delete</button>
      </div>
      <small>Earlier versions can be viewed and exported. Resume requires the original flow and API.</small>
    </details>
    ${notice ? `<small>${esc(notice)}</small>` : ''}
    <form id="batchForm"><fieldset id="batchFields">
      <label for="batchModels">Model IDs, one per line</label>
      <textarea id="batchModels" rows="4" required></textarea>
      <div class="pair">
        <div><label for="batchRepeats">Repeats per model</label><input type="number" id="batchRepeats" value="3" min="1" required></div>
        <div><label for="batchConcurrency">Concurrency</label><input type="number" id="batchConcurrency" value="2" min="1" max="256" required></div>
      </div>
      <p id="batchEstimate"></p>
      <details id="batchOptions">
        <summary>Batch options</summary>
        ${
          notice
            ? `<label for="judgePolicy">If the judge fails</label>
        <select id="judgePolicy">
          <option value="stop">Stop scheduling</option>
          <option value="skip">Skip failed runs and continue</option>
          <option value="retry">Retry the judge once, then skip</option>
        </select>`
            : ''
        }
        <label class="check"><input type="checkbox" id="keepProgress"> Restore the latest batch on reload in this tab</label>
        <label class="check"><input type="checkbox" id="rememberHistory"> Save batch history on this device</label>
        <small>Recovery saves model IDs, metrics and progress only.</small>
      </details>
      <small id="checkpointInfo" role="status"></small>
    </fieldset></form>
    <div class="actions batch-check">
      <button id="batchTest">Test models</button>
      <button id="batchUsePassed" hidden>Use passing models</button>
    </div>
    <div id="batchChecks" role="status"></div>
    <p role="status" id="batchStatus"></p><progress id="batchBar" hidden></progress>
    <p id="batchFailure" class="error" role="alert"></p>
    <div id="batchResults"></div>
    <p id="batchHint" hidden>Previous runs are available in Batch history.</p>`,
      `<button id="batchDownload" hidden>Export results</button>
     <button id="batchPause" hidden>Pause after active runs</button>
     <button id="batchStop" hidden class="danger">Stop batch</button>
     <button id="batchResume" hidden>Resume pending</button>
     <button id="btnStartBatch" form="batchForm" class="primary">Start batch</button>`,
      'batch',
    ),
    true,
    'batchCard',
  );
  const dock = $('batchDock'),
    close = $('batchClose');
  const policy = $('judgePolicy'),
    archive = $('rememberHistory'),
    list = $('historyList');
  const stored = new Set();
  const updateDock = () => {
    dock.textContent = runner.controller
      ? `Batch · ${bar.value} / ${bar.max} · Open`
      : 'Batch results · Open';
  };
  function checkSnapshot() {
    if (
      !runner.configured ||
      config.locked ||
      originalDestination !== destination() ||
      flowKey !== JSON.stringify(app.flow)
    ) {
      fields.disabled = test.disabled = start.disabled = resume.disabled = true;
      info.textContent = 'The flow or connection changed. Close and reopen Batch to run again.';
    }
  }
  runner.showBatch = () => {
    if (app.busy || document.querySelector('dialog[open]')) return;
    if (!runner.controller) checkSnapshot();
    dock.hidden = true;
    if (!modal.open) modal.showModal();
  };
  modal.onclose = () => {
    if (modal.open) return;
    if (runner.controller) {
      updateDock();
      dock.hidden = false;
    } else {
      runner.showBatch = null;
      dock.hidden = true;
    }
  };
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
  keep.disabled = archive.disabled = !hash;
  try {
    archive.checked = !!hash && localStorage.getItem('edge_save_scores') === 'yes';
  } catch {
    /* optional */
  }
  function refreshHistory() {
    const selected = list.value;
    list.replaceChildren();
    const sorted = [...entries.values()].sort((a, b) => b.createdAt - a.createdAt);
    for (const b of sorted) {
      list.add(
        new Option(
          `${new Date(b.createdAt).toLocaleString()} · ${b.ids.join(', ')} × ${b.repeats}${stored.has(b.id) ? ' · Saved' : ''}${matches(b) ? '' : ' · Earlier version'}`,
          b.id,
        ),
      );
    }
    if (entries.has(selected)) list.value = selected;
    $('batchHistory').hidden = !entries.size;
  }
  function remember(batch) {
    stamp(batch);
    runner.batches.delete(batch.id);
    runner.batches.set(batch.id, batch);
    entries.set(batch.id, batch);
    refreshHistory();
    list.value = batch.id;
  }
  async function archiveBatch(batch) {
    if (!archive.checked || !hash || !matches(batch)) return;
    try {
      await saveHistory(batch, hash, group);
      if (!entries.has(batch.id)) return forgetHistory(batch.id);
      stored.add(batch.id);
      if (list.isConnected) refreshHistory();
    } catch {
      if (list.isConnected) info.textContent = 'Could not save history. Export a copy.';
    }
  }
  archive.onchange = () => {
    try {
      localStorage.setItem('edge_save_scores', archive.checked ? 'yes' : 'no');
    } catch {
      /* optional */
    }
    if (previous && archive.checked) archiveBatch(previous);
  };
  if (hash && group)
    historyEntries(group)
      .then((rows) => {
        if (!list.isConnected) return;
        for (const row of rows) {
          stored.add(row.id);
          if (!entries.has(row.id)) entries.set(row.id, row);
        }
        refreshHistory();
      })
      .catch(() => {
        if (list.isConnected && archive.checked) info.textContent = 'Device history unavailable.';
      });
  refreshHistory();
  $('historyOpen').onclick = async () => {
    if (runner.controller) return;
    try {
      const record = entries.get(list.value);
      const opened = record.runs
        ? record
        : await readHistory(record.id, record.hash, matches(record) ? flowKey : null, config.baseUrl);
      if (!list.isConnected || runner.controller) return;
      previous = opened;
      previous.flowId = flow.id;
      previous.hash = record.hash;
      $('batchOptions').open = !!previous.pending && matches(previous);
      populate(previous);
      report(previous);
      bar.hidden = true;
      checks.replaceChildren();
      filter.hidden = true;
      results.scrollIntoView({ block: 'nearest' });
    } catch {
      failure.textContent = 'Could not open this history entry.';
    }
  };
  $('historyDelete').onclick = async () => {
    const id = list.value;
    if (!id || runner.controller || !confirm('Delete this batch from history?')) return;
    try {
      if (stored.has(id)) await forgetHistory(id);
      if (saved?.id === id) {
        sessionStorage.removeItem(checkpointKey);
        saved = null;
        keep.checked = false;
      }
      stored.delete(id);
      runner.batches.delete(id);
      entries.delete(id);
      if (!list.isConnected) return;
      if (previous?.id === id) {
        previous = null;
        results.replaceChildren();
        failure.textContent = status.textContent = info.textContent = '';
        resume.hidden = bar.hidden = exportBtn.hidden = $('batchHint').hidden = true;
        exportBtn.onclick = null;
      }
      refreshHistory();
    } catch {
      failure.textContent = 'Could not delete this entry.';
    }
  };
  const explain = () => {
    info.textContent = storageError || (!hash ? 'Reload recovery needs HTTPS or localhost.' : '');
  };
  explain();
  keep.onchange = () => {
    try {
      if (!keep.checked) {
        sessionStorage.removeItem(checkpointKey);
        saved = null;
      } else if (previous && matches(previous)) {
        saveCheckpoint(previous, hash);
        saved = previous;
      }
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
  function populate(batch) {
    models.value = batch.ids.join('\n');
    models.setCustomValidity('');
    repeats.value = batch.repeats;
    concurrency.value = batch.concurrency;
    if (policy) policy.value = batch.judgePolicy || 'stop';
  }
  if (previous) populate(previous);
  else models.value = config.model;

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
      ? `${total.toLocaleString()} ${total === 1 ? 'run' : 'runs'}`
      : '';
    resume.hidden =
      !previous?.pending ||
      !matches(previous) ||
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
  function begin(max, testing) {
    runner.controller = new AbortController();
    if (!testing) window.addEventListener('beforeunload', preventExit);
    pausing = false;
    close.textContent = 'Minimize';
    close.setAttribute('aria-label', 'Minimize batch');
    $('btnModel').disabled =
      $('btnRun').disabled =
      $('historyOpen').disabled =
      $('historyDelete').disabled =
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
    close.textContent = 'Close';
    close.setAttribute('aria-label', 'Close batch');
    $('btnModel').disabled =
      $('btnRun').disabled =
      $('historyOpen').disabled =
      $('historyDelete').disabled =
      fields.disabled =
      test.disabled =
      start.hidden =
        false;
    pause.hidden = stop.hidden = true;
    runner.controller = null;
    updateDock();
    if (!modal.open) dock.hidden = false;
    checkSnapshot();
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
    if (!ids) return;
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
          const res = await new LLMClient({ ...config, model: id, timeoutMs: 60000 }).testModel(
            signal,
            config.testTokens,
          );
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
        updateDock();
      }
      status.textContent = `${signal.aborted || bar.value < bar.max ? 'Stopped' : 'Checked'} · ${passed.length} passed · ${bar.value} / ${ids.length} tested.`;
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
    if (batch.judgePolicy && (notice || runs.some((r) => r.usage?.judgeRequests)))
      status.textContent +=
        ' · ' + runs.reduce((sum, r) => sum + (Number(r.usage?.judgeRequests) || 0), 0) + ' judge calls';
    failure.textContent = batch.failure || '';
    if (fields.disabled) checkSnapshot();
    else if (!matches(batch))
      info.textContent = 'Earlier flow version · viewing results only. Start batch uses the current flow.';
    else if (batch.recovered) info.textContent = 'Earlier runs contain metrics only.';
    else if (!storageError && !fields.disabled) info.textContent = '';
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
    const stages = matches(batch) ? stageBreakdown(flow, evaluated) : [];
    if (stages.length && evaluated.total) {
      const panel = document.createElement('details');
      panel.id = 'stageResults';
      panel.open = true;
      panel.innerHTML = `<summary>Stage results</summary>
        <small>Passed / reached · A dash means the model never reached this stage.</small>
        <table><thead><tr><th>Stage</th>${stages[0].models.map((m) => `<th>${esc(m.model)}</th>`).join('')}</tr></thead>
        <tbody>${stages.map((s) => `<tr><td>${esc(s.title)}</td>${s.models.map((m) => `<td class="${!m.reached ? 'absent' : m.passed === m.reached ? 'clear' : 'missed'}">${m.reached ? m.passed + ' / ' + m.reached : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      results.append(panel);
    }

    const decisions = matches(batch) ? decisionSummary(flow, runs) : [];
    if (decisions.length) {
      const panel = document.createElement('details');
      panel.id = 'storyDecisions';
      panel.open = true;
      panel.innerHTML = `<summary>Story choices</summary>
      <small>Counts from completed runs with full records. Unrecognized means no choice word matched.</small>
      <table><thead><tr><th>Scene</th><th>Model</th><th>Choices</th></tr></thead>
      <tbody>${decisions
        .map((d) =>
          d.models
            .map(
              ({ model, counts }) =>
                `<tr><td>${esc(d.title)}</td><td>${esc(model)}</td><td>${Object.entries(counts)
                  .map(([choice, n]) => `${esc(choice)} × ${n}`)
                  .join(' · ')}</td></tr>`,
            )
            .join(''),
        )
        .join('')}</tbody></table>`;
      results.append(panel);
    }
    if (matches(batch) && flow.nodes[flow.startId]?.tags?.includes('open-conversation')) {
      compareReplies(results, flow, runs);
    }
    showReviews(results, runs);
    exportBtn.hidden = $('batchHint').hidden = false;
    exportBtn.onclick = () =>
      download(
        {
          summary,
          evaluated,
          ...(stages.length ? { stages } : {}),
          ...(decisions.length ? { decisions } : {}),
          ...(notice && matches(batch)
            ? {
                judgeSettings: flow.settings.judge || {},
                judgeNodes: Object.values(flow.nodes)
                  .filter((n) => n.judge)
                  .map((n) => ({ id: n.id, judge: n.judge })),
              }
            : {}),
          judgePolicy: batch.judgePolicy,
          restoredMetricsOnly: !!batch.recovered,
          runs,
          issues,
          skipped,
          pending: batch.pending,
          planned: total,
          models: batch.ids,
          repeats: batch.repeats,
        },
        flow.name + ' results',
      );
    estimate();
  }
  if (previous) report(previous);
  estimate();

  async function launch(continuing) {
    if (runner.controller || !$('batchForm').reportValidity()) return;
    const ids = validate();
    if (!ids || (continuing && (!previous || !matches(previous))) || !app.trusted(flow, ids)) return;
    const count = Number(repeats.value),
      total = count * ids.length;
    if (!Number.isSafeInteger(total)) {
      failure.textContent = 'Enter a smaller number of runs.';
      return;
    }
    const parallel = Number(concurrency.value);
    const batch = continuing
      ? previous
      : {
          ids,
          repeats: count,
          total,
          baseUrl: config.baseUrl,
          flowKey,
          flowId: flow.id,
          runs: [],
          issues: Object.create(null),
          blocked: new Set(),
        };
    stamp(batch);
    batch.judgePolicy = policy?.value || 'stop';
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
        saved = batch;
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
      await runBatch(flow, targets, {
        retryJudge: batch.judgePolicy === 'retry',
        signal,
        allowExpr: true,
        repeats: count,
        concurrency: parallel,
        interleave: true,
        stopScheduling: () => pausing || !!batch.failure || batch.blocked.size === ids.length,
        skipJob: (id, index) => done.has(jobId(id, index)) || batch.blocked.has(id),
        onRunComplete: (run) => {
          batch.runs.push(run);
          if (run.errorCode === 'connection' || (run.errorCode === 'judge' && batch.judgePolicy === 'stop'))
            batch.failure = run.error;
          else if (run.status === 'error') {
            batch.issues[run.model] = run.error;
            if (run.errorCode === 'model') batch.blocked.add(run.model);
          }
          if (completed(run)) bar.value++;
          updateDock();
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
      previous = batch;
      remember(batch);
      archiveBatch(batch);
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
