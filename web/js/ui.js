const paths = {
  score: 'M4 12h5m0 0c5 0 3-7 8-7h3m-3-3 3 3-3 3M9 12c5 0 3 7 8 7h3m-3-3 3 3-3 3',
  logo: 'M6 4v16 M6 12h5q6 0 6-6V4 M11 12q6 0 6 6v2 M3 4h6 M14 4h6 M14 20h6 M3 20h6',
  library: 'M3 6a2 2 0 012-2h5l2 3h7a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z M3 10h18',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  close: 'M6 6l12 12M6 18L18 6',
  saved: 'M6 18a5 5 0 01-1-9.9A7 7 0 0118.4 9 4.6 4.6 0 0119 18 M8 15l3 3 5-6',
  model:
    'M7 5h10q2 0 2 2v10q0 2-2 2H7q-2 0-2-2V7q0-2 2-2z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  batch: 'M12 3l10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
  run: 'M6 4l13 8-13 8z',
  stop: 'M6 6h12v12H6z',
  prompt: 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2z M8 9h8m-8 4h5',
  code: 'M7 6l-6 6 6 6m10-12l6 6-6 6M14 4l-4 16',
  end: 'M5 21V4c6-5 9 4 15-1v11c-6 5-9-4-15 1',
  pass: 'M22 12a10 10 0 11-20 0 10 10 0 1120 0 M8 12l3 3 5-6',
  fail: 'M22 12a10 10 0 11-20 0 10 10 0 1120 0 M9 9l6 6m0-6l-6 6',
  settings: 'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 11-4 0 2 2 0 114 0 M18 17a2 2 0 11-4 0 2 2 0 114 0',
  layout: 'M2 9h6v6H2z M16 3h6v6h-6z M16 15h6v6h-6z M8 12h4m4-6h-4v12h4',
  panel: 'M3 4h18v16H3zM14 4v16',
  undo: 'M9 5l-6 6 6 6M3 11h10a7 7 0 017 7',
  redo: 'M15 5l6 6-6 6M21 11H11a7 7 0 00-7 7',
  fit: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  console: 'M4 6l6 6-6 6m9 0h7',
  retry: 'M3 11a9 9 0 0116-5l2 3m0-6v6h-6M21 13a9 9 0 01-16 5l-2-3m0 6v-6h6',
  keyboard: 'M2 5h20v14H2z M6 9h.2m4 0h.2m4 0h.2m4 0h.2M6 12h.2m4 0h.2m4 0h.2m4 0h.2M8 15h8',
  upload: 'M12 16V3m-5 5l5-5 5 5M3 14v6h18v-6',
  edit: 'M4 16L16 4l4 4-12 12H4z M13 7l4 4',
};

export function scoreBreakdown(step) {
  const j = step.judge;
  const parts = [];
  if (j?.score != null && !step.judgeError) {
    parts.push(
      step.action === 'fallback:retry'
        ? 'Retry · 0 judge pts'
        : j.maxPoints === 0
          ? 'Routing only · 0 judge pts'
          : j.maxPoints == null
            ? `${j.points} judge pts`
            : `${j.score}% × ${j.maxPoints} = ${j.points} judge pts`,
    );
  }
  if (step.nodePoints) parts.push(`${step.nodePoints} node pts`);
  if (step.branchPoints) parts.push(`${step.branchPoints} branch pts`);
  return parts.join(' · ');
}

export function icon(name) {
  return `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" fill="${['run', 'stop'].includes(name) ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
export function icons(root = document) {
  for (const el of root.querySelectorAll('[data-icon]')) el.outerHTML = icon(el.dataset.icon);
}
export const $ = (id) => document.getElementById(id);
export const esc = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
export const kind = (n) => (n.type === 'end' && ['pass', 'fail'].includes(n.outcome) ? n.outcome : n.type);
export const glyph = (n) => `<span class="glyph ${kind(n)}">${icon(kind(n))}</span>`;
export function section(title, body, footer = '', prefix = '') {
  return `<div class="modal-header"><h2 id="${prefix ? prefix + 'Title' : 'dialogTitle'}">${esc(title)}</h2><button type="button" class="plain" id="${prefix ? prefix + 'Close' : 'modalClose'}" aria-label="Close dialog">${icon('close')}</button></div>
    <div class="modal-body">${body}</div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}`;
}
export function dialog(html, wide = false, id = 'modalCard') {
  const modal = $(id);
  modal.classList.toggle('wide', wide);
  modal.innerHTML = html;
  modal.scrollTop = 0;
  modal.querySelector('.modal-header button').onclick = () => modal.close();
  if (!modal.open) modal.showModal();
  return modal;
}
export function download(data, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = (name.replace(/[^\p{L}\p{N} _.-]/gu, '_').slice(0, 110) || 'flow') + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
