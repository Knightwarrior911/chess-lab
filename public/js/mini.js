// Static mini board thumbnail (no interaction) and an SVG sparkline/line chart, shared by list screens.
import { h, svg } from '/js/ui.js';

const PIECE = { p: 'P', n: 'N', b: 'B', r: 'R', q: 'Q', k: 'K' };

/** miniBoard(fen, {orientation, size}) → element (CSS grid of 64 squares with piece backgrounds). */
export function miniBoard(fen, { orientation = 'white', size = 92, lastMove = null } = {}) {
  const rows = (fen || '').split(' ')[0].split('/');
  const cells = [];
  for (let r = 0; r < 8; r++) {
    const row = [];
    for (const ch of rows[r] || '8') {
      if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) row.push(null);
      else row.push(ch);
    }
    cells.push(row);
  }
  const squares = [];
  for (let i = 0; i < 64; i++) {
    const vr = Math.floor(i / 8);
    const vc = i % 8;
    const r = orientation === 'white' ? vr : 7 - vr;
    const c = orientation === 'white' ? vc : 7 - vc;
    const p = cells[r]?.[c];
    const name = 'abcdefgh'[c] + (8 - r);
    const light = (r + c) % 2 === 0;
    const hl = lastMove && (lastMove[0] === name || lastMove[1] === name);
    const style = {};
    if (p) style.backgroundImage = `url(/img/pieces/cburnett/${p === p.toUpperCase() ? 'w' : 'b'}${PIECE[p.toLowerCase()]}.svg)`;
    if (hl) style.backgroundColor = light ? 'var(--hl-light)' : 'var(--hl-dark)';
    squares.push(h('div', { class: light ? 'l' : 'd', style }));
  }
  return h('div', { class: 'mini-board', style: { width: size + 'px', height: size + 'px' } }, squares);
}

/** sparkline(values, {width, height}) → svg element. */
export function sparkline(values, { width = 120, height = 36 } = {}) {
  const el = svg('svg', { class: 'sparkline', width, height, viewBox: `0 0 ${width} ${height}` });
  if (!values || values.length < 2) return el;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${(i / (values.length - 1) * (width - 4) + 2).toFixed(1)},${(height - 3 - (v - min) / span * (height - 6)).toFixed(1)}`).join('');
  el.append(svg('path', { d }));
  return el;
}

/** lineChart(points [[x, y]...], {height}) → responsive svg with min/max labels. */
export function lineChart(points, { height = 150, width = 340 } = {}) {
  const el = svg('svg', { class: 'chart', viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: 'none' });
  if (!points || points.length < 2) {
    el.append(svg('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle' }, 'Not enough data yet'));
    return el;
  }
  const ys = points.map((p) => p[1]);
  const xs = points.map((p) => p[0]);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanY = maxY - minY || 1;
  const minX = Math.min(...xs);
  const spanX = (Math.max(...xs) - minX) || 1;
  const pad = 18;
  const X = (x) => pad + (x - minX) / spanX * (width - pad - 4);
  const Y = (y) => 8 + (1 - (y - minY) / spanY) * (height - 24);
  for (const g of [0, 0.5, 1]) {
    const y = 8 + g * (height - 24);
    el.append(svg('line', { class: 'grid', x1: pad, x2: width, y1: y, y2: y }));
  }
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join('');
  el.append(svg('path', { class: 'area', d: `${d}L${X(points.at(-1)[0]).toFixed(1)},${height - 16}L${X(points[0][0]).toFixed(1)},${height - 16}Z` }));
  el.append(svg('path', { class: 'line', d }));
  el.append(svg('text', { x: 0, y: 14 }, String(Math.round(maxY))));
  el.append(svg('text', { x: 0, y: height - 18 }, String(Math.round(minY))));
  return el;
}
