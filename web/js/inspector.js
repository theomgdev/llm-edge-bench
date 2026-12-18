import { CONDITION_TYPES, NUMERIC_OPS, NUMERIC_WHICH, describeCondition } from '../core/matchers.js';
import { createFlow, nodeLabel, validateFlow } from '../core/engine.js';
import { checkCondition } from '../core/validation.js';
import { scoreRuleError } from '../core/score.js';
import { isOtherwise, orderedBranches, branchLabel, branchPlan } from '../core/routing.js';
import { judgeModel, judgePoints, usesJudge, judgeNotice, usesApproval } from '../core/judge.js';
import { executeCode } from '../core/code.js';
import { $, icon, glyph, esc, dialog, section } from './ui.js';

const memory = { conversation: 'Full conversation', window: 'Sliding window', isolated: 'Isolated' };
const retries = { keep: 'Keep attempts', drop: 'Drop attempts', summary: 'Summary only' };
const choices = (list) => Object.fromEntries(list.map((t) => [t.id, t.label]));
const pair = (a, b) => `<div class="pair">${a}${b}</div>`;
const label = (id, name, html) => `<div class="field"><label for="${id}">${name}</label>${html}</div>`;
const text = (id, name, v, placeholder = '') =>
  label(id, name, `<input id="${id}" value="${esc(v)}" placeholder="${esc(placeholder)}">`);
const num = (id, name, v, opts = '') =>
  label(id, name, `<input type="number" id="${id}" value="${esc(v)}" ${opts}>`);
const area = (id, name, v, rows = 3) =>
  label(id, name, `<textarea id="${id}" rows="${rows}">${esc(v)}</textarea>`);
const select = (id, name, v, opts) =>
  label(
    id,
    name,
    `<select id="${id}">${Object.entries(opts)
      .map(
        ([key, title]) =>
          `<option value="${esc(key)}" ${key === String(v ?? '') ? 'selected' : ''}>${esc(title)}</option>`,
      )
      .join('')}</select>`,
  );
const check = (id, name, v) =>
  `<label class="check"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}>${name}</label>`;
const hint = (msg) => `<small>${esc(msg)}</small>`;
const score = (id, n) =>
  num(
    id,
    n.type === 'end' ? 'Outcome points' : id === 'nodeScore' ? 'Node points' : 'Branch points',
    n.score ?? 0,
    'step="any" required',
  );
const pos = 'min="1" required';
const read = (el) =>
  el.type === 'checkbox'
    ? el.checked
    : el.type === 'number'
      ? el.value === ''
        ? null
        : Number(el.value)
      : el.value;

function modelOptions(app, id = 'judgeChoices') {
  const { catalog, config } = app.runner;
  const ids = catalog?.baseUrl === config.baseUrl.replace(/\/+$/, '') ? catalog.models : [];
  return `<datalist id="${id}">${[...new Set([config.model, ...ids])].map((id) => `<option value="${esc(id)}"></option>`).join('')}</datalist>`;
}

function modelField(id, value, placeholder) {
  return label(
    id,
    'Judge model ID',
    `<input id="${id}" list="${id === 'setJudgeModel' ? 'flowJudgeChoices' : 'judgeChoices'}" value="${esc(value)}" placeholder="${esc(placeholder)}">`,
  );
}

// Edit a private draft so closing the dialog leaves the live flow untouched.
function openingEditor(turns) {
  const panel = $('openingEditor'),
    list = $('openingPairs');
  function draw(focus) {
    $('openingCount').textContent = turns.length
      ? ` · ${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`
      : '';
    list.innerHTML = turns
      .map(
        ({ user, assistant }, i) => `<fieldset class="opening-pair">
     <legend>Turn ${i + 1}</legend>
     ${area('openingUser' + i, 'User', user, 2)}
     ${area('openingAssistant' + i, 'Assistant', assistant, 2)}
     <div class="opening-actions">
     ${i ? `<button data-earlier="${i}" aria-label="Move turn ${i + 1} up">↑ Move up</button>` : ''}
     <button data-remove="${i}" aria-label="Remove turn ${i + 1}">Remove</button>
     </div></fieldset>`,
      )
      .join('');
    turns.forEach((turn, i) => {
      for (const role of ['User', 'Assistant']) {
        const field = $('opening' + role + i);
        field.oninput = () => {
          turn[role.toLowerCase()] = field.value;
          field.setCustomValidity('');
        };
      }
    });
    if (focus != null) ($('openingUser' + focus) || $('addOpening')).focus();
  }
  list.onclick = (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.remove != null) {
      const i = Number(button.dataset.remove);
      turns.splice(i, 1);
      draw(Math.min(i, turns.length - 1));
    } else {
      const i = Number(button.dataset.earlier);
      turns.splice(i - 1, 0, turns.splice(i, 1)[0]);
      draw(i - 1);
    }
  };
  $('addOpening').onclick = () => {
    turns.push({ user: '', assistant: '' });
    draw(turns.length - 1);
  };
  draw();
  return () => {
    for (const field of list.querySelectorAll('textarea')) {
      if (field.value.trim()) continue;
      panel.open = true;
      field.setCustomValidity('Complete both messages or remove this turn.');
      field.reportValidity();
      return false;
    }
    return true;
  };
}
export function settings(app, reset = false) {
  const s = reset ? createFlow().settings : structuredClone(app.flow.settings);
  const tc = s.trialCounter || {},
    cb = s.cacheBuster || {},
    norm = s.normalize || {};
  const modal = dialog(
    section(
      'Flow settings',
      `
    ${area('description', 'Description', app.flow.description, 2)}
    ${area('setSysPrompt', 'System prompt', s.systemPrompt)}
    <details id="openingEditor">
      <summary>Opening conversation<span id="openingCount"></span></summary>
      <small>Scripted exchanges before the first prompt. They add context without extra calls or points. A reset clears them.</small>
      <p id="openingPolicy"></p>
      <div id="openingPairs"></div>
      <button id="addOpening">+ Add turn</button>
    </details>
    <details id="flowJudge"><summary>LLM judge defaults</summary>
      <p>Apply to all judged nodes. Leave the ID empty to let each candidate review its own answer in a fresh chat.</p>
      ${modelField('setJudgeModel', s.judge?.model, 'Same as candidate')}${modelOptions(app, 'flowJudgeChoices')}
      ${area('setJudgeSystem', 'Judge system prompt', s.judge?.systemPrompt, 3)}
      ${num('setJudgeTemp', 'Judge temperature', s.judge?.temperature, 'min="0" max="2" step="any" placeholder="Provider default"')}
      ${select('judgeFormat', 'Accepted verdicts', s.judge?.format || 'json', { json: 'JSON with score and reason', flexible: 'JSON or score out of 100' })}
      ${hint('Uses the current API. Use a fixed judge for consistent batch comparisons.')}
    </details>
    <h3>Execution limits</h3>
    ${pair(num('setMaxSteps', 'Max steps', s.maxSteps, pos), num('setMaxMs', 'Time limit (ms)', s.maxMs, pos + ' max="2147483647"'))}
    ${pair(num('setDefaultAttempts', 'Attempts per prompt', s.defaultMaxAttempts, pos), num('setTemp', 'Temperature', s.params?.temperature, 'min="0" max="2" step="any"'))}
    <h3>Context</h3>
    ${pair(select('setMemory', 'Memory', s.memory, memory), num('setTurns', 'History turns', s.historyTurns, pos))}
    ${select('setRetryMemory', 'Failed attempts', s.retryMemory, retries)}
    ${text('retryNote', 'Retry summary', s.retryMemoryNote)}
    ${check('setTrialEnabled', 'Show attempt counter', tc.enabled)}
    <div id="trialDetails">
      ${text('setTrialTemplate', 'Counter text', tc.template)}
      ${select('setTrialPos', 'Position', tc.position, { prefix: 'Before prompt', suffix: 'After prompt', system: 'System message' })}
      ${check('skipFirst', 'Skip first attempt', tc.skipFirst !== false)}
    </div>
    ${check('setCacheBuster', 'Vary requests on retry', cb.enabled)}
    ${select('cacheMode', 'Cache buster', cb.mode, { user: 'User parameter', system: 'System message', seed: 'Random seed', off: 'Off' })}
    <h3>Answer normalization</h3>
    ${check('normThinking', 'Strip thinking tags', norm.thinking !== false)}
    ${check('normLower', 'Lowercase answers before expressions', norm.lower)}
    ${check('normMarkdown', 'Remove Markdown', norm.markdown)}
    ${check('normTrim', 'Trim outer whitespace', norm.trim !== false)}
    ${check('normWhitespace', 'Collapse whitespace', norm.whitespace !== false)}
    ${check('normPunctuation', 'Remove punctuation', norm.punctuation)}
  `,
      `<button id="btnResetSettingsDefaults">Restore defaults</button><button id="btnSaveFlowSettings" class="primary">Save settings</button>`,
    ),
  );
  const turns = s.openingTurns ?? [];
  const validOpening = openingEditor(turns);
  function visibility() {
    $('openingPolicy').textContent =
      {
        isolated: 'Isolated prompts skip the opening. Choose Full conversation under Context to use it.',
        window: 'The sliding window keeps only the most recent turns, including this opening.',
      }[$('setMemory').value] || '';
    $('openingPolicy').hidden = !$('openingPolicy').textContent;
    $('setTurns').disabled = $('setMemory').value !== 'window';
    $('retryNote').closest('.field').hidden = $('setRetryMemory').value !== 'summary';
    $('trialDetails').hidden = !$('setTrialEnabled').checked;
    $('cacheMode').disabled = !$('setCacheBuster').checked;
  }
  for (const id of ['setMemory', 'setRetryMemory', 'setTrialEnabled', 'setCacheBuster'])
    $(id).onchange = visibility;
  visibility();
  $('btnResetSettingsDefaults').onclick = () => {
    const description = $('description').value;
    settings(app, true);
    $('description').value = description;
  };
  $('btnSaveFlowSettings').onclick = () => {
    if (!validOpening()) return;
    if (!$('setJudgeTemp').validity.valid) $('flowJudge').open = true;
    if ([...modal.querySelectorAll('input')].some((el) => !el.reportValidity())) return;
    const get = (id) => read($(id));
    Object.assign(s, {
      systemPrompt: get('setSysPrompt'),
      maxSteps: get('setMaxSteps'),
      maxMs: get('setMaxMs'),
      memory: get('setMemory'),
      historyTurns: get('setTurns') || 4,
      retryMemory: get('setRetryMemory'),
      retryMemoryNote: get('retryNote'),
      defaultMaxAttempts: get('setDefaultAttempts'),
      params: { ...s.params, temperature: get('setTemp') },
      trialCounter: {
        ...tc,
        enabled: get('setTrialEnabled'),
        template: get('setTrialTemplate'),
        position: get('setTrialPos'),
        skipFirst: get('skipFirst'),
      },
      cacheBuster: { ...cb, enabled: get('setCacheBuster'), mode: get('cacheMode') },
      normalize: {
        ...norm,
        thinking: get('normThinking'),
        lower: get('normLower'),
        markdown: get('normMarkdown'),
        trim: get('normTrim'),
        whitespace: get('normWhitespace'),
        punctuation: get('normPunctuation'),
      },
    });
    if (turns.length) s.openingTurns = turns;
    else delete s.openingTurns;
    const judge = {
      model: get('setJudgeModel').trim(),
      systemPrompt: get('setJudgeSystem'),
      temperature: get('setJudgeTemp'),
    };
    if (get('judgeFormat') === 'flexible') judge.format = 'flexible';
    if (judge.model || judge.systemPrompt || judge.temperature != null || judge.format) s.judge = judge;
    else delete s.judge;
    if (s.params.temperature === null) delete s.params.temperature;
    app.flow.description = get('description');
    app.flow.settings = s;
    app.changed();
    app.graph.clearSelection();
    modal.close();
  };
}

function newCondition(type) {
  if (type === 'score') return { type, op: 'gte', value: 10 };
  if (type === 'judge') return { type, threshold: 80 };
  if (type === 'numeric') return { type, value: 0, op: 'eq', min: 0, max: 10, which: 'any' };
  if (type === 'length') return { type, min: 0 };
  if (type === 'always') return { type };
  if (['anyOf', 'allOf'].includes(type)) return { type, values: [] };
  return { type, value: '' };
}

export class InspectorView {
  constructor(app) {
    this.app = app;
    this.body = $('inspectorBody');
    this.footer = $('inspectorFooter');
  }
  get flow() {
    return this.app.flow;
  }
  get targets() {
    return {
      '': 'Select a node',
      ...Object.fromEntries(Object.values(this.flow.nodes).map((n) => [n.id, nodeLabel(n)])),
    };
  }
  render(title, content, footer = '') {
    $('inspectorBack').hidden = !footer;
    $('btnFlowSettings').hidden = !!footer;
    $('inspectorTitle').textContent = title;
    this.body.innerHTML = content;
    this.body.scrollTop = 0;
    this.footer.innerHTML = footer;
    this.footer.hidden = !footer;
    this.setLocked();
  }
  setLocked() {
    for (const el of $('inspector').querySelectorAll(
      'input,select,textarea,#inspectorFooter button,#inspectorBody button:not(.jump)',
    )) {
      el.disabled = !!this.app.busy;
    }
  }
  bind(object, fields, after = () => {}) {
    for (const [id, key] of Object.entries(fields)) {
      const el = $(id);
      if (!el) continue;
      el.oninput = () => {
        if (!el.validity.valid) return;
        const value = read(el);
        object[key] = el.tagName === 'SELECT' && !value ? null : value;
        after(id);
        this.app.changed(el);
      };
      if (el.type === 'number')
        el.onblur = () => {
          if (!el.validity.valid) el.value = object[key] ?? '';
        };
    }
  }
  showEmpty() {
    const { nodes, settings: s, startId, description } = this.flow;
    const items = Object.values(nodes);
    const report = validateFlow(this.flow);
    const state = report.errors.length
      ? `${report.errors.length} error${report.errors.length === 1 ? '' : 's'}`
      : report.warnings.length
        ? `${report.warnings.length} warning${report.warnings.length === 1 ? '' : 's'}`
        : 'Valid flow';
    const summary = [
      ['Memory', memory[s.memory]],
      ...(s.openingTurns?.length
        ? [
            [
              'Opening conversation',
              s.openingTurns.length + (s.openingTurns.length === 1 ? ' turn' : ' turns'),
            ],
          ]
        : []),
      ['Retry policy', retries[s.retryMemory]],
      ['Max steps', s.maxSteps],
      ['Time limit', `${s.maxMs / 1000} s`],
    ];
    this.render(
      'Flow overview',
      `
      <section class="summary"><div class="health ${report.errors.length ? 'bad' : report.warnings.length ? 'warn' : ''}">${icon(report.ok ? 'pass' : 'fail')}${state}</div>
      <p>${esc(description || 'Select a node to edit it. Drag from its right port to another node to connect them.')}</p></section>
      ${report.ok && judgeNotice(this.flow) ? `<div class="judge-notice">${esc(judgeNotice(this.flow))}</div>` : ''}
      <section><h3>Nodes <span>${items.length}</span></h3>
      ${items.map((n, i) => `<button class="jump plain" data-index="${i}">${glyph(n)}<span>${esc(nodeLabel(n))}</span>${n.id === startId ? '<small>Start</small>' : ''}${icon('right')}</button>`).join('') || hint('No nodes yet.')}
      </section>
      <section><h3>Run settings</h3><dl>${summary.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>
      <p class="tip">${icon('prompt')}Select a node or branch to edit its properties.</p>
      <section><h3>Further reading</h3><p><a href="https://theomgdev.github.io/ai-engineering/" target="_blank" rel="noopener noreferrer">Evaluation design by Cahit Karahan</a></p><p><a href="https://theomgdev.github.io/projects/charlie7/" target="_blank" rel="noopener noreferrer">Charlie7 · Fixed vs adaptive scoring</a></p></section>`,
    );
    for (const el of this.body.querySelectorAll('.jump'))
      el.onclick = () => {
        const id = items[el.dataset.index].id;
        this.app.graph.selectNode(id);
        this.app.graph.reveal(id);
      };
  }
  judgePanel(node) {
    const j = node.judge || {};
    const defaultModel = this.flow.settings.judge?.model || 'Same as candidate';
    const mode = j.fixed || j.model ? 'fixed' : j.model == null ? 'inherit' : 'self';
    return `<details class="judge-panel" ${usesJudge(node) ? 'open' : ''}>
      <summary>${icon('model')} LLM judge <span id="judgeState" class="judge-tag"></span></summary>
      <small>One grade from 0 to 100 per reviewed answer, shared by all branches.</small>
      ${area('judgeRubric', 'Grading rubric', j.rubric, 4)}
      ${hint('Describe a complete answer and what earns partial credit.')}
      ${num('judgePoints', 'Judge points at 100/100', j.points ?? 0, 'min="0" step="any" required')}
      <small id="judgePointsHint"></small>
      ${select('judgeMode', 'Evaluator on this API', mode, { inherit: 'Flow · ' + defaultModel, self: 'Same as candidate', fixed: 'Another model' })}
      ${modelField('judgeModel', j.model, 'Enter or choose a model ID')}${modelOptions(this.app)}
      <details><summary>Judge instructions &amp; context</summary>
      ${area('judgeSystem', 'Additional judge system prompt', j.systemPrompt)}
      ${select('judgeContext', 'Share with judge', j.context || 'turn', {
        turn: node.type === 'code' ? 'Code output only' : 'Prompt and answer',
        ...(node.type === 'code' ? {} : { answer: 'Answer only' }),
        conversation: 'Include visible history',
      })}
      ${hint('Candidate system messages are excluded. Use {{judgeScore}} or {{judgeReason}} in later prompts to share feedback.')}
      </details></details>`;
  }
  bindJudge(node) {
    const model = $('judgeModel'),
      mode = $('judgeMode');
    const update = () => {
      model.parentElement.hidden = mode.value !== 'fixed';
      model.required = mode.value === 'fixed';
      const points = read($('judgePoints'));
      const approval = node.edges.some((e) => usesApproval(e.condition));
      $('judgeState').textContent =
        points > 0 ? (approval ? 'Routing + points' : 'Points only') : approval ? 'Routing only' : 'Off';
      $('judgePointsHint').textContent =
        points > 0
          ? `Grade 80/100 earns ${judgePoints(80, points)} of ${points} pts, even if the branch needs a higher grade. Only the final attempt counts.`
          : approval
            ? 'Grades choose the branch. Set a maximum above 0 to award points too.'
            : 'Set points above 0 or choose LLM approval on a branch to enable judging.';
    };
    update();
    const save = (event) => {
      update();
      const points = $('judgePoints').validity.valid ? read($('judgePoints')) : (node.judge?.points ?? 0);
      node.judge = {
        rubric: $('judgeRubric').value,
        points,
        systemPrompt: $('judgeSystem').value,
        context: $('judgeContext').value,
        ...(mode.value === 'inherit' ? {} : { model: mode.value === 'fixed' ? model.value.trim() : '' }),
        ...(mode.value === 'fixed' ? { fixed: true } : {}),
      };
      this.app.changed(event.target);
    };
    for (const id of ['judgeRubric', 'judgePoints', 'judgeSystem', 'judgeContext', 'judgeModel', 'judgeMode'])
      $(id).oninput = save;
    $('judgePoints').onblur = () => {
      if (!$('judgePoints').validity.valid) $('judgePoints').value = node.judge?.points ?? 0;
      update();
    };
  }
  showNode(id) {
    const n = this.flow.nodes[id],
      end = n.type === 'end',
      gate = n.type === 'score',
      code = n.type === 'code';
    const start = this.flow.startId === id;
    const hasDefault = n.edges.some(isOtherwise);
    const attempts = num(
      'nodeMaxAttempts',
      hasDefault ? 'Attempt counter budget' : 'Max attempts',
      n.maxAttempts,
      `min="1" placeholder="${esc(code ? 1 : this.flow.settings.defaultMaxAttempts)}"`,
    );

    const branchList = branchPlan(n.edges)
      .map(({ edge, band, warning }, i) => {
        const fallback = isOtherwise(edge);
        const name = band ? `Grade ${band}` : describeCondition(edge.condition);
        const title = fallback ? branchLabel(edge, n.edges) : `${i + 1}. ${edge.label || name}`;
        const sub = (fallback ? band : edge.label) ? name + ' ' : '';
        return `<div class="branch-row ${fallback ? 'otherwise' : ''}">
      <button class="plain btn-edit-edge" data-index="${i}"><strong>${esc(title)}</strong>
      <small>${esc(sub)}→ ${esc(this.targets[edge.to] || 'No target')}</small>
      ${warning ? `<small class="error">${esc(warning)}</small>` : ''}</button>
      ${i && !fallback ? `<button data-up="${i}" aria-label="Move branch ${i + 1} up" title="Move up">↑</button>` : ''}
      </div>`;
      })
      .join('');
    const branches = `<h3>Branches <button id="btnAddBranch">+ Add branch</button></h3>
        ${hint(n.edges.length === 1 && hasDefault ? 'Continue unconditionally.' : 'First match wins, from the top.' + (hasDefault ? ' Otherwise runs if none match.' : gate ? ' No match ends the run.' : ''))}${branchList}`;
    this.render(
      end ? 'Outcome' : gate ? 'Score gate' : code ? 'Code node' : 'Prompt node',
      `
      ${text('nodeTitle', 'Title', n.title)}
      ${
        gate
          ? hint(
              'Check the running total without calling a model. Route to an outcome to finish early, or add a hint on a branch.',
            )
          : code
            ? area('nodeCode', 'JavaScript', n.code, 7) +
              hint('Use vars, history and lastAnswer. Return the result.') +
              '<button id="btnTestCode">Test code</button><pre id="codeTestResult" role="status"></pre>' +
              num('nodeTimeoutMs', 'Timeout (ms)', n.timeoutMs, pos)
            : area('nodePrompt', end ? 'Outcome note' : 'Prompt', n.prompt, 4) +
              (end ? '' : hint('Insert {{lastAnswer}}, {{attempt}}, {{flowScore}} or a captured variable.'))
      }
      ${gate ? '' : !end && hasDefault ? score('nodeScore', n) : pair(score('nodeScore', n), end ? select('nodeOutcome', 'Verdict', n.outcome, { '': 'End', pass: 'Pass', fail: 'Fail', neutral: 'Neutral' }) : attempts)}
      ${
        end
          ? ''
          : gate
            ? branches
            : `${hint('Fixed points added whenever a branch is taken.')}${branches}
        ${this.judgePanel(n)}
        <details><summary>${hasDefault ? 'Context' : 'Retries and context'}</summary>
        ${hasDefault && !code ? attempts + hint('Used by {{budget}} and {{remaining}}. Otherwise skips automatic retries.') : ''}
        ${
          code
            ? ''
            : select('nodeMemory', 'Conversation memory', n.memory, { '': 'Inherit from flow', ...memory }) +
              select('nodeRetryMemory', 'Failed attempts', n.retryMemory, {
                '': 'Inherit from flow',
                ...retries,
              })
        }
        ${check('nodeResetContext', 'Reset context on entry', n.resetContextOnEnter)}
        ${select('nodeFallback', 'No match, attempts left', n.fallback, { retry: 'Retry', stop: 'Stop', goto: 'Go to node' })}
        ${select('nodeFallbackTarget', 'Fallback target', n.fallbackTarget, this.targets)}
        ${select('nodeOnExhausted', 'No attempts left', n.onExhausted, { stop: 'Stop', goto: 'Go to node' })}
        ${select('nodeOnExhaustedTarget', 'Exhaustion target', n.onExhaustedTarget, this.targets)}
        <button id="btnResetNodeDefaults">Reset overrides</button></details>`
      }
      `,
      `${start ? '<small>Start node</small>' : '<button id="btnMakeStart">Make start</button>'}
      <button id="copyNode">Duplicate</button><button class="danger" id="btnDeleteNode">Delete</button>`,
    );
    const toggle = () => {
      if (end || gate) return;
      for (const field of ['nodeRetryMemory', 'nodeFallback', 'nodeOnExhausted'])
        if ($(field)) $(field).parentElement.hidden = hasDefault;
      $('nodeFallbackTarget').parentElement.hidden = hasDefault || n.fallback !== 'goto';
      $('nodeOnExhaustedTarget').parentElement.hidden = hasDefault || n.onExhausted !== 'goto';
    };
    toggle();
    this.bind(
      n,
      {
        nodeTitle: 'title',
        nodePrompt: 'prompt',
        nodeCode: 'code',
        nodeTimeoutMs: 'timeoutMs',
        nodeScore: 'score',
        nodeMaxAttempts: 'maxAttempts',
        nodeMemory: 'memory',
        nodeRetryMemory: 'retryMemory',
        nodeOutcome: 'outcome',
        nodeFallback: 'fallback',
        nodeOnExhausted: 'onExhausted',
        nodeFallbackTarget: 'fallbackTarget',
        nodeOnExhaustedTarget: 'onExhaustedTarget',
        nodeResetContext: 'resetContextOnEnter',
      },
      toggle,
    );
    if (!start)
      $('btnMakeStart').onclick = () => {
        this.flow.startId = id;
        this.app.changed();
        this.showNode(id);
      };
    $('btnDeleteNode').onclick = () => this.app.remove();
    $('copyNode').onclick = () => this.app.duplicate();
    if (end) return;
    if (!gate) this.bindJudge(n);
    if (code)
      $('btnTestCode').onclick = async (e) => {
        if (!this.app.trusted()) return;
        const btn = e.currentTarget,
          result = $('codeTestResult'),
          vars = {};
        btn.disabled = true;
        try {
          const output = await executeCode({
            node: structuredClone(n),
            step: 1,
            history: [],
            lastAnswer: '',
            input: '',
            vars,
            run: { steps: [] },
          });
          result.textContent = output + '\n' + JSON.stringify(vars, null, 2);
        } catch (err) {
          result.textContent = err.message;
        } finally {
          btn.disabled = !!this.app.busy;
        }
      };
    if (!gate)
      $('btnResetNodeDefaults').onclick = () => {
        Object.assign(n, {
          memory: null,
          retryMemory: null,
          maxAttempts: null,
          historyTurns: null,
          params: null,
          trialCounter: null,
          systemPrompt: null,
          timeoutMs: 5000,
          fallback: 'retry',
          fallbackTarget: null,
          onExhausted: 'stop',
          onExhaustedTarget: null,
          resetContextOnEnter: false,
        });
        delete n.normalize;
        this.app.changed();
        this.showNode(id);
      };
    $('btnAddBranch').onclick = () => this.app.connect(id, null);
    for (const el of this.body.querySelectorAll('.btn-edit-edge'))
      el.onclick = () => this.app.graph.selectEdge(n.edges[el.dataset.index].id, id);
    for (const el of this.body.querySelectorAll('[data-up]'))
      el.onclick = () => {
        const i = Number(el.dataset.up);
        n.edges.splice(i - 1, 0, n.edges.splice(i, 1)[0]);
        this.app.changed();
        this.showNode(id);
      };
  }
  showEdge(edgeId, from) {
    const source = this.flow.nodes[from],
      edge = source.edges.find((e) => e.id === edgeId);
    const c = edge.condition;
    const group = c.all || c.any;
    const gate = source.type === 'score';
    const types = choices(
      gate ? CONDITION_TYPES.filter((t) => ['score', 'always'].includes(t.id)) : CONDITION_TYPES,
    );
    const otherwise = isOtherwise(edge);
    const invertedAlways = c.type === 'always' && c.negate;
    if (!otherwise && source.edges.some(isOtherwise)) delete types.always;
    if (invertedAlways) types.never = 'Never (inverted Always)';
    this.render(
      'Branch',
      `
      ${hint('From ' + nodeLabel(source) + (otherwise ? '' : ' · Rule ' + (source.edges.indexOf(edge) + 1)))}
      ${select('edgeTarget', 'Target node', edge.to, this.targets)}
      ${text('edgeLabel', 'Label', edge.label, 'Use condition as label')}
      ${select('condType', 'Match condition', group ? 'group' : invertedAlways ? 'never' : c.type, group ? { group: 'Condition group', ...types } : types)}
      <div id="condition"></div>
      ${c.type === 'always' ? '' : check('condNegate', c.type === 'judge' ? 'Match below the threshold instead' : 'Invert result', c.negate)}
      <div id="routePreview" aria-live="polite"></div>
      <div id="judgeLink" hidden>
      <small>${icon('model')} ${esc(judgeModel(this.flow, source) || 'Same as candidate')}</small>
      <button id="editNodeJudge">${String(source.judge?.rubric || '').trim() ? 'Edit node judge' : 'Set grading rubric'} →</button>
      </div>
      ${score('edgeScore', edge)}
      ${hint('Fixed points added only when this branch is taken.')}
      ${area('edgeInject', 'Prefix for next prompt', edge.inject, 2)}
      ${this.flow.settings.openingTurns?.length && !gate && c.type !== 'score' ? hint('Only the chosen branch adds this update to the next prompt.') : ''}
      ${gate || c.type === 'score' ? hint('Add a hint here. Use {{flowScore}} to include the total after this branch.') : ''}
      ${gate ? '' : check('edgeResetAttempts', 'Reset attempts after taking branch', edge.resetAttempts !== false)}
      ${check('edgeResetContext', 'Clear conversation history', edge.resetContext)}
      `,
      '<button id="btnBackToNode">← Source node</button><button class="danger" id="btnDeleteEdge">Delete branch</button>',
    );
    this.bind(
      edge,
      {
        edgeTarget: 'to',
        edgeLabel: 'label',
        edgeScore: 'score',
        edgeInject: 'inject',
        edgeResetAttempts: 'resetAttempts',
        edgeResetContext: 'resetContext',
      },
      () => update(),
    );
    $('btnBackToNode').onclick = () => this.app.graph.selectNode(from);
    $('btnDeleteEdge').onclick = () => this.app.remove();
    $('condType').onchange = (e) => {
      if (otherwise && /^otherwise$/i.test(edge.label)) edge.label = '';
      edge.condition = {
        ...newCondition(e.target.value),
        negate: e.target.value !== 'always' && c.type !== 'always' && !!c.negate,
      };
      source.edges = orderedBranches(source.edges);
      this.app.changed();
      this.showEdge(edgeId, from);
      $('condType').focus();
    };
    let fields = '';
    const meta = CONDITION_TYPES.find((t) => t.id === c.type);
    if (group)
      fields =
        select('groupMode', 'Match', c.all ? 'all' : 'any', { all: 'All rules', any: 'Any rule' }) +
        area('groupRules', 'Rules (JSON array)', JSON.stringify(group, null, 2), 9) +
        '<button id="applyGroup">Apply rules</button><small id="groupStatus" role="status"></small>';
    else if (c.type === 'judge')
      fields = num('judgeThreshold', 'Grade threshold (0–100)', c.threshold, 'min="0" max="100" required');
    else if (c.type === 'score')
      fields =
        (gate
          ? ''
          : select('scoreBasis', 'Check total', c.basis ?? 'current', {
              current: 'Including this answer',
              entry: 'Before this node',
            })) +
        select('cNumOp', 'Comparison', c.op ?? 'gte', choices(NUMERIC_OPS)) +
        num('cValue', 'Points', c.value ?? 0, 'step="any" required') +
        `<div id="between">${pair(num('cMin', 'Min points', c.min, 'step="any" required'), num('cMax', 'Max points', c.max, 'step="any" required'))}</div>`;
    else if (c.type === 'numeric')
      fields =
        select('cNumOp', 'Comparison', c.op, choices(NUMERIC_OPS)) +
        text('cValue', 'Target number or variable', c.value) +
        `<div id="between">${pair(num('cMin', 'Minimum', c.min, 'step="any" required'), num('cMax', 'Maximum', c.max, 'step="any" required'))}</div>` +
        num('cNumTol', 'Tolerance', c.tolerance ?? 0, 'min="0" step="any" required') +
        select('cNumWhich', 'Use', c.which, choices(NUMERIC_WHICH));
    else if (c.type === 'length')
      fields = pair(num('cMin', 'Minimum', c.min, 'min="0"'), num('cMax', 'Maximum', c.max, 'min="0"'));
    else if (c.type === 'json')
      fields =
        text('cJsonPath', 'JSON path', c.path, 'data.items[0].id') +
        text('cValue', 'Expected value', c.value, 'Blank for presence') +
        check('strict', 'Require raw JSON and exact case', c.strict);
    else if (c.type === 'expr') fields = area('cValue', 'Expression', c.value);
    else if (c.type === 'regex')
      fields =
        text('cValue', 'Pattern', c.value) +
        text('cFlags', 'Flags', c.flags ?? 'i') +
        '<small id="regexErrorHint" role="status"></small>';
    else if (meta?.fields.includes('values'))
      fields = area('cValuesArea', 'One match per line', c.values?.join('\n') ?? c.value);
    else if (c.type !== 'always') fields = text('cValue', 'Match text', c.value);
    if (meta?.fields.includes('caseSensitive')) fields += check('cCase', 'Case sensitive', c.caseSensitive);
    $('condition').innerHTML =
      (otherwise && source.edges.length === 1
        ? hint('Continue after every answer. If you add rules, this branch runs only when none match.')
        : meta?.hint && !invertedAlways
          ? hint(meta.hint)
          : '') + fields;
    $('editNodeJudge').onclick = () => {
      this.app.graph.selectNode(from);
      const rubric = $('judgeRubric');
      rubric.closest('details').open = true;
      const back = document.createElement('button');
      back.id = 'backToRule';
      back.textContent = '← Back to branch';
      back.onclick = () => this.app.graph.selectEdge(edgeId, from);
      rubric.closest('details').querySelector('summary').after(back);
      rubric.focus({ preventScroll: true });
      rubric.closest('details').scrollIntoView({ block: 'start' });
    };
    if (group) {
      const status = $('groupStatus');
      $('groupRules').oninput = $('groupMode').onchange = () =>
        (status.textContent = 'Apply rules to save your changes.');
      $('applyGroup').onclick = () => {
        try {
          const mode = $('groupMode').value;
          const rules = JSON.parse($('groupRules').value);
          checkCondition({ [mode]: rules }, (message) => {
            throw new Error(message);
          });
          if (!Array.isArray(rules)) throw new Error('Expected an array of conditions.');
          delete c.all;
          delete c.any;
          c[mode] = rules;
          this.app.changed();
          update();
          status.textContent = 'Rules applied.';
        } catch (e) {
          status.textContent = e.message;
        }
      };
    }

    const update = () => {
      $('judgeLink').hidden = !usesApproval(c);
      const { band, warning, example } = branchPlan(source.edges).find((item) => item.edge === edge);
      let preview = '';
      if (warning) preview = `<small class="error">${esc(warning)}</small>`;
      else if (otherwise && band)
        preview = `<strong>Grade ${esc(band)} → ${esc(this.targets[edge.to] || 'No target')}</strong>`;
      else if (c.type === 'judge' && !group) {
        const range = band ? `Grade ${band}` : describeCondition(c);
        const max = source.judge?.points || 0;
        const grade = example ?? (c.negate ? c.threshold - 1 : c.threshold);
        const award =
          max > 0
            ? `Grade ${grade}/100 earns ${judgePoints(grade, max)} of ${max} judge pts.`
            : 'Routing only · 0 judge pts.';
        preview = `<strong>${esc(range)} → ${esc(this.targets[edge.to] || 'No target')}</strong><small>${esc(award)}</small>`;
      }
      if ($('between')) {
        $('between').hidden = c.op !== 'between';
        $('cValue').parentElement.hidden = c.op === 'between';
        if (c.op === 'between') {
          c.min ??= 0;
          c.max ??= 10;
          $('cMin').value = c.min;
          $('cMax').value = c.max;
        }
      }

      if (c.type === 'score' && !group) {
        if (c.op !== 'between' && c.value == null && $('cValue').value !== '')
          c.value = Number($('cValue').value);
        const problem = scoreRuleError(c);
        const timing =
          gate || c.basis === 'entry' ? 'Points earned so far.' : 'Includes this node and its judge points.';
        const tip = c.op === 'between' ? ' Both limits count.' : '';
        if (!warning || problem)
          preview = problem
            ? `<small class="error">${esc(problem)}</small>`
            : `<strong>${esc(describeCondition(c))} → ${esc(this.targets[edge.to] || 'No target')}</strong><small>${timing} Branch points apply afterwards.${tip}</small>`;
      }
      $('routePreview').innerHTML = preview;
      if ($('cFlags')) {
        try {
          new RegExp(c.value, c.flags ?? 'i');
          $('regexErrorHint').textContent = '';
        } catch (err) {
          $('regexErrorHint').textContent = err.message;
        }
      }
    };
    update();
    this.bind(
      c,
      {
        condNegate: 'negate',
        scoreBasis: 'basis',
        judgeThreshold: 'threshold',
        cValue: 'value',
        cNumOp: 'op',
        cMin: 'min',
        cMax: 'max',
        cNumWhich: 'which',
        cNumTol: 'tolerance',
        cFlags: 'flags',
        cJsonPath: 'path',
        cCase: 'caseSensitive',
        strict: 'strict',
      },
      update,
    );
    if ($('cValuesArea'))
      $('cValuesArea').oninput = (e) => {
        c.values = e.target.value
          .split('\n')
          .map((v) => v.trim())
          .filter(Boolean);
        this.app.changed(e.target);
      };
    this.setLocked();
  }
}
