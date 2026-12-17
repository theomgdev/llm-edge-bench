import { LLMClient, parsePairingCode, workerOrigin } from '../core/client.js';
import { providers, baseProblem, isLocal, bridgeCommand, cloudTarget, routeFor } from './endpoints.js';
import { $, dialog, section, esc, icon } from './ui.js';

const source = 'https://github.com/theomgdev/llm-edge-bench/tree/master/worker';
const deploy = 'https://deploy.workers.cloudflare.com/?url=' + source;

function connectionForm(config, localProxy, repair) {
  return `<div class="connection-form">
    <p id="restoreNotice" class="connection-note" hidden></p>
    <div class="pair">
      <div><label for="provider">Provider</label>
      <select id="provider"><option value="">Custom API</option>
      ${providers.map(([name, base]) => `<option value="${esc(base)}">${esc(name)}</option>`).join('')}</select></div>
      <div><label for="connectionMode">Connection</label>
      <select id="connectionMode">
        <option value="auto">Auto · recommended</option>
        <option value="direct">Direct</option>
        ${localProxy ? '<option value="server">Local server</option>' : ''}
        <option value="bridge">Local bridge</option>
        <option value="worker">Cloudflare Worker</option>
      </select></div>
    </div>
    <div class="route-preview">${icon('model')} <span id="routePreview" role="status"></span></div>
    <div id="connectionBody">
    <div class="connection-base">
    <label for="apiBaseUrl">API base URL <small>OpenAI compatible</small></label>
    <input id="apiBaseUrl" type="url" required value="${esc(config.baseUrl)}" spellcheck="false" aria-describedby="providerHint" placeholder="https://api.example.com/v1">
    <small id="providerHint"></small>
    <details id="corsHelp" class="connection-note" ${repair ? 'open' : ''}>
      <summary>Browser access &amp; CORS</summary>
      <p>Allow <strong>${esc(location.origin)}</strong> on the API. Both OPTIONS and POST must return <code>Access-Control-Allow-Origin</code>. Model discovery only tests GET.</p>
      <p id="localHelp">Check local network permission and your gateway key. Local bridge can reach services on this device.</p>
      <p id="remoteHelp">For remote APIs, use your own Cloudflare Worker or a local bridge. Check the provider logs before retrying.</p>
      <div class="actions">
        <button id="useBridge">Use local bridge</button>
        <button id="useWorker">Use Cloudflare</button>
      </div>
      <p>To run everything locally, use <code>npm start</code> in the project folder.</p>
    </details>
    </div>
    <div id="bridgeHelp" class="connection-note" hidden>
      <strong>Pair with your computer</strong>
      <ol>
        <li><a href="./bridge.mjs" download="bridge.mjs">Download bridge.mjs</a> and install <a href="https://nodejs.org/en/download" target="_blank" rel="noreferrer">Node.js 18+</a>.</li>
        <li>In the download folder, run <code id="bridgeCommand"></code></li>
        <li>Verify the site and API in the terminal. Leave it open, paste the code and allow local network access if prompted.</li>
      </ol>
      <label for="pairingCode">Pairing code <small>Expires when the bridge stops</small></label>
      <input id="pairingCode" type="password" autocomplete="off" spellcheck="false" placeholder="Paste the full code">
    </div>
    <div id="workerHelp" class="connection-note" hidden>
      <p id="workerProblem" class="error" role="alert"></p>
      <div id="workerFields">
        <div class="pair">
          <div><label for="workerUrl">Your Worker URL</label>
          <input type="url" id="workerUrl" placeholder="https://…workers.dev" autocomplete="off" spellcheck="false"></div>
          <div><label for="workerToken">Worker token</label>
          <input type="password" id="workerToken" placeholder="WORKER_TOKEN" autocomplete="off" spellcheck="false"></div>
        </div>
        <p>Only use a Worker you trust. It receives prompts, responses and any API key you enter.</p>
        <div class="row"><button id="checkWorker">Check Worker</button><small>No model call or provider key</small></div>
        <div id="workerResult" role="status"></div>
        <details id="workerSetup">
          <summary>Set up a personal Worker</summary>
          <ol>
            <li><button id="generateToken">Generate &amp; copy token</button> <span id="copyStatus" role="status"></span></li>
            <li><a href="${deploy}" target="_blank" rel="noreferrer">Deploy to Cloudflare</a> or <a href="${source}" target="_blank" rel="noreferrer">view the source</a>. Set <code>WORKER_TOKEN</code> as a secret and <code>ALLOWED_ORIGIN</code> to <strong>${esc(location.origin)}</strong>.</li>
            <li>Paste your deployment URL above and check the Worker.</li>
          </ol>
          <p>For a custom API, set <code>API_BASE</code> to its exact HTTPS base URL. To keep the provider key in Cloudflare, also set <code>PROVIDER_KEY</code> as a secret and leave API key blank.</p>
        </details>
      </div>
    </div>
    <div class="connection-credentials">
    <label for="apiKey">API key <small>Cleared on reload</small></label>
    <div class="row"><input id="apiKey" type="password" autocomplete="off" spellcheck="false"><button id="btnToggleApiKey">Show</button></div>
    <small id="keyState" role="status"></small>
    <label for="modelInput">Model ID</label>
    <div class="row"><input id="modelInput" list="modelsDataList" required value="${esc(config.model)}" placeholder="Enter an ID or find models">
    <datalist id="modelsDataList"></datalist><button id="btnFetchModels">Find models</button></div>
    <div id="discovery" role="status"></div>
    </div></div>
  </div>`;
}

export function editConnection(runner, repair) {
  const { config, localProxy } = runner;
  const modal = dialog(
    section(
      'Model connection',
      connectionForm(config, localProxy, repair),
      '<button id="cancelConnection">Cancel</button><button id="saveConnection" class="primary">Save connection</button>',
    ),
  );
  $('cancelConnection').onclick = () => modal.close();
  const provider = $('provider'),
    mode = $('connectionMode'),
    url = $('apiBaseUrl'),
    key = $('apiKey'),
    code = $('pairingCode'),
    input = $('modelInput'),
    fetchBtn = $('btnFetchModels'),
    status = $('discovery'),
    worker = $('workerUrl'),
    token = $('workerToken'),
    check = $('checkWorker'),
    report = $('workerResult');
  const route = () => routeFor(mode.value, localProxy);
  key.value = config.apiKey;
  code.value = config.bridgeCode || '';
  worker.value = config.workerUrl || '';
  token.value = config.workerToken || '';
  mode.value = config.route;
  let pending;
  let tokenOrigin = workerOrigin(worker.value);

  function update() {
    const via = route();
    modal.classList.toggle('wide', via === 'bridge' || via === 'worker');
    const problem = baseProblem(url.value.trim(), via !== 'server');
    const endpoint = !problem && new URL(url.value.trim());
    const target = endpoint && endpoint.href.replace(/\/+$/, '');
    const local = endpoint && isLocal(endpoint);
    const cloud = cloudTarget(endpoint);
    const preset = providers.find(([, base]) => base === target);
    provider.value = preset?.[1] || '';
    $('providerHint').textContent =
      problem || preset?.[2] || 'Use an OpenAI-compatible Chat Completions endpoint.';
    $('providerHint').classList.toggle('error', !!problem);
    const missing = [];
    if (config.needsKey && !config.apiKey && !key.value.trim() && target === config.baseUrl)
      missing.push('API key');
    if (config.route === 'bridge' && via === 'bridge' && !code.value.trim()) missing.push('pairing code');
    if (config.route === 'worker' && via === 'worker' && !token.value.trim()) missing.push('Worker token');
    $('restoreNotice').hidden = !missing.length;
    $('restoreNotice').textContent = `Re-enter your ${missing.join(' and ')}. Secrets are cleared on reload.`;
    $('bridgeHelp').hidden = via !== 'bridge';
    $('workerHelp').hidden = via !== 'worker';
    $('workerFields').hidden = !cloud;
    $('workerProblem').textContent = cloud
      ? ''
      : 'Cloudflare needs a public HTTPS API. For a server on this computer, choose Local bridge.';
    $('corsHelp').hidden = via !== 'direct';
    $('localHelp').hidden = !local;
    $('remoteHelp').hidden = !!local;
    $('useWorker').hidden = !cloud;
    const hop = {
      direct: '',
      bridge: 'Local bridge → ',
      worker: (workerOrigin(worker.value) ? new URL(worker.value).host : 'Cloudflare Worker') + ' → ',
      server: 'Local server → ',
    };
    $('routePreview').textContent =
      via === 'worker' && !cloud
        ? 'Cloudflare needs a public API'
        : `Browser → ${hop[via]}${endpoint?.host || 'API'}`;
    $('keyState').textContent = key.value.trim()
      ? 'A Bearer token will be sent to the selected API.'
      : via === 'server'
        ? 'A server key is used only for its configured API.'
        : via === 'worker'
          ? 'Leave blank if your Worker stores the provider key.'
          : via === 'bridge'
            ? 'No API key will be sent from this tab. Use EDGE_BRIDGE_API_KEY with --use-env-key for a terminal key.'
            : 'No API key will be sent.' +
              (cloud ? ' To keep keys out of this tab, use a bridge or Worker.' : '');
    if (via === 'bridge')
      $('bridgeCommand').textContent =
        (target && bridgeCommand(target, location.origin)) || 'Check your base URL.';
  }
  update();
  modal.addEventListener(
    'close',
    () => {
      pending?.abort();
      key.value = code.value = token.value = '';
    },
    { once: true },
  );

  function invalidate() {
    pending?.abort();
    $('modelsDataList').replaceChildren();
    fetchBtn.disabled = check.disabled = false;
    for (const field of [url, key, worker, code, token]) field.setCustomValidity('');
    for (const el of [status, report]) {
      el.textContent = '';
      el.classList.remove('error');
    }
    update();
  }
  url.oninput = () => {
    key.value = code.value = '';
    invalidate();
  };
  provider.onchange = () => {
    url.value = provider.value;
    input.value = '';
    url.oninput();
    if (!url.value) url.focus();
  };
  mode.onchange = () => {
    if (route() === 'worker') key.value = '';
    invalidate();
  };
  $('useBridge').onclick = () => {
    mode.value = 'bridge';
    mode.onchange();
    code.focus();
  };
  $('useWorker').onclick = () => {
    mode.value = 'worker';
    mode.onchange();
    worker.focus();
  };
  worker.oninput = () => {
    if (tokenOrigin && workerOrigin(worker.value) !== tokenOrigin) {
      token.value = '';
      $('copyStatus').textContent = '';
    }
    if (tokenOrigin) tokenOrigin = workerOrigin(worker.value);
    key.value = '';
    invalidate();
  };
  code.oninput = key.oninput = invalidate;
  token.oninput = () => {
    tokenOrigin = workerOrigin(worker.value);
    $('copyStatus').textContent = '';
    invalidate();
  };
  $('btnToggleApiKey').onclick = (e) => {
    key.type = key.type === 'password' ? 'text' : 'password';
    e.currentTarget.textContent = key.type === 'password' ? 'Show' : 'Hide';
  };
  $('generateToken').onclick = async () => {
    if (token.value && !confirm('Replace the token in this tab? Update WORKER_TOKEN in Cloudflare to match.'))
      return;
    const generated = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    token.value = generated;
    tokenOrigin = workerOrigin(worker.value);
    invalidate();
    const feedback = $('copyStatus');
    try {
      await navigator.clipboard.writeText(generated);
      feedback.textContent = 'Copied and filled in. Save this token privately for future sessions.';
    } catch {
      token.type = 'text';
      token.focus();
      token.select();
      feedback.textContent = 'Copy the selected token and keep it private.';
      token.onblur = () => {
        token.type = 'password';
      };
    }
  };

  function valid(checkOnly = false) {
    const via = route();
    url.setCustomValidity(baseProblem(url.value.trim(), via !== 'server'));
    if (!url.reportValidity()) return false;
    if (via === 'bridge') {
      code.setCustomValidity(
        parsePairingCode(code.value.trim()) ? '' : 'Paste the full pairing code from the terminal.',
      );
      if (!code.reportValidity()) return false;
    }
    if (via === 'worker') {
      if (!cloudTarget(new URL(url.value.trim()))) {
        mode.focus();
        return false;
      }
      worker.setCustomValidity(
        workerOrigin(worker.value.trim())
          ? ''
          : 'Use your HTTPS Worker origin without a path, credentials or query.',
      );
      token.setCustomValidity(
        /^[\x21-\x7e]{24,}$/.test(token.value.trim())
          ? ''
          : 'Use the private Worker token, at least 24 characters.',
      );
      if (!worker.reportValidity() || !token.reportValidity()) return false;
      tokenOrigin = workerOrigin(worker.value);
      if (!checkOnly && key.value.trim() === token.value.trim()) {
        key.setCustomValidity('Use a separate provider API key or leave this blank.');
        return key.reportValidity();
      }
    }
    return true;
  }

  const settings = () => ({
    baseUrl: new URL(url.value.trim()).href.replace(/\/+$/, ''),
    apiKey: key.value.trim(),
    bridgeCode: route() === 'bridge' ? code.value.trim() : '',
    workerUrl: route() === 'worker' ? workerOrigin(worker.value.trim()) : '',
    workerToken: route() === 'worker' ? token.value.trim() : '',
    proxy: route() === 'server' ? localProxy : undefined,
  });
  async function lookup(checkOnly) {
    if (!valid(checkOnly)) return;
    invalidate();
    pending = new AbortController();
    const { signal } = pending;
    check.disabled = fetchBtn.disabled = true;
    const output = checkOnly ? report : status;
    output.textContent = checkOnly ? 'Checking Worker…' : 'Looking for models…';
    try {
      const client = new LLMClient({ ...settings(), timeoutMs: 15000 });
      if (checkOnly) {
        const stored = await client.checkWorker(signal);
        if (!signal.aborted)
          report.textContent = stored
            ? 'Worker ready. Leave API key blank.'
            : 'Worker ready. Enter your provider key if required.';
        return;
      }
      const models = await client.listModels(signal);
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
        output.classList.add('error');
        output.textContent = e.message;
        if (route() === 'direct' && e.code === 'connection' && !e.status) $('corsHelp').open = true;
      }
    } finally {
      if (!signal.aborted) {
        fetchBtn.disabled = check.disabled = false;
        output.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  check.onclick = () => lookup(true);
  fetchBtn.onclick = () => lookup(false);
  $('saveConnection').onclick = () => {
    input.value = input.value.trim();
    if (!valid() || !input.reportValidity()) return;
    const current = settings();
    const values = {
      baseUrl: current.baseUrl,
      model: input.value,
      needsKey: !!current.apiKey,
      route: mode.value,
      workerUrl: current.workerUrl,
    };
    Object.assign(config, current, values);
    runner.configured = true;
    try {
      localStorage.setItem('edge_connection', JSON.stringify(values));
    } catch {
      /* Session only. */
    }
    runner.label();
    modal.close();
  };
}
