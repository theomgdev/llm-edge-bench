/**
 * client.js — OpenAI-compatible chat client. Zero dependencies, fetch-based.
 * Works both in the browser (via /api/llm proxy for CORS) and in Node.
 */

export class LLMError extends Error {
  constructor(message, { status, body, cause, code } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.body = body;
    this.cause = cause;
    this.code = code;
  }
}

export function parsePairingCode(value) {
  const port = Number(/^([1-9]\d{0,4})\.[a-f0-9]{32}$/.exec(value)?.[1]);
  return port <= 65535 ? port : null;
}

export class LLMClient {
  /**
   * @param {object} cfg
   * @param {string} cfg.baseUrl  e.g. https://api.openai.com/v1 or http://127.0.0.1:20128/v1
   * @param {string} [cfg.apiKey]
   * @param {string} cfg.model
   * @param {string} [cfg.proxy]  optional proxy endpoint (browser uses '/api/llm')
   * @param {string} [cfg.bridgeCode]  per-session local pairing code
   * @param {object} [cfg.params] default sampling parameters
   * @param {number} [cfg.timeoutMs]
   * @param {number} [cfg.retries]
   * @param {Record<string,string>} [cfg.headers]
   */
  constructor(cfg = {}) {
    this.baseUrl = (cfg.baseUrl || '').replace(/\/+$/, '');
    this.apiKey = cfg.apiKey || '';
    this.model = cfg.model || '';
    this.proxy = cfg.proxy || null;
    this.bridgeCode = cfg.bridgeCode || '';
    if (this.bridgeCode) {
      const port = parsePairingCode(this.bridgeCode);
      if (!port) throw new LLMError('Enter the pairing code from the terminal.', { code: 'bridge' });
      this.proxy = `http://127.0.0.1:${port}/api/llm`;
    }
    this.params = cfg.params || {};
    this.timeoutMs = cfg.timeoutMs ?? 120000;
    this.retries = cfg.retries ?? 2;
    this.headers = cfg.headers || {};
    this.usage = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors: 0 };
  }

  withModel(model) {
    const c = new LLMClient({ ...this, baseUrl: this.baseUrl, model });
    c.usage = this.usage; // shared accumulator
    return c;
  }

  async listModels(signal) {
    const { url, headers, body } = this.#prepare('/models', null);
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.throwIfAborted();
    signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, this.timeoutMs);
    let res, text;
    try {
      res = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: body || undefined, signal: controller.signal, redirect: this.bridgeCode ? 'error' : 'follow' });
      text = await res.text();
    } catch (err) {
      signal?.throwIfAborted();
      throw this.#connectionError(err, false);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    if (!res.ok) throw this.#httpError(res, text, false);
    let data;
    try { data = JSON.parse(text); } catch {
      throw new LLMError('Expected a JSON model list. Check the base URL or enter a model ID manually.');
    }
    const arr = Array.isArray(data) ? data : data?.data || data?.models;
    if (!Array.isArray(arr)) throw new LLMError('Expected a model list. Check the base URL.');
    return [...new Set(arr.map(m => typeof m === 'string' ? m : m?.id || m?.name).filter(m => typeof m === 'string' && m.trim()).map(m => m.trim()))];
  }

  /**
   * @param {Array<{role:string, content:string}>} messages
   * @param {object} [override] per-call parameter overrides
   * @returns {Promise<{text:string, reasoning:string, raw:object, usage:object, latencyMs:number, finishReason:string, model:string}>}
   */
  async chat(messages, override = {}, signal) {
    const payload = {
      ...this.params,
      ...stripUndefined(override),
      model: override.model || this.model,
      messages,
    };
    delete payload.systemPrompt;
    if (payload.stream) delete payload.stream;

    const started = Date.now();
    let lastErr;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      signal?.throwIfAborted();
      const ctrl = new AbortController();
      const abort = () => ctrl.abort();
      signal?.addEventListener('abort', abort);
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        const { url, headers, body } = this.#prepare('/chat/completions', payload);
        const res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal, redirect: this.bridgeCode ? 'error' : 'follow' });
        const text = await res.text();
        clearTimeout(timer);
        if (!res.ok) {
          // A gateway failure or unreadable response may follow a billable completion.
          const retryable = res.status === 429 && !/quota|billing|credit|retry-after/i.test(text) && !res.headers.has('retry-after');
          const err = this.#httpError(res, text, true);
          if (retryable && attempt < this.retries) { lastErr = err; await sleep(backoff(attempt), signal); continue; }
          throw err;
        }
        let data;
        try { data = JSON.parse(text); } catch {
          throw new LLMError('Expected JSON. Check the API base URL and disable streaming. The model may have run.', { status: res.status, code: 'connection' });
        }
        if (data?.error) throw new LLMError('The gateway returned an error inside HTTP 200. Check the model ID, permissions and gateway logs.', { code: 'connection' });
        const choice = data?.choices?.[0];
        if (choice?.finish_reason === 'length' && !choice.message?.content)
          throw new LLMError('Token limit reached before an answer. Increase the output budget in flow settings.');
        if (choice?.finish_reason === 'content_filter' || choice?.message?.refusal)
          throw new LLMError('The provider declined this prompt. Review the input and provider policy.');
        if (choice?.message?.content == null)
          throw new LLMError('No answer in model response. Use a text model and the OpenAI-compatible Chat Completions endpoint.', { code: 'format' });
        const msg = choice.message || {};
        let out = msg.content ?? '';
        if (Array.isArray(out)) out = out.map((p) => typeof p === 'string' ? p : p?.text || p?.content || '').join('');
        if (typeof out !== 'string') throw new LLMError('Unsupported response format. Use a text model with Chat Completions.', { code: 'format' });
        const reasoning = msg.reasoning_content || msg.reasoning || '';
        const u = data.usage || {};
        const promptTokens = Number(u.prompt_tokens) || 0;
        const completionTokens = Number(u.completion_tokens) || 0;
        const totalTokens = Number(u.total_tokens) || promptTokens + completionTokens;
        this.usage.requests++;
        this.usage.promptTokens += promptTokens;
        this.usage.completionTokens += completionTokens;
        this.usage.totalTokens += totalTokens;
        return {
          text: String(out),
          reasoning: String(reasoning || ''),
          raw: data,
          usage: {
            promptTokens,
            completionTokens,
            totalTokens,
          },
          finishReason: choice.finish_reason || '',
          latencyMs: Date.now() - started,
          model: data.model || payload.model,
        };
      } catch (err) {
        clearTimeout(timer);
        signal?.throwIfAborted();
        this.usage.errors++;
        if (err instanceof LLMError) throw err;
        throw this.#connectionError(err, true);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
    throw lastErr || new LLMError('Request failed');
  }

  #connectionError(cause, chat) {
    const caution = chat ? ' The model may have run. Check its logs before retrying.' : '';
    let message;
    if (cause.name === 'AbortError') message = `Request timed out (${this.timeoutMs} ms).`;
    else if (this.bridgeCode) message = 'Local bridge unreachable. Check the terminal, pairing code and local network permission.';
    else if (this.proxy) message = 'Local proxy unreachable. Check that npm start is still running.';
    else if (typeof window === 'undefined') message = `Network error: ${cause.message}`;
    else if (globalThis.navigator?.onLine === false) message = 'Browser reports offline. Check the connection and API server.';
    else {
      const key = this.apiKey ? '' : ' No API key was sent.';
      message = `The browser could not read the response.${key} Check the API address and CORS, or try Local bridge.`;
    }
    return new LLMError(message + caution, { code: 'connection', cause });
  }

  #httpError(res, body, chat) {
    const status = res.status;
    const error = message => new LLMError(message, { status, code: 'connection' });
    if (this.bridgeCode && status === 409 && body.includes('paired API')) return error('Check that the base URL matches the bridge terminal.');
    if (status === 401 || status === 403)
      return error(`Access denied (HTTP ${status}). Check the API key and permissions.` + (this.bridgeCode && status === 403 ? ' Verify the pairing code too.' : ''));
    if (this.proxy && [502, 504].includes(status))
      return error(`Gateway error (HTTP ${status}). Check the API address and server.` + (chat ? ' Check the model logs before retrying.' : ''));
    if (status === 429) return error('Rate or quota limit (HTTP 429). Check available credit and wait before trying again.');
    if (status >= 500) return error(`API unavailable (HTTP ${status}). Check provider status and gateway logs before retrying.`);
    if (!chat) return new LLMError(`Model list unavailable (HTTP ${status}). Check the base URL or enter a model ID manually.`, { status });
    if (status === 404 || status === 405) return new LLMError(`HTTP ${status}. Verify the model ID and the /chat/completions route for this base URL.`, { status, code: 'format' });
    if (status === 413 || /context_length_exceeded|context window/i.test(body)) return new LLMError(`Input too long (HTTP ${status}). Reduce prompt size or conversation history.`, { status });
    if (status === 400 || status === 422) return new LLMError(`Request rejected (HTTP ${status}). Check the model ID, token limits and supported sampling parameters.`, { status, code: 'format' });
    return new LLMError(`API error (HTTP ${status}). Check the provider logs for this request.`, { status });
  }

  #prepare(path, payload) {
    const headers = { 'content-type': 'application/json', ...this.headers };
    if (this.proxy) {
      if (this.bridgeCode) headers['x-edge-bridge'] = this.bridgeCode.split('.')[1];
      return {
        url: this.proxy,
        headers,
        body: JSON.stringify({
          baseUrl: this.baseUrl,
          apiKey: this.apiKey || undefined,
          path,
          method: payload ? 'POST' : 'GET',
          headers: this.headers,
          payload: payload || undefined,
        }),
      };
    }
    if (!payload) delete headers['content-type'];
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
    return { url: this.baseUrl + path, headers, body: payload ? JSON.stringify(payload) : null };
  }
}

function stripUndefined(o) {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') out[k] = v;
  return out;
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
const backoff = (n) => Math.min(8000, 500 * 2 ** n) + Math.random() * 250;

/** For unit tests and dry runs: responds per scenario without real network. */
export class MockClient {
  /** @param {(messages:Array, turn:number, override:object)=>string|{text:string}} responder */
  constructor(responder, { latencyMs = 0 } = {}) {
    this.responder = responder;
    this.latencyMs = latencyMs;
    this.calls = [];
    this.model = 'mock';
    this.usage = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, errors: 0 };
  }
  withModel(model) { const c = new MockClient(this.responder, { latencyMs: this.latencyMs }); c.model = model; return c; }
  async chat(messages, override = {}) {
    this.calls.push({ messages, override });
    if (this.latencyMs) await sleep(this.latencyMs);
    const r = this.responder(messages, this.calls.length - 1, override);
    const text = typeof r === 'string' ? r : r?.text ?? '';
    this.usage.requests++;
    return {
      text, reasoning: '', raw: { mock: true }, finishReason: 'stop',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      latencyMs: this.latencyMs, model: override.model || this.model,
    };
  }
}
