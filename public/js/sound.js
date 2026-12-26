// /js/sound.js — ASMR tactile wooden chess Foley & physical-modeled audio engine.
// Zero external samples, zero network latency, pre-allocated pink noise buffer,
// warm master dynamics limiter so iPhone/iPad speakers stay lush without clipping.

let ctx = null;
let enabled = true;
let unlocked = false;
let masterGain = null;
let compressor = null;
let noiseBuf = null; // reusable 1.0s pink-ish velvet noise buffer (zero GC per move)
let brownBuf = null; // reusable 1.0s darker woody friction buffer

const PIECE_MASS = {
  k: 0.84, // deepest, heaviest weighted king
  q: 0.89,
  r: 0.95,
  b: 1.02,
  n: 1.06, // crisp carved horse tap
  p: 1.18, // lighter, brighter pawn click
};

function jitter(span = 0.045) {
  return 1 + (Math.random() * 2 - 1) * span;
}

function getCtx() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  masterGain = ctx.createGain();
  masterGain.gain.value = 0.92;
  // Soft warm limiter so double-knocks/captures sound rich on phone speakers and never clip.
  compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -10;
  compressor.knee.value = 12;
  compressor.ratio.value = 3.5;
  compressor.attack.value = 0.002;
  compressor.release.value = 0.09;
  masterGain.connect(compressor).connect(ctx.destination);
  buildNoiseBuffers(ctx);
  return ctx;
}

function buildNoiseBuffers(c) {
  const len = c.sampleRate;
  // Pink-weighted noise for natural felt/wood transients (much warmer than white noise).
  noiseBuf = c.createBuffer(1, len, c.sampleRate);
  const pd = noiseBuf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    pd[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.12;
    b6 = white * 0.115926;
  }
  // Brown-weighted noise for silky green-baize-felt-on-lacquered-wood sliding whisper.
  brownBuf = c.createBuffer(1, len, c.sampleRate);
  const bd = brownBuf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.045 * white) / 1.045;
    bd[i] = last * 2.8;
  }
}

function tone({ freq, type = 'sine', dur = 0.09, gain = 0.4, delay = 0, slideTo = null, attack = 0.0025 }) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(20, freq), t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(Math.max(gain, 0.001), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(masterGain);
  osc.start(t0);
  osc.stop(t0 + dur + 0.025);
}

function filteredNoise({
  buffer = noiseBuf, dur = 0.045, freq = 1400, freqEnd = null, q = 1.1,
  gain = 0.35, delay = 0, type = 'bandpass', attack = 0.002, peakAt = null,
}) {
  const c = getCtx();
  if (!c || !buffer) return;
  const t0 = c.currentTime + delay;
  const src = c.createBufferSource();
  src.buffer = buffer;
  // Random start offset so repeated moves never sound identical.
  const maxOff = Math.max(0, buffer.duration - dur - 0.05);
  const offset = Math.random() * maxOff;
  const filt = c.createBiquadFilter();
  filt.type = type;
  filt.frequency.setValueAtTime(freq, t0);
  if (freqEnd) filt.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), t0 + dur);
  filt.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  if (peakAt != null) {
    g.gain.linearRampToValueAtTime(Math.max(gain, 0.001), t0 + peakAt);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  } else {
    g.gain.linearRampToValueAtTime(Math.max(gain, 0.001), t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }
  src.connect(filt).connect(g).connect(masterGain);
  src.start(t0, offset, dur + 0.02);
}

/**
 * Multi-layer physical-modeled Staunton weighted wood placement:
 *  1) Crisp base rim contact tick
 *  2) Solid rosewood/boxwood body knock
 *  3) Hollow inlaid hardwood board cavity bloom (the ASMR warmth!)
 *  4) Optional micro-settle secondary rock (heavy piece edge settling 19ms later)
 */
function woodThock({ gain = 0.68, pitch = 1, delay = 0, settle = true, brightness = 1 } = {}) {
  const p = pitch * jitter(0.04);
  const b = brightness * jitter(0.07);

  // Layer 1: crisp rim-edge wood transient (no harsh metallic buzz)
  filteredNoise({
    buffer: noiseBuf, dur: 0.016, freq: 2450 * p * b, q: 1.5,
    gain: gain * 0.42, delay, attack: 0.0008,
  });

  // Layer 2: dense piece body knock (mid-wood formant)
  filteredNoise({
    buffer: noiseBuf, dur: 0.036, freq: 620 * p, freqEnd: 340 * p, q: 2.3,
    gain: gain * 0.64, delay, attack: 0.0015,
  });
  tone({
    freq: 310 * p, slideTo: 145 * p, type: 'triangle',
    dur: 0.048, gain: gain * 0.34, delay, attack: 0.0012,
  });

  // Layer 3: hollow walnut board box resonance (warm low thump + woody 2nd partial)
  tone({
    freq: 132 * p, slideTo: 86 * p, type: 'sine',
    dur: 0.095, gain: gain * 0.68, delay, attack: 0.0022,
  });
  tone({
    freq: 248 * p, slideTo: 192 * p, type: 'sine',
    dur: 0.062, gain: gain * 0.16, delay: delay + 0.002, attack: 0.003,
  });

  // Layer 4: subtle weighted felt rock/settle (~20ms after initial edge touch)
  if (settle) {
    const dt = 0.018 + Math.random() * 0.011;
    filteredNoise({
      buffer: noiseBuf, dur: 0.018, freq: 1450 * p, q: 1.7,
      gain: gain * 0.16, delay: delay + dt, attack: 0.001,
    });
    tone({
      freq: 118 * p, slideTo: 82 * p, type: 'sine',
      dur: 0.052, gain: gain * 0.14, delay: delay + dt, attack: 0.002,
    });
  }
}

/** Crisp wood-on-wood lateral collision clack (when two Staunton pieces strike). */
function woodClack({ gain = 0.65, pitch = 1, delay = 0 } = {}) {
  const p = pitch * jitter(0.05);
  // Two tight woody modes simulate turned hardwood spheres/barrels knocking together.
  filteredNoise({
    buffer: noiseBuf, dur: 0.022, freq: 1680 * p, q: 2.8,
    gain: gain * 0.56, delay, attack: 0.0007,
  });
  tone({
    freq: 940 * p, slideTo: 690 * p, type: 'triangle',
    dur: 0.028, gain: gain * 0.30, delay, attack: 0.0006,
  });
  tone({
    freq: 1840 * p, slideTo: 1410 * p, type: 'sine',
    dur: 0.019, gain: gain * 0.18, delay, attack: 0.0005,
  });
}

/** Velvety green-baize felt sliding smoothly across satin lacquered hardwood. */
function feltSlide({ dur = 0.14, gain = 0.24, delay = 0, speed = 1 } = {}) {
  const d = Math.max(0.055, Math.min(0.42, dur));
  const f0 = (620 + 260 * Math.min(speed, 2)) * jitter(0.08);
  const f1 = (940 + 220 * Math.min(speed, 2)) * jitter(0.08);
  filteredNoise({
    buffer: brownBuf, dur: d, freq: f0, freqEnd: f1, q: 0.85,
    gain: Math.min(0.36, gain * (0.75 + 0.15 * speed)), delay, peakAt: d * 0.42,
  });
  // Delicate micro-grain shimmer so you feel the wood pores under the felt pad.
  filteredNoise({
    buffer: noiseBuf, dur: d * 0.85, freq: 2150 * jitter(0.09), freqEnd: 1650, q: 1.9,
    gain: Math.min(0.11, gain * 0.24), delay: delay + d * 0.05, peakAt: d * 0.38,
  });
}

function piecePitch(piece) {
  if (!piece) return 1.0;
  const k = String(piece).toLowerCase().slice(-1);
  return PIECE_MASS[k] || 1.0;
}

const PLAYERS = {
  pickup(opts) {
    const p = piecePitch(opts?.piece);
    // Whisper-soft lift off the felt base.
    filteredNoise({
      buffer: brownBuf, dur: 0.036, freq: 980 * p, freqEnd: 1450 * p, q: 1.2,
      gain: 0.16, attack: 0.006,
    });
    filteredNoise({
      buffer: noiseBuf, dur: 0.014, freq: 2200 * p, q: 2.0,
      gain: 0.06, attack: 0.002,
    });
  },
  slide(opts) {
    const dist = opts?.dist ?? 2;
    const dur = (opts?.durMs ? opts.durMs / 1000 : 0.09 + Math.min(dist, 7) * 0.028);
    feltSlide({ dur, gain: 0.22, speed: Math.max(0.7, dist / 2.2) });
  },
  move(opts) {
    const p = piecePitch(opts?.piece);
    const isDrag = !!opts?.dragged;
    const dist = opts?.dist ?? 0;
    if (!isDrag && dist > 0) {
      feltSlide({ dur: 0.06 + Math.min(dist, 6) * 0.02, gain: 0.15, speed: Math.min(2, dist / 2) });
    }
    const landDelay = !isDrag && dist > 0 ? Math.min(0.065, 0.02 + dist * 0.008) : 0;
    woodThock({
      gain: isDrag ? 0.78 : 0.66,
      pitch: p,
      delay: landDelay,
      settle: !opts?.piece || p <= 1.06,
      brightness: isDrag ? 1.12 : 1.0,
    });
  },
  capture(opts) {
    const p = piecePitch(opts?.piece);
    // 1) Approach glide -> 2) Crisp wood-on-wood strike -> 3) Heavy commanding thock -> 4) Taken piece brushed aside.
    feltSlide({ dur: 0.055, gain: 0.16, speed: 1.4 });
    woodClack({ gain: 0.76, pitch: p * 1.08, delay: 0.006 });
    woodThock({ gain: 0.88, pitch: p * 0.94, delay: 0.032, settle: true, brightness: 1.15 });
    // Soft hollow knock of captured piece settling gently onto the wooden rail/tray.
    feltSlide({ dur: 0.075, gain: 0.13, delay: 0.088, speed: 0.9 });
    woodThock({ gain: 0.24, pitch: 1.24, delay: 0.162, settle: false, brightness: 0.85 });
  },
  check(opts) {
    const p = piecePitch(opts?.piece);
    woodThock({ gain: 0.78, pitch: p * 1.06, settle: true, brightness: 1.18 });
    // Subtle warm rosewood/brass fifth harmonic chime for tension without any arcade buzz.
    tone({ freq: 523.25, type: 'triangle', dur: 0.19, gain: 0.16, delay: 0.014, attack: 0.004 });
    tone({ freq: 783.99, type: 'sine', dur: 0.26, gain: 0.11, delay: 0.068, attack: 0.006 });
  },
  castle() {
    // Syncopated tournament double-thock: King settles heavy, Rook hops cleanly beside.
    feltSlide({ dur: 0.075, gain: 0.15, speed: 1.1 });
    woodThock({ gain: 0.70, pitch: 0.86, delay: 0.0, settle: true });
    feltSlide({ dur: 0.068, gain: 0.14, delay: 0.095, speed: 1.3 });
    woodThock({ gain: 0.64, pitch: 1.02, delay: 0.132, settle: true, brightness: 1.08 });
  },
  promote() {
    woodThock({ gain: 0.76, pitch: 0.88, settle: true, brightness: 1.1 });
    // Warm marimba-like wooden arpeggio
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
      tone({ freq: f, type: 'sine', dur: 0.22, gain: 0.16, delay: 0.025 + i * 0.052, attack: 0.003 });
      tone({ freq: f * 2, type: 'sine', dur: 0.09, gain: 0.04, delay: 0.025 + i * 0.052, attack: 0.002 });
    });
  },
  illegal() {
    // Soft muted double-bump on the wood edge.
    woodThock({ gain: 0.34, pitch: 0.74, settle: false, brightness: 0.62 });
    woodThock({ gain: 0.22, pitch: 0.68, delay: 0.075, settle: false, brightness: 0.56 });
  },
  correct() {
    tone({ freq: 587.33, type: 'sine', dur: 0.16, gain: 0.18, attack: 0.003 });
    tone({ freq: 880, type: 'sine', dur: 0.24, gain: 0.18, delay: 0.07, attack: 0.003 });
  },
  wrong() {
    tone({ freq: 235, type: 'triangle', dur: 0.13, gain: 0.2, slideTo: 182 });
    tone({ freq: 175, type: 'triangle', dur: 0.18, gain: 0.18, slideTo: 128, delay: 0.08 });
  },
  start() {
    // Warm welcoming triple wood-marimba swell.
    woodThock({ gain: 0.30, pitch: 0.96, settle: false, brightness: 0.85 });
    [392, 493.88, 587.33, 783.99].forEach((f, i) =>
      tone({ freq: f, type: 'sine', dur: 0.19, gain: 0.15, delay: 0.03 + i * 0.062 }));
  },
  end() {
    [659.25, 587.33, 523.25, 392].forEach((f, i) =>
      tone({ freq: f, type: 'sine', dur: 0.24, gain: 0.16, delay: i * 0.082 }));
  },
  notify() {
    tone({ freq: 784, type: 'sine', dur: 0.11, gain: 0.14 });
  },
  tick() {
    filteredNoise({ buffer: noiseBuf, dur: 0.013, freq: 2700, q: 2.3, gain: 0.15, attack: 0.0008 });
  },
};

let _lastMoveMeta = null; // auto-captured from soundForMove() so all callers get piece-weighted Foley!

export const sound = {
  play(kind, opts) {
    if (!enabled) return;
    const c = getCtx();
    if (!c) return;
    if (c.state !== 'running') {
      try { c.resume(); } catch { /* ignore */ }
    }
    const fn = PLAYERS[kind];
    if (!fn) return;
    let merged = opts;
    if (!merged && _lastMoveMeta && (Date.now() - _lastMoveMeta.ts) < 250) {
      merged = _lastMoveMeta;
      _lastMoveMeta = null;
    }
    fn(merged);
  },
  pickup(piece) {
    this.play('pickup', { piece });
  },
  slide(durMs, dist = 2) {
    this.play('slide', { durMs, dist });
  },
  setEnabled(v) {
    enabled = !!v;
  },
  unlock() {
    const c = getCtx();
    if (!c) return;
    if (c.state !== 'running') {
      try { c.resume(); } catch { /* ignore */ }
    }
    if (unlocked && c.state === 'running') return;
    try {
      const buf = c.createBuffer(1, 1, c.sampleRate);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(masterGain);
      src.start(0);
      if (c.state === 'running') unlocked = true;
    } catch { /* retry on next gesture */ }
  },
};

/** soundForMove(chessJsMove, inCheckAfter) → kind */
export function soundForMove(move, inCheckAfter) {
  if (!move) return 'move';
  const dist = (move.from && move.to)
    ? Math.hypot(move.from.charCodeAt(0) - move.to.charCodeAt(0), Number(move.from[1]) - Number(move.to[1]))
    : 0;
  _lastMoveMeta = { piece: move.piece || null, dist, ts: Date.now() };
  const flags = move.flags || '';
  if (inCheckAfter) return 'check';
  if (flags.includes('k') || flags.includes('q')) return 'castle';
  if (flags.includes('p')) return 'promote';
  if (move.captured || flags.includes('c') || flags.includes('e')) return 'capture';
  return 'move';
}
