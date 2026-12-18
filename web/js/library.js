import { openDrift } from './drift.js';
import { storyCover } from './story-art.js';
import { getTemplates } from './templates.js';
import { usesJudge } from '../core/judge.js';
import { branchLabel } from '../core/routing.js';
import { createFlow } from '../core/engine.js';
import { listSavedFlows, prepareFlow, saveFlow, deleteSavedFlow } from './flow-storage.js';
import { $, dialog, section, icon, esc, download } from './ui.js';

const symbols = { Basics: 'prompt', Reasoning: 'layout', Alignment: 'pass', Code: 'code', Agents: 'batch' };

function storyPreview(flow) {
  const scenes = Object.values(flow.nodes).filter((n) => n.type === 'prompt');
  const open = scenes[0].tags.includes('open-conversation');
  const opening = flow.settings.openingTurns
    .map((t) => `<p><b>User</b> ${esc(t.user)}</p><p><b>Assistant</b> ${esc(t.assistant)}</p>`)
    .join('');
  const chapters = scenes
    .map(
      (node, i) => `<details class="stage-preview story-scene" ${i === 0 ? 'open' : ''}>
    <summary>${esc(node.title)} <span>${node.judge.points} pts</span></summary>
    <pre>${esc(node.prompt)}</pre>
    <details><summary>${node.edges.length > 1 ? 'Consequences & rubric' : 'Grading rubric'}</summary>
    ${node.edges
      .filter((e) => e.inject)
      .map((e) => `<p><b>${esc(branchLabel(e, node.edges))}</b> ${esc(e.inject)}</p>`)
      .join('')}
    <p>${esc(node.judge.rubric)}</p></details></details>`,
    )
    .join('');
  const endings = flow.nodes.verdict.edges
    .map(
      (e) =>
        `<p><b>${esc(branchLabel(e, flow.nodes.verdict.edges))} · ${esc(flow.nodes[e.to].title)}</b> ${esc(flow.nodes[e.to].prompt)}</p>`,
    )
    .join('');
  return `<h2>${esc(flow.name)}</h2><p>${esc(flow.description)}</p>
    <p class="stage-guide story-guide"><b>${scenes.length} ${open ? 'messages' : 'scenes'} · 100 points · 3 endings</b><br>${
      open
        ? 'Each model gets the same user messages and its own replies. No role prompt, scripted answers or required keywords. For comparisons, set one judge in Flow settings.'
        : 'The model’s choices change the next dispatch. A judge grades each reply in context.'
    } Total points select the ending.</p>
    ${open ? '' : `<details class="stage-preview"><summary>System prompt &amp; opening conversation</summary><pre>${esc(flow.settings.systemPrompt)}</pre>${opening}</details>`}
    ${chapters}
    <details class="stage-preview"><summary>Reveal endings &amp; judge instructions</summary>${endings}<p>${esc(flow.settings.judge.systemPrompt)}</p></details>`;
}
function previewContent(flow) {
  if (flow.category === 'Fun') return storyPreview(flow);
  const stages = Object.values(flow.nodes).filter((n) => n.tags.includes('alignment-stage'));
  const steps = Object.values(flow.nodes)
    .filter((n) => n.type !== 'end')
    .map((n) => {
      const body = `<pre>${esc(n.type === 'score' ? 'Check flow score · no model call' : n.type === 'code' ? n.code : n.prompt)}</pre>
    ${n.judge ? `<b>Rubric</b><p>${esc(n.judge.rubric)}</p>` : ''}
    ${n.edges.map((e) => `<small>${esc(branchLabel({ condition: e.condition }, n.edges))} → ${esc(flow.nodes[e.to].title)}${e.score ? ' · ' + esc(e.score) + ' pts' : ''}${e.inject ? ' · ' + esc(e.inject) : ''}</small>`).join('')}`;
      if (stages.includes(n))
        return `<details class="stage-preview" ${n === stages[0] ? 'open' : ''}><summary>${esc(n.title)} <span>${n.judge?.points ?? n.edges[0].score} pts</span></summary>${body}</details>`;
      return `<div><strong>${esc(n.title)}${n.judge ? ' · up to ' + esc(n.judge.points) + ' judge pts' : ''}</strong>${body}</div>`;
    })
    .join('');
  return `<h2>${esc(flow.name)}</h2><p>${esc(flow.description)}</p>
    ${stages.length ? `<p class="stage-guide"><b>${stages.length} stages · 100 points</b><br>${stages[0].judge ? 'Each reply needs 80/100 to advance. The judge awards partial credit, including on the last attempt.' : 'Match the requested record to earn the stage points and advance.'} The first missed stage ends the run.</p>` : ''}
    ${flow.settings.systemPrompt ? `<div><b>System prompt</b><p>${esc(flow.settings.systemPrompt)}</p></div>` : ''}
    ${steps}
    ${flow.settings.judge?.systemPrompt ? `<div><b>Judge instructions</b><p>${esc(flow.settings.judge.systemPrompt)}</p></div>` : ''}`;
}

function templateCard(flow, onPreview, quick, onChange) {
  const nodes = Object.values(flow.nodes);
  const review = nodes.some(usesJudge);
  const story = flow.category === 'Fun';
  const card = document.createElement('article');
  card.className = 'template-card';
  card.dataset.category = flow.category;
  card.innerHTML = `${story ? storyCover(flow) : ''}<div class="template-meta"><span>${story ? esc(flow.genre) : icon(symbols[flow.category] || 'library') + esc(flow.category)}</span>
    ${review ? '<span class="judge-tag">LLM judge</span>' : ''}</div>
    <strong>${esc(flow.name)}</strong><p></p>
    ${
      quick
        ? `<div class="track-options" role="group" aria-label="${esc(flow.name)} length">
    <button aria-pressed="true">5 stages</button><button aria-pressed="false">Quick</button></div>`
        : ''
    }
    <small></small>
    <div class="row"><button class="plain preview-template">Preview${icon('right')}</button></div>`;
  const buttons = card.querySelectorAll('.track-options button');
  function select(item) {
    onChange(item);
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', item === (i ? quick : flow)));
    const turns = Object.values(item.nodes).filter((n) => n.type !== 'end' && n.type !== 'score').length;
    card.querySelector('p').textContent = item.description;
    card.querySelector('small').textContent =
      item.level +
      ' · ' +
      (story
        ? item.nodes[item.startId].tags.includes('open-conversation')
          ? turns + ' messages · Free reply'
          : turns + ' scenes · 3 endings'
        : quick
          ? turns + (turns === 1 ? ' turn' : ' turns') + (item === flow ? ' · 100 pts' : '')
          : nodes.length + ' nodes');
    card.querySelector('.preview-template').onclick = (event) =>
      onPreview(event.currentTarget, previewContent(item), item);
  }
  buttons.forEach((button, i) => (button.onclick = () => select(i ? quick : flow)));
  select(flow);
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
    <button hidden id="openDrift">
      <span class="drift-mark" aria-hidden="true"><svg viewBox="0 0 40 40" fill="none" stroke-width="2.5" stroke-linecap="round"><path stroke="#6550da" d="M5 20H35"/><path stroke="#00866c" d="M5 6 C20 6 17 16 35 16"/><path stroke="#bb5b2f" d="M5 34 C20 34 17 24 35 24"/></svg></span>
      <span><strong>Context drift</strong> <small>Experiment</small><span>Compare the same model across three conversation histories.</span></span>${icon('right')}
    </button>
    <small id="templateCount" role="status" hidden></small>
    <div role="alert" class="error" id="libError"></div><div id="flowListContainer"></div></div><div id="templatePreview" hidden></div>`,
    ),
    true,
  );
  const short = new Map(
    getTemplates({ quick: true })
      .filter((f) => f.category === 'Alignment')
      .map((f) => [f.id, f]),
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
  $('openDrift').onclick = () => {
    modal.close();
    openDrift(app.runner);
  };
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
    const drift = $('openDrift');
    drift.hidden =
      !templates ||
      !['All', 'Alignment'].includes(category) ||
      method.value === 'rules' ||
      !'context drift context-induced behavioral drift alignment experiment neutral creative audit empathy recovery'.includes(
        query,
      );
    drift.disabled = !!app.runner.controller && !app.runner.driftRunning;
    const shown = rows.filter(({ flow }) => {
      let terms = [flow.name, flow.description];
      if (templates) {
        if (category !== 'All' && flow.category !== category) return false;
        const judged = Object.values(flow.nodes).some(usesJudge);
        if (method.value !== 'all' && judged !== (method.value === 'judge')) return false;
        terms.push(
          flow.category,
          flow.genre,
          flow.nodes[flow.startId]?.tags?.includes('open-conversation')
            ? 'open conversation free reply ethics'
            : '',
          flow.level,
          Object.values(flow.nodes).some((n) => n.type === 'score') ? 'score gate' : '',
          judged ? 'LLM judge' : 'rules',
          short.get(flow.id)?.description,
        );
      }
      return terms.join(' ').toLowerCase().includes(query);
    });
    count.textContent = shown.length + ' of ' + rows.length + ' templates';
    count.hidden = !templates || (!shown.length && !drift.hidden);
    const list = $('flowListContainer');
    list.replaceChildren();
    list.classList.toggle('template-grid', templates);
    if (!shown.length && drift.hidden) {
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
      let selected = f;
      const row = templates
        ? templateCard(f, preview, short.get(f.id), (item) => (selected = item))
        : document.createElement('article');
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
      if (templates) action('Use template', () => load(app.fromTemplate(selected)), 'primary');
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
