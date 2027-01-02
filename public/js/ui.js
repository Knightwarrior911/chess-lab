// /js/ui.js — small hyperscript + UI component library (no build step, no deps).

const SVG_NS = 'http://www.w3.org/2000/svg';

/** hyperscript: h(tag, attrs?, ...children) */
export function h(tag, attrs, ...children) {
  if (attrs != null && (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.nodeType)) {
    children = [attrs, ...children];
    attrs = null;
  }
  const el = document.createElement(tag);
  if (attrs) applyAttrs(el, attrs);
  appendChildren(el, children);
  return el;
}

function applyAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (typeof v === 'boolean') { if (v) el.setAttribute(k, ''); }
    else el.setAttribute(k, v);
  }
}

function appendChildren(el, children) {
  for (const c of children) {
    if (c == null || c === false) continue;
    if (Array.isArray(c)) appendChildren(el, c);
    else if (c.nodeType) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

/** svg(tag, attrs?, ...children) — SVG-namespace hyperscript for icons/overlays. */
export function svg(tag, attrs, ...children) {
  if (attrs != null && (typeof attrs !== 'object' || Array.isArray(attrs) || attrs.nodeType)) {
    children = [attrs, ...children];
    attrs = null;
  }
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else el.setAttribute(k, v);
    }
  }
  appendChildren(el, children);
  return el;
}

// ---------------------------------------------------------------- toast ----

let toastHost = null;
function getToastHost() {
  if (!toastHost || !toastHost.isConnected) {
    toastHost = h('div', { class: 'toast-host' });
    document.body.appendChild(toastHost);
  }
  return toastHost;
}

export function toast(text, { kind = 'info', ms = 2200 } = {}) {
  const host = getToastHost();
  const node = h('div', { class: `toast toast-${kind}` }, text);
  host.appendChild(node);
  requestAnimationFrame(() => node.classList.add('show'));
  const remove = () => {
    node.classList.remove('show');
    setTimeout(() => node.remove(), 220);
  };
  setTimeout(remove, ms);
  return { close: remove };
}

// ---------------------------------------------------------------- sheet ----

const openSheets = new Set();

/** Closes every open sheet. The router calls this: a sheet must never outlive its screen, it would keep covering the app. */
export function closeSheets() {
  for (const s of [...openSheets]) s.close();
}

export function sheet({ title, body, actions = [], onClose = null }) {
  const scrim = h('div', { class: 'sheet-scrim' });
  const closeBtn = icon('close');
  const panel = h('div', { class: 'sheet', role: 'dialog' },
    h('div', { class: 'sheet-handle' }),
    h('div', { class: 'sheet-head' },
      title ? h('div', { class: 'sheet-title' }, title) : null,
      h('button', { class: 'sheet-close', onclick: () => close() }, closeBtn),
    ),
    h('div', { class: 'sheet-body' }, body),
    actions.length ? h('div', { class: 'sheet-actions' },
      actions.map(a => h('button', {
        class: `btn btn-${a.kind || 'secondary'}`,
        onclick: () => a.onClick && a.onClick(),
      }, a.label)),
    ) : null,
  );
  function close() {
    if (!openSheets.delete(handle)) return;
    for (const el of [scrim, panel]) {
      el.classList.remove('show');
      el.style.pointerEvents = 'none'; // the screen underneath takes taps again at once
    }
    onClose?.();
    setTimeout(() => { scrim.remove(); panel.remove(); }, 220);
  }
  const handle = { close };
  openSheets.add(handle);
  scrim.addEventListener('click', close);
  document.body.appendChild(scrim);
  document.body.appendChild(panel);
  requestAnimationFrame(() => {
    if (!openSheets.has(handle)) return;
    scrim.classList.add('show');
    panel.classList.add('show');
  });
  return handle;
}

// ------------------------------------------------------------- confirm -----

export function confirmDialog(text, { ok = 'OK', cancel = 'Cancel', title = null } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => { if (settled) return; settled = true; s.close(); resolve(v); };
    const s = sheet({
      title,
      body: h('div', { class: 'confirm-text' }, text),
      onClose: () => finish(false),
      actions: [
        { label: cancel, kind: 'secondary', onClick: () => finish(false) },
        { label: ok, kind: 'primary', onClick: () => finish(true) },
      ],
    });
  });
}

// ----------------------------------------------------------- segmented ----

export function segmented(options, value, onChange) {
  const btns = [];
  const wrap = h('div', { class: 'segmented' },
    options.map((o) => {
      const b = h('button', {
        class: `segmented-opt${o.value === value ? ' active' : ''}`,
        onclick: () => {
          for (const x of btns) x.b.classList.toggle('active', x.o.value === o.value);
          onChange(o.value);
        },
      }, o.label);
      btns.push({ b, o });
      return b;
    }),
  );
  return wrap;
}

// -------------------------------------------------------------- toggle ----

export function toggle(label, checked, onChange) {
  let on = !!checked;
  const sw = h('span', { class: `toggle${on ? ' on' : ''}` }, h('span', { class: 'toggle-track' }, h('span', { class: 'toggle-thumb' })));
  // The whole row is the tap target (label text included), not just the small switch.
  return h('label', { class: 'toggle-row', onclick: (e) => {
    e.preventDefault();
    on = !on;
    sw.classList.toggle('on', on);
    onChange(on);
  } }, label != null ? h('span', { class: 'toggle-label' }, label) : null, sw);
}

// -------------------------------------------------------------- avatar ----

export function avatar(src, size = 40) {
  const s = `${size}px`;
  return h('span', { class: 'avatar', style: { width: s, height: s } },
    src ? h('img', { src, alt: '', width: size, height: size, loading: 'lazy' }) : icon('user'),
  );
}

// -------------------------------------------------------------- pieces ----

/** The one piece set (cburnett, the Lichess standard) every board, thumbnail and captured row draws from. code: 'wK' … 'bP'. */
export const pieceUrl = (code) => `/img/pieces/cburnett/${code}.svg`;

/** King for a side picker; 'random' shows both kings. */
export function sideKing(side) {
  const kings = side === 'random' ? ['wK', 'bK'] : [side === 'white' ? 'wK' : 'bK'];
  return h('span', { class: 'setup-king' }, kings.map((k) => h('img', { src: pieceUrl(k), alt: '' })));
}

// --------------------------------------------------------- classifications --

export const CLASSIFICATIONS = {
  brilliant:   { label: 'Brilliant',   glyph: '!!', color: 'var(--c-brilliant)' },
  great:       { label: 'Great',       glyph: '!',  color: 'var(--c-great)' },
  best:        { label: 'Best',        glyph: '\u2605', color: 'var(--c-best)' },
  excellent:   { label: 'Excellent',   glyph: '\u2713', color: 'var(--c-excellent)' },
  good:        { label: 'Good',        glyph: '\u2713', color: 'var(--c-good)' },
  book:        { label: 'Book',        glyph: '\u25A4', color: 'var(--c-book)' },
  inaccuracy:  { label: 'Inaccuracy',  glyph: '?!', color: 'var(--c-inaccuracy)' },
  mistake:     { label: 'Mistake',     glyph: '?',  color: 'var(--c-mistake)' },
  miss:        { label: 'Miss',        glyph: '\u2715', color: 'var(--c-miss)' },
  blunder:     { label: 'Blunder',     glyph: '??', color: 'var(--c-blunder)' },
};

// In-game arrow preferences: one saved switch each (settings.<key>), obeyed by every game mode
// except Challenge. Off unless switched on.
export const ARROW_PREFS = [
  { key: 'arrowBest', label: 'Best-move arrow (green)' },
  { key: 'arrowSecond', label: 'Second-best arrow (blue)' },
  { key: 'arrowThreats', label: 'Threat arrows (red)' },
];
export const ARROW_LEGEND = 'On your turn: green is the engine’s best move, blue a second move that is nearly as good, red what your opponent threatens. Green also marks the better move after a mistake. Tapping Hint three times or “What’s the threat?” still shows its arrow, because you asked for it.';

export function badge(kind) {
  const k = CLASSIFICATIONS[kind];
  if (!k) return h('span', { class: 'badge' });
  return h('span', { class: 'badge', style: { background: k.color } },
    h('span', { class: 'badge-glyph' }, k.glyph),
    h('span', { class: 'badge-label' }, k.label),
  );
}

// ---------------------------------------------------------- progressRing ---

export function progressRing(pct, size = 44) {
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct));
  const el = svg('svg', { class: 'progress-ring', width: size, height: size, viewBox: `0 0 ${size} ${size}` },
    svg('circle', { class: 'progress-ring-bg', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': 4 }),
    svg('circle', {
      class: 'progress-ring-fg', cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': 4,
      'stroke-dasharray': c, 'stroke-dashoffset': c * (1 - p / 100),
      transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }),
    svg('text', { x: size / 2, y: size / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'progress-ring-text' }, `${Math.round(p)}`),
  );
  return el;
}

// -------------------------------------------------------------- icons ------

const ICON_PATHS = {
  home: 'M4 11.5 12 4l8 7.5M6 10v9.5a.5.5 0 0 0 .5.5H10v-6h4v6h3.5a.5.5 0 0 0 .5-.5V10',
  coach: 'M12 3a4 4 0 1 1 0 8 4 4 0 0 1 0-8ZM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
  bot: 'M9 7V4h6v3M5 9h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM9 13v2M15 13v2M4 12H2M22 12h-2',
  puzzle: 'M14 4a2 2 0 1 1 2 2v3h3a2 2 0 1 1 0 4h-3v5a1 1 0 0 1-1 1h-4v-2a2 2 0 1 0-4 0v2H5a1 1 0 0 1-1-1v-4h2a2 2 0 1 0 0-4H4V7a1 1 0 0 1 1-1h5V4a2 2 0 0 1 4 0Z',
  book: 'M5 4.5A1.5 1.5 0 0 1 6.5 3H19v16H6.5A1.5 1.5 0 0 0 5 20.5V4.5ZM19 19h-12a1.5 1.5 0 0 0 0 3',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0',
  back: 'M15 18l-6-6 6-6',
  flip: 'M7 8h10l-3-3M17 16H7l3 3M5 12H3M21 12h-2',
  hint: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.46 1.6 1.4 1.6 2.2h4c0-.8 1-1.74 1.6-2.2A6 6 0 0 0 12 3Z',
  undo: 'M8 7 4 11l4 4M4 11h10a6 6 0 0 1 0 12h-2',
  redo: 'M16 7l4 4-4 4M20 11H10a6 6 0 0 0 0 12h2',
  play: 'M7 4l13 8-13 8V4Z',
  pause: 'M7 4h4v16H7zM13 4h4v16h-4z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
  star: 'M12 3l2.6 5.6 6.1.6-4.6 4.1 1.3 6-5.4-3.2L6.6 19.3l1.3-6-4.6-4.1 6.1-.6L12 3Z',
  flame: 'M12 3s4 3.5 4 8a4 4 0 0 1-8 0c0-1 .5-2 1-2.5 0 1.5 1 2.5 2 1.5-1-2 0-4.5 1-7ZM8 15a4 4 0 0 0 8 0c0-1.5-.5-2.5-1-3.5.3 2-1 3-2 2 1-1.5.5-3.5-1-5-1 2.5-3 3.5-4 5.5Z',
  trophy: 'M8 4h8v4a4 4 0 0 1-8 0V4ZM5 5H3v2a4 4 0 0 0 4 4M19 5h2v2a4 4 0 0 1-4 4M10 15h4v2h-4zM8 21h8M11 17h2v4h-2z',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 3',
  check: 'M5 12.5l4.5 4.5L19 7',
  close: 'M6 6l12 12M18 6 6 18',
  chevron: 'M9 6l6 6-6 6',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 11a7 7 0 0 0 14 0M12 18v3',
  volume: 'M4 9v6h4l5 4V5L8 9H4ZM16.5 9a4 4 0 0 1 0 6M19 7a7.5 7.5 0 0 1 0 10',
  'volume-off': 'M4 9v6h4l5 4V5L8 9H4ZM16 9l5 6M21 9l-5 6',
  lightbulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.6.46 1.6 1.4 1.6 2.2h4c0-.8 1-1.74 1.6-2.2A6 6 0 0 0 12 3Z',
  analysis: 'M4 19V5M4 19h16M8 15l3-4 3 2 4-6',
  share: 'M12 3v12M8 7l4-4 4 4M6 13v6a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-6',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3',
  lock: 'M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5zM12 15v3',
  refresh: 'M4 12a8 8 0 0 1 14-5.3L21 9M3 4v6h6M20 12a8 8 0 0 1-14 5.3L3 15M21 20v-6h-6',
  flag: 'M6 3v18M6 4h12l-3 4 3 4H6',
  handshake: 'M3 11l4-3 4 3-2 2 3 3 4-4 4 3-5 5a2 2 0 0 1-2.8 0L5 12',
  first: 'M7 6v12M18 6l-7 6 7 6',
  prev: 'M15 6l-6 6 6 6',
  next: 'M9 6l6 6-6 6',
  last: 'M17 6v12M6 6l7 6-7 6',
  captions: 'M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM7 11h4M13 11h4M7 14h6M15 14h2',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  sparkles: 'M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3ZM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z',
  crown: 'M3 18h18M4 15l2-9 6 4 6-4 2 9H4Z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM16 8l-2.2 5.8L8 16l2.2-5.8L16 8Z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM12 13a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
  camera: 'M4 8h3l2-3h6l2 3h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2ZM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z',
};

export function icon(name, size = 24) {
  const d = ICON_PATHS[name];
  const s = svg('svg', {
    class: `icon icon-${name}`, width: size, height: size, viewBox: '0 0 24 24',
    fill: 'none', stroke: 'currentColor', 'stroke-width': 1.85, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  });
  if (d) {
    for (const seg of d.split(/(?=M)/).filter(Boolean)) s.appendChild(svg('path', { d: seg }));
  }
  return s;
}

// --------------------------------------------------- coach visual text ----

// Matches unambiguous SAN moves (Nf3, Qxc7+, O-O, exd5, e8=Q#) and board squares (e4, f7)
// without falsely matching ordinary English words.
const MOVE_CHIP_RE = /\b(O-O-O|O-O|[NBRQK][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

/** Returns a DocumentFragment with chess moves/squares styled as subtle inline pills. */
export function formatCoachText(text) {
  const frag = document.createDocumentFragment();
  if (!text) return frag;
  const str = String(text);
  let last = 0;
  MOVE_CHIP_RE.lastIndex = 0;
  let m;
  while ((m = MOVE_CHIP_RE.exec(str)) !== null) {
    if (m.index > last) frag.appendChild(document.createTextNode(str.slice(last, m.index)));
    frag.appendChild(h('span', { class: 'coach-move-chip' }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < str.length) frag.appendChild(document.createTextNode(str.slice(last)));
  return frag;
}

/** Small animated 3-bar speaking equalizer element. */
export function voiceWave() {
  return h('span', { class: 'voice-wave', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
}

/**
 * Live audio/reading status pill placed in coach bubbles so muted users see clear visual
 * feedback and can toggle voice or replay with a single tap.
 */
export function coachVoicePill({ voice, store, getText, label = 'Coach Elias' }) {
  const nameEl = h('span', { class: 'coach-meta-name' }, label);
  const pill = h('button', {
    class: 'coach-voice-pill',
    type: 'button',
    'aria-label': 'Toggle or replay coach voice',
  });
  const row = h('div', { class: 'coach-meta-row' }, nameEl, pill);

  const render = (st) => {
    const txt = (getText?.() || '').trim();
    const same = !txt || st.text === txt;
    const active = (st.speaking || st.loading) && same;
    const blocked = st.blocked && same;
    pill.classList.toggle('speaking', !!active && st.speaking);
    pill.classList.toggle('loading', !!active && st.loading);
    pill.classList.toggle('muted', !st.enabled);
    if (!st.enabled) {
      pill.replaceChildren(icon('volume-off', 13), h('span', 'Muted · Listen'));
    } else if (active && st.loading) {
      pill.replaceChildren(h('span', { class: 'coach-dot-pulse' }), h('span', 'Loading…'));
    } else if (active && st.speaking) {
      pill.replaceChildren(voiceWave(), h('span', 'Speaking'));
    } else if (blocked) {
      pill.replaceChildren(icon('volume', 13), h('span', 'Tap to hear'));
    } else {
      pill.replaceChildren(icon('volume', 13), h('span', 'Listen'));
    }
  };

  pill.addEventListener('click', (e) => {
    e.stopPropagation();
    voice.unlock();
    const txt = (getText?.() || '').trim();
    if (!voice.enabled) {
      store?.set?.('settings.voice', true);
      voice.setEnabled(true);
      if (txt) voice.speak(txt, { inline: true });
      return;
    }
    if (voice.speaking) {
      voice.stop();
    } else if (txt) {
      voice.speak(txt, { inline: true });
    }
  });

  const unsub = voice.subscribe(render);
  return { el: row, destroy: unsub, setLabel: (t) => { nameEl.textContent = t; } };
}

/** Opens a bottom sheet showing recent things Coach Elias said. */
export function openCoachTranscript(voice) {
  const items = voice.history || [];
  const body = items.length
    ? h('div', { class: 'coach-log-list' }, items.map((it) =>
        h('div', { class: 'coach-log-item' },
          h('div', { class: 'coach-log-text' }, formatCoachText(it.text)),
          h('button', {
            class: 'screen-header-btn coach-log-play',
            'aria-label': 'Replay',
            onclick: () => { voice.unlock(); voice.speak(it.text, { forceCaption: true }); },
          }, icon('volume', 16)),
        )))
    : h('div', { class: 'muted', style: { padding: '12px 0', textAlign: 'center' } }, 'Coach Elias has not spoken yet this session.');
  return sheet({ title: 'Coach transcript', body });
}
