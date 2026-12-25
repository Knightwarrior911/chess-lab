// /js/plan.js — Planning Mode (try moves for both sides on a scratch board) and the Coach Line Player
// (a demonstrated variation), shared by every board screen.
import { Chess } from '/js/vendor/chess.js';
import { Board } from '/js/board.js';
import { h, icon } from '/js/ui.js';
import { sound, soundForMove } from '/js/sound.js';
import { voice } from '/js/voice.js';

const splitUci = (u) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u.slice(4) || undefined });

/** Move labels with numbers: 12.Nf3, 12…e5 for a line that starts with Black. */
function numbered(plies, startFen) {
  const black = startFen.split(' ')[1] === 'b' ? 1 : 0;
  const base = Number(startFen.split(' ')[5]) || 1;
  return plies.map((p, i) => {
    const num = base + Math.floor((i + black) / 2);
    return (i + black) % 2 === 0 ? `${num}.${p.san}` : i === 0 ? `${num}…${p.san}` : p.san;
  });
}

/**
 * Planning Mode. The scratch board lies over the screen's own board, which is never touched: the opponent can
 * reply, a lesson can go on and a hint can arrive underneath, and leaving the mode shows wherever things are now.
 * So it can open at any time, and nothing has to be put back.
 *
 * getState() → {fen, lastMove, canCommit?, commitColor?, onCommit?(move)} for the position on the screen now, or
 * null when there is none. canCommit offers "Play <first move>"; onCommit must play it on the screen's board.
 * onEnter: stop autoplay and demos. onExit: re-sync. onChange(active): redraw the screen's controls.
 */
export function createPlanMode({ board, screenEl = null, backLabel = 'Back to board', getState, onEnter, onExit, onChange } = {}) {
  let s = null; // { fen, last, chess, plies, fens, cursor, board, host }
  const turnEl = h('span', { class: 'play-plan-turn' });
  const bodyEl = h('div', { class: 'play-plan-body' });
  const actionsEl = h('div', { class: 'play-plan-actions' });
  const el = h('div', { class: 'play-plan-banner', hidden: true },
    h('div', { class: 'play-plan-head' },
      h('span', { class: 'play-plan-title' }, icon('compass', 16), h('span', 'Planning mode')), turnEl),
    bodyEl, actionsEl);

  function turnText(c) {
    if (c.isCheckmate()) return `Checkmate, ${c.turn() === 'w' ? 'Black' : 'White'} wins`;
    if (c.isStalemate()) return 'Stalemate';
    if (c.isDraw()) return 'Draw';
    return c.turn() === 'w' ? 'White to move' : 'Black to move';
  }

  function render() {
    screenEl?.classList.toggle('planning', !!s);
    el.hidden = !s;
    if (!s) return;
    const now = getState?.();
    const moved = !!now?.fen && now.fen !== s.fen;
    const first = s.plies[0];
    const canPlay = !!(first && now?.canCommit && !moved && (!now.commitColor || first.color === now.commitColor));
    turnEl.textContent = turnText(s.chess);
    bodyEl.replaceChildren(...[
      moved ? h('div', { class: 'play-plan-note' }, 'The board has moved on since you started planning. Go back to see it.') : null,
      s.plies.length
        ? h('div', { class: 'play-demo-chips' }, numbered(s.plies, s.fen).map((label, i) => h('button', {
          type: 'button', class: `play-demo-chip${i + 1 === s.cursor ? ' active' : ''}`, onclick: () => step(i + 1),
        }, label)))
        : h('div', { class: 'play-plan-hint' }, 'Move either side to try ideas. Nothing here changes your position.'),
    ].filter(Boolean));
    const nav = (ic, label, on, fn) => h('button', { type: 'button', class: 'play-demo-ctl', 'aria-label': label, disabled: !on, onclick: fn }, icon(ic, 14));
    actionsEl.replaceChildren(...[
      h('div', { class: 'rv-demo-nav' },
        nav('prev', 'Step back', s.cursor > 0, () => step(s.cursor - 1)),
        nav('next', 'Step forward', s.cursor < s.plies.length, () => step(s.cursor + 1)),
        nav('refresh', 'Reset line', s.plies.length > 0, () => reset())),
      canPlay ? h('button', { type: 'button', class: 'btn btn-secondary btn-sm play-plan-commit', onclick: () => exit({ playFirst: true }) }, `Play ${first.san}`) : null,
      h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => exit() }, backLabel),
    ].filter(Boolean));
  }

  function changed() {
    render();
    onChange?.(!!s);
  }

  function onPlanMove({ from, to, promotion }) {
    if (!s) return false;
    let mv = null;
    try { mv = s.chess.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    s.plies.length = s.cursor;
    s.fens.length = s.cursor + 1;
    s.plies.push({ san: mv.san, from: mv.from, to: mv.to, promotion: mv.promotion, color: mv.color });
    s.fens.push(s.chess.fen());
    s.cursor = s.plies.length;
    sound.play(soundForMove(mv, s.chess.inCheck()));
    changed();
    return true;
  }

  function enter() {
    if (s) return;
    const now = getState?.();
    if (!now?.fen) return;
    onEnter?.();
    voice.stop();
    const host = h('div', { class: 'plan-board' });
    board.container.append(host);
    const scratch = new Board(host, {
      fen: now.fen, orientation: board.orientation, interactive: 'both',
      showCoords: board.showCoords, showLegal: board.showLegal, autoQueen: board.autoQueen, onMove: onPlanMove,
    });
    if (now.lastMove) scratch.setLastMove(now.lastMove[0], now.lastMove[1]);
    s = { fen: now.fen, last: now.lastMove || null, chess: new Chess(now.fen), plies: [], fens: [now.fen], cursor: 0, board: scratch, host };
    board.setOverlay(scratch, render);
    changed();
  }

  function step(i) {
    if (!s) return;
    i = Math.max(0, Math.min(s.plies.length, i));
    if (i === s.cursor) return;
    s.cursor = i;
    s.chess = new Chess(s.fens[i]);
    const p = s.plies[i - 1];
    s.board.setPosition(s.fens[i], { animate: true, lastMove: p ? [p.from, p.to] : s.last });
    changed();
  }

  function reset() {
    if (!s) return;
    s.plies = [];
    s.fens = [s.fen];
    s.cursor = 0;
    s.chess = new Chess(s.fen);
    s.board.setPosition(s.fen, { animate: true, lastMove: s.last });
    changed();
  }

  function takeOff() {
    board.setOverlay(null);
    s.board.destroy();
    s.host.remove();
    s = null;
  }

  function exit({ playFirst = false } = {}) {
    if (!s) return;
    const { fen, plies: [first] } = s;
    takeOff();
    changed();
    onExit?.();
    if (!playFirst || !first) return;
    const now = getState?.();
    if (now?.canCommit && now.fen === fen) now.onCommit({ from: first.from, to: first.to, promotion: first.promotion });
  }

  return {
    el,
    enter,
    exit,
    toggle() { if (s) exit(); else enter(); },
    step,
    reset,
    get active() { return !!s; },
    get plies() { return s ? s.plies : []; },
    get cursor() { return s ? s.cursor : 0; },
    /** Position on the scratch board. */
    get fen() { return s ? s.fens[s.cursor] : null; },
    destroy() {
      if (s) takeOff();
      render();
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
