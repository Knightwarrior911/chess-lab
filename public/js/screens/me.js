// Profile & stats, game archive, settings & cloud sync.
import { h, icon, avatar, toast, toggle, segmented, confirmDialog, sheet, formatCoachText, coachVoicePill, ARROW_PREFS, ARROW_LEGEND } from '/js/ui.js';
import { store } from '/js/store.js';
import { voice } from '/js/voice.js';
import { sound } from '/js/sound.js';
import { frame, headerButton, navigate, buildPath } from '/js/router.js';
import { lineChart } from '/js/mini.js';
import { Chess } from '/js/vendor/chess.js';
import { estimateStrength, strengthGames, gameRow, gameOutcome, getJSON } from '/js/screens/home.js';

function pgnOf(g) {
  const tags = [
    ['Event', g.mode === 'coach' ? 'Game with Coach' : 'Chess Lab'],
    ['Date', new Date(g.ms).toISOString().slice(0, 10).replaceAll('-', '.')],
    ['White', g.color === 'white' ? (store.get('profile.name') || 'You') : g.opp?.name || '?'],
    ['Black', g.color === 'black' ? (store.get('profile.name') || 'You') : g.opp?.name || '?'],
    ['Result', g.result],
  ];
  if (g.startFen) tags.push(['SetUp', '1'], ['FEN', g.startFen]);
  const head = tags.map(([k, v]) => `[${k} "${v}"]`).join('\n');
  const startBlack = g.startFen && g.startFen.split(' ')[1] === 'b';
  let num = g.startFen ? Number(g.startFen.split(' ')[5]) || 1 : 1;
  const parts = [];
  (g.moves || []).forEach((san, i) => {
    const whiteMove = startBlack ? i % 2 === 1 : i % 2 === 0;
    if (whiteMove) parts.push(`${num}.`);
    else if (i === 0) parts.push(`${num}...`);
    parts.push(san);
    if (!whiteMove) num++;
  });
  return `${head}\n\n${parts.join(' ')} ${g.result}\n`;
}
export { pgnOf };

async function copy(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label, { kind: 'good' }); } catch { toast('Copy failed', { kind: 'bad' }); }
}

function achievementsFor(state, bots) {
  const games = state.games || [];
  const beaten = new Set();
  for (const g of games) if (g.mode === 'bot' && gameOutcome(g) === 'win') beaten.add(g.opp?.id);
  const catBeaten = (cat) => bots?.bots.some((b) => b.category === cat && beaten.has(b.id));
  const p = state.puzzles || {};
  const solved = Object.values(p.log || {}).filter((x) => x.ok).length;
  const lessonsDone = Object.values(state.lessons || {}).filter((x) => x.done).length;
  const linesLearned = Object.values(state.openings || {}).reduce((n, c) => n + Object.values(c.lines || {}).filter((l) => (l.srs?.reps || 0) >= 2).length, 0);
  return [
    ['First win', games.some((g) => gameOutcome(g) === 'win')],
    ['Beginner bots', catBeaten('beginner')],
    ['Intermediate', catBeaten('intermediate')],
    ['Advanced', catBeaten('advanced')],
    ['Expert', catBeaten('expert')],
    ['Master', catBeaten('master')],
    ['Legend slayer', catBeaten('legends')],
    ['Beat an engine', catBeaten('engine')],
    ['100 puzzles', solved >= 100],
    ['1,000 puzzles', solved >= 1000],
    ['1500 puzzles', (p.rating?.r || 0) >= 1500],
    ['2000 puzzles', (p.rating?.r || 0) >= 2000],
    ['7-day streak', (p.streak?.best || 0) >= 7],
    ['30-day streak', (p.streak?.best || 0) >= 30],
    ['Rush 20', Math.max(p.rush?.['3'] || 0, p.rush?.['5'] || 0) >= 20],
    ['10 lessons', lessonsDone >= 10],
    ['50 lessons', lessonsDone >= 50],
    ['All lessons', lessonsDone >= 180],
    ['10 lines', linesLearned >= 10],
    ['50 lines', linesLearned >= 50],
  ];
}

function puzzleAnalysisHref(entry, savedPack) {
  const fen = entry?.fen || savedPack?.[0] || null;
  const rawMoves = entry?.moves || savedPack?.[1] || null;
  if (!fen || !rawMoves) return null;
  const c = new Chess(fen);
  const sans = [];
  for (const u of String(rawMoves).split(/\s+/).filter(Boolean)) {
    try {
      const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] || undefined });
      if (!mv) break;
      sans.push(mv.san);
    } catch { break; }
  }
  const orient = fen.split(' ')[1] === 'b' ? 'white' : 'black';
  return buildPath('/analysis', { fen, moves: sans.join(' '), orient });
}

export function openPuzzleAttemptsSheet({ title = 'Puzzle attempts (all-time)', filterFn = null } = {}) {
  const p = store.get('puzzles') || {};
  const saved = p.saved || {};
  const entries = Object.entries(p.log || {})
    .map(([id, e]) => ({
      id,
      ...e,
      themes: Array.isArray(e?.themes) && e.themes.length
        ? e.themes
        : (saved[id]?.[3] ? String(saved[id][3]).split(' ').filter(Boolean) : []),
    }))
    .filter((e) => (!filterFn ? true : filterFn(e)))
    .sort((a, b) => (b.ms || 0) - (a.ms || 0));

  const okCount = entries.filter((x) => x.ok).length;
  const modeLabel = (m) => ({
    rated: 'Rated', focus: 'Focus', daily: 'Daily', custom: 'Custom',
    practice: 'Practice', weakness: 'Weakness Lab',
  }[m] || (String(m || '').startsWith('rush') ? 'Puzzle Rush' : (m || 'Rated')));

  const summary = h('div', { class: 'muted', style: { fontSize: '13px', marginBottom: '8px', lineHeight: '1.4' } },
    entries.length
      ? `${okCount} solved of ${entries.length} attempted (${Math.round((okCount / entries.length) * 100)}%) · All-time${entries.length < 5 ? ' · Provisional (low sample, <5 attempts)' : ''}`
      : 'No puzzle attempts recorded yet.');

  const list = entries.length ? h('div', { class: 'list' }, entries.slice(0, 80).map((e) => {
    const anHref = puzzleAnalysisHref(e, saved[e.id]);
    const dateStr = e.ms ? new Date(e.ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
    const details = [
      modeLabel(e.mode),
      e.pr ? `rated ${e.pr}` : null,
      e.t ? `${e.t}s` : null,
      dateStr,
    ].filter(Boolean).join(' · ');
    const themeTxt = e.themes?.length ? `Themes: ${e.themes.slice(0, 4).join(', ')}` : null;
    return h('div', { class: 'list-item', style: { gap: '10px' } },
      h('span', { class: `game-row-result ${e.ok ? 'win' : 'loss'}` }, e.ok ? '✓' : '✕'),
      h('div', { style: { flex: 1, minWidth: 0 } },
        h('div', { class: 'list-item-title' }, `${e.ok ? 'Solved' : 'Missed'} · #${e.id}`),
        h('div', { class: 'list-item-sub' }, details),
        themeTxt ? h('div', { class: 'list-item-sub', style: { fontSize: '11.5px' } }, themeTxt) : null),
      anHref ? h('button', {
        class: 'btn btn-secondary btn-sm',
        type: 'button',
        onclick: () => { sh.close(); navigate(anHref); },
      }, 'Inspect') : null);
  })) : null;

  const sh = sheet({
    title,
    body: h('div', { class: 'stack' }, summary, list),
  });
  return sh;
}

async function renderMe(root) {
  const { body } = frame(root, { title: 'Profile', back: '/', right: [headerButton('settings', () => navigate('/settings'), 'Settings')] });
  const state = { games: store.get('games'), puzzles: store.get('puzzles'), lessons: store.get('lessons'), openings: store.get('openings'), coach: store.get('coach') };
  const games = state.games || [];
  const p = state.puzzles || {};
  const eligGames = strengthGames();
  const strength = estimateStrength();
  const nameInput = h('input', { class: 'me-name-input', value: store.get('profile.name') || 'You', maxlength: 30, 'aria-label': 'Your name' });
  nameInput.addEventListener('change', () => store.set('profile.name', nameInput.value.trim() || 'You'));
  const wins = games.filter((g) => gameOutcome(g) === 'win').length;
  const losses = games.filter((g) => gameOutcome(g) === 'loss').length;
  const draws = games.length - wins - losses;
  const solved = Object.values(p.log || {});
  const solvedOk = solved.filter((x) => x.ok).length;
  const ratedHist = p.history || [];
  const ratedCount = ratedHist.length;
  const rd = Math.round(p.rating?.rd || 350);
  const pzProv = ratedCount < 10 || rd >= 110;
  const coachGames = state.coach?.games || 0;
  const rushRuns = (p.rushHistory || []).length;
  const lessonsDone = Object.values(state.lessons || {}).filter((x) => x.done).length;
  const lines = Object.values(state.openings || {}).reduce((n, c) => n + Object.values(c.lines || {}).filter((l) => l.seen).length, 0);
  const sinceDate = new Date(store.get('profile.createdAt') || Date.now()).toLocaleDateString();

  const pzStatSub = solved.length
    ? `${Math.round((solvedOk / solved.length) * 100)}% (${solvedOk} of ${solved.length} tried · all-time${solved.length < 10 ? ' · prov.' : ''})`
    : '0 attempted · all-time';

  body.append(
    h('div', { class: 'card me-hero' }, h('img', { src: '/icons/icon-192.png', width: 64, height: 64, style: { borderRadius: '14px' }, alt: '' }), h('div', { style: { flex: 1 } }, nameInput, h('div', { class: 'muted', style: { marginTop: '6px', fontSize: '13px' } }, `Training since ${sinceDate} · All-time & recent windows shown below`))),
    h('div', { class: 'section-title' }, 'Ratings & confidence'),
    h('div', { class: 'stat-grid' },
      statCard('Puzzle rating', ratedCount ? Math.round(p.rating?.r || 800) : '800', ratedCount ? `±${rd} RD · ${ratedCount} rated (all-time)${pzProv ? ' · Provisional' : ''}` : `Unrated start (±${rd} RD) · 0 rated`),
      statCard('Playing strength', strength || '—', strength ? `${eligGames.length} games (last 20)${eligGames.length < 10 ? ' · Provisional' : ''}` : `Need 3 games (${eligGames.length}/3 so far)`),
      statCard('Coach level', state.coach?.playRating || 800, `${coachGames} coach game${coachGames === 1 ? '' : 's'} (all-time)${coachGames < 5 ? ' · Provisional' : ''}`),
      statCard('Puzzle Rush', `${p.rush?.['3'] || 0} / ${p.rush?.['5'] || 0}`, `3m / 5m · surv. ${p.rush?.survival || 0} · ${rushRuns} run${rushRuns === 1 ? '' : 's'}`)),
    h('div', { class: 'section-title' }, `Puzzle rating history · ${ratedCount} rated`),
    h('div', { class: 'card' }, lineChart(ratedHist.map((x, i) => [i, x[1]]))),
    h('div', { class: 'section-title' }, 'Totals · All-time'),
    h('div', { class: 'stat-grid' },
      statCard('Games', games.length, `${wins}W ${losses}L ${draws}D · all-time`, () => navigate('/me/games')),
      statCard('Puzzles solved', `${solvedOk} / ${solved.length}`, pzStatSub, () => openPuzzleAttemptsSheet()),
      statCard('Lessons done', `${lessonsDone} / 180`, 'Coach curriculum · all-time'),
      statCard('Opening lines', lines, 'studied · all-time')),
  );

  const bots = await getJSON('/data/bots.json');
  if (bots) {
    const rows = bots.categories.map((cat) => {
      const ids = new Set(bots.bots.filter((b) => b.category === cat.id).map((b) => b.id));
      const gs = games.filter((g) => g.mode === 'bot' && ids.has(g.opp?.id));
      const w = gs.filter((g) => gameOutcome(g) === 'win').length;
      const l = gs.filter((g) => gameOutcome(g) === 'loss').length;
      return h('div', { class: 'list-item' }, h('div', null, h('div', { class: 'list-item-title' }, cat.name), h('div', { class: 'list-item-sub' }, `${cat.range ? `${cat.range[0]}–${cat.range[1]} · ` : ''}${gs.length} game${gs.length === 1 ? '' : 's'}`)), h('span', { class: 'spacer' }), h('span', { class: 'pill' }, `${w}W ${l}L ${gs.length - w - l}D`));
    });
    body.append(h('div', { class: 'section-title' }, 'Bots by category · All-time'), h('div', { class: 'list' }, rows));
  }
  const ach = achievementsFor({ ...state, games }, bots);
  body.append(h('div', { class: 'section-title' }, `Achievements · ${ach.filter((a) => a[1]).length}/${ach.length}`),
    h('div', { class: 'achievements' }, ach.map(([label, on]) => h('div', { class: `achievement${on ? ' on' : ''}` }, h('div', { class: 'medal' }, icon(on ? 'trophy' : 'lock', 22)), label))));
  body.append(
    h('div', { class: 'section-title' }, 'Contributing records'),
    h('div', { class: 'list' },
      h('a', { class: 'list-item', href: '#/me/games' },
        icon('clock', 20),
        h('div', { style: { flex: 1 } },
          h('div', { class: 'list-item-title' }, `Game archive (${games.length})`),
          h('div', { class: 'list-item-sub' }, 'Inspect every saved game, PGN, and Coach Review')),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18))),
      h('button', { class: 'list-item', type: 'button', style: { width: '100%', textAlign: 'left' }, onclick: () => openPuzzleAttemptsSheet() },
        icon('puzzle', 20),
        h('div', { style: { flex: 1 } },
          h('div', { class: 'list-item-title' }, `Puzzle attempts (${solvedOk}/${solved.length})`),
          h('div', { class: 'list-item-sub' }, 'Inspect contributing solved & missed attempts (all-time)')),
        h('span', { class: 'list-item-chevron' }, icon('chevron', 18)))));
}

function statCard(label, value, sub, onClick = null) {
  const attrs = onClick
    ? { class: 'card stat tap', type: 'button', style: { textAlign: 'left', width: '100%' }, onclick: onClick }
    : { class: 'card stat' };
  return h(onClick ? 'button' : 'div', attrs, h('span', { class: 'stat-value' }, String(value)), h('span', { class: 'stat-label' }, label), sub ? h('span', { class: 'stat-label' }, sub) : null);
}

function renderGames(root) {
  const { body } = frame(root, { title: 'Game archive', back: '/me' });
  let filter = 'all';
  const list = h('div', { class: 'list' });
  const draw = () => {
    const games = (store.get('games') || []).filter((g) => filter === 'all' || g.mode === filter);
    list.replaceChildren(...(games.length ? games.map((g) => {
      const row = gameRow(g);
      const more = h('button', { class: 'screen-header-btn', 'aria-label': 'More', onclick: (e) => { e.preventDefault(); e.stopPropagation(); actions(g); } }, icon('share', 18));
      row.querySelector('.list-item-chevron')?.replaceWith(more);
      return row;
    }) : [h('div', { class: 'list-item muted' }, 'No games yet.')]));
  };
  const actions = (g) => {
    const s = sheet({
      title: `${g.opp?.name || 'Game'} · ${new Date(g.ms).toLocaleString()}`,
      body: h('div', { class: 'stack' }, h('div', { class: 'muted' }, `${g.moves?.length || 0} plies · ${g.result} ${g.reason || ''}`)),
      actions: [
        { label: 'Copy PGN', kind: 'secondary', onClick: () => { copy(pgnOf(g), 'PGN copied'); s.close(); } },
        { label: 'Analyse', kind: 'secondary', onClick: () => { s.close(); navigate(`/analysis?moves=${encodeURIComponent((g.moves || []).join(' '))}${g.startFen ? `&fen=${encodeURIComponent(g.startFen)}` : ''}&orient=${g.color}`); } },
        { label: 'Delete', kind: 'danger', onClick: async () => { s.close(); if (await confirmDialog('Delete this game?', { ok: 'Delete' })) { store.removeGame(g.id); draw(); } } },
      ],
    });
  };
  const allGames = store.get('games') || [];
  const mistakeCta = allGames.length ? h('a', {
    class: 'card',
    href: '#/coach/weaknesses',
    style: { display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px' },
  },
  h('span', { class: 'coach-action-icon', style: { marginBottom: 0 } }, icon('target', 20)),
  h('div', { style: { flex: 1, minWidth: 0 } },
    h('div', { class: 'list-item-title' }, 'Train your recurring patterns'),
    h('div', { class: 'list-item-sub' }, 'Open Weakness Lab to practice fresh similar situations matched to your games')),
  h('span', { class: 'list-item-chevron' }, icon('chevron', 18))) : null;
  body.append(mistakeCta, h('div', { class: 'filter-row' }, segmented([
    { value: 'all', label: 'All' }, { value: 'friend', label: 'Friends' }, { value: 'bot', label: 'Bots' }, { value: 'coach', label: 'Coach' }, { value: 'opening', label: 'Openings' },
  ], filter, (v) => { filter = v; draw(); })), list);
  draw();
}

function renderSettings(root) {
  const { body } = frame(root, { title: 'Settings', back: '/' });
  const S = (k) => store.get(`settings.${k}`);
  const set = (k) => (v) => store.set(`settings.${k}`, v);
  // The release number is the `?v=N` on index.html's main.js, i.e. the version this device actually loaded.
  const appVersion = new URL(document.querySelector('script[type="module"][src*="/js/main.js"]')?.src || location.href).searchParams.get('v');

  const sampleText = 'Hi, I am Coach Elias. Nf3 develops smoothly toward the center, and O-O keeps your king safe.';
  const voiceSelect = h('select', { class: 'select', 'aria-label': 'Coach voice' });
  const fillVoices = () => {
    const list = voice.voices();
    const current = S('voiceName') || '';
    const neural = list.filter((v) => v.quality === 'neural');
    const device = list.filter((v) => v.quality !== 'neural');
    const groups = [
      h('option', { value: '', selected: !current }, 'Automatic — Elias (Fast HD Streaming)'),
      h('option', { value: 'device:auto', selected: current === 'device:auto' }, 'Instant — On-Device (0 ms, no buffering)'),
    ];
    if (neural.length) {
      groups.push(h('optgroup', { label: 'Fast Natural Neural Voices (HD)' },
        neural.map((v) => h('option', { value: v.id, selected: v.id === current }, `${v.name} · ${v.style}`))));
    }
    if (device.length) {
      groups.push(h('optgroup', { label: 'Specific On-Device Voices (0 ms)' },
        device.map((v) => h('option', { value: v.id, selected: v.id === current || v.name === current }, `${v.name} · ${v.lang}`))));
    }
    voiceSelect.replaceChildren(...groups);
  };
  fillVoices();
  setTimeout(fillVoices, 600);
  voiceSelect.addEventListener('change', () => {
    store.set('settings.voiceName', voiceSelect.value || null);
    voice.setVoice(voiceSelect.value || null);
  });

  const rateVal = h('span', { class: 'pill' }, `${(Number(S('voiceRate')) || 1).toFixed(2)}×`);
  const rate = h('input', { type: 'range', class: 'range', min: 0.75, max: 1.35, step: 0.05, value: S('voiceRate') || 1, 'aria-label': 'Speech rate' });
  rate.addEventListener('input', () => { rateVal.textContent = `${Number(rate.value).toFixed(2)}×`; });
  rate.addEventListener('change', () => { store.set('settings.voiceRate', Number(rate.value)); voice.setRate(Number(rate.value)); });

  const previewAvatar = avatar('/img/coach.svg', 42);
  const voicePill = coachVoicePill({ voice, store, getText: () => sampleText, label: 'Coach Elias · Preview' });
  const previewCard = h('div', { class: 'voice-preview', dataset: { coachInline: '1' } },
    previewAvatar,
    h('div', { class: 'voice-preview-text' }, voicePill.el, h('div', null, formatCoachText(sampleText))),
  );
  const unsubPreview = voice.subscribe((st) => {
    previewAvatar.classList.toggle('speaking', st.speaking && st.text === sampleText);
  });

  const COACH_LEVELS = [400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600, 2800, 3000, 3200];
  const curLevel = store.get('coach.playRating') || 800;
  const coachLevel = h('select', { class: 'select', 'aria-label': 'Play with Coach level' },
    [...new Set([...COACH_LEVELS, curLevel])].sort((a, b) => a - b)
      .map((r) => h('option', { value: r, selected: r === curLevel }, r >= 2900 ? `${r} · full engine strength` : String(r))));
  coachLevel.addEventListener('change', () => {
    store.update('coach', (c) => ({ games: 0, ...(c || {}), playRating: Number(coachLevel.value) }));
  });

  const THEMES = [
    { id: 'wood3d', label: 'Real 3D', l: '#e8cfa0', d: '#623820' },
    { id: 'green', label: 'Classic', l: '#ebecd0', d: '#739552' },
    { id: 'brown', label: 'Wood', l: '#f0d9b5', d: '#b58863' },
    { id: 'walnut', label: 'Walnut', l: '#e8d3b3', d: '#8a5a3c' },
    { id: 'blue', label: 'Slate', l: '#dee3e6', d: '#7d9ab0' },
    { id: 'grey', label: 'Stone', l: '#e2e2e0', d: '#868684' },
    { id: 'purple', label: 'Royal', l: '#f0eef7', d: '#8877b7' },
  ];
  const curTheme = S('boardTheme') || 'wood3d';
  const angleWrap = h('div', { class: 'stack', style: { gap: '6px' }, hidden: curTheme !== 'wood3d' },
    h('div', { class: 'field-label' }, '3D camera angle'),
    segmented([
      { value: 'low', label: 'Low' },
      { value: 'seated', label: 'Seated' },
      { value: 'top', label: 'Top' },
    ], S('board3dAngle') || 'seated', set('board3dAngle')),
    h('div', { class: 'muted', style: { fontSize: '12px', lineHeight: '1.38' } }, 'Hand-turned Staunton wood pieces with real-time satin lighting, sliding motion, and layered wooden ASMR audio.'));
  const swatchBtns = THEMES.map((t) => h('button', {
    class: `theme-swatch${curTheme === t.id ? ' active' : ''}`,
    type: 'button',
    onclick: () => {
      if (t.id !== 'wood3d') set('last2dBoardTheme')(t.id);
      set('boardTheme')(t.id);
      swatchBtns.forEach((b, idx) => b.classList.toggle('active', THEMES[idx].id === t.id));
      angleWrap.hidden = t.id !== 'wood3d';
    },
  },
  h('span', { class: `theme-swatch-sq${t.id === 'wood3d' ? ' is-3d' : ''}` },
    h('i', { style: { background: t.l } }), h('i', { style: { background: t.d } }),
    h('i', { style: { background: t.d } }), h('i', { style: { background: t.l } })),
  h('span', t.label)));

  body.append(
    h('div', { class: 'section-title' }, 'Appearance'),
    h('div', { class: 'card stack' },
      h('div', { class: 'field-label' }, 'Theme'),
      segmented([
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Soft Dark' },
        { value: 'auto', label: 'Auto' },
      ], S('theme') || 'light', set('theme')),
      h('div', { class: 'muted', style: { fontSize: '12.5px' } }, 'Warm Light is designed for effortless reading; Soft Dark uses gentle charcoal for night play.')),
    h('div', { class: 'section-title' }, 'Coach voice & visual text'),
    h('div', { class: 'card stack' },
      toggle('Speak coach comments aloud', S('voice') !== false, set('voice')),
      toggle('Show live coach captions', S('captions') !== false, set('captions')),
      h('div', { class: 'field-label' }, 'Voice'), voiceSelect,
      h('div', { class: 'field-label' }, h('span', 'Speaking speed'), rateVal), rate,
      previewCard,
      h('button', {
        class: 'btn btn-secondary',
        onclick: () => {
          voice.unlock();
          if (!voice.enabled) { store.set('settings.voice', true); voice.setEnabled(true); }
          voice.speak(sampleText, { inline: true });
        },
      }, icon('volume', 19), 'Test coach voice'),
      h('div', { class: 'muted', style: { fontSize: '12.5px', lineHeight: '1.42' } }, 'Uses natural neural HD voices when online (cached for instant replay) and falls back automatically to on-device speech offline. Visual text is always shown so you can train silently anytime.')),
    h('div', { class: 'section-title' }, 'Board'),
    h('div', { class: 'card stack' },
      h('div', { class: 'field-label' }, 'Board theme'),
      h('div', { class: 'theme-swatches' }, swatchBtns),
      angleWrap,
      toggle('Show coordinates', S('coords') !== false, set('coords')),
      toggle('Show legal moves', S('legal') !== false, set('legal')),
      toggle('Always promote to queen', !!S('autoQueen'), set('autoQueen')),
      toggle('Sound effects', S('sound') !== false, (v) => { set('sound')(v); sound.setEnabled(v); if (v) sound.play('move'); })),
    h('div', { class: 'section-title' }, 'Coach strength'),
    h('div', { class: 'card stack' },
      h('div', { class: 'field-label' }, 'Analysis strength'),
      segmented([
        { value: 'fast', label: 'Fast' },
        { value: 'strong', label: 'Strong' },
        { value: 'deep', label: 'Deep' },
      ], S('analysis') || 'strong', set('analysis')),
      h('div', { class: 'muted', style: { fontSize: '12.5px', lineHeight: '1.42' } }, 'How long Stockfish thinks before the coach judges your move, gives a hint or reviews a game. Fast answers instantly but misjudges more often. Strong (about a second per position) holds up in master-level games. Deep thinks longer still.'),
      h('div', { class: 'field-label' }, 'Play with Coach level'),
      coachLevel,
      h('div', { class: 'muted', style: { fontSize: '12.5px', lineHeight: '1.42' } }, 'Coach Elias starts from this rating and keeps adapting: +50 after a win, −40 after a loss. 2900 and above plays at full engine strength.')),
    h('div', { class: 'section-title' }, 'Game assists (defaults)'),
    h('div', { class: 'card stack' },
      toggle('Evaluation bar', S('evalBar') !== false, set('evalBar')),
      toggle('Move feedback (classification after each move)', S('moveFeedback') !== false, set('moveFeedback'))),
    h('div', { class: 'section-title' }, 'Arrows'),
    h('div', { class: 'card stack' },
      ARROW_PREFS.map(({ key, label }) => toggle(label, S(key) === true, set(key))),
      h('div', { class: 'muted', style: { fontSize: '12.5px', lineHeight: '1.42' } }, `${ARROW_LEGEND} These switches apply to every game except Challenge mode.`)),
    syncCard(),
    h('div', { class: 'section-title' }, 'Data'),
    h('div', { class: 'card stack' },
      h('button', { class: 'btn btn-secondary', onclick: () => copy(store.exportJSON(), 'Progress copied as JSON') }, 'Copy progress (JSON)'),
      h('button', { class: 'btn btn-secondary', onclick: importSheet }, 'Import progress'),
      h('button', { class: 'btn btn-danger', onclick: resetSheet }, 'Reset progress…')),
    h('div', { class: 'muted', style: { textAlign: 'center', fontSize: '12px', margin: '18px 0 6px' } }, `Chess Lab${appVersion ? ` v${appVersion}` : ''} · Stockfish 19 (GPLv3) · Puzzles & openings: Lichess open data (CC0)`),
  );

  return () => { voicePill.destroy(); unsubPreview(); };
}

function syncCard() {
  const card = h('div', { class: 'card stack' });
  const draw = () => {
    const status = store.syncStatus();
    if (store.signedIn()) {
      card.replaceChildren(
        h('div', { class: 'row' }, h('span', { class: `sync-dot ${status}` }), h('div', { class: 'list-item-title' }, status === 'error' ? 'Sync error — will retry' : status === 'syncing' ? 'Syncing…' : 'Progress backed up to your private cloud')),
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-secondary', style: { flex: 1 }, onclick: async () => { await store.syncNow(); draw(); const ok = store.syncStatus() === 'idle'; toast(ok ? 'Synced' : 'Sync failed — check your connection or sign-in', { kind: ok ? 'good' : 'bad' }); } }, icon('refresh', 18), 'Sync now'),
          h('button', { class: 'btn btn-ghost', onclick: () => { store.signOut(); draw(); } }, 'Sign out')));
    } else {
      const input = h('input', { class: 'text-input', type: 'password', placeholder: 'Owner access code', autocomplete: 'current-password' });
      card.replaceChildren(
        h('div', { class: 'muted', style: { fontSize: '13.5px' } }, 'Progress is saved on this device. Sign in with your access code to back it up and use it on other devices.'),
        input,
        h('button', { class: 'btn btn-primary', onclick: async () => {
          const ok = await store.signIn(input.value.trim());
          toast(ok ? 'Signed in — progress synced' : 'That access code was not recognised', { kind: ok ? 'good' : 'bad' });
          draw();
        } }, 'Sign in'));
    }
  };
  draw();
  return h('div', null, h('div', { class: 'section-title' }, 'Cloud backup'), card);
}

function importSheet() {
  const ta = h('textarea', { class: 'text-input', rows: 6, placeholder: 'Paste exported JSON' });
  const s = sheet({
    title: 'Import progress', body: ta,
    actions: [{ label: 'Import', kind: 'primary', onClick: async () => {
      if (!(await confirmDialog('Replace all current progress on this device with this backup? This cannot be undone.', { ok: 'Import' }))) return;
      try { store.importJSON(ta.value); toast('Progress imported', { kind: 'good' }); s.close(); } catch { toast('That is not valid exported progress', { kind: 'bad' }); }
    } }],
  });
}

function resetSheet() {
  const sections = [['puzzles', 'Puzzles'], ['games', 'Games'], ['bots', 'Bot records'], ['lessons', 'Lessons'], ['openings', 'Openings'], ['masters', 'Master games'], ['coach', 'Coach level']];
  const picked = new Set();
  const s = sheet({
    title: 'Reset progress',
    body: h('div', { class: 'stack' }, sections.map(([k, label]) => toggle(label, false, (v) => (v ? picked.add(k) : picked.delete(k))))),
    actions: [{ label: 'Reset selected', kind: 'danger', onClick: async () => {
      if (!picked.size) return;
      if (!(await confirmDialog(`Erase ${[...picked].join(', ')}? This cannot be undone.`, { ok: 'Erase' }))) return;
      const defaults = { puzzles: { rating: { r: 800, rd: 350, vol: 0.06 }, history: [], log: {}, failed: [], themes: {}, daily: {}, streak: { cur: 0, best: 0, last: null }, rush: { '3': 0, '5': 0, survival: 0 }, rushHistory: [] }, games: [], bots: {}, lessons: {}, openings: {}, masters: {}, coach: { playRating: 800, games: 0, lastLesson: null, assists: {} } };
      for (const k of picked) store.resetSection(k, defaults[k]);
      toast('Reset done');
      s.close();
    } }],
  });
}

export const routes = [
  { path: '/me', tab: 'home', title: 'Profile', render: renderMe },
  { path: '/me/games', tab: 'home', title: 'Game archive', render: renderGames },
  { path: '/settings', tab: 'home', title: 'Settings', render: renderSettings },
];
