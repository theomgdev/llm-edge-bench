import { CONDITION_TYPES, NUMERIC_OPS, NUMERIC_WHICH, describeCondition } from '../core/matchers.js';
import { createFlow, nodeLabel, validateFlow } from '../core/engine.js';
import { checkCondition } from '../core/validation.js';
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
const score = (id, n) => num(id, 'Score', n.score ?? 0, 'step="any" required');
const pos = 'min="1" required';
const read = (el) =>
  el.type === 'checkbox'
    ? el.checked
    : el.type === 'number'
      ? el.value === ''
        ? null
        : Number(el.value)
      : el.value;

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
  function visibility() {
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
    if (s.params.temperature === null) delete s.params.temperature;
    app.flow.description = get('description');
    app.flow.settings = s;
    app.changed();
    app.graph.clearSelection();
    modal.close();
  };
}

function newCondition(type) {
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
      ['Retry policy', retries[s.retryMemory]],
      ['Max steps', s.maxSteps],
      ['Time limit', `${s.maxMs / 1000} s`],
    ];
    this.render(
      'Flow overview',
      `
      <section class="summary"><div class="health ${report.errors.length ? 'bad' : report.warnings.length ? 'warn' : ''}">${icon(report.ok ? 'pass' : 'fail')}${state}</div>
      <p>${esc(description || 'Select a node to edit it. Drag from its right port to another node to connect them.')}</p></section>
      <section><h3>Nodes <span>${items.length}</span></h3>
      ${items.map((n, i) => `<button class="jump plain" data-index="${i}">${glyph(n)}<span>${esc(nodeLabel(n))}</span>${n.id === startId ? '<small>Start</small>' : ''}${icon('right')}</button>`).join('') || hint('No nodes yet.')}
      </section>
      <section><h3>Run settings</h3><dl>${summary.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl></section>
      <p class="tip">${icon('prompt')}Select a node or branch to edit its properties.</p>`,
    );
    for (const el of this.body.querySelectorAll('.jump'))
      el.onclick = () => {
        const id = items[el.dataset.index].id;
        this.app.graph.selectNode(id);
        this.app.graph.reveal(id);
      };
  }
  showNode(id) {
    const n = this.flow.nodes[id],
      end = n.type === 'end',
      code = n.type === 'code';
    const start = this.flow.startId === id;
    const attempts = num(
      'nodeMaxAttempts',
      'Max attempts',
      n.maxAttempts,
      `min="1" placeholder="${esc(code ? 1 : this.flow.settings.defaultMaxAttempts)}"`,
    );
    const branchList = n.edges
      .map(
        (edge, i) => `<div class="branch-row">
      <button class="plain btn-edit-edge" data-index="${i}"><strong>${i + 1}. ${esc(edge.label || describeCondition(edge.condition))}</strong>
      <small>→ ${esc(this.targets[edge.to] || 'No target')}</small></button>
      ${i ? `<button data-up="${i}" aria-label="Move branch ${i + 1} up" title="Move up">↑</button>` : ''}
      </div>`,
      )
      .join('');
    this.render(
      end ? 'Outcome' : code ? 'Code node' : 'Prompt node',
      `
      ${text('nodeTitle', 'Title', n.title)}
      ${
        code
          ? area('nodeCode', 'JavaScript', n.code, 7) +
            hint('Use vars, history and lastAnswer. Return the result.') +
            '<button id="btnTestCode">Test code</button><pre id="codeTestResult" role="status"></pre>' +
            num('nodeTimeoutMs', 'Timeout (ms)', n.timeoutMs, pos)
          : area('nodePrompt', end ? 'Outcome note' : 'Prompt', n.prompt, 4) +
            (end ? '' : hint('Insert {{lastAnswer}}, {{attempt}} or a captured variable.'))
      }
      ${pair(score('nodeScore', n), end ? select('nodeOutcome', 'Verdict', n.outcome, { '': 'End', pass: 'Pass', fail: 'Fail', neutral: 'Neutral' }) : attempts)}
      ${
        end
          ? ''
          : `<h3>Branches <button id="btnAddBranch">+ Add branch</button></h3>
        ${hint('The first matching branch wins.')}${branchList}
        <details><summary>Retries and context</summary>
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
      if (end) return;
      $('nodeFallbackTarget').parentElement.hidden = n.fallback !== 'goto';
      $('nodeOnExhaustedTarget').parentElement.hidden = n.onExhausted !== 'goto';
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
    const types = choices(CONDITION_TYPES);
    this.render(
      'Branch',
      `
      ${hint('From ' + nodeLabel(source))}
      ${select('edgeTarget', 'Target node', edge.to, this.targets)}
      ${text('edgeLabel', 'Label', edge.label, 'Use condition as label')}
      ${select('condType', 'Match condition', group ? 'group' : c.type, group ? { group: 'Condition group', ...types } : types)}
      <div id="condition"></div>
      ${check('condNegate', 'Invert result', c.negate)}
      ${score('edgeScore', edge)}
      ${area('edgeInject', 'Prefix for next prompt', edge.inject, 2)}
      ${check('edgeResetAttempts', 'Reset attempts after taking branch', edge.resetAttempts !== false)}
      ${check('edgeResetContext', 'Clear conversation history', edge.resetContext)}
      `,
      '<button id="btnBackToNode">← Source node</button><button class="danger" id="btnDeleteEdge">Delete branch</button>',
    );
    this.bind(edge, {
      edgeTarget: 'to',
      edgeLabel: 'label',
      edgeScore: 'score',
      edgeInject: 'inject',
      edgeResetAttempts: 'resetAttempts',
      edgeResetContext: 'resetContext',
    });
    $('btnBackToNode').onclick = () => this.app.graph.selectNode(from);
    $('btnDeleteEdge').onclick = () => this.app.remove();
    $('condType').onchange = (e) => {
      edge.condition = { ...newCondition(e.target.value), negate: !!c.negate };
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
    $('condition').innerHTML = hint(meta?.hint || '') + fields;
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
          status.textContent = 'Rules applied.';
        } catch (e) {
          status.textContent = e.message;
        }
      };
    }
    const update = () => {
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
