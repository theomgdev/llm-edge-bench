import { scriptApproval } from './trust.js';
import { createNode, createEdge } from '../core/engine.js';
import { isOtherwise } from '../core/routing.js';
import { GraphView } from './graph.js';
import { InspectorView, settings } from './inspector.js';
import { ConsoleView } from './console-view.js';
import { getTemplates } from './templates.js';
import { getCurrentSavedFlow, prepareFlow, saveFlow } from './flow-storage.js';
import { openDrift } from './drift.js';
import { openLibrary } from './library.js';
import { $, icons, icon, dialog, section } from './ui.js';
import { Runner, audit } from './runner.js';

const compact = matchMedia('(max-width: 900px)');
class App {
  constructor() {
    icons();
    this.templates = getTemplates();
    this.approve = scriptApproval(this.templates);
    this.console = new ConsoleView();
    this.inspector = new InspectorView(this);
    this.graph = new GraphView({
      container: $('canvasContainer'),
      svg: $('canvasSvg'),
      edgesLayer: $('edgesLayer'),
      nodesLayer: $('nodesLayer'),
      draftEdge: $('draftEdge'),
      emptyHint: $('emptyHint'),
      hudZoom: $('hudZoom'),
      hudNodeCount: $('hudNodeCount'),
      hudEdgeCount: $('hudEdgeCount'),
      onSelectNode: (id) => {
        this.panel(true);
        this.inspector.showNode(id);
      },
      onSelectEdge: (id, from) => {
        this.panel(true);
        this.inspector.showEdge(id, from);
      },
      onClearSelection: () => this.inspector.showEmpty(),
      onCreateEdge: (a, b) => this.connect(a, b),
      onFlowMutated: () => this.changed(),
    });
    this.runner = new Runner(this);
    this.bind();
    this.panel(!compact.matches);
    compact.onchange = () => this.panel(!compact.matches);
    let current;
    try {
      current = getCurrentSavedFlow();
    } catch {
      /* Storage errors surface on save. */
    }
    this.setFlow(current || this.fromTemplate(this.templates[2]));
    new ResizeObserver(() => this.graph.fitView()).observe($('canvasContainer'));
  }
  fromTemplate(template) {
    const flow = prepareFlow(structuredClone(template), true);
    delete flow.level;
    delete flow.category;
    return flow;
  }
  trusted(flow = this.flow, models = [this.runner.config.model]) {
    return this.approve(flow, models, this.runner.config.baseUrl, (message) => confirm(message));
  }
  panel(open = $('inspector').classList.contains('collapsed')) {
    $('inspector').classList.toggle('collapsed', !open);
    $('toolToggleInspector').setAttribute('aria-expanded', open);
  }
  setFlow(flow) {
    this.past = [];
    this.future = [];
    this.console.clear();
    this.console.toggle(false);
    if (compact.matches) this.panel(false);
    $('outline').scrollTop = 0;
    this.restore(flow);
  }
  restore(flow) {
    this.flow = flow;
    $('flowNameInput').value = flow.name;
    this.graph.setFlow(flow);
    this.inspector.showEmpty();
    this.persist();
    this.graph.fitView();
  }
  persist() {
    this.snapshot = JSON.stringify(this.flow);
    this.saved = saveFlow(this.flow);
    $('saveStatusText').innerHTML = this.saved ? icon('saved') + 'Saved' : 'Unsaved';
    $('saveStatusText').classList.toggle('error', !this.saved);
    $('saveStatusText').title = this.saved
      ? 'Saved in this browser'
      : 'Storage unavailable. Export from Library.';
    document.title = this.flow.name + ' · LLM Edge Bench';
    $('undo').disabled = !this.past.length || this.busy;
    $('redo').disabled = !this.future.length || this.busy;
  }
  changed(input) {
    if (this.snapshot === JSON.stringify(this.flow)) return;
    if (!input || input !== this.lastInput || Date.now() - this.lastEdit > 750) {
      this.past.push(this.snapshot);
      if (this.past.length > 60) this.past.shift();
    }
    this.lastInput = input;
    this.lastEdit = Date.now();
    this.future = [];
    this.graph.render();
    if (!this.graph.selectedNodeId && !this.graph.selectedEdge) this.inspector.showEmpty();
    this.persist();
  }
  history(redo) {
    const [src, dest] = redo ? [this.future, this.past] : [this.past, this.future];
    if (!src.length || this.busy) return;
    dest.push(this.snapshot);
    this.lastInput = null;
    this.restore(JSON.parse(src.pop()));
  }
  insert(n) {
    const rect = $('canvasContainer').getBoundingClientRect();
    const center = this.graph.clientToGraph(rect.left + rect.width / 2, rect.top + rect.height / 2);
    const base = { x: Math.round(center.x - 120), y: Math.round(center.y - 70) };
    const existing = Object.values(this.flow.nodes);
    let offset = 0;
    do {
      n.ui = { x: base.x, y: base.y + offset };
      offset = offset > 0 ? -offset : 180 - offset;
    } while (existing.some((o) => Math.abs(o.ui.x - n.ui.x) < 270 && Math.abs(o.ui.y - n.ui.y) < 164));
    this.flow.nodes[n.id] = n;
    this.flow.startId ||= n.id;
    this.changed();
    this.graph.selectNode(n.id);
    this.graph.reveal(n.id);
  }
  add(type) {
    const title = { prompt: 'New prompt', code: 'New script', score: 'Score gate', end: 'Outcome' }[type];
    this.insert(createNode({ type, title, outcome: type === 'end' ? 'pass' : null }));
  }
  duplicate() {
    const orig = this.flow.nodes[this.graph.selectedNodeId];
    if (!orig) return;
    const copy = structuredClone(orig);
    copy.id = createNode().id;
    copy.title = (orig.title || 'Node') + ' (copy)';
    for (const edge of copy.edges) {
      edge.id = createEdge().id;
      if (edge.to === orig.id) edge.to = copy.id;
    }
    for (const key of ['fallbackTarget', 'onExhaustedTarget']) if (copy[key] === orig.id) copy[key] = copy.id;
    this.insert(copy);
  }
  connect(from, to) {
    const n = this.flow.nodes[from];
    if (this.busy || !n || n.type === 'end') return;
    const edge = createEdge({
      to,
      condition: n.type === 'score' ? { type: 'score', op: 'gte', value: 10 } : undefined,
    });
    const fallback = n.edges.findIndex(isOtherwise);
    n.edges.splice(fallback < 0 ? n.edges.length : fallback, 0, edge);
    this.changed();
    this.graph.selectEdge(edge.id, from);
  }
  remove() {
    if (this.busy) return;
    const { selectedNodeId: id, selectedEdge: edge } = this.graph;
    if (id) {
      delete this.flow.nodes[id];
      for (const n of Object.values(this.flow.nodes)) {
        n.edges = n.edges.filter((e) => e.to !== id);
        if (n.fallbackTarget === id) {
          n.fallbackTarget = null;
          n.fallback = 'retry';
        }
        if (n.onExhaustedTarget === id) {
          n.onExhaustedTarget = null;
          n.onExhausted = 'stop';
        }
      }
      if (this.flow.startId === id) this.flow.startId = Object.keys(this.flow.nodes)[0] || null;
    } else if (edge) {
      const n = this.flow.nodes[edge.fromNodeId];
      n.edges = n.edges.filter((e) => e.id !== edge.edgeId);
    } else return;
    this.changed();
    if (edge) this.graph.selectNode(edge.fromNodeId);
    else this.graph.clearSelection();
  }
  lock(value) {
    this.busy = this.graph.locked = value;
    if (value && compact.matches) this.panel(false);
    for (const id of [
      'btnModel',
      'flowNameInput',
      'btnMyFlows',
      'btnBatchModal',
      'btnFlowSettings',
      'toolAddCode',
      'toolAddScore',
      'toolAddPrompt',
      'toolAddEnd',
      'toolAutoLayout',
      'btnClearConsole',
    ])
      $(id).disabled = value;
    $('undo').disabled = value || !this.past.length;
    $('redo').disabled = value || !this.future.length;
    $('btnRun').hidden = value;
    $('btnStop').hidden = !value;
    this.inspector.setLocked();
  }
  bind() {
    const title = $('flowNameInput');
    title.oninput = () => {
      this.flow.name = title.value.trim() || 'Untitled flow';
      this.changed(title);
    };
    title.onblur = () => (title.value = this.flow.name);
    title.onkeydown = (e) => {
      if (e.key === 'Enter') title.blur();
    };
    $('btnMyFlows').onclick = () => openLibrary(this);
    $('btnFlowSettings').onclick = () => settings(this);
    $('inspectorBack').onclick = () => this.graph.clearSelection();
    $('toolToggleInspector').onclick = () => this.panel();
    $('toolValidate').onclick = () => audit(this.flow);
    $('toolAddPrompt').onclick = () => this.add('prompt');
    $('toolAddScore').onclick = () => this.add('score');
    $('toolAddCode').onclick = () => this.add('code');
    $('toolAddEnd').onclick = () => this.add('end');
    $('toolAutoLayout').onclick = () => {
      this.graph.autoLayout();
      this.graph.clearSelection();
    };
    $('undo').onclick = () => this.history(false);
    $('redo').onclick = () => this.history(true);
    $('toolFitView').onclick = () => {
      if (this.graph.outline) this.graph.setOutline(false);
      this.graph.fitView();
    };
    $('hudZoom').onclick = () => this.graph.zoom(1);
    $('btnZoomIn').onclick = () => this.graph.zoom(this.graph.scale * 1.15);
    $('btnZoomOut').onclick = () => this.graph.zoom(this.graph.scale / 1.15);
    const keys = {
      p: ['toolAddPrompt', 'Add prompt'],
      g: ['toolAddScore', 'Add score gate'],
      d: ['toolAddCode', 'Add code'],
      e: ['toolAddEnd', 'Add outcome'],
      f: ['toolFitView', 'Fit graph'],
      c: ['btnToggleDrawer', 'Toggle console'],
      i: ['toolToggleInspector', 'Toggle inspector'],
    };
    $('shortcuts').onclick = () =>
      dialog(
        section(
          'Keyboard shortcuts',
          `<dl>${Object.entries(keys)
            .map(([k, [, name]]) => `<dt>${name}</dt><dd><kbd>${k.toUpperCase()}</kbd></dd>`)
            .join('')}
      <dt>Duplicate node</dt><dd>Ctrl / ⌘ + D</dd><dt>Delete selection</dt><dd>Delete</dd>
      <dt>Undo / redo</dt><dd>Ctrl / ⌘ + Z / ⇧ Z</dd><dt>Deselect</dt><dd>Esc</dd></dl>`,
        ),
      );
    window.addEventListener('keydown', (e) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('dialog[open]') ||
        e.altKey ||
        e.target.closest('input,textarea,select,[contenteditable]')
      )
        return;
      const k = e.key.toLowerCase();
      if (e.metaKey || e.ctrlKey) {
        if (k === 'z' || k === 'y') {
          e.preventDefault();
          this.history(e.shiftKey || k === 'y');
        } else if (k === 'd' && this.graph.selectedNodeId && !this.busy && !e.shiftKey) {
          e.preventDefault();
          this.duplicate();
        }
        return;
      }
      if (e.repeat) return;
      if (k === 'escape') {
        this.graph.cancelDrag();
        this.graph.clearSelection();
        if (compact.matches) this.panel(false);
      } else if (Object.hasOwn(keys, k)) {
        e.preventDefault();
        $(keys[k][0]).click();
      } else if (k === 'delete' || k === 'backspace') {
        e.preventDefault();
        this.remove();
      }
    });
    window.addEventListener('beforeunload', (e) => {
      if (!this.saved) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }
}

window.app = new App();
function openLinkedExperiment() {
  if (location.hash === '#context-drift') openDrift(window.app.runner);
}
window.addEventListener('hashchange', openLinkedExperiment);
openLinkedExperiment();
