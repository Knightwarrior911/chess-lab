// Weaknesses & Mistakes Lab (/coach/weaknesses):
// Insight-driven diagnostic hub over the full game archive + puzzle theme history,
// paired with a Coach-guided trainer featuring Show better, Show why, Hints, and Plan Mode.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import {
  h, icon, avatar, badge, toast, progressRing, segmented,
  CLASSIFICATIONS, formatCoachText, coachVoicePill,
} from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, frame, headerButton, back, buildPath } from '/js/router.js';
import { miniBoard } from '/js/mini.js';
import { reviewGame, winPct } from '/js/analysis.js';
import { hints as explainHints, motifs as detectMotifs, hanging as detectHanging } from '/js/explain.js';
import * as db from '/js/puzzledb.js';
import { getJSON } from '/js/screens/home.js';
import {
  boardSettings, engineQueue, evaluateWith, plyOfFen, splitUci, colorCode, budget,
} from '/js/screens/game.js';
import { createPlanMode, createCoachLinePlayer } from '/js/plan.js';

// ------------------------------------------------------------------ categories

export const WEAKNESS_CATEGORIES = [
  {
    id: 'hanging',
    title: 'Blunders & Hanging Pieces',
    short: 'Hanging Pieces',
    icon: 'flag',
    goal: 'Check undefended pieces and captures before committing a move.',
    coachFocus: 'Before you move, scan every piece you leave undefended and every capture your opponent threatens.',
    puzzleThemes: ['hangingPiece', 'trappedPiece', 'capturingDefender', 'enPrise', 'oneMove'],
  },
  {
    id: 'tactics',
    title: 'Tactical Vision',
    short: 'Tactics',
    icon: 'sparkles',
    goal: 'Spot forks, pins, skewers, and discovered attacks before your opponent does.',
    coachFocus: 'Look for forcing moves — checks, captures, and double attacks — for both sides.',
    puzzleThemes: ['fork', 'pin', 'skewer', 'discoveredAttack', 'deflection', 'doubleCheck', 'attraction', 'xRayAttack', 'interference'],
  },
  {
    id: 'misses',
    title: 'Missed Chances & Checkmates',
    short: 'Missed Chances',
    icon: 'target',
    goal: 'Punish opponent mistakes and spot forcing checkmate nets.',
    coachFocus: 'When your opponent makes a loose move, pause and look for a forcing punishment or mating net.',
    puzzleThemes: ['mateIn1', 'mateIn2', 'mateIn3', 'backRankMate', 'smotheredMate', 'kingsideAttack', 'crushing'],
  },
  {
    id: 'opening',
    title: 'Opening Discipline',
    short: 'Openings',
    icon: 'book',
    goal: 'Develop smoothly, fight for the center, and castle early in the first 10 moves.',
    coachFocus: 'In the opening, prioritize piece development, center control, and king safety over early pawn grabs.',
    puzzleThemes: ['opening', 'castling', 'development', 'kingsideAttack'],
  },
  {
    id: 'middlegame',
    title: 'Middlegame Plans & Defense',
    short: 'Middlegame',
    icon: 'compass',
    goal: 'Handle complex middlegame battles, defend threats, and coordinate pieces.',
    coachFocus: 'Ask what your opponent wants next, improve your worst-placed piece, and watch king safety.',
    puzzleThemes: ['middlegame', 'defensiveMove', 'quietMove', 'intermezzo', 'sacrifice', 'exposedKing'],
  },
  {
    id: 'endgame',
    title: 'Endgame Technique',
    short: 'Endgame',
    icon: 'crown',
    goal: 'Activate your king, push passed pawns, and convert advantages cleanly.',
    coachFocus: 'In the endgame, your king is a fighting piece — activate it and calculate pawn races carefully.',
    puzzleThemes: ['endgame', 'pawnEndgame', 'rookEndgame', 'queenEndgame', 'knightEndgame', 'bishopEndgame', 'promotion', 'advancedPawn'],
  },
];

const CAT_BY_ID = Object.fromEntries(WEAKNESS_CATEGORIES.map((c) => [c.id, c]));
const META_THEMES = new Set(['short', 'long', 'veryLong', 'oneMove', 'opening', 'middlegame', 'endgame', 'advantage', 'crushing', 'equality', 'master', 'masterVsMaster', 'superGM', 'mix', 'playerOfTheWeek']);

function nonPawnMaterial(fen) {
  let n = 0;
  for (const ch of fen.split(' ')[0]) {
    const t = ch.toLowerCase();
    if (t === 'n' || t === 'b') n += 3;
    else if (t === 'r') n += 5;
    else if (t === 'q') n += 9;
  }
  return n;
}

function moveNumOf(startFen, ply) {
  const startBlack = startFen.split(' ')[1] === 'b';
  const full = Number(startFen.split(' ')[5]) || 1;
  return full + Math.floor((ply - 1 + (startBlack ? 1 : 0)) / 2);
}

/** Classify a reviewed player mistake into one of the 6 improvement categories. */
export function categorizeMistake(m, startFen = START_FEN) {
  const ply = plyOfFen(m.fenBefore);
  const npm = nonPawnMaterial(m.fenBefore);
  const text = String(m.explanation?.text || '').toLowerCase();
  const bestMotifs = (() => {
    try { return m.best?.pv?.length ? detectMotifs(m.fenBefore, m.best.pv).map((x) => x.motif) : []; } catch { return []; }
  })();
  const replyMotifs = (() => {
    try { return m.replyPv?.length ? detectMotifs(m.fenAfter, m.replyPv).map((x) => x.motif) : []; } catch { return []; }
  })();
  const allMotifs = [...new Set([...bestMotifs, ...replyMotifs])];

  // Check for hanging pieces / dropped material first
  let hung = false;
  try {
    const hList = detectHanging(m.fenAfter, m.color);
    if (hList?.length) hung = true;
  } catch { /* ignore */ }

  if (m.kind === 'miss' || allMotifs.some((t) => /mate/i.test(t)) || /checkmate|missed.*mate|missed.*chance|punish/i.test(text)) {
    return { category: 'misses', tags: allMotifs };
  }
  if (allMotifs.some((t) => ['fork', 'pin', 'skewer', 'discoveredAttack', 'deflection'].includes(t)) || /\b(fork|pin|skewer|discovered|double attack)\b/i.test(text)) {
    return { category: 'tactics', tags: allMotifs };
  }
  if (hung || allMotifs.includes('hangingPiece') || /\b(hangs|hanging|undefended|blunders|loses the|free piece)\b/i.test(text)) {
    return { category: 'hanging', tags: [...new Set(['hangingPiece', ...allMotifs])] };
  }
  if (npm <= 22 || allMotifs.includes('promotion')) {
    return { category: 'endgame', tags: allMotifs };
  }
  if (ply < 18 && startFen === START_FEN) {
    return { category: 'opening', tags: allMotifs };
  }
  return { category: m.kind === 'blunder' ? 'hanging' : 'middlegame', tags: allMotifs };
}

/**
 * Extract the player's key mistakes (blunder / mistake / miss) from a full reviewGame() result
 * and merge them into store `coach.mistakes` without losing existing fix counts.
 */
export function recordMistakesFromReview(game, rv) {
  if (!game?.id || !rv?.moves?.length) return 0;
  const me = colorCode(game.color);
  const startFen = game.startFen || START_FEN;
  const bad = rv.moves
    .filter((m) => m.color === me && ['blunder', 'mistake', 'miss'].includes(m.kind) && m.best?.uci && m.best.uci !== m.uci)
    .sort((a, b) => (b.wpLoss || 0) - (a.wpLoss || 0))
    .slice(0, 6);

  if (!bad.length) {
    store.update('coach.scannedGames', (s) => ({ ...(s || {}), [game.id]: Date.now() }));
    return 0;
  }

  // Reconstruct previous move [from, to] for clean board highlight
  const prevMoves = new Map();
  const c = new Chess(startFen);
  let last = null;
  for (let i = 0; i < (game.moves || []).length; i++) {
    prevMoves.set(i + 1, last);
    try {
      const mv = c.move(game.moves[i]);
      last = mv ? [mv.from, mv.to] : null;
    } catch {
      break;
    }
  }

  let added = 0;
  store.update('coach.mistakes', (prev) => {
    const map = { ...(prev || {}) };
    for (const m of bad) {
      const id = `${game.id}:${m.ply}`;
      const existing = map[id];
      const { category, tags } = categorizeMistake(m, startFen);
      map[id] = {
        id,
        gameId: game.id,
        ply: m.ply,
        moveNum: moveNumOf(startFen, m.ply),
        oppName: game.opp?.name || 'Opponent',
        gameMode: game.mode || 'bot',
        gameDate: game.ms || Date.now(),
        color: me,
        fenBefore: m.fenBefore,
        fenAfter: m.fenAfter,
        lastMove: prevMoves.get(m.ply) || null,
        playedUci: m.uci,
        playedSan: m.san,
        kind: m.kind,
        wpLoss: Math.round((m.wpLoss || 0) * 100),
        bestUci: m.best.uci,
        bestSan: m.best.san,
        bestPv: (m.best.pv || [m.best.uci]).slice(0, 6),
        replyPv: (m.replyPv || []).slice(0, 5),
        explanation: m.explanation?.text || '',
        category,
        tags,
        fixed: existing?.fixed || 0,
        lastTried: existing?.lastTried || 0,
      };
      if (!existing) added++;
    }
    // Cap at 160 most relevant entries (prefer unfixed + recent)
    const entries = Object.values(map);
    if (entries.length > 160) {
      entries.sort((a, b) => (a.fixed >= 2 ? 1 : 0) - (b.fixed >= 2 ? 1 : 0) || (b.gameDate || 0) - (a.gameDate || 0));
      return Object.fromEntries(entries.slice(0, 160).map((e) => [e.id, e]));
    }
    return map;
  });
  store.update('coach.scannedGames', (s) => ({ ...(s || {}), [game.id]: Date.now() }));
  return added;
}

// ------------------------------------------------------------------ diagnostics

function allMistakes() {
  const games = new Set((store.get('games') || []).map((g) => g.id));
  const map = store.get('coach.mistakes') || {};
  return Object.values(map)
    .filter((m) => m && m.fenBefore && m.bestUci && (!m.gameId || games.has(m.gameId)))
    .sort((a, b) => (a.fixed >= 2 ? 1 : 0) - (b.fixed >= 2 ? 1 : 0) || (b.gameDate || 0) - (a.gameDate || 0));
}

function unreviewedGames() {
  const games = store.get('games') || [];
  const scanned = store.get('coach.scannedGames') || {};
  return games.filter((g) => (g.moves?.length || 0) >= 6 && !scanned[g.id]);
}

function buildDiagnostics(man) {
  const mistakes = allMistakes();
  const themeStats = store.get('puzzles.themes') || {};
  const games = store.get('games') || [];
  const themeMap = Object.fromEntries((man?.themes || []).map((t) => [t.key, t]));

  // Weak individual puzzle themes
  const weakThemes = Object.entries(themeStats)
    .filter(([k, v]) => !META_THEMES.has(k) && Array.isArray(v) && v[0] >= 2)
    .map(([key, [attempts, solved]]) => ({
      key,
      name: themeMap[key]?.name || key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
      desc: themeMap[key]?.description || '',
      attempts,
      solved,
      acc: Math.round((solved / attempts) * 100),
    }))
    .sort((a, b) => a.acc - b.acc || b.attempts - a.attempts);

  // Category scores
  const categories = WEAKNESS_CATEGORIES.map((cat) => {
    const catMistakes = mistakes.filter((m) => m.category === cat.id);
    const unfixed = catMistakes.filter((m) => (m.fixed || 0) < 2);
    let pAttempts = 0;
    let pSolved = 0;
    const matchedThemes = [];
    for (const tk of cat.puzzleThemes) {
      const v = themeStats[tk];
      if (Array.isArray(v) && v[0] > 0) {
        pAttempts += v[0];
        pSolved += v[1];
        matchedThemes.push({ key: tk, name: themeMap[tk]?.name || tk, acc: Math.round((v[1] / v[0]) * 100), attempts: v[0] });
      }
    }
    const pAcc = pAttempts > 0 ? Math.round((pSolved / pAttempts) * 100) : null;
    // Priority score: unfixed game mistakes weigh heavily, plus low puzzle accuracy
    const priority = unfixed.length * 14 + (pAcc != null && pAttempts >= 3 ? Math.max(0, 78 - pAcc) * 0.7 : 0);
    return {
      ...cat,
      mistakes: catMistakes,
      unfixed,
      fixedCount: catMistakes.length - unfixed.length,
      pAttempts,
      pSolved,
      pAcc,
      matchedThemes: matchedThemes.sort((a, b) => a.acc - b.acc),
      priority,
    };
  });

  const ranked = categories.slice().sort((a, b) => b.priority - a.priority);
  const topFocus = ranked.filter((c) => c.priority > 0).slice(0, 3);
  const totalPuzzles = Object.keys(store.get('puzzles.log') || {}).length;
  const unreviewed = unreviewedGames();

  // Coach plain-language diagnosis
  let briefing;
  if (topFocus.length) {
    const names = topFocus.map((c) => c.short);
    const listStr = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]}, and ${names[2]}`;
    const srcParts = [];
    if (mistakes.length) srcParts.push(`${mistakes.length} mistake${mistakes.length === 1 ? '' : 's'} from your games`);
    if (totalPuzzles) srcParts.push(`${totalPuzzles} puzzles`);
    const src = srcParts.length ? `Looking at ${srcParts.join(' and ')}, your` : 'Your';
    briefing = `${src} biggest gains right now are in ${listStr}. Pick a focus area below, or start a guided Coach Focus session — I'll tell you what we're working on before every position.`;
  } else if (games.length >= 1) {
    briefing = `You have ${games.length} game${games.length === 1 ? '' : 's'} in your archive ready to scan! Tap Scan archive games so I can pinpoint your exact recurring mistakes and build your personal focus plan.`;
  } else {
    briefing = 'Welcome to your Weakness Lab! As you play games and solve puzzles, I will automatically pinpoint your recurring mistakes here. Until then, pick any category below to train with me step by step.';
  }

  return { categories, ranked, topFocus, mistakes, weakThemes, games, unreviewed, briefing };
}

function clampR(r) { return Math.max(400, Math.min(3000, Math.round(r))); }
function curPuzzleRating() { return store.get('puzzles.rating')?.r || 800; }

// ------------------------------------------------------------------ Hub screen

async function renderWeaknessesHub(root, params, query) {
  if (query.mode === 'train') {
    return renderTrainer(root, params, query);
  }

  const f = frame(root, { title: 'Improve Weaknesses', back: '/coach', bodyClass: 'wk-hub' });
  const [man, botsData] = await Promise.all([db.manifest().catch(() => null), getJSON('/data/bots.json')]);
  const coach = botsData?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };

  let dead = false;
  let scanning = false;
  let scanAbort = null;
  let hubPill = null;
  let unsubVoice = null;

  const content = h('div', { class: 'wk-content stack' });
  f.body.append(content);

  async function scanArchive(gamesToScan) {
    if (scanning || !gamesToScan.length) return;
    scanning = true;
    scanAbort = new AbortController();
    const batch = gamesToScan.slice(0, 12);
    const barFill = h('div', { class: 'wk-scan-fill' });
    const statusText = h('div', { class: 'wk-scan-status' }, `Scanning 1 of ${batch.length} games…`);
    const stopBtn = h('button', {
      class: 'btn btn-ghost',
      onclick: () => { scanAbort?.abort(); },
    }, 'Stop');
    const scanBox = h('div', { class: 'card wk-scan-card' },
      h('div', { class: 'row' },
        h('span', { class: 'spinner' }),
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { class: 'list-item-title' }, 'Analysing your game archive'),
          statusText),
        stopBtn),
      h('div', { class: 'wk-scan-bar' }, barFill));
    content.prepend(scanBox);

    const q = engineQueue();
    let totalFound = 0;
    try {
      for (let i = 0; i < batch.length; i++) {
        if (dead || scanAbort.signal.aborted) break;
        const g = batch[i];
        statusText.textContent = `Scanning ${i + 1} of ${batch.length}: vs ${g.opp?.name || 'Opponent'}…`;
        barFill.style.width = `${Math.round(((i + 0.2) / batch.length) * 100)}%`;
        const rv = await q.run(() => reviewGame({
          moves: g.moves,
          startFen: g.startFen || START_FEN,
          depth: 9,
          movetime: 260,
          signal: scanAbort.signal,
          onProgress: (done, total) => {
            if (!dead) barFill.style.width = `${Math.round(((i + done / Math.max(1, total)) / batch.length) * 100)}%`;
          },
        }));
        if (dead || scanAbort.signal.aborted) break;
        totalFound += recordMistakesFromReview(g, rv);
        // Also persist lightweight summary if game had no review yet
        if (!g.review) {
          store.update('games', (list) => (list || []).map((x) => (x.id === g.id ? {
            ...x,
            review: {
              accuracy: rv.accuracy, counts: rv.counts, rating: rv.rating, depth: 9,
              opening: rv.opening ? { eco: rv.opening.eco, name: rv.opening.name } : null,
              graph: rv.evalGraph.map((v) => Math.round(v)),
              kinds: rv.moves.map((m) => m.kind),
              keyMoments: rv.keyMoments,
            },
          } : x)));
        }
      }
      if (!dead) {
        toast(totalFound ? `Found ${totalFound} new mistake${totalFound === 1 ? '' : 's'} to train` : 'Archive scan complete — you played cleanly!', { kind: 'good' });
      }
    } catch (e) {
      if (e?.name !== 'AbortError' && !dead) toast('Scan interrupted', { kind: 'bad' });
    } finally {
      q.cancel();
      scanning = false;
      scanAbort = null;
      if (!dead) draw();
    }
  }

  function draw() {
    hubPill?.destroy();
    unsubVoice?.();
    const diag = buildDiagnostics(man);

    // 1. Coach Diagnostic Hero
    const coachAv = avatar(coach.avatar, 58);
    hubPill = coachVoicePill({ voice, store, getText: () => diag.briefing, label: 'Coach Elias' });
    unsubVoice = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === diag.briefing));
    const focusPills = diag.topFocus.length
      ? h('div', { class: 'wk-focus-pills' },
          h('span', { class: 'wk-focus-lbl' }, 'Top focus:'),
          ...diag.topFocus.map((c) => h('button', {
            class: 'chip active',
            onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: c.id })),
          }, c.short)))
      : null;

    const hero = h('div', { class: 'card wk-hero', dataset: { coachInline: '1' } },
      h('div', { class: 'wk-hero-top' },
        coachAv,
        h('div', { class: 'wk-hero-body' },
          hubPill.el,
          h('div', { class: 'wk-hero-text' }, formatCoachText(diag.briefing)))),
      focusPills,
      h('button', {
        class: 'btn btn-primary btn-block',
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: 'focus' })),
      }, icon('target', 19), h('span', diag.topFocus.length ? `Start Coach Focus (${diag.topFocus.map((c) => c.short).slice(0, 2).join(' & ')})` : 'Start Guided Weakness Session')));

    // 2. Game Archive Mistakes Card
    const fixedTotal = diag.mistakes.filter((m) => (m.fixed || 0) >= 2).length;
    const unfixedTotal = diag.mistakes.length - fixedTotal;
    const archiveCard = h('div', { class: 'card wk-archive-card' },
      h('div', { class: 'wk-archive-row' },
        h('div', { style: { flex: 1, minWidth: 0 } },
          h('div', { class: 'home-card-kicker' }, 'From your game archive'),
          h('div', { class: 'list-item-title' },
            diag.mistakes.length
              ? `${unfixedTotal} mistake${unfixedTotal === 1 ? '' : 's'} to fix · ${fixedTotal} mastered`
              : diag.games.length ? `${diag.games.length} saved game${diag.games.length === 1 ? '' : 's'} in archive` : 'No archived games yet'),
          h('div', { class: 'list-item-sub' },
            diag.unreviewed.length
              ? `${diag.unreviewed.length} game${diag.unreviewed.length === 1 ? '' : 's'} not yet scanned for mistakes.`
              : diag.games.length ? 'All saved games scanned into your mistake bank.' : 'Play Coach, Bots, or a Friend and your mistakes will appear here.')),
        diag.mistakes.length ? progressRing(Math.round((fixedTotal / diag.mistakes.length) * 100), 48) : null),
      h('div', { class: 'wk-archive-btns' },
        diag.unreviewed.length
          ? h('button', { class: 'btn btn-secondary', style: { flex: 1 }, onclick: () => scanArchive(diag.unreviewed) },
              icon('search', 16), `Scan ${Math.min(12, diag.unreviewed.length)} game${diag.unreviewed.length === 1 ? '' : 's'}`)
          : null,
        unfixedTotal > 0
          ? h('button', { class: 'btn btn-primary', style: { flex: 1 }, onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: 'archive' })) },
              icon('play', 16), `Fix ${Math.min(8, unfixedTotal)} game mistake${Math.min(8, unfixedTotal) === 1 ? '' : 's'}`)
          : null,
        h('a', { class: 'btn btn-ghost', href: '#/me/games' }, 'Archive')));

    // 3. 6 Clear Improvement Categories
    const catCards = diag.ranked.map((c) => {
      const statsParts = [];
      if (c.unfixed.length) statsParts.push(`${c.unfixed.length} game mistake${c.unfixed.length === 1 ? '' : 's'}`);
      else if (c.mistakes.length) statsParts.push(`${c.mistakes.length} fixed`);
      if (c.pAcc != null) statsParts.push(`${c.pAcc}% puzzle accuracy`);
      if (!statsParts.length) statsParts.push('Guided Coach drills + puzzles');
      const isTop = diag.topFocus.some((t) => t.id === c.id);
      return h('button', {
        class: `card wk-cat-card${isTop ? ' priority' : ''}`,
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { cat: c.id })),
      },
      h('span', { class: `wk-cat-icon${isTop ? ' priority' : ''}` }, icon(c.icon, 20)),
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'wk-cat-head' },
          h('span', { class: 'wk-cat-title' }, c.title),
          isTop ? h('span', { class: 'wk-priority-pill' }, 'Focus') : null),
        h('div', { class: 'wk-cat-goal' }, c.goal),
        h('div', { class: 'wk-cat-meta' }, statsParts.join(' · '))),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
    });

    // 4. Recent unfixed mistakes from your actual games
    const recentUnfixed = diag.mistakes.filter((m) => (m.fixed || 0) < 2).slice(0, 6);
    const recentSection = recentUnfixed.length ? [
      h('div', { class: 'section-title' }, 'Specific mistakes from your games'),
      h('div', { class: 'list' }, recentUnfixed.map((m) => {
        const cat = CAT_BY_ID[m.category] || WEAKNESS_CATEGORIES[0];
        const k = CLASSIFICATIONS[m.kind];
        return h('button', {
          class: 'list-item wk-mistake-row',
          onclick: () => navigate(buildPath('/coach/weaknesses/train', { mistake: m.id })),
        },
        miniBoard(m.fenBefore, { orientation: m.color === 'w' ? 'white' : 'black', size: 56, lastMove: m.lastMove }),
        h('div', { class: 'wk-cat-main' },
          h('div', { class: 'list-item-title' }, `Move ${m.moveNum} vs ${m.oppName}`, ' ', h('span', { class: 'wk-kind-tag', style: { color: k?.color } }, `${m.playedSan} (${k?.label || m.kind})`)),
          h('div', { class: 'list-item-sub' }, `${cat.short} · Better was ${m.bestSan}`)),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));
      })),
    ] : [];

    // 5. Weakest puzzle themes with concrete accuracy bars
    const weakThemeSection = diag.weakThemes.length ? [
      h('div', { class: 'section-title' }, 'Your weakest puzzle themes'),
      h('div', { class: 'list' }, diag.weakThemes.slice(0, 8).map((t) => h('button', {
        class: 'list-item wk-theme-row',
        onclick: () => navigate(buildPath('/coach/weaknesses/train', { theme: t.key })),
      },
      h('div', { class: 'wk-cat-main' },
        h('div', { class: 'list-item-title' }, t.name),
        h('div', { class: 'list-item-sub' }, t.desc || `${t.solved}/${t.attempts} solved`)),
      h('span', { class: `wk-acc-badge ${t.acc < 50 ? 'low' : t.acc < 75 ? 'mid' : 'good'}` }, `${t.acc}%`),
      h('span', { class: 'list-item-chevron' }, icon('chevron', 18))))),
    ] : [];

    content.replaceChildren(
      hero,
      archiveCard,
      h('div', { class: 'section-title' }, 'Improvement categories'),
      h('div', { class: 'wk-cat-list' }, catCards),
      ...recentSection,
      ...weakThemeSection,
    );
  }

  draw();
  return () => {
    dead = true;
    scanAbort?.abort();
    hubPill?.destroy();
    unsubVoice?.();
    voice.stop();
  };
}

// ------------------------------------------------------------------ Guided Trainer

async function buildSessionItems(query, man) {
  const diag = buildDiagnostics(man);
  const mistakes = diag.mistakes;
  const items = [];

  // Single specific archive mistake
  if (query.mistake) {
    const target = mistakes.find((m) => m.id === query.mistake);
    if (target) {
      const cat = CAT_BY_ID[target.category] || WEAKNESS_CATEGORIES[0];
      items.push({ type: 'mistake', cat, data: target });
      // Follow with up to 3 related mistakes in the same category
      for (const m of mistakes.filter((x) => x.id !== target.id && x.category === target.category && (x.fixed || 0) < 2).slice(0, 3)) {
        items.push({ type: 'mistake', cat, data: m });
      }
      return { title: cat.short, subtitle: cat.goal, items };
    }
  }

  // Specific puzzle theme
  if (query.theme) {
    const info = (man?.themes || []).find((t) => t.key === query.theme) || { key: query.theme, name: query.theme, description: '' };
    const stat = (store.get('puzzles.themes') || {})[query.theme];
    const acc = stat && stat[0] ? Math.round((stat[1] / stat[0]) * 100) : null;
    const pzList = await db.getPuzzles({ rating: clampR(curPuzzleRating()), spread: 160, theme: query.theme, count: 8 });
    const cat = WEAKNESS_CATEGORIES.find((c) => c.puzzleThemes.includes(query.theme)) || WEAKNESS_CATEGORIES[1];
    for (const pz of pzList.slice(0, 8)) {
      items.push({ type: 'puzzle', cat, themeInfo: info, themeAcc: acc, data: pz });
    }
    return { title: info.name, subtitle: info.description || cat.goal, items };
  }

  // Archive-only mistakes session
  if (query.cat === 'archive') {
    const pool = mistakes.filter((m) => (m.fixed || 0) < 2);
    const pick = (pool.length ? pool : mistakes).slice(0, 8);
    for (const m of pick) {
      items.push({ type: 'mistake', cat: CAT_BY_ID[m.category] || WEAKNESS_CATEGORIES[0], data: m });
    }
    return { title: 'Game Archive Mistakes', subtitle: 'Fix real mistakes from your own games with Coach Elias.', items };
  }

  // Specific category OR Coach Focus mix
  const isFocus = !query.cat || query.cat === 'focus';
  const cats = isFocus
    ? (diag.topFocus.length ? diag.topFocus : diag.ranked.slice(0, 3))
    : [CAT_BY_ID[query.cat] || WEAKNESS_CATEGORIES[0]];

  // 1. Pull real unfixed mistakes from the game archive for these categories first!
  const catIds = new Set(cats.map((c) => c.id));
  const archivePool = mistakes.filter((m) => catIds.has(m.category) && (m.fixed || 0) < 2);
  for (const m of archivePool.slice(0, 5)) {
    items.push({ type: 'mistake', cat: CAT_BY_ID[m.category] || cats[0], data: m });
  }

  // 2. Top up to 8 positions with targeted weak-theme puzzles in those exact categories
  const needed = Math.max(0, 8 - items.length);
  if (needed > 0) {
    const validThemes = new Set((man?.themes || []).map((t) => t.key));
    const themeMap = Object.fromEntries((man?.themes || []).map((t) => [t.key, t]));
    const themeStats = store.get('puzzles.themes') || {};
    const themeQueue = [];
    for (const c of cats) {
      // Prefer themes in this category where the user has lowest accuracy
      const available = c.puzzleThemes.filter((k) => validThemes.has(k));
      available.sort((a, b) => {
        const sa = themeStats[a];
        const sb = themeStats[b];
        const aa = sa && sa[0] ? sa[1] / sa[0] : 0.65;
        const ab = sb && sb[0] ? sb[1] / sb[0] : 0.65;
        return aa - ab;
      });
      for (const tk of available.slice(0, 2)) themeQueue.push({ cat: c, tk });
    }
    const per = Math.max(2, Math.ceil(needed / Math.max(1, themeQueue.length)) + 1);
    const fetched = await Promise.all(themeQueue.map(async ({ cat, tk }) => {
      const list = await db.getPuzzles({ rating: clampR(curPuzzleRating()), spread: 160, theme: tk, count: per });
      const stat = themeStats[tk];
      const acc = stat && stat[0] ? Math.round((stat[1] / stat[0]) * 100) : null;
      return list.map((pz) => ({ type: 'puzzle', cat, themeInfo: themeMap[tk] || { key: tk, name: tk }, themeAcc: acc, data: pz }));
    }));
    const seenIds = new Set();
    for (let i = 0; items.length < 8 && fetched.some((arr) => i < arr.length); i++) {
      for (const arr of fetched) {
        if (arr[i] && !seenIds.has(arr[i].data.id) && items.length < 8) {
          seenIds.add(arr[i].data.id);
          items.push(arr[i]);
        }
      }
    }
  }

  return {
    title: isFocus ? 'Coach Focus Session' : cats[0].title,
    subtitle: isFocus ? `Focusing on ${cats.map((c) => c.short).join(', ')}` : cats[0].goal,
    items,
  };
}

async function renderTrainer(root, params, query = {}) {
  const [man, botsData] = await Promise.all([db.manifest().catch(() => null), getJSON('/data/bots.json')]);
  const coach = botsData?.coach || { name: 'Coach Elias', avatar: '/img/coach.svg' };
  const session = await buildSessionItems(query, man);

  if (!session.items.length) {
    const f = frame(root, { title: 'Improve Weaknesses', back: '/coach/weaknesses' });
    f.body.append(h('div', { class: 'empty-state' },
      h('h2', 'Nothing to train here yet'),
      h('p', { class: 'muted' }, 'Play a few games or pick another category to start training.'),
      h('button', { class: 'btn btn-primary', onclick: () => navigate('/coach/weaknesses') }, 'Back to Weakness Lab')));
    return;
  }

  let dead = false;
  let idx = 0;
  let solvedCount = 0;
  let phase = 'loading'; // 'loading' | 'intro' | 'play' | 'checking' | 'wrong' | 'done'
  let currentItem = null;
  let chess = null;
  let userColor = 'w';
  let puzzleMoveIdx = 0;
  let currentLastMove = null;
  let wrongAttempt = null; // { fenBefore, fenAfter, mv, replyPv, explanation }
  let hintLevel = 0;
  let hintData = null;
  let coachText = '';
  const timers = new Set();
  const q = engineQueue();
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (!dead) fn(); }, ms);
    timers.add(id);
  };

  // DOM structure (compact, zero scrolling needed for Coach dock + board + controls)
  const titleEl = h('div', { class: 'screen-header-title' }, session.title);
  const progPill = h('span', { class: 'pill' }, `1/${session.items.length}`);
  const planBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
  const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board' }, icon('flip', 20));
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/coach/weaknesses') }, icon('back')),
    titleEl,
    h('div', { class: 'screen-header-right' }, progPill, planBtn, flipBtn));

  const focusBanner = h('div', { class: 'wk-focus-banner' });
  const coachAv = avatar(coach.avatar, 42);
  const voicePill = coachVoicePill({ voice, store, getText: () => coachText, label: 'Coach Elias' });
  const bubbleText = h('div', { class: 'play-bubble-text' });
  const bubbleBadges = h('div', { class: 'wk-bubble-badges' });
  const demoBarEl = h('div', { class: 'play-demo-bar', hidden: true });
  const coachDock = h('div', { class: 'wk-coach-dock', dataset: { coachInline: '1' } },
    coachAv,
    h('div', { class: 'wk-coach-main' },
      h('div', { class: 'wk-coach-head' }, voicePill.el, bubbleBadges),
      bubbleText));
  const unsubVoice = voice.subscribe((st) => coachAv.classList.toggle('speaking', st.speaking && st.text === coachText));

  const boardEl = h('div', { class: 'lesson-board' });
  const actionsEl = h('div', { class: 'wk-actions' });
  const screenEl = h('div', { class: 'screen wk-train-screen' });

  const board = new Board(boardEl, {
    interactive: 'none',
    ...boardSettings(),
    autoQueen: false,
    onMove: (m) => { handleUserMove(m); return false; },
  });

  const demo = createCoachLinePlayer({
    board,
    screenEl,
    barEl: demoBarEl,
    onStart: () => { if (plan.active) plan.exit({ restoreBoard: false }); },
    getRestoreState: () => {
      if (!chess) return null;
      return {
        fen: wrongAttempt ? wrongAttempt.fenAfter : chess.fen(),
        lastMove: wrongAttempt ? [wrongAttempt.mv.from, wrongAttempt.mv.to] : currentLastMove,
        interactive: phase === 'play' ? (userColor === 'w' ? 'white' : 'black') : 'none',
      };
    },
    onStop: () => renderControls(),
  });

  const plan = createPlanMode({
    board,
    screenEl,
    onEnter: () => { demo.stop({ restore: false }); },
    onChange: (on) => {
      planBtn.classList.toggle('plan-active', on);
      renderControls();
    },
    getState: () => {
      if (!chess || phase === 'loading' || phase === 'checking') return null;
      const baseFen = wrongAttempt ? wrongAttempt.fenBefore : chess.fen();
      const baseLast = wrongAttempt ? currentLastMove : currentLastMove;
      return {
        fen: baseFen,
        lastMove: baseLast,
        interactive: phase === 'play' ? (userColor === 'w' ? 'white' : 'black') : 'none',
        onMove: (m) => { handleUserMove(m); return false; },
        canCommit: phase === 'play' || phase === 'wrong',
        commitColor: userColor,
        onCommit: (mv) => {
          if (phase === 'wrong') revertWrong({ speak: false });
          handleUserMove(mv);
        },
      };
    },
  });

  planBtn.onclick = () => {
    if (phase === 'loading' || phase === 'checking') return;
    plan.toggle();
  };
  flipBtn.onclick = () => board.flip();

  screenEl.append(
    header,
    focusBanner,
    coachDock,
    demoBarEl,
    plan.barEl,
    h('div', { class: 'wk-board-wrap' }, boardEl),
    actionsEl,
  );
  root.append(screenEl);

  function setCoach(text, { speak = true, kind = null, tag = null } = {}) {
    coachText = text || '';
    bubbleText.replaceChildren(formatCoachText(coachText));
    bubbleBadges.replaceChildren(...[
      kind ? badge(kind) : null,
      tag ? h('span', { class: 'pill' }, tag) : null,
    ].filter(Boolean));
    if (speak && coachText) voice.speak(coachText, { inline: true });
  }

  function renderBanner(item) {
    const cat = item.cat;
    const isMistake = item.type === 'mistake';
    const sub = isMistake
      ? `From your game vs ${item.data.oppName} · Move ${item.data.moveNum}`
      : `${item.themeInfo?.name || cat.short}${item.themeAcc != null ? ` · Your accuracy: ${item.themeAcc}%` : ''}`;
    focusBanner.replaceChildren(
      h('span', { class: 'wk-fb-icon' }, icon(cat.icon, 16)),
      h('div', { class: 'wk-fb-text' },
        h('b', `Improving: ${cat.short}`),
        h('span', sub)));
  }

  function loadItem(i) {
    if (i >= session.items.length) {
      showSummary();
      return;
    }
    idx = i;
    q.cancel();
    demo.stop({ restore: false });
    if (plan.active) plan.exit({ restoreBoard: false });
    for (const id of timers) clearTimeout(id);
    timers.clear();

    currentItem = session.items[i];
    progPill.textContent = `${i + 1}/${session.items.length}`;
    wrongAttempt = null;
    hintLevel = 0;
    hintData = null;
    renderBanner(currentItem);
    board.clearAnnotations();

    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      chess = new Chess(m.fenBefore);
      userColor = m.color;
      currentLastMove = m.lastMove;
      board.setOrientation(userColor === 'w' ? 'white' : 'black');
      board.setPosition(m.fenBefore, { animate: false, lastMove: currentLastMove });
      phase = 'play';
      board.setInteractive(userColor === 'w' ? 'white' : 'black');
      const kLabel = CLASSIFICATIONS[m.kind]?.label?.toLowerCase() || m.kind;
      setCoach(
        `Let's revisit move ${m.moveNum} from your game vs ${m.oppName} — you played ${m.playedSan} (${kLabel}) here. Remember our focus on ${currentItem.cat.short.toLowerCase()}: ${currentItem.cat.coachFocus} Can you spot the stronger move now?`,
        { speak: true, kind: m.kind },
      );
      renderControls();
    } else {
      const pz = currentItem.data;
      chess = new Chess(pz.fen);
      puzzleMoveIdx = 0;
      userColor = chess.turn() === 'w' ? 'b' : 'w';
      currentLastMove = null;
      board.setOrientation(userColor === 'w' ? 'white' : 'black');
      board.setPosition(pz.fen, { animate: false });
      board.setInteractive('none');
      phase = 'intro';
      const thName = currentItem.themeInfo?.name || currentItem.cat.short;
      const accBit = currentItem.themeAcc != null ? ` (currently ${currentItem.themeAcc}% accuracy)` : '';
      setCoach(
        `Let's sharpen your ${thName}${accBit}. ${currentItem.cat.coachFocus} Watch their move, then show me how you punish it!`,
        { speak: true, tag: `Rating ${pz.rating}` },
      );
      renderControls();
      later(() => playPuzzleOpponent(), 520);
    }
  }

  function playPuzzleOpponent() {
    if (dead || !currentItem || currentItem.type !== 'puzzle') return;
    const u = currentItem.data.moves[puzzleMoveIdx];
    const m = splitUci(u);
    let mv = null;
    try { mv = chess.move(m); } catch { mv = null; }
    if (!mv) { loadItem(idx + 1); return; }
    board.playMove(m, { animate: true });
    currentLastMove = [m.from, m.to];
    sound.play(soundForMove(mv, chess.inCheck()));
    puzzleMoveIdx++;
    phase = 'play';
    board.setInteractive(userColor === 'w' ? 'white' : 'black');
    renderControls();
  }

  async function handleUserMove({ from, to, promotion }) {
    if (phase !== 'play' || dead || !chess) return;
    demo.stop({ restore: false });
    const uci = from + to + (promotion || '');
    const fenBefore = chess.fen();
    const test = new Chess(fenBefore);
    let mv = null;
    try { mv = test.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return;

    board.clearAnnotations();
    board.playMove({ from, to, promotion }, { animate: true });
    sound.play(soundForMove(mv, test.inCheck()));

    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      // Fast check: exact best move or checkmate
      if (uci === m.bestUci || test.isCheckmate()) {
        chess = test;
        currentLastMove = [from, to];
        finishMistakeSuccess(mv, m.explanation ? `Boom — ${mv.san}! You nailed it. Last time ${m.playedSan} slipped because ${m.explanation[0].toLowerCase() + m.explanation.slice(1)}` : `Spot on! ${mv.san} fixes that mistake cleanly — great growth.`);
        return;
      }
      // Fast check: repeated exact old mistake
      if (uci === m.playedUci) {
        phase = 'wrong';
        board.setInteractive('none');
        board.setBadge(to, m.kind);
        sound.play('wrong');
        wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: m.replyPv || [], explanation: m.explanation };
        setCoach(`Aha — ${m.playedSan} is the exact move from your game! ${m.explanation || `Let's find a safer plan — ${m.bestSan} was much cleaner.`}`, { speak: true, kind: m.kind });
        renderControls();
        return;
      }
      // Evaluate alternative move live with Stockfish so ANY genuinely strong move is accepted!
      phase = 'checking';
      board.setInteractive('none');
      setCoach(`Checking ${mv.san}…`, { speak: false });
      renderControls();
      try {
        const ev = await q.run(() => evaluateWith(q, fenBefore, uci, { ...budget('live'), ply: plyOfFen(fenBefore) }));
        if (dead) return;
        const good = ['brilliant', 'great', 'best', 'excellent', 'good', 'book'].includes(ev.kind);
        if (good) {
          chess = test;
          currentLastMove = [from, to];
          finishMistakeSuccess(mv, `Really nice fix! ${mv.san} (${CLASSIFICATIONS[ev.kind]?.label}) completely sidesteps the trouble from your game.${ev.best?.san && ev.best.san !== mv.san ? ` My very top pick was ${ev.best.san}, too.` : ''}`);
        } else {
          phase = 'wrong';
          board.setBadge(to, ev.kind);
          sound.play('wrong');
          wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: ev.replyPv || [], explanation: ev.explanation?.text || '' };
          setCoach(`Ooh, ${mv.san} still gets you into hot water: ${ev.explanation?.text || `Give it another try, or tap Show why / Show better.`}`, { speak: true, kind: ev.kind });
          renderControls();
        }
      } catch {
        if (dead) return;
        phase = 'play';
        board.setPosition(fenBefore, { animate: true, lastMove: currentLastMove });
        board.setInteractive(userColor === 'w' ? 'white' : 'black');
        renderControls();
      }
    } else {
      // Puzzle item
      const pz = currentItem.data;
      const expected = pz.moves[puzzleMoveIdx];
      if (uci === expected || test.isCheckmate()) {
        chess = test;
        currentLastMove = [from, to];
        board.setBadge(to, 'excellent');
        puzzleMoveIdx++;
        hintLevel = 0;
        hintData = null;
        if (test.isCheckmate() || puzzleMoveIdx >= pz.moves.length) {
          phase = 'done';
          board.setInteractive('none');
          const clean = !wrongAttempt && hintLevel === 0;
          if (clean) solvedCount++;
          recordPuzzleThemeResult(pz, clean);
          sound.play('correct');
          setCoach(`Yes! ${mv.san} nails the ${currentItem.themeInfo?.name?.toLowerCase() || 'tactic'} — crisp calculation! Tap Show better if you want to replay the line, or head to the next one.`, { speak: true, kind: 'best' });
          renderControls();
          return;
        }
        phase = 'intro';
        board.setInteractive('none');
        setCoach(`Nice — ${mv.san} keeps it going! What's next?`, { speak: false });
        renderControls();
        later(() => playPuzzleOpponent(), 440);
      } else {
        phase = 'wrong';
        board.setInteractive('none');
        board.setBadge(to, 'miss');
        sound.play('wrong');
        recordPuzzleThemeResult(pz, false);
        wrongAttempt = { fenBefore, fenAfter: test.fen(), mv, replyPv: [], explanation: '' };
        setCoach(`Not quite with ${mv.san} — there's a sharper tactic hiding here. Try again, hop into Plan mode to calculate, or tap Show why / Show better.`, { speak: true, kind: 'mistake' });
        renderControls();
        // Silently compute opponent refutation so "Show why" works on wrong puzzle moves too!
        q.run(() => q.analyse(test.fen(), { depth: 10, movetime: 320, multipv: 1 })).then((res) => {
          if (dead || !wrongAttempt || wrongAttempt.fenAfter !== test.fen()) return;
          wrongAttempt.replyPv = res.lines[0]?.pv?.slice(0, 4) || [];
          renderControls();
        }).catch(() => {});
      }
    }
  }

  function finishMistakeSuccess(mv, text) {
    phase = 'done';
    board.setInteractive('none');
    board.setBadge(mv.to, 'best');
    sound.play('correct');
    solvedCount++;
    const m = currentItem.data;
    const nextFixed = (m.fixed || 0) + (wrongAttempt ? 0 : 1);
    store.update('coach.mistakes', (map) => {
      const next = { ...(map || {}) };
      if (next[m.id]) next[m.id] = { ...next[m.id], fixed: nextFixed, lastTried: Date.now() };
      return next;
    });
    setCoach(text, { speak: true, kind: 'best', tag: nextFixed >= 2 ? 'Mastered ✓' : 'Fixed' });
    renderControls();
  }

  function recordPuzzleThemeResult(pz, ok) {
    if (!pz?.id) return;
    store.update('puzzles.themes', (th) => {
      const m = { ...(th || {}) };
      for (const k of pz.themes || []) {
        const [a, s] = m[k] || [0, 0];
        m[k] = [a + 1, s + (ok ? 1 : 0)];
      }
      return m;
    });
  }

  function revertWrong({ speak = true } = {}) {
    if (!wrongAttempt) return;
    const fen = wrongAttempt.fenBefore;
    wrongAttempt = null;
    board.clearAnnotations();
    board.setPosition(fen, { animate: true, lastMove: currentLastMove });
    phase = 'play';
    board.setInteractive(userColor === 'w' ? 'white' : 'black');
    if (speak) setCoach('Take your time — use Plan mode if you want to test ideas for both sides.', { speak: false });
    renderControls();
  }

  function doHint() {
    if (phase !== 'play' || !chess || !currentItem) return;
    demo.stop({ restore: false });
    if (plan.active) plan.exit();
    const fen = chess.fen();
    const expectedUci = currentItem.type === 'mistake' ? currentItem.data.bestUci : currentItem.data.moves[puzzleMoveIdx];
    const pv = currentItem.type === 'mistake' ? currentItem.data.bestPv : currentItem.data.moves.slice(puzzleMoveIdx);
    if (!hintData || hintData.fen !== fen) {
      hintData = { fen, list: explainHints(fen, { uci: expectedUci, pv }) || [], pv };
    }
    const step = hintData.list[Math.min(hintLevel, hintData.list.length - 1)] || { text: 'Look closely at forcing checks and captures.' };
    const lv = hintLevel;
    hintLevel = Math.min(hintLevel + 1, 2);
    board.setMarks(step.marks || []);
    board.setArrows(step.arrows || []);
    if (step.marks?.[0]) board.pulse(step.marks[0].square);
    setCoach(step.text, { speak: true, tag: `Hint ${lv + 1}/3` });
    if (lv >= 2 && pv?.length) {
      demo.play({ startFen: fen, ucis: pv, title: 'Coach line', tone: 'good', lastMove: currentLastMove, maxPlies: 4 });
    }
    renderControls();
  }

  function showBetter() {
    if (!currentItem) return;
    if (plan.active) plan.exit({ restoreBoard: false });
    if (currentItem.type === 'mistake') {
      const m = currentItem.data;
      demo.play({
        startFen: m.fenBefore,
        ucis: m.bestPv || [m.bestUci],
        title: `Better: ${m.bestSan}`,
        tone: 'good',
        lastMove: m.lastMove,
        maxPlies: 5,
      });
    } else {
      const pz = currentItem.data;
      const startFen = wrongAttempt ? wrongAttempt.fenBefore : chess.fen();
      const ucis = pz.moves.slice(puzzleMoveIdx);
      demo.play({
        startFen,
        ucis: ucis.length ? ucis : pz.moves.slice(1),
        title: 'Best line',
        tone: 'good',
        lastMove: currentLastMove,
        maxPlies: 5,
      });
    }
  }

  function showWhy() {
    if (!currentItem) return;
    if (plan.active) plan.exit({ restoreBoard: false });
    if (wrongAttempt?.replyPv?.length) {
      demo.play({
        startFen: wrongAttempt.fenAfter,
        ucis: wrongAttempt.replyPv,
        title: `Why ${wrongAttempt.mv.san} slips`,
        tone: 'bad',
        lastMove: [wrongAttempt.mv.from, wrongAttempt.mv.to],
        maxPlies: 4,
      });
    } else if (currentItem.type === 'mistake' && currentItem.data.replyPv?.length) {
      const m = currentItem.data;
      demo.play({
        startFen: m.fenAfter,
        ucis: m.replyPv,
        title: `Why ${m.playedSan} slipped`,
        tone: 'bad',
        lastMove: [m.playedUci.slice(0, 2), m.playedUci.slice(2, 4)],
        maxPlies: 4,
      });
    }
  }

  function renderControls() {
    if (plan.active) {
      actionsEl.replaceChildren(
        h('button', { class: 'btn btn-secondary btn-block', onclick: () => plan.exit() }, icon('compass', 18), 'Back to training position'));
      return;
    }
    const btn = (label, ic, kind, onclick, disabled = false) =>
      h('button', { class: `btn btn-${kind}`, onclick, disabled }, ic ? icon(ic, 17) : null, h('span', label));

    const hasWhy = !!(wrongAttempt?.replyPv?.length || (currentItem?.type === 'mistake' && currentItem.data.replyPv?.length));
    const isLast = idx >= session.items.length - 1;
    const nodes = [];

    if (phase === 'play') {
      nodes.push(btn(hintLevel === 0 ? 'Hint' : `Hint ${hintLevel + 1}/3`, 'lightbulb', 'secondary', doHint));
      nodes.push(btn('Plan', 'compass', 'secondary', () => plan.enter()));
      if (currentItem?.type === 'mistake' && hasWhy) nodes.push(btn(`Why ${currentItem.data.playedSan}?`, 'play', 'secondary', showWhy));
      nodes.push(btn('Show better', 'play', 'secondary', showBetter));
    } else if (phase === 'wrong') {
      nodes.push(btn('Try again', 'undo', 'primary', () => revertWrong()));
      if (hasWhy) nodes.push(btn('Show why', 'play', 'secondary', showWhy));
      nodes.push(btn('Show better', 'play', 'secondary', showBetter));
      nodes.push(btn('Plan', 'compass', 'secondary', () => plan.enter()));
    } else if (phase === 'done') {
      nodes.push(btn('Show better', 'play', 'secondary', showBetter));
      if (hasWhy) nodes.push(btn(currentItem?.type === 'mistake' ? `Why ${currentItem.data.playedSan}?` : 'Show why', 'play', 'secondary', showWhy));
      nodes.push(btn('Plan', 'compass', 'secondary', () => plan.enter()));
      nodes.push(btn(isLast ? 'Finish session' : 'Next', 'next', 'primary', () => loadItem(idx + 1)));
    } else if (phase === 'checking') {
      nodes.push(btn('Checking move…', null, 'secondary', null, true));
    } else {
      nodes.push(btn('Watch opponent…', null, 'secondary', null, true));
    }
    actionsEl.replaceChildren(...nodes);
  }

  function showSummary() {
    demo.stop({ restore: false });
    if (plan.active) plan.exit({ restoreBoard: false });
    voice.stop();
    root.replaceChildren();
    const f = frame(root, { title: 'Session Complete', back: '/coach/weaknesses' });
    const catsWorked = [...new Set(session.items.map((x) => x.cat.short))];
    const msg = `Great training session! You worked on ${catsWorked.join(', ')} and solved ${solvedCount} of ${session.items.length} positions cleanly.`;
    voice.speak(msg);
    sound.play('end');
    f.body.append(h('div', { class: 'stack' },
      h('div', { class: 'card wk-sum-card' },
        h('div', { class: 'home-card-kicker' }, session.title),
        h('div', { class: 'wk-sum-score' }, `${solvedCount}/${session.items.length}`),
        h('div', { class: 'wk-sum-sub' }, `Focus areas: ${catsWorked.join(' · ')}`),
        h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '14px' } }, msg)),
      h('button', { class: 'btn btn-primary btn-block', onclick: () => navigate('/coach/weaknesses', { replace: true }) }, 'Back to Weakness Lab'),
      h('button', { class: 'btn btn-secondary btn-block', onclick: () => navigate(buildPath('/coach/weaknesses/train', { ...query, _: Date.now() }), { replace: true }) }, icon('refresh', 18), 'Train another set')));
  }

  loadItem(0);

  return () => {
    dead = true;
    q.cancel();
    for (const id of timers) clearTimeout(id);
    timers.clear();
    demo.destroy();
    plan.destroy();
    voicePill.destroy();
    unsubVoice();
    voice.stop();
    board.destroy();
  };
}

export const routes = [
  { path: '/coach/weaknesses', tab: 'coach', title: 'Improve Weaknesses', render: renderWeaknessesHub },
  { path: '/coach/weaknesses/train', tab: 'coach', title: 'Weakness Training', render: renderTrainer, hideTabbar: true },
];
