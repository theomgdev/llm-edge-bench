// Standalone helper for the hosted workbench. Node.js 18+, no packages.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const local = (url) => ['localhost', '[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
// Standalone download. Keep private address handling in sync with web/js/endpoints.js.
const lan = (url) => /^(?:10\.\d+|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(url.hostname) ||
  /^\[f[cd][0-9a-f]{2}:/.test(url.hostname);
const http = (url) =>
  ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;

export function createBridge(
  base = 'http://127.0.0.1:20128/v1',
  site = 'https://theomgdev.github.io',
  key = '',
) {
  const upstream = new URL(base);
  const page = new URL(site);
  if ((!local(upstream) && !lan(upstream) && upstream.protocol !== 'https:') || !http(upstream))
    throw new Error('Use a local IP address or HTTPS API base URL.');
  if (!http(page) || page.pathname !== '/' || (!local(page) && page.protocol !== 'https:'))
    throw new Error('Use a single HTTPS site origin or a local development origin.');
  const target = upstream.href.replace(/\/+$/, '');
  const token = randomBytes(16).toString('hex');
  const server = createServer(async (req, res) => {
    const fail = (status, message) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: message }));
    };
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    if (req.headers.host !== `127.0.0.1:${req.socket.localPort}` || req.headers.origin !== page.origin)
      return fail(403, 'Site not paired.');
    res.setHeader('Access-Control-Allow-Origin', page.origin);
    if (req.url !== '/api/llm') return fail(404, 'Unknown route.');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type, X-Edge-Bridge',
      });
      return res.end();
    }
    if (req.method !== 'POST') return fail(405, 'Use POST.');
    if (req.headers['x-edge-bridge'] !== token) return fail(403, 'Check the pairing code.');
    if (req.headers['content-type'] !== 'application/json') return fail(415, 'Expected JSON.');

    let body;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 8 * 1024 * 1024) return fail(413, 'Request too large.');
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks));
    } catch {
      return fail(400, 'Invalid JSON.');
    }
    if (body?.baseUrl !== target) return fail(409, 'Base URL differs from the paired API.');
    const list = body.method === 'GET' && body.path === '/models';
    const chat = body.method === 'POST' && body.path === '/chat/completions';
    if (!list && !chat) return fail(404, 'Unknown API request.');

    // Construct a fresh request. Never relay browser cookies, pairing codes or arbitrary headers.
    const headers = { accept: 'application/json', 'content-type': 'application/json' };
    if (key || body.apiKey) headers.authorization = `Bearer ${key || body.apiKey}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    res.on('close', () => controller.abort());
    try {
      const response = await fetch(target + body.path, {
        method: body.method,
        headers,
        body: list ? undefined : JSON.stringify(body.payload),
        signal: controller.signal,
        redirect: 'error',
      });
      const data = await response.text();
      res.writeHead(response.status, { 'content-type': 'application/json' });
      res.end(data);
    } catch {
      if (!res.destroyed) fail(controller.signal.aborted ? 504 : 502, 'Check the paired API.');
    } finally {
      clearTimeout(timer);
    }
  });
  return { server, token, target, origin: page.origin };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const useKey = args.at(-1) === '--use-env-key';
  if (useKey) args.pop();
  if (args.length > 2) throw new Error('Usage: node bridge.mjs [base-url] [site-origin] [--use-env-key]');
  const key = useKey ? process.env.EDGE_BRIDGE_API_KEY : '';
  if (useKey && !key) throw new Error('Set EDGE_BRIDGE_API_KEY in this terminal first.');
  const { server, token, target, origin } = createBridge(args[0], args[1], key);
  server.listen(0, '127.0.0.1', () => {
    console.log(`Pairing code: ${server.address().port}.${token}`);
    console.log(`Use only on ${origin} for ${target}. Keep this terminal open. Press Ctrl+C to stop.`);
    if (useKey) console.log('Using the terminal key. Leave the browser API key field blank.');
  });
}
