import { LLMClient, parsePairingCode, workerOrigin } from '../core/client.js';
import { providers, baseProblem, isLocal, isLan, bridgeCommand, cloudTarget, routeFor } from './endpoints.js';
import { $, dialog, section, esc, icon } from './ui.js';
import { clearCredentials, commitCredentials, prepareCredentials, scopeOf, unseal } from './credentials.js';

const source = 'https://github.com/theomgdev/llm-edge-bench/tree/master/worker';
const deploy = 'https://deploy.workers.cloudflare.com/?url=' + source;

function connectionForm(config, localProxy, repair) {
  return `<div class="connection-form">
    <div id="unlockPanel" class="connection-note" hidden>
      <strong>Encrypted vault locked</strong>
      <p>${esc(config.model)} · ${esc(config.baseUrl)}</p>
      <p>Unlock your saved credentials for this tab. Your passphrase stays on this device.</p>
      <label for="unlockPassword">Vault passphrase</label>
      <div class="row"><input type="password" id="unlockPassword" autocomplete="off"><button id="unlockVault">Unlock</button></div>
    </div>
    <div class="row key-tools">
      <button id="lockVault" hidden>Lock vault</button><button class="danger" id="forgetKeys" hidden>Forget keys</button>
    </div>
    <p id="vaultStatus" role="alert" class="error"></p>
    <fieldset id="connectionFields">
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
        <p>The Worker receives prompts, responses and any API key you enter.</p>
        <div class="row"><button id="checkWorker">Check Worker</button><small>No model call or provider key</small></div>
        <div id="workerResult" role="status"></div>
        <details id="workerSetup">
          <summary>Set up a personal Worker</summary>
          <ol>
            <li><button id="generateToken">Generate &amp; copy token</button> <button id="undoToken" hidden>Undo</button> <span id="copyStatus" role="status"></span></li>
            <li><a href="${deploy}" target="_blank" rel="noreferrer">Deploy to Cloudflare</a> or <a href="${source}" target="_blank" rel="noreferrer">view the source</a>. Set <code>WORKER_TOKEN</code> as a secret and <code>ALLOWED_ORIGIN</code> to <strong>${esc(location.origin)}</strong>.</li>
            <li>Paste your deployment URL above and check the Worker.</li>
          </ol>
          <p>For a custom API, set <code>API_BASE</code> to its exact HTTPS base URL. To keep the provider key in Cloudflare, also set <code>PROVIDER_KEY</code> as a secret and leave API key blank.</p>
        </details>
      </div>
    </div>
    <div class="connection-credentials">
    <label for="apiKey">API key</label>
    <div class="row"><input id="apiKey" type="password" autocomplete="off" spellcheck="false"><button id="btnToggleApiKey">Show</button></div>
    <small id="keyState" role="status"></small>
    <label for="keyStorage">Remember credentials</label>
    <select id="keyStorage" aria-describedby="storageHint">
      <option value="memory">Memory only · default</option>
      <option value="session">This tab · keep on reload</option>
      <option value="device">This device · unencrypted</option>
      <option value="vault">Encrypted vault · passphrase</option>
    </select>
    <small id="storageHint"></small>
    <div id="vaultFields" class="connection-note" hidden>
      <label for="vaultPassword">New passphrase <small id="vaultStrength" role="status"></small></label>
      <input type="password" autocomplete="new-password" id="vaultPassword">
      <label for="vaultRepeat">Confirm passphrase</label>
      <input type="password" autocomplete="new-password" id="vaultRepeat">
      <small>A lost passphrase cannot be recovered.</small>
    </div>
    <label for="modelInput">Model ID</label>
    <div class="row"><input id="modelInput" list="modelsDataList" required value="${esc(config.model)}" placeholder="Enter an ID or find models">
    <datalist id="modelsDataList"></datalist><button id="btnFetchModels">Find models</button></div>
    <div id="discovery" role="status"></div>
    <div id="testOptions" class="actions">
      <button id="checkAccess" title="Check the /models endpoint">Check access</button>
      <button id="testModel" title="Send a short prompt to the selected model">Test model</button>
      <button id="stopTest" hidden>Stop</button>
    </div>
    <p id="probeResult" role="status"></p>
    <details><summary>Test options</summary>
      <label for="testTokens">Output tokens per model test</label>
      <input id="testTokens" type="number" min="1" placeholder="Provider default" value="${esc(config.testTokens)}">
      <small>Also applies to Batch → Test models.</small>
    </details>
    </div></div>
    </fieldset>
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
  const storage = $('keyStorage'),
    password = $('vaultPassword'),
    repeat = $('vaultRepeat'),
    unlock = $('unlockPassword'),
    warning = $('vaultStatus'),
    fields = $('connectionFields'),
    save = $('saveConnection'),
    access = $('checkAccess'),
    probe = $('testModel'),
    stop = $('stopTest'),
    probeResult = $('probeResult');
  storage.value = config.storage;
  const issue = (message) => {
    warning.textContent = message;
    warning.scrollIntoView({ block: 'nearest' });
  };
  let busy = false;
  const lockedUI = () => {
    $('unlockPanel').hidden = !config.locked;
    fields.disabled = save.disabled = !!config.locked;
    fields.hidden = save.hidden = !!config.locked;
    $('lockVault').hidden = !config.vault || config.locked;
    $('forgetKeys').hidden = !(
      config.vault ||
      config.locked ||
      config.apiKey ||
      config.workerToken ||
      config.storage !== 'memory'
    );
    if (config.locked) unlock.focus();
  };
  let pending;
  const testTokens = $('testTokens');
  const tokenLimit = () => (testTokens.value === '' ? null : testTokens.valueAsNumber);
  function validLimit() {
    testTokens.setCustomValidity(
      testTokens.value && !Number.isSafeInteger(testTokens.valueAsNumber) ? 'Enter a whole number.' : '',
    );
    if (testTokens.validity.valid) return true;
    testTokens.closest('details').open = true;
    return testTokens.reportValidity();
  }
  testTokens.oninput = () => testTokens.setCustomValidity('');
  const strength = () => {
    const length = password.value.trim().length;
    $('vaultStrength').textContent = !length
      ? ''
      : length < 8
        ? 'Short · consider a longer phrase'
        : length < 12
          ? '8–11 characters'
          : '12+ characters';
  };
  password.oninput = strength;
  // A draft stays inside this dialog. Restore keys only for the exact API and route.
  const drafts = new Map();
  function destination() {
    try {
      const target = new URL(url.value.trim()).href.replace(/\/+$/, '');
      const relay = route() === 'worker' ? workerOrigin(worker.value) : '';
      if (route() === 'worker' && !relay) return null;
      return JSON.stringify([target, route(), relay]);
    } catch {
      return null;
    }
  }
  let activeTarget = destination();
  let undoToken;
  function resetUndo() {
    undoToken = undefined;
    $('undoToken').hidden = true;
    $('copyStatus').textContent = '';
  }
  function changeTarget() {
    const next = destination();
    if (activeTarget !== next) {
      if (activeTarget)
        drafts.set(activeTarget, {
          key: key.value,
          code: code.value,
          token: token.value,
          storage: storage.value,
        });
      const draft = drafts.get(next);
      key.value = draft?.key || '';
      code.value = draft?.code || '';
      token.value = draft?.token || (!activeTarget && route() === 'worker' ? token.value : '');
      key.type = token.type = 'password';
      $('btnToggleApiKey').textContent = 'Show';
      storage.value = draft?.storage || 'memory';
      password.value = repeat.value = '';
      strength();
      resetUndo();
      activeTarget = next;
    }
    invalidate();
  }

  function update() {
    const via = route();
    modal.classList.toggle('wide', !config.locked && (via === 'bridge' || via === 'worker'));
    const problem = baseProblem(url.value.trim(), via !== 'server');
    const endpoint = !problem && new URL(url.value.trim());
    const target = endpoint && endpoint.href.replace(/\/+$/, '');
    const local = endpoint && (isLocal(endpoint) || isLan(endpoint));
    const cloud = cloudTarget(endpoint);
    const preset = providers.find(([, base]) => base === target);
    const vault = storage.value === 'vault';
    $('vaultFields').hidden = !vault || config.locked;
    $('storageHint').textContent =
      {
        memory: 'Cleared on reload.',
        session: 'Unencrypted until this tab closes.',
        device: 'Scripts on this site can read saved keys.',
        vault: config.vault
          ? 'Locked on reload. Leave passphrase fields empty to keep unchanged keys.'
          : 'Encrypted on this device. Unlock after reload.',
      }[storage.value] +
      (via === 'worker'
        ? ' Includes the Worker token.'
        : via === 'bridge'
          ? ' Pairing codes stay in memory.'
          : '');
    provider.value = preset?.[1] || '';
    $('providerHint').textContent =
      problem ||
      preset?.[2] ||
      (endpoint && isLan(endpoint) && endpoint.protocol === 'http:'
        ? 'Private network · HTTP. Use Local bridge if the browser blocks access.'
        : '');
    $('providerHint').classList.toggle('error', !!problem);
    const missing = [];
    if (config.needsKey && !config.apiKey && !key.value.trim() && target === config.baseUrl)
      missing.push('API key');
    if (config.route === 'bridge' && via === 'bridge' && !code.value.trim()) missing.push('pairing code');
    if (config.route === 'worker' && via === 'worker' && !token.value.trim()) missing.push('Worker token');
    $('restoreNotice').hidden = !missing.length || config.locked;
    $('restoreNotice').textContent = `Re-enter your ${missing.join(' and ')} to restore this connection.`;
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
      ? ''
      : via === 'server'
        ? 'A server key is used only for its configured API.'
        : via === 'worker'
          ? 'Leave blank if your Worker stores the provider key.'
          : via === 'bridge'
            ? 'No API key will be sent from this tab. Use EDGE_BRIDGE_API_KEY with --use-env-key for a terminal key.'
            : 'No API key will be sent.';
    if (via === 'bridge')
      $('bridgeCommand').textContent =
        (target && bridgeCommand(target, location.origin)) || 'Check your base URL.';
  }
  update();
  lockedUI();
  modal.addEventListener(
    'close',
    () => {
      pending?.abort();
      drafts.clear();
      undoToken = undefined;
      key.value = code.value = token.value = password.value = repeat.value = unlock.value = '';
    },
    { once: true },
  );

  function clearProbe() {
    pending?.abort();
    pending = null;
    fetchBtn.disabled = check.disabled = access.disabled = probe.disabled = false;
    stop.hidden = true;
    probeResult.textContent = '';
    probeResult.classList.remove('error');
  }
  function invalidate() {
    clearProbe();
    $('modelsDataList').replaceChildren();
    for (const field of [url, key, worker, code, token]) field.setCustomValidity('');
    for (const el of [status, report]) {
      el.textContent = '';
      el.classList.remove('error');
    }
    update();
  }
  url.oninput = changeTarget;
  provider.onchange = () => {
    url.value = provider.value;
    input.value = '';
    url.oninput();
    if (!url.value) url.focus();
  };
  mode.onchange = changeTarget;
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
  worker.oninput = changeTarget;
  storage.onchange = () => {
    password.value = repeat.value = '';
    strength();
    update();
  };
  $('unlockVault').onclick = async () => {
    if (busy) return;
    busy = true;
    const button = $('unlockVault');
    button.disabled = true;
    try {
      const secrets = await unseal(config.vault, unlock.value, scopeOf(config));
      if (!modal.open || !fields.isConnected) return;
      Object.assign(config, secrets, { locked: false, needsKey: !!secrets.apiKey });
      key.value = config.apiKey;
      token.value = config.workerToken;
      unlock.value = '';
      warning.textContent = '';
      lockedUI();
      invalidate();
      runner.label();
    } catch (e) {
      if (modal.open && fields.isConnected) issue(e.message);
    } finally {
      busy = false;
      button.disabled = false;
    }
  };
  unlock.onkeydown = (e) => {
    if (e.key === 'Enter') $('unlockVault').click();
  };
  $('lockVault').onclick = () => {
    if (busy) return;
    Object.assign(config, { locked: true, apiKey: '', workerToken: '', bridgeCode: '' });
    runner.label();
    modal.close();
  };
  $('forgetKeys').onclick = () => {
    if (
      busy ||
      !confirm(
        'Remove saved credentials for this connection, including the encrypted vault? Keep a backup of your keys first.',
      )
    )
      return;
    try {
      clearCredentials(config);
      runner.label();
      modal.close();
    } catch (e) {
      issue(e.message);
    }
  };
  code.oninput = key.oninput = invalidate;
  token.oninput = () => {
    resetUndo();
    invalidate();
  };
  $('btnToggleApiKey').onclick = (e) => {
    key.type = key.type === 'password' ? 'text' : 'password';
    e.currentTarget.textContent = key.type === 'password' ? 'Show' : 'Hide';
  };
  $('generateToken').onclick = async () => {
    undoToken ??= token.value;
    $('undoToken').hidden = false;
    const generated = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    token.value = generated;
    invalidate();
    const feedback = $('copyStatus');
    try {
      await navigator.clipboard.writeText(generated);
      if (token.value === generated) feedback.textContent = 'Copied.';
    } catch {
      if (token.value !== generated) return;
      token.type = 'text';
      token.focus();
      token.select();
      feedback.textContent = 'Copy the selected token and keep it private.';
      token.onblur = () => {
        token.type = 'password';
      };
    }
  };

  $('undoToken').onclick = () => {
    token.value = undoToken ?? '';
    resetUndo();
    invalidate();
    $('copyStatus').textContent = 'Previous value restored in this form.';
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
  async function lookup(kind) {
    const checkOnly = kind === 'worker';
    if (!valid(checkOnly)) return;
    if (kind === 'model') {
      input.value = input.value.trim();
      if (!input.reportValidity() || !validLimit()) return;
    }
    if (kind === 'access' || kind === 'model') clearProbe();
    else invalidate();
    pending = new AbortController();
    const { signal } = pending;
    pending.kind = kind;
    check.disabled = fetchBtn.disabled = access.disabled = probe.disabled = true;
    const output = checkOnly ? report : kind === 'list' ? status : probeResult;
    stop.hidden = output !== probeResult;
    output.classList.remove('error');
    output.textContent = {
      worker: 'Checking Worker…',
      list: 'Looking for models…',
      access: 'Checking access…',
      model: 'Waiting for model…',
    }[kind];
    const start = performance.now();
    try {
      const client = new LLMClient({
        ...settings(),
        model: input.value.trim(),
        timeoutMs: kind === 'model' ? 60000 : 15000,
      });
      if (kind === 'access') {
        const result = await client.checkAccess(signal);
        if (!signal.aborted)
          output.textContent = `HTTP ${result.status} · /models · ${Math.round(performance.now() - start)} ms`;
        return;
      }
      if (kind === 'model') {
        const result = await client.testModel(signal, tokenLimit());
        if (!signal.aborted)
          output.textContent = `Text received from ${result.model} in ${result.latencyMs} ms · ${result.usage.totalTokens || 'unreported'} tokens`;
        return;
      }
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
      runner.catalog = { baseUrl: client.baseUrl, models };
      $('modelsDataList').replaceChildren(...models.map((m) => new Option(m, m)));
      status.textContent = models.length ? '' : 'No models returned. Enter an ID manually.';
      if (models.length) {
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Discovered models');
        select.add(new Option(`Browse ${models.length} ${models.length === 1 ? 'model' : 'models'}`, ''));
        models.forEach((m) => select.add(new Option(m, m)));
        select.onchange = () => {
          if (select.value) {
            input.value = select.value;
            select.selectedIndex = 0;
            input.oninput();
          }
        };
        status.append(select);
      }
    } catch (e) {
      if (!signal.aborted) {
        output.classList.add('error');
        output.textContent = (kind === 'access' && e.status ? 'Server responded. ' : '') + e.message;
        if (route() === 'direct' && e.code === 'connection' && !e.status) $('corsHelp').open = true;
      }
    } finally {
      if (!signal.aborted) {
        fetchBtn.disabled = check.disabled = access.disabled = probe.disabled = false;
        stop.hidden = true;
        output.scrollIntoView({ block: 'nearest' });
      }
    }
  }
  check.onclick = () => lookup('worker');
  fetchBtn.onclick = () => lookup('list');
  access.onclick = () => lookup('access');
  probe.onclick = () => lookup('model');
  input.oninput = () => {
    if (!pending || pending.kind === 'model') clearProbe();
  };
  stop.onclick = () => {
    clearProbe();
    probeResult.textContent = 'Stopped.';
  };
  save.onclick = async () => {
    if (busy || config.locked) return;
    input.value = input.value.trim();
    if (!valid() || !input.reportValidity() || !validLimit()) return;
    const current = {
      ...settings(),
      testTokens: tokenLimit(),
      model: input.value,
      storage: storage.value,
      route: mode.value,
    };
    if (storage.value === 'vault' && password.value !== repeat.value)
      return issue('Passphrases do not match.');
    busy = true;
    fields.disabled = save.disabled = true;
    warning.textContent = '';
    try {
      const prepared = await prepareCredentials(current, config, password.value);
      if (!modal.open || !fields.isConnected) return;
      try {
        commitCredentials(prepared);
      } catch (e) {
        if (
          prepared.record.storage !== 'memory' ||
          config.storage !== 'memory' ||
          !confirm(e.message + ' Use memory only for this tab?')
        )
          throw e;
      }
      Object.assign(config, current, {
        needsKey: !!current.apiKey,
        storage: current.storage,
        vault: prepared.record.vault,
        locked: false,
      });
      runner.configured = true;
      runner.label();
      modal.close();
    } catch (e) {
      if (modal.open && fields.isConnected) issue(e.message);
    } finally {
      busy = false;
      fields.disabled = save.disabled = false;
    }
  };
}
