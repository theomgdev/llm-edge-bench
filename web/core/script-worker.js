import { evaluateCode } from './code.js';

self.onmessage = async ({ data }) => {
  try {
    const answer = await evaluateCode(data);
    self.postMessage({ answer, vars: data.vars });
  } catch (error) {
    self.postMessage({ error: String(error?.message ?? error) });
  }
};
