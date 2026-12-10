// Analysis board (/analysis?fen=&moves=&orient=&ply=): eval bar, 3 engine lines, explorer, explain, FEN/PGN tools.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, icon, toast, sheet, segmented, toggle, formatCoachText, coachVoicePill } from '/js/ui.js';
import { store } from '/js/store.js';
import { Engine, formatScore, fenProblem } from '/js/engine.js';
import { describePosition, threats as threatsOf } from '/js/explain.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { back, navigate, buildPath } from '/js/router.js';
import { getJSON } from '/js/screens/home.js';
import { evalBar, renderMoveList, boardSettings, copyText, setKids, splitUci, terminalScore, budget } from '/js/screens/game.js';

const maxDepth = () => budget('analysis').depth;
let engineOn = true; // remembered for the session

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

async function render(root, params, query) {
  // ---- state
  let startFen = START_FEN;
  if (query.fen) {
    const f = String(query.fen).trim();
    const problem = fenProblem(f);
    if (!problem) startFen = new Chess(f).fen();
    else toast(`Can't analyse that position (${problem}) — showing the start position`, { kind: 'bad' });
  }
  let moves = []; // [{san, uci, from, to, fen}]
  const loadMoves = (list) => {
    moves = [];
    const c = new Chess(startFen);
    for (const san of list) {
      let mv = null;
      try { mv = c.move(san); } catch { mv = null; }
      if (!mv) { toast(`Stopped at illegal move ${san}`, { kind: 'bad' }); break; }
      moves.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, fen: c.fen() });
    }
  };
  loadMoves(String(query.moves || '').split(/\s+/).filter(Boolean));
  let cur = query.ply != null && query.ply !== '' ? Math.max(0, Math.min(moves.length, Number(query.ply) || 0)) : moves.length;
  let tab = 'engine';
  let destroyed = false;
  let lines = [];
  let depth = 0;
  let searchToken = 0;
  let explainCache = null;
  let explainPill = null;
  const engine = Engine.shared();
  const fenAt = (i) => (i === 0 ? startFen : moves[i - 1].fen);

  // ---- DOM
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/') }, icon('back')),
    h('div', { class: 'screen-header-title', style: { marginRight: 0 } }, 'Analysis'),
    h('div', { class: 'screen-header-right' },
      h('button', { class: 'screen-header-btn', 'aria-label': 'Menu', onclick: () => openMenu() }, icon('settings'))));
  const bar = evalBar();
  const boardEl = h('div', { class: 'play-board' });
  const boardRow = h('div', { class: 'play-board-row' }, bar.el, boardEl);
  const moveList = h('div', { class: 'move-list play-moves' });
  const panel = h('div', { class: 'an-panel' });
  const tabs = h('div', { class: 'an-tabs' }, segmented([
    { value: 'engine', label: 'Engine' }, { value: 'explorer', label: 'Explorer' }, { value: 'explain', label: 'Explain' },
  ], tab, (v) => { tab = v; renderPanel(); }));
  const mk = (ic, label, fn) => h('button', { class: 'play-bar-btn', onclick: fn }, icon(ic), h('span', label));
  const btnFirst = mk('first', 'Start', () => go(0));
  const btnPrev = mk('prev', 'Back', () => go(cur - 1));
  const btnNext = mk('next', 'Forward', () => go(cur + 1));
  const btnLast = mk('last', 'End', () => go(moves.length));
  const btnFlip = mk('flip', 'Flip', () => { board.flip(); bar.orient(board.orientation); });
  const barEl = h('div', { class: 'play-bar' }, btnFlip, btnFirst, btnPrev, btnNext, btnLast);
  root.append(h('div', { class: 'screen an-screen' }, header,
    h('div', { class: 'play-main' }, boardRow, moveList), tabs, panel, barEl));

  const board = new Board(boardEl, {
    fen: fenAt(cur), orientation: query.orient === 'black' ? 'black' : 'white', interactive: 'both', ...boardSettings(),
    onMove: (m) => onMove(m),
  });
  if (cur > 0) board.setLastMove(moves[cur - 1].from, moves[cur - 1].to);
  bar.orient(board.orientation);
  requestAnimationFrame(() => board.resize());

  // ---- moves
  function onMove({ from, to, promotion }) {
    const fen = fenAt(cur);
    const c = new Chess(fen);
    let mv = null;
    try { mv = c.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;
    const uci = mv.from + mv.to + (mv.promotion || '');
    if (moves[cur] && moves[cur].uci === uci) {
      cur++;
    } else {
      moves = moves.slice(0, cur); // a new variation replaces the tail
      moves.push({ san: mv.san, uci, from: mv.from, to: mv.to, fen: c.fen() });
      cur = moves.length;
    }
    sound.play(soundForMove(mv, c.inCheck()));
    setTimeout(() => afterPosition(), 0);
    return true;
  }

  function playUcis(ucis) {
    for (const uci of ucis) {
      const fen = fenAt(cur);
      const c = new Chess(fen);
      let mv = null;
      try { mv = c.move(splitUci(uci)); } catch { mv = null; }
      if (!mv) break;
      if (moves[cur] && moves[cur].uci === uci) cur++;
      else {
        moves = moves.slice(0, cur);
        moves.push({ san: mv.san, uci, from: mv.from, to: mv.to, fen: c.fen() });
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
    explainCache = null;
    lines = [];
    depth = 0;
    board.setArrows([]);
    board.setMarks([]);
    renderMoveList(moveList, moves, { startFen, current: cur, onSelect: (i) => go(i), showKinds: false });
    btnFirst.disabled = btnPrev.disabled = cur <= 0;
    btnLast.disabled = btnNext.disabled = cur >= moves.length;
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
      return;
    }
    if (!engineOn) { engine.stop(); return; }
    const byIdx = new Map();
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (token !== searchToken || destroyed) return;
      lines = [...byIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, l]) => l);
      if (lines[0]) bar.set(lines[0].score);
      if (tab === 'engine') renderEngine();
      if (lines[0]?.pv[0]) board.setArrows([{ ...splitUci(lines[0].pv[0]), color: 'b', opacity: 0.8 }]);
    };
    engine.analyse(fen, {
      depth: maxDepth(), multipv: 3,
      onInfo: (info) => {
        if (token !== searchToken || !info.pv?.length) return;
        byIdx.set(info.multipv, info);
        depth = Math.max(depth, info.depth);
        if (!raf) raf = requestAnimationFrame(flush);
      },
    }).then(() => {
      if (token === searchToken) flush();
    }).catch(() => {});
  }

  // ---- panel
  function renderPanel() {
    if (tab === 'engine') renderEngine();
    else if (tab === 'explorer') renderExplorer();
    else renderExplain();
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
    if (!engineOn) { setKids(linesEl, h('div', { class: 'an-line muted' }, 'Engine is off.')); return; }
    if (!lines.length) { setKids(linesEl, h('div', { class: 'an-line muted' }, h('span', { class: 'spinner' }), ' Thinking…')); return; }
    const startNum = Number(fen.split(' ')[5]) || 1;
    const blackToMove = fen.split(' ')[1] === 'b';
    setKids(linesEl, lines.slice(0, 3).map((l) => {
      const mvs = pvSans(fen, l.pv.slice(0, 12));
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
        h('div', { class: 'an-line-moves' }, tokens));
    }));
  }

  let explorerToken = 0;
  async function renderExplorer() {
    const token = ++explorerToken;
    const fen = fenAt(cur);
    setKids(panel, h('div', { class: 'an-line muted' }, h('span', { class: 'spinner' }), ' Loading master games…'));
    const [explorer, catalog] = await Promise.all([import('/js/explorer.js'), import('/js/catalog.js')]);
    const sans = moves.slice(0, cur).map((m) => m.san);
    const [rows, opening] = await Promise.all([
      explorer.lookup(fen).catch(() => null),
      startFen === START_FEN && sans.length ? catalog.identify(sans).catch(() => null) : Promise.resolve(null),
    ]);
    if (destroyed || token !== explorerToken || tab !== 'explorer') return;
    const head = h('div', { class: 'an-explorer-head' },
      opening ? h('span', { class: 'an-eco' }, opening.eco) : null,
      h('span', { class: 'an-opening' }, opening ? opening.name : startFen === START_FEN && !sans.length ? 'Starting position' : 'Master games'));
    if (!rows || !rows.length) {
      setKids(panel, head, h('div', { class: 'an-line muted' }, 'No master games reach this position.'));
      return;
    }
    const total = rows.reduce((s, r) => s + r.n, 0);
    setKids(panel, head, h('div', { class: 'an-table' }, rows.slice(0, 12).map((r) => {
      const n = Math.max(1, r.w + r.d + r.b);
      const pw = Math.round((r.w / n) * 100);
      const pd = Math.round((r.d / n) * 100);
      const pb = Math.max(0, 100 - pw - pd);
      return h('button', { class: 'an-row', onclick: () => playUcis([r.uci]) },
        h('span', { class: 'an-row-san' }, r.san),
        h('span', { class: 'an-row-n' }, `${Math.round((r.n / total) * 100)}% · ${r.n >= 1000 ? `${(r.n / 1000).toFixed(1)}k` : r.n}`),
        h('div', { class: 'an-wdb' },
          h('span', { class: 'w', style: { width: `${pw}%` } }, pw >= 14 ? `${pw}%` : ''),
          h('span', { class: 'd', style: { width: `${pd}%` } }, pd >= 14 ? `${pd}%` : ''),
          h('span', { class: 'b', style: { width: `${pb}%` } }, pb >= 14 ? `${pb}%` : '')));
    })));
  }

  async function renderExplain() {
    const fen = fenAt(cur);
    const coach = (await getJSON('/data/bots.json'))?.coach;
    if (destroyed || tab !== 'explain') return;
    if (!explainCache) {
      const d = describePosition(fen, lines[0]?.score);
      const t = threatsOf(fen);
      const side = fen.split(' ')[1] === 'w' ? 'White' : 'Black';
      explainCache = { text: `${d.text} ${side} to move: ${t.text}`, items: d.items, threat: t };
    }
    const e = explainCache;
    explainPill?.destroy();
    explainPill = coachVoicePill({ voice, store, getText: () => e.text, label: coach?.name || 'Coach Elias' });
    setKids(panel,
      h('div', { class: 'rv-step-bubble an-explain', dataset: { coachInline: '1' } },
        h('span', { class: 'avatar', style: { width: '40px', height: '40px', borderRadius: '10px' } }, h('img', { src: coach?.avatar || '/img/coach.svg', alt: '' })),
        h('div', { class: 'rv-step-text' },
          explainPill.el,
          h('div', null, formatCoachText(e.text)),
          h('div', { class: 'play-bubble-items' }, e.items.map((it) => h('div', { class: 'play-bubble-item' }, h('span', { class: 'muted' }, it.label), h('span', it.value)))))),
      h('div', { class: 'rv-step-actions' },
        h('button', { class: 'btn btn-secondary btn-sm', onclick: () => { voice.unlock(); voice.speak(e.text, { inline: true }); } }, icon('volume', 18), 'Read aloud'),
        h('button', { class: 'btn btn-secondary btn-sm', onclick: () => { board.setArrows(e.threat.arrows || []); board.setMarks(e.threat.marks || []); } }, 'Show threats')),
    );
  }

  // ---- menu / load
  function openMenu() {
    const fen = fenAt(cur);
    const sans = moves.map((m) => m.san);
    const s = sheet({
      title: 'Analysis',
      body: h('div', { class: 'an-menu' },
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); openLoad(); } }, icon('book', 20), 'Load FEN / PGN'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(fen, 'FEN copied') }, icon('share', 20), 'Copy FEN'),
        h('button', { class: 'btn btn-secondary', onclick: () => copyText(pgnFor(startFen, sans), 'PGN copied') }, icon('share', 20), 'Copy PGN'),
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); navigate(buildPath('/play', { coach: 1, fen })); } }, icon('coach', 20), 'Play from here vs Coach'),
        h('button', { class: 'btn btn-secondary', onclick: () => { s.close(); reset(START_FEN, []); } }, icon('refresh', 20), 'Reset board'),
      ),
    });
  }

  function openLoad() {
    const ta = h('textarea', { placeholder: 'Paste a FEN or a PGN…', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
    const err = h('div', { class: 'setup-fen-err' });
    const s = sheet({
      title: 'Load position',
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

  function reset(fen, list) {
    startFen = fen;
    loadMoves(list);
    cur = moves.length;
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
    explainPill?.destroy();
    searchToken++;
    explorerToken++;
    engine.stop();
    voice.stop();
    board.destroy();
  };
}

export const routes = [{ path: '/analysis', tab: 'home', title: 'Analysis', hideTabbar: true, render }];
