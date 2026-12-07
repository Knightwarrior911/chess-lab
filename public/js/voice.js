// Coach voice: natural neural TTS (/api/tts backed by Microsoft Edge Neural voices)
// with iOS-reliable WebAudio playback, two-tier caching (memory + Cache API),
// seamless offline fallback to speechSynthesis, live speaking/caption state events,
// and comfortable reading-pace timing when audio is muted.

const PIECE_NAMES = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const PROMO_NAMES = { Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const PREMIUM_NAME_HINTS = [
  'natural', 'neural', 'premium', 'enhanced', 'siri',
  'daniel', 'arthur', 'samantha', 'ava', 'tom', 'serena', 'moira', 'karen', 'zoe', 'nicky', 'evan',
];

export const NEURAL_VOICES = [
  { id: 'en-US-AndrewMultilingualNeural', name: 'Elias (Warm American)', lang: 'en-US', quality: 'neural', style: 'Warm, natural coach' },
  { id: 'en-GB-RyanNeural', name: 'Arthur (British Coach)', lang: 'en-GB', quality: 'neural', style: 'Calm, articulate British' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian (Friendly Tutor)', lang: 'en-US', quality: 'neural', style: 'Approachable, conversational' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia (British Female)', lang: 'en-GB', quality: 'neural', style: 'Clear, warm British' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma (American Female)', lang: 'en-US', quality: 'neural', style: 'Bright, encouraging' },
  { id: 'en-AU-WilliamNeural', name: 'William (Australian)', lang: 'en-AU', quality: 'neural', style: 'Relaxed, engaging' },
];
export const DEFAULT_NEURAL_VOICE = NEURAL_VOICES[0].id;
const NEURAL_IDS = new Set(NEURAL_VOICES.map((v) => v.id));

// Classification badge glyphs (CONTRACT.md) and stray markdown — stripped, not read aloud.
const GLYPH_RE = /[!?★✓▤✕]+/g;
const MARKDOWN_RE = /[*_`~#]/g;
const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[NBRQK]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const hasSynthesis = typeof globalThis.speechSynthesis !== 'undefined';

const TTS_CACHE_NAME = 'chesslab-tts-v1';
const MEM_CACHE_MAX = 48;
const memCache = new Map(); // key -> ArrayBuffer
const inflightFetch = new Map(); // key -> Promise<ArrayBuffer|null>

let unlocked = false;
let enabled = true;
let captionsEnabled = true;
let rate = 1.0;
let selectedVoiceName = null; // null = auto neural, neural id, or device voice name

let audioCtx = null;
let activeSource = null;
let activeAudioEl = null;
let activeAbort = null;
let activeReadTimer = null;
let activeReadResolve = null;
let speakSeq = 0;
let neuralBackoffUntil = 0;

const listeners = new Set();
const history = []; // [{ id, text, ts, muted }]
const state = {
  id: 0,
  speaking: false,
  loading: false,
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
    try { fn(snap); } catch { /* listener error */ }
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

function getAudioCtx() {
  if (audioCtx) return audioCtx;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  try {
    audioCtx = new AC();
  } catch {
    return null;
  }
  return audioCtx;
}

function voiceScore(v) {
  const lang = (v.lang || '').toLowerCase();
  let score;
  if (lang.startsWith('en-gb')) score = 3;
  else if (lang.startsWith('en-us')) score = 2;
  else if (lang.startsWith('en')) score = 1;
  else return -1;
  const name = (v.name || '').toLowerCase();
  if (name.includes('natural') || name.includes('neural') || name.includes('premium')) score += 8;
  else if (name.includes('enhanced') || name.includes('siri')) score += 6;
  else if (PREMIUM_NAME_HINTS.some((hint) => name.includes(hint))) score += 4;
  return score;
}

function availableDeviceVoices() {
  if (!hasSynthesis) return [];
  return synth().getVoices() || [];
}

function pickDeviceVoice() {
  const list = availableDeviceVoices();
  if (!list.length) return null;
  if (selectedVoiceName && !NEURAL_IDS.has(selectedVoiceName)) {
    const raw = selectedVoiceName.startsWith('device:') ? selectedVoiceName.slice(7) : selectedVoiceName;
    const chosen = list.find((v) => v.name === raw);
    if (chosen) return chosen;
  }
  const ranked = list.map((v) => [v, voiceScore(v)]).filter(([, s]) => s >= 0);
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] || list[0];
}

function resolveNeuralVoice() {
  if (!selectedVoiceName) return DEFAULT_NEURAL_VOICE;
  if (NEURAL_IDS.has(selectedVoiceName)) return selectedVoiceName;
  if (selectedVoiceName.startsWith('neural:')) {
    const id = selectedVoiceName.slice(7);
    return NEURAL_IDS.has(id) ? id : DEFAULT_NEURAL_VOICE;
  }
  return null; // user explicitly chose a local device voice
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
    .replace(/—/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.replace(SAN_TOKEN_RE, (token) => spokenSan(token));
}

// --- Neural TTS fetch + cache -------------------------------------------

function hashKey(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + '-' + str.length;
}

function cacheKeyFor(voiceId, rateNum, text) {
  const r = Math.round((Number(rateNum) || 1) * 20) / 20;
  return `${voiceId}|${r.toFixed(2)}|${text}`;
}

function memGet(key) {
  if (!memCache.has(key)) return null;
  const val = memCache.get(key);
  memCache.delete(key);
  memCache.set(key, val);
  return val;
}

function memSet(key, buf) {
  memCache.set(key, buf);
  if (memCache.size > MEM_CACHE_MAX) {
    const oldest = memCache.keys().next().value;
    memCache.delete(oldest);
  }
}

async function diskGet(key) {
  if (typeof caches === 'undefined') return null;
  try {
    const c = await caches.open(TTS_CACHE_NAME);
    const res = await c.match(`/__tts_cache__/${hashKey(key)}`);
    return res ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

async function diskSet(key, buf) {
  if (typeof caches === 'undefined') return;
  try {
    const c = await caches.open(TTS_CACHE_NAME);
    await c.put(
      `/__tts_cache__/${hashKey(key)}`,
      new Response(buf.slice(0), { headers: { 'Content-Type': 'audio/mpeg' } }),
    );
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

async function fetchNeuralAudio(text, voiceId, rateNum, signal) {
  if (Date.now() < neuralBackoffUntil) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  const key = cacheKeyFor(voiceId, rateNum, text);
  const hit = memGet(key);
  if (hit) return hit;

  const diskHit = await diskGet(key);
  if (diskHit && diskHit.byteLength > 100) {
    memSet(key, diskHit);
    return diskHit;
  }

  if (!signal && inflightFetch.has(key)) return inflightFetch.get(key);

  const run = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5500);
    const onParentAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Chess-Request': '1',
        },
        body: JSON.stringify({ text, voice: voiceId, rate: rateNum }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        if (res.status >= 500 || res.status === 404) {
          neuralBackoffUntil = Date.now() + 20000;
        }
        return null;
      }
      const buf = await res.arrayBuffer();
      if (!buf || buf.byteLength < 100) return null;
      memSet(key, buf);
      diskSet(key, buf);
      return buf;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
      inflightFetch.delete(key);
    }
  })();

  if (!signal) inflightFetch.set(key, run);
  return run;
}

function stopPlaybackOnly() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch { /* ignore */ }
    activeAbort = null;
  }
  if (activeSource) {
    try {
      activeSource.onended = null;
      activeSource.stop();
      activeSource.disconnect();
    } catch { /* already stopped */ }
    activeSource = null;
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.onended = null;
      activeAudioEl.onerror = null;
      activeAudioEl.pause();
      if (activeAudioEl._blobUrl) URL.revokeObjectURL(activeAudioEl._blobUrl);
    } catch { /* ignore */ }
    activeAudioEl = null;
  }
  if (activeReadTimer) {
    clearTimeout(activeReadTimer);
    activeReadTimer = null;
    const r = activeReadResolve;
    activeReadResolve = null;
    r?.();
  }
  if (hasSynthesis) {
    try { synth().cancel(); } catch { /* ignore */ }
  }
}

async function playBuffer(buf, seq) {
  const ctx = getAudioCtx();
  if (ctx) {
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      const decoded = await ctx.decodeAudioData(buf.slice(0));
      if (seq !== speakSeq) return false;
      return await new Promise((resolve) => {
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(ctx.destination);
        activeSource = src;
        src.onended = () => {
          if (activeSource === src) activeSource = null;
          resolve(true);
        };
        src.start(0);
      });
    } catch {
      // Fall through to HTMLAudioElement if decodeAudioData fails.
    }
  }
  if (typeof Audio === 'undefined' || seq !== speakSeq) return false;
  return await new Promise((resolve) => {
    const blob = new Blob([buf], { type: 'audio/mpeg' });
    const url = URL.createObjectURL(blob);
    const el = new Audio(url);
    el._blobUrl = url;
    activeAudioEl = el;
    const done = (ok) => {
      if (activeAudioEl === el) activeAudioEl = null;
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    el.onended = () => done(true);
    el.onerror = () => done(false);
    el.play().catch(() => done(false));
  });
}

function playDeviceSpeech(spoken, seq) {
  if (!hasSynthesis || seq !== speakSeq) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      synth().cancel();
      const utter = new SpeechSynthesisUtterance(spoken);
      const chosen = pickDeviceVoice();
      if (chosen) utter.voice = chosen;
      utter.rate = rate;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        resolve(ok);
      };
      utter.onend = () => finish(true);
      utter.onerror = () => finish(false);
      synth().speak(utter);
    } catch {
      resolve(false);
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

  unlock() {
    if (unlocked) return;
    unlocked = true;
    const ctx = getAudioCtx();
    if (ctx) {
      try {
        if (ctx.state === 'suspended') ctx.resume();
        const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(ctx.destination);
        src.start(0);
      } catch { /* ignore */ }
    }
    if (hasSynthesis) {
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

  /** Quietly warm the cache for upcoming narration (lessons, demos, review). */
  prefetch(text) {
    if (!enabled || !text) return;
    const neuralId = resolveNeuralVoice();
    if (!neuralId) return;
    const spoken = speakable(text);
    if (!spoken) return;
    fetchNeuralAudio(spoken, neuralId, rate, null).catch(() => {});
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
    let played = false;

    if (neuralId) {
      const abort = new AbortController();
      activeAbort = abort;
      const key = cacheKeyFor(neuralId, rate, spoken);
      const cached = memGet(key);
      if (!cached) {
        state.loading = true;
        state.speaking = false;
        state.source = 'neural';
        emit();
      }
      const buf = cached || (await fetchNeuralAudio(spoken, neuralId, rate, abort.signal));
      if (activeAbort === abort) activeAbort = null;
      if (seq !== speakSeq) {
        onend?.();
        return;
      }
      if (buf) {
        state.loading = false;
        state.speaking = true;
        state.source = 'neural';
        emit();
        played = await playBuffer(buf, seq);
      }
    }

    if (!played && seq === speakSeq && enabled) {
      state.loading = false;
      state.speaking = true;
      state.source = 'device';
      emit();
      await playDeviceSpeech(spoken, seq);
    }

    if (seq === speakSeq) {
      state.loading = false;
      state.speaking = false;
      emit();
    }
    onend?.();
  },

  /**
   * Speak aloud when voice is ON (with a safe timeout bound), or pause for a comfortable
   * human reading pace when voice is muted so silent readers never miss auto-playing notes.
   */
  readPause(text, { inline = true, minMs = 1800, msPerWord = 310, maxMs = 7500, extraMs = 0 } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return Promise.resolve();
    if (enabled) {
      const bound = Math.max(3000, estimateReadMs(raw, { minMs: 2500, msPerWord: 440, maxMs: 14000 })) + extraMs;
      return Promise.race([
        voice.speak(raw, { inline }),
        new Promise((resolve) => setTimeout(resolve, bound)),
      ]);
    }
    // Emit text visually even when muted, then wait a cancellable reading pause.
    voice.speak(raw, { inline });
    const waitMs = estimateReadMs(raw, { minMs, msPerWord, maxMs }) + extraMs;
    return new Promise((resolve) => {
      activeReadResolve = resolve;
      activeReadTimer = setTimeout(() => {
        activeReadTimer = null;
        activeReadResolve = null;
        resolve();
      }, waitMs);
    });
  },

  stop() {
    speakSeq++;
    stopPlaybackOnly();
    if (state.speaking || state.loading) {
      state.speaking = false;
      state.loading = false;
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
      .sort((a, b) => voiceScore(b) - voiceScore(a))
      .map((v) => ({
        id: `device:${v.name}`,
        name: v.name,
        lang: v.lang,
        quality: voiceScore(v) >= 6 ? 'enhanced' : 'device',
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
    enabled = !!value;
    state.enabled = enabled;
    if (!enabled) voice.stop();
    emit();
  },

  setCaptions(value) {
    captionsEnabled = value !== false;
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
    try {
      recognizer.start();
    } catch {
      // Already running or blocked by the browser.
    }
    return () => {
      try {
        recognizer.stop();
      } catch {
        // Already stopped.
      }
    };
  },
};
