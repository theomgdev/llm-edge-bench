// Keep decimal totals stable at boundaries such as 0.1 + 0.2 = 0.3.
export function addPoints(total, points) {
  const sum = total + points;
  if (Number.isInteger(sum) || !points || !total) return sum;
  return Number(sum.toPrecision(15));
}

export function usesScore(condition) {
  return (
    condition?.type === 'score' ||
    ['all', 'any'].some((key) => Array.isArray(condition?.[key]) && condition[key].some(usesScore))
  );
}

export function scoreRuleError(c) {
  if (!['current', 'entry'].includes(c.basis ?? 'current')) return 'Unknown score timing.';
  if (c.op === 'between') {
    if (!Number.isFinite(c.min) || !Number.isFinite(c.max) || c.min > c.max)
      return 'Enter an ordered range of points.';
  } else if (!Number.isFinite(c.value)) return 'Enter a point threshold.';
  return '';
}

// Check whether a previous threshold with the same timing already takes the whole range.
// Keep strict and inclusive boundaries distinct, including when a rule is inverted.
export function scoreShadowed(c, earlier) {
  if (scoreRuleError(c) || c.all || c.any) return false;
  const basis = c.basis ?? 'current';
  const raw = c.op ?? 'gte';
  const op = c.negate ? { gte: 'lt', gt: 'lte', lt: 'gte', lte: 'gt', ne: 'eq', eq: 'ne' }[raw] : raw;
  const lower = op === 'gte' || op === 'gt';
  const upper = op === 'lte' || op === 'lt';
  const min = lower || op === 'eq' ? c.value : op === 'between' ? c.min : -Infinity;
  const max = upper || op === 'eq' ? c.value : op === 'between' ? c.max : Infinity;
  const covered = earlier.some(
    (r) =>
      r.basis === basis &&
      (r.lower
        ? min > r.value || (min === r.value && (r.inclusive || op === 'gt'))
        : max < r.value || (max === r.value && (r.inclusive || op === 'lt'))),
  );
  if ((lower || upper) && !covered)
    earlier.push({ basis, lower, value: c.value, inclusive: op === 'gte' || op === 'lte' });
  return covered;
}
