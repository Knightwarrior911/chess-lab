// Silent unit tests for public/js/voice.js (neural TTS, caching, fallback, muted reading pace, state events).
import assert from 'node:assert/strict';
import { test } from 'node:test';

async function freshVoice() {
  return await import(`../../public/js/voice.js?t=${Date.now()}-${Math.random()}`);
}

test('spokenSan expands algebraic chess notation into natural speech', async () => {
  const { spokenSan } = await freshVoice();
  assert.equal(spokenSan('Nf3'), 'knight f3');
  assert.equal(spokenSan('O-O'), 'castles kingside');
  assert.equal(spokenSan('O-O-O+'), 'castles queenside check');
  assert.equal(spokenSan('exd5'), 'e takes d5');
  assert.equal(spokenSan('e8=Q#'), 'e8 promotes to queen checkmate');
});

test('muted speak still emits visual caption state and records history', async () => {
  const { voice } = await freshVoice();
  voice.setEnabled(false);
  const events = [];
  const unsub = voice.subscribe((s) => events.push(s));
  await voice.speak('Play Nf3 to develop.', { inline: false, forceCaption: true });
  unsub();
  const last = events.at(-1);
  assert.equal(last.text, 'Play Nf3 to develop.');
  assert.equal(last.source, 'muted');
  assert.equal(last.speaking, false);
  assert.equal(last.forceCaption, true);
  assert.equal(voice.history[0].text, 'Play Nf3 to develop.');
});

test('readPause waits a cancellable reading duration when muted', async () => {
  const { voice } = await freshVoice();
  voice.setEnabled(false);
  const t0 = Date.now();
  await voice.readPause('Watch how the bishop controls the long diagonal.', { minMs: 80, msPerWord: 10, maxMs: 120 });
  assert.ok(Date.now() - t0 >= 65, 'should wait for silent reader');

  // Calling stop() cancels an in-flight readPause promptly.
  const t1 = Date.now();
  const p = voice.readPause('A long sentence that would wait a full second if not stopped.', { minMs: 1200, maxMs: 2000 });
  setTimeout(() => voice.stop(), 30);
  await p;
  assert.ok(Date.now() - t1 < 400, 'stop() should cancel reading pause');
});

test('voices() lists curated neural voices first', async () => {
  const { voice } = await freshVoice();
  const list = voice.voices();
  assert.ok(list.length >= 6);
  assert.equal(list[0].quality, 'neural');
  assert.equal(list[0].id, 'en-US-AndrewMultilingualNeural');
});

test('scoreDeviceVoice keeps gender consistent with Coach Elias on offline fallback', async () => {
  const { scoreDeviceVoice } = await freshVoice();
  const daniel = { name: 'Daniel', lang: 'en-GB' };
  const samantha = { name: 'Samantha', lang: 'en-US' };
  const david = { name: 'Microsoft David Desktop', lang: 'en-US' };
  const zira = { name: 'Microsoft Zira Desktop', lang: 'en-US' };
  assert.ok(scoreDeviceVoice(daniel, 'male') > scoreDeviceVoice(samantha, 'male'));
  assert.ok(scoreDeviceVoice(david, 'male') > scoreDeviceVoice(zira, 'male'));
  assert.ok(scoreDeviceVoice(samantha, 'female') > scoreDeviceVoice(daniel, 'female'));
});
