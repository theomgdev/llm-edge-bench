import { scoreShadowed } from './score.js';
import { describeCondition } from './matchers.js';

// Only a positive, top-level "always" is a default route. Inside a group it is a boolean.
export function isOtherwise(edge) {
  const c = edge?.condition;
  return c?.type === 'always' && !c.negate && !c.all && !c.any;
}

// Raw JSON can bypass the editor. Preserve ordinary rule order and never mutate the input.
export function orderedBranches(edges = []) {
  if (!edges?.length) return [];
  return [...edges.filter((e) => !isOtherwise(e)), ...edges.filter(isOtherwise)];
}

export function branchLabel(edge, edges) {
  if (!isOtherwise(edge)) return edge.label || describeCondition(edge.condition);
  if (edges?.length === 1) return edge.label && !/^otherwise$/i.test(edge.label) ? edge.label : 'Continue';
  return edge.label && !/^otherwise$/i.test(edge.label) ? `Otherwise · ${edge.label}` : 'Otherwise';
}

// Each threshold removes one end of the remaining integer grade interval.
// Other conditions may narrow it further, so show exact ranges only for a pure grade sequence.
export function branchPlan(edges) {
  const thresholds = [];
  let low = 0,
    high = 100,
    pure = true,
    fallback = false;
  return orderedBranches(edges).map((edge) => {
    const c = edge.condition;
    const entry = { edge };
    if (isOtherwise(edge)) {
      if (fallback) entry.warning = 'Only the first Otherwise can run.';
      else if (pure && low <= high && (low > 0 || high < 100))
        entry.band = low === high ? String(low) : `${low}–${high}`;
      fallback = true;
    } else if (c?.type === 'judge' && !c.all && !c.any && Number.isInteger(c.threshold)) {
      const from = c.negate ? low : Math.max(low, c.threshold);
      const to = c.negate ? Math.min(high, c.threshold - 1) : high;
      if (from > to)
        entry.warning =
          c.negate && c.threshold === 0
            ? 'Grades cannot be below 0.'
            : 'Earlier rules already take these grades. Move this rule up or change its threshold.';
      else if (pure) {
        entry.band = from === to ? String(from) : `${from}–${to}`;
        entry.example = c.negate ? to : from;
      }
      if (c.negate) low = Math.max(low, c.threshold);
      else high = Math.min(high, c.threshold - 1);
      return entry;
    } else {
      if (c?.type === 'score' && scoreShadowed(c, thresholds))
        entry.warning =
          'An earlier rule already takes these totals. Move this rule up or change its threshold.';
      pure = false;
    }
    if (low > high) entry.warning ||= 'Earlier rules cover every grade.';
    return entry;
  });
}
