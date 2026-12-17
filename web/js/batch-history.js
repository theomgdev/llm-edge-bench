import { snapshot, restoreSnapshot } from './checkpoint.js';

// Full traces live in the tab. Persistent records contain metrics, never the flow or answers.
function database() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('edge-batch-history', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('index', { keyPath: 'id' });
      req.result.createObjectStore('scores', { keyPath: 'id' });
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

async function transact(mode, operation) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(['index', 'scores'], mode);
      tx.onabort = () => reject(tx.error);
      const request = operation(tx.objectStore('index'), tx.objectStore('scores'));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally {
    db.close();
  }
}

export function stamp(batch) {
  batch.createdAt ||= Date.now();
  batch.id ||= batch.createdAt + '-' + Math.random().toString(36).slice(2);
  return batch;
}

export function saveHistory(batch, hash, group) {
  const record = snapshot(stamp(batch), hash);
  const { id, createdAt, ids, repeats } = record;
  return transact('readwrite', (index, scores) => {
    index.put({ id, createdAt, ids, repeats, hash, group });
    return scores.put(record);
  });
}

export async function historyEntries(group) {
  const all = await transact('readonly', (index) => index.getAll());
  return all.filter((r) => r.group === group);
}

export async function readHistory(id, hash, flowKey, baseUrl) {
  const record = await transact('readonly', (_, scores) => scores.get(id));
  if (!record || record.id !== id || record.hash !== hash) throw new Error('Saved batch unavailable.');
  return restoreSnapshot(record, hash, flowKey, baseUrl);
}

export function forgetHistory(id) {
  return transact('readwrite', (index, scores) => {
    index.delete(id);
    return scores.delete(id);
  });
}
