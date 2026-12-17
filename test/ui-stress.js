async () => {
  const check = (ok, message) => {
    if (!ok) throw new Error(message);
  };
  const rect = (e) => e.getBoundingClientRect();
  const overlap = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const $ = (id) => document.getElementById(id);
  const input = (id, value) => {
    $(id).value = value;
    $(id).dispatchEvent(new Event('input', { bubbles: true }));
  };
  app.setFlow(app.fromTemplate(app.templates[2]));
  const snapshot = JSON.stringify(app.flow);
  for (const key of ['p', 'f', 'c', 'e', 'i']) {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    check(!event.defaultPrevented, 'browser command intercepted');
  }
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', repeat: true, bubbles: true }));
  check(JSON.stringify(app.flow) === snapshot, 'modified or repeated keys edited the document');
  input('flowNameInput', '   ');
  check(app.flow.name === 'Untitled flow', 'blank title persisted');
  document.querySelector('.jump').click();
  check(app.graph.selectedNodeId === 'q1', 'overview selection');
  for (const el of document.querySelectorAll(
    '#inspectorBody input,#inspectorBody textarea,#inspectorBody select',
  )) {
    check(el.labels.length > 0, el.id + ' missing label');
  }
  input('nodeFallback', 'goto');
  input('nodeFallbackTarget', 'q2');
  input('nodeOnExhausted', 'goto');
  input('nodeOnExhaustedTarget', 'q2');
  app.graph.selectNode('q2');
  $('btnDeleteNode').click();
  const q = app.flow.nodes.q1;
  check(q.fallback === 'retry' && q.fallbackTarget === null, 'fallback left behind');
  check(q.onExhausted === 'stop' && q.onExhaustedTarget === null, 'exhaustion left behind');
  $('undo').click();
  app.graph.selectNode('q1');
  $('btnResetNodeDefaults').click();
  check(app.flow.nodes.q1.maxAttempts === null && app.flow.nodes.q1.fallbackTarget === null, 'overrides');
  $('btnAddBranch').click();
  input('edgeTarget', 'q1');
  input('edgeLabel', 'self');
  check(document.querySelector('g.selected .edge-label-text')?.textContent === `${app.flow.nodes.q1.edges.length}. self`, 'selected edge lost');
  $('btnBackToNode').click();
  check(app.graph.selectedNodeId === 'q1' && !app.graph.selectedEdge, 'stale branch');
  $('copyNode').click();
  const copy = app.flow.nodes[app.graph.selectedNodeId];
  check(copy.edges.find((e) => e.label === 'self').to === copy.id, 'duplicate loop');
  const scale = app.graph.scale;
  $('btnZoomIn').click();
  $('btnZoomOut').click();
  check(Math.abs(app.graph.scale - scale) < 1e-6, 'asymmetric zoom');
  for (let i = 0; i < 4; i++) $('toolAddPrompt').click();
  const starts = new Set(Object.values(app.flow.nodes).map((n) => JSON.stringify(n.ui)));
  check(starts.size === app.graph.nodeEls.size, 'nodes stacked');
  check(app.flow.nodes[app.graph.selectedNodeId].prompt === '', 'placeholder sent as content');
  $('toolToggleInspector').click();
  check($('toolToggleInspector').getAttribute('aria-expanded') === 'false', 'panel state');
  $('toolToggleInspector').click();
  $('btnToggleDrawer').click();
  check($('btnToggleDrawer').getAttribute('aria-expanded') === 'true', 'drawer state');
  $('btnToggleDrawer').click();
  let count = 0;
  for (const template of app.templates) {
    const source = JSON.stringify(template);
    app.setFlow(app.fromTemplate(template));
    const bounds = rect($('canvasContainer'));
    const cards = Array.from(document.querySelectorAll('.bench-node'), rect);
    const labels = Array.from(document.querySelectorAll('.edge-label-bg'), rect);
    const items = [...cards, ...labels];
    items.forEach((a, i) => {
      check(
        a.left >= bounds.left && a.right <= bounds.right && a.top >= bounds.top && a.bottom <= bounds.bottom,
        template.name + ' off canvas',
      );
      check(
        items.slice(i + 1).every((b) => !overlap(a, b)),
        template.name + ' overlapping label or node',
      );
    });
    for (const node of Object.values(app.flow.nodes)) {
      app.graph.selectNode(node.id);
      check($('nodeTitle').value === node.title, 'node title mismatch');
      for (const edge of node.edges) {
        app.graph.selectEdge(edge.id, node.id);
        check($('edgeTarget').value === edge.to, 'wrong target');
        check($('condType').value === (edge.condition.type || 'group'), 'wrong condition');
      }
    }
    for (let i = 0; i < 20; i++) {
      const before = JSON.stringify(app.flow);
      const add = ['toolAddPrompt', 'toolAddCode', 'toolAddEnd'][i % 3];
      $(add).click();
      const input = $('nodeTitle');
      input.value = 'Edit ' + i + ' Δ <>& "試験"';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      $('copyNode').click();
      $('btnDeleteNode').click();
      $('undo').click();
      $('redo').click();
      for (let j = 0; j < 4; j++) $('undo').click();
      count += 10;
      check(JSON.stringify(app.flow) === before, template.name + ' history mismatch at ' + i);
      const saved = JSON.parse(localStorage.getItem('llm_edge_bench_saved_flows'));
      check(JSON.stringify(saved[app.flow.id].flow) === before, 'storage mismatch');
      check(app.graph.nodeEls.size === cards.length, 'DOM count mismatch');
    }
    check(JSON.stringify(template) === source, 'template changed');
  }
  return count;
};
