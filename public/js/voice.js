// Coach voice: speechSynthesis wrapper (best English voice, iOS gesture
// unlock, interrupt/queue) + webkitSpeechRecognition listening, plus the
// SAN -> speech and markdown/glyph stripping used to read coach text aloud.

const PIECE_NAMES = { N: 'knight', B: 'bishop', R: 'rook', Q: 'queen', K: 'king' };
const PROMO_NAMES = { Q: 'queen', R: 'rook', B: 'bishop', N: 'knight' };
const PREMIUM_NAME_HINTS = [
  'daniel', 'arthur', 'samantha', 'ava', 'tom', 'serena', 'moira', 'karen',
  'zoe', 'nicky', 'evan', 'siri', 'premium', 'enhanced',
];
// Classification badge glyphs (CONTRACT.md) and stray markdown — stripped, not read aloud.
const GLYPH_RE = /[!?★✓▤✕]+/g;
const MARKDOWN_RE = /[*_`~#]/g;
const SAN_TOKEN_RE = /\b(?:O-O-O|O-O|[NBRQK]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)\b/g;

const SpeechRecognitionImpl = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
const hasSynthesis = typeof globalThis.speechSynthesis !== 'undefined';

let unlocked = false;
let enabled = true;
let rate = 1.0;
let selectedVoiceName = null;

function synth() {
  return globalThis.speechSynthesis;
}

function voiceScore(v) {
  const lang = (v.lang || '').toLowerCase();
  let score;
  if (lang.startsWith('en-gb')) score = 3;
  else if (lang.startsWith('en-us')) score = 2;
  else if (lang.startsWith('en')) score = 1;
  else return -1; // never auto-pick a non-English voice
  const name = (v.name || '').toLowerCase();
  if (PREMIUM_NAME_HINTS.some((hint) => name.includes(hint))) score += 5;
  return score;
}

function availableVoices() {
  if (!hasSynthesis) return [];
  return synth().getVoices() || [];
}

function pickVoice() {
  const list = availableVoices();
  if (!list.length) return null;
  if (selectedVoiceName) {
    const chosen = list.find((v) => v.name === selectedVoiceName);
    if (chosen) return chosen;
  }
  const ranked = list.map((v) => [v, voiceScore(v)]).filter(([, score]) => score >= 0);
  ranked.sort((a, b) => b[1] - a[1]);
  return ranked[0]?.[0] || list[0];
}

// --- SAN -> speech ------------------------------------------------------

function spokenSan(san) {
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
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned.replace(SAN_TOKEN_RE, (token) => spokenSan(token));
}

// --- public API -----------------------------------------------------------

export const voice = {
  unlock() {
    if (unlocked || !hasSynthesis) return;
    unlocked = true;
    try {
      const utter = new SpeechSynthesisUtterance('');
      utter.volume = 0;
      synth().speak(utter);
    } catch {
      // Best-effort: some browsers reject empty utterances; unlock still attempted.
    }
  },

  speak(text, { interrupt = true, onend } = {}) {
    return new Promise((resolve) => {
      if (!enabled || !hasSynthesis) {
        onend?.();
        resolve();
        return;
      }
      const spoken = speakable(text);
      if (!spoken) {
        onend?.();
        resolve();
        return;
      }
      if (interrupt) synth().cancel();
      const utter = new SpeechSynthesisUtterance(spoken);
      const chosen = pickVoice();
      if (chosen) utter.voice = chosen;
      utter.rate = rate;
      const finish = () => {
        onend?.();
        resolve();
      };
      utter.onend = finish;
      utter.onerror = finish;
      synth().speak(utter);
    });
  },

  stop() {
    if (hasSynthesis) synth().cancel();
  },

  get speaking() {
    return hasSynthesis && synth().speaking;
  },

  voices() {
    return availableVoices().map((v) => ({
      name: v.name,
      lang: v.lang,
      quality: voiceScore(v) >= 4 ? 'premium' : 'standard',
    }));
  },

  setVoice(name) {
    selectedVoiceName = name || null;
  },

  setRate(r) {
    rate = Number(r) || 1.0;
  },

  setEnabled(value) {
    enabled = !!value;
    if (!enabled) voice.stop();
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
      // Already running or blocked by the browser; caller can retry via listen() again.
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
