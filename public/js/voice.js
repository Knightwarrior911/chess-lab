// Coach voice: low-latency streaming neural TTS (GET /api/tts) via a single unlocked
// HTMLAudioElement (synchronous play() inside user gestures + iOS media channel — works
// even with the iPhone silent switch on), native HTTP caching + prefetching, fast-fail
// gender-matched speechSynthesis fallback (with iOS WebKit cancel/speak fix), honest
// speaking/loading/blocked state events, and accurate autoplay sync.

const PIECE_NAMES = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const PROMO_NAMES = { Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };

export const NEURAL_VOICES = [
  { id: 'en-GB-RyanNeural', name: 'Elias (British Coach)', lang: 'en-GB', gender: 'male', quality: 'neural', style: 'Fast HD · Warm British' },
  { id: 'en-US-GuyNeural', name: 'Guy (Warm American)', lang: 'en-US', gender: 'male', quality: 'neural', style: 'Fast HD · Friendly US' },
  { id: 'en-US-ChristopherNeural', name: 'Christopher (Calm American)', lang: 'en-US', gender: 'male', quality: 'neural', style: 'Fast HD · Clear & steady' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia (British Female)', lang: 'en-GB', gender: 'female', quality: 'neural', style: 'HD · Clear British' },
  { id: 'en-US-JennyNeural', name: 'Jenny (American Female)', lang: 'en-US', gender: 'female', quality: 'neural', style: 'HD · Bright American' },
];
export const DEFAULT_NEURAL_VOICE = NEURAL_VOICES[0].id;
const NEURAL_BY_ID = new Map(NEURAL_VOICES.map((v) => [v.id, v]));
const LEGACY_VOICE_MAP = {
  'en-US-AndrewMultilingualNeural': 'en-US-GuyNeural',
  'en-US-BrianMultilingualNeural': 'en-US-ChristopherNeural',
  'en-US-EmmaMultilingualNeural': 'en-US-JennyNeural',
  'en-AU-WilliamNeural': 'en-GB-RyanNeural',
};

const MALE_VOICE_HINTS = [
  'daniel', 'arthur', 'oliver', 'aaron', 'alex', 'tom', 'evan', 'david', 'mark',
  'george', 'ryan', 'guy', 'andrew', 'brian', 'william', 'fred', 'gordon', 'rishi', 'lee', 'malcolm', 'james', 'nathan',
];
const FEMALE_VOICE_HINTS = [
  'samantha', 'zira', 'victoria', 'karen', 'moira', 'serena', 'tessa', 'susan',
  'hazel', 'ava', 'zoe', 'nicky', 'emma', 'sonia', 'aria', 'jenny', 'allison', 'fiona', 'kate', 'martha', 'sara', 'shelley',
];

// 44-byte silent PCM WAV (actual zeroes — NEVER mute the element, which caused silent playback races on iOS!).
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';

const GLYPH_RE = /[!?★✓▤✕]+/g;
const MARKDOWN_RE = /[*_`~#]/g;
const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[NBRQK]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const hasSynthesis = typeof globalThis.speechSynthesis !== 'undefined';

const prefetchedUrls = new Set();

let unlockedMedia = false;
let unlockedSynth = false;
let enabled = true;
let captionsEnabled = true;
let rate = 1.0;
let selectedVoiceName = null; // null = auto fast neural, 'device:auto' = instant 0ms on-device, neural id, or 'device:<name>'

let sharedAudio = null;
let activeAudioFinish = null;
let activeReadTimer = null;
let activeReadResolve = null;
let activeSynthTimer = null;
let speakSeq = 0;
let neuralBackoffUntil = 0;

const listeners = new Set();
const history = [];
const state = {
  id: 0,
  speaking: false,
  loading: false,
  blocked: false,
  enabled: true,
  captions: true,
  text: '',
  spoken: '',
  source: null, // 'neural' | 'device' | 'muted' | null
  inline: false,
  forceCaption: false,
};

function emit() {
  const snap = { ...state };
  for (const fn of listeners) {
    try { fn(snap); } catch { /* ignore */ }
  }
}

function pushHistory(text, muted) {
  if (!text) return;
  if (history[0]?.text === text && Date.now() - history[0].ts < 4000) return;
  history.unshift({ id: state.id, text, ts: Date.now(), muted });
  if (history.length > 16) history.length = 16;
}

function synth() {
  return globalThis.speechSynthesis;
}

function getSharedAudio() {
  if (sharedAudio) return sharedAudio;
  if (typeof Audio === 'undefined') return null;
  try {
    const el = new Audio();
    el.preload = 'auto';
    el.muted = false;
    el.volume = 1;
    el.setAttribute('playsinline', '');
    sharedAudio = el;
    return el;
  } catch {
    return null;
  }
}

function resolveNeuralVoice() {
  if (!selectedVoiceName) return DEFAULT_NEURAL_VOICE;
  const mapped = LEGACY_VOICE_MAP[selectedVoiceName] || selectedVoiceName;
  if (NEURAL_BY_ID.has(mapped)) return mapped;
  if (mapped.startsWith('neural:')) {
    const id = LEGACY_VOICE_MAP[mapped.slice(7)] || mapped.slice(7);
    return NEURAL_BY_ID.has(id) ? id : DEFAULT_NEURAL_VOICE;
  }
  return null; // user selected instant on-device voice
}

export function desiredGender() {
  const neuralId = resolveNeuralVoice();
  if (neuralId) return NEURAL_BY_ID.get(neuralId)?.gender || 'male';
  return 'male';
}

export function scoreDeviceVoice(v, gender = desiredGender()) {
  const lang = (v.lang || '').toLowerCase();
  let score;
  if (lang.startsWith('en-gb') || lang.startsWith('en-us')) score = 3;
  else if (lang.startsWith('en')) score = 1;
  else return -100;

  const name = (v.name || '').toLowerCase();
  const isMale = MALE_VOICE_HINTS.some((h) => name.includes(h));
  const isFemale = FEMALE_VOICE_HINTS.some((h) => name.includes(h));

  if (gender === 'male') {
    if (isMale) score += 12;
    else if (isFemale) score -= 10;
  } else if (gender === 'female') {
    if (isFemale) score += 12;
    else if (isMale) score -= 10;
  }

  if (name.includes('natural') || name.includes('neural') || name.includes('premium')) score += 6;
  else if (name.includes('enhanced') || name.includes('siri')) score += 4;
  return score;
}

function availableDeviceVoices() {
  if (!hasSynthesis) return [];
  return synth().getVoices() || [];
}

function pickDeviceVoice() {
  const list = availableDeviceVoices();
  if (!list.length) return null;
  if (selectedVoiceName && selectedVoiceName !== 'device:auto' && !NEURAL_BY_ID.has(selectedVoiceName) && !LEGACY_VOICE_MAP[selectedVoiceName]) {
    const raw = selectedVoiceName.startsWith('device:') ? selectedVoiceName.slice(7) : selectedVoiceName;
    const chosen = list.find((v) => v.name === raw);
    if (chosen) return chosen;
  }
  const gender = desiredGender();
  const ranked = list.map((v) => [v, scoreDeviceVoice(v, gender)]).filter(([, s]) => s > -50);
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] || list[0];
}

// --- SAN -> speech ------------------------------------------------------

export function spokenSan(san) {
  if (!san) return '';
  let s = String(san).trim();
  let suffix = '';
  if (s.endsWith('#')) {
    suffix = ' checkmate';
    s = s.slice(0, -1);
  } else if (s.endsWith('+')) {
    suffix = ' check';
    s = s.slice(0, -1);
  }
  if (s === 'O-O') return ('castles kingside' + suffix).trim();
  if (s === 'O-O-O') return ('castles queenside' + suffix).trim();

  let promo = '';
  const promoMatch = s.match(/=([QRBN])$/);
  if (promoMatch) {
    promo = ` promotes to ${PROMO_NAMES[promoMatch[1]]}`;
    s = s.slice(0, -promoMatch[0].length);
  }

  const pieceMatch = s.match(/^([NBRQK])/);
  const piece = pieceMatch ? PIECE_NAMES[pieceMatch[1]] : null;
  const rest = piece ? s.slice(1) : s;
  const parts = rest.split('x');
  let spoken;
  if (parts.length === 2) {
    const from = parts[0] ? `${piece ? piece + ' ' : ''}${parts[0]}`.trim() : piece;
    spoken = `${from || parts[0]} takes ${parts[1]}`;
  } else {
    spoken = piece ? `${piece} ${rest}` : rest;
  }
  return (spoken + promo + suffix).trim();
}

function speakable(text) {
  if (!text) return '';
  const cleaned = String(text)
    .replace(MARKDOWN_RE, '')
    .replace(GLYPH_RE, '')
    .replace(/\bvs\.?\b/gi, 'versus')
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\b1\/2-1\/2\b/g, 'a draw')
    .replace(/([+-])(\d+\.\d+)/g, (_, sign, num) => `${sign === '+' ? 'plus' : 'minus'} ${num}`)
    .replace(/—/g, ', ')
    .replace(/…/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.replace(SAN_TOKEN_RE, (token) => spokenSan(token));
}

function ttsStreamUrl(spoken, neuralId, rateNum) {
  const r = (Math.round((Number(rateNum) || 1) * 20) / 20).toFixed(2);
  return `/api/tts?t=${encodeURIComponent(spoken)}&v=${encodeURIComponent(neuralId)}&r=${r}`;
}

function stopPlaybackOnly() {
  if (activeSynthTimer) {
    clearTimeout(activeSynthTimer);
    activeSynthTimer = null;
  }
  if (activeAudioFinish) {
    const finish = activeAudioFinish;
    activeAudioFinish = null;
    finish('stopped');
  }
  if (sharedAudio) {
    try {
      sharedAudio.onplaying = null;
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
      sharedAudio.onloadedmetadata = null;
      sharedAudio.pause();
    } catch { /* ignore */ }
  }
  if (activeReadTimer) {
    clearTimeout(activeReadTimer);
    activeReadTimer = null;
    const r = activeReadResolve;
    activeReadResolve = null;
    r?.();
  }
  if (hasSynthesis) {
    try {
      if (synth().speaking || synth().pending) synth().cancel();
    } catch { /* ignore */ }
  }
}

/**
 * Streams MP3 directly from GET /api/tts into the persistent unlocked HTMLAudioElement.
 * Calls play() synchronously (preserves iOS gesture token!), starts audio on the first
 * chunk (~450ms), and returns 'ok' | 'blocked' | 'fallback' | 'stopped'.
 */
function playNeuralStream(url, seq, spoken) {
  const el = getSharedAudio();
  if (!el || seq !== speakSeq) return Promise.resolve('fallback');
  if (Date.now() < neuralBackoffUntil) return Promise.resolve('fallback');
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return Promise.resolve('fallback');

  return new Promise((resolve) => {
    let settled = false;
    let started = false;
    let startTimer = 0;
    let endTimer = 0;

    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(startTimer);
      clearTimeout(endTimer);
      if (activeAudioFinish === done) activeAudioFinish = null;
      el.onplaying = null;
      el.onended = null;
      el.onerror = null;
      el.onloadedmetadata = null;
      el.ondurationchange = null;
      if (result === 'fallback' || result === 'stopped') {
        try { el.pause(); } catch { /* ignore */ }
      }
      resolve(result);
    };

    activeAudioFinish = done;
    el.muted = false;
    el.volume = 1;
    el.src = url;

    // Safety net only: normal playback ends via `onended`. Base the fallback
    // on the text's own estimated reading time (generous margin) rather than
    // a fixed duration, so long narration is never cut off mid-sentence;
    // refresh it once the audio's real duration is known.
    const safetyMs = () => (Number.isFinite(el.duration) && el.duration > 0
      ? el.duration * 1000 + 5000
      : estimateReadMs(spoken, { minMs: 4000, msPerWord: 420, maxMs: 120000 }) + 5000);
    const armSafetyTimer = () => {
      clearTimeout(endTimer);
      endTimer = setTimeout(() => done('ok'), safetyMs());
    };

    el.onplaying = () => {
      if (settled || seq !== speakSeq) return;
      started = true;
      unlockedMedia = true;
      clearTimeout(startTimer);
      state.loading = false;
      state.speaking = true;
      state.blocked = false;
      state.source = 'neural';
      emit();
      armSafetyTimer();
    };

    el.onloadedmetadata = armSafetyTimer;
    el.ondurationchange = armSafetyTimer;

    el.onended = () => done('ok');
    el.onerror = () => {
      if (!started) neuralBackoffUntil = Date.now() + 6000;
      done('fallback');
    };

    // Fast-fail start watchdog: if streaming hasn't begun playing within 3.8s, hand off to instant device voice.
    startTimer = setTimeout(() => {
      if (!started) done('fallback');
    }, 3800);

    const p = el.play();
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        if (err && err.name === 'NotAllowedError') {
          done('blocked');
        } else {
          done('fallback');
        }
      });
    }
  });
}

function playDeviceSpeech(spoken, seq) {
  if (!hasSynthesis || seq !== speakSeq) return Promise.resolve('failed');
  return new Promise((resolve) => {
    let settled = false;
    let guard = 0;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      resolve(res);
    };

    const launch = () => {
      if (settled || seq !== speakSeq) return finish('stopped');
      try {
        const utter = new SpeechSynthesisUtterance(spoken);
        const chosen = pickDeviceVoice();
        if (chosen) utter.voice = chosen;
        utter.rate = rate;
        utter.onstart = () => {
          if (settled || seq !== speakSeq) return;
          state.loading = false;
          state.speaking = true;
          state.blocked = false;
          state.source = 'device';
          emit();
        };
        utter.onend = () => finish('ok');
        utter.onerror = (ev) => {
          if (ev?.error === 'not-allowed') finish('blocked');
          else finish('failed');
        };
        const maxWait = Math.max(4000, estimateReadMs(spoken, { minMs: 3500, msPerWord: 520, maxMs: 22000 }));
        guard = setTimeout(() => finish('ok'), maxWait);
        synth().speak(utter);
      } catch {
        finish('failed');
      }
    };

    // iOS Safari WebKit bug: calling synth.speak() synchronously right after synth.cancel()
    // silently swallows the utterance. Only cancel if active, and yield 50ms when cancelling.
    try {
      if (synth().speaking || synth().pending) {
        synth().cancel();
        activeSynthTimer = setTimeout(() => { activeSynthTimer = null; launch(); }, 50);
      } else {
        launch();
      }
    } catch {
      launch();
    }
  });
}

export function estimateReadMs(text, { minMs = 1800, msPerWord = 310, maxMs = 7500 } = {}) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(minMs, Math.min(maxMs, 900 + words * msPerWord));
}

// --- public API -----------------------------------------------------------

export const voice = {
  NEURAL_VOICES,

  /**
   * Unlocks the persistent HTMLAudioElement on iOS Safari using a 44-byte silent WAV
   * WITHOUT ever setting el.muted = true (eliminating the iOS silent-playback race!).
   */
  unlock() {
    if (!unlockedMedia && !state.speaking && !state.loading) {
      const el = getSharedAudio();
      if (el) {
        try {
          el.muted = false;
          el.volume = 1;
          el.src = SILENT_WAV;
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              unlockedMedia = true;
            }).catch(() => { /* will retry on next gesture */ });
          } else {
            unlockedMedia = true;
          }
        } catch { /* retry on next gesture */ }
      }
    }
    if (!unlockedSynth && hasSynthesis) {
      unlockedSynth = true;
      try {
        const utter = new SpeechSynthesisUtterance('');
        utter.volume = 0;
        synth().speak(utter);
      } catch { /* ignore */ }
    }
  },

  subscribe(fn) {
    listeners.add(fn);
    try { fn({ ...state }); } catch { /* ignore */ }
    return () => listeners.delete(fn);
  },

  get state() {
    return { ...state };
  },

  get history() {
    return history.slice();
  },

  /** Warms the browser HTTP cache for upcoming narration (lessons, demos, openings, review). */
  prefetch(text) {
    if (!enabled || !text) return;
    if (Date.now() < neuralBackoffUntil) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const neuralId = resolveNeuralVoice();
    if (!neuralId) return;
    const spoken = speakable(text);
    if (!spoken) return;
    const url = ttsStreamUrl(spoken, neuralId, rate);
    if (prefetchedUrls.has(url)) return;
    prefetchedUrls.add(url);
    if (prefetchedUrls.size > 80) {
      const first = prefetchedUrls.values().next().value;
      prefetchedUrls.delete(first);
    }
    fetch(url, { credentials: 'same-origin' }).catch(() => { prefetchedUrls.delete(url); });
  },

  async speak(text, { interrupt = true, onend, inline = false, forceCaption = false } = {}) {
    const raw = String(text || '').trim();
    const spoken = speakable(raw);
    if (!raw || !spoken) {
      onend?.();
      return;
    }

    if (interrupt) stopPlaybackOnly();
    const seq = ++speakSeq;

    state.id = seq;
    state.text = raw;
    state.spoken = spoken;
    state.inline = !!inline;
    state.forceCaption = !!forceCaption;
    state.enabled = enabled;
    state.captions = captionsEnabled;
    state.blocked = false;
    pushHistory(raw, !enabled);

    if (!enabled) {
      state.speaking = false;
      state.loading = false;
      state.source = 'muted';
      emit();
      onend?.();
      return;
    }

    const neuralId = resolveNeuralVoice();
    let result = 'fallback';

    if (neuralId) {
      state.loading = true;
      state.speaking = false;
      state.source = 'neural';
      emit();
      const url = ttsStreamUrl(spoken, neuralId, rate);
      result = await playNeuralStream(url, seq, spoken);
    }

    if (result === 'blocked' && seq === speakSeq) {
      state.loading = false;
      state.speaking = false;
      state.blocked = true;
      emit();
      onend?.();
      return;
    }

    if (result === 'fallback' && seq === speakSeq && enabled) {
      state.loading = false;
      state.speaking = false;
      state.source = 'device';
      emit();
      const devRes = await playDeviceSpeech(spoken, seq);
      if (devRes === 'blocked' && seq === speakSeq) {
        state.blocked = true;
      }
    }

    if (seq === speakSeq) {
      state.loading = false;
      state.speaking = false;
      emit();
    }
    onend?.();
  },

  async readPause(text, { inline = true, minMs = 1800, msPerWord = 310, maxMs = 7500, extraMs = 0 } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return;
    if (enabled) {
      const t0 = Date.now();
      await voice.speak(raw, { inline });
      // If autoplay was blocked before first user gesture, still give comfortable reading time!
      if (state.blocked || (Date.now() - t0 < 350 && state.text === raw)) {
        const waitMs = estimateReadMs(raw, { minMs, msPerWord, maxMs }) + extraMs;
        await new Promise((resolve) => {
          activeReadResolve = resolve;
          activeReadTimer = setTimeout(() => { activeReadTimer = null; activeReadResolve = null; resolve(); }, waitMs);
        });
      } else if (extraMs > 0 && state.text === raw) {
        await new Promise((resolve) => {
          activeReadResolve = resolve;
          activeReadTimer = setTimeout(() => { activeReadTimer = null; activeReadResolve = null; resolve(); }, extraMs);
        });
      }
      return;
    }
    voice.speak(raw, { inline });
    const waitMs = estimateReadMs(raw, { minMs, msPerWord, maxMs }) + extraMs;
    await new Promise((resolve) => {
      activeReadResolve = resolve;
      activeReadTimer = setTimeout(() => { activeReadTimer = null; activeReadResolve = null; resolve(); }, waitMs);
    });
  },

  stop() {
    speakSeq++;
    stopPlaybackOnly();
    if (state.speaking || state.loading || state.blocked) {
      state.speaking = false;
      state.loading = false;
      state.blocked = false;
      emit();
    }
  },

  dismissCaption() {
    state.text = '';
    state.forceCaption = false;
    emit();
  },

  get speaking() {
    return state.speaking || state.loading || (hasSynthesis && synth().speaking);
  },

  get enabled() {
    return enabled;
  },

  voices() {
    const neural = NEURAL_VOICES.map((v) => ({
      id: v.id,
      name: v.name,
      lang: v.lang,
      quality: 'neural',
      style: v.style,
    }));
    const device = availableDeviceVoices()
      .filter((v) => (v.lang || '').toLowerCase().startsWith('en'))
      .sort((a, b) => scoreDeviceVoice(b) - scoreDeviceVoice(a))
      .map((v) => ({
        id: `device:${v.name}`,
        name: v.name,
        lang: v.lang,
        quality: scoreDeviceVoice(v) >= 12 ? 'enhanced' : 'device',
        style: 'On-device offline',
      }));
    return [...neural, ...device];
  },

  setVoice(name) {
    selectedVoiceName = name || null;
  },

  setRate(r) {
    rate = Math.max(0.7, Math.min(1.4, Number(r) || 1.0));
  },

  setEnabled(value) {
    const next = !!value;
    if (next === enabled) return;
    enabled = next;
    state.enabled = enabled;
    if (!enabled) voice.stop();
    emit();
  },

  setCaptions(value) {
    const next = value !== false;
    if (next === captionsEnabled) return;
    captionsEnabled = next;
    state.captions = captionsEnabled;
    emit();
  },

  canListen: !!SpeechRecognitionImpl,

  listen({ onResult, onEnd } = {}) {
    if (!SpeechRecognitionImpl) {
      onEnd?.();
      return () => {};
    }
    const recognizer = new SpeechRecognitionImpl();
    recognizer.continuous = true;
    recognizer.interimResults = true;
    recognizer.lang = 'en-US';
    recognizer.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      onResult?.(result[0].transcript.trim(), result.isFinal);
    };
    recognizer.onend = () => onEnd?.();
    try { recognizer.start(); } catch { /* ignore */ }
    return () => {
      try { recognizer.stop(); } catch { /* ignore */ }
    };
  },
};
