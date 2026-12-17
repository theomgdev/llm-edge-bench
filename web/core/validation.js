import { CONDITION_TYPES, NUMERIC_OPS, NUMERIC_WHICH } from './matchers.js';

import { scoreRuleError } from './score.js';
import { checkJudge, usesJudge } from './judge.js';

const numeric = (v) =>
  ['number', 'string'].includes(typeof v) && String(v).trim() && Number.isFinite(Number(v));
const positive = (v) => Number.isSafeInteger(v) && v > 0;

export function validOpeningTurns(turns) {
  return Array.isArray(turns) && turns.every(pair =>
    ['user', 'assistant'].every(role => typeof pair?.[role] === 'string' && pair[role].trim()));
}

export function checkLimits(settings, errors) {
  if (settings.openingTurns != null && !validOpeningTurns(settings.openingTurns))
    errors.push('Opening conversation needs a user message and assistant reply for each turn.');
  if (settings.judge != null) checkJudge(settings.judge, msg => errors.push(msg));
  for (const key of ['maxSteps', 'maxMs', 'defaultMaxAttempts', 'historyTurns']) {
    if (settings[key] != null && !positive(settings[key])) errors.push(`${key} must be a positive integer.`);
  }
}

export function checkNode(n, error) {
  if (!['prompt', 'code', 'score', 'end'].includes(n.type ?? 'prompt')) error('Unknown node type.');
  if (n.maxAttempts != null && !positive(n.maxAttempts)) error('Attempts must be a positive integer.');
  if (n.type === 'code' && n.timeoutMs != null && !positive(n.timeoutMs)) error('Invalid timeout.');
  if (n.score != null && !numeric(n.score)) error('Invalid score.');
  if (n.judge != null) checkJudge(n.judge, error, !!usesJudge(n));
  if (usesJudge(n)) {
    if (n.type === 'end') error('Outcome nodes cannot request a judgment.');
    if (typeof n.judge?.rubric !== 'string' || !n.judge.rubric.trim()) error('Enter a rubric for the LLM judge.');
  }
  if (n.type === 'score') {
    if (usesJudge(n) || Number(n.score)) error('Score gates only route points. Set any bonus on the branch.');
    if (n.edges?.some(e => !['score','always'].includes(e.condition?.type) || e.condition.all || e.condition.any))
      error('Choose Flow score or Otherwise on a score gate.');
  }
  if (n.type === 'end' && n.edges?.length) error('Outcome nodes cannot have outgoing branches.');
}

export function checkCondition(c, error) {
  if (!c || typeof c !== 'object') return error('Missing condition.');
  if (c.all || c.any) {
    const group = c.all || c.any;
    if (!Array.isArray(group) || !group.length || (c.all && c.any)) return error('Invalid condition group.');
    for (const item of group) checkCondition(item, error);
    return;
  }
  if (!CONDITION_TYPES.some((t) => t.id === c.type)) return error('Unknown condition.');
  const value = String(c.value ?? '');
  if (['contains', 'word', 'startsWith', 'endsWith', 'regex', 'expr'].includes(c.type) && !value.trim())
    error('Empty match value.');
  if (['anyOf', 'allOf'].includes(c.type)) {
    const items = c.values ?? value.split('\n');
    if (!Array.isArray(items) || !items.some((v) => String(v).trim())) error('Enter at least one match.');
  }
  if (c.type === 'judge' && (!Number.isInteger(c.threshold) || c.threshold < 0 || c.threshold > 100))
    error('Approval threshold must be an integer from 0 to 100.');
  if (c.type === 'regex') {
    try {
      new RegExp(value, c.flags ?? 'i');
    } catch (e) {
      error(`Invalid regex: ${e.message}`);
    }
  }
  if (c.type === 'expr') {
    try {
      new Function(
        'text',
        'numbers',
        'vars',
        `"use strict"; return (${value.replace(/\{\{[^}]+\}\}/g, '0')});`,
      );
    } catch (e) {
      error(`Invalid expression: ${e.message}`);
    }
  }
  if (c.type === 'score') {
    if (!NUMERIC_OPS.some(o => o.id === (c.op ?? 'gte'))) error('Unknown comparison.');
    const problem = scoreRuleError(c);
    if (problem) error(problem);
  }
  if (c.type === 'numeric') {
    if (!NUMERIC_OPS.some((o) => o.id === (c.op ?? 'eq'))) error('Unknown comparison.');
    if (!NUMERIC_WHICH.some((o) => o.id === (c.which ?? 'any'))) error('Unknown number selection.');
    if (c.tolerance != null && (!numeric(c.tolerance) || c.tolerance < 0)) error('Invalid tolerance.');
    if (c.op === 'between') {
      if (!numeric(c.min) || !numeric(c.max) || Number(c.min) > Number(c.max))
        error('Invalid numeric range.');
    } else if (!numeric(c.value) && !value.includes('{{')) error('Enter a number.');
  }
  if (c.type === 'length') {
    if (
      [c.min, c.max].some((n) => n != null && (!Number.isInteger(+n) || n < 0)) ||
      (c.min != null && c.max != null && +c.min > +c.max)
    )
      error('Invalid length range.');
  }
}
