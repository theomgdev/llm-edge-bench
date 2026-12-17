import { createFlow, createNode, createEdge, NODE_TYPES } from '../core/engine.js';
import { validOpeningTurns } from '../core/validation.js';
import { orderedBranches } from '../core/routing.js';

const SAVED = 'llm_edge_bench_saved_flows';
const CURRENT = 'llm_edge_bench_current_flow';
const record = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const ensure = (ok, message) => {
  if (!ok) throw new Error(message);
};

function readLibrary() {
  const raw = localStorage.getItem(SAVED);
  const data = raw === null ? {} : JSON.parse(raw);
  ensure(record(data), 'Unreadable library');
  return data;
}

function checkShape(c) {
  ensure(record(c), 'Expected a branch condition.');
  for (const key of ['all', 'any', 'values']) {
    if (c[key] == null) continue;
    ensure(Array.isArray(c[key]), `Expected a list for ${key}.`);
    if (key !== 'values') c[key].forEach(checkShape);
  }
}

// Recover incomplete legacy drafts without forcing them to pass run validation.
export function prepareFlow(data, asCopy = false) {
  ensure(record(data?.nodes), 'Expected a flow with a nodes object.');
  ensure(data.settings == null || record(data.settings), 'Invalid flow settings.');
  if (data.settings?.openingTurns != null)
    ensure(
      validOpeningTurns(data.settings.openingTurns),
      'Invalid opening conversation. Each turn needs a user message and an assistant reply.',
    );
  const flow = createFlow({ ...data, nodes: {}, id: asCopy ? undefined : data.id });
  ensure(
    typeof flow.id === 'string' && (!flow.startId || typeof flow.startId === 'string'),
    'Invalid flow or start ID.',
  );
  ensure(
    typeof flow.name === 'string' && typeof flow.description === 'string',
    'Invalid name or description.',
  );
  flow.name = flow.name.trim() || 'Untitled flow';
  const used = new Set();
  for (const [index, [id, raw]] of Object.entries(data.nodes).entries()) {
    ensure(id && record(raw) && (!raw.id || raw.id === id), `Invalid node ID at position ${index + 1}.`);
    ensure(NODE_TYPES.includes(raw.type ?? 'prompt'), `Unknown node type at ${id}.`);
    for (const key of ['fallbackTarget', 'onExhaustedTarget'])
      ensure(raw[key] == null || typeof raw[key] === 'string', 'Invalid target.');
    ensure(Array.isArray(raw.edges ?? []), `Invalid branches at ${id}.`);
    const edges = (raw.edges ?? []).map((e) => {
      ensure(record(e), `Malformed branch at ${id}.`);
      ensure(e.to == null || typeof e.to === 'string', 'Invalid branch target.');
      if (e.condition != null) checkShape(e.condition);
      const edge = createEdge(e);
      ensure(typeof edge.id === 'string' && !used.has(edge.id), 'Duplicate or invalid branch ID.');
      used.add(edge.id);
      edge.label = String(edge.label ?? '');
      return edge;
    });
    const node = {
      ...createNode({ id, type: raw.type }),
      ...raw,
      id,
      type: raw.type ?? 'prompt',
      edges: orderedBranches(edges),
    };
    if (![node.ui?.x, node.ui?.y].every(Number.isFinite) || !raw.ui) {
      node.ui = { x: (index % 3) * 420, y: Math.floor(index / 3) * 210 };
    }
    for (const field of ['title', 'prompt', 'code', 'outcome']) {
      ensure(node[field] == null || typeof node[field] === 'string', `Invalid ${field} at ${id}.`);
    }
    Object.defineProperty(flow.nodes, id, {
      value: node,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return flow;
}

export function listSavedFlows() {
  const flows = [];
  let skipped = 0;
  for (const [id, entry] of Object.entries(readLibrary())) {
    try {
      const flow = prepareFlow(entry.flow);
      ensure(flow.id === id, 'Invalid library entry');
      flows.push({ flow, updatedAt: entry.updatedAt || 0 });
    } catch {
      skipped++;
    }
  }
  return { flows: flows.sort((a, b) => b.updatedAt - a.updatedAt), skipped };
}

export function getCurrentSavedFlow() {
  const data = readLibrary();
  let current;
  try {
    current = JSON.parse(localStorage.getItem(CURRENT) || 'null');
  } catch {
    /* Library can still be recovered. */
  }
  if (current?.id && data[current.id]?.flow) {
    try {
      return prepareFlow(data[current.id].flow);
    } catch {
      /* try another draft */
    }
  } else if (current?.nodes) {
    try {
      return prepareFlow(current);
    } catch {
      /* recover the latest usable flow */
    }
  }
  return listSavedFlows().flows[0]?.flow;
}

export function saveFlow(flow, current = true) {
  try {
    const dict = readLibrary();
    const now = Date.now();
    const entry = dict[flow.id];
    if (JSON.stringify(entry?.flow) !== JSON.stringify(flow)) {
      dict[flow.id] = { flow, createdAt: entry?.createdAt || now, updatedAt: now };
      localStorage.setItem(SAVED, JSON.stringify(dict));
    }
    if (current) localStorage.setItem(CURRENT, JSON.stringify({ id: flow.id }));
    return true;
  } catch {
    return false;
  }
}

export function deleteSavedFlow(id) {
  const dict = readLibrary();
  ensure(Object.hasOwn(dict, id), 'Flow no longer exists.');
  delete dict[id];
  localStorage.setItem(SAVED, JSON.stringify(dict));
}
