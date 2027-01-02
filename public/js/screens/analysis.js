// Analysis Lab (/analysis?fen=&moves=&orient=&ply=):
// Coach-powered "What-If?" Lab — test ideas live with Coach Elias verdicts,
// position breakdowns, threat visualization, top lines with animated previews,
// master-game stats, quick-load from your recent games/mistakes, and 1-tap Play vs Coach.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import {
  h, icon, toast, sheet, segmented, toggle, badge, avatar,
  CLASSIFICATIONS, formatCoachText, coachVoicePill,
} from '/js/ui.js';
import { store } from '/js/store.js';
import { Engine, formatScore, fenProblem } from '/js/engine.js';
import { classify } from '/js/analysis.js';
import { describePosition, threats as threatsOf, explainMove } from '/js/explain.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { back, navigate, buildPath } from '/js/router.js';
import { getJSON } from '/js/screens/home.js';
import { evalBar, boardSettings, copyText, setKids, splitUci, terminalScore, budget } from '/js/screens/game.js';
import { renderMoveList } from '/js/controls.js';
import { createCoachLinePlayer } from '/js/plan.js';

const maxDepth = () => budget('analysis').depth;
let engineOn = true;

const STUDY_PRESETS = [
  {
    id: 'greek-gift',
    title: 'Greek Gift Sacrifice',
    tag: 'Attack',
    desc: 'Classic Bxh7+ kingside sacrifice test — does the attack crash through?',
    fen: 'r1bq1rk1/pppn1ppp/4pn2/3p4/3P4/2NBPN2/PP3PPP/R1BQK2R w KQ - 0 7',
    moves: [],
    orient: 'white',
  },
  {
    id: 'fried-liver',
    title: 'Italian Counterattack',
    tag: 'Opening',
    desc: 'White attacks f7 with Ng5 — test Na5, b5, and Nxf7 ideas live.',
    fen: START_FEN,
    moves: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6', 'Ng5', 'd5', 'exd5'],
    orient: 'black',
  },
  {
    id: 'iqp-break',
    title: 'Central d4–d5 Break',
    tag: 'Middlegame',
    desc: 'Isolated queen pawn battle — calculate when to strike in the centre.',
    fen: 'r1bq1rk1/pp2bppp/2n1pn2/8/3P4/2N2NP1/PP2PPBP/R1BQ1RK1 w - - 2 9',
    moves: [],
    orient: 'white',
  },
  {
    id: 'lucena-bridge',
    title: 'Lucena Rook Endgame',
    tag: 'Endgame',
    desc: 'Build the bridge to escort the 7th-rank pawn to promotion.',
    fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1',
    moves: [],
    orient: 'white',
  },
];

function pvSans(fen, pv) {
  const c = new Chess(fen);
  const out = [];
  for (const uci of pv) {
    let mv = null;
    try { mv = c.move(splitUci(uci)); } catch { mv = null; }
    if (!mv) break;
    out.push(mv);
  }
  return out;
}

function pgnFor(startFen, moves) {
  const c = new Chess(startFen);
  if (startFen !== START_FEN) {
    c.setHeader('SetUp', '1');
    c.setHeader('FEN', startFen);
  }
  for (const san of moves) c.move(san);
  return c.pgn();
}

function parseInput(text) {
  const t = text.trim();
  if (!t) return { error: 'Paste a FEN or PGN first.' };
  if (!fenProblem(t)) return { startFen: new Chess(t).fen(), moves: [] };
  const c = new Chess();
  try {
    c.loadPgn(t);
  } catch (e) {
    return { error: `Could not read that as FEN or PGN (${String(e.message || e).slice(0, 80)}).` };
  }
  const headers = (c.getHeaders ? c.getHeaders() : c.header()) || {};
  if (headers.FEN && fenProblem(headers.FEN)) return { error: `That PGN's start position can't be analysed: ${fenProblem(headers.FEN)}` };
  const startFen = headers.FEN ? new Chess(headers.FEN).fen() : START_FEN;
  const moves = c.history();
  if (!moves.length && startFen === START_FEN) return { error: 'No moves found in that PGN.' };
  return { startFen, moves };
}

function humanAdvantage(score) {
  if (!score) return 'Evaluating…';
  if (score.mate != null) {
    const who = score.mate > 0 ? 'White' : 'Black';
    return `${who} has forced mate in ${Math.abs(score.mate)}`;
  }
  const cp = score.cp || 0;
  const abs = Math.abs(cp);
  if (abs < 45) return 'Dead equal — balanced battle';
  const who = cp > 0 ? 'White' : 'Black';
  if (abs < 120) return `${who} has a slight edge (${formatScore(score)})`;
  if (abs < 260) return `${who} is clearly better (${formatScore(score)})`;
  return `${who} has a winning advantage (${formatScore(score)})`;
}

async function render(root, params, query) {
  let startFen = START_FEN;
  if (query.fen) {
    const f = String(query.fen).trim();
    const problem = fenProblem(f);
    if (!problem) startFen = new Chess(f).fen();
    else toast(`Can't analyse that position (${problem}) — showing the start position`, { kind: 'bad' });
  }
  let moves = []; // [{san, uci, from, to, color, fen, kind?, verdict?}]
  const loadMoves = (list) => {
    moves = [];
    const c = new Chess(startFen);
    for (const san of list) {
      let mv = null;
      try { mv = c.move(san); } catch { mv = null; }
      if (!mv) { toast(`Stopped at illegal move ${san}`, { kind: 'bad' }); break; }
      moves.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, color: mv.color, fen: c.fen() });
    }
  };
  loadMoves(String(query.moves || '').split(/\s+/).filter(Boolean));
  let cur = query.ply != null && query.ply !== '' ? Math.max(0, Math.min(moves.length, Number(query.ply) || 0)) : moves.length;
  let tab = 'coach'; // 'coach' | 'engine' | 'explorer'
  let destroyed = false;
  let lines = [];
  let depth = 0;
  let searchToken = 0;
  let coachData = null;
  let coachPill = null;
  let unsubVoice = null;
  let coachText = '';
  let lastSearchSnap = new Map(); // fen -> { lines, depth }
  const engine = Engine.shared();
  const fenAt = (i) => (i === 0 ? startFen : moves[i - 1].fen);

  // ---- DOM
  const screenEl = h('div', { class: 'screen an-screen' });
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/') }, icon('back')),
    h('div', { class: 'screen-header-title', style: { marginRight: 0 } }, 'Analysis Lab'),
    h('div', { class: 'screen-header-right' },
      h('button', { class: 'screen-header-btn', 'aria-label': 'Load position or tools', onclick: () => openMenu() }, icon('settings'))));

  const bar = evalBar();
  const boardEl = h('div', { class: 'play-board' });
  const boardRow = h('div', { class: 'play-board-row' }, bar.el, boardEl);
  const demoBarEl = h('div', { class: 'play-demo-bar', hidden: true });
  const moveList = h('div', { class: 'move-list play-moves' });
  const verdictEl = h('div', { class: 'an-verdict', hidden: true });
  const panel = h('div', { class: 'an-panel' });
  const tabs = h('div', { class: 'an-tabs' }, segmented([
    { value: 'coach', label: 'Coach' },
    { value: 'engine', label: 'Lines' },
    { value: 'explorer', label: 'Masters' },
  ], tab, (v) => { tab = v; renderPanel(); }));

  const mk = (ic, label, fn) => h('button', { class: 'play-bar-btn', onclick: fn }, icon(ic), h('span', label));
  const btnFlip = mk('flip', 'Flip', () => { board.flip(); bar.orient(board.orientation); });
  const btnPrev = mk('prev', 'Back', () => go(cur - 1));
  const btnNext = mk('next', 'Forward', () => go(cur + 1));
  const btnPlay = mk('coach', 'Play Coach', () => {
    const fen = fenAt(cur);
    navigate(buildPath('/play', { coach: 1, fen, color: board.orientation }));
  });
  const btnLoad = mk('book', 'Load', () => openQuickLoad());
  const barEl = h('div', { class: 'play-bar' }, btnFlip, btnPrev, btnNext, btnPlay, btnLoad);

  screenEl.append(
    header,
    demoBarEl,
    h('div', { class: 'play-main' }, boardRow, moveList),
    verdictEl,
    tabs,
    panel,
    barEl,
  );
  root.append(screenEl);

  const board = new Board(boardEl, {
    fen: fenAt(cur), orientation: query.orient === 'black' ? 'black' : 'white', interactive: 'both', ...boardSettings(),
    onMove: (m) => onMove(m),
  });
  if (cur > 0) board.setLastMove(moves[cur - 1].from, moves[cur - 1].to);
  bar.orient(board.orientation);
  requestAnimationFrame(() => board.resize());

  const demo = createCoachLinePlayer({
    board,
    screenEl,
    barEl: demoBarEl,
    backLabel: 'Back to board',
    getRestoreState: () => {
      const m = cur > 0 ? moves[cur - 1] : null;
      return {
        fen: fenAt(cur),
        lastMove: m ? [m.from, m.to] : null,
        interactive: 'both',
      };
    },
    onStop: () => {
      syncBestArrows();
      requestAnimationFrame(() => board.resize());
    },
  });

  function syncBestArrows() {
    if (demo.active || destroyed) return;
    if (!engineOn || !lines.length) { board.setArrows([]); return; }
    const arrows = [];
    if (lines[0]?.pv?.[0]) arrows.push({ ...splitUci(lines[0].pv[0]), color: 'g', opacity: 0.8 });
    if (lines[1]?.pv?.[0]) arrows.push({ ...splitUci(lines[1].pv[0]), color: 'b', opacity: 0.45 });
    board.setArrows(arrows);
  }

  function renderVerdict() {
    const m = cur > 0 ? moves[cur - 1] : null;
    if (!m?.verdict) {
      verdictEl.hidden = true;
      verdictEl.replaceChildren();
      return;
    }
    const v = m.verdict;
    const isBad = ['inaccuracy', 'mistake', 'miss', 'blunder'].includes(v.kind);
    verdictEl.hidden = false;
    verdictEl.className = `an-verdict${isBad ? ' bad' : ' good'}`;
    const actBtns = [];
    if (isBad && v.bestPv?.length) {
      actBtns.push(h('button', {
        class: 'play-demo-ctl',
        type: 'button',
        onclick: () => demo.play({
          startFen: v.fenBefore,
          ucis: v.bestPv,
          title: `Better: ${v.bestSan || ''}`.trim(),
          tone: 'good',
          maxPlies: 4,
        }),
      }, icon('play', 12), 'Show better'));
    }
    if (isBad && v.replyPv?.length && v.fenAfter) {
      actBtns.push(h('button', {
        class: 'play-demo-ctl',
        type: 'button',
        onclick: () => demo.play({
          startFen: v.fenAfter,
          ucis: v.replyPv,
          title: `Why ${m.san} slips`,
          tone: 'bad',
          lastMove: v.from && v.to ? [v.from, v.to] : null,
          maxPlies: 4,
        }),
      }, icon('flag', 12), 'Show why'));
    }
    setKids(verdictEl,
      h('div', { class: 'an-verdict-main' },
        badge(v.kind),
        h('span', { class: 'an-verdict-san' }, m.san),
        h('span', { class: 'an-verdict-txt' }, v.short || v.text)),
      actBtns.length ? h('div', { class: 'an-verdict-actions' }, actBtns) : null);
  }

  function computeVerdictForCurrentMove() {
    if (cur <= 0) return;
    const m = moves[cur - 1];
    const fenBefore = fenAt(cur - 1);
    const snapBefore = lastSearchSnap.get(fenBefore);
    const bl = snapBefore?.lines?.[0];
    if (!bl?.pv?.[0]) return;
    const term = terminalScore(m.fen);
    const evalAfter = term || lines[0]?.score;
    if (!evalAfter) return;
    const best = { uci: bl.pv[0], san: pvSans(fenBefore, [bl.pv[0]])[0]?.san || bl.pv[0], pv: bl.pv, score: bl.score };
    const secondBest = snapBefore.lines[1]?.score || null;
    const kind = classify({
      played: m.uci, best: best.uci, evalBefore: bl.score, evalAfter, secondBestEval: secondBest, fenBefore, isBook: false,
    });
    const replyPv = (lines[0]?.pv || []).slice(0, 5);
    const expl = explainMove({
      fenBefore, uci: m.uci, kind, best, evalBefore: bl.score, evalAfter, color: m.color,
      replyPv, secondBest, prev: cur > 1 ? new Chess(fenAt(cur - 2)).move(moves[cur - 2].san) : null,
    });
    m.kind = kind;
    m.verdict = {
      kind,
      fenBefore,
      fenAfter: m.fen,
      from: m.from,
      to: m.to,
      bestSan: best.san,
      bestPv: best.pv.slice(0, 5),
      replyPv,
      text: expl.text,
      short: expl.text,
    };
    board.setBadge(m.to, kind);
    renderMoveList(moveList, moves, { startFen, current: cur, onSelect: (i) => go(i), showKinds: true });
    renderVerdict();
  }

  // ---- moves
  function onMove({ from, to, promotion }) {
    demo.stop({ restore: false });
    const fen = fenAt(cur);
    const c = new Chess(fen);
    let mv = null;
    try { mv = c.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    const uci = mv.from + mv.to + (mv.promotion || '');
    if (moves[cur] && moves[cur].uci === uci) {
      cur++;
    } else {
      moves = moves.slice(0, cur);
      moves.push({ san: mv.san, uci, from: mv.from, to: mv.to, color: mv.color, fen: c.fen() });
      cur = moves.length;
    }
    sound.play(soundForMove(mv, c.inCheck()));
    setTimeout(() => afterPosition(), 0);
    return true;
  }

  function playUcis(ucis) {
    demo.stop({ restore: false });
    for (const uci of ucis) {
      const fen = fenAt(cur);
      const c = new Chess(fen);
      let mv = null;
      try { mv = c.move(splitUci(uci)); } catch { mv = null; }
      if (!mv) break;
      if (moves[cur] && moves[cur].uci === uci) cur++;
      else {
        moves = moves.slice(0, cur);
        moves.push({ san: mv.san, uci, from: mv.from, to: mv.to, color: mv.color, fen: c.fen() });
        cur = moves.length;
      }
    }
    const last = moves[cur - 1];
    board.setPosition(fenAt(cur), { animate: true, lastMove: last ? [last.from, last.to] : null });
    sound.play('move');
    afterPosition();
  }

  function go(i) {
    if (i < 0 || i > moves.length || i === cur) return;
    demo.stop({ restore: false });
    const prev = cur;
    const forwardOne = i === prev + 1;
    cur = i;
    const m = moves[cur - 1];
    if (forwardOne && m) {
      if (board.fen !== fenAt(cur - 1)) {
        board.setPosition(fenAt(cur - 1), { animate: false, lastMove: cur > 1 ? [moves[cur - 2].from, moves[cur - 2].to] : null });
      }
      const mv = board.playMove(splitUci(m.uci), { animate: true });
      if (mv) sound.play(soundForMove(mv, board.game.inCheck()));
    } else {
      board.setPosition(fenAt(cur), { animate: Math.abs(i - prev) <= 2, lastMove: m ? [m.from, m.to] : null });
    }
    afterPosition();
  }

  function afterPosition() {
    if (destroyed) return;
    lines = [];
    depth = 0;
    board.clearAnnotations();
    const m = cur > 0 ? moves[cur - 1] : null;
    if (m?.kind) board.setBadge(m.to, m.kind);
    renderMoveList(moveList, moves, { startFen, current: cur, onSelect: (i) => go(i), showKinds: true });
    renderVerdict();
    btnPrev.disabled = cur <= 0;
    btnNext.disabled = cur >= moves.length;
    voice.stop();
    startSearch();
    renderPanel();
  }

  // ---- engine
  function startSearch() {
    const token = ++searchToken;
    const fen = fenAt(cur);
    const term = terminalScore(fen);
    if (term) {
      engine.stop();
      bar.set(term);
      lines = [];
      depth = 0;
      computeVerdictForCurrentMove();
      renderPanel();
      return;
    }
    if (!engineOn) { engine.stop(); return; }
    const byIdx = new Map();
    let raf = 0;
    let verdictDone = false;
    const flush = (final = false) => {
      raf = 0;
      if (token !== searchToken || destroyed) return;
      lines = [...byIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
      if (lines[0]) {
        bar.set(lines[0].score);
        lastSearchSnap.set(fen, { lines: lines.slice(0, 3), depth });
      }
      if ((final || depth >= 10) && !verdictDone && lines.length) {
        verdictDone = true;
        computeVerdictForCurrentMove();
      }
      if (tab === 'engine') renderEngine();
      else if (tab === 'coach' && (final || depth === 8 || depth === 12)) renderCoachTab();
      syncBestArrows();
    };
    engine.analyse(fen, {
      depth: maxDepth(), multipv: 3,
      onInfo: (info) => {
        if (token !== searchToken || !info.pv?.length) return;
        byIdx.set(info.multipv, info);
        depth = Math.max(depth, info.depth);
        if (!raf) raf = requestAnimationFrame(() => flush(false));
      },
    }).then(() => {
      if (token === searchToken) flush(true);
    }).catch(() => {});
  }

  // ---- panel
  function renderPanel() {
    if (tab === 'coach') renderCoachTab();
    else if (tab === 'engine') renderEngine();
    else renderExplorer();
  }

  function buildQuickStartCards() {
    const games = store.get('games') || [];
    const lastGame = games.find((g) => (g.moves?.length || 0) >= 4);
    const mistakes = Object.values(store.get('coach.mistakes') || {}).filter((m) => m?.fenBefore);
    const recentMistake = mistakes.sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0))[0];
    const items = [];
    if (lastGame) {
      const targetPly = lastGame.review?.keyMoments?.[0] || Math.min(lastGame.moves.length, 10);
      items.push(h('button', {
        class: 'card an-quick-card',
        onclick: () => {
          reset(lastGame.startFen || START_FEN, lastGame.moves || [], targetPly, lastGame.color === 'black' ? 'black' : 'white');
        },
      },
      h('span', { class: 'wk-cat-icon priority' }, icon('history', 17)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, `Your last game vs ${lastGame.opp?.name || 'Opponent'}`),
        h('div', { class: 'list-item-sub' }, `Jump to move ${Math.ceil(targetPly / 2)} and test "what-if" lines`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16))));
    }
    if (recentMistake) {
      items.push(h('button', {
        class: 'card an-quick-card',
        onclick: () => {
          reset(recentMistake.fenBefore, [], 0, recentMistake.color === 'b' ? 'black' : 'white');
          toast(`Loaded move ${recentMistake.moveNum} vs ${recentMistake.oppName} — test alternatives!`, { kind: 'info' });
        },
      },
      h('span', { class: 'wk-cat-icon priority' }, icon('target', 17)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, `Test your slip: ${recentMistake.playedSan} vs ${recentMistake.oppName}`),
        h('div', { class: 'list-item-sub' }, `Try your own ideas and see how Coach Elias grades them`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16))));
    }
    const presetChips = h('div', { class: 'an-preset-chips' }, STUDY_PRESETS.map((p) => h('button', {
      class: 'chip',
      onclick: () => {
        reset(p.fen, p.moves, p.moves.length, p.orient);
        toast(`${p.title} — ${p.desc}`, { kind: 'info', ms: 3200 });
      },
    }, `${p.title}`)));
    return h('div', { class: 'an-quickstart' },
      h('div', { class: 'home-card-kicker' }, 'Jump into a real position'),
      ...items,
      presetChips);
  }

  async function renderCoachTab() {
    if (tab !== 'coach' || destroyed) return;
    if (!coachData) coachData = (await getJSON('/data/bots.json'))?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };
    if (destroyed || tab !== 'coach') return;

    const fen = fenAt(cur);
    const d = describePosition(fen, lines[0]?.score, { best: lines[0]?.pv?.length ? { uci: lines[0].pv[0], pv: lines[0].pv } : null });
    const t = threatsOf(fen);
    const side = fen.split(' ')[1] === 'w' ? 'White' : 'Black';
    const topLine = lines[0];
    const topSan = topLine?.pv?.[0] ? pvSans(fen, [topLine.pv[0]])[0]?.san : null;
    const altLine = lines[1];
    const altSan = altLine?.pv?.[0] ? pvSans(fen, [altLine.pv[0]])[0]?.san : null;
    const evalSummary = lines[0] ? humanAdvantage(lines[0].score) : 'Scanning the position…';

    const m = cur > 0 ? moves[cur - 1] : null;
    const moveNote = m?.verdict?.text
      ? `${m.san}: ${m.verdict.text} `
      : '';
    const candidateNote = altSan ? ` ${altSan} is worth a look too.` : '';
    coachText = `${moveNote}${d.text}${candidateNote}`.trim();

    coachPill?.destroy();
    unsubVoice?.();
    const cAv = avatar(coachData.avatar, 40);
    coachPill = coachVoicePill({ voice, store, getText: () => coachText, label: coachData.name || 'Coach Elias' });
    unsubVoice = voice.subscribe((st) => cAv.classList.toggle('speaking', st.speaking && st.text === coachText));

    const candRow = (topSan || altSan) ? h('div', { class: 'an-cands' },
      topLine?.pv?.length ? h('button', {
        class: 'an-cand best',
        onclick: () => demo.play({ startFen: fen, ucis: topLine.pv, title: `Best: ${topSan}`, tone: 'good', maxPlies: 5 }),
      },
      h('span', { class: 'an-cand-k' }, '#1 Best'),
      h('b', topSan),
      h('span', { class: 'an-cand-sc' }, formatScore(topLine.score)),
      icon('play', 12)) : null,
      altLine?.pv?.length ? h('button', {
        class: 'an-cand',
        onclick: () => demo.play({ startFen: fen, ucis: altLine.pv, title: `Idea: ${altSan}`, tone: 'good', maxPlies: 5 }),
      },
      h('span', { class: 'an-cand-k' }, '#2 Alt'),
      h('b', altSan),
      h('span', { class: 'an-cand-sc' }, formatScore(altLine.score)),
      icon('play', 12)) : null) : null;

    const actionsRow = h('div', { class: 'an-coach-actions' },
      h('button', {
        class: 'btn btn-secondary btn-sm',
        onclick: () => {
          demo.stop({ restore: false });
          board.setArrows(t.arrows || []);
          board.setMarks(t.marks || []);
          toast(t.text, { kind: 'info', ms: 3000 });
        },
      }, icon('flag', 15), 'Show threats'),
      h('button', {
        class: 'btn btn-secondary btn-sm',
        onclick: () => {
          voice.unlock();
          voice.speak(coachText, { inline: true });
        },
      }, icon('volume', 15), 'Ask Elias'),
      h('button', {
        class: 'btn btn-primary btn-sm',
        onclick: () => navigate(buildPath('/play', { coach: 1, fen, color: board.orientation })),
      }, icon('coach', 15), 'Spar this spot'));

    const isFreshStart = startFen === START_FEN && cur === 0 && moves.length === 0;
    setKids(panel,
      h('div', { class: 'an-eval-banner' },
        h('span', { class: 'an-eval-side' }, `${side} to move`),
        h('span', { class: 'an-eval-summary' }, evalSummary)),
      h('div', { class: 'rv-step-bubble an-explain', dataset: { coachInline: '1' } },
        cAv,
        h('div', { class: 'rv-step-text' },
          coachPill.el,
          h('div', null, formatCoachText(coachText)),
          h('div', { class: 'an-threat-line' }, h('b', 'Threat check: '), formatCoachText(t.text)),
          h('div', { class: 'play-bubble-items' }, d.items.map((it) => h('div', { class: 'play-bubble-item' }, h('span', { class: 'muted' }, it.label), h('span', it.value)))))),
      candRow,
      actionsRow,
      isFreshStart ? buildQuickStartCards() : null,
    );
  }

  const engineHead = h('div', { class: 'an-engine-head' });
  const linesEl = h('div', { class: 'an-lines' });
  function renderEngine() {
    if (tab !== 'engine') return;
    if (!panel.contains(linesEl)) {
      setKids(panel, engineHead, linesEl);
    }
    const fen = fenAt(cur);
    const term = terminalScore(fen);
    setKids(engineHead,
      toggle('Stockfish 19', engineOn, (v) => {
        engineOn = v;
        if (!v) { searchToken++; engine.stop(); lines = []; board.setArrows([]); renderEngine(); } else startSearch();
      }),
      h('span', { class: 'an-depth' }, engineOn && !term ? `depth ${depth}/${maxDepth()}` : ''));
    if (term) {
      const c = new Chess(fen);
      setKids(linesEl, h('div', { class: 'an-line' }, c.isCheckmate() ? 'Checkmate.' : c.isStalemate() ? 'Stalemate — draw.' : 'Draw.'));
      return;
    }
    if (!engineOn) { setKids(linesEl, h('div', { class: 'an-line muted' }, 'Engine is off. Move freely to test variations.')); return; }
    if (!lines.length) { setKids(linesEl, h('div', { class: 'an-line muted' }, h('span', { class: 'spinner' }), ' Thinking…')); return; }
    const startNum = Number(fen.split(' ')[5]) || 1;
    const blackToMove = fen.split(' ')[1] === 'b';
    setKids(linesEl, lines.slice(0, 3).map((l, lineIdx) => {
      const mvs = pvSans(fen, l.pv.slice(0, 10));
      const whiteAhead = l.score.mate != null ? l.score.mate > 0 : l.score.cp >= 0;
      const tokens = [];
      mvs.forEach((m, j) => {
        const idx = j + (blackToMove ? 1 : 0);
        const num = startNum + Math.floor(idx / 2);
        if (idx % 2 === 0) tokens.push(h('span', { class: 'num' }, `${num}.`));
        else if (j === 0) tokens.push(h('span', { class: 'num' }, `${num}...`));
        tokens.push(h('button', { onclick: () => playUcis(l.pv.slice(0, j + 1)) }, m.san));
      });
      return h('div', { class: 'an-line' },
        h('button', { class: `an-line-score${whiteAhead ? ' white' : ''}`, onclick: () => playUcis(l.pv.slice(0, 1)) }, formatScore(l.score)),
        h('div', { class: 'an-line-moves' }, tokens),
        l.pv?.length >= 2 ? h('button', {
          class: 'play-demo-ctl',
          type: 'button',
          title: 'Watch this line',
          onclick: () => demo.play({ startFen: fen, ucis: l.pv, title: `Line #${lineIdx + 1}: ${mvs[0]?.san || ''}`, tone: 'good', maxPlies: 5 }),
        }, icon('play', 11)) : null);
    }));
  }

  let explorerToken = 0;
  async function renderExplorer() {
    const token = ++explorerToken;
    const fen = fenAt(cur);
    const sideToMove = fen.split(' ')[1] === 'b' ? 'black' : 'white';
    setKids(panel, h('div', { class: 'an-line muted' }, h('span', { class: 'spinner' }), ' Loading master games…'));
    const [explorer, catalog] = await Promise.all([import('/js/explorer.js'), import('/js/catalog.js')]);
    const sans = moves.slice(0, cur).map((m) => m.san);
    const [exRes, opening] = await Promise.all([
      explorer.lookupWithState(fen),
      startFen === START_FEN && sans.length ? catalog.identify(sans).catch(() => null) : Promise.resolve(null),
    ]);
    if (destroyed || token !== explorerToken || tab !== 'explorer') return;
    const rows = exRes.rows;
    const exMeta = exRes.meta || { games: 81807, maxPly: 20 };
    const head = h('div', { class: 'an-explorer-head' },
      opening ? h('span', { class: 'an-eco' }, opening.eco) : null,
      h('span', { class: 'an-opening' }, opening ? opening.name : startFen === START_FEN && !sans.length ? 'Starting position' : 'Master games'),
      startFen === START_FEN ? h('a', {
        class: 'play-demo-ctl',
        style: { marginLeft: 'auto', textDecoration: 'none' },
        href: `#${buildPath('/openings/explorer', { moves: sans.join(' ') || null })}`,
      }, 'Explorer') : null);
    if (exRes.status === 'unavailable') {
      setKids(panel, head, h('div', { class: 'an-line muted' }, 'Master database unavailable offline — use Coach or Lines tabs for local engine analysis.'));
      return;
    }
    if (!rows || !rows.length) {
      setKids(panel, head, h('div', { class: 'an-line muted' }, `0 master games reach this position (${(exMeta.games || 81807).toLocaleString()}-game pgnmentor DB covers up to ply ${exMeta.maxPly || 20}).`));
      return;
    }
    const summary = explorer.summarizeExplorer(rows, sideToMove);
    const noteEl = h('div', { class: 'an-line muted', style: { fontSize: '12px' } },
      `${summary.total.toLocaleString()} master games here (DB: ${(exMeta.games || 81807).toLocaleString()} pgnmentor CC0)${summary.winRateText ? ` · ${summary.winRateText}` : ''}`);
    setKids(panel, head, noteEl, h('div', { class: 'an-table' }, summary.allRows.slice(0, 12).map((r, i) => {
      const pw = r.denom ? (r.w / r.denom) * 100 : 0;
      const pd = r.denom ? (r.d / r.denom) * 100 : 0;
      const pb = r.denom ? Math.max(0, 100 - pw - pd) : 0;
      return h('button', { class: 'an-row', onclick: () => playUcis([r.uci]) },
        h('span', { class: 'an-row-san' }, r.san, i === 0 ? h('small', { class: 'an-main-dot' }, '★') : null),
        h('span', { class: 'an-row-n' }, `${r.sharePct1}% · ${r.n.toLocaleString()}`),
        h('div', { class: 'op-wdb-col' },
          h('div', { class: 'an-wdb' },
            h('span', { class: 'w', style: { width: `${pw}%` } }, pw >= 15 ? `${r.wPct}%` : ''),
            h('span', { class: 'd', style: { width: `${pd}%` } }, pd >= 15 ? `${r.dPct}%` : ''),
            h('span', { class: 'b', style: { width: `${pb}%` } }, pb >= 15 ? `${r.bPct}%` : '')),
          h('div', { class: 'op-wdb-detail' }, `W ${r.wPct}% · D ${r.dPct}% · B ${r.bPct}%`)));
    })));
  }

  // ---- Quick Load & Tools sheets
  function openQuickLoad() {
    const games = (store.get('games') || []).filter((g) => (g.moves?.length || 0) >= 4).slice(0, 4);
    const mistakes = Object.values(store.get('coach.mistakes') || {}).filter((m) => m?.fenBefore)
      .sort((a, b) => (b.gameDate || 0) - (a.gameDate || 0)).slice(0, 3);
    const body = h('div', { class: 'stack' },
      h('button', { class: 'btn btn-primary btn-block', onclick: () => { sh.close(); openLoad(); } }, icon('book', 18), 'Paste FEN or PGN'),
      games.length ? h('div', { class: 'section-title', style: { marginTop: '4px' } }, 'Your recent games') : null,
      ...games.map((g) => h('button', {
        class: 'list-item',
        onclick: () => {
          sh.close();
          const p = g.review?.keyMoments?.[0] || g.moves.length;
          reset(g.startFen || START_FEN, g.moves, p, g.color === 'black' ? 'black' : 'white');
        },
      },
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, `vs ${g.opp?.name || 'Opponent'} (${g.result || '*'})`),
        h('div', { class: 'list-item-sub' }, `${Math.ceil(g.moves.length / 2)} moves · ${g.reason || g.mode}`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16)))),
      mistakes.length ? h('div', { class: 'section-title', style: { marginTop: '4px' } }, 'Experiment on your mistakes') : null,
      ...mistakes.map((m) => h('button', {
        class: 'list-item',
        onclick: () => {
          sh.close();
          reset(m.fenBefore, [], 0, m.color === 'b' ? 'black' : 'white');
        },
      },
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, `Move ${m.moveNum} vs ${m.oppName} (played ${m.playedSan})`),
        h('div', { class: 'list-item-sub' }, `Try alternative ideas against Coach Elias`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16)))),
      h('div', { class: 'section-title', style: { marginTop: '4px' } }, 'Classic study positions'),
      ...STUDY_PRESETS.map((p) => h('button', {
        class: 'list-item',
        onclick: () => {
          sh.close();
          reset(p.fen, p.moves, p.moves.length, p.orient);
        },
      },
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, p.title, ' ', h('span', { class: 'pill' }, p.tag)),
        h('div', { class: 'list-item-sub' }, p.desc)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 16)))),
    );
    const sh = sheet({ title: 'Load into Analysis Lab', body });
  }

  function openMenu() {
    const fen = fenAt(cur);
    const sans = moves.map((m) => m.san);
    const s = sheet({
      title: 'Analysis Lab Tools',
      body: h('div', { class: 'an-menu' },
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); openQuickLoad(); } }, icon('book', 20), 'Load game, mistake, or study'),
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); openLoad(); } }, icon('search', 20), 'Paste FEN / PGN'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(fen, 'FEN copied') }, icon('share', 20), 'Copy FEN'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(pgnFor(startFen, sans), 'PGN copied') }, icon('share', 20), 'Copy PGN'),
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); navigate(buildPath('/play', { coach: 1, fen, color: board.orientation })); } }, icon('coach', 20), 'Play from here vs Coach'),
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); reset(START_FEN, []); } }, icon('refresh', 20), 'Reset board'),
      ),
    });
  }

  function openLoad() {
    const ta = h('textarea', { placeholder: 'Paste a FEN or a PGN…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'setup-fen-err' });
    const s = sheet({
      title: 'Paste FEN or PGN',
      body: h('div', { class: 'an-load stack' }, ta, err),
      actions: [
        { label: 'Paste', kind: 'secondary', onClick: async () => { try { ta.value = await navigator.clipboard.readText(); } catch { err.textContent = 'Clipboard not available — paste manually.'; } } },
        {
          label: 'Load', kind: 'primary', onClick: () => {
            const r = parseInput(ta.value);
            if (r.error) { err.textContent = r.error; return; }
            s.close();
            reset(r.startFen, r.moves);
          },
        },
      ],
    });
    setTimeout(() => ta.focus(), 250);
  }

  function reset(fen, list, targetPly = null, orient = null) {
    demo.stop({ restore: false });
    startFen = fen;
    loadMoves(list);
    cur = targetPly != null ? Math.max(0, Math.min(moves.length, targetPly)) : moves.length;
    if (orient) {
      board.setOrientation(orient);
      bar.orient(orient);
    }
    const m = moves[cur - 1];
    board.setPosition(fenAt(cur), { animate: false, lastMove: m ? [m.from, m.to] : null });
    history.replaceState(null, '', `#${buildPath('/analysis', { fen: fen !== START_FEN ? fen : null, moves: list.join(' '), orient: board.orientation })}`);
    afterPosition();
  }

  const onKey = (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); go(cur + 1); }
    else if (e.key === 'Home') { e.preventDefault(); go(0); }
    else if (e.key === 'End') { e.preventDefault(); go(moves.length); }
  };
  window.addEventListener('keydown', onKey);

  afterPosition();

  return () => {
    destroyed = true;
    window.removeEventListener('keydown', onKey);
    demo.destroy();
    coachPill?.destroy();
    unsubVoice?.();
    searchToken++;
    explorerToken++;
    engine.stop();
    voice.stop();
    board.destroy();
  };
}

export const routes = [{ path: '/analysis', tab: 'home', title: 'Analysis Lab', hideTabbar: true, render }];
