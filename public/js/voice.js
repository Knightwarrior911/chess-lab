// Coach voice: natural neural TTS (/api/tts backed by Microsoft Edge Neural voices)
// using a single unlocked HTMLAudioElement (iOS media-channel safe — plays even when
// the iPhone silent switch is on, stays unlocked across async fetches!), two-tier caching
// (memory + Cache API), prefetching, gender-matched offline speechSynthesis fallback,
// live speaking/caption state events, and accurate autoplay sync (never cuts off speech).

const PIECE_NAMES = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const PROMO_NAMES = { Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };

export const NEURAL_VOICES = [
  { id: 'en-US-AndrewMultilingualNeural', name: 'Elias (Warm American)', lang: 'en-US', gender: 'male', quality: 'neural', style: 'Warm, natural coach' },
  { id: 'en-GB-RyanNeural', name: 'Arthur (British Coach)', lang: 'en-GB', gender: 'male', quality: 'neural', style: 'Calm, articulate British' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian (Friendly Tutor)', lang: 'en-US', gender: 'male', quality: 'neural', style: 'Approachable, conversational' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia (British Female)', lang: 'en-GB', gender: 'female', quality: 'neural', style: 'Clear, warm British' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma (American Female)', lang: 'en-US', gender: 'female', quality: 'neural', style: 'Bright, encouraging' },
  { id: 'en-AU-WilliamNeural', name: 'William (Australian)', lang: 'en-AU', gender: 'male', quality: 'neural', style: 'Relaxed, engaging' },
];
export const DEFAULT_NEURAL_VOICE = NEURAL_VOICES[0].id;
const NEURAL_BY_ID = new Map(NEURAL_VOICES.map((v) => [v.id, v]));

// Gender hints so offline speechSynthesis fallback never flips Coach Elias from man to woman.
const MALE_VOICE_HINTS = [
  'daniel', 'arthur', 'oliver', 'aaron', 'alex', 'tom', 'evan', 'david', 'mark',
  'george', 'ryan', 'guy', 'andrew', 'brian', 'william', 'fred', 'gordon', 'rishi', 'lee', 'malcolm', 'james', 'nathan',
];
const FEMALE_VOICE_HINTS = [
  'samantha', 'zira', 'victoria', 'karen', 'moira', 'serena', 'tessa', 'susan',
  'hazel', 'ava', 'zoe', 'nicky', 'emma', 'sonia', 'aria', 'jenny', 'allison', 'fiona', 'kate', 'martha', 'sara', 'shelley',
];

// Tiny 44-byte silent PCM WAV data URI used once inside a user gesture to unlock
// the persistent HTMLAudioElement on iOS Safari so later async MP3 plays always succeed.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAESsAACJWAAACABAAZGF0YQAAAAA=';

const GLYPH_RE = /[!?★✓▤✕]+/g;
const MARKDOWN_RE = /[*_`~#]/g;
const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[NBRQK]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const hasSynthesis = typeof globalThis.speechSynthesis !== 'undefined';

const TTS_CACHE_NAME = 'chesslab-tts-v1';
const MEM_CACHE_MAX = 64;
const memCache = new Map(); // key -> ArrayBuffer
const inflightFetch = new Map(); // key -> Promise<ArrayBuffer|null>

let unlockedMedia = false;
let unlockedSynth = false;
let enabled = true;
let captionsEnabled = true;
let rate = 1.0;
let selectedVoiceName = null;

// Single persistent HTMLAudioElement (reused across all utterances for iOS Safari reliability).
let sharedAudio = null;
let sharedBlobUrl = null;
let activeAudioFinish = null;
let audioCtx = null;
let activeSource = null;
let activeAbort = null;
let activeReadTimer = null;
let activeReadResolve = null;
let speakSeq = 0;
let neuralBackoffUntil = 0;

const listeners = new Set();
const history = [];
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
    el.setAttribute('playsinline', '');
    sharedAudio = el;
    return el;
  } catch {
    return null;
  }
}

function getAudioCtx() {
  if (audioCtx) return audioCtx;
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return null;
  try { audioCtx = new AC(); } catch { return null; }
  return audioCtx;
}

function resolveNeuralVoice() {
  if (!selectedVoiceName) return DEFAULT_NEURAL_VOICE;
  if (NEURAL_BY_ID.has(selectedVoiceName)) return selectedVoiceName;
  if (selectedVoiceName.startsWith('neural:')) {
    const id = selectedVoiceName.slice(7);
    return NEURAL_BY_ID.has(id) ? id : DEFAULT_NEURAL_VOICE;
  }
  return null;
}

export function desiredGender() {
  const neuralId = resolveNeuralVoice();
  if (neuralId) return NEURAL_BY_ID.get(neuralId)?.gender || 'male';
  return 'male';
}

export function scoreDeviceVoice(v, gender = desiredGender()) {
  const lang = (v.lang || '').toLowerCase();
  let score;
  if (lang.startsWith('en-us')) score = 3;
  else if (lang.startsWith('en-gb')) score = 3;
  else if (lang.startsWith('en')) score = 1;
  else return -100;

  const name = (v.name || '').toLowerCase();
  const isMale = MALE_VOICE_HINTS.some((h) => name.includes(h));
  const isFemale = FEMALE_VOICE_HINTS.some((h) => name.includes(h));

  // Keep Coach Elias's gender consistent when offline fallback triggers.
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
  if (selectedVoiceName && !NEURAL_BY_ID.has(selectedVoiceName)) {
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
  } catch { /* ignore */ }
}

async function fetchOnce(text, voiceId, rateNum, signal, timeoutMs = 9500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onParentAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetch('/api/tts', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Chess-Request': '1' },
      body: JSON.stringify({ text, voice: voiceId, rate: rateNum }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, status: res.status, buf: null };
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 100) return { ok: false, status: 503, buf: null };
    return { ok: true, status: 200, buf };
  } catch {
    return { ok: false, status: 0, buf: null };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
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

  if (inflightFetch.has(key)) return inflightFetch.get(key);

  const run = (async () => {
    try {
      let r = await fetchOnce(text, voiceId, rateNum, signal, 9500);
      if (!r.ok && !signal?.aborted && (r.status === 0 || r.status >= 500)) {
        // One quick retry on transient serverless cold-start or Edge TTS hiccup.
        r = await fetchOnce(text, voiceId, rateNum, signal, 8000);
      }
      if (!r.ok) {
        if (!signal?.aborted && (r.status >= 500 || r.status === 404)) {
          neuralBackoffUntil = Date.now() + 6000;
        }
        return null;
      }
      memSet(key, r.buf);
      diskSet(key, r.buf);
      return r.buf;
    } finally {
      inflightFetch.delete(key);
    }
  })();

  inflightFetch.set(key, run);
  return run;
}

function stopPlaybackOnly() {
  if (activeAbort) {
    try { activeAbort.abort(); } catch { /* ignore */ }
    activeAbort = null;
  }
  if (activeAudioFinish) {
    const finish = activeAudioFinish;
    activeAudioFinish = null;
    finish(false);
  }
  if (sharedAudio) {
    try {
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
      sharedAudio.pause();
      sharedAudio.currentTime = 0;
    } catch { /* ignore */ }
  }
  if (sharedBlobUrl) {
    try { URL.revokeObjectURL(sharedBlobUrl); } catch { /* ignore */ }
    sharedBlobUrl = null;
  }
  if (activeSource) {
    try {
      activeSource.onended = null;
      activeSource.stop();
      activeSource.disconnect();
    } catch { /* ignore */ }
    activeSource = null;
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

/**
 * Plays MP3 bytes using the persistent unlocked HTMLAudioElement first (iOS Safari
 * media channel — audible even when the hardware mute switch is on!), falling back
 * to WebAudio AudioContext if HTMLAudioElement playback is blocked.
 */
async function playBuffer(buf, seq) {
  const el = getSharedAudio();
  if (el && seq === speakSeq) {
    const ok = await new Promise((resolve) => {
      let settled = false;
      let watchdog = 0;
      const done = (val) => {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        if (activeAudioFinish === done) activeAudioFinish = null;
        el.onended = null;
        el.onerror = null;
        el.onloadedmetadata = null;
        if (sharedBlobUrl) {
          URL.revokeObjectURL(sharedBlobUrl);
          sharedBlobUrl = null;
        }
        resolve(val);
      };
      activeAudioFinish = done;
      if (sharedBlobUrl) URL.revokeObjectURL(sharedBlobUrl);
      const blob = new Blob([buf], { type: 'audio/mpeg' });
      sharedBlobUrl = URL.createObjectURL(blob);
      el.src = sharedBlobUrl;
      el.onloadedmetadata = () => {
        const durMs = Number.isFinite(el.duration) && el.duration > 0 ? el.duration * 1000 : 12000;
        clearTimeout(watchdog);
        watchdog = setTimeout(() => done(true), durMs + 3000);
      };
      el.onended = () => done(true);
      el.onerror = () => done(false);
      watchdog = setTimeout(() => done(false), 16000);
      const p = el.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => done(false));
      }
    });
    if (ok || seq !== speakSeq) return ok;
  }

  // Secondary path: WebAudio decodeAudioData
  const ctx = getAudioCtx();
  if (ctx && seq === speakSeq) {
    try {
      if (ctx.state === 'suspended') await ctx.resume();
      const decoded = await ctx.decodeAudioData(buf.slice(0));
      if (seq !== speakSeq) return false;
      return await new Promise((resolve) => {
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(ctx.destination);
        activeSource = src;
        const guard = setTimeout(() => {
          if (activeSource === src) activeSource = null;
          resolve(true);
        }, (decoded.duration || 8) * 1000 + 2000);
        src.onended = () => {
          clearTimeout(guard);
          if (activeSource === src) activeSource = null;
          resolve(true);
        };
        src.start(0);
      });
    } catch {
      return false;
    }
  }
  return false;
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
      const maxWait = Math.max(4000, estimateReadMs(spoken, { minMs: 3500, msPerWord: 520, maxMs: 22000 }));
      const guard = setTimeout(() => finish(true), maxWait);
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(guard);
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

  /**
   * Call inside user gestures (touchstart/touchend/click). Safe to call repeatedly:
   * once iOS confirms play() succeeded on the silent WAV, stops re-priming.
   */
  unlock() {
    if (!unlockedMedia) {
      const el = getSharedAudio();
      if (el && !state.speaking && !state.loading) {
        try {
          el.src = SILENT_WAV;
          el.muted = true;
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              el.pause();
              el.muted = false;
              unlockedMedia = true;
            }).catch(() => {
              el.muted = false;
            });
          } else {
            el.muted = false;
            unlockedMedia = true;
          }
        } catch { /* will retry on next tap */ }
      }
    }
    const ctx = getAudioCtx();
    if (ctx && ctx.state === 'suspended') {
      try { ctx.resume(); } catch { /* ignore */ }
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

  /** Quietly warm the cache for upcoming narration (lessons, demos, openings, review). */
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
   * Speaks aloud when voice is ON and waits until playback genuinely finishes (never
   * cuts off Coach Elias mid-sentence while buffering!). When voice is muted, pauses
   * for a comfortable cancellable human reading duration.
   */
  async readPause(text, { inline = true, minMs = 1800, msPerWord = 310, maxMs = 7500, extraMs = 0 } = {}) {
    const raw = String(text || '').trim();
    if (!raw) return;
    if (enabled) {
      // Wait for speak() itself (which already has per-stage network + audio-duration watchdogs).
      await voice.speak(raw, { inline });
      if (extraMs > 0 && state.text === raw) {
        await new Promise((resolve) => {
          activeReadResolve = resolve;
          activeReadTimer = setTimeout(() => {
            activeReadTimer = null;
            activeReadResolve = null;
            resolve();
          }, extraMs);
        });
      }
      return;
    }
    voice.speak(raw, { inline });
    const waitMs = estimateReadMs(raw, { minMs, msPerWord, maxMs }) + extraMs;
    await new Promise((resolve) => {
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
    try { recognizer.start(); } catch { /* ignore */ }
    return () => {
      try { recognizer.stop(); } catch { /* ignore */ }
    };
  },
};
