// One opt-in checkpoint per tab. Never serialize client settings, prompt text, answers or code.
export const checkpointKey = 'edge_batch_checkpoint';
export const completed = (r) => r.status !== 'stopped' || r.stopReason !== 'stopped by user';

export async function fingerprint(flowKey, baseUrl) {
  if (!globalThis.crypto?.subtle) return '';
  const bytes = new TextEncoder().encode(JSON.stringify([flowKey, baseUrl]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function compact(run) {
  const { model, repeatIndex, status, outcome, score, durationMs, httpStatus, errorCode } = run;
  return {
    model,
    repeatIndex,
    status,
    outcome,
    score,
    durationMs,
    httpStatus,
    errorCode,
    usage: {
      requests: run.usage?.requests,
      totalTokens: run.usage?.totalTokens,
      judgeRequests: run.usage?.judgeRequests,
      judgeTokens: run.usage?.judgeTokens,
    },
    steps: run.steps?.map((s) => (s.action === 'fallback:retry' ? { action: s.action } : {})),
    visits: run.visits,
    summaryOnly: true,
  };
}

export function counts(batch) {
  const finished = batch.runs.filter(completed);
  const skipped =
    batch.blocked.size * batch.repeats - finished.filter((r) => batch.blocked.has(r.model)).length;
  return { skipped, pending: batch.total - skipped - finished.length };
}

export function snapshot(batch, hash) {
  const { ids, repeats, concurrency } = batch;
  const runs = batch.runs.filter(completed).map(compact);
  const { id, createdAt, judgePolicy } = batch;
  return { id, createdAt, judgePolicy, hash, ids, repeats, concurrency, runs, blocked: [...batch.blocked] };
}

export function saveCheckpoint(batch, hash) {
  sessionStorage.setItem(checkpointKey, JSON.stringify(snapshot(batch, hash)));
}

export function loadCheckpoint(hash, flowKey, baseUrl) {
  if (!hash) return null;
  const raw = sessionStorage.getItem(checkpointKey);
  if (!raw) return null;
  return restoreSnapshot(JSON.parse(raw), hash, flowKey, baseUrl);
}

export function restoreSnapshot(record, hash, flowKey, baseUrl) {
  const { hash: saved, ids, repeats, concurrency, runs, blocked } = record;
  if (saved !== hash) return null;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    !ids.every((id) => typeof id === 'string' && id.trim()) ||
    !Number.isInteger(repeats) ||
    repeats < 1 ||
    !Number.isSafeInteger(ids.length * repeats) ||
    !Number.isSafeInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 256 ||
    !Array.isArray(runs) ||
    !Array.isArray(blocked) ||
    !blocked.every((id) => ids.includes(id))
  )
    throw new Error('Invalid checkpoint.');
  const issues = Object.create(null),
    seen = new Set();
  for (const r of runs) {
    const id = JSON.stringify([r.model, r.repeatIndex]);
    if (
      seen.has(id) ||
      !ids.includes(r.model) ||
      !Number.isInteger(r.repeatIndex) ||
      r.repeatIndex < 0 ||
      r.repeatIndex >= repeats ||
      !r.summaryOnly ||
      !Number.isFinite(r.score) ||
      !Number.isFinite(r.durationMs) ||
      !Array.isArray(r.steps)
    )
      throw new Error('Invalid checkpoint.');
    seen.add(id);
    if (r.status === 'error')
      issues[r.model] = r.httpStatus
        ? `HTTP ${r.httpStatus} during the previous run.`
        : 'Error during the previous run.';
  }
  const batch = {
    id: record.id,
    createdAt: record.createdAt,
    judgePolicy: record.judgePolicy,
    flowKey,
    baseUrl,
    ids,
    repeats,
    concurrency,
    runs,
    total: ids.length * repeats,
    blocked: new Set(blocked),
    issues,
    recovered: true,
    reason: 'Restored',
  };
  return Object.assign(batch, counts(batch));
}
