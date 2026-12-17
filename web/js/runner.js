import { LLMClient, parsePairingCode } from '../core/client.js';
import { runFlow, runBatch, summarize, validateFlow } from '../core/engine.js';
import { $, dialog, section, esc, download } from './ui.js';
import { providers, baseProblem, isLocal, bridgeCommand } from './endpoints.js';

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
    this.config.proxy = document.querySelector('meta[name="local-proxy"]')?.content;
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
      if (saved?.baseUrl && !baseProblem(saved.baseUrl, false) && saved.model)
        Object.assign(this.config, {
          baseUrl: saved.baseUrl,
          model: saved.model,
          needsKey: !!saved.needsKey,
          bridge: !this.config.proxy && !!saved.bridge,
        });
      else if (this.config.proxy) {
        const data = await (await fetch('/api/config', { signal: AbortSignal.timeout(4000) })).json();
        if (data.serverBaseUrl) this.config.baseUrl = data.serverBaseUrl;
      }
    } catch {
      /* Keep the editable defaults available offline. */
    }
    this.label();
  }
  label() {
    $('modelLabel').textContent = this.config.model;
    $('btnModel').title = `${this.config.model} · ${this.config.baseUrl}`;
  }
  model(repair = false) {
    const { baseUrl, apiKey, model, proxy } = this.config;
    const modal = dialog(
      section(
        'Model connection',
        `
      ${proxy ? '<p>Local proxy · server keys apply only to the configured API.</p>' : ''}
      <p id="restoreNotice" class="connection-note" hidden></p>
      <label for="provider">Provider</label>
      <select id="provider">
        <option value="">Custom · OpenAI compatible</option>
        ${providers.map(([name, base]) => `<option value="${esc(base)}">${esc(name)}</option>`).join('')}
      </select>
      <small id="providerHint"></small>
      <label for="apiBaseUrl">OpenAI-compatible base URL</label>
      <input id="apiBaseUrl" type="url" required value="${esc(baseUrl)}" spellcheck="false">
      ${
        proxy
          ? ''
          : `
      <label for="connectionMode">Connection</label>
      <select id="connectionMode">
        <option value="direct">Direct from this browser</option>
        <option value="bridge">Local bridge · for CORS issues</option>
      </select>
      <details id="corsHelp" class="connection-note" ${repair ? 'open' : ''}>
        <summary>Troubleshoot browser access</summary>
        <p>If you control the API, allow <strong>${esc(location.origin)}</strong>. Check that OPTIONS and POST both return <code>Access-Control-Allow-Origin</code>. A successful model list only tests GET.</p>
        <p>If you cannot change CORS, choose Local bridge or run the workbench locally with <code>npm start</code>.</p>
        <p id="localHelp">Check local network permission in your browser and try your gateway API key.</p>
      </details>
      <div id="bridgeHelp" class="connection-note" hidden>
        <strong>Pair with your computer</strong>
        <ol>
          <li><a href="./bridge.mjs" download="bridge.mjs">Download bridge.mjs</a> and install <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">Node.js 18+</a>.</li>
          <li>In the download folder, run <code id="bridgeCommand"></code></li>
          <li>Check the site and API shown in the terminal. Keep it open and paste the code below. Allow local network access if prompted.</li>
        </ol>
        <label for="pairingCode">Pairing code <small>Expires when the bridge stops</small></label>
        <input id="pairingCode" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the full code">
      </div>`
      }
      <label for="apiKey">API key <small>Cleared on reload</small></label>
      <div class="row"><input id="apiKey" type="password" autocomplete="off" spellcheck="false"><button id="btnToggleApiKey">Show</button></div>
      <small id="keyState" role="status"></small>
      <label for="modelInput">Model ID</label>
      <div class="row"><input id="modelInput" list="modelsDataList" required value="${esc(model)}">
      <datalist id="modelsDataList"></datalist><button id="btnFetchModels">Find models</button></div>
      <p id="discovery" role="status"></p>`,
        '<button id="saveConnection" class="primary">Save connection</button>',
      ),
    );
    const key = $('apiKey'),
      url = $('apiBaseUrl'),
      input = $('modelInput'),
      fetchBtn = $('btnFetchModels'),
      status = $('discovery');
    const mode = $('connectionMode'),
      code = $('pairingCode'),
      provider = $('provider');
    const bridging = () => mode?.value === 'bridge';
    key.value = apiKey;
    if (mode) {
      mode.value = this.config.bridge ? 'bridge' : 'direct';
      code.value = this.config.bridgeCode || '';
    }
    const updateRoute = () => {
      const problem = baseProblem(url.value.trim(), !proxy);
      const endpoint = !problem && new URL(url.value.trim());
      const target = endpoint && endpoint.href.replace(/\/+$/, '');
      const preset = providers.find(([, base]) => base === target);
      provider.value = preset?.[1] || '';
      $('providerHint').textContent =
        problem || preset?.[2] || 'Requires an OpenAI-compatible Chat Completions endpoint.';
      $('providerHint').classList.toggle('error', !!problem);
      const missing = [];
      if (this.config.needsKey && !apiKey && target === baseUrl && !key.value.trim()) missing.push('API key');
      if (this.config.bridge && bridging() && !code.value.trim()) missing.push('pairing code');
      $('restoreNotice').hidden = !missing.length;
      $('restoreNotice').textContent =
        `Re-enter your ${missing.join(' and ')} to restore this connection. Secrets are cleared on reload.`;
      if (!mode) return;
      const local = endpoint && isLocal(endpoint);
      $('keyState').textContent = key.value.trim()
        ? 'A Bearer token will be sent to this API.'
        : 'No API key will be sent from this tab.';
      if (endpoint && !local && !key.value.trim())
        $('keyState').textContent += bridging()
          ? ' To keep keys out of the browser, set EDGE_BRIDGE_API_KEY in the terminal and append --use-env-key to the command.'
          : ' Prefer Local bridge with a terminal key for hosted providers.';
      $('bridgeHelp').hidden = !bridging();
      $('corsHelp').hidden = bridging();
      $('localHelp').hidden = !local;
      if (!bridging()) return;
      $('bridgeCommand').textContent =
        (target && bridgeCommand(target, location.origin)) || 'Enter a valid base URL above.';
    };
    updateRoute();
    let discovery;
    modal.addEventListener(
      'close',
      () => {
        discovery?.abort();
        key.value = '';
        if (code) code.value = '';
      },
      { once: true },
    );
    const invalidate = () => {
      discovery?.abort();
      $('modelsDataList').replaceChildren();
      fetchBtn.disabled = false;
      status.textContent = '';
      status.classList.remove('error');
      updateRoute();
    };
    url.oninput = () => {
      key.value = '';
      if (code) code.value = '';
      invalidate();
      url.setCustomValidity('');
    };
    provider.onchange = () => {
      url.value = provider.value;
      input.value = '';
      url.oninput();
      if (!url.value) url.focus();
    };
    key.oninput = invalidate;
    if (mode) {
      mode.onchange = code.oninput = () => {
        code.setCustomValidity('');
        url.setCustomValidity('');
        invalidate();
      };
    }
    $('btnToggleApiKey').onclick = (e) => {
      key.type = key.type === 'password' ? 'text' : 'password';
      e.currentTarget.textContent = key.type === 'password' ? 'Show' : 'Hide';
    };
    const valid = () => {
      url.setCustomValidity(baseProblem(url.value.trim(), !proxy));
      if (!url.reportValidity()) return false;
      if (!bridging()) return true;
      code.setCustomValidity(
        parsePairingCode(code.value.trim()) ? '' : 'Paste the full pairing code from the terminal.',
      );
      return code.reportValidity();
    };
    const settings = () => ({
      baseUrl: new URL(url.value.trim()).href.replace(/\/+$/, ''),
      apiKey: key.value.trim(),
      bridgeCode: bridging() ? code.value.trim() : '',
      proxy,
    });
    fetchBtn.onclick = async () => {
      if (!valid()) return;
      invalidate();
      discovery = new AbortController();
      const { signal } = discovery;
      fetchBtn.disabled = true;
      status.textContent = 'Looking for models…';
      try {
        const models = await new LLMClient({
          ...settings(),
          timeoutMs: 15000,
        }).listModels(signal);
        if (signal.aborted) return;
        $('modelsDataList').replaceChildren(...models.map((m) => new Option(m, m)));
        status.textContent = models.length
          ? 'Model list received. Chat access is still untested.'
          : 'No models returned. Enter an ID manually.';
        if (models.length) {
          const select = document.createElement('select');
          select.setAttribute('aria-label', 'Discovered models');
          select.add(new Option(`${models.length} models found`, ''));
          models.forEach((m) => select.add(new Option(m, m)));
          select.onchange = () => {
            if (select.value) input.value = select.value;
          };
          status.append(select);
        }
      } catch (e) {
        if (!signal.aborted) {
          status.classList.add('error');
          status.textContent = e.message;
          if (mode && !bridging() && e.code === 'connection' && !e.status) $('corsHelp').open = true;
          status.scrollIntoView({ block: 'nearest' });
        }
      } finally {
        if (!signal.aborted) fetchBtn.disabled = false;
      }
    };
    $('saveConnection').onclick = () => {
      input.value = input.value.trim();
      if (!valid() || !input.reportValidity()) return;
      const config = settings();
      const values = {
        baseUrl: config.baseUrl,
        model: input.value,
        needsKey: !!config.apiKey,
        bridge: bridging(),
      };
      Object.assign(this.config, config, values);
      try {
        localStorage.setItem('edge_connection', JSON.stringify(values));
      } catch {
        /* Session only. */
      }
      this.label();
      modal.close();
    };
  }
  async launch(batch) {
    await this.ready;
    const app = this.app;
    if (app.busy || $('modalCard').open) return;
    if (!validateFlow(app.flow).ok) return audit(app.flow);
    if (
      baseProblem(this.config.baseUrl, !this.config.proxy) ||
      (this.config.needsKey && !this.config.apiKey) ||
      (this.config.bridge && !this.config.bridgeCode)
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
