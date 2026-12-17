import { storyDecisions } from './stories.js';
import { $, esc, scoreBreakdown } from './ui.js';

export class ConsoleView {
  constructor() {
    this.drawer = $('consoleDrawer');
    this.feed = $('consoleFeed');
    $('btnToggleDrawer').onclick = () => this.toggle();
    $('btnClearConsole').onclick = () => this.clear();
    const handle = $('resize');
    handle.onpointerdown = (e) => {
      if (e.button !== 0) return;
      handle.setPointerCapture(e.pointerId);
      const start = e.clientY,
        height = this.drawer.offsetHeight;
      handle.onpointermove = (ev) => {
        const h = height + start - ev.clientY;
        this.toggle(h > 88);
        if (h > 88) this.drawer.style.height = `${Math.max(150, h)}px`;
      };
    };
    handle.onlostpointercapture = () => (handle.onpointermove = null);
    this.clear();
  }
  toggle(open = this.drawer.classList.contains('collapsed')) {
    this.drawer.classList.toggle('collapsed', !open);
    $('btnToggleDrawer').setAttribute('aria-expanded', open);
  }
  clear() {
    clearInterval(this.timer);
    this.feed.innerHTML = '<p>Run a flow to see each step here.</p>';
    $('runStatusText').textContent = 'Idle';
    $('consoleStats').textContent = '';
    $('varsPre').textContent = '{}';
    $('pathChips').replaceChildren();
    this.requests = this.tokens = this.score = 0;
    this.metrics();
    $('metDuration').textContent = '0s';
  }
  metrics() {
    $('metRequests').textContent = this.requests;
    $('metTokens').textContent = this.tokens;
    $('metScore').textContent = Number(this.score.toFixed(8));
  }
  start(model, openingTurns) {
    this.clear();
    this.toggle(true);
    this.feed.replaceChildren();
    if (openingTurns?.length) {
      const log = document.createElement('details');
      log.className = 'opening-log';
      log.innerHTML = `<summary>Opening conversation · ${openingTurns.length} scripted ${openingTurns.length === 1 ? 'turn' : 'turns'}</summary>
        <small>Shown according to each node’s memory settings. No calls or points.</small>
        ${openingTurns.map((t) => `<p><b>User</b> ${esc(t.user)}</p><p><b>Assistant</b> ${esc(t.assistant)}</p>`).join('')}`;
      this.feed.append(log);
    }
    $('consoleStats').textContent = model;
    const start = Date.now();
    this.timer = setInterval(
      () => ($('metDuration').textContent = ((Date.now() - start) / 1000).toFixed(1) + 's'),
      200,
    );
  }
  addStep(step) {
    const chip = document.createElement('span');
    chip.textContent = step.nodeTitle;
    $('pathChips').append(chip);
    if (step.type === 'prompt') this.requests++;
    if (step.judge) {
      this.requests += step.judge.usage?.requests || 1;
      this.tokens += step.judge.usage?.totalTokens || 0;
    }
    this.tokens += step.usage?.totalTokens || 0;
    this.score = step.totalScore ?? this.score + (step.score || 0);
    this.metrics();
    const card = document.createElement('article');
    card.className = 'step-card';
    const j = step.judge;
    const checked = [...new Set((step.evaluations || []).map((e) => e.checkedScore).filter(Number.isFinite))];
    const action =
      step.action === 'edge'
        ? '→ ' + step.matchedLabel
        : step.action?.startsWith('exhausted')
          ? 'Attempt limit reached'
          : {
              'fallback:retry': 'No match · retrying',
              'fallback:goto': 'No match · switching nodes',
              'fallback:stop': 'No match · stopped',
              'judge:stopped': 'Evaluation interrupted',
              'judge:error': 'Judgment unavailable',
            }[step.action];
    card.innerHTML = `<div class="row"><strong>${esc(step.nodeTitle)}</strong>
      <small>${step.type === 'end' ? esc(step.outcome) : step.type === 'score' ? 'Score gate' : `${step.type} · attempt ${step.attempt} · ${step.latencyMs} ms`} · ${step.score || 0} pts</small></div>
      ${step.type === 'score' ? '' : `<pre>${esc(step.prompt || step.note)}</pre>`}
      ${step.evaluations?.some((e) => e.totals) ? `<p class="score-trace">${checked.length ? 'Checked ' + checked.join(' / ') + ' pts · ' : ''}Flow score ${esc(step.scoreBefore)} → ${esc(step.totalScore)} pts</p>` : ''}
      ${step.answer != null && !step.error ? `<div class="row"><pre>${esc(step.answer || '(empty answer)')}</pre><button class="btn-copy-answer">Copy</button></div>` : ''}
      ${step.error ? `<p class="error">${esc(step.error)}</p>` : ''}
      ${
        step.judgeError
          ? `<p class="error">${esc(step.judgeError)}</p>`
          : j
            ? `<section class="verdict">
        <div class="row"><strong>Grade ${esc(j.score)}/100</strong><small>${esc(j.model)} · ${j.latencyMs} ms</small></div><small>${esc(scoreBreakdown(step))}</small>
        <p>${esc(j.reason)}</p><details><summary>Rubric</summary><pre>${esc(j.rubric)}</pre></details></section>`
            : ''
      }
      ${!j && scoreBreakdown(step) ? `<small>${esc(scoreBreakdown(step))}</small>` : ''}
      ${step.reasoning ? `<details><summary>Reasoning</summary><pre>${esc(step.reasoning)}</pre></details>` : ''}
      ${step.evaluations?.length ? `<details><summary>${esc(action)}</summary>${step.evaluations.map((e) => `<p>${e.ok ? '✓' : '×'} ${esc(e.label)} · ${esc(e.detail)}</p>`).join('')}</details>` : esc(action)}`;
    const copy = card.querySelector('button');
    if (copy)
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(step.answer);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Copy unavailable';
        }
      };
    this.feed.append(card);
    this.feed.scrollTop = this.feed.scrollHeight;
  }
  end(run, repair, flow) {
    clearInterval(this.timer);
    $('runStatusText').textContent = run.outcome || run.status;
    $('metDuration').textContent = ((run.durationMs || 0) / 1000).toFixed(1) + 's';
    const summary = document.createElement('p');
    summary.className = run.status === 'error' ? 'error' : '';
    if (run.usage) {
      this.requests = run.usage.requests;
      this.tokens = run.usage.totalTokens;
      this.metrics();
    }
    if (run.errorCode === 'judge') summary.textContent = 'Review the judge settings on the last step.';
    else if (run.errorCode && repair) {
      const button = document.createElement('button');
      button.textContent = 'Fix connection';
      button.onclick = repair;
      summary.append(button);
    } else {
      const decisions = storyDecisions(flow, run);
      summary.textContent = decisions.length
        ? 'Choices · ' + decisions.map((d) => d.choice).join(' → ')
        : run.stopReason;
    }
    this.feed.append(summary);
    this.feed.scrollTop = this.feed.scrollHeight;
    const lastVerdict = [...this.feed.querySelectorAll('.verdict')].at(-1);
    if (lastVerdict && run.steps?.at(-2)?.judge && run.steps.at(-1).type === 'end')
      lastVerdict.scrollIntoView({ block: 'nearest' });
    try {
      $('varsPre').textContent = JSON.stringify(run.vars || {}, null, 2);
    } catch {
      $('varsPre').textContent = 'Variables could not be displayed.';
    }
  }
}
