// /js/sound.js — warm, tactile synthesised WebAudio chess sound effects (zero external samples).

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
  masterGain.gain.value = 0.85;
  masterGain.connect(ctx.destination);
  return ctx;
}

function tone({ freq, type = 'sine', dur = 0.09, gain = 0.4, delay = 0, slideTo = null }) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), t0 + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.001), t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(masterGain);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noiseBurst({ dur = 0.04, freq = 1400, q = 0.9, gain = 0.35, delay = 0, type = 'bandpass' }) {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.6);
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

/** Tactile wooden piece placement thud + crisp transient. */
function woodClick({ gain = 0.55, pitch = 1, delay = 0 } = {}) {
  tone({ freq: 195 * pitch, type: 'triangle', dur: 0.055, gain: gain * 0.65, slideTo: 105 * pitch, delay });
  noiseBurst({ dur: 0.032, freq: 1850 * pitch, gain: gain * 0.42, q: 1.2, delay });
}

const PLAYERS = {
  move() {
    woodClick({ gain: 0.52, pitch: 1.0 });
  },
  capture() {
    woodClick({ gain: 0.78, pitch: 1.12 });
    noiseBurst({ dur: 0.055, freq: 1150, gain: 0.45, q: 0.65, delay: 0.012 });
  },
  check() {
    // Crisp wooden knock + warm resonant chime (no harsh square buzzer).
    woodClick({ gain: 0.62, pitch: 1.18 });
    tone({ freq: 587.33, type: 'triangle', dur: 0.11, gain: 0.24, delay: 0.01 });
    tone({ freq: 880, type: 'sine', dur: 0.15, gain: 0.18, delay: 0.07 });
  },
  castle() {
    woodClick({ gain: 0.5, pitch: 1.05, delay: 0 });
    woodClick({ gain: 0.46, pitch: 0.88, delay: 0.085 });
  },
  promote() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) =>
      tone({ freq: f, type: 'sine', dur: 0.16, gain: 0.22, delay: i * 0.055 }));
  },
  illegal() {
    tone({ freq: 150, type: 'triangle', dur: 0.09, gain: 0.26, slideTo: 95 });
  },
  correct() {
    tone({ freq: 587.33, type: 'sine', dur: 0.12, gain: 0.24 });
    tone({ freq: 880, type: 'sine', dur: 0.18, gain: 0.24, delay: 0.075 });
  },
  wrong() {
    tone({ freq: 240, type: 'triangle', dur: 0.12, gain: 0.24, slideTo: 185 });
    tone({ freq: 175, type: 'triangle', dur: 0.16, gain: 0.22, slideTo: 130, delay: 0.08 });
  },
  start() {
    [392, 523.25, 659.25].forEach((f, i) => tone({ freq: f, type: 'sine', dur: 0.14, gain: 0.22, delay: i * 0.07 }));
  },
  end() {
    [659.25, 523.25, 392].forEach((f, i) => tone({ freq: f, type: 'sine', dur: 0.18, gain: 0.22, delay: i * 0.085 }));
  },
  notify() {
    tone({ freq: 784, type: 'sine', dur: 0.09, gain: 0.18 });
  },
  tick() {
    noiseBurst({ dur: 0.015, freq: 2800, gain: 0.16, q: 2.2 });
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
    const c = getCtx();
    if (!c) return;
    if (c.state === 'suspended') {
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
  const flags = move.flags || '';
  if (inCheckAfter) return 'check';
  if (flags.includes('k') || flags.includes('q')) return 'castle';
  if (flags.includes('p')) return 'promote';
  if (move.captured || flags.includes('c') || flags.includes('e')) return 'capture';
  return 'move';
}
