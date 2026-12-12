// Master games: library (/masters), collection (/masters/:collection), guess-the-move + replay (/masters/:collection/:gameId).
import { h, icon, avatar, badge, segmented, toggle, CLASSIFICATIONS, formatCoachText, coachVoicePill } from '/js/ui.js';
import { Board } from '/js/board.js';
import { Chess } from '/js/vendor/chess.js';
import { Engine, formatScore } from '/js/engine.js';
import { classify, reviewGame } from '/js/analysis.js';
import { explainMove, spokenSan } from '/js/explain.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound } from '/js/sound.js';
import { navigate, frame, back, buildPath } from '/js/router.js';
import { miniBoard } from '/js/mini.js';
import { getJSON } from '/js/screens/home.js';
import { getCoach, boardSettings, moveSound, sleep, speakBounded } from '/js/screens/lesson.js';
import { budget } from '/js/screens/game.js';
import { createPlanMode } from '/js/plan.js';

const masterReviewCache = new Map(); // gameId -> Review (session cache)

// ---------------------------------------------------------------------- helpers ---

/** 'Morphy, Paul ' → 'Paul Morphy' */
export function personName(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'Unknown';
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  return parts.length === 2 ? `${parts[1]} ${parts[0]}` : s;
}
const surname = (raw) => String(raw || '').split(',')[0].trim() || personName(raw);
const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

async function loadCollections() {
  const [index, legends] = await Promise.all([getJSON('/data/masters/index.json'), getJSON('/data/legends/index.json')]);
  const byId = Object.fromEntries((legends || []).map((l) => [l.id, l]));
  return (index || []).map((c) => ({ ...c, legend: byId[c.id] || null }));
}
async function loadCollection(id) {
  const cols = await loadCollections();
  const col = cols.find((c) => c.id === id);
  if (!col) return { col: null, games: [] };
  const games = (await getJSON(`/data/masters/${col.file || id + '.json'}`)) || [];
  return { col, games };
}

function parseGame(g) {
  const sans = String(g.moves || '').trim().split(/\s+/).filter(Boolean);
  const c = new Chess();
  const fens = [c.fen()];
  const moves = [];
  for (const san of sans) {
    let m;
    try { m = c.move(san); } catch { m = null; }
    if (!m) break;
    moves.push(m);
    fens.push(c.fen());
  }
  return { moves, fens };
}

function studied(gameId) { return (store.get('masters') || {})[gameId] || null; }
const pctOf = (r) => (r && r.total ? Math.round((r.score / r.total) * 100) : null);

function showTabbar(on) {
  const tb = document.getElementById('tabbar');
  if (tb) tb.hidden = !on;
}

function gameTitle(g) { return `${surname(g.white)} vs ${surname(g.black)}`; }
function resultLabel(r) { return r === '1/2-1/2' ? '½–½' : r === '1-0' ? '1–0' : r === '0-1' ? '0–1' : '*'; }

/** Score helpers: white-POV {cp}|{mate} → centipawns for `color`. */
function cpFor(score, color) {
  if (!score) return 0;
  const w = score.mate != null ? (score.mate === 0 ? 0 : (score.mate > 0 ? 1 : -1) * (10000 - Math.abs(score.mate) * 10)) : score.cp;
  return color === 'w' ? w : -w;
}
function terminalScore(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { cp: c.turn() === 'w' ? -10000 : 10000 };
  if (c.isDraw() || c.isStalemate()) return { cp: 0 };
  return null;
}
async function evalAfter(fen, depth) {
  const t = terminalScore(fen);
  if (t) return t;
  const r = await Engine.shared().analyse(fen, { depth });
  return r.lines[0]?.score || { cp: 0 };
}
const uciOf = (m) => m.from + m.to + (m.promotion || '');

// ---------------------------------------------------------------------- /masters ---

async function renderLibrary(root) {
  const f = frame(root, { title: 'Master Games', back: '/coach', bodyClass: 'masters-home' });
  const cols = await loadCollections();
  const prog = store.get('masters') || {};
  const doneIn = (col) => Object.entries(prog).filter(([k, v]) => v?.col === col.id || k.startsWith(col.id + '-')).length;
  const famous = cols.filter((c) => !c.legend);
  const legends = cols.filter((c) => c.legend);
  const studiedAll = Object.values(prog);
  const avg = studiedAll.length ? Math.round(studiedAll.reduce((s, r) => s + (r.total ? r.score / r.total : 0), 0) / studiedAll.length * 100) : null;

  f.body.append(h('div', { class: 'card masters-intro' },
    h('div', { class: 'masters-intro-icon' }, icon('trophy', 28)),
    h('div', { style: { flex: 1 } },
      h('div', { class: 'home-card-title' }, 'Guess the move'),
      h('div', { class: 'home-card-sub' }, 'Step into a master\'s shoes: predict each move, and Elias scores your choice against the master and the engine.')),
    h('div', { class: 'masters-intro-stat' }, h('div', { class: 'v' }, String(studiedAll.length)), h('div', { class: 'l' }, avg != null ? `games · ${avg}%` : 'games'))));

  for (const c of famous) {
    const cnt = c.id === 'famous'
      ? Object.entries(prog).filter(([k, v]) => v?.col === 'famous' || (!v?.col && !legends.some((l) => k.startsWith(l.id + '-')))).length
      : doneIn(c);
    f.body.append(h('a', { class: 'card masters-featured', href: `#/masters/${c.id}` },
      h('div', { class: 'masters-featured-main' },
        h('div', { class: 'home-card-kicker' }, 'Collection'),
        h('div', { class: 'home-card-title' }, c.name),
        h('div', { class: 'home-card-sub' }, c.description || ''),
        h('div', { class: 'masters-count' }, `${c.count} games · ${cnt} studied`)),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))));
  }
  if (legends.length) {
    f.body.append(h('div', { class: 'section-title' }, 'Legends'),
      h('div', { class: 'list' }, legends.map((c) => h('a', { class: 'list-item masters-legend', href: `#/masters/${c.id}` },
        h('span', { class: 'masters-mono' }, initials(c.legend.name || c.name)),
        h('div', { class: 'masters-legend-main' },
          h('div', { class: 'list-item-title' }, c.legend.name || c.name, h('span', { class: 'masters-years' }, c.legend.years || '')),
          h('div', { class: 'masters-legend-style' }, c.legend.style || c.description || ''),
          h('div', { class: 'list-item-sub' }, `${c.count} games${doneIn(c) ? ` · ${doneIn(c)} studied` : ''}`)),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18))))));
  }
}

// ---------------------------------------------------------- /masters/:collection ---

async function renderCollection(root, { collection }) {
  const f = frame(root, { title: 'Master Games', back: '/masters', bodyClass: 'masters-collection' });
  const { col, games } = await loadCollection(collection);
  if (!col) {
    f.body.append(h('div', { class: 'empty-state' }, h('h2', 'Collection not found'), h('button', { class: 'btn btn-primary', onclick: () => navigate('/masters') }, 'All collections')));
    return;
  }
  f.title(col.legend?.name || col.name);
  if (col.legend) {
    const bio = h('p', { class: 'masters-bio clamp' }, col.legend.bio || '');
    const more = h('button', { class: 'masters-more', onclick: () => { bio.classList.toggle('clamp'); more.textContent = bio.classList.contains('clamp') ? 'More' : 'Less'; } }, 'More');
    f.body.append(h('div', { class: 'card masters-hero' },
      h('div', { class: 'row' }, h('span', { class: 'masters-mono big' }, initials(col.legend.name)),
        h('div', null, h('div', { class: 'home-card-title' }, col.legend.name), h('div', { class: 'muted' }, `${col.legend.years || ''}${col.legend.games ? ` · ${col.legend.games} games in the opening book` : ''}`))),
      col.legend.style ? h('div', { class: 'masters-style' }, col.legend.style) : null,
      bio, more));
  } else if (col.description) {
    f.body.append(h('div', { class: 'card' }, h('div', { class: 'home-card-sub' }, col.description)));
  }
  const input = h('input', { class: 'text-input masters-search', type: 'search', placeholder: 'Search opponent, opening, event, year', autocomplete: 'off' });
  const filterSeg = h('div');
  let filter = 'all';
  const listEl = h('div', { class: 'list' });
  const moreBtn = h('button', { class: 'btn btn-secondary btn-block masters-showmore' }, 'Show more');
  const countEl = h('div', { class: 'muted masters-results' });
  const randomBtn = h('button', { class: 'btn btn-secondary', onclick: () => {
    const pool = games.filter((g) => !studied(g.id));
    const g = (pool.length ? pool : games)[Math.floor(Math.random() * (pool.length || games.length))];
    if (g) navigate(`/masters/${col.id}/${g.id}`);
  } }, icon('refresh', 18), 'Random');
  filterSeg.append(segmented([{ value: 'all', label: 'All' }, { value: 'new', label: 'New' }, { value: 'done', label: 'Studied' }], filter, (v) => { filter = v; shown = 40; draw(); }));
  f.body.append(h('div', { class: 'masters-tools' }, input, randomBtn), filterSeg, countEl, listEl, moreBtn);
  let shown = 40;
  let searchDeb = 0;
  input.addEventListener('input', () => { clearTimeout(searchDeb); searchDeb = setTimeout(() => { shown = 40; draw(); }, 120); });
  moreBtn.addEventListener('click', () => { shown += 60; draw(); });

  function draw() {
    const q = input.value.trim().toLowerCase();
    const rows = games.filter((g) => {
      const s = studied(g.id);
      if (filter === 'new' && s) return false;
      if (filter === 'done' && !s) return false;
      if (!q) return true;
      return [g.white, g.black, g.event, g.site, g.opening, g.eco, String(g.year || '')].some((x) => String(x || '').toLowerCase().includes(q));
    });
    countEl.textContent = `${rows.length} game${rows.length === 1 ? '' : 's'}`;
    listEl.replaceChildren(...rows.slice(0, shown).map((g) => {
      const s = studied(g.id);
      const plies = String(g.moves || '').trim().split(/\s+/).length;
      return h('a', { class: 'list-item masters-game', href: `#/masters/${col.id}/${g.id}` },
        h('span', { class: `masters-result r-${g.result === '1-0' ? 'w' : g.result === '0-1' ? 'b' : 'd'}` }, resultLabel(g.result)),
        h('div', { class: 'masters-game-main' },
          h('div', { class: 'list-item-title' }, gameTitle(g)),
          h('div', { class: 'list-item-sub' }, [g.event, g.year].filter(Boolean).join(' · ')),
          h('div', { class: 'masters-game-opening' }, [g.eco, g.opening].filter(Boolean).join(' '), ` · ${Math.ceil(plies / 2)} moves`)),
        s ? h('span', { class: 'masters-score' }, `${pctOf(s)}%`) : h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
    }));
    if (!rows.length) listEl.append(h('div', { class: 'list-item muted' }, 'No games match.'));
    moreBtn.hidden = rows.length <= shown;
  }
    draw();
  return () => clearTimeout(searchDeb);
}

// ------------------------------------------------- /masters/:collection/:gameId ---

async function renderGame(root, { collection, gameId }, query) {
  const [{ col, games }, coach] = await Promise.all([loadCollection(collection), getCoach()]);
  const game = games.find((g) => g.id === gameId);
  const backTo = `/masters/${collection}`;
  if (!game) {
    const f = frame(root, { title: 'Master game', back: backTo });
    f.body.append(h('div', { class: 'empty-state' }, h('h2', 'Game not found'), h('button', { class: 'btn btn-primary', onclick: () => navigate(backTo) }, 'Back')));
    return;
  }
  const { moves, fens } = parseGame(game);
  const winner = game.result === '0-1' ? 'b' : 'w';
  let cleanupMode = null;

  const setup = () => {
    cleanupMode?.(); cleanupMode = null;
    root.replaceChildren();
    showTabbar(true);
    const f = frame(root, { title: gameTitle(game), back: backTo, bodyClass: 'masters-setup' });
    let side = query.side === 'b' || query.side === 'w' ? query.side : winner;
    let skipOpening = true;
    const prev = studied(game.id);
    const nameOf = (c) => personName(c === 'w' ? game.white : game.black);
    const elo = (c) => (c === 'w' ? game.whiteElo : game.blackElo);
    const nextGame = games[games.indexOf(game) + 1];
    f.body.append(
      h('div', { class: 'card masters-game-card' },
        miniBoard(fens.at(-1), { orientation: side === 'w' ? 'white' : 'black', size: 120, lastMove: moves.length ? [moves.at(-1).from, moves.at(-1).to] : null }),
        h('div', { class: 'masters-game-card-main' },
          h('div', { class: 'masters-player' }, h('span', { class: 'masters-dot w' }), nameOf('w'), elo('w') ? h('span', { class: 'muted' }, ` ${elo('w')}`) : null),
          h('div', { class: 'masters-player' }, h('span', { class: 'masters-dot b' }), nameOf('b'), elo('b') ? h('span', { class: 'muted' }, ` ${elo('b')}`) : null),
          h('div', { class: 'masters-meta' }, [game.event, game.site !== game.event ? game.site : null, game.year].filter(Boolean).join(' · ')),
          h('div', { class: 'masters-meta' }, [game.eco, game.opening].filter(Boolean).join(' ')),
          h('div', { class: 'masters-meta' }, `${resultLabel(game.result)} · ${Math.ceil(moves.length / 2)} moves`))),
      prev ? h('div', { class: 'card masters-prev' }, icon('trophy', 18), `Last time: ${prev.score} / ${prev.total} (${pctOf(prev)}%) as ${prev.side === 'b' ? 'Black' : 'White'}`) : null,
      h('div', { class: 'section-title' }, 'Play as'),
      segmented([{ value: 'w', label: `White · ${surname(game.white)}` }, { value: 'b', label: `Black · ${surname(game.black)}` }], side, (v) => { side = v; }),
      h('div', { class: 'card masters-opts' }, toggle('Skip the opening (start at move 6)', skipOpening, (v) => { skipOpening = v; })),
      h('div', { class: 'masters-setup-actions' },
        h('button', { class: 'btn btn-primary btn-block', onclick: () => startGuess(side, skipOpening) }, 'Guess the move'),
        h('button', { class: 'btn btn-secondary btn-block', onclick: () => startReplay(side) }, icon('play', 18), 'Replay with narration'),
        nextGame ? h('button', { class: 'btn btn-ghost btn-block', onclick: () => navigate(`/masters/${collection}/${nextGame.id}`, { replace: true }) }, 'Next game in collection') : null),
    );
  };

  // Shared board-screen scaffold
  function scaffold(title, rightBtns = []) {
    root.replaceChildren();
    showTabbar(false);
    const planBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
    const header = h('header', { class: 'screen-header' },
      h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => setup() }, icon('back')),
      h('div', { class: 'screen-header-title' }, title),
      h('div', { class: 'screen-header-right' }, planBtn, ...rightBtns));
    const top = h('div', { class: 'masters-top' });
    const boardEl = h('div', { class: 'lesson-board' });
    const bubbleText = h('div', { class: 'lesson-bubble-text' });
    let spoken = '';
    const coachAv = avatar(coach.avatar, 40);
    const pill = coachVoicePill({ voice, store, getText: () => spoken, label: coach.name || 'Coach Elias' });
    const unsub = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === spoken));
    const bubble = h('div', { class: 'lesson-bubble' }, pill.el, bubbleText);
    const extra = h('div', { class: 'lesson-extra' });
    const actions = h('div', { class: 'lesson-actions' });
    const screenEl = h('div', { class: 'screen lesson-screen masters-play' });
    const board = new Board(boardEl, { fen: fens[0], interactive: 'none', ...boardSettings() });
    const plan = createPlanMode({
      board,
      screenEl,
      onChange: (on) => { planBtn.classList.toggle('plan-active', on); },
      getState: () => {
        const canPlay = !!(board.onMove && board._interactive && board._interactive !== 'none');
        const commitColor = board._interactive === 'white' ? 'w' : board._interactive === 'black' ? 'b' : null;
        const savedOnMove = board.onMove;
        return {
          fen: board.fen,
          lastMove: board._lastMove ? [...board._lastMove] : null,
          interactive: board._interactive,
          onMove: savedOnMove,
          canCommit: canPlay,
          commitColor,
          onCommit: (mv) => {
            if (savedOnMove) {
              const played = board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
              if (played) savedOnMove(mv);
            }
          },
        };
      },
    });
    planBtn.onclick = () => plan.toggle();
    screenEl.append(header,
      h('div', { class: 'lesson-stage' }, top, plan.barEl, h('div', { class: 'lesson-board-wrap' }, boardEl),
        h('div', { class: 'lesson-panel' }, h('div', { class: 'lesson-coach', dataset: { coachInline: '1' } }, coachAv, bubble), extra, actions)));
    root.append(screenEl);
    const say = (text, { kind = '', speak = true } = {}) => {
      spoken = text || '';
      bubbleText.replaceChildren(formatCoachText(spoken));
      bubble.className = `lesson-bubble${kind ? ' ' + kind : ''}`;
      if (speak && spoken) voice.speak(spoken, { inline: true });
    };
    const origDestroy = board.destroy.bind(board);
    board.destroy = () => { plan.destroy(); pill.destroy(); unsub(); origDestroy(); };
    return { header, top, board, plan, say, extra, actions, replay: () => spoken && voice.speak(spoken, { inline: true }) };
  }

  // ---------------- Guess the move
  function startGuess(side, skipOpening) {
    cleanupMode?.();
    const speakerBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Replay voice' }, icon('volume'));
    const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board' }, icon('flip'));
    const ui = scaffold('Guess the move', [speakerBtn, flipBtn]);
    const { board, say, extra, actions, top } = ui;
    speakerBtn.onclick = ui.replay;
    flipBtn.onclick = () => board.flip();
    board.setOrientation(side === 'w' ? 'white' : 'black');
    const master = surname(side === 'w' ? game.white : game.black);
    const sideColor = side;
    let dead = false;
    let seq = 0;
    let watchSeq = 0;
    let ply = 0;
    let score = 0;
    let total = 0;
    const log = [];
    const preCache = new Map(); // ply -> Promise<{ best, bestScore, masterScore, pv }|null>

    function preanalyse(p) {
      if (p < 0 || p >= moves.length || preCache.has(p)) return preCache.get(p);
      const fenBefore = fens[p];
      const masterUci = uciOf(moves[p]);
      const prom = (async () => {
        try {
          const eng = Engine.shared();
          const res = await eng.analyse(fenBefore, { depth: 11 });
          if (dead) return null;
          const best = res.bestmove;
          const bestScore = res.lines[0]?.score || { cp: 0 };
          const pv = res.lines[0]?.pv || (best ? [best] : []);
          const masterScore = masterUci === best ? bestScore : await evalAfter(fens[p + 1], 10);
          if (dead) return null;
          return { best, bestScore, masterScore, pv };
        } catch {
          preCache.delete(p);
          return null;
        }
      })();
      preCache.set(p, prom);
      return prom;
    }

    async function watchLine(startFen, pv, restoreFen, restoreLast, restoreArrows, restoreBadge) {
      if (!startFen || !pv?.length || dead) return;
      const tk = ++watchSeq;
      board.clearAnnotations();
      board.setPosition(startFen, { animate: true });
      await sleep(420);
      const c = new Chess(startFen);
      for (let i = 0; i < Math.min(4, pv.length); i++) {
        if (dead || tk !== watchSeq) return;
        const u = pv[i];
        const m = { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] };
        let mv = null;
        try { mv = c.move(m); } catch { mv = null; }
        if (!mv) break;
        board.setArrows([{ from: mv.from, to: mv.to, color: i === 0 ? 'g' : 'b' }]);
        board.pulse(mv.from);
        await sleep(380);
        if (dead || tk !== watchSeq) return;
        board.setArrows([]);
        board.playMove(m, { animate: true });
        moveSound(mv, c);
        await sleep(i === Math.min(4, pv.length) - 1 ? 950 : 680);
      }
      if (dead || tk !== watchSeq) return;
      board.setPosition(restoreFen, { animate: true, lastMove: restoreLast });
      if (restoreArrows) board.setArrows(restoreArrows);
      if (restoreBadge) board.setBadge(restoreBadge.sq, restoreBadge.kind);
    }
    const scoreEl = h('div', { class: 'masters-scorebox' });
    const progEl = h('div', { class: 'lesson-progress-fill' });
    top.append(h('div', { class: 'masters-scoreline' }, scoreEl, h('div', { class: 'lesson-progress-bar' }, progEl)));
    const updateScore = () => {
      scoreEl.replaceChildren(h('span', { class: 'masters-score-v' }, `${score}`), h('span', { class: 'muted' }, ` / ${total}`),
        h('span', { class: 'masters-score-move' }, ply < moves.length ? `Move ${Math.floor(ply / 2) + 1}` : 'Finished'));
      progEl.style.width = `${Math.round((ply / Math.max(1, moves.length)) * 100)}%`;
    };
    const startPly = skipOpening ? Math.min(10, Math.max(0, moves.length - 2)) : 0;
    board.setPosition(fens[startPly], { animate: false, lastMove: startPly ? [moves[startPly - 1].from, moves[startPly - 1].to] : null });
    ply = startPly;
    updateScore();
    say(`You are ${personName(side === 'w' ? game.white : game.black)}. Guess each of ${master}'s moves — 5 points for the master's move, 4 for one the engine rates just as highly, 2 for a good move.`);

    async function advance() {
      const my = ++seq;
      watchSeq++;
      board.setInteractive('none');
      board.clearAnnotations();
      actions.replaceChildren();
      extra.replaceChildren();
      while (ply < moves.length && fens[ply].split(' ')[1] !== sideColor) {
        await sleep(650);
        if (dead || my !== seq) return;
        const m = moves[ply];
        board.playMove({ from: m.from, to: m.to, promotion: m.promotion });
        moveSound(m, new Chess(fens[ply + 1]));
        ply++;
        updateScore();
      }
      if (ply >= moves.length) return summary();
      // Pre-analyse this position in the background while the student thinks so feedback is instant.
      preanalyse(ply);
      say(`Your move. What did ${master} play here?`, { speak: log.length < 2 });
      board.setInteractive(sideColor === 'w' ? 'white' : 'black');
      actions.replaceChildren(
        h('button', { class: 'btn btn-secondary', onclick: () => ui.plan.toggle() }, icon('compass', 17), 'Plan'),
        h('button', { class: 'btn btn-ghost', onclick: () => reveal(null) }, 'Reveal (0 pts)'),
        h('button', { class: 'btn btn-ghost', onclick: () => summary() }, 'Finish'));
    }

    board.onMove = (m) => {
      if (dead || ply >= moves.length) return false;
      const c = new Chess(fens[ply]);
      let mv;
      try { mv = c.move(m); } catch { mv = null; }
      if (!mv) return false;
      board.setInteractive('none');
      setTimeout(() => reveal(mv), 20);
      return true;
    };

    async function reveal(guess) {
      const my = ++seq;
      const fenBefore = fens[ply];
      const mm = moves[ply];
      const masterUci = uciOf(mm);
      const exact = guess && uciOf(guess) === masterUci;
      board.setInteractive('none');
      if (guess) moveSound(guess, new Chess(guess.after));
      actions.replaceChildren(h('div', { class: 'masters-checking' }, h('span', { class: 'spinner' }), 'Elias is checking…'));
      let best, bestScore, masterScore, guessScore, pv = [];
      try {
        const pre = await preanalyse(ply);
        if (dead || my !== seq || !pre) return;
        ({ best, bestScore, masterScore, pv } = pre);
        if (guess && !exact) guessScore = uciOf(guess) === best ? bestScore : await evalAfter(guess.after, 10);
        if (dead || my !== seq) return;
      } catch { return; }
      const mover = sideColor;
      const bestCp = cpFor(bestScore, mover);
      let pts = 0;
      let label = 'Revealed';
      if (exact) { pts = 5; label = 'Master move'; }
      else if (guess) {
        const loss = Math.max(0, bestCp - cpFor(guessScore, mover));
        if (loss <= 30) { pts = 4; label = 'Engine-equal'; } else if (loss <= 80) { pts = 2; label = 'Good move'; } else { pts = 0; label = 'Not this time'; }
      }
      score += pts; total += 5;
      const kind = classify({ played: masterUci, best, evalBefore: bestScore, evalAfter: masterScore, secondBestEval: null, fenBefore });
      const expl = explainMove({ fenBefore, uci: masterUci, kind, best: { uci: best, pv }, evalBefore: bestScore, evalAfter: masterScore, color: mover });
      const bestSan = (() => { try { return new Chess(fenBefore).move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] })?.san; } catch { return null; } })();
      log.push({ ply, san: mm.san, guess: guess?.san || null, pts, kind });

      // Board: show the master's move, the guess and the engine's choice.
      board.setPosition(fenBefore, { animate: false, lastMove: ply ? [moves[ply - 1].from, moves[ply - 1].to] : null });
      board.playMove({ from: mm.from, to: mm.to, promotion: mm.promotion });
      const arrows = [{ from: mm.from, to: mm.to, color: 'g' }];
      if (guess && !exact) arrows.push({ from: guess.from, to: guess.to, color: pts > 0 ? 'b' : 'r' });
      if (best && best !== masterUci && (!guess || uciOf(guess) !== best)) arrows.push({ from: best.slice(0, 2), to: best.slice(2, 4), color: 'y', opacity: 0.7 });
      board.setArrows(arrows);
      board.setBadge(mm.to, kind);
      sound.play(pts >= 4 ? 'correct' : pts === 2 ? 'notify' : 'wrong');
      ply++;
      updateScore();

      const opener = exact ? `Spot on — ${master} played ${mm.san}.` : guess ? `${master} played ${mm.san}; you chose ${guess.san}.` : `${master} played ${mm.san}.`;
      const engineLine = best === masterUci ? 'The engine agrees completely.' : bestSan ? `The engine slightly prefers ${bestSan}.` : '';
      say(`${opener} ${expl.text}`.trim(), { kind: pts >= 4 ? 'good' : pts === 0 && guess ? 'bad' : '' });
      extra.replaceChildren(h('div', { class: 'masters-feedback' },
        h('div', { class: `masters-pts p${pts}` }, `+${pts}`),
        h('div', { class: 'masters-fb-main' },
          h('div', { class: 'masters-fb-label' }, label),
          h('div', { class: 'masters-fb-row' }, h('span', { class: 'muted' }, 'Master'), h('b', mm.san), CLASSIFICATIONS[kind] ? h('span', { class: 'masters-kind', style: { color: CLASSIFICATIONS[kind].color } }, `${CLASSIFICATIONS[kind].glyph} ${CLASSIFICATIONS[kind].label}`) : null),
          guess && !exact ? h('div', { class: 'masters-fb-row' }, h('span', { class: 'muted' }, 'You'), h('b', guess.san), h('span', { class: 'muted' }, formatScore(guessScore))) : null,
          h('div', { class: 'masters-fb-row' }, h('span', { class: 'muted' }, 'Engine'), h('b', bestSan || '—'), h('span', { class: 'muted' }, `${formatScore(bestScore)} · ${engineLine}`)))));
      const restoreFen = fens[ply];
      const restoreLast = [mm.from, mm.to];
      const restoreBadge = { sq: mm.to, kind };
      const watchBtn = pv.length >= 2
        ? h('button', { class: 'btn btn-secondary', onclick: () => watchLine(fenBefore, pv, restoreFen, restoreLast, arrows, restoreBadge) }, icon('play', 16), 'Watch line')
        : null;
      actions.replaceChildren(...[
        watchBtn,
        h('button', { class: 'btn btn-primary', onclick: () => advance() }, ply >= moves.length ? 'See summary' : ['Next', icon('chevron', 18)]),
      ].filter(Boolean));
    }

    function summary() {
      seq++;
      watchSeq++;
      board.setInteractive('none');
      const pct = total ? Math.round((score / total) * 100) : 0;
      if (total) {
        const prev = studied(game.id);
        store.set(`masters.${game.id}`, { col: col.id, ms: Date.now(), score, total, side: sideColor, bestPct: Math.max(pct, prev?.bestPct || 0) });
      }
      const level = pct >= 85 ? 'Grandmaster intuition' : pct >= 70 ? 'Master-level understanding' : pct >= 55 ? 'Strong club player' : pct >= 40 ? 'Solid — keep studying' : 'A tough one — replay it and try again';
      const matched = log.filter((x) => x.pts === 5);
      const counts = [5, 4, 2, 0].map((p) => log.filter((x) => x.pts === p).length);
      const text = total ? `You scored ${score} out of ${total} — ${pct} percent. ${level}.` : 'No guesses made in this game.';
      sound.play('end');
      voice.speak(text, { inline: true });
      root.replaceChildren();
      showTabbar(true);
      const f = frame(root, { title: 'Summary', back: backTo, bodyClass: 'masters-summary' });
      const nextGame = games[games.indexOf(game) + 1];
      const sumAv = avatar(coach.avatar, 40);
      const sumPill = coachVoicePill({ voice, store, getText: () => text, label: coach.name || 'Coach Elias' });
      const unsubSum = voice.subscribe((st) => sumAv.classList.toggle('speaking', st.speaking && st.text === text));
      const origCleanup = cleanupMode;
      cleanupMode = () => { sumPill.destroy(); unsubSum(); origCleanup?.(); };
      f.body.append(
        h('div', { class: 'card masters-sum-hero' },
          h('div', { class: 'masters-sum-pct' }, `${pct}%`),
          h('div', { class: 'masters-sum-score' }, `${score} / ${total} points`),
          h('div', { class: 'masters-sum-level' }, level),
          h('div', { class: 'lesson-coach', dataset: { coachInline: '1' } }, sumAv, h('div', { class: 'lesson-bubble' }, sumPill.el, h('div', { class: 'lesson-bubble-text' }, formatCoachText(text))))),
        h('div', { class: 'masters-sum-grid' },
          sumStat(counts[0], 'Master moves', 'p5'), sumStat(counts[1], 'Engine-equal', 'p4'), sumStat(counts[2], 'Good', 'p2'), sumStat(counts[3], 'Missed', 'p0')),
        log.length ? h('div', { class: 'section-title' }, 'Your guesses') : null,
        log.length ? h('div', { class: 'masters-guess-list' }, log.map((x) => h('div', { class: `masters-guess p${x.pts}` },
          h('span', { class: 'n' }, `${Math.floor(x.ply / 2) + 1}${x.ply % 2 ? '…' : '.'}`), h('b', x.san),
          x.guess && x.pts < 5 ? h('span', { class: 'muted' }, `you: ${x.guess}`) : null, h('span', { class: 'pts' }, `+${x.pts}`)))) : null,
        matched.length ? h('p', { class: 'muted' }, `You found ${matched.map((x) => x.san).join(', ')} exactly as ${master} did.`) : null,
        h('div', { class: 'masters-setup-actions' },
          h('button', { class: 'btn btn-primary btn-block', onclick: () => startReplay(sideColor) }, icon('play', 18), 'Replay with narration'),
          h('button', { class: 'btn btn-secondary btn-block', onclick: () => startGuess(sideColor === 'w' ? 'b' : 'w', skipOpening) }, `Try as ${sideColor === 'w' ? 'Black' : 'White'}`),
          nextGame ? h('button', { class: 'btn btn-secondary btn-block', onclick: () => navigate(`/masters/${collection}/${nextGame.id}`, { replace: true }) }, 'Next game') : null,
          h('button', { class: 'btn btn-ghost btn-block', onclick: () => navigate(backTo) }, 'Back to collection')));
    }
    const sumStat = (v, l, cls) => h('div', { class: `masters-sum-stat ${cls}` }, h('div', { class: 'v' }, String(v)), h('div', { class: 'l' }, l));

    cleanupMode = () => { dead = true; seq++; try { Engine.shared().stop(); } catch { /* idle */ } board.destroy(); voice.stop(); };
    advance();
  }

  // ---------------- Replay with narration
  function startReplay(side) {
    cleanupMode?.();
    let narrate = true;
    const speakerBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Narration on/off' }, icon('volume'));
    const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board' }, icon('flip'));
    const ui = scaffold('Replay', [speakerBtn, flipBtn]);
    const { board, say, extra, actions, top } = ui;
    board.setOrientation(side === 'b' ? 'black' : 'white');
    flipBtn.onclick = () => board.flip();
    speakerBtn.onclick = () => { narrate = !narrate; speakerBtn.replaceChildren(icon(narrate ? 'volume' : 'volume-off')); if (!narrate) voice.stop(); else ui.replay(); };
    let dead = false;
    let pos = 0;
    let autoSeq = 0;
    let watchSeq = 0;
    let playing = false;
    let review = masterReviewCache.get(game.id) || null;
    const ctrl = new AbortController();
    const status = h('div', { class: 'masters-review-status' });
    top.append(h('div', { class: 'masters-players' },
      h('span', null, h('span', { class: 'masters-dot w' }), surname(game.white)), h('span', { class: 'muted' }, resultLabel(game.result)),
      h('span', null, surname(game.black), h('span', { class: 'masters-dot b' }))), status);
    const strip = h('div', { class: 'lesson-demo-moves masters-strip' });
    extra.append(strip);

    const keySet = () => new Set(review?.keyMoments || []);
    function renderStrip() {
      const ks = keySet();
      strip.replaceChildren(...moves.map((m, k) => {
        const kind = review?.moves[k]?.kind;
        const num = k % 2 === 0 ? `${k / 2 + 1}. ` : '';
        return h('span', { class: `lesson-demo-san${k + 1 === pos ? ' current' : ''}${ks.has(k + 1) ? ' key' : ''}`, onclick: () => { stop(); go(k + 1); } },
          num, m.san, kind && ['brilliant', 'great', 'mistake', 'blunder', 'miss', 'inaccuracy'].includes(kind) ? h('span', { class: 'masters-glyph', style: { color: CLASSIFICATIONS[kind].color } }, CLASSIFICATIONS[kind].glyph) : null);
      }));
      const cur = strip.querySelector('.current');
      if (cur) strip.scrollLeft = cur.offsetLeft - strip.clientWidth / 2 + cur.clientWidth / 2;
    }

    function narration(p) {
      if (p === 0) return `${personName(game.white)} against ${personName(game.black)}, ${[game.event, game.year].filter(Boolean).join(', ')}.${game.opening ? ` The opening is the ${game.opening}.` : ''}`;
      const m = moves[p - 1];
      const who = surname(m.color === 'w' ? game.white : game.black);
      const r = review?.moves[p - 1];
      const isKey = keySet().has(p);
      let text = `${who} plays ${m.san}.`;
      if (r && (isKey || ['brilliant', 'great', 'blunder', 'mistake'].includes(r.kind))) text = `${who} plays ${m.san}. ${r.explanation?.text || ''}`.trim();
      if (p === moves.length) {
        const c = new Chess(fens[p]);
        text += c.isCheckmate() ? ' Checkmate.' : game.result === '1/2-1/2' ? ' The game ended in a draw.' : ` And ${surname(game.result === '1-0' ? game.white : game.black)} won the game.`;
      }
      return { text, isKey, kind: r?.kind, explanation: r?.explanation };
    }

    function go(p, { speak = narrate, animate = true } = {}) {
      const forward = p === pos + 1;
      pos = Math.max(0, Math.min(moves.length, p));
      if (forward && animate && moves[pos - 1]) {
        const m = moves[pos - 1];
        board.playMove({ from: m.from, to: m.to, promotion: m.promotion });
        moveSound(m, new Chess(fens[pos]));
      } else {
        board.setPosition(fens[pos], { animate: true, lastMove: pos ? [moves[pos - 1].from, moves[pos - 1].to] : null });
      }
      board.clearAnnotations();
      const n = narration(pos);
      let text = typeof n === 'string' ? n : n.text;
      if (pos > 0) {
        const r = review?.moves[pos - 1];
        if (r) {
          board.setBadge(moves[pos - 1].to, r.kind);
          if (n.isKey && r.best?.uci && r.best.uci !== r.uci && ['mistake', 'blunder', 'miss', 'inaccuracy'].includes(r.kind)) {
            board.setArrows([{ from: r.best.uci.slice(0, 2), to: r.best.uci.slice(2, 4), color: 'g' }]);
          }
        }
      }
      say(text, { speak: false, kind: n.isKey ? 'key' : '' });
      renderStrip();
      buttons();
      if (speak && (pos === 0 || n.isKey || !playing)) return speakBounded(text);
      if (speak && playing) return speakBounded(spokenSan(moves[pos - 1].san));
      return Promise.resolve();
    }
    function stop() { autoSeq++; watchSeq++; playing = false; buttons(); }

    async function watchReplayBest(r) {
      if (!r?.best?.pv?.length || dead) return;
      stop();
      voice.stop();
      const tk = ++watchSeq;
      const startFen = r.fenBefore;
      board.clearAnnotations();
      board.setPosition(startFen, { animate: true });
      await sleep(420);
      const c = new Chess(startFen);
      for (let i = 0; i < Math.min(4, r.best.pv.length); i++) {
        if (dead || tk !== watchSeq) return;
        const u = r.best.pv[i];
        const m = { from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] };
        let mv = null;
        try { mv = c.move(m); } catch { mv = null; }
        if (!mv) break;
        board.setArrows([{ from: mv.from, to: mv.to, color: i === 0 ? 'g' : 'b' }]);
        board.pulse(mv.from);
        await sleep(380);
        if (dead || tk !== watchSeq) return;
        board.setArrows([]);
        board.playMove(m, { animate: true });
        moveSound(mv, c);
        await sleep(i === Math.min(4, r.best.pv.length) - 1 ? 950 : 680);
      }
      if (dead || tk !== watchSeq) return;
      go(pos, { speak: false, animate: true });
    }
    async function autoplay() {
      const my = ++autoSeq;
      playing = true;
      buttons();
      if (pos >= moves.length) { go(0, { speak: false }); await sleep(500); }
      while (!dead && my === autoSeq && pos < moves.length) {
        const spoken = go(pos + 1);
        const isKey = keySet().has(pos);
        await Promise.all([sleep(isKey ? 2600 : 1300), spoken]);
      }
      if (my === autoSeq) { playing = false; buttons(); }
    }
    const nextKey = () => { const ks = [...keySet()].filter((k) => k > pos).sort((a, b) => a - b); return ks[0] || null; };
    function buttons() {
      const ib = (name, label, fn, dis = false) => h('button', { class: 'btn btn-secondary lesson-icon-btn', 'aria-label': label, disabled: dis, onclick: fn }, icon(name, 20));
      const nk = nextKey();
      const curRev = pos > 0 ? review?.moves[pos - 1] : null;
      const canWatchBest = !!(curRev && curRev.best?.pv?.length && curRev.best.uci !== curRev.uci && ['mistake', 'blunder', 'miss', 'inaccuracy'].includes(curRev.kind));
      actions.replaceChildren(...[
        h('div', { class: 'lesson-demo-ctrls' },
          ib('first', 'First move', () => { stop(); go(0, { speak: false }); }, pos === 0),
          ib('prev', 'Previous move', () => { stop(); voice.stop(); go(pos - 1, { speak: false }); }, pos === 0),
          ib(playing ? 'pause' : 'play', 'Play or pause', () => { if (playing) { stop(); voice.stop(); } else autoplay(); }),
          ib('next', 'Next move', () => { stop(); go(pos + 1); }, pos >= moves.length),
          ib('last', 'Last move', () => { stop(); go(moves.length, { speak: false }); }, pos >= moves.length)),
        canWatchBest ? h('button', { class: 'btn btn-secondary', onclick: () => watchReplayBest(curRev) }, icon('play', 16), 'Watch best') : null,
        h('button', { class: 'btn btn-primary masters-keybtn', disabled: !nk, onclick: () => { stop(); if (nk) go(nk, { speak: narrate, animate: nk === pos + 1 }); } }, review ? 'Next key moment' : 'Key moments…'),
      ].filter(Boolean));
    }

    go(0, { speak: narrate });
    if (review) {
      status.textContent = `${review.keyMoments.length} key moments · accuracy ${Math.round(review.accuracy.white)}% / ${Math.round(review.accuracy.black)}%`;
      renderStrip();
      buttons();
    } else {
      const rb = budget('review');
      status.textContent = 'Elias is finding the key moments… 0%';
      reviewGame({ moves: moves.map((m) => m.san), depth: Math.min(rb.depth, 11), movetime: rb.movetime, signal: ctrl.signal, onProgress: (i, n) => { if (!dead) status.textContent = `Elias is finding the key moments… ${Math.round((i / n) * 100)}%`; } })
        .then((r) => {
          if (dead) return;
          review = r;
          masterReviewCache.set(game.id, r);
          status.textContent = `${r.keyMoments.length} key moments · accuracy ${Math.round(r.accuracy.white)}% / ${Math.round(r.accuracy.black)}%`;
          renderStrip();
          if (pos > 0) go(pos, { speak: false, animate: false });
          else buttons();
        })
        .catch(() => { if (!dead) status.textContent = ''; });
    }

    cleanupMode = () => { dead = true; autoSeq++; watchSeq++; ctrl.abort(); try { Engine.shared().stop(); } catch { /* idle */ } board.destroy(); voice.stop(); };
  }

  if (query.mode === 'guess') startGuess(query.side === 'b' ? 'b' : query.side === 'w' ? 'w' : winner, query.skip !== '0');
  else if (query.mode === 'replay') startReplay(query.side === 'b' ? 'b' : 'w');
  else setup();
  return () => { cleanupMode?.(); };
}

export const routes = [
  { path: '/masters', tab: 'coach', title: 'Master Games', render: renderLibrary },
  { path: '/masters/:collection', tab: 'coach', title: 'Master Games', render: renderCollection },
  { path: '/masters/:collection/:gameId', tab: 'coach', title: 'Guess the move', render: renderGame },
];
