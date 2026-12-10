// explorer.js — master-games opening tree (built from pgnmentor.com player
// collections, CC0) + per-legend opening books.
import { Chess } from '/js/vendor/chess.js';

const shardCache = new Map(); // hex -> Promise<{key: [[uci,n,w,d,b],...]}>
const legendCache = new Map(); // legendId -> Promise<{book:{...}}|null>
let metaPromise = null;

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

function loadShard(hex) {
  if (!shardCache.has(hex)) {
    shardCache.set(
      hex,
      fetch(`/data/explorer/${hex}.json`)
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}))
    );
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
  loadShard(shardHex(positionKey(fen)));
}

export async function lookup(fen) {
  const key = positionKey(fen);
  const data = await loadShard(shardHex(key));
  const rows = data[key];
  if (!rows) return null;
  const chess = new Chess(fen);
  const out = [];
  for (const [uci, n, w, d, b] of rows) {
    const san = uciToSan(chess, uci);
    if (san) out.push({ uci, san, n, w, d, b });
  }
  out.sort((a, b) => b.n - a.n);
  return out.length ? out : null;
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
      .then((r) => r.json())
      .catch(() => ({ games: 0, sources: [], maxPly: 0 }));
  }
  return metaPromise;
}
