import { createFlow } from '../core/engine.js';
import { listSavedFlows, prepareFlow, saveFlow, deleteSavedFlow } from './flow-storage.js';
import { $, dialog, section, icon, esc, download } from './ui.js';

export function openLibrary(app) {
  const modal = dialog(
    section(
      'Flow library',
      `
    <div class="row library-actions">
      <button id="btnLibNewBlank" class="primary">${icon('plus')}New flow</button>
      <button id="btnLibImport">${icon('upload')}Import JSON</button>
      <input type="file" id="importFileInput" accept=".json,application/json" hidden>
    </div>
    <div class="tabs"><button id="savedTab">My flows</button><button id="btnTemplates">Templates</button></div>
    <input type="search" id="flowSearchInput" placeholder="Search by name or description" aria-label="Search flows">
    <div role="alert" class="error" id="libError"></div><div id="flowListContainer"></div>`,
    ),
    true,
  );
  let templates = false;
  const search = $('flowSearchInput');
  const error = (message) => ($('libError').textContent = message);
  const load = (flow) => {
    if (!app.saved && !confirm('The current flow could not be saved. Switch flows and lose unsaved edits?'))
      return;
    modal.close();
    app.setFlow(flow);
  };
  function render() {
    error('');
    $('savedTab').setAttribute('aria-pressed', !templates);
    $('btnTemplates').setAttribute('aria-pressed', templates);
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
    const shown = rows.filter(({ flow }) => `${flow.name} ${flow.description}`.toLowerCase().includes(query));
    const list = $('flowListContainer');
    list.replaceChildren();
    if (!shown.length) list.textContent = 'No matches. Try a different search.';
    for (const { flow: f, updatedAt } of shown) {
      const active = f === app.flow;
      const row = document.createElement('article');
      row.className = 'library-row';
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
