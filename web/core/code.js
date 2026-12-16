// Trusted author scripts only. Workers bound execution time, they are not a sandbox.
export function compile(code) {
  return new Function(
    'context',
    'vars',
    'history',
    'lastAnswer',
    `
    "use strict";
    const { input, step, node, run } = context;
    ${code}
  `,
  );
}

export async function evaluateCode(ctx) {
  const result = await compile(ctx.node.code)(ctx, ctx.vars, ctx.history, ctx.lastAnswer);
  return typeof result === 'object' && result !== null ? JSON.stringify(result) : String(result ?? '');
}

export async function executeCode(ctx, signal) {
  const ms = Number(ctx.node.timeoutMs) || 5000;
  let worker, timer, abort;
  try {
    signal?.throwIfAborted();
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Code timeout (${ms} ms)`)), ms);
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort);
    });
    if (typeof Worker === 'undefined') return await Promise.race([evaluateCode(ctx), deadline]);
    worker = new Worker(new URL('./script-worker.js', import.meta.url), { type: 'module' });
    const output = new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => (data.error != null ? reject(new Error(data.error)) : resolve(data));
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage(ctx);
    });
    const result = await Promise.race([output, deadline]);
    for (const key of Object.keys(ctx.vars)) delete ctx.vars[key];
    Object.assign(ctx.vars, result.vars);
    return result.answer;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    worker?.terminate();
  }
}
