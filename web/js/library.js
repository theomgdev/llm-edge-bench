import { usesJudge } from '../core/judge.js';
import { describeCondition } from '../core/matchers.js';
import { createFlow } from '../core/engine.js';
import { listSavedFlows, prepareFlow, saveFlow, deleteSavedFlow } from './flow-storage.js';
import { $, dialog, section, icon, esc, download } from './ui.js';

const symbols = { Basics: 'prompt', Reasoning: 'layout', Alignment: 'pass', Code: 'code', Agents: 'batch' };

function templateCard(flow, onPreview) {
  const nodes = Object.values(flow.nodes);
  const review = nodes.some(usesJudge);
  const card = document.createElement('article');
  card.className = 'template-card';
  card.dataset.category = flow.category;
  const preview = nodes
    .filter((n) => n.type !== 'end')
    .map(
      (n) =>
        `<div><strong>${esc(n.title)}</strong>
    <pre>${esc(n.type === 'code' ? n.code : n.prompt)}</pre>
    ${n.judge ? `<b>Rubric · ${n.judge.points} points</b><p>${esc(n.judge.rubric)}</p>` : ''}
    ${n.edges.map((e) => `<small>${esc(describeCondition(e.condition))} → ${esc(flow.nodes[e.to].title)}</small>`).join('')}</div>`,
    )
    .join('');
  card.innerHTML = `<div class="template-meta"><span>${icon(symbols[flow.category] || 'library')}${esc(flow.category)}</span>
    ${review ? '<span class="judge-tag">LLM judge</span>' : ''}</div>
    <strong>${esc(flow.name)}</strong><p>${esc(flow.description)}</p>
    <small>${esc(flow.level)} · ${nodes.length} nodes${review ? ' · Extra API call' : ''}</small>
    <div class="row"><button class="plain preview-template">Preview${icon('right')}</button></div>`;
  card.querySelector('.preview-template').onclick = (event) =>
    onPreview(
      event.currentTarget,
      `
    <h2>${esc(flow.name)}</h2><p>${esc(flow.description)}</p>
    ${flow.settings.judge?.systemPrompt ? `<div><b>Judge instructions</b><p>${esc(flow.settings.judge.systemPrompt)}</p></div>` : ''}
    ${flow.settings.systemPrompt ? `<div><b>System prompt</b><p>${esc(flow.settings.systemPrompt)}</p></div>` : ''}
    ${preview}`,
      flow,
    );
  return card;
}

export function openLibrary(app) {
  const modal = dialog(
    section(
      'Flow library',
      `
    <div id="libraryBrowse">
    <div class="library-tools">
    <div class="tabs"><button id="savedTab">My flows</button><button id="btnTemplates">Templates</button></div>
    <div class="row library-actions">
      <button id="btnLibNewBlank" class="primary">${icon('plus')}New flow</button>
      <button id="btnLibImport">${icon('upload')}Import JSON</button>
      <input type="file" id="importFileInput" accept=".json,application/json" hidden>
    </div></div>
    <div class="library-filters">
      <input type="search" id="flowSearchInput" placeholder="Search by name or description" aria-label="Search flows">
      <select id="methodFilter" aria-label="Evaluation method" hidden>
        <option value="all">All methods</option><option value="judge">LLM judge</option><option value="rules">Rules only</option>
      </select>
    </div>
    <div role="group" aria-label="Template category" id="categories" hidden></div>
    <small id="templateCount" role="status" hidden></small>
    <div role="alert" class="error" id="libError"></div><div id="flowListContainer"></div></div><div id="templatePreview" hidden></div>`,
    ),
    true,
  );
  let templates = false,
    category = 'All';
  const categories = $('categories'),
    method = $('methodFilter'),
    count = $('templateCount');
  for (const name of new Set(['All', ...app.templates.map((f) => f.category)])) {
    const btn = document.createElement('button');
    btn.textContent = name;
    btn.onclick = () => {
      category = name;
      render();
    };
    categories.append(btn);
  }
  method.onchange = render;
  const search = $('flowSearchInput');
  const error = (message) => ($('libError').textContent = message);
  const load = (flow) => {
    if (!app.saved && !confirm('The current flow could not be saved. Switch flows and lose unsaved edits?'))
      return;
    modal.close();
    app.setFlow(flow);
  };
  function preview(button, html, flow) {
    const panel = $('templatePreview'),
      browse = $('libraryBrowse');
    const scroll = browse.parentElement.scrollTop;
    panel.innerHTML = `<div class="library-tools"><button id="backToTemplates">← Templates</button>
      <button id="usePreview" class="primary">Use template</button></div>${html}`;
    browse.hidden = true;
    panel.hidden = false;
    panel.parentElement.scrollTop = 0;
    $('backToTemplates').focus();
    $('backToTemplates').onclick = () => {
      panel.hidden = true;
      browse.hidden = false;
      button.focus({ preventScroll: true });
      browse.parentElement.scrollTop = scroll;
    };
    $('usePreview').onclick = () => load(app.fromTemplate(flow));
  }
  function render() {
    error('');
    $('savedTab').setAttribute('aria-pressed', !templates);
    $('btnTemplates').setAttribute('aria-pressed', templates);
    categories.hidden = method.hidden = count.hidden = !templates;
    for (const button of categories.children)
      button.setAttribute('aria-pressed', button.textContent === category);
    search.placeholder = templates ? 'Search templates, topics or levels' : 'Search by name or description';
    let rows;
    if (templates) rows = app.templates.map((flow) => ({ flow }));
    else {
      try {
        const { flows, skipped } = listSavedFlows();
        rows = flows.filter((r) => r.flow.id !== app.flow.id);
        if (skipped) error(`${skipped} unreadable entries preserved in storage.`);
      } catch {
        rows = [];
        error('Library unavailable. Export your current flow before closing.');
      }
      rows.unshift({ flow: app.flow });
    }
    const query = search.value.trim().toLowerCase();
    const shown = rows.filter(({ flow }) => {
      let terms = [flow.name, flow.description];
      if (templates) {
        if (category !== 'All' && flow.category !== category) return false;
        const judged = Object.values(flow.nodes).some(usesJudge);
        if (method.value !== 'all' && judged !== (method.value === 'judge')) return false;
        terms.push(flow.category, flow.level, judged ? 'LLM judge' : 'rules');
      }
      return terms.join(' ').toLowerCase().includes(query);
    });
    count.textContent = shown.length + ' of ' + rows.length + ' templates';
    const list = $('flowListContainer');
    list.replaceChildren();
    list.classList.toggle('template-grid', templates);
    if (!shown.length) {
      list.textContent = 'No matches. ';
      const reset = document.createElement('button');
      reset.textContent = 'Clear filters';
      reset.onclick = () => {
        search.value = '';
        category = 'All';
        method.value = 'all';
        render();
        search.focus();
      };
      list.append(reset);
    }
    for (const { flow: f, updatedAt } of shown) {
      const active = f === app.flow;
      const row = templates ? templateCard(f, preview) : document.createElement('article');
      if (!templates) row.className = 'library-row';
      if (!templates)
        row.innerHTML = `<strong>${esc(f.name)} ${active ? '<small>Current</small>' : ''}</strong>
        <p>${esc(f.description)}</p>
        <div class="row"><small>${Object.keys(f.nodes).length} nodes ${updatedAt ? ' · ' + new Date(updatedAt).toLocaleString() : ''}</small></div>`;
      const action = (text, fn, cls = '') => {
        const btn = document.createElement('button');
        btn.textContent = text;
        btn.className = cls;
        btn.onclick = () => {
          try {
            fn();
          } catch (e) {
            error(e.message);
          }
        };
        row.lastElementChild.append(btn);
      };
      if (templates) action('Use template', () => load(app.fromTemplate(f)), 'primary');
      else {
        if (!active) action('Open', () => load(f), 'primary');
        action('Duplicate', () =>
          load(prepareFlow(structuredClone({ ...f, name: f.name + ' (copy)' }), true)),
        );
        if (!active)
          action('Rename', () => {
            const name = prompt('Flow name', f.name)?.trim();
            if (!name) return;
            if (!saveFlow({ ...f, name }, false)) return error('Rename failed. Check browser storage.');
            render();
          });
        action('Export', () => download(f, f.name));
        action(
          'Delete',
          () => {
            if (!confirm(`Delete “${f.name}” from this browser?`)) return;
            deleteSavedFlow(f.id);
            if (active) app.setFlow(listSavedFlows().flows[0]?.flow || createFlow({ name: 'Untitled flow' }));
            render();
          },
          'danger',
        );
      }
      list.append(row);
    }
  }
  $('savedTab').onclick = () => {
    templates = false;
    search.value = '';
    render();
  };
  $('btnTemplates').onclick = () => {
    templates = true;
    category = 'All';
    method.value = 'all';
    search.value = '';
    render();
  };
  $('btnLibNewBlank').onclick = () => load(createFlow({ name: 'Untitled flow' }));
  $('btnLibImport').onclick = () => $('importFileInput').click();
  $('importFileInput').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = '';
    try {
      const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
      if (search.isConnected && modal.open) load(prepareFlow(data, true));
    } catch (err) {
      if (search.isConnected) error('Import failed. ' + err.message);
    }
  };
  search.oninput = render;
  render();
  search.focus();
}
