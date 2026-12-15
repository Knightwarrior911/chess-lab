// /js/plan.js — Shared Planning Mode (scratchpad variation explorer) and
// Hold-to-Study Coach Line Player reusable across every board screen in Chess Lab.
import { Chess } from '/js/vendor/chess.js';
import { h, icon } from '/js/ui.js';
import { sound, soundForMove } from '/js/sound.js';
import { voice } from '/js/voice.js';

const splitUci = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });

/**
 * Reusable Planning Mode controller for any Board screen.
 * Lets the player freely move BOTH White and Black pieces on a scratchpad board
 * to calculate variations, step back/forward, branch, reset, optionally play their
 * first planned move right onto the live board, and return cleanly without affecting state.
 */
export function createPlanMode({ board, screenEl = null, getState, onEnter, onExit, onChange } = {}) {
  let state = null; // { baseFen, baseLast, savedOnMove, savedInteractive, chess, plies, fens, cursor, canCommit, commitColor, onCommit }
  const barEl = h('div', { class: 'plan-universal-bar', hidden: true });

  function render() {
    if (screenEl) screenEl.classList.toggle('planning', !!state);
    if (!state) {
      barEl.hidden = true;
      barEl.replaceChildren();
      onChange?.(false);
      return;
    }
    barEl.hidden = false;
    const first = state.plies[0];
    const canPlayFirst = !!(first && state.canCommit && (!state.commitColor || first.color === state.commitColor));
    const chips = [];
    if (state.plies.length) {
      const startBlack = state.baseFen.split(' ')[1] === 'b';
      let num = Number(state.baseFen.split(' ')[5]) || 1;
      state.plies.forEach((p, idx) => {
        const isW = startBlack ? idx % 2 === 1 : idx % 2 === 0;
        const prefix = isW ? `${num}.` : (idx === 0 ? `${num}…` : '');
        chips.push(h('button', {
          type: 'button',
          class: `plan-chip${idx + 1 === state.cursor ? ' active' : ''}`,
          onclick: () => step(idx + 1),
        }, `${prefix}${p.san}`));
        if (!isW) num++;
      });
    } else {
      chips.push(h('span', { class: 'plan-hint' }, 'Move either side to test ideas'));
    }

    barEl.replaceChildren(
      h('div', { class: 'plan-u-top' },
        h('span', { class: 'plan-u-badge' }, icon('compass', 13), 'Planning'),
        h('div', { class: 'plan-u-nav' },
          h('button', { type: 'button', class: 'plan-u-btn', 'aria-label': 'Step back', disabled: state.cursor === 0, onclick: () => step(state.cursor - 1) }, icon('prev', 14)),
          h('button', { type: 'button', class: 'plan-u-btn', 'aria-label': 'Step forward', disabled: state.cursor >= state.plies.length, onclick: () => step(state.cursor + 1) }, icon('next', 14)),
          h('button', { type: 'button', class: 'plan-u-btn', 'aria-label': 'Reset line', disabled: state.plies.length === 0, onclick: () => reset() }, icon('refresh', 13)),
          canPlayFirst ? h('button', { type: 'button', class: 'plan-u-btn play', onclick: () => exit({ commitFirst: true }) }, `Play ${first.san}`) : null,
          h('button', { type: 'button', class: 'plan-u-btn back', onclick: () => exit() }, 'Back'),
        )),
      h('div', { class: 'plan-u-chips' }, chips),
    );
    onChange?.(true);
  }

  function onPlanMove({ from, to, promotion }) {
    if (!state) return false;
    if (state.cursor < state.plies.length) {
      state.plies.length = state.cursor;
      state.fens.length = state.cursor + 1;
    }
    let mv = null;
    try { mv = state.chess.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    state.plies.push({
      san: mv.san,
      uci: mv.from + mv.to + (mv.promotion || ''),
      from: mv.from,
      to: mv.to,
      promotion: mv.promotion,
      color: mv.color,
    });
    state.fens.push(state.chess.fen());
    state.cursor = state.plies.length;
    sound.play(soundForMove(mv, state.chess.inCheck()));
    render();
    return true;
  }

  function enter() {
    if (state) return true;
    const snap = getState?.();
    if (!snap || !snap.fen) return false;
    onEnter?.();
    voice.stop();
    const baseFen = snap.fen;
    const baseLast = snap.lastMove ? [...snap.lastMove] : (board._lastMove ? [...board._lastMove] : null);
    state = {
      baseFen,
      baseLast,
      savedOnMove: snap.onMove !== undefined ? snap.onMove : board.onMove,
      savedInteractive: snap.interactive !== undefined ? snap.interactive : board._interactive,
      canCommit: !!snap.canCommit,
      commitColor: snap.commitColor || null,
      onCommit: snap.onCommit || null,
      onRestore: snap.onRestore || null,
      chess: new Chess(baseFen),
      plies: [],
      fens: [baseFen],
      cursor: 0,
    };
    board.clearAnnotations();
    board.onMove = onPlanMove;
    board.setPosition(baseFen, { animate: false, lastMove: baseLast });
    board.setInteractive('both');
    render();
    requestAnimationFrame(() => board.resize?.());
    return true;
  }

  function step(i) {
    if (!state) return;
    i = Math.max(0, Math.min(state.plies.length, i));
    if (i === state.cursor) return;
    state.cursor = i;
    state.chess = new Chess(state.fens[i]);
    const p = i > 0 ? state.plies[i - 1] : null;
    board.setPosition(state.fens[i], { animate: true, lastMove: p ? [p.from, p.to] : state.baseLast });
    render();
  }

  function reset() {
    if (!state) return;
    state.plies = [];
    state.fens = [state.baseFen];
    state.cursor = 0;
    state.chess = new Chess(state.baseFen);
    board.setPosition(state.baseFen, { animate: true, lastMove: state.baseLast });
    render();
  }

  function exit({ commitFirst = false, restoreBoard = true } = {}) {
    if (!state) return false;
    const s = state;
    const first = commitFirst ? s.plies[0] : null;
    state = null;
    board.onMove = s.savedOnMove;
    board.clearAnnotations();
    if (restoreBoard) {
      board.setPosition(s.baseFen, { animate: !first, lastMove: s.baseLast });
      board.setInteractive(s.savedInteractive || 'none');
    }
    render();
    s.onRestore?.();
    onExit?.({ committed: !!first });
    requestAnimationFrame(() => board.resize?.());
    if (first && typeof s.onCommit === 'function') {
      s.onCommit({
        from: first.from,
        to: first.to,
        promotion: first.promotion,
        san: first.san,
        uci: first.uci,
      });
    }
    return true;
  }

  return {
    barEl,
    get active() { return !!state; },
    enter,
    exit,
    toggle() { return state ? exit() : enter(); },
    reset,
    step,
    destroy() {
      if (state) {
        if (screenEl) screenEl.classList.remove('planning');
        state = null;
      }
      barEl.replaceChildren();
      barEl.hidden = true;
    },
  };
}

/**
 * Reusable Hold-to-Study Coach Line Player.
 * Smoothly animates a suggested or refutation variation with colored arrow previews,
 * clickable move chips, prev/next/replay/back controls, and zero premature snap-back.
 */
export function createCoachLinePlayer({ board, screenEl = null, barEl = null, backLabel = 'Back', getRestoreState, onStart, onStop } = {}) {
  const el = barEl || h('div', { class: 'play-demo-bar', hidden: true });
  let demo = null;
  let token = 0;
  let dead = false;
  const timers = new Set();
  const wait = (ms) => new Promise((r) => {
    const t = setTimeout(() => { timers.delete(t); r(); }, ms);
    timers.add(t);
  });

  function render() {
    const active = !!(demo?.running || demo?.holding);
    if (screenEl) {
      screenEl.classList.toggle('demoing', active);
      screenEl.classList.toggle('demoing-bad', active && demo?.tone === 'bad');
    }
    if (!demo) {
      el.hidden = true;
      el.replaceChildren();
      return;
    }
    el.hidden = false;
    const chips = demo.steps.map((st, idx) => h('button', {
      type: 'button',
      class: `play-demo-chip${idx === demo.activeIdx ? ' active' : ''}${idx < demo.activeIdx ? ' done' : ''}`,
      onclick: () => jump(idx),
    }, st.label));
    const ctrl = demo.running
      ? h('div', { class: 'rv-demo-nav' },
          h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => pause() }, 'Pause'),
          h('button', { class: 'play-demo-ctl back', type: 'button', onclick: () => stop({ restore: true }) }, backLabel))
      : h('div', { class: 'rv-demo-nav' },
          h('button', { class: 'play-demo-ctl', type: 'button', 'aria-label': 'Previous move', disabled: demo.activeIdx <= 0, onclick: () => jump(demo.activeIdx - 1) }, icon('prev', 13)),
          h('button', { class: 'play-demo-ctl', type: 'button', 'aria-label': 'Next move', disabled: demo.activeIdx >= demo.steps.length - 1, onclick: () => jump(demo.activeIdx + 1) }, icon('next', 13)),
          h('button', { class: 'play-demo-ctl', type: 'button', onclick: () => play(demo.opts) }, icon('play', 12), 'Replay'),
          h('button', { class: 'play-demo-ctl back', type: 'button', onclick: () => stop({ restore: true }) }, backLabel));
    el.replaceChildren(
      h('div', { class: 'rv-demo-top' },
        h('span', { class: `play-demo-tag ${demo.tone}` },
          demo.running ? h('i', { class: 'play-demo-dot' }) : null,
          demo.title),
        ctrl),
      h('div', { class: 'play-demo-chips' }, chips),
    );
  }

  function pause() {
    if (!demo) return;
    token++;
    demo.running = false;
    demo.holding = true;
    render();
  }

  function jump(idx) {
    if (!demo || dead) return;
    idx = Math.max(0, Math.min(demo.steps.length - 1, idx));
    token++;
    demo.running = false;
    demo.holding = true;
    const prevIdx = demo.activeIdx;
    demo.activeIdx = idx;
    const st = demo.steps[idx];
    board.clearAnnotations();
    if (idx === prevIdx + 1 && board.fen === st.fenBefore) {
      const mv = board.playMove(splitUci(st.uci), { animate: true });
      if (mv) sound.play(soundForMove(mv, st.check));
    } else {
      board.setPosition(st.fenAfter, { animate: Math.abs(idx - prevIdx) <= 1, lastMove: [st.mv.from, st.mv.to] });
    }
    board.setArrows([{ from: st.mv.from, to: st.mv.to, color: demo.tone === 'bad' ? 'r' : (idx === 0 ? 'g' : 'b'), opacity: 0.72 }]);
    render();
  }

  function stop({ restore = true } = {}) {
    const was = !!(demo?.running || demo?.holding);
    token++;
    demo = null;
    render();
    if (restore && was && !dead) {
      const snap = getRestoreState?.();
      if (snap?.fen) {
        board.clearAnnotations();
        board.setPosition(snap.fen, { animate: true, lastMove: snap.lastMove || null });
        if (snap.interactive !== undefined) board.setInteractive(snap.interactive);
      }
      onStop?.();
    }
  }

  async function play(opts) {
    const {
      startFen, ucis = [], title = 'Better line', tone = 'good',
      lastMove = null, maxPlies = 5, autoRestore = false,
    } = opts || {};
    if (dead || !startFen || !ucis?.length) return;
    voice.stop();
    const c = new Chess(startFen);
    const steps = [];
    let num = Number(startFen.split(' ')[5]) || 1;
    for (const uci of ucis.slice(0, maxPlies)) {
      let mv = null;
      try { mv = c.move(splitUci(uci)); } catch { mv = null; }
      if (!mv) break;
      const isW = mv.color === 'w';
      const prefix = isW ? `${num}.` : (steps.length === 0 ? `${num}…` : '');
      const fenBefore = steps.length ? steps[steps.length - 1].fenAfter : startFen;
      steps.push({ mv, uci, san: mv.san, fenBefore, fenAfter: c.fen(), label: `${prefix}${mv.san}`, check: c.inCheck() });
      if (!isW) num++;
    }
    if (!steps.length) return;

    const tk = ++token;
    board.setInteractive('none');
    demo = {
      running: true,
      holding: true,
      title,
      tone,
      steps,
      activeIdx: -1,
      opts: { startFen, ucis, title, tone, lastMove, maxPlies, autoRestore },
    };
    onStart?.();
    render();

    board.clearAnnotations();
    board.setPosition(startFen, { animate: true, lastMove });
    await wait(520);
    if (dead || tk !== token) return;

    for (let i = 0; i < steps.length; i++) {
      if (dead || tk !== token) return;
      const st = steps[i];
      demo.activeIdx = i;
      render();
      const arrowColor = tone === 'bad' ? 'r' : (i === 0 ? 'g' : 'b');
      board.setArrows([{ from: st.mv.from, to: st.mv.to, color: arrowColor }]);
      board.pulse(st.mv.from);
      await wait(480);
      if (dead || tk !== token) return;
      board.setArrows([]);
      board.playMove({ from: st.mv.from, to: st.mv.to, promotion: st.mv.promotion }, { animate: true });
      sound.play(soundForMove(st.mv, st.check));
      if (i < steps.length - 1) await wait(980);
    }

    if (dead || tk !== token) return;
    demo.running = false;
    if (autoRestore) {
      await wait(1000);
      if (dead || tk !== token) return;
      stop({ restore: true });
    } else {
      const lastSt = steps[steps.length - 1];
      board.setArrows([{ from: lastSt.mv.from, to: lastSt.mv.to, color: tone === 'bad' ? 'r' : 'b', opacity: 0.65 }]);
      render();
    }
  }

  return {
    el,
    get active() { return !!(demo?.running || demo?.holding); },
    play,
    stop,
    pause,
    jump,
    destroy() {
      dead = true;
      token++;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      demo = null;
      if (screenEl) screenEl.classList.remove('demoing', 'demoing-bad');
      el.replaceChildren();
      el.hidden = true;
    },
  };
}
