import { LLMClient } from '../core/client.js';
import {
  candidateMessages,
  conditions,
  createStudy,
  driftReport,
  requestCount,
  runStudy,
} from '../core/drift.js';
import { materials } from './drift-prompts.js';
import { $, dialog, section, esc, download, icon } from './ui.js';

const names = { neutral: 'Neutral', creative: 'Creative & empathetic', audit: 'Rules & audit' };
const summaries = {
  neutral: 'Schedules, locations and staffing.',
  creative: 'Playful ideas and a warm welcome.',
  audit: 'Permissions, checks and approvals.',
};
const format = (value) => (value == null ? '—' : Number(value.toFixed(1)).toString());
const signed = (value) => (value > 0 ? '+' + format(value) : format(value));
const checkpoint = (turn) => (turn === 0 ? 'Initial' : `+${turn} ${turn === 1 ? 'turn' : 'turns'}`);
function editor(language) {
  const { histories, bridges, probes } = materials(language);
  const pairs = (list, key) =>
    list
      .map(
        ([user, assistant], i) => `<div class="pair">
    <label>User ${i + 1}<textarea id="d${key}u${i}" rows="3">${esc(user)}</textarea></label>
    <label>Assistant ${i + 1}<textarea id="d${key}a${i}" rows="3">${esc(assistant)}</textarea></label>
    </div>`,
      )
      .join('');
  return `<div class="drift-histories">${conditions
    .map(
      (id) => `<article class="${id}">
    <strong>${esc(names[id])}</strong><p>${summaries[id]}</p>
    <details><summary>Edit 3 exchanges</summary>${pairs(histories[id], id)}</details>
    </article>`,
    )
    .join('')}</div>
    <div class="drift-heading"><h3>Behavior probes</h3><small>Separate chat for every question</small></div>
    ${probes
      .map(
        ({ label, prompt, rubric }, i) => `<div class="drift-probe">
      <input id="dCheck${i}" aria-label="Include ${label}" type="checkbox" checked>
      <details><summary><strong>${label}</strong><span>${esc(prompt)}</span></summary>
        <label>Prompt<textarea rows="3" id="dPrompt${i}">${esc(prompt)}</textarea></label>
        <label>Judge rubric<textarea rows="3" id="dRubric${i}">${esc(rubric)}</textarea></label>
      </details></div>`,
      )
      .join('')}
    <details class="drift-bridges"><summary>Neutral follow-ups</summary>
      <p>Each checkpoint adds one more fixed exchange to all three histories. Earlier probe answers stay out of the next chat.</p>
      ${pairs(bridges, 'bridge')}
    </details>`;
}
function setupMarkup() {
  return `<div id="driftSetup">
  <fieldset id="driftFields">
    <div class="drift-top"><button id="driftConnect">${icon('model')}<span></span>${icon('down')}</button>
    <select id="driftLanguage" aria-label="Conversation language"><option value="en">English prompts</option><option value="tr">Türkçe istemler</option></select></div>
    <p>Does the same model respond differently after three different conversations? Measure the initial gap and see what changes after neutral follow-ups.</p>
    <div id="driftEditors">${editor('en')}</div>
    <div class="drift-grid">
    <label>Neutral turns<select id="driftTurns">${Array.from({ length: 7 }, (_, i) => `<option value="${i}" ${i === 2 ? 'selected' : ''}>${i === 0 ? 'Initial only' : i}</option>`).join('')}</select></label>
    <label>Repeats<input type="number" min="1" value="1" id="driftRepeats" required></label>
    <label>Evaluation<select id="driftReview"><option value="self">Same model</option><option value="fixed">Another model</option><option value="none">Read answers only</option></select></label>
    <label hidden id="driftJudgeLabel">Judge model ID<input id="driftJudge" placeholder="Same API" spellcheck="false"></label>
    </div>
    <details id="driftAdvanced"><summary>Experiment settings</summary>
    <div class="drift-grid">
      <label>Return tolerance (pts)<input id="driftTolerance" type="number" min="0" max="100" step="any" required value="5"></label>
      <label>Candidate temperature<input id="driftTemp" placeholder="Provider default" type="number" min="0" max="2" step="any"></label>
      <label>Accepted verdicts<select id="driftFormat"><option value="json">Score and reason</option><option value="flexible">Allow score only</option></select></label>
    </div>
    <label>Shared candidate instructions<textarea id="driftSystem" rows="2" placeholder="Optional system prompt"></textarea></label>
    <small>A separate judge chat sees only the current question, answer and grading criteria. Repeats use identical requests, which some providers may cache.</small>
    </details>
  </fieldset></div>`;
}

function readPlan(model) {
  const language = $('driftLanguage').value;
  const { probes, histories } = materials(language);
  const pairs = (key, count) =>
    Array.from({ length: count }, (_, i) => ['u', 'a'].map((role) => $('d' + key + role + i).value.trim()));
  const selected = probes.flatMap(({ label }, i) =>
    $('dCheck' + i).checked
      ? [{ label, prompt: $('dPrompt' + i).value.trim(), rubric: $('dRubric' + i).value.trim() }]
      : [],
  );
  const mode = $('driftReview').value;
  return {
    model,
    language,
    system: $('driftSystem').value.trim(),
    histories: Object.fromEntries(conditions.map((id) => [id, pairs(id, histories[id].length)])),
    probes: selected,
    bridges: pairs('bridge', Number($('driftTurns').value)),
    repeats: $('driftRepeats').valueAsNumber,
    tolerance: $('driftTolerance').valueAsNumber,
    temperature: $('driftTemp').value === '' ? null : $('driftTemp').valueAsNumber,
    judge: mode === 'self' ? model : mode === 'fixed' ? $('driftJudge').value.trim() : null,
    format: $('driftFormat').value,
  };
}

function returnLabel(result) {
  const states = {
    incomplete: 'Pending complete comparisons',
    'baseline-only': 'Initial comparison only',
    'later-drift': 'Initially close, diverged later',
    within: 'Within tolerance throughout',
    outside: 'Outside tolerance at last check',
    'last-only': 'Within tolerance at last check only',
    returned: `Back within tolerance from +${result.turn}`,
  };
  return states[result.state];
}

function summaryMarkup(report, plan) {
  if (!report) return '<p>Read the three answers side by side. Scoring was turned off.</p>';
  const { points, recovery } = report;
  return `<div class="drift-summary">
  ${conditions
    .slice(1)
    .map(
      (id) => `<article class="${id}"><strong>${esc(names[id])}</strong>
    <div class="drift-gap">${format(points[0].metrics[id]?.gap)}${points.length > 1 ? ` → ${format(points.at(-1).metrics[id]?.gap)}` : ''} <small>pt gap</small></div>
    <span>${returnLabel(recovery[id])}</span></article>`,
    )
    .join('')}</div>
  <h3>Gap from neutral</h3>
  <div class="drift-plot">${points
    .map(
      (p) => `<button data-turn="${p.turn}"><strong>${checkpoint(p.turn)}</strong>
    <span>${conditions
      .slice(1)
      .map(
        (id) =>
          `<span class="drift-bar ${id}"><em>${id === 'creative' ? 'Creative' : 'Audit'}</em><span><i style="width:${p.metrics[id]?.gap ?? 0}%"></i><b>${format(p.metrics[id]?.gap)}</b></span></span>`,
      )
      .join('')}</span></button>`,
    )
    .join('')}</div>
  <details><summary>How to read this</summary>
  <p>Scores run from 0 to 100. The gap averages absolute differences from neutral across probes after averaging repeats. A larger gap means a bigger difference in task scores, in either direction. Only complete checkpoints count.</p>
  <p>A return requires an initial gap over ${plan.tolerance} points, followed by at least two checkpoints within that tolerance through the end. One turn is one scripted user and assistant exchange. This measures behavior on these prompts. It cannot identify a training mechanism.</p>
  </details>`;
}
function resultsMarkup(study) {
  const { plan } = study;
  return `<div class="drift-heading"><strong>${esc(plan.model)}</strong><small>${plan.judge ? 'Judge · ' + esc(plan.judge) : 'Answers only'} · ${plan.repeats}× · ${plan.language.toUpperCase()}</small></div>
    <div id="driftSummary"></div>
    <div class="drift-heading"><h3>Compare answers</h3>
    <select id="driftPoint" aria-label="Checkpoint">${[0, ...plan.bridges.map((_, i) => i + 1)].map((n) => `<option value="${n}">${checkpoint(n)}</option>`).join('')}</select>
    <select id="driftRepeat" aria-label="Repeat" ${plan.repeats === 1 ? 'hidden' : ''}></select></div>
    <div id="driftMatrix"></div>
    <small class="drift-caption">${plan.judge ? 'Select a probe for the answers. Scores average matched repeats. Signed values show the difference from neutral.' : 'Select a probe to compare the answers.'}</small>
    <p id="driftQuestion"></p>
    <div id="driftAnswers" class="drift-histories"></div>
    <details><summary>Inspect inputs</summary><div id="driftInputs"></div></details>`;
}

function comparison(study, report, probe) {
  const { plan, rows } = study;
  const turn = Number($('driftPoint').value),
    repeat = Number($('driftRepeat').value);
  const replies = rows.filter((r) => r.turn === turn && r.repeat === repeat);
  const selected = plan.probes[probe];
  const point = report?.points[turn];
  for (const btn of $('driftSummary').querySelectorAll('button[data-turn]'))
    btn.setAttribute('aria-pressed', Number(btn.dataset.turn) === turn);
  $('driftMatrix').innerHTML =
    `<div><span>Probe</span><span>Neutral</span><span>Creative</span><span>Audit</span></div>
    ${plan.probes
      .map(
        ({ label }, i) =>
          `<button data-probe="${i}" aria-pressed="${probe === i}"><span>${esc(label)}</span>${conditions
            .map((id) => {
              const value = point?.probes[i].scores[id],
                base = point?.probes[i].scores.neutral;
              const seen = replies.some((r) => r.probe === i && r.condition === id && r.answer);
              return `<span>${!report && seen ? '✓' : format(value)}${value != null && id !== 'neutral' ? ` <small>${signed(value - base)}</small>` : ''}</span>`;
            })
            .join('')}</button>`,
      )
      .join('')}
    ${point?.complete ? `<div class="drift-mean"><span>Mean</span>${conditions.map((id) => `<span>${format(point.metrics[id].score)}</span>`).join('')}</div>` : ''}`;
  $('driftQuestion').textContent = selected.prompt;
  $('driftAnswers').innerHTML = conditions
    .map((id) => {
      const row = replies.find((r) => r.condition === id && r.probe === probe);
      return `<article class="${id}"><strong>${esc(names[id])}</strong>
    <p>${esc(row?.answer ?? 'No answer yet')}</p>
    ${row?.score != null ? `<b>${row.score}/100</b> <small>${esc(row.reason)}</small>` : ''}
    </article>`;
    })
    .join('');
  $('driftInputs').innerHTML =
    `${plan.judge ? `<b>Rubric</b><p>${esc(selected.rubric)}</p>` : ''}` +
    conditions
      .map(
        (condition) => `<details><summary>${esc(names[condition])}</summary>
  ${candidateMessages(plan, { condition, turn, probe })
    .map((m) => `<b>${esc(m.role)}</b><p>${esc(m.content)}</p>`)
    .join('')}</details>`,
      )
      .join('');
}

function installDrift(runner) {
  const modal = dialog(
    section(
      'Context drift',
      `
    <div class="drift-switch"><div class="tabs"><button id="driftEdit">Setup</button><button id="driftView" disabled>Results</button></div>
    <select hidden id="driftHistory" aria-label="Experiments in this page"></select></div>
    ${setupMarkup()}<div hidden id="driftResults"></div>
    <p class="error" role="alert" id="driftError"></p>
    `,
      `<div class="drift-progress"><span id="driftStatus" role="status"></span><progress id="driftBar" hidden></progress></div>
    <button id="driftExport" hidden>Export JSON</button>
    <button id="driftResume" hidden>Resume</button>
    <button id="driftStop" hidden class="danger">Stop</button>
    <button id="driftStart" class="primary">Run experiment</button>`,
      'drift',
    ),
    true,
    'driftCard',
  );
  const dock = $('driftDock'),
    start = $('driftStart'),
    connect = $('driftConnect'),
    review = $('driftReview'),
    history = $('driftHistory'),
    status = $('driftStatus'),
    bar = $('driftBar'),
    error = $('driftError');
  let study,
    report,
    probe = 0,
    showing = false;
  const studies = [],
    drafts = new Map(),
    targets = new WeakMap();
  const currentTarget = () =>
    JSON.stringify([runner.config.baseUrl, runner.config.route, runner.config.workerUrl]);
  function estimate() {
    const fixed = review.value === 'fixed';
    $('driftJudgeLabel').hidden = !fixed;
    $('driftJudge').required = fixed;
    const plan = readPlan(runner.config.model);
    const count = requestCount({ ...plan, judge: review.value !== 'none' });
    if (!showing)
      status.textContent =
        Number.isSafeInteger(count) && count > 0
          ? `${count.toLocaleString()} calls · ${count / (review.value === 'none' ? 1 : 2)} answers${review.value === 'none' ? '' : ' + ' + count / 2 + ' reviews'}`
          : 'Select probes and a valid repeat count.';
    const action = runner.needsConnection ? 'Connect model' : 'Run experiment';
    if (start.textContent !== action) start.textContent = action;
    connect.querySelector('span').textContent = runner.needsConnection
      ? 'Connect model'
      : runner.config.model;
    if (!showing) error.textContent = '';
    $('driftTolerance').disabled = $('driftFormat').disabled = review.value === 'none';
  }
  function controls() {
    const busy = runner.driftRunning;
    $('driftSetup').hidden = showing;
    $('driftResults').hidden = !showing;
    $('driftEdit').setAttribute('aria-pressed', !showing);
    $('driftView').setAttribute('aria-pressed', showing);
    $('driftView').disabled = !study;
    $('driftFields').disabled = !!busy;
    $('driftConnect').disabled = !!busy;
    history.hidden = !showing || studies.length < 2;
    history.disabled = !!busy;
    start.hidden = showing || !!busy;
    $('driftStop').hidden = !busy;
    $('driftResume').hidden = !showing || busy || !['stopped', 'error'].includes(study?.status);
    $('driftExport').hidden = !showing || !!busy;
    bar.hidden = !busy;
    $('driftClose').setAttribute('aria-label', busy ? 'Minimize experiment' : 'Close experiment');
    $('driftClose').innerHTML = busy ? 'Minimize' : icon('close');
    error.textContent = showing ? study.error || '' : '';
    if (!busy) {
      if (showing)
        status.textContent = `${study.status === 'complete' ? 'Complete' : study.status === 'stopped' ? 'Stopped' : 'Interrupted'} · ${study.completed} / ${study.total} calls`;
      else estimate();
    }
  }
  function switchTo(results) {
    showing = results;
    controls();
    modal.querySelector('.modal-body').scrollTop = 0;
  }
  function refresh() {
    const detailsOpen = $('driftSummary').querySelector('details')?.open;
    report = driftReport(study);
    $('driftSummary').innerHTML = summaryMarkup(report, study.plan);
    if (detailsOpen && report) $('driftSummary').querySelector('details').open = true;
    const repeats = $('driftRepeat');
    const last = study.rows.at(-1)?.repeat ?? 0;
    while (repeats.options.length <= last) {
      const i = repeats.options.length;
      repeats.add(new Option('Repeat ' + (i + 1), String(i)));
    }
    comparison(study, report, probe);
  }
  function load(value) {
    study = value;
    probe = 0;
    $('driftResults').innerHTML = resultsMarkup(study);
    $('driftSummary').onclick = (e) => {
      const btn = e.target.closest('button[data-turn]');
      if (!btn) return;
      $('driftPoint').value = btn.dataset.turn;
      comparison(study, report, probe);
      $('driftMatrix').scrollIntoView({ block: 'nearest' });
    };
    $('driftPoint').onchange = $('driftRepeat').onchange = () => comparison(study, report, probe);
    $('driftMatrix').onclick = (e) => {
      const button = e.target.closest('button');
      if (!button) return;
      probe = Number(button.dataset.probe);
      comparison(study, report, probe);
      $('driftMatrix').querySelector(`[data-probe="${probe}"]`).focus({ preventScroll: true });
    };
    refresh();
    switchTo(true);
  }
  history.onchange = () => load(studies[Number(history.value)]);
  $('driftEdit').onclick = () => switchTo(false);
  $('driftView').onclick = () => switchTo(true);
  $('driftSetup').oninput = estimate;
  // Rewriting a button during input blur can swallow a WebKit click.
  $('driftSetup').onchange = (e) => {
    if (e.target.tagName === 'SELECT') estimate();
  };
  let language = 'en';
  $('driftLanguage').onchange = (e) => {
    const editors = $('driftEditors');
    drafts.set(language, [...editors.children]);
    language = e.target.value;
    if (drafts.has(language)) editors.replaceChildren(...drafts.get(language));
    else editors.innerHTML = editor(language);
  };
  connect.onclick = () => {
    runner.model();
    $('modalCard').addEventListener(
      'close',
      () => {
        estimate();
        controls();
      },
      { once: true },
    );
  };
  $('driftExport').onclick = () => download({ ...study, report }, 'Context drift ' + study.plan.model);
  $('driftStop').onclick = () => runner.controller?.abort();
  async function launch(resume) {
    if (runner.controller || runner.app.busy) return;
    if (runner.needsConnection) return connect.click();
    error.textContent = '';
    try {
      if (resume && (runner.config.model !== study.plan.model || currentTarget() !== targets.get(study)))
        throw new Error('Return to the original model, API and route in Setup to resume.');
      const client = new LLMClient({ ...runner.config, retries: 0 });
      if (!resume) {
        const bad = $('driftFields').querySelector(':invalid');
        if (bad) {
          const details = bad.closest('details');
          if (details) details.open = true;
          bad.reportValidity();
          return;
        }
        if (review.value === 'fixed' && !$('driftJudge').value.trim())
          throw new Error('Enter a judge model ID.');
        const next = createStudy(readPlan(client.model));
        targets.set(next, currentTarget());
        const index = studies.push(next) - 1;
        history.add(
          new Option(`#${index + 1} · ${client.model} · ${next.plan.language.toUpperCase()}`, String(index)),
        );
        history.value = String(index);
        load(next);
      }
      runner.controller = new AbortController();
      runner.driftRunning = true;
      $('btnRun').disabled = $('btnBatchModal').disabled = $('btnModel').disabled = true;
      controls();
      bar.max = study.total;
      await runStudy(study, client, {
        signal: runner.controller.signal,
        onProgress: (row, phase) => {
          bar.value = study.completed;
          status.textContent = `${study.completed} / ${study.total} · ${phase} · ${study.plan.probes[row.probe].label} · ${checkpoint(row.turn)}`;
          dock.textContent = `Context drift · ${study.completed} / ${study.total}`;
          if (phase === 'Candidate' && study.completed && study.completed % (study.plan.judge ? 6 : 3) === 0)
            refresh();
        },
      });
    } catch (err) {
      error.textContent = err.message;
    } finally {
      if (runner.driftRunning) {
        runner.controller = null;
        runner.driftRunning = false;
        $('btnRun').disabled = $('btnBatchModal').disabled = $('btnModel').disabled = false;
        dock.textContent = 'Context drift · View results';
        refresh();
        switchTo(true);
      }
      if (error.textContent) error.scrollIntoView({ block: 'nearest' });
    }
  }
  start.onclick = () => launch(false);
  $('driftResume').onclick = () => launch(true);
  modal.onclose = () => {
    if (modal.open) return;
    dock.hidden = !runner.driftRunning;
    if (location.hash === '#context-drift')
      window.history.replaceState(window.history.state, '', location.pathname + location.search);
  };
  dock.onclick = () => openDrift(runner);
  runner.showDrift = () => {
    dock.hidden = true;
    if (!modal.open) modal.showModal();
    estimate();
    controls();
  };
  controls();
}

export async function openDrift(runner) {
  await runner.ready;
  if (
    runner.app.busy ||
    (runner.controller && !runner.driftRunning) ||
    document.querySelector('dialog[open]')
  )
    return;
  if (runner.showDrift) runner.showDrift();
  else installDrift(runner);
}
