// explorer.js — master-games opening tree (built from pgnmentor.com player
// collections, CC0) + per-legend opening books + sample-qualified rate summaries.
import { Chess } from '/js/vendor/chess.js';

const shardCache = new Map(); // hex -> Promise<{ok: boolean, data: {key: [[uci,n,w,d,b],...]}}>
const legendCache = new Map(); // legendId -> Promise<{book:{...}}|null>
let metaPromise = null;

export const EXPLORER_MIN_GAMES_FLOOR = 20;
export const EXPLORER_MIN_SHARE = 0.04;
export const EXPLORER_MIN_POSITION_GAMES = 40;

export function positionKey(fen) {
  return fen.split(' ').slice(0, 3).join(' ');
}

export function fnv1a(str) {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(str);
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function shardHex(key) {
  return (fnv1a(key) & 255).toString(16).padStart(2, '0');
}

function loadShardEntry(hex) {
  if (!shardCache.has(hex)) {
    const job = fetch(`/data/explorer/${hex}.json`)
      .then(async (r) => {
        if (!r.ok) {
          shardCache.delete(hex);
          return { ok: false, data: {} };
        }
        return { ok: true, data: await r.json() };
      })
      .catch(() => {
        shardCache.delete(hex);
        return { ok: false, data: {} };
      });
    shardCache.set(hex, job);
  }
  return shardCache.get(hex);
}

function uciToSan(chess, uci) {
  const from = uci.slice(0, 2);
  const to = uci.slice(2, 4);
  const promotion = uci.length > 4 ? uci.slice(4) : undefined;
  try {
    const move = chess.move({ from, to, promotion });
    chess.undo();
    return move.san;
  } catch {
    return null;
  }
}

export function prefetch(fen) {
  if (!fen) return;
  loadShardEntry(shardHex(positionKey(fen)));
}

export async function lookupWithState(fen) {
  const key = positionKey(fen);
  const [shard, metaInfo] = await Promise.all([
    loadShardEntry(shardHex(key)),
    meta(),
  ]);
  if (!shard.ok) {
    return { status: 'unavailable', rows: null, meta: metaInfo };
  }
  const rawRows = shard.data?.[key];
  if (!rawRows) {
    return { status: 'empty', rows: null, meta: metaInfo };
  }
  const chess = new Chess(fen);
  const out = [];
  for (const [uci, n, w, d, b] of rawRows) {
    const san = uciToSan(chess, uci);
    if (san) out.push({ uci, san, n, w, d, b });
  }
  out.sort((a, b) => b.n - a.n);
  if (!out.length) return { status: 'empty', rows: null, meta: metaInfo };
  return { status: 'ok', rows: out, meta: metaInfo };
}

export async function lookup(fen) {
  const res = await lookupWithState(fen);
  return res.rows;
}

/**
 * Computes exact denominators, percentages, sample eligibility thresholds, and
 * qualified win-rate comparisons over an identical filtered/eligible population.
 * Suppresses superlatives whenever total games or eligible moves are too sparse.
 */
export function summarizeExplorer(rows, sideToMove = 'white', opts = {}) {
  const filter = opts.filter === 'eligible' ? 'eligible' : 'all';
  const minFloor = opts.minFloor ?? EXPLORER_MIN_GAMES_FLOOR;
  const minShare = opts.minShare ?? EXPLORER_MIN_SHARE;
  const minPositionGames = opts.minPositionGames ?? EXPLORER_MIN_POSITION_GAMES;
  const side = sideToMove === 'black' || sideToMove === 'b' ? 'black' : 'white';
  const sideLabel = side === 'white' ? 'White' : 'Black';

  const list = Array.isArray(rows) ? rows : [];
  const total = list.reduce((s, r) => s + (r.n || 0), 0);
  const minGames = Math.max(minFloor, Math.ceil(total * minShare));
  const minSharePct = Math.round(minShare * 100);

  const enriched = list.map((r, idx) => {
    const denom = (r.w || 0) + (r.d || 0) + (r.b || 0);
    const wRate = denom > 0 ? (r.w || 0) / denom : 0;
    const dRate = denom > 0 ? (r.d || 0) / denom : 0;
    const bRate = denom > 0 ? (r.b || 0) / denom : 0;
    const sideWins = side === 'white' ? (r.w || 0) : (r.b || 0);
    const sideRate = side === 'white' ? wRate : bRate;
    const sidePct1 = denom > 0 ? Number((sideRate * 100).toFixed(1)) : 0;
    const eligible = (r.n || 0) >= minGames && denom >= minGames;
    return {
      ...r,
      rank: idx + 1,
      denom,
      wRate,
      dRate,
      bRate,
      wPct: denom > 0 ? Math.round(wRate * 100) : 0,
      dPct: denom > 0 ? Math.round(dRate * 100) : 0,
      bPct: denom > 0 ? Math.round(bRate * 100) : 0,
      wPct1: denom > 0 ? Number((wRate * 100).toFixed(1)) : 0,
      dPct1: denom > 0 ? Number((dRate * 100).toFixed(1)) : 0,
      bPct1: denom > 0 ? Number((bRate * 100).toFixed(1)) : 0,
      sideWins,
      sideRate,
      sidePct: denom > 0 ? Math.round(sideRate * 100) : 0,
      sidePct1,
      shareRate: total > 0 ? (r.n || 0) / total : 0,
      sharePct: total > 0 ? Math.round(((r.n || 0) / total) * 100) : 0,
      sharePct1: total > 0 ? Number((((r.n || 0) / total) * 100).toFixed(1)) : 0,
      eligible,
      isLeader: false,
    };
  });

  const eligibleRows = enriched.filter((r) => r.eligible);
  const visibleRows = filter === 'eligible' ? eligibleRows : enriched;
  const topMove = visibleRows[0] || enriched[0] || null;

  let suppressReason = null;
  let leaders = [];
  let higherRawExcluded = [];
  if (!enriched.length) {
    suppressReason = 'empty';
  } else if (total < minPositionGames) {
    suppressReason = 'sparse_position';
  } else if (eligibleRows.length < 2) {
    suppressReason = 'fewer_than_two_eligible';
  } else {
    const sortedEligible = [...eligibleRows].sort((a, b) => b.sideRate - a.sideRate || b.n - a.n);
    const best = sortedEligible[0];
    if (!best || best.sideRate <= 0) {
      suppressReason = 'zero_wins';
    } else {
      // Moves sharing the exact same 1-decimal displayed percentage are treated as tied leaders.
      leaders = sortedEligible.filter((r) => r.sidePct1 === best.sidePct1);
      const leaderSans = new Set(leaders.map((r) => r.san));
      for (const r of enriched) {
        if (leaderSans.has(r.san)) r.isLeader = true;
      }
      higherRawExcluded = visibleRows
        .filter((r) => !r.eligible && r.denom > 0 && r.sidePct1 > best.sidePct1)
        .sort((a, b) => b.n - a.n);
    }
  }

  const thresholdLabel = `≥${minGames.toLocaleString()} games (${minSharePct}% share, min ${minFloor})`;
  let winRateText = '';
  if (leaders.length === 1) {
    const l = leaders[0];
    winRateText = `Among ${eligibleRows.length} moves with ${thresholdLabel}, ${l.san} has the highest ${sideLabel} win rate at ${l.sidePct1}% (${l.sideWins.toLocaleString()}/${l.denom.toLocaleString()}).`;
  } else if (leaders.length > 1) {
    const joined = leaders
      .slice(0, 3)
      .map((l) => `${l.san} (${l.sidePct1}%, ${l.sideWins.toLocaleString()}/${l.denom.toLocaleString()})`)
      .join(' and ');
    winRateText = `Among ${eligibleRows.length} moves with ${thresholdLabel}, ${joined} tie for the highest ${sideLabel} win rate.`;
  } else if (enriched.length > 0) {
    winRateText = `Sample too small for win-rate rankings (need ≥2 moves with ≥${minGames.toLocaleString()} games; ${eligibleRows.length} eligible of ${total.toLocaleString()} total).`;
  }

  if (leaders.length > 0 && filter === 'all' && higherRawExcluded.length > 0) {
    const ex = higherRawExcluded[0];
    winRateText += ` Rarer moves below ${minGames.toLocaleString()} games (e.g. ${ex.san} at ${ex.sidePct1}%, ${ex.sideWins.toLocaleString()}/${ex.denom.toLocaleString()}) are excluded as smaller samples.`;
  }

  let summaryText = '';
  if (topMove) {
    const mainBit = `In ${total.toLocaleString()} master games here, ${topMove.san} is the most played (${topMove.sharePct1}%, ${topMove.n.toLocaleString()}/${total.toLocaleString()}).`;
    summaryText = winRateText ? `${mainBit} ${winRateText}` : mainBit;
  }

  return {
    side,
    sideLabel,
    filter,
    total,
    minGames,
    minFloor,
    minShare,
    minSharePct,
    thresholdLabel,
    allRows: enriched,
    eligibleRows,
    visibleRows,
    topMove,
    leaders,
    higherRawExcluded,
    canCompareRates: leaders.length > 0,
    suppressReason,
    winRateText,
    summaryText,
  };
}

export async function legendBook(legendId, fen) {
  if (!legendCache.has(legendId)) {
    legendCache.set(
      legendId,
      fetch(`/data/legends/${legendId}.json`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    );
  }
  const data = await legendCache.get(legendId);
  if (!data || !data.book) return null;
  const rows = data.book[positionKey(fen)];
  if (!rows) return null;
  const chess = new Chess(fen);
  const out = [];
  for (const [uci, n] of rows) {
    const san = uciToSan(chess, uci);
    if (san) out.push({ uci, san, n });
  }
  out.sort((a, b) => b.n - a.n);
  return out.length ? out : null;
}

export async function meta() {
  if (!metaPromise) {
    metaPromise = fetch('/data/explorer/meta.json')
      .then((r) => (r.ok ? r.json() : { games: 0, sources: [], maxPly: 20 }))
      .catch(() => {
        metaPromise = null;
        return { games: 0, sources: [], maxPly: 20 };
      });
  }
  return metaPromise;
}
