// glicko.js — Glicko-2 rating system (Glickman 2013) for puzzle ratings.
// Ratings are on the Glicko-1 scale: {r, rd, vol}. One update = one puzzle (rating period of one game),
// with the puzzle treated as the opponent. RD is clamped to [RD_MIN, RD_MAX].

const SCALE = 173.7178;
const TAU = 0.5;            // system constant: how fast volatility may change
const EPS = 0.000001;
export const RD_MIN = 50;
export const RD_MAX = 350;
const VOL_MAX = 0.1;
export const PUZZLE_RD = 80; // assumed RD of a puzzle's rating (lichess puzzle ratings are well established)
const DAY = 86400000;

const g = (phi) => 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
const E = (mu, muJ, phiJ) => 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));
const clampRd = (rd) => Math.min(RD_MAX, Math.max(RD_MIN, rd));

function normalize(p) {
  return { r: Number.isFinite(p?.r) ? p.r : 800, rd: clampRd(Number.isFinite(p?.rd) ? p.rd : RD_MAX), vol: Number.isFinite(p?.vol) ? Math.min(VOL_MAX, p.vol) : 0.06 };
}

/** Expected score (0..1) of `player` against an opponent rating. */
export function expected(player, oppR, oppRd = PUZZLE_RD) {
  const p = normalize(player);
  return E((p.r - 1500) / SCALE, (oppR - 1500) / SCALE, oppRd / SCALE);
}

/** RD grows back while inactive: one rating period per day without play (capped at RD_MAX). */
export function decay(player, lastMs, now = Date.now()) {
  const p = normalize(player);
  if (!lastMs || now <= lastMs) return p;
  const periods = Math.floor((now - lastMs) / DAY);
  if (periods <= 0) return p;
  const phi = p.rd / SCALE;
  return { ...p, rd: clampRd(Math.sqrt(phi * phi + periods * p.vol * p.vol) * SCALE) };
}

/**
 * Glicko-2 update after one result.
 * @param player {r, rd, vol}
 * @param oppR opponent (puzzle) rating
 * @param score 1 = win (solved), 0 = loss (failed), 0.5 = draw
 * @returns {r, rd, vol} new rating (r rounded to 0.01)
 */
export function update(player, oppR, score, { oppRd = PUZZLE_RD, tau = TAU } = {}) {
  const p = normalize(player);
  const mu = (p.r - 1500) / SCALE;
  const phi = p.rd / SCALE;
  const sigma = p.vol;
  const muJ = (oppR - 1500) / SCALE;
  const phiJ = oppRd / SCALE;

  const gJ = g(phiJ);
  const e = E(mu, muJ, phiJ);
  const v = 1 / (gJ * gJ * e * (1 - e));
  const delta = v * gJ * (score - e);

  // New volatility via the Illinois algorithm (step 5 of Glickman's paper).
  const a = Math.log(sigma * sigma);
  const f = (x) => {
    const ex = Math.exp(x);
    const d2 = phi * phi + v + ex;
    return (ex * (delta * delta - phi * phi - v - ex)) / (2 * d2 * d2) - (x - a) / (tau * tau);
  };
  let A = a;
  let B;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * tau) < 0 && k < 100) k++;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  for (let i = 0; i < 100 && Math.abs(B - A) > EPS; i++) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) { A = B; fA = fB; } else { fA /= 2; }
    B = C; fB = fC;
  }
  const newSigma = Math.min(VOL_MAX, Math.exp(A / 2));

  const phiStar = Math.sqrt(phi * phi + newSigma * newSigma);
  let newPhi = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const newMu = mu + newPhi * newPhi * gJ * (score - e);
  newPhi = clampRd(newPhi * SCALE) / SCALE;

  return {
    r: Math.round((newMu * SCALE + 1500) * 100) / 100,
    rd: Math.round(newPhi * SCALE * 100) / 100,
    vol: Math.round(newSigma * 1e6) / 1e6,
  };
}

/** Rating change (rounded) the player would get for a win and for a loss against oppR. */
export function preview(player, oppR, opts) {
  const p = normalize(player);
  return {
    win: Math.round(update(p, oppR, 1, opts).r - p.r),
    loss: Math.round(update(p, oppR, 0, opts).r - p.r),
  };
}
