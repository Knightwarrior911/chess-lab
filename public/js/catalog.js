// catalog.js — every named opening (lichess chess-openings, CC0).
import { Chess } from '/js/vendor/chess.js';

let catalogPromise = null;
let positionIndexPromise = null;

function posKey3(fen) {
  return fen.split(' ').slice(0, 3).join(' ');
}

export async function loadCatalog() {
  if (!catalogPromise) {
    catalogPromise = fetch('/data/openings/catalog.json')
      .then((r) => r.json())
      .catch(() => []);
  }
  return catalogPromise;
}

async function positionIndex() {
  if (!positionIndexPromise) {
    positionIndexPromise = loadCatalog().then((catalog) => {
      const map = new Map();
      for (const e of catalog) {
        if (e.positionKey && !map.has(e.positionKey)) map.set(e.positionKey, e);
      }
      return map;
    });
  }
  return positionIndexPromise;
}

function isPrefix(prefix, arr) {
  if (prefix.length > arr.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== arr[i]) return false;
  }
  return true;
}

export async function identify(sanMoves) {
  const catalog = await loadCatalog();
  let best = null;
  for (const e of catalog) {
    if (isPrefix(e.moves, sanMoves)) {
      if (!best || e.moves.length > best.moves.length) best = e;
    }
  }
  if (best) return { eco: best.eco, name: best.name, ply: best.moves.length };

  // Transposition: replay the game and look up each reached position,
  // deepest first, against every catalog line's final position.
  const map = await positionIndex();
  const chess = new Chess();
  const keys = [];
  for (const san of sanMoves) {
    let move;
    try {
      move = chess.move(san);
    } catch {
      break;
    }
    if (!move) break;
    keys.push(posKey3(move.after));
  }
  for (let ply = keys.length; ply >= 1; ply--) {
    const e = map.get(keys[ply - 1]);
    if (e) return { eco: e.eco, name: e.name, ply };
  }
  return null;
}

export async function isBookPosition(fen) {
  const map = await positionIndex();
  return map.has(posKey3(fen));
}

export async function search(query) {
  const catalog = await loadCatalog();
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return catalog
    .filter((e) => e.name.toLowerCase().includes(q) || e.eco.toLowerCase() === q)
    .map((e) => ({ eco: e.eco, name: e.name, moves: e.moves }));
}
