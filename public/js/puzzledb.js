// puzzledb.js — lichess puzzle database (CC0) sample.
// Puzzle = { id, fen, moves: [uci], rating, themes: [key], opening: string|null, popularity }

const BANDS = [];
for (let b = 400; b <= 3000; b += 100) BANDS.push(b);

let manifestPromise = null;
const bandCache = new Map(); // band -> Promise<Puzzle[]>
const themeBandCache = new Map(); // `${theme}|${band}` -> Promise<Puzzle[]>
const openingCache = new Map(); // slug -> Promise<Puzzle[]>
let dailyPromise = null;
const idCache = new Map(); // id -> Puzzle, populated as shards load

function bandOf(rating) {
  if (rating <= BANDS[0]) return BANDS[0];
  if (rating >= BANDS[BANDS.length - 1]) return BANDS[BANDS.length - 1];
  return Math.floor(rating / 100) * 100;
}

function bandsInRange(rating, spread) {
  const lo = bandOf(Math.max(BANDS[0], rating - spread));
  const hi = bandOf(Math.min(BANDS[BANDS.length - 1], rating + spread));
  return BANDS.filter((b) => b >= lo && b <= hi);
}

function rowToPuzzle(row) {
  const [id, fen, moves, rating, themes, opening, popularity] = row;
  return {
    id,
    fen,
    moves: moves ? moves.split(' ') : [],
    rating,
    themes: themes ? themes.split(' ') : [],
    opening: opening || null,
    popularity,
  };
}

async function fetchRows(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) return [];
    const rows = await r.json();
    const puzzles = rows.map(rowToPuzzle);
    for (const p of puzzles) idCache.set(p.id, p);
    return puzzles;
  } catch {
    return [];
  }
}

function loadBand(band) {
  if (!bandCache.has(band)) {
    bandCache.set(band, fetchRows(`/data/puzzles/rated/r${band}.json`));
  }
  return bandCache.get(band);
}

function loadThemeBand(theme, band) {
  const key = `${theme}|${band}`;
  if (!themeBandCache.has(key)) {
    themeBandCache.set(key, fetchRows(`/data/puzzles/themes/${theme}/r${band}.json`));
  }
  return themeBandCache.get(key);
}

function loadOpening(slug) {
  if (!openingCache.has(slug)) {
    openingCache.set(slug, fetchRows(`/data/puzzles/openings/${slug}.json`));
  }
  return openingCache.get(slug);
}

export async function manifest() {
  if (!manifestPromise) {
    manifestPromise = fetch('/data/puzzles/manifest.json')
      .then((r) => r.json())
      .catch(() => ({ total: 0, themes: [], bands: [], openings: [] }));
  }
  return manifestPromise;
}

function shuffled(arr, count) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, count);
}

export async function getPuzzles({ rating = 1200, spread = 100, theme = null, opening = null, count = 20, exclude = new Set() } = {}) {
  let pool = [];
  let curSpread = Math.max(50, spread);
  const MAX_SPREAD = 2000;

  for (let attempt = 0; attempt < 8; attempt++) {
    const bands = bandsInRange(rating, curSpread);
    let rows;
    if (opening) {
      rows = await loadOpening(opening);
      rows = rows.filter((p) => Math.abs(p.rating - rating) <= curSpread);
    } else if (theme) {
      // Only fetch bands that exist for this theme; if none fall in range, use the nearest one.
      const avail = (await manifest()).themes.find((t) => t.key === theme)?.bands;
      let use = avail ? bands.filter((b) => avail.includes(b)) : bands;
      if (avail && !use.length && avail.length) {
        use = [avail.reduce((a, b) => (Math.abs(b - rating) < Math.abs(a - rating) ? b : a))];
      }
      const chunks = await Promise.all(use.map((b) => loadThemeBand(theme, b)));
      rows = chunks.flat();
    } else {
      const chunks = await Promise.all(bands.map((b) => loadBand(b)));
      rows = chunks.flat();
    }
    pool = rows.filter((p) => !exclude.has(p.id) && Math.abs(p.rating - rating) <= curSpread);
    if (pool.length >= count || curSpread >= MAX_SPREAD) break;
    curSpread = Math.min(MAX_SPREAD, curSpread * 2);
  }

  return shuffled(pool, Math.min(count, pool.length));
}

export async function getPuzzle(id) {
  return idCache.get(id) || null;
}

export async function daily(dateISO) {
  if (!dailyPromise) {
    dailyPromise = fetchRows('/data/puzzles/daily.json');
  }
  const rows = await dailyPromise;
  if (!rows.length) return null;
  const dayIndex = Math.floor(Date.parse(`${dateISO}T00:00:00Z`) / 86400000);
  const i = ((dayIndex % rows.length) + rows.length) % rows.length;
  return rows[i];
}
