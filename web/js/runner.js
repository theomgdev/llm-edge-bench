import { LLMClient } from '../core/client.js';
import { runFlow, runBatch, summarize, validateFlow } from '../core/engine.js';
import { $, dialog, section, esc, download } from './ui.js';
import { baseProblem, routeFor } from './endpoints.js';
import { editConnection } from './connection.js';

export function audit(flow) {
  const { errors, warnings } = validateFlow(flow);
  const group = (name, list) =>
    list.length
      ? `<h3>${name} (${list.length})</h3><ul>${list.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>`
      : '';
  dialog(
    section(
      'Flow validation',
      group('Errors', errors) + group('Warnings', warnings) ||
        '<p>All checks passed. The flow is ready to run.</p>',
    ),
  );
}

export class Runner {
  constructor(app) {
    this.app = app;
    this.config = { baseUrl: 'http://127.0.0.1:20128/v1', model: 'agy/gemini-3.1-flash-lite', apiKey: '' };
    this.localProxy = document.querySelector('meta[name="local-proxy"]')?.content;
    this.config.proxy = this.localProxy;
    this.config.route = 'auto';
    this.configured = !!this.localProxy;
    this.ready = this.configure();
    $('btnModel').onclick = async () => {
      await this.ready;
      this.model();
    };
    $('btnRun').onclick = () => this.launch(false);
    $('btnBatchModal').onclick = () => this.launch(true);
    $('btnStop').onclick = () => this.controller?.abort();
  }
  async configure() {
    try {
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem('edge_connection') || 'null');
      } catch {
        /* Optional preferences. */
      }
      if (saved?.baseUrl && !baseProblem(saved.baseUrl, false) && saved.model) {
        const route = saved.route || (saved.bridge ? 'bridge' : 'auto');
        if (
          !['auto', 'direct', 'server', 'bridge', 'worker'].includes(route) ||
          (route === 'server' && !this.localProxy)
        ) {
          this.configured = false;
          this.label();
          return;
        }
        this.configured = true;
        Object.assign(this.config, {
          baseUrl: saved.baseUrl,
          model: saved.model,
          needsKey: !!saved.needsKey,
          route,
          proxy: routeFor(route, this.localProxy) === 'server' ? this.localProxy : undefined,
          workerUrl: route === 'worker' ? saved.workerUrl : '',
        });
      } else if (this.config.proxy) {
        const data = await (await fetch('/api/config', { signal: AbortSignal.timeout(4000) })).json();
        if (data.serverBaseUrl) this.config.baseUrl = data.serverBaseUrl;
      }
    } catch {
      /* Keep the editable defaults available offline. */
    }
    this.label();
  }
  label() {
    $('modelLabel').textContent = this.configured ? this.config.model : 'Connect model';
    $('btnModel').title = this.configured
      ? `${this.config.model} · ${this.config.baseUrl}`
      : 'Choose a provider and model';
  }
  model(repair = false) {
    editConnection(this, repair);
  }
  async launch(batch) {
    await this.ready;
    const app = this.app;
    if (app.busy || $('modalCard').open) return;
    if (!validateFlow(app.flow).ok) return audit(app.flow);
    if (
      !this.configured ||
      baseProblem(this.config.baseUrl, !this.config.proxy) ||
      (this.config.needsKey && !this.config.apiKey) ||
      (this.config.route === 'bridge' && !this.config.bridgeCode) ||
      (this.config.route === 'worker' && (!this.config.workerUrl || !this.config.workerToken))
    )
      return this.model();
    if (batch) return this.batch();
    if (!app.trusted()) return;
    this.controller = new AbortController();
    const flow = structuredClone(app.flow);
    app.lock(true);
    app.console.start(this.config.model);
    $('runStatusText').textContent = 'Running';
    try {
      const run = await runFlow(flow, new LLMClient(this.config), {
        signal: this.controller.signal,
        allowExpr: true,
        onEvent: (ev) => {
          if (['step:prompt', 'step:code', 'node:end', 'step:done'].includes(ev.type)) {
            app.graph.setActiveRunState(ev.nodeId || ev.step.nodeId, ev.edgeId);
          }
          if (['step:done', 'node:end'].includes(ev.type)) app.console.addStep(ev.step);
          if (ev.failedStep) app.console.addStep(ev.failedStep);
        },
      });
      app.console.end(run, () => this.model(true));
    } catch (err) {
      app.console.end({ status: 'error', stopReason: err.message });
    } finally {
      app.graph.setActiveRunState(null, null);
      app.lock(false);
      this.controller = null;
    }
  }
  batch() {
    const modal = dialog(
      section(
        'Batch benchmark',
        `
      <p>${esc(this.app.flow.name)} · ${esc(this.config.baseUrl)}</p>
      <form id="batchForm"><fieldset id="batchFields">
        <label for="batchModels">Model IDs, one per line</label><textarea id="batchModels" rows="4" required>${esc(this.config.model)}</textarea>
        <div class="pair"><div><label for="batchRepeats">Repeats per model</label><input type="number" id="batchRepeats" value="3" min="1" max="20" required></div>
        <div><label for="batchConcurrency">Concurrency</label><input type="number" id="batchConcurrency" value="2" min="1" max="10" required></div></div>
      </fieldset></form>
      <p role="status" id="batchStatus"></p><progress id="batchBar" hidden></progress>
      <div id="batchResults"></div>`,
        `<button id="batchDownload" hidden>Export results</button>
      <button id="batchStop" hidden class="danger">Stop batch</button><button id="btnStartBatch" form="batchForm" class="primary">Start batch</button>`,
      ),
      true,
    );
    const models = $('batchModels'),
      status = $('batchStatus'),
      bar = $('batchBar'),
      start = $('btnStartBatch'),
      stop = $('batchStop');
    models.oninput = () => models.setCustomValidity('');
    const cancel = (e) => {
      if (this.controller) e.preventDefault();
    };
    modal.addEventListener('cancel', cancel);
    modal.addEventListener('close', () => modal.removeEventListener('cancel', cancel), { once: true });
    stop.onclick = () => this.controller?.abort();
    $('batchForm').onsubmit = async (e) => {
      e.preventDefault();
      if (this.controller) return;
      const ids = models.value
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!ids.length || ids.length !== new Set(ids).size) {
        models.setCustomValidity('Enter distinct model IDs, one per line.');
        models.reportValidity();
        return;
      }
      if (!this.app.trusted()) return;
      const repeats = Number($('batchRepeats').value),
        concurrency = Number($('batchConcurrency').value);
      const targets = ids.map((label) => ({
        label,
        client: new LLMClient({ ...this.config, model: label }),
      }));
      this.controller = new AbortController();
      const { signal } = this.controller;
      $('modalClose').disabled = $('batchFields').disabled = start.hidden = true;
      stop.hidden = bar.hidden = false;
      $('batchDownload').hidden = true;
      $('batchFailure')?.remove();
      $('batchResults').replaceChildren();
      bar.max = ids.length * repeats;
      bar.value = 0;
      status.textContent = 'Running 0 / ' + bar.max;
      let failure;
      try {
        const runs = await runBatch(structuredClone(this.app.flow), targets, {
          signal,
          allowExpr: true,
          repeats,
          concurrency,
          shouldStop: () => !!failure,
          onRunComplete: (run) => {
            if (run.errorCode === 'connection') failure ||= run;
            status.textContent = `Processed ${++bar.value} / ${bar.max}`;
          },
        });
        const summary = summarize(
          runs.filter((r) => r.status !== 'stopped' || r.stopReason !== 'stopped by user'),
        );
        status.textContent = `${signal.aborted || failure ? 'Stopped' : 'Complete'} · ${summary.total} / ${bar.max} runs · ${runs.filter((r) => r.status === 'error').length} errors`;
        $('batchResults').innerHTML =
          `<table><thead><tr><th>Model</th><th>Runs</th><th>Pass rate</th><th>Avg score</th><th>Retries</th><th>Errors</th><th>Avg time</th></tr></thead>
        <tbody>${summary.byModel.map((m) => `<tr><td>${esc(m.model)}</td><td>${m.runs}</td><td>${(100 * m.passRate).toFixed(1)}%</td><td>${m.avgScore.toFixed(2)}</td><td>${m.retries}</td><td>${m.errors}</td><td>${(m.avgDurationMs / 1000).toFixed(2)}s</td></tr>`).join('')}</tbody></table>`;
        if (failure) {
          const notice = document.createElement('p');
          notice.className = 'error';
          notice.textContent = failure.error + ' Export results before closing, then open Model connection.';
          status.after(notice);
          notice.id = 'batchFailure';
        }
        $('batchDownload').hidden = false;
        $('batchDownload').onclick = () => download({ summary, runs }, this.app.flow.name + ' results');
      } catch (err) {
        status.textContent = err.message;
      } finally {
        $('modalClose').disabled = $('batchFields').disabled = start.hidden = false;
        stop.hidden = true;
        this.controller = null;
      }
    };
  }
}
