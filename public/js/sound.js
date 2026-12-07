// /js/sound.js — synthesised WebAudio sound effects (no samples, no copyrighted audio).

let ctx = null;
let enabled = true;
let unlocked = false;
let masterGain = null;

function getCtx() {
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  masterGain = ctx.createGain();
  masterGain.gain.value = 0.9;
  masterGain.connect(ctx.destination);
  return ctx;
}

function now() {
  return ctx ? ctx.currentTime : 0;
}

/** A short percussive tone: oscillator with an exponential amplitude envelope. */
function tone({ freq, type = 'sine', dur = 0.09, gain = 0.5, delay = 0, slideTo = null, detune = 0 }) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
  if (detune) osc.detune.setValueAtTime(detune, t0);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.001), t0 + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(masterGain);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

/** Filtered noise burst — used for the percussive "click"/"snap" transient of moves & captures. */
function noiseBurst({ dur = 0.05, freq = 1200, q = 0.7, gain = 0.4, delay = 0, type = 'bandpass' }) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = c.createBufferSource();
  src.buffer = buf;
  const filt = c.createBiquadFilter();
  filt.type = type;
  filt.frequency.value = freq;
  filt.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  src.connect(filt).connect(g).connect(masterGain);
  src.start(t0);
  src.stop(t0 + dur + 0.01);
}

/** A wood-like click: low thud + bright noise snap, for a quiet move. */
function woodClick({ gain = 0.5, pitch = 1 } = {}) {
  tone({ freq: 220 * pitch, type: 'triangle', dur: 0.05, gain: gain * 0.6, slideTo: 140 * pitch });
  noiseBurst({ dur: 0.035, freq: 2200 * pitch, gain: gain * 0.5, q: 1.1 });
}

const PLAYERS = {
  move() {
    woodClick({ gain: 0.5 });
  },
  capture() {
    woodClick({ gain: 0.85, pitch: 1.15 });
    noiseBurst({ dur: 0.07, freq: 1400, gain: 0.5, q: 0.5, delay: 0.01 });
  },
  check() {
    tone({ freq: 700, type: 'square', dur: 0.09, gain: 0.3 });
    tone({ freq: 980, type: 'square', dur: 0.12, gain: 0.3, delay: 0.09 });
  },
  castle() {
    woodClick({ gain: 0.5 });
    woodClick({ gain: 0.4, pitch: 0.85 });
  },
  promote() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.14, gain: 0.3, delay: i * 0.06 }));
  },
  illegal() {
    tone({ freq: 140, type: 'sawtooth', dur: 0.12, gain: 0.25 });
  },
  correct() {
    tone({ freq: 587.33, type: 'sine', dur: 0.1, gain: 0.3 });
    tone({ freq: 880, type: 'sine', dur: 0.16, gain: 0.3, delay: 0.07 });
  },
  wrong() {
    tone({ freq: 180, type: 'sawtooth', dur: 0.22, gain: 0.28, slideTo: 90 });
  },
  start() {
    [392, 523.25, 659.25].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.13, gain: 0.28, delay: i * 0.08 }));
  },
  end() {
    [659.25, 523.25, 392].forEach((f, i) => tone({ freq: f, type: 'triangle', dur: 0.18, gain: 0.26, delay: i * 0.09 }));
  },
  notify() {
    tone({ freq: 880, type: 'sine', dur: 0.08, gain: 0.22 });
  },
  tick() {
    noiseBurst({ dur: 0.015, freq: 3200, gain: 0.18, q: 2 });
  },
};

export const sound = {
  play(kind) {
    if (!enabled) return;
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume();
    const fn = PLAYERS[kind];
    if (fn) fn();
  },
  setEnabled(v) {
    enabled = !!v;
  },
  unlock() {
    if (unlocked) return;
    unlocked = true;
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended') c.resume();
    // Play a silent buffer to fully unlock audio on iOS Safari.
    const buf = c.createBuffer(1, 1, c.sampleRate);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(masterGain);
    src.start(0);
  },
};

/** soundForMove(chessJsMove, inCheckAfter) → kind */
export function soundForMove(move, inCheckAfter) {
  if (!move) return 'move';
  const flags = move.flags || '';
  if (inCheckAfter) return 'check';
  if (flags.includes('k') || flags.includes('q')) return 'castle';
  if (flags.includes('p')) return 'promote';
  if (move.captured || flags.includes('c') || flags.includes('e')) return 'capture';
  return 'move';
}
