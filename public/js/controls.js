// /js/controls.js — the controls every board screen shares, so bots, coach, drills and puzzles work the same way:
// bottom bar, verdict card, options sheet, move list and the browsable record of moves on a training board.
import { START_FEN } from '/js/board.js';
import { h, icon, badge, sheet, toggle, segmented, CLASSIFICATIONS } from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';

const BAR = [
  ['options', 'settings', 'Options'],
  ['plan', 'compass', 'Plan'],
  ['hint', 'lightbulb', 'Hint'],
  ['takeback', 'undo', 'Takeback'],
  ['back', 'prev', 'Back'],
  ['forward', 'next', 'Forward'],
];

/**
 * playBar({plan, options, hint, takeback, back, forward}) → {el, sync(state)}
 * Buttons keep this order on every screen; a missing handler leaves its button out.
 * sync({plan, hint, takeback, back, forward, hintLabel}) switches buttons on and off (options is always on).
 * In plan mode Takeback resets the planned line and Back/Forward walk through it.
 */
export function playBar({ plan = null, ...on }) {
  const el = h('div', { class: 'play-bar' });
  const btns = {};
  let state = {};
  const press = (id) => {
    if (id === 'plan') plan.toggle();
    else if (!plan?.active || id === 'options') on[id]();
    else if (id === 'takeback') plan.reset();
    else if (id === 'back') plan.step(plan.cursor - 1);
    else if (id === 'forward') plan.step(plan.cursor + 1);
  };
  for (const [id, ic, label] of BAR) {
    if (id === 'plan' ? !plan : !on[id]) continue;
    const text = h('span', label);
    btns[id] = { text, el: h('button', { class: 'play-bar-btn', type: 'button', onclick: () => press(id) }, icon(ic), text) };
    el.append(btns[id].el);
  }
  const set = (id, enabled, label) => {
    const b = btns[id];
    if (!b) return;
    b.el.disabled = !enabled;
    if (label && b.text.textContent !== label) b.text.textContent = label;
  };
  function sync(next = state) {
    state = next;
    const planning = !!plan?.active;
    btns.plan?.el.classList.toggle('on', planning);
    set('plan', planning || state.plan !== false, planning ? 'Exit plan' : 'Plan');
    set('hint', !planning && !!state.hint, state.hintLabel || 'Hint');
    set('takeback', planning ? plan.plies.length > 0 : !!state.takeback, planning ? 'Reset' : 'Takeback');
    set('back', planning ? plan.cursor > 0 : !!state.back);
    set('forward', planning ? plan.cursor < plan.plies.length : !!state.forward);
  }
  return { el, sync };
}

/** Fills a .play-feedback card: classification badge, move, explanation, note (nodes) and actions [{label, icon?, kind?, onClick}]. */
export function showVerdict(el, { kind = null, title = '', san = '', extra = null, text = '', note = null, actions = [] }) {
  el.replaceChildren(...[
    h('div', { class: 'play-feedback-head' }, kind ? badge(kind) : null, title ? h('span', { class: 'play-feedback-title' }, title) : null, san ? h('span', { class: 'play-feedback-san' }, san) : null, extra),
    text ? h('div', { class: 'play-feedback-text' }, text) : null,
    note,
    actions.length ? h('div', { class: 'play-feedback-actions' }, actions.map((a) => h('button', {
      class: `btn btn-${a.kind || 'secondary'} btn-sm`, type: 'button', onclick: a.onClick,
    }, a.icon ? icon(a.icon, 14) : null, a.label))) : null,
  ].flat().filter(Boolean));
  el.style.setProperty('--fb-color', CLASSIFICATIONS[kind]?.color || 'var(--surface-2)');
  el.hidden = false;
}

/**
 * The Options sheet: screen-specific buttons first ([{icon, label, run, disabled?, wide?}]), then flip,
 * the screen's switches ([{label, on, set}]), then sound and voice.
 */
export function optionsSheet({ buttons = [], flip, toggles = [], meta = '' }) {
  const s = store.get('settings') || {};
  const button = (b) => h('button', {
    class: `btn btn-secondary${b.wide ? ' wide' : ''}`, type: 'button', disabled: !!b.disabled,
    onclick: () => { sh.close(); b.run(); },
  }, icon(b.icon, 20), b.label);
  const angleRow = h('div', { class: 'stack', style: { gap: '6px' }, hidden: s.boardTheme !== 'wood3d' },
    h('div', { class: 'field-label', style: { marginTop: '2px' } }, '3D camera angle'),
    segmented([
      { value: 'low', label: 'Low' },
      { value: 'seated', label: 'Seated' },
      { value: 'top', label: 'Top' },
    ], s.board3dAngle || 'seated', (v) => store.set('settings.board3dAngle', v)));
  const sh = sheet({
    title: 'Options',
    body: h('div', { class: 'stack play-options' },
      h('div', { class: 'play-options-grid' }, [...buttons, { icon: 'flip', label: 'Flip board', run: flip }].map(button)),
      toggles.map((t) => toggle(t.label, t.on, t.set)),
      toggle('Real 3D wood board', s.boardTheme === 'wood3d', (v) => {
        angleRow.hidden = !v;
        if (v) {
          if (s.boardTheme && s.boardTheme !== 'wood3d') store.set('settings.last2dBoardTheme', s.boardTheme);
          store.set('settings.boardTheme', 'wood3d');
        } else {
          store.set('settings.boardTheme', store.get('settings.last2dBoardTheme') || 'brown');
        }
      }),
      angleRow,
      toggle('Sound', s.sound !== false, (v) => store.set('settings.sound', v)),
      toggle('Coach voice', s.voice !== false, (v) => { store.set('settings.voice', v); if (!v) voice.stop(); }),
      meta ? h('div', { class: 'muted play-options-meta' }, meta) : null),
  });
  return sh;
}

/** Horizontal move list. plies: [{san, kind?}], startFen decides numbering. Reuses DOM on cursor-only changes. */
export function renderMoveList(el, plies, { startFen = START_FEN, current = plies.length, onSelect, showKinds = true } = {}) {
  const sig = `${startFen}|${showKinds ? 1 : 0}|${plies.map((p) => `${p.san}:${showKinds ? (p.kind || '') : ''}`).join(',')}`;
  el._mlSelect = onSelect;
  let target = null;
  if (el._mlSig === sig && Array.isArray(el._mlBtns)) {
    const prevIdx = el._mlCur;
    if (prevIdx > 0 && el._mlBtns[prevIdx - 1]) el._mlBtns[prevIdx - 1].classList.remove('current');
    if (current > 0 && el._mlBtns[current - 1]) {
      target = el._mlBtns[current - 1];
      target.classList.add('current');
    }
    el._mlCur = current;
  } else {
    const startBlack = startFen.split(' ')[1] === 'b';
    let num = Number(startFen.split(' ')[5]) || 1;
    const nodes = [];
    const btns = [];
    plies.forEach((p, i) => {
      const white = startBlack ? i % 2 === 1 : i % 2 === 0;
      if (white) nodes.push(h('span', { class: 'move-num' }, `${num}.`));
      else if (i === 0) nodes.push(h('span', { class: 'move-num' }, `${num}...`));
      const k = showKinds && p.kind ? CLASSIFICATIONS[p.kind] : null;
      const node = h('button', {
        class: `move-san${i + 1 === current ? ' current' : ''}`,
        onclick: () => el._mlSelect && el._mlSelect(i + 1),
      }, k ? h('span', { class: 'move-kind', style: { color: k.color } }, k.glyph) : null, p.san);
      if (i + 1 === current) target = node;
      btns.push(node);
      nodes.push(node);
      if (!white) num++;
    });
    if (!plies.length) nodes.push(h('span', { class: 'move-num' }, 'No moves yet'));
    el.replaceChildren(...nodes);
    el._mlSig = sig;
    el._mlBtns = btns;
    el._mlCur = current;
  }
  const active = target;
  requestAnimationFrame(() => {
    if (active) {
      const left = active.offsetLeft - el.clientWidth / 2 + active.clientWidth / 2;
      el.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
    } else if (current === plies.length) {
      el.scrollLeft = el.scrollWidth;
    } else {
      el.scrollLeft = 0;
    }
  });
}

/**
 * The moves made on a training board, browsable like a game: Back and Forward show earlier positions
 * without changing anything. The screen plays moves on the board itself, then records them here.
 * canBrowse(i) lets the screen lock a position mid-animation or keep future moves hidden;
 * onView(live) runs after every jump, so the screen can switch its board off while the student looks back.
 */
export function moveTrail({ board, canBrowse = () => true, onView }) {
  const el = h('div', { class: 'move-list play-moves' });
  let startFen = START_FEN;
  let fens = [START_FEN];
  let plies = [];
  let startLast = null;
  let cur = 0;
  const draw = () => renderMoveList(el, plies, { startFen, current: cur, onSelect: view });
  function view(i) {
    i = Math.max(0, Math.min(plies.length, i));
    if (i === cur || !canBrowse(i)) return;
    const step = Math.abs(i - cur);
    const p = plies[i - 1];
    cur = i;
    board.clearAnnotations();
    board.setPosition(fens[i], { animate: step <= 2, lastMove: p ? [p.from, p.to] : startLast });
    if (p?.kind) board.setBadge(p.to, p.kind);
    draw();
    onView?.(cur === plies.length);
  }
  return {
    el,
    reset(fen, last = null) { startFen = fen; startLast = last; fens = [fen]; plies = []; cur = 0; draw(); },
    /** Record a chess.js move that is already on the board. */
    push(mv, fen, kind = null) { plies.push({ san: mv.san, from: mv.from, to: mv.to, kind }); fens.push(fen); cur = plies.length; draw(); },
    /** Forget the last move (the screen has put the board back). */
    pop() { plies.pop(); fens.pop(); cur = plies.length; draw(); },
    /** Classify the last move. */
    mark(kind) { if (plies.length) { plies[plies.length - 1].kind = kind; draw(); } },
    /** Jump to the latest position without animation; call before playing a move on the board. */
    toLive() {
      if (cur === plies.length) return;
      cur = plies.length;
      const p = plies[cur - 1];
      board.setPosition(fens[cur], { animate: false, lastMove: p ? [p.from, p.to] : startLast });
      draw();
    },
    view,
    get cur() { return cur; },
    get live() { return cur === plies.length; },
    get fen() { return fens[cur]; },
    get last() { const p = plies[cur - 1]; return p ? [p.from, p.to] : startLast; },
    get canBack() { return cur > 0 && canBrowse(cur - 1); },
    get canForward() { return cur < plies.length && canBrowse(cur + 1); },
  };
}
