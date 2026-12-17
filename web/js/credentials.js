// The API key and optional relay token belong to a specific endpoint and transport.
// Pairing codes are per-process and never persisted.
export const preferenceKey = 'edge_connection';
const sessionKey = 'edge_session_credentials';
export function clearSessionKeys() {
  try {
    sessionStorage.removeItem(sessionKey);
  } catch {
    /* Session storage unavailable. */
  }
}
const encoder = new TextEncoder();
const encode = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
const decode = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
export const scopeOf = (config) =>
  JSON.stringify([config.baseUrl, config.route, config.proxy || '', config.workerUrl || '']);
const random = (n) => crypto.getRandomValues(new Uint8Array(n));

async function derive(password, salt) {
  if (!globalThis.crypto?.subtle) throw new Error('Vault requires HTTPS or localhost and Web Crypto.');
  const seed = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt },
    seed,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function seal(secrets, password, scope) {
  if (!password.trim()) throw new Error('Enter a passphrase to encrypt the keys.');
  const salt = random(16),
    iv = random(12);
  const key = await derive(password, salt);
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(scope) },
    key,
    encoder.encode(JSON.stringify(secrets)),
  );
  return { v: 1, salt: encode(salt), iv: encode(iv), data: encode(new Uint8Array(data)) };
}

export async function unseal(vault, password, scope) {
  if (!globalThis.crypto?.subtle) throw new Error('Open this site over HTTPS or localhost to unlock.');
  try {
    if (vault.v !== 1) throw new Error();
    const key = await derive(password, decode(vault.salt));
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: decode(vault.iv), additionalData: encoder.encode(scope) },
      key,
      decode(vault.data),
    );
    return readSecrets(JSON.parse(new TextDecoder().decode(plain)));
  } catch {
    throw new Error(
      'Could not unlock. Check your passphrase and the saved connection. Your vault is unchanged.',
    );
  }
}

function readSecrets(data) {
  if (typeof data?.apiKey !== 'string' || typeof data?.workerToken !== 'string')
    throw new Error('Invalid saved credentials.');
  return { apiKey: data.apiKey, workerToken: data.workerToken };
}

export function restoreCredentials(config, saved) {
  const storage = saved.storage || 'memory';
  config.storage = storage;
  if (storage === 'memory') return;
  if (storage === 'vault') {
    config.vault = saved.vault;
    config.locked = true;
    config.needsKey = true;
    return;
  }
  if (!['session', 'device'].includes(storage)) throw new Error('Unknown storage setting.');
  const entry = storage === 'session' ? JSON.parse(sessionStorage.getItem(sessionKey)) : saved.device;
  if (entry && entry.id === saved.keyId && entry.scope === scopeOf(config))
    Object.assign(config, readSecrets(entry));
}

// Separate preparation from committing so a cancelled dialog cannot publish a late encryption result.
export async function prepareCredentials(config, previous, password) {
  const { baseUrl, model, route, workerUrl, apiKey, workerToken } = config;
  const storage = apiKey || workerToken ? config.storage : 'memory';
  const record = { baseUrl, model, route, workerUrl, storage, testTokens: config.testTokens, preferredStorage: config.storage, needsKey: !!apiKey };
  const scope = scopeOf(config);
  const secrets = { apiKey, workerToken };
  let session;
  if (storage === 'vault') {
    const unchanged =
      previous.vault &&
      !previous.locked &&
      scope === scopeOf(previous) &&
      apiKey === previous.apiKey &&
      workerToken === previous.workerToken;
    record.vault = unchanged && !password ? previous.vault : await seal(secrets, password, scope);
  } else if (storage === 'session' || storage === 'device') {
    record.keyId = encode(random(16));
    const entry = { ...secrets, id: record.keyId, scope };
    if (storage === 'session') session = entry;
    else record.device = entry;
  }
  return { record, session };
}

export function commitCredentials({ record, session }) {
  let before;
  try {
    if (session) {
      before = sessionStorage.getItem(sessionKey);
      sessionStorage.setItem(sessionKey, JSON.stringify(session));
    }
    localStorage.setItem(preferenceKey, JSON.stringify(record));
  } catch {
    if (session && before !== undefined) {
      try {
        if (before === null) sessionStorage.removeItem(sessionKey);
        else sessionStorage.setItem(sessionKey, before);
      } catch {
        /* No access to session storage. */
      }
    }
    throw new Error('Browser storage unavailable or full. Free space or allow storage, then try again.');
  }
  if (!session) clearSessionKeys();
}

export function clearCredentials(config) {
  const { baseUrl, model, route, workerUrl } = config;
  const needsKey = !!(config.needsKey || config.apiKey);
  commitCredentials({ record: { baseUrl, model, route, workerUrl, storage: 'memory', needsKey } });
  Object.assign(config, {
    apiKey: '',
    workerToken: '',
    bridgeCode: '',
    storage: 'memory',
    vault: null,
    locked: false,
    needsKey,
  });
}
