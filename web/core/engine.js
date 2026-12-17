/**
 * engine.js — graph execution engine for branching LLM benchmarks.
 *
 * The model receives a node's prompt and answers. Outgoing edges are tested
 * in order with Otherwise last. The first match wins. If no edge
 * matches, the node's fallback behavior triggers (default: ask again).
 *
 * Cycles are first-class: asking until correct IS a loop. To bound execution,
 * three separate budgets protect the run:
 *   - per-node attempt budget (maxAttempts)
 *   - total steps budget (maxSteps)
 *   - wall-clock time budget (maxMs)
 */

import { matchGroup, normalize } from './matchers.js';
import { addPoints, usesScore } from './score.js';
import { orderedBranches, branchLabel, branchPlan, isOtherwise } from './routing.js';
import { judgePoints, usesApproval, judgeMessages, judgeModel, parseVerdict } from './judge.js';
import { compile, executeCode } from './code.js';
import { checkLimits, checkCondition, checkNode } from './validation.js';

export const NODE_TYPES = ['prompt', 'code', 'score', 'end'];

/** Default empty flow. Every setting is driven by the UI. */
export function createFlow(partial = {}) {
  return {
    version: 2,
    id: partial.id || uid('flow'),
    name: partial.name || 'New Flow',
    description: partial.description || '',
    startId: partial.startId || null,
    nodes: partial.nodes || {},
    settings: {
      systemPrompt: '',
      // --- context carry policy -----------------------------------------
      // 'conversation' : full conversation carried down the branch
      // 'window'       : last historyTurns turns carried
      // 'isolated'     : clean slate on every prompt
      memory: 'conversation',
      historyTurns: 4,
      // How failed attempts at the same node are treated in context:
      // 'keep'   : model sees its own previous wrong answers
      // 'drop'   : only the latest attempt remains (failed retries wiped)
      // 'summary': wrong answers collapsed into a short system/user note
      retryMemory: 'keep',
      retryMemoryNote: 'Your previous answer was not accepted.',
      // --- trial counter ------------------------------------------------
      trialCounter: {
        enabled: false,
        template: '[Attempt {{attempt}}/{{budget}}]',
        position: 'prefix',  // 'prefix' | 'suffix' | 'system'
        skipFirst: true,     // don't show on attempt 1
      },
      // --- cache buster -------------------------------------------------
      // Gateways (e.g. Omniroute) cache identical request bodies. That locks
      // "ask until correct" loops onto the cached answer. This injects a nonce.
      cacheBuster: { enabled: true, mode: 'user' }, // 'user' | 'system' | 'seed' | 'off'
      // --- budgets ------------------------------------------------------
      maxSteps: 40,
      maxMs: 10 * 60 * 1000,
      defaultMaxAttempts: 5,
      // --- normalization ------------------------------------------------
      normalize: { thinking: true, markdown: false, lower: true, punctuation: false, trim: true, whitespace: true },
      params: { temperature: 0.2 },
      ...(partial.settings || {}),
    },
    ...stripKeys(partial, ['id', 'name', 'description', 'startId', 'nodes', 'settings']),
  };
}

export function createNode(partial = {}) {
  return {
    id: partial.id || uid('n'),
    type: partial.type || 'prompt',
    title: partial.title || '',
    prompt: partial.prompt ?? '',
    code: partial.code ?? (partial.type === 'code' ? 'return "OK";' : undefined),
    timeoutMs: partial.timeoutMs ?? 5000,
    // Node-level overrides (null = inherit from flow)
    systemPrompt: partial.systemPrompt ?? null,
    params: partial.params || null,
    maxAttempts: partial.maxAttempts ?? null,
    memory: partial.memory ?? null,              // 'conversation'|'window'|'isolated'|null
    historyTurns: partial.historyTurns ?? null,
    retryMemory: partial.retryMemory ?? null,    // 'keep'|'drop'|'summary'|null
    trialCounter: partial.trialCounter ?? null,
    // Reset conversation history upon entering this node (start fresh branch)
    resetContextOnEnter: partial.resetContextOnEnter ?? false,
    // Fallback behavior when NO edge matches:
    // 'retry' (ask again) | 'stop' (end run) | 'goto' (jump to target)
    fallback: partial.fallback || 'retry',
    fallbackTarget: partial.fallbackTarget || null,
    // When the attempt budget is exhausted:
    // 'stop' | 'goto'
    onExhausted: partial.onExhausted || 'stop',
    onExhaustedTarget: partial.onExhaustedTarget || null,
    score: partial.score ?? 0,
    ...(partial.judge != null ? { judge: partial.judge } : {}),
    tags: partial.tags || [],
    outcome: partial.outcome || null, // 'pass' | 'fail' | null (for end nodes)
    edges: orderedBranches((partial.edges || []).map(createEdge)),
    ui: partial.ui || { x: 0, y: 0 },
  };
}

export function createEdge(partial = {}) {
  return {
    id: partial.id || uid('e'),
    label: partial.label || '',
    to: partial.to || null,
    condition: partial.condition || { type: 'contains', value: '' },
    score: partial.score ?? 0,
    inject: partial.inject || '',              // optional guidance prepended to the next prompt
    resetAttempts: partial.resetAttempts ?? true,
    resetContext: partial.resetContext ?? false, // wipe history when taking this edge
    ...stripKeys(partial, ['id', 'label', 'to', 'condition', 'score', 'inject', 'resetAttempts', 'resetContext']),
  };
}

const uidCounters = {};
function uid(prefix) {
  uidCounters[prefix] = (uidCounters[prefix] || 0) + 1;
  return `${prefix}_${Date.now().toString(36)}${uidCounters[prefix].toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}
function stripKeys(o, keys) {
  const out = { ...o };
  for (const k of keys) delete out[k];
  return out;
}

/** Fills {{variable}} placeholders from vars dictionary. */
export function interpolate(template, vars = {}) {
  if (!template) return '';
  return String(template).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (full, rawKey) => {
    const key = rawKey.trim();
    // 1. Direct match
    if (Object.hasOwn(vars,key) && vars[key] != null) return String(vars[key]);
    // 2. $ prefix mismatch: match $foo with foo, or foo with $foo
    if (key.startsWith('$')) {
      const stripped = key.slice(1);
      if (Object.hasOwn(vars,stripped) && vars[stripped] != null) return String(vars[stripped]);
    } else {
      const prepended = `$${key}`;
      if (vars[prepended] !== undefined && vars[prepended] !== null) return String(vars[prepended]);
    }
    // 3. Case-insensitive fallback
    const keyNorm = key.replace(/^\$/, '').toLowerCase();
    for (const [k, v] of Object.entries(vars)) {
      if (k.replace(/^\$/, '').toLowerCase() === keyNorm) {
        if (v !== undefined && v !== null) return String(v);
      }
    }
    return full;
  });
}

/** Pre-flight flow validation. */
export function validateFlow(flow) {
  const errors = [];
  const warnings = [];
  if (!flow?.nodes || typeof flow.nodes !== 'object' || Array.isArray(flow.nodes) ||
      Object.values(flow.nodes).some(n => !n || typeof n !== 'object' || !Array.isArray(n.edges ?? []) ||
        n.edges?.some(e => !e || typeof e !== 'object'))) {
    return {ok:false, errors:['Expected a node map with valid branch lists.'], warnings, hasExpr:false};
  }
  const ids = Object.keys(flow.nodes || {});
  const edgeIds = new Set();
  checkLimits(flow.settings || {}, errors);
  if (!ids.length) errors.push('Flow contains no nodes.');
  if (!flow.startId) errors.push('No start node selected.');
  else if (!Object.hasOwn(flow.nodes, flow.startId)) errors.push(`Start node does not exist: ${flow.startId}`);

  for (const id of ids) {
    const n = flow.nodes[id];
    if (n.id !== id) errors.push(`Node ID does not match key ${id}.`);
    const report = msg => errors.push(`${nodeLabel(n)} — ${msg}`);
    checkNode(n, report);
    if (n.type === 'end') continue;
    if (!n.edges?.length) warnings.push(`${nodeLabel(n)} has no branches.`);
    if (n.type === 'code') {
      if (!String(n.code || '').trim()) warnings.push(`Node "${nodeLabel(n)}" has empty code.`);
      try {
        compile(n.code);
      } catch (err) {
        errors.push(`Node "${nodeLabel(n)}" has JavaScript syntax error: ${err.message}`);
      }
    } else if (n.type !== 'score') {
      if (!String(n.prompt || '').trim()) warnings.push(`Node "${nodeLabel(n)}" has an empty prompt.`);
    }
    const seen = new Set();
    for (const [index, {edge: e, warning}] of branchPlan(n.edges).entries()) {
      if (warning) warnings.push(`${nodeLabel(n)} — Branch ${index + 1} · ${warning}`);
      if (!e.to) errors.push(`Node "${nodeLabel(n)}" has an edge with no target.`);
      else if (!Object.hasOwn(flow.nodes,e.to)) errors.push(`Node "${nodeLabel(n)}" points to a non-existent node: ${e.to}`);
      if (!e.id || edgeIds.has(e.id)) report('Missing or duplicate branch ID.');
      edgeIds.add(e.id);
      checkCondition(e.condition, msg => report(`Branch ${index + 1} · ${msg}`));
      const sig = JSON.stringify(e.condition);
      if (!warning && seen.has(sig)) warnings.push(`Node "${nodeLabel(n)}" has duplicate conditions.`);
      seen.add(sig);
    }
    const hasDefault = n.type === 'score' || n.edges?.some(isOtherwise);
    if (!hasDefault && n.fallback === 'goto' && !Object.hasOwn(flow.nodes,n.fallbackTarget || '')) {
      errors.push(`Node "${nodeLabel(n)}" fallback goto target does not exist.`);
    }
    if (!hasDefault && n.onExhausted === 'goto' && !Object.hasOwn(flow.nodes,n.onExhaustedTarget || '')) {
      errors.push(`Node "${nodeLabel(n)}" exhausted goto target does not exist.`);
    }
  }

  if (flow.startId && Object.hasOwn(flow.nodes, flow.startId)) {
    const reach = reachable(flow);
    for (const id of ids) if (!reach.has(id)) warnings.push(`Node "${nodeLabel(flow.nodes[id])}" is unreachable.`);
  }

  const hasExpr = ids.some((id) => (flow.nodes[id].edges || []).some((e) => containsExpr(e.condition)));
  return { ok: errors.length === 0, errors, warnings, hasExpr };
}

export function containsExpr(cond) {
  if (!cond) return false;
  if (cond.type === 'expr') return true;
  for (const k of ['all', 'any']) if (Array.isArray(cond[k]) && cond[k].some(containsExpr)) return true;
  return false;
}

export function reachable(flow) {
  const seen = new Set();
  const stack = [flow.startId];
  while (stack.length) {
    const id = stack.pop();
    if (!id || seen.has(id) || !Object.hasOwn(flow.nodes,id)) continue;
    seen.add(id);
    const n = flow.nodes[id];
    for (const e of n.edges || []) if (e.to) stack.push(e.to);
    if (n.type === 'score' || n.edges?.some(isOtherwise)) continue;
    if (n.fallback === 'goto' && n.fallbackTarget) stack.push(n.fallbackTarget);
    if (n.onExhausted === 'goto' && n.onExhaustedTarget) stack.push(n.onExhaustedTarget);
  }
  return seen;
}

export function nodeLabel(n) {
  if (!n) return '?';
  return n.title || (n.prompt ? String(n.prompt).slice(0, 40).replace(/\s+/g, ' ') : n.id);
}

/** Applies the retryMemory policy to the history array for the current node. */
export function applyRetryMemory(history, currentNodeId, mode, note) {
  if (!history.length || mode === 'keep') return history;
  if (mode === 'drop') {
    // Drop all turns that belong to the current node except nothing
    // (the current question is about to be asked cleanly)
    return history.filter((m) => m.__nodeId !== currentNodeId);
  }
  if (mode === 'summary') {
    const base = history.filter((m) => m.__nodeId !== currentNodeId);
    const retryCount = history.filter((m) => m.__nodeId === currentNodeId && m.role === 'assistant').length;
    if (retryCount > 0) {
      base.push({
        role: 'system',
        content: `${note || 'Previous attempt was not accepted.'} (${retryCount} failed attempt${retryCount > 1 ? 's' : ''})`,
      });
    }
    return base;
  }
  return history;
}

/**
 * Execute a single run of a flow against a client.
 * @param {object} flow
 * @param {{chat:Function}} client
 * @param {object} [opts]
 * @param {(ev:object)=>void} [opts.onEvent]
 * @param {()=>boolean} [opts.shouldStop]
 * @param {boolean} [opts.allowExpr]
 * @param {Record<string,string>} [opts.vars]
 * @param {number} [opts.seedIndex]
 */
export async function runFlow(flow, client, opts = {}) {
  const s = flow.settings || {};
  const emit = (ev) => { try { opts.onEvent?.({ ...ev, t: Date.now() }); } catch { /* ignore listener err */ } };
  const startedAt = Date.now();
  const maxSteps = opts.maxSteps ?? s.maxSteps ?? 40;
  const maxMs = opts.maxMs ?? s.maxMs ?? 600000;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (opts.signal?.aborted) abort();
  else opts.signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, Math.min(2147483647, maxMs));
  const { signal } = controller;
  const stopped = () => opts.shouldStop?.() || opts.signal?.aborted;

  const run = {
    id: uid('run'),
    flowId: flow.id,
    flowName: flow.name,
    model: opts.modelLabel || client.model || '',
    repeatIndex: opts.seedIndex ?? 0,
    startedAt,
    finishedAt: null,
    steps: [],
    status: 'running',
    stopReason: null,
    score: 0,
    outcome: null,
    visits: Object.create(null),
    pathNodeIds: [],
    usage: { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    error: null,
  };

  const vars = { ...(opts.vars || {}) };
  /** @type {Array<{role:string,content:string,__nodeId?:string,__attempt?:number}>} */
  // Seed the conversation once per run. Resets, isolated prompts and sliding windows
  // treat these pairs like earlier messages, without scoring or model requests.
  let history = (s.openingTurns || []).flatMap(({user, assistant}) => [
    { role: 'user', content: user },
    { role: 'assistant', content: assistant },
  ]);
  const attempts = Object.create(null); // nodeId -> attempts at this node
  let currentId = flow.startId;
  let pendingInject = '';
  let resetNext = false;

  emit({ type: 'run:start', runId: run.id, flowId: flow.id, model: run.model, repeatIndex: run.repeatIndex });

  try {
    while (true) {
      if (stopped() || signal.aborted || Date.now() - startedAt >= maxMs) {
        run.status = 'stopped';
        run.stopReason = stopped() ? 'stopped by user' : `time budget reached (${maxMs} ms)`;
        break;
      }
      if (!currentId) { run.status = 'done'; run.stopReason = 'end of path (no target)'; break; }
      const node = Object.hasOwn(flow.nodes,currentId) ? flow.nodes[currentId] : null;
      if (!node) { run.status = 'error'; run.stopReason = `node not found: ${currentId}`; break; }

      if (node.type !== 'end' && run.steps.length >= maxSteps) {
        run.status = 'stopped';
        run.stopReason = `step budget reached (${maxSteps})`;
        break;
      }
      run.visits[currentId] = (run.visits[currentId] || 0) + 1;
      run.pathNodeIds.push(currentId);

      if (node.type === 'end') {
        run.score = addPoints(run.score, Number(node.score) || 0);
        run.outcome = node.outcome || 'end';
        run.steps.push({
          index: run.steps.length, nodeId: node.id, nodeTitle: nodeLabel(node), type: 'end',
          outcome: run.outcome, score: Number(node.score) || 0, totalScore: run.score, note: node.prompt || '',
        });
        emit({ type: 'node:end', step: run.steps.at(-1), runId: run.id, nodeId: node.id, outcome: run.outcome, score: Number(node.score) || 0 });
        run.status = 'done';
        run.stopReason = `reached end node: ${nodeLabel(node)}`;
        break;
      }

      attempts[currentId] = (attempts[currentId] || 0) + 1;
      const attempt = attempts[currentId];
      const budget = node.maxAttempts ?? (node.type === 'code' ? 1 : (s.defaultMaxAttempts ?? 5));

      // context reset requests
      if (resetNext || (node.resetContextOnEnter && attempt === 1)) {
        history = [];
        resetNext = false;
      }

      const isGate = node.type === 'score';
      const isCode = node.type === 'code';
      let rawAnswer, userContent, codeError, prior = history;
      let resp = {};
      const stepStart = Date.now();
      if (isGate) {
        rawAnswer = '';
        userContent = '';
      } else if (isCode) {
        emit({ type: 'step:code', runId: run.id, nodeId: node.id, attempt, step: run.steps.length });
        userContent = node.code;
        try {
          rawAnswer = await executeCode({
            input: vars.lastAnswer || '', vars, history, lastAnswer: vars.lastAnswer || '',
            node, step: run.steps.length + 1, run,
          }, signal);
        } catch (err) {
          codeError = String(err?.message ?? err);
          rawAnswer = `[CODE ERROR] ${codeError}`;
        }
      } else {
        const memory = opts.memory || node.memory || s.memory || 'conversation';
        const retryMemory = node.retryMemory || s.retryMemory || 'keep';
        const historyTurns = node.historyTurns ?? s.historyTurns ?? 0;
        const trialCfg = { ...(s.trialCounter || {}), ...(node.trialCounter || {}) };

        // build prompt with live variables
        const liveVars = {
          ...vars,
          flowScore: String(run.score), $flowScore: String(run.score),
          attempt: String(attempt),
          $attempt: String(attempt),
          budget: String(budget),
          $budget: String(budget),
          remaining: String(Math.max(0, budget - attempt)),
          $remaining: String(Math.max(0, budget - attempt)),
          step: String(run.steps.length + 1),
          $step: String(run.steps.length + 1),
          node: nodeLabel(node),
          $node: nodeLabel(node),
        };
        const promptText = interpolate(node.prompt, liveVars);

        let trialText = '';
        if (trialCfg.enabled && !(trialCfg.skipFirst && attempt === 1)) {
          trialText = interpolate(trialCfg.template || '[Attempt {{attempt}}/{{budget}}]', liveVars);
        }

        userContent = promptText;
        if (pendingInject) userContent = `${pendingInject}\n\n${userContent}`.trim();
        if (trialText && trialCfg.position !== 'system') {
          userContent = trialCfg.position === 'suffix' ? `${userContent}\n\n${trialText}` : `${trialText}\n${userContent}`;
        }
        pendingInject = '';

        let sysText = interpolate(node.systemPrompt ?? s.systemPrompt ?? '', liveVars);
        if (trialText && trialCfg.position === 'system') sysText = `${sysText}\n${trialText}`.trim();

        // build message list based on memory policy
        let carried = memory === 'isolated' ? [] : applyRetryMemory(history, node.id, retryMemory, s.retryMemoryNote);
        if (memory === 'window' && historyTurns > 0) carried = carried.slice(-historyTurns * 2);

        if (node.judge?.context === 'conversation') prior = carried.slice();
        const messages = [];
        if (sysText.trim()) messages.push({ role: 'system', content: sysText });
        messages.push(...carried.map(({ role, content }) => ({ role, content })));
        messages.push({ role: 'user', content: userContent });

        const params = { ...(s.params || {}), ...(node.params || {}), ...(opts.params || {}) };
        // A flow cannot silently change the model being compared.
        if (client.model) params.model = client.model;

        // cache buster: prevents gateways from returning cached responses on retry
        const cb = { ...(s.cacheBuster || {}), ...(opts.cacheBuster || {}) };
        if (cb.enabled && cb.mode !== 'off' && attempt > 1) {
          const nonce = `${run.id}-${node.id}-${attempt}-${Math.random().toString(36).slice(2, 8)}`;
          if (cb.mode === 'seed') params.seed = Math.floor(Math.random() * 2 ** 31);
          else if (cb.mode === 'system') messages.unshift({ role: 'system', content: `# session: ${nonce}` });
          else params.user = nonce; // default: OpenAI 'user' parameter, does not pollute prompt
        }

        emit({ type: 'step:prompt', runId: run.id, nodeId: node.id, attempt, prompt: userContent, step: run.steps.length, messageCount: messages.length });

        // call model
        try {
          resp = await withAbort(client.chat(messages, params, signal), signal);
        } catch (err) {
          if (signal.aborted) continue;
          const step = {
            index: run.steps.length, nodeId: node.id, nodeTitle: nodeLabel(node), type: 'error',
            attempt, prompt: userContent, answer: '', error: err.message, latencyMs: Date.now() - stepStart,
          };
          run.steps.push(step);
          emit({ type: 'step:error', runId: run.id, nodeId: node.id, error: err.message, step: step.index, failedStep: step });
          run.status = 'error';
          if (['connection', 'format', 'model'].includes(err.code)) run.errorCode = err.code;
          if (Number.isInteger(err.status)) run.httpStatus = err.status;
          run.stopReason = run.errorCode ? err.message : `model error: ${err.message}`;
          run.error = err.message;
          break;
        }

        addUsage(run.usage, resp.usage);

        rawAnswer = resp.text || '';

        if (memory !== 'isolated') {
          history.push(
            { role: 'user', content: userContent, __nodeId: node.id, __attempt: attempt },
            { role: 'assistant', content: rawAnswer, __nodeId: node.id, __attempt: attempt }
          );
        }

      }
      if (stopped() || signal.aborted || Date.now() - startedAt >= maxMs) continue;
      const normOpts = { ...s.normalize, ...node.normalize, ...opts.normalize };
      const original = normalize(rawAnswer, { ...normOpts, lower: false });
      const normAnswer = normOpts.lower ? original.toLowerCase() : original;

      // One independent verdict per attempt. Never put the reviewer in candidate history.
      const answerLatency = resp.latencyMs ?? Date.now() - stepStart;
      let verdict, judgeError;
      const review = async () => {
        if (verdict || stopped() || signal.aborted) return;
        const model = judgeModel(flow, node) || client.model;
        const start = Date.now();
        verdict = { model, rubric: node.judge.rubric, context: node.judge.context || 'turn', maxPoints: node.judge.points || 0, points: 0 };
        emit({type: 'step:judge', runId: run.id, nodeId: node.id, model, attempt});
        const messages = judgeMessages(s.judge, node, userContent, rawAnswer, prior);
        const params = {model};
        if (s.judge?.temperature != null) params.temperature = s.judge.temperature;
        verdict.usage = { requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
        for (;;) {
          verdict.usage.requests++;
          run.usage.judgeRequests = (run.usage.judgeRequests || 0) + 1;
          run.usage.requests++;
          try {
            const result = await withAbort((client.judge || client.chat).call(client, messages, params, signal), signal);
            addUsage(verdict.usage, result.usage, false);
            verdict.latencyMs = Date.now() - start;
            verdict.responseModel = result.model;
            run.usage.judgeTokens = (run.usage.judgeTokens || 0) + (result.usage?.totalTokens || 0);
            addUsage(run.usage, result.usage, false);
            Object.assign(verdict, parseVerdict(result, s.judge?.format));
            break;
          } catch (error) {
            if (!opts.retryJudge || verdict.usage.requests > 1 || stopped() || signal.aborted ||
                error.code === 'connection' || (error.status && error.status < 500)) throw error;
            verdict.retryReason = error.message;
            messages[0].content += '\nReturn only valid JSON with score and reason.';
          }
        }
      };

      // A rule can see this answer's points, but never the reward on the branch it selects.
      const entry = run.score;
      const nodePoints = Number(node.score) || 0;
      const earned = () => verdict?.score == null ? 0 : judgePoints(verdict.score, verdict.maxPoints);
      const currentPoints = () => addPoints(addPoints(entry, earned()), nodePoints);
      // test outgoing edges in order
      let taken = null;
      const tried = [];
      try {
        for (const edge of orderedBranches(node.edges)) {
          const cond = prepCondition(edge.condition, opts.allowExpr, vars);
          const scoreRule = usesScore(cond);
          if (usesApproval(cond) || (scoreRule && node.judge?.points > 0)) await review();
          const compared = scoreRule ? { entry, current: currentPoints() } : undefined;
          const res = matchGroup(normAnswer, cond, original, verdict, compared);
          if (isOtherwise(edge)) res.detail = node.edges.length === 1 ? 'Every answer' : 'No matching rule';
          tried.push({
            edgeId: edge.id, label: branchLabel(edge, node.edges), ok: res.ok, detail: res.detail,
            ...(compared ? { totals: compared } : {}),
            ...(cond.type === 'score' && compared ? { checkedScore: compared[cond.basis ?? 'current'] } : {}),
          });
          if (res.ok) { taken = { edge, res }; break; }
        }
        if (node.judge?.points > 0) await review();
      } catch (err) {
        if (!verdict || verdict.score != null) throw err;
        judgeError = err;
      }
      const interrupted = stopped() || signal.aborted || Date.now() - startedAt >= maxMs;
      if (interrupted && !verdict) continue;

      const step = {
        index: run.steps.length,
        nodeId: node.id,
        nodeTitle: nodeLabel(node),
        type: isGate ? 'score' : isCode ? 'code' : 'prompt',
        scoreBefore: entry, totalScore: entry,
        error: codeError,
        attempt,
        prompt: userContent,
        answer: isGate ? undefined : rawAnswer,
        normalized: normAnswer,
        reasoning: resp.reasoning || '',
        latencyMs: answerLatency,
        ...(verdict ? { judge: verdict } : {}),
        usage: resp.usage,
        finishReason: resp.finishReason,
        evaluations: tried,
        ...(isCode ? { triedEdges: tried } : {}),
        matchedEdgeId: taken?.edge.id || null,
        matchedLabel: taken ? branchLabel(taken.edge, node.edges) : null,
        matchDetail: taken?.res.detail || null,
        score: 0,
        nextNodeId: null,
        action: null,
      };

      if (interrupted) {
        step.action = 'judge:stopped';
        step.judgeError = 'Evaluation interrupted. No points awarded.';
        run.steps.push(step);
        emit({ type: 'step:done', runId: run.id, step });
        run.status = 'stopped';
        run.stopReason = stopped() ? 'stopped by user' : `time budget reached (${maxMs} ms)`;
        break;
      }
      if (judgeError) {
        run.status = 'error';
        run.errorCode = 'judge';
        if (Number.isInteger(judgeError.status)) run.httpStatus = judgeError.status;
        run.stopReason = run.error = step.judgeError = `Judge ${verdict?.model || ''} · ${judgeError.message}`;
        step.action = 'judge:error';
        run.steps.push(step);
        emit({ type: 'step:error', runId: run.id, nodeId: node.id, error: run.error, step: step.index, failedStep: step });
        break;
      }
      if (verdict) {
        vars.judgeScore = String(verdict.score);
        vars.judgeReason = verdict.reason;
        // Retries do not accumulate partial credit for the same question.
        if (taken || attempt >= budget || node.fallback !== 'retry') {
          step.score = verdict.points = earned();
          step.totalScore = run.score = addPoints(entry, step.score);
        }
      }

      // A score gate is transparent to conversation state and captured answers.
      if (!isGate) {
        const ansTrim = rawAnswer.trim();
        vars.lastAnswer = ansTrim;
        vars.$lastAnswer = ansTrim;
        vars.answer = ansTrim;
        vars.$answer = ansTrim;
        vars.prevNode = node.id;
        vars.$prevNode = node.id;
      }

      if (taken) {
        const { edge, res } = taken;
        if (res.captures) Object.assign(vars, res.captures);
        step.nodePoints = nodePoints;
        step.branchPoints = Number(edge.score) || 0;
        step.score = addPoints(addPoints(step.score, nodePoints), step.branchPoints);
        step.totalScore = run.score = addPoints(currentPoints(), step.branchPoints);
        step.nextNodeId = edge.to;
        step.action = 'edge';
        if (edge.resetAttempts !== false) attempts[currentId] = 0;
        if (edge.resetContext) resetNext = true;
        if (edge.inject) {
          const prefix = interpolate(edge.inject, {
            ...vars, attempt: String(attempt), flowScore: String(run.score), $flowScore: String(run.score),
          });
          pendingInject = [pendingInject,prefix].filter(Boolean).join('\n');
        }
        run.steps.push(step);
        emit({ type: 'step:done', runId: run.id, step, edgeId: edge.id, nextNodeId: edge.to });
        currentId = edge.to;
        continue;
      }

      // No model response to retry at a score gate.
      if (isGate) {
        step.action = 'fallback:stop';
        run.steps.push(step);
        emit({type:'step:done', runId:run.id, step});
        run.status = 'done';
        run.outcome = 'nomatch';
        run.stopReason = 'No matching score branch at ' + nodeLabel(node);
        break;
      }
      // no edge matched
      if (attempt >= budget) {
        step.action = `exhausted:${node.onExhausted}`;
        step.nextNodeId = node.onExhausted === 'goto' ? node.onExhaustedTarget : null;
        run.steps.push(step);
        emit({ type: 'step:done', runId: run.id, step, exhausted: true });
        emit({ type: 'node:exhausted', runId: run.id, nodeId: node.id, attempts: attempt, budget });
        if (node.onExhausted === 'goto' && node.onExhaustedTarget) {
          attempts[currentId] = 0;
          currentId = node.onExhaustedTarget;
          continue;
        }
        run.status = 'done';
        run.outcome = run.outcome || 'exhausted';
        run.stopReason = `node "${nodeLabel(node)}" exhausted ${budget} attempt(s)`;
        break;
      }

      if (node.fallback === 'stop') {
        step.action = 'fallback:stop';
        run.steps.push(step);
        emit({ type: 'step:done', runId: run.id, step });
        run.status = 'done';
        run.outcome = run.outcome || 'nomatch';
        run.stopReason = `node "${nodeLabel(node)}": no edge matched, stopped`;
        break;
      }
      if (node.fallback === 'goto' && node.fallbackTarget) {
        step.action = 'fallback:goto';
        step.nextNodeId = node.fallbackTarget;
        run.steps.push(step);
        emit({ type: 'step:done', runId: run.id, step, nextNodeId: node.fallbackTarget });
        attempts[currentId] = 0;
        currentId = node.fallbackTarget;
        continue;
      }
      // default: ask again
      step.action = 'fallback:retry';
      step.nextNodeId = node.id;
      run.steps.push(step);
      emit({ type: 'step:done', runId: run.id, step, retry: true, nextNodeId: node.id });
      // currentId remains unchanged
    }
  } catch (err) {
    run.status = 'error';
    run.stopReason = `engine error: ${err.message}`;
    run.error = err.stack || err.message;
  }

  clearTimeout(timer);
  opts.signal?.removeEventListener('abort', abort);
  run.finishedAt = Date.now();
  run.durationMs = run.finishedAt - startedAt;
  run.vars = vars;
  emit({ type: 'run:end', runId: run.id, status: run.status, score: run.score, outcome: run.outcome, stopReason: run.stopReason, durationMs: run.durationMs });
  return run;
}

function addUsage(total, usage, count = true) {
  if (count) total.requests++;
  for (const key of ['promptTokens', 'completionTokens', 'totalTokens']) total[key] += usage?.[key] || 0;
}

async function withAbort(promise, signal) {
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort);
  });
  try { return await Promise.race([promise, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

function prepCondition(cond, allowExpr, vars = {}) {
  if (!cond) return cond;
  const walk = (c) => {
    if (!c) return c;
    const out = { ...c };
    if (!allowExpr && c.type === 'expr') {
      out.__denied = true;
    }
    // Interpolate variable placeholders in condition string value (e.g. contains: "{{$code}}")
    if (typeof out.value === 'string' && out.value.includes('{{')) {
      out.value = interpolate(out.value, vars);
    }
    if (Array.isArray(out.values)) {
      out.values = out.values.map((v) => typeof v === 'string' && v.includes('{{') ? interpolate(v, vars) : v);
    }
    if (out.type === 'expr') {
      out.vars = { ...vars };
    }
    for (const k of ['all', 'any']) {
      if (Array.isArray(c[k])) out[k] = c[k].map(walk);
    }
    return out;
  };
  return walk(cond);
}

/**
 * Runs a flow across N repeats x M model targets.
 * @param {object} flow
 * @param {Array<{label:string, client:object}>} targets
 */
export async function runBatch(flow, targets, opts = {}) {
  const { repeats = 1, concurrency = 1 } = opts;
  if (![repeats, concurrency].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError('Use positive integer batch sizes.');
  // Compute jobs on demand. A large cancelled benchmark should not allocate its entire queue.
  const total = targets.length * repeats;
  if (!Number.isSafeInteger(total)) throw new RangeError('Batch is too large.');
  const results = [];
  let cursor = 0;
  async function worker(end) {
    while (cursor < end) {
      if (opts.signal?.aborted || opts.shouldStop?.() || opts.stopScheduling?.()) return;
      const slot = cursor++;
      const target = targets[opts.interleave ? slot % targets.length : Math.floor(slot / repeats)];
      const index = opts.interleave ? Math.floor(slot / targets.length) : slot % repeats;
      if (opts.skipJob?.(target.label, index)) continue;
      const run = await runFlow(flow, target.client, {
        ...opts,
        modelLabel: target.label,
        seedIndex: index,
      });
      results[slot] = run;
      opts.onRunComplete?.(run);
    }
  }
  const drain = end => Promise.all(Array.from({ length: Math.min(concurrency, end - cursor) }, () => worker(end)));
  // Let each model finish its first real run before scheduling repeats for it.
  if (opts.interleave) await drain(targets.length);
  await drain(total);
  return results.filter(Boolean);
}

/** Computes summary statistics from a run collection. */
export function summarize(runs) {
  const byModel = Object.create(null);
  for (const r of runs) {
    const key = r.model || '(no model)';
    const m = byModel[key] ||= {
      model: key, runs: 0, score: 0, scores: [], outcomes: Object.create(null), steps: 0,
      requests: 0, tokens: 0, judgeRequests: 0, judgeTokens: 0, durationMs: 0, errors: 0, nodeVisits: Object.create(null), firstTryWins: 0, retries: 0,
    };
    m.runs++;
    m.score += r.score || 0;
    m.scores.push(r.score || 0);
    m.outcomes[r.outcome || r.status] = (m.outcomes[r.outcome || r.status] || 0) + 1;
    m.steps += r.steps?.length || 0;
    m.requests += r.usage?.requests || 0;
    m.tokens += r.usage?.totalTokens || 0;
    m.judgeRequests += r.usage?.judgeRequests || 0;
    m.judgeTokens += r.usage?.judgeTokens || 0;
    m.durationMs += r.durationMs || 0;
    if (r.status === 'error') m.errors++;
    for (const [id, c] of Object.entries(r.visits || {})) m.nodeVisits[id] = (m.nodeVisits[id] || 0) + c;
    const retried = (r.steps || []).filter((s) => s.action === 'fallback:retry').length;
    m.retries += retried;
    if (retried === 0 && r.outcome === 'pass' && !Object.values(r.visits || {}).some(v => v > 1)) m.firstTryWins++;
  }
  for (const m of Object.values(byModel)) {
    m.avgScore = m.runs ? m.score / m.runs : 0;
    m.avgSteps = m.runs ? m.steps / m.runs : 0;
    m.avgDurationMs = m.runs ? m.durationMs / m.runs : 0;
    m.passRate = m.runs ? (m.outcomes.pass || 0) / m.runs : 0;
    m.stdDev = stdDev(m.scores);
  }
  return {
    total: runs.length,
    byModel: Object.values(byModel).sort((a, b) => b.avgScore - a.avgScore),
  };
}

function stdDev(xs) {
  if (xs.length < 2) return 0;
  const mu = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - mu) ** 2, 0) / (xs.length - 1));
}
