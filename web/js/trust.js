// Never grant trust based on an imported ID, label or metadata.
function executableParts(flow) {
  const parts = [];
  function visit(rule) {
    if (rule?.type === 'expr') parts.push(['expr', rule.value]);
    for (const group of [rule?.all, rule?.any]) group?.forEach(visit);
  }
  for (const node of Object.values(flow.nodes)) {
    if (node.type === 'code') parts.push(['code', node.code]);
    node.edges.forEach((edge) => visit(edge.condition));
  }
  return parts.map((part) => JSON.stringify(part));
}

export function scriptApproval(templates) {
  const known = new Set(
    templates.filter((t) => ['tpl_state', 'tpl_dynamic_puzzle'].includes(t.id)).flatMap(executableParts),
  );
  const approvals = new Map();
  return (flow, models, baseUrl, ask) => {
    const scripts = executableParts(flow).filter((script) => !known.has(script));
    if (!scripts.length) return true;
    const signature = JSON.stringify([scripts, baseUrl, models]);
    if (approvals.get(flow.id) === signature) return true;
    if (
      !ask(
        'Allow JavaScript for this flow and model selection? It can execute model output. Trust lasts until reload or a script change.',
      )
    )
      return false;
    approvals.set(flow.id, signature);
    return true;
  };
}
