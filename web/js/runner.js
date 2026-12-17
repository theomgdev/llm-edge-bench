import { LLMClient } from '../core/client.js';
import { runFlow, validateFlow } from '../core/engine.js';
import { $, dialog, section, esc } from './ui.js';
import { baseProblem, routeFor } from './endpoints.js';
import { editBatch } from './batch.js';
import { editConnection } from './connection.js';
import { restoreCredentials, preferenceKey, clearSessionKeys } from './credentials.js';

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
    this.config = {
      baseUrl: 'http://127.0.0.1:20128/v1',
      model: 'agy/gemini-3.1-flash-lite',
      apiKey: '',
      workerToken: '',
      storage: 'memory',
      testTokens: 64,
    };
    this.localProxy = document.querySelector('meta[name="local-proxy"]')?.content;
    this.config.proxy = this.localProxy;
    this.config.route = 'auto';
    this.configured = !!this.localProxy;
    this.ready = this.configure();
    window.addEventListener('storage', (event) => {
      if (event.key !== preferenceKey && event.key !== null) return;
      if (this.config.storage === 'memory' && !event.newValue) return;
      if (event.storageArea !== window.localStorage) return;
      clearSessionKeys();
      this.controller?.abort();
      Object.assign(this.config, {
        apiKey: '',
        workerToken: '',
        bridgeCode: '',
        vault: null,
        locked: false,
        storage: 'memory',
        needsKey: true,
      });
      this.configured = false;
      this.connectionChanged = true;
      this.label();
      if ($('connectionFields') && $('modalCard').open) $('modalCard').close();
    });
    $('btnModel').onclick = async () => {
      await this.ready;
      this.model();
    };
    $('btnRun').onclick = () => this.launch(false);
    this.batches = new Map();
    $('btnBatchModal').onclick = $('batchDock').onclick = () => {
      if (this.showBatch) return this.showBatch();
      return this.launch(true);
    };
    $('btnStop').onclick = () => this.controller?.abort();
  }
  async configure() {
    try {
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(preferenceKey) || 'null');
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
          testTokens:
            saved.testTokens === null || (Number.isSafeInteger(saved.testTokens) && saved.testTokens > 0)
              ? saved.testTokens
              : 64,
          route,
          proxy: routeFor(route, this.localProxy) === 'server' ? this.localProxy : undefined,
          workerUrl: route === 'worker' ? saved.workerUrl : '',
        });
        try {
          restoreCredentials(this.config, saved);
          if (saved.storage === 'memory' && ['session', 'device', 'vault'].includes(saved.preferredStorage))
            this.config.storage = saved.preferredStorage;
        } catch {
          this.config.storage = 'memory';
          this.config.needsKey = true;
        }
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
    $('modelLabel').textContent = this.config.locked
      ? 'Unlock vault'
      : this.configured
        ? this.config.model
        : 'Connect model';
    $('btnModel').title = this.configured
      ? `${this.config.model} · ${this.config.baseUrl}`
      : 'Choose a provider and model';
  }
  model(repair = false) {
    if (this.connectionChanged) {
      this.connectionChanged = false;
      this.ready = this.configure();
      this.configured = false;
      this.label();
    }
    editConnection(this, repair);
  }
  get needsConnection() {
    return !!(
      !this.configured ||
      this.config.locked ||
      baseProblem(this.config.baseUrl, !this.config.proxy) ||
      (this.config.needsKey && !this.config.apiKey) ||
      (this.config.route === 'bridge' && !this.config.bridgeCode) ||
      (this.config.route === 'worker' && (!this.config.workerUrl || !this.config.workerToken))
    );
  }
  async launch(batch) {
    await this.ready;
    const app = this.app;
    if (app.busy || this.controller || document.querySelector('dialog[open]')) return;
    if (!validateFlow(app.flow).ok) return audit(app.flow);
    if (this.needsConnection) return this.model();
    if (batch) return this.batch();
    if (!app.trusted()) return;
    this.controller = new AbortController();
    const flow = structuredClone(app.flow);
    app.lock(true);
    app.console.start(this.config.model, flow.settings.openingTurns);
    $('runStatusText').textContent = 'Running';
    try {
      const run = await runFlow(flow, new LLMClient(this.config), {
        signal: this.controller.signal,
        allowExpr: true,
        onEvent: (ev) => {
          if (ev.type === 'step:judge') $('runStatusText').textContent = 'Judging…';
          if (ev.type === 'step:done') $('runStatusText').textContent = 'Running';
          if (['step:prompt', 'step:code', 'node:end', 'step:done'].includes(ev.type)) {
            app.graph.setActiveRunState(ev.nodeId || ev.step.nodeId, ev.edgeId);
          }
          if (['step:done', 'node:end'].includes(ev.type)) app.console.addStep(ev.step);
          if (ev.failedStep) app.console.addStep(ev.failedStep);
        },
      });
      app.console.end(run, () => this.model(true), flow);
    } catch (err) {
      app.console.end({ status: 'error', stopReason: err.message });
    } finally {
      app.graph.setActiveRunState(null, null);
      app.lock(false);
      this.controller = null;
    }
  }
  batch() {
    editBatch(this);
  }
}
