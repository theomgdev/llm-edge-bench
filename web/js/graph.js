/**
 * graph.js — interactive DAG/graph visualizer & canvas editor.
 *
 * Direct DOM + SVG rendering. Zero framework dependencies.
 * Supports:
 *   - Pan & zoom (wheel, drag background)
 *   - Node drag & snap
 *   - Port-to-port edge dragging
 *   - Live node glow during benchmark execution
 *   - SVG cubic bezier curves with directional arrows & condition badges
 */

import { usesJudge } from '../core/judge.js';
import { branchLabel, isOtherwise, branchPlan } from '../core/routing.js';
import { nodeLabel } from '../core/engine.js';

import { $, esc, icon, glyph, kind } from './ui.js';

function graphBranches(edges) {
  const numbered = edges.filter((e) => !isOtherwise(e)).length > 1;
  return branchPlan(edges).map(({ edge, band }, index) => {
    const prefix = numbered && !isOtherwise(edge) ? `${index + 1}. ` : '';
    const label =
      numbered && band && !edge.label && !isOtherwise(edge) ? `Grade ${band}` : branchLabel(edge, edges);
    return { edge, caption: prefix + label };
  });
}

export class GraphView {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.container
   * @param {SVGSVGElement} opts.svg
   * @param {SVGGElement} opts.edgesLayer
   * @param {HTMLElement} opts.nodesLayer
   * @param {SVGPathElement} opts.draftEdge
   * @param {HTMLElement} opts.emptyHint
   * @param {HTMLElement} opts.hudZoom
   * @param {HTMLElement} opts.hudNodeCount
   * @param {HTMLElement} opts.hudEdgeCount
   * @param {(nodeId:string|null)=>void} opts.onSelectNode
   * @param {(edgeId:string|null, fromNodeId:string|null)=>void} opts.onSelectEdge
   * @param {(fromNodeId:string, toNodeId:string)=>void} opts.onCreateEdge
   * @param {()=>void} opts.onFlowMutated
   */
  constructor(opts) {
    this.opts = opts;
    this.flow = null;

    // Viewport transform: pan (x,y) and scale
    this.panX = 40;
    this.panY = 40;
    this.scale = 1.0;

    this.selectedNodeId = null;
    this.selectedEdge = null; // { edgeId, fromNodeId }

    this.activeNodeId = null; // for live run highlighting
    this.activeEdgeId = null;

    // Drag states
    this.isPanning = false;
    this.panStart = { x: 0, y: 0 };

    this.draggingNode = null; // { id, startX, startY, origX, origY }
    this.draftConn = null; // { fromNodeId, startX, startY }

    this.nodeEls = new Map(); // id -> HTMLElement

    const narrow = matchMedia('(max-width:720px)');
    const mode = () => {
      $('switchView').hidden = !narrow.matches;
      this.setOutline(narrow.matches);
    };
    narrow.addEventListener('change', mode);
    $('switchView').onclick = () => this.setOutline(!this.outline);
    mode();
    this.#initEvents();
  }

  setOutline(enabled) {
    this.outline = enabled;
    this.opts.container.classList.toggle('list-mode', enabled);
    $('outline').hidden = !enabled;
    $('switchView').innerHTML = enabled ? icon('layout') + 'Graph' : icon('batch') + 'List';
    if (this.flow) {
      this.render();
      if (!enabled) this.fitView();
    }
  }

  #renderOutline() {
    const list = $('outline');
    const scroll = list.scrollTop;
    list.replaceChildren();
    if (!this.outline) return;
    for (const node of Object.values(this.flow.nodes)) {
      const card = document.createElement('article');
      card.className = 'outline-card';
      card.dataset.nodeId = node.id;
      const heading = document.createElement('button');
      heading.innerHTML = `${glyph(node)}<strong>${esc(nodeLabel(node))}${usesJudge(node) ? ' · Judge' : ''}</strong>
        ${this.flow.startId === node.id ? '<small>Start</small>' : ''}
        ${icon('right')}<p>${esc(node.type === 'end' ? (node.outcome || 'End') + ' · ' + node.score + ' pts' : node.type === 'score' ? 'Route by total points' : node.type === 'code' ? node.code : node.prompt)}</p>`;
      heading.onclick = () => this.selectNode(node.id);
      card.append(heading);
      for (const { edge, caption } of graphBranches(node.edges)) {
        const btn = document.createElement('button');
        btn.innerHTML = `<small>${esc(caption)}</small> → ${esc(nodeLabel(this.flow.nodes[edge.to]))}`;
        btn.onclick = () => this.selectEdge(edge.id, node.id);
        card.append(btn);
      }
      list.append(card);
    }
    list.scrollTop = scroll;
  }

  setFlow(flow) {
    this.cancelDrag();
    this.flow = flow;
    this.selectedNodeId = null;
    this.selectedEdge = null;
    this.activeNodeId = null;
    this.activeEdgeId = null;
    this.render();
  }

  render() {
    this.#applyTransform();
    this.#renderNodes();
    this.#renderEdges();
    this.#updateHud();
    this.#renderOutline();
  }

  selectNode(id) {
    this.selectedNodeId = id;
    this.selectedEdge = null;
    for (const [nid, el] of this.nodeEls.entries()) {
      el.classList.toggle('selected', nid === id);
    }
    this.#updateEdgeStyles();
    this.opts.onSelectNode?.(id);
  }

  selectEdge(edgeId, fromNodeId) {
    this.selectedEdge = edgeId ? { edgeId, fromNodeId } : null;
    this.selectedNodeId = null;
    for (const el of this.nodeEls.values()) el.classList.remove('selected');
    this.#updateEdgeStyles();
    this.opts.onSelectEdge?.(edgeId, fromNodeId);
  }

  clearSelection() {
    this.selectedNodeId = null;
    this.selectedEdge = null;
    for (const el of this.nodeEls.values()) el.classList.remove('selected');
    this.#updateEdgeStyles();
    this.opts.onClearSelection?.();
  }

  setActiveRunState(nodeId, edgeId) {
    this.activeNodeId = nodeId;
    this.activeEdgeId = edgeId;
    for (const el of $('outline').children) el.classList.toggle('is-active', el.dataset.nodeId === nodeId);
    for (const [nid, el] of this.nodeEls.entries()) {
      el.classList.toggle('is-active', nid === nodeId);
    }
    this.#updateEdgeStyles();
  }

  // ---------------------------------------------------------------- Nodes rendering
  #renderNodes() {
    const layer = this.opts.nodesLayer;
    layer.innerHTML = '';
    this.nodeEls.clear();

    if (!this.flow) return;
    const nodes = Object.values(this.flow.nodes || {});
    this.opts.emptyHint.hidden = !!nodes.length;

    for (const node of nodes) {
      const el = document.createElement('div');
      const nodeTypeClass =
        node.type === 'end' ? 'node-end' : node.type === 'code' ? 'node-code' : 'node-prompt';
      el.className = `bench-node ${nodeTypeClass}`;
      if (node.id === this.flow.startId) el.classList.add('start-node');
      if (node.id === this.selectedNodeId) el.classList.add('selected');
      if (node.id === this.activeNodeId) el.classList.add('is-active');

      const x = node.ui?.x ?? 80;
      const y = node.ui?.y ?? 80;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.dataset.nodeId = node.id;

      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      el.classList.add(kind(node));
      const end = node.type === 'end';
      const title = nodeLabel(node);
      const body =
        node.type === 'score' ? 'Route by total points' : node.type === 'code' ? node.code : node.prompt;
      const attempts = node.maxAttempts ?? (node.type === 'code' ? 1 : this.flow.settings.defaultMaxAttempts);
      const points = Number(node.score) || 0;
      el.setAttribute('aria-label', [node.type, title, node.outcome, body].filter(Boolean).join(', '));
      el.title = [title, body].filter(Boolean).join('\n');
      el.innerHTML = `
        ${node.id === this.flow.startId ? `<span class="start-tag">${icon('run')}Start</span>` : ''}
        <div class="node-header">
          ${glyph(node)}
          <span>${end ? esc(node.outcome || 'Outcome') : node.type === 'score' ? 'Score gate' : node.type}</span>
          ${usesJudge(node) ? '<small class="judge-tag">Judge</small>' : ''}
          ${end || node.type === 'score' || node.edges.some(isOtherwise) ? '' : `<span class="attempts" title="Maximum attempts">${icon('retry')}${esc(attempts)}×</span>`}
        </div>
        <div class="node-title">${esc(title)}</div>
        ${
          end
            ? `<div class="node-score">${points > 0 ? '+' : ''}${points} pts${body ? ' · ' + esc(body) : ''}</div>`
            : `<div class="node-body">${esc(body || (node.type === 'prompt' ? 'No prompt yet' : 'No code yet'))}</div>`
        }
        <div class="port port-in" data-port="in"></div>
        ${end ? '' : '<div class="port port-out" data-port="out" title="Drag to connect"></div>'}
      `;
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.selectNode(node.id);
        }
      });
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !e.isPrimary || e.target.dataset.port === 'out') return;
        e.stopPropagation();
        this.draggingNode = {
          id: node.id,
          startX: e.clientX,
          startY: e.clientY,
          origX: x,
          origY: y,
        };
      });

      // Port dragging (create edge)
      const outPort = el.querySelector('.port-out');
      if (outPort) {
        outPort.addEventListener('pointerdown', (e) => {
          if (e.button !== 0 || !e.isPrimary || this.locked) return;
          e.stopPropagation();
          const p = this.#getPortPos(node.id, 'out');
          this.draftConn = { fromNodeId: node.id, startX: p.x, startY: p.y };
          this.opts.draftEdge.style.display = 'block';
        });
      }

      layer.appendChild(el);
      this.nodeEls.set(node.id, el);
    }
  }

  // ---------------------------------------------------------------- Edges rendering
  #renderEdges() {
    const layer = this.opts.edgesLayer;
    layer.innerHTML = '';
    if (!this.flow) return;

    for (const node of Object.values(this.flow.nodes || {})) {
      const lanes = new Map();
      for (const { edge, caption } of graphBranches(node.edges)) {
        if (!edge.to || !this.flow.nodes[edge.to]) continue;
        const lane = lanes.get(edge.to) || 0;
        lanes.set(edge.to, lane + 1);
        const g = this.#createEdgeGroup(node.id, edge, lane, caption);
        if (g.classList.contains('loop')) layer.prepend(g);
        else layer.appendChild(g);
      }
    }
    this.#updateEdgeStyles();
  }

  #createEdgeGroup(fromNodeId, edge, lane, rawLabel) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.dataset.edgeId = edge.id;
    g.dataset.fromNode = fromNodeId;
    g.dataset.toNode = edge.to;

    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.classList.add('edge-path');
    path.setAttribute('marker-end', 'url(#arrow)');

    const p1 = this.#getPortPos(fromNodeId, 'out');
    const p2 = this.#getPortPos(edge.to, 'in');
    p2.x -= 6;
    const { d, mid, loop } = this.#route(p1, p2, lane);
    path.setAttribute('d', d);
    const target = this.flow.nodes[edge.to];
    g.classList.add(loop ? 'loop' : kind(target));
    const hit = path.cloneNode();
    hit.setAttribute('class', 'hit');
    hit.removeAttribute('marker-end');
    g.append(hit, path);
    g.addEventListener('click', () => this.selectEdge(edge.id, fromNodeId));
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.selectEdge(edge.id, fromNodeId);
      }
    });
    g.setAttribute('role', 'button');
    g.setAttribute('tabindex', '0');
    g.setAttribute(
      'aria-label',
      `${nodeLabel(this.flow.nodes[fromNodeId])} to ${nodeLabel(target)} · ${rawLabel}`,
    );
    const limit = loop ? 26 : Math.max(5, Math.min(24, Math.floor((Math.abs(p2.x - p1.x) - 38) / 7.2)));
    const labelText = rawLabel.length > limit ? rawLabel.slice(0, limit - 1) + '…' : rawLabel;
    if (labelText) {
      const lg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      lg.classList.add('edge-label-group');

      const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bg.classList.add('edge-label-bg');

      const txt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      txt.classList.add('edge-label-text');
      txt.textContent = labelText;
      txt.setAttribute('x', mid.x);
      txt.setAttribute('y', mid.y);

      const titleEl = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      titleEl.textContent = rawLabel;
      lg.appendChild(titleEl);

      lg.appendChild(bg);
      lg.appendChild(txt);
      g.appendChild(lg);
      const w = Math.max(44, Math.ceil(labelText.length * 7.2 + 20));
      bg.setAttribute('x', mid.x - w / 2);
      bg.setAttribute('y', mid.y - 13);
      bg.setAttribute('rx', 8);
      bg.setAttribute('width', w);
      bg.setAttribute('height', 26);
    }

    return g;
  }

  #updateEdgeStyles() {
    const groups = this.opts.edgesLayer.querySelectorAll('g[data-edge-id]');
    for (const g of groups) {
      const eid = g.dataset.edgeId;
      const isSel = this.selectedEdge && this.selectedEdge.edgeId === eid;
      const isTaken = this.activeEdgeId === eid;
      g.classList.toggle('selected', !!isSel || isTaken);
      const path = g.querySelector('.edge-path');
      if (path) {
        path.classList.toggle('selected', !!isSel);
        path.classList.toggle('taken', !!isTaken);
        path.setAttribute('marker-end', isTaken || isSel ? 'url(#arrow-active)' : 'url(#arrow)');
      }
    }
  }

  // ---------------------------------------------------------------- Geometry
  #getPortPos(nodeId, kind) {
    const el = this.nodeEls.get(nodeId);
    const n = this.flow?.nodes?.[nodeId];
    const x = n?.ui?.x ?? 0;
    const y = n?.ui?.y ?? 0;

    // The ports are styled at `top: 50%; transform: translateY(-50%)`.
    // That means the port circle's vertical center is EXACTLY at 50% of the node height.
    const h = el ? el.offsetHeight : n?.type === 'end' ? 135 : 154;
    const w = el ? el.offsetWidth : n?.type === 'end' ? 220 : 260;

    const portX = kind === 'out' ? x + w : x;
    const portY = y + Math.round(h / 2);

    return { x: portX, y: portY };
  }

  #route(a, b, lane = 0) {
    const dx = b.x - a.x;
    const x = (a.x + b.x) / 2;
    if (dx > 18) {
      const y = (a.y + b.y) / 2 + lane * 42;
      const d = `M${a.x} ${a.y} C${x} ${a.y + lane * 56} ${x} ${b.y + lane * 56} ${b.x} ${b.y}`;
      return { d, mid: { x, y } };
    }
    // A leftward edge to the next row can turn between rows without crossing
    // the labels above the source. Leave wider jumps on the outside route.
    const gap = b.y - a.y;
    if (dx < -320 && gap >= 230 && gap <= 320 && !lane) {
      const y = (a.y + b.y) / 2;
      const d = `M${a.x} ${a.y} q40 0 40 40 V${y - 32} q0 32 -32 32
        H${b.x - 8} q-32 0 -32 32 V${b.y - 40} q0 40 40 40`;
      return { d, mid: { x, y } };
    }
    // Send reciprocal links on opposite sides of a vertical pair.
    const below = a.y > b.y && dx > -320;
    const sign = below ? -1 : 1;
    const y = (below ? Math.max(a.y, b.y) : Math.min(a.y, b.y)) - sign * (132 + lane * 38);
    const r = 40 + lane * 10;
    const d = `M${a.x} ${a.y} Q${a.x + r} ${a.y} ${a.x + r} ${a.y - sign * 40}
      V${y + sign * 32} Q${a.x + r} ${y} ${a.x + r - 32} ${y} H${b.x - r + 32}
      Q${b.x - r} ${y} ${b.x - r} ${y + sign * 32} V${b.y - sign * 40} Q${b.x - r} ${b.y} ${b.x} ${b.y}`;
    return { d, mid: { x, y }, loop: true };
  }

  // ---------------------------------------------------------------- Viewport transform
  #applyTransform() {
    const t = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    this.opts.nodesLayer.style.transform = t;
    this.opts.edgesLayer.setAttribute(
      'transform',
      `translate(${this.panX}, ${this.panY}) scale(${this.scale})`,
    );
    if (this.opts.draftEdge) {
      this.opts.draftEdge.setAttribute(
        'transform',
        `translate(${this.panX}, ${this.panY}) scale(${this.scale})`,
      );
    }
    this.opts.container.querySelector('.canvas-grid').style.backgroundPosition =
      `${this.panX}px ${this.panY}px`;
    this.opts.hudZoom.textContent = `${Math.round(this.scale * 100)}%`;
  }

  #updateHud() {
    if (!this.flow) return;
    const n = Object.keys(this.flow.nodes || {}).length;
    let e = 0;
    for (const node of Object.values(this.flow.nodes || {})) e += (node.edges || []).length;
    this.opts.hudNodeCount.textContent = `${n} node${n === 1 ? '' : 's'}`;
    this.opts.hudEdgeCount.textContent = `${e} branch${e === 1 ? '' : 'es'}`;
  }

  clientToGraph(clientX, clientY) {
    const rect = this.opts.container.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.panX) / this.scale,
      y: (clientY - rect.top - this.panY) / this.scale,
    };
  }

  zoom(scale, x = this.opts.container.clientWidth / 2, y = this.opts.container.clientHeight / 2) {
    scale = Math.max(0.02, Math.min(2.5, scale));
    this.panX = x - ((x - this.panX) * scale) / this.scale;
    this.panY = y - ((y - this.panY) * scale) / this.scale;
    this.scale = scale;
    this.#applyTransform();
  }

  reveal(id) {
    if (this.outline) {
      Array.from($('outline').children)
        .find((el) => el.dataset.nodeId === id)
        ?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const el = this.nodeEls.get(id);
    if (!el) return;
    const c = this.opts.container;
    const rect = el.getBoundingClientRect(),
      box = c.getBoundingClientRect();
    if (
      this.scale > 0.65 &&
      rect.left >= box.left &&
      rect.right <= box.right &&
      rect.top >= box.top + 75 &&
      rect.bottom < box.bottom - 60
    )
      return;
    this.scale = Math.min(1, c.clientWidth / 300);
    this.panX = c.clientWidth / 2 - (el.offsetLeft + el.offsetWidth / 2) * this.scale;
    this.panY = c.clientHeight / 2 - (el.offsetTop + el.offsetHeight / 2) * this.scale;
    this.#applyTransform();
  }

  fitView() {
    if (!this.nodeEls.size) {
      this.scale = 1;
      this.panX = this.panY = 0;
      this.#applyTransform();
      return;
    }
    const c = this.opts.container;
    const edges = this.opts.edgesLayer.getBBox();
    const bounds = Array.from(this.nodeEls.values(), (el) => ({
      x: el.offsetLeft - 8,
      y: el.offsetTop - 30,
      width: el.offsetWidth + 16,
      height: el.offsetHeight + 30,
    }));
    if (edges.width || edges.height) bounds.push(edges);
    const minX = Math.min(...bounds.map((b) => b.x)),
      maxX = Math.max(...bounds.map((b) => b.x + b.width));
    const minY = Math.min(...bounds.map((b) => b.y)),
      maxY = Math.max(...bounds.map((b) => b.y + b.height));
    this.scale = Math.max(
      0.01,
      Math.min(
        1.15,
        (c.clientWidth - Math.min(76, c.clientWidth * 0.07)) / (maxX - minX),
        Math.max(c.clientHeight * 0.35, c.clientHeight - 164) / (maxY - minY),
      ),
    );
    this.panX = (c.clientWidth - (minX + maxX) * this.scale) / 2;
    this.panY = (c.clientHeight - (minY + maxY) * this.scale) / 2 + 8;
    this.#applyTransform();
  }

  autoLayout() {
    if (!this.flow) return;
    // Layer assignment via BFS from start node
    const layers = new Map();
    const queue = [{ id: this.flow.startId, depth: 0 }];
    const visited = new Set();

    while (queue.length) {
      const { id, depth } = queue.shift();
      if (!id || visited.has(id) || !this.flow.nodes[id]) continue;
      visited.add(id);
      layers.set(id, Math.max(layers.get(id) || 0, depth));
      const n = this.flow.nodes[id];
      for (const e of n.edges || []) if (e.to) queue.push({ id: e.to, depth: depth + 1 });
      if (n.type === 'score' || n.edges.some(isOtherwise)) continue;
      if (n.onExhausted === 'goto') queue.push({ id: n.onExhaustedTarget, depth: depth + 1 });
      if (n.fallback === 'goto') queue.push({ id: n.fallbackTarget, depth: depth + 1 });
    }

    // Unreachable nodes land on rightmost layer
    const maxDepth = Math.max(0, ...Array.from(layers.values()));
    for (const id of Object.keys(this.flow.nodes)) {
      if (!layers.has(id)) layers.set(id, maxDepth + 1);
    }

    // Group by layer
    const byLayer = new Map();
    for (const [id, l] of layers.entries()) {
      if (!byLayer.has(l)) byLayer.set(l, []);
      byLayer.get(l).push(id);
    }

    const colWidth = 440;
    const rowHeight = 212;
    const startX = 60;
    const startY = 80;

    for (const [layerIdx, ids] of byLayer.entries()) {
      ids.forEach((id, rowIdx) => {
        const n = this.flow.nodes[id];
        if (n) {
          n.ui = {
            x: startX + layerIdx * colWidth,
            y: startY + (rowIdx - (ids.length - 1) / 2) * rowHeight,
          };
        }
      });
    }

    this.render();
    this.fitView();
    this.opts.onFlowMutated?.();
  }

  // ---------------------------------------------------------------- Events
  cancelDrag() {
    this.isPanning = false;
    this.opts.container.classList.remove('panning');
    if (this.draggingNode?.moved) this.opts.onFlowMutated();
    this.draggingNode = this.draftConn = null;
    this.opts.draftEdge.style.display = 'none';
    this.opts.draftEdge.setAttribute('d', '');
  }

  #initEvents() {
    const c = this.opts.container;

    // Pan with mouse drag on background
    c.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      if (e.target !== c && e.target !== this.opts.svg && !e.target.classList.contains('canvas-grid')) return;
      this.isPanning = true;
      this.panStart = { x: e.clientX - this.panX, y: e.clientY - this.panY };
      c.classList.add('panning');
      if (this.selectedNodeId || this.selectedEdge) this.clearSelection();
    });

    window.addEventListener('pointermove', (e) => {
      if (!e.isPrimary) return;
      if (this.isPanning) {
        this.panX = e.clientX - this.panStart.x;
        this.panY = e.clientY - this.panStart.y;
        this.#applyTransform();
        return;
      }
      if (this.draggingNode) {
        const dx = (e.clientX - this.draggingNode.startX) / this.scale;
        const dy = (e.clientY - this.draggingNode.startY) / this.scale;
        if (this.locked || (!this.draggingNode.moved && Math.hypot(dx, dy) * this.scale < 4)) return;
        this.draggingNode.moved = true;
        const n = this.flow?.nodes?.[this.draggingNode.id];
        if (n) {
          n.ui = {
            x: Math.round((this.draggingNode.origX + dx) / 10) * 10,
            y: Math.round((this.draggingNode.origY + dy) / 10) * 10,
          };
          const el = this.nodeEls.get(this.draggingNode.id);
          if (el) {
            el.style.left = `${n.ui.x}px`;
            el.style.top = `${n.ui.y}px`;
          }
          this.#renderEdges();
        }
        return;
      }
      if (this.draftConn) {
        const p2 = this.clientToGraph(e.clientX, e.clientY);
        const p1 = { x: this.draftConn.startX, y: this.draftConn.startY };
        const d = this.#route(p1, p2).d;
        this.opts.draftEdge.setAttribute('d', d);
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (!e.isPrimary) return;
      if (this.isPanning) {
        this.isPanning = false;
        c.classList.remove('panning');
      }
      if (this.draggingNode) {
        const { moved, id } = this.draggingNode;
        this.draggingNode = null;
        if (moved) this.opts.onFlowMutated?.();
        else this.selectNode(id);
      }
      if (this.draftConn) {
        // Did we drop onto an in-port?
        const target = document.elementFromPoint(e.clientX, e.clientY);
        const nodeEl = target?.closest('.bench-node');
        const toNodeId = nodeEl?.dataset?.nodeId;
        if (toNodeId && (toNodeId !== this.draftConn.fromNodeId || target.dataset.port === 'in')) {
          this.opts.onCreateEdge?.(this.draftConn.fromNodeId, toNodeId);
        }
        this.draftConn = null;
        this.opts.draftEdge.style.display = 'none';
        this.opts.draftEdge.setAttribute('d', '');
      }
    });

    window.addEventListener('pointercancel', () => this.cancelDrag());
    window.addEventListener('blur', () => this.cancelDrag());
    // Zoom on wheel (centered at mouse)
    c.addEventListener(
      'wheel',
      (e) => {
        if (this.outline || e.target.closest('button') || e.ctrlKey || e.metaKey || !e.deltaY) return;
        e.preventDefault();
        const rect = c.getBoundingClientRect();
        this.zoom(this.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );
  }
}
