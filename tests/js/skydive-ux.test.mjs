// Focused regression tests for all six Skydive UX review findings and the Play-Review-Practice loop.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, after } from 'node:test';
import { createNodeTransport } from './helpers/engineTransport.mjs';

const PUBLIC_DIR = path.resolve('public');

function makeClassList(el) {
  const set = new Set();
  const sync = () => { el._className = [...set].join(' '); };
  return {
    add(...cls) { for (const c of cls) if (c) set.add(c); sync(); },
    remove(...cls) { for (const c of cls) set.delete(c); sync(); },
    toggle(c, force) {
      if (force === undefined) { if (set.has(c)) { set.delete(c); sync(); return false; } set.add(c); sync(); return true; }
      if (force) set.add(c); else set.delete(c); sync(); return !!force;
    },
    contains(c) { return set.has(c); },
    _setFromString(s) { set.clear(); String(s || '').split(/\s+/).filter(Boolean).forEach((c) => set.add(c)); sync(); },
  };
}

class FakeNode {
  constructor(tag, text = '') {
    this.nodeType = tag === '#text' ? 3 : tag === '#fragment' ? 11 : 1;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.open = false;
    this.value = '';
    this.scrollLeft = 0;
    this.scrollTop = 0;
    this.scrollWidth = 400;
    this.clientWidth = 360;
    this.offsetLeft = 0;
    this.offsetWidth = 60;
    this._text = text;
    this._className = '';
    this.classList = makeClassList(this);
  }
  get isConnected() { return true; }
  get className() { return this._className; }
  set className(v) { this.classList._setFromString(v); }
  get textContent() {
    if (this.nodeType === 3) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    if (this.nodeType === 3) { this._text = String(v ?? ''); return; }
    if (v != null && v !== '') this.appendChild(new FakeNode('#text', String(v)));
  }
  set innerHTML(v) { this.children = []; if (v) this._text = String(v); }
  get innerHTML() { return this._text; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  appendChild(child) {
    if (!child) return child;
    if (child.nodeType === 11) {
      for (const c of child.children.slice()) this.appendChild(c);
      child.children = [];
      return child;
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  append(...kids) {
    for (const k of kids) {
      if (typeof k === 'string' || typeof k === 'number') this.appendChild(new FakeNode('#text', String(k)));
      else if (k && k.nodeType) this.appendChild(k);
    }
  }
  replaceChildren(...kids) {
    this.children = [];
    this.append(...kids);
  }
  prepend(...kids) {
    const rest = this.children;
    this.children = [];
    this.append(...kids);
    this.children.push(...rest);
  }
  replaceWith(...nodes) {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1, ...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const i = this.parentNode.children.indexOf(this);
    if (i >= 0) this.parentNode.children.splice(i, 1);
    this.parentNode = null;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
    if (k === 'class') this.className = v;
    if (k === 'disabled') this.disabled = true;
    if (k === 'open') this.open = true;
  }
  removeAttribute(k) {
    delete this.attrs[k];
    if (k === 'disabled') this.disabled = false;
    if (k === 'open') this.open = false;
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  removeEventListener(ev, fn) {
    const arr = this.listeners.get(ev);
    if (!arr) return;
    const i = arr.indexOf(fn);
    if (i >= 0) arr.splice(i, 1);
  }
  dispatchEvent(ev) {
    for (const fn of this.listeners.get(ev.type || ev) || []) fn(ev);
  }
  click() {
    if (this.disabled) return;
    const ev = { preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this };
    for (const fn of this.listeners.get('click') || []) fn(ev);
  }
  closest(sel) { return this._matches(sel) ? this : this.parentNode?.closest?.(sel) || null; }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    return this.children.some((c) => c.contains?.(node));
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 352, height: 352, right: 352, bottom: 352 }; }
  scrollTo() {}
  scrollIntoView() {}
  focus() {}
  blur() {}
  animate() { return { cancel() {}, onfinish: null, oncancel: null }; }
  _walk(out = []) {
    for (const c of this.children) {
      if (c.nodeType === 1) { out.push(c); c._walk(out); }
    }
    return out;
  }
  _matches(sel) {
    if (sel.includes('.') || sel.includes('#')) {
      const m = sel.match(/^([a-zA-Z0-9-]+)?((?:[.#][a-zA-Z0-9_-]+)+)$/);
      if (m) {
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        const tokens = m[2].match(/[.#][a-zA-Z0-9_-]+/g) || [];
        return tokens.every((t) => (t[0] === '.' ? this.classList.contains(t.slice(1)) : this.attrs.id === t.slice(1)));
      }
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    if (sel.startsWith('#')) return this.attrs.id === sel.slice(1);
    return this.tagName === sel.toUpperCase();
  }
  querySelector(sel) { return this._walk().find((n) => n._matches(sel)) || null; }
  querySelectorAll(sel) { return this._walk().filter((n) => n._matches(sel)); }
}

const fakeBody = new FakeNode('body');
const fakeTabbar = new FakeNode('nav');
fakeTabbar.setAttribute('id', 'tabbar');
fakeBody.appendChild(fakeTabbar);
const fakeDocEl = new FakeNode('html');
const memStore = new Map();

globalThis.document = {
  body: fakeBody,
  documentElement: fakeDocEl,
  hidden: false,
  title: 'Chess Lab',
  createElement: (tag) => new FakeNode(tag),
  createElementNS: (_ns, tag) => new FakeNode(tag),
  createTextNode: (t) => new FakeNode('#text', String(t)),
  createDocumentFragment: () => new FakeNode('#fragment'),
  getElementById: (id) => (id === 'tabbar' ? fakeTabbar : null),
  querySelector: (sel) => fakeBody.querySelector(sel),
  querySelectorAll: (sel) => fakeBody.querySelectorAll(sel),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.window = {
  location: { hash: '#/', pathname: '/', search: '', origin: 'http://127.0.0.1', replace() {} },
  history: { replaceState() {}, pushState() {}, back() {} },
  addEventListener() {},
  removeEventListener() {},
  matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  innerWidth: 400,
  innerHeight: 844,
};
globalThis.location = globalThis.window.location;
globalThis.history = globalThis.window.history;
globalThis.requestAnimationFrame = (fn) => { const t = setTimeout(fn, 0); t.unref?.(); return t; };
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => memStore.set(k, String(v)),
  removeItem: (k) => memStore.delete(k),
  clear: () => memStore.clear(),
};
let fetchOverride = null;
globalThis.fetch = async (url) => {
  if (fetchOverride) {
    const custom = await fetchOverride(url);
    if (custom) return custom;
  }
  const clean = String(url).split('?')[0];
  if (clean.startsWith('/data/') || clean.startsWith('/img/')) {
    const file = path.join(PUBLIC_DIR, clean.slice(1));
    if (fs.existsSync(file)) {
      const txt = fs.readFileSync(file, 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(txt), text: async () => txt };
    }
  }
  return { ok: false, status: 404, json: async () => null, text: async () => '' };
};

const { Engine } = await import('/js/engine.js');
Engine.resetShared();
const engine = Engine.shared({ transport: createNodeTransport() });
after(() => {
  try { engine.stop(); } catch { /* idle */ }
  engine.destroy();
});
await engine.ready();

const { Chess } = await import('/js/vendor/chess.js');
const { store, defaultState } = await import('/js/store.js');
const { closeSheets } = await import('/js/ui.js');
const explorerMod = await import('/js/explorer.js');
const homeMod = await import('/js/screens/home.js');
const openingsMod = await import('/js/screens/openings.js');
const meMod = await import('/js/screens/me.js');
const weaknessesMod = await import('/js/screens/weaknesses.js');
const lessonMod = await import('/js/screens/lesson.js');
const puzzlesMod = await import('/js/screens/puzzles.js');
const cameraMod = await import('/js/screens/camera.js');
const reviewMod = await import('/js/screens/review.js');

function resetAllState() {
  closeSheets();
  const def = defaultState();
  for (const key of ['puzzles', 'games', 'bots', 'lessons', 'openings', 'masters', 'coach']) {
    store.resetSection(key, def[key]);
  }
  store.set('settings.voice', false);
  store.set('settings.sound', false);
  store.set('settings.analysis', 'fast');
}

const findRoute = (mod, p) => mod.routes.find((r) => r.path === p);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 1. HOME: stable actions, 5/5 Today reconciliation, consistent resume, optional coach note
// ---------------------------------------------------------------------------
test('Finding 1 (Home): Play a game & Continue learning stay stable, Today reconciles 5/5 rows, and entering/leaving a lesson preserves layout & resume', async () => {
  resetAllState();

  const renderHome = async () => {
    const root = new FakeNode('main');
    const cleanup = await findRoute(homeMod, '/').render(root);
    for (let i = 0; i < 20 && root.querySelector('.home-plan')?.getAttribute('aria-busy') === 'true'; i++) {
      await wait(15);
    }
    await wait(20);
    return { root, cleanup };
  };

  // Fresh guest Home
  const h1 = await renderHome();
  const actions1 = h1.root.querySelectorAll('.home-action-btn');
  assert.equal(actions1.length, 2, 'Should show stable Play a game and Continue learning buttons');
  assert.equal(actions1[0].textContent.trim(), 'Play a game');
  assert.equal(actions1[1].textContent.trim(), 'Continue learning');
  assert.equal(actions1[1].getAttribute('href'), '#/lesson/u01-l01');

  const countText1 = h1.root.querySelector('.home-count')?.textContent;
  const todayRows1 = h1.root.querySelector('.home-plan').querySelectorAll('.home-row');
  assert.equal(countText1, '0 of 5 done');
  assert.equal(todayRows1.length, 5, 'All 5 Today checklist items must be visible rows matching 0 of 5 count');
  const titles1 = todayRows1.map((r) => r.querySelector('.home-row-title').children[0].textContent);
  assert.equal(titles1[0], 'The Chessboard');
  assert.equal(titles1[1], 'Five positions to solve');

  // Optional coach note is collapsed by default (<details> without open attribute)
  const noteDetails = h1.root.querySelector('.home-note');
  assert.ok(noteDetails, 'Optional coach note should exist');
  assert.equal(noteDetails.tagName, 'DETAILS');
  assert.equal(noteDetails.open, false, 'Coach note should be collapsed by default');
  h1.cleanup?.();

  // Enter The Chessboard lesson on step 1 and leave immediately (Skydive repro!)
  const lessonRoot = new FakeNode('main');
  const cleanLesson = await findRoute(lessonMod, '/lesson/:id').render(lessonRoot, { id: 'u01-l01' }, {});
  cleanLesson?.();

  // Return to Home: actions, hrefs, and all 5 Today row positions must remain identical!
  const h2 = await renderHome();
  const actions2 = h2.root.querySelectorAll('.home-action-btn');
  assert.equal(actions2[0].textContent.trim(), 'Play a game');
  assert.equal(actions2[1].textContent.trim(), 'Continue learning');
  assert.equal(actions2[1].getAttribute('href'), '#/lesson/u01-l01');
  const todayRows2 = h2.root.querySelector('.home-plan').querySelectorAll('.home-row');
  assert.equal(todayRows2.length, 5);
  const titles2 = todayRows2.map((r) => r.querySelector('.home-row-title').children[0].textContent);
  assert.deepEqual(titles2, titles1, 'Returning from a lesson must not reorder Today items or replace the lesson');
  h2.cleanup?.();
});

// ---------------------------------------------------------------------------
// 2. EXPLORER: e4 win-rate qualification, identical filtering, denominators, sparse suppression
// ---------------------------------------------------------------------------
test('Finding 2 (Explorer): 1.e4 qualifies win-rate comparison over identical eligible population, exposes thresholds/denominators, and suppresses sparse superlatives', async () => {
  const c = new Chess();
  c.move('e4');
  const afterE4 = c.fen();
  const res = await explorerMod.lookupWithState(afterE4);
  assert.equal(res.status, 'ok');
  assert.ok(res.meta.games >= 80000);

  // Unfiltered ('all') summary on real 1.e4 data
  const allSum = explorerMod.summarizeExplorer(res.rows, 'black', { filter: 'all' });
  assert.equal(allSum.total, 37668);
  assert.equal(allSum.minGames, 1507);
  assert.equal(allSum.eligibleRows.length, 4);
  assert.deepEqual(allSum.eligibleRows.map((r) => r.san), ['e5', 'c5', 'e6', 'c6']);

  const g6 = allSum.allRows.find((r) => r.san === 'g6');
  const d5 = allSum.allRows.find((r) => r.san === 'd5');
  assert.equal(g6.n, 954);
  assert.equal(g6.eligible, false, 'g6 (954 games) is below the 1,507-game 4% threshold');
  assert.equal(d5.n, 515);
  assert.equal(d5.eligible, false, 'd5 (515 games) is below the 1,507-game 4% threshold');

  // Win-rate text must state the >=1,507 threshold, exact denominators, and excluded higher-raw small samples
  assert.match(allSum.winRateText, /≥1,507 games/);
  assert.match(allSum.winRateText, /c6 \(29\.8%, 927\/3,107\)/);
  assert.match(allSum.winRateText, /c5 \(29\.8%, 3,821\/12,808\)/);
  assert.match(allSum.winRateText, /g6 at 51\.3%, 489\/954/);

  // Filtered ('eligible') mode compares and displays the exact same 4-move population
  const eligSum = explorerMod.summarizeExplorer(res.rows, 'black', { filter: 'eligible' });
  assert.equal(eligSum.visibleRows.length, 4);
  assert.ok(eligSum.visibleRows.every((r) => r.n >= 1507));
  assert.doesNotMatch(eligSum.winRateText, /g6/, 'Filtered eligible view has no excluded visible moves');

  // Edge case 1: sparse total (<40 games) suppresses superlatives
  const sparse = explorerMod.summarizeExplorer([
    { uci: 'e7e5', san: 'e5', n: 18, w: 6, d: 6, b: 6 },
    { uci: 'c7c5', san: 'c5', n: 15, w: 3, d: 2, b: 10 },
  ], 'black');
  assert.equal(sparse.canCompareRates, false);
  assert.equal(sparse.suppressReason, 'sparse_position');
  assert.equal(sparse.leaders.length, 0);
  assert.doesNotMatch(sparse.summaryText, /highest/i);

  // Edge case 2: only 1 move meets eligibility threshold -> suppresses superlative
  const singleElig = explorerMod.summarizeExplorer([
    { uci: 'e7e5', san: 'e5', n: 90, w: 20, d: 20, b: 50 },
    { uci: 'c7c5', san: 'c5', n: 5, w: 0, d: 0, b: 5 },
  ], 'black');
  assert.equal(singleElig.canCompareRates, false);
  assert.equal(singleElig.suppressReason, 'fewer_than_two_eligible');
  assert.doesNotMatch(singleElig.summaryText, /highest/i);

  // UI mount check for /openings/explorer?moves=e4
  const root = new FakeNode('main');
  const cleanup = await findRoute(openingsMod, '/openings/explorer').render(root, {}, { moves: 'e4' });
  await wait(40);
  assert.ok(root.textContent.includes('37,668'), 'Explorer UI must show exact position denominator');
  assert.ok(root.textContent.includes('≥1,507 games'), 'Explorer UI must show eligibility threshold');
  cleanup?.();
});

// ---------------------------------------------------------------------------
// 3. PROFILE / PROGRESS / WEAKNESS LAB: denominators, periods, provisional flags, inspectable attempts
// ---------------------------------------------------------------------------
test('Finding 3 (Profile & Weakness Lab): sparse puzzle samples show counts/periods/provisional flags, never double-count tags or diagnose tiny samples, and attempts are inspectable', async () => {
  resetAllState();
  const man = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/puzzles/manifest.json'), 'utf8'));
  const now = Date.now();

  // Simulate 2 attempted puzzles (1 solved with overlapping endgame tags, 1 missed middlegame puzzle)
  store.set('puzzles.history', [[now - 2000, 812], [now - 1000, 798]]);
  store.set('puzzles.rating', { r: 798, rd: 290, vol: 0.06 });
  store.set('puzzles.log', {
    pzEnd1: {
      ms: now - 2000, ok: true, r: 812, t: 9, mode: 'rated', pr: 820,
      themes: ['endgame', 'rookEndgame', 'zugzwang', 'short'],
      fen: '4k3/8/4K3/4P3/8/8/8/8 b - - 0 1', moves: 'e8f8 e6d7',
    },
    pzMid1: {
      ms: now - 1000, ok: false, r: 798, t: 14, mode: 'rated', pr: 830,
      themes: ['middlegame', 'rookEndgame', 'zugzwang', 'short'],
      fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3', moves: 'f1b5 a7a6',
    },
  });
  store.set('puzzles.themes', {
    endgame: [1, 1],
    middlegame: [1, 0],
    rookEndgame: [2, 1],
    zugzwang: [2, 1],
    short: [2, 1],
  });

  // 1. Profile (/me) shows 1 / 2 solved, 50% (1 of 2 tried · all-time · prov.), and opens inspectable attempts sheet
  const meRoot = new FakeNode('main');
  await findRoute(meMod, '/me').render(meRoot);
  assert.ok(meRoot.textContent.includes('1 / 2'), 'Profile must display solved/attempted count 1 / 2');
  assert.ok(meRoot.textContent.includes('50% (1 of 2 tried · all-time · prov.)'), 'Profile percentage must show counts, period, and provisional label');
  assert.ok(meRoot.textContent.includes('Provisional'), 'Sparse rating must be marked Provisional');

  const inspectBtn = meRoot.querySelectorAll('button').find((b) => b.textContent.includes('Puzzle attempts (1/2)'));
  assert.ok(inspectBtn, 'Profile must offer inspectable puzzle attempts button');
  inspectBtn.click();
  assert.ok(document.body.textContent.includes('#pzEnd1') && document.body.textContent.includes('#pzMid1'), 'Attempts sheet must list preserved contributing attempts');
  closeSheets();

  // 2. Weakness Lab diagnostics must NOT double-count overlapping tags or diagnose Rook Endgame / Zugzwang from 2 puzzles
  const diag = weaknessesMod.buildDiagnostics(man);
  assert.equal(diag.totalPuzzles, 2);
  assert.equal(diag.solvedPuzzles, 1);
  assert.equal(diag.blindspots.length, 0, '2 puzzle attempts must not produce confident recurring blindspots');
  assert.equal(diag.topFocus.length, 0, '2 puzzle attempts must not produce confident top focus weakness badges');
  const endCat = diag.categories.find((c) => c.id === 'endgame');
  assert.equal(endCat.pAttempts, 2, 'Endgame category must count 2 unique puzzles, never summing overlapping tags to 5');
  assert.equal(endCat.pSolved, 1);
  assert.equal(endCat.provisional, true);
  assert.match(diag.briefing, /more data is needed/i);

  const wkRoot = new FakeNode('main');
  const wkClean = await findRoute(weaknessesMod, '/coach/weaknesses').render(wkRoot, {}, {});
  assert.ok(wkRoot.textContent.includes('1/2 puzzles solved'), 'Weakness Lab must display exact solved/attempted denominator');
  assert.ok(wkRoot.textContent.includes('All-time'), 'Weakness Lab must display time window');
  assert.ok(wkRoot.textContent.includes('Inspect (2)'), 'Weakness Lab must offer Inspect button for contributing attempts');
  wkClean?.();
});

// ---------------------------------------------------------------------------
// 4. LESSON: step selections & 8/8 fourth-rank completion survive navigation & resume
// ---------------------------------------------------------------------------
test('Finding 4 (Chessboard Lesson): partial selections (3/8) and completed 8/8 fourth-rank step persist across navigation and restore Next enabled', async () => {
  resetAllState();
  const route = findRoute(lessonMod, '/lesson/:id');

  // Mount u01-l01 ("The Chessboard") and advance to Step 3 (index 2: fourth-rank squares a4..h4)
  let root = new FakeNode('main');
  let cleanup = await route.render(root, { id: 'u01-l01' }, {});
  root.querySelector('.lesson-next').click(); // step 1 -> step 2
  root.querySelector('.lesson-next').click(); // step 2 -> step 3 (fourth rank)
  assert.ok(root.textContent.includes('0 / 8 found'));

  // Tap 3 of 8 squares (partial progress), then leave before finishing
  const tapSquare = (r, sq) => {
    // Board attaches pointer listener or we invoke saved onSquareTap via store/board instance:
    // Board sets its container class 'board'; in lesson.js board.onSquareTap is wired directly.
    // Verify via lesson's board tap callback by clicking or calling onSquareTap through Board prototype.
    r._boardTap(sq);
  };
  // Expose Board.prototype.onSquareTap hook cleanly by reading board marks/state:
  const { Board } = await import('/js/board.js');
  const origSetMarks = Board.prototype.setMarks;
  let activeBoard = null;
  Board.prototype.setMarks = function patchedSetMarks(marks) {
    activeBoard = this;
    return origSetMarks.call(this, marks);
  };

  try {
    // Re-open at step 2 so patchedSetMarks captures activeBoard
    cleanup?.();
    root = new FakeNode('main');
    cleanup = await route.render(root, { id: 'u01-l01' }, {});
    assert.ok(root.textContent.includes('3 / 12'), 'Should resume at step 3 of 12');
    assert.ok(activeBoard?.onSquareTap, 'Squares step should wire board.onSquareTap');

    for (const sq of ['a4', 'b4', 'c4']) activeBoard.onSquareTap(sq);
    assert.ok(root.textContent.includes('3 / 8 found'));
    cleanup?.(); // Navigate away mid-step!

    // Resume lesson: 3/8 partial selections must survive!
    root = new FakeNode('main');
    cleanup = await route.render(root, { id: 'u01-l01' }, {});
    assert.ok(root.textContent.includes('3 / 8 found'), 'Partial 3/8 square selections must survive navigation');

    // Complete remaining 5 fourth-rank squares to reach 8/8, then leave BEFORE clicking Next!
    for (const sq of ['d4', 'e4', 'f4', 'g4', 'h4']) activeBoard.onSquareTap(sq);
    assert.ok(root.textContent.includes('8 / 8 found'));
    assert.ok(root.querySelector('.lesson-next') && !root.querySelector('.lesson-next').disabled);
    cleanup?.(); // Leave before Next!

    // Resume lesson: must restore 8/8 AND keep Next enabled!
    root = new FakeNode('main');
    cleanup = await route.render(root, { id: 'u01-l01' }, {});
    assert.ok(root.textContent.includes('8 / 8 found'), 'Completed 8/8 fourth-rank selections must restore on resume');
    const nextBtn = root.querySelector('.lesson-next');
    assert.ok(nextBtn && !nextBtn.disabled, 'Next button must be rendered and enabled on 8/8 resume');
    nextBtn.click();
    assert.ok(root.textContent.includes('4 / 12'), 'Clicking Next after resume must advance to step 4');
    cleanup?.();
  } finally {
    Board.prototype.setMarks = origSetMarks;
  }
});

// ---------------------------------------------------------------------------
// 5. PUZZLE RUSH: Quit dialog pauses clock, hides board, Cancel restores remaining time, Quit preserves bests
// ---------------------------------------------------------------------------
test('Finding 5 (Puzzle Rush): Quit confirmation pauses countdown and hides board, Cancel restores exact remaining time, and Quit does not corrupt scores', async () => {
  resetAllState();
  store.set('puzzles.rush', { 3: 7, 5: 0, survival: 0 });
  const ratingBefore = store.get('puzzles.rating.r');

  const root = new FakeNode('main');
  const cleanup = await findRoute(puzzlesMod, '/puzzles/rush/:mode').render(root, { mode: '3' });
  const startBtn = root.querySelectorAll('button').find((b) => b.textContent.trim() === 'Start');
  assert.ok(startBtn);
  startBtn.click();
  await wait(160); // Let puzzle load & clock start ticking

  const rushScreen = root.querySelector('.pz-screen.rush');
  const clockEl = root.querySelector('.pz-rush-clock');
  const backBtn = root.querySelector('.screen-header-back');
  assert.ok(rushScreen && clockEl && backBtn);

  // Open Quit confirmation
  backBtn.click();
  await wait(30);
  assert.equal(rushScreen.classList.contains('is-paused'), true, 'Board must be hidden/paused while Quit dialog is open');
  assert.match(clockEl.textContent, /paused/i);
  const pausedLabel = clockEl.textContent.replace(/\s*\(paused\)/i, '').trim();
  assert.match(document.body.textContent, /Clock paused at/i);
  assert.match(document.body.textContent, /score will not be saved/i);

  // Wait 350ms while undecided: paused clock must NOT tick down!
  await wait(350);
  assert.equal(clockEl.textContent.replace(/\s*\(paused\)/i, '').trim(), pausedLabel, 'Clock must not lose time while undecided');

  // Click 'Keep going' (Cancel) -> unpauses and restores remaining time
  const keepBtn = document.body.querySelectorAll('button').findLast((b) => b.textContent.trim() === 'Keep going');
  assert.ok(keepBtn);
  keepBtn.click();
  await wait(20);
  assert.equal(rushScreen.classList.contains('is-paused'), false, 'Board unpauses after Keep going');
  assert.equal(clockEl.textContent.trim(), pausedLabel, 'Cancel restores exact remaining time');

  // Open Quit again and confirm 'Quit run' -> best score (7), rushHistory (empty), and puzzle rating remain untouched
  backBtn.click();
  await wait(20);
  const quitBtn = document.body.querySelectorAll('button').findLast((b) => b.textContent.trim() === 'Quit run');
  assert.ok(quitBtn);
  quitBtn.click();
  await wait(20);

  assert.equal(store.get('puzzles.rush.3'), 7, 'Aborted run must not overwrite personal best');
  assert.equal((store.get('puzzles.rushHistory') || []).length, 0, 'Aborted run must not record a fake completed run');
  assert.equal(store.get('puzzles.rating.r'), ratingBefore, 'Rush abort must not touch rated Glicko rating');
  cleanup?.();
});

// ---------------------------------------------------------------------------
// 6. REAL BOARD: camera purpose first, permission only on Start camera, denied/no-camera recovery
// ---------------------------------------------------------------------------
test('Finding 6 (Real Board): explains purpose before requesting permission, calls getUserMedia only on Start camera, and recovers from denied/missing camera', async () => {
  resetAllState();
  const prevNav = globalThis.navigator;
  let calls = 0;
  let nextError = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: async () => {
          calls++;
          throw nextError;
        },
        enumerateDevices: async () => [],
      },
    },
  });

  try {
    const root = new FakeNode('main');
    const cleanup = await findRoute(cameraMod, '/play/camera').render(root, {}, {});
    await wait(20);

    // 1. No immediate getUserMedia call on entry!
    assert.equal(calls, 0, 'Must NOT request camera permission automatically on route entry');
    assert.match(root.textContent, /Use your camera to follow a real board/);
    const startCamBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Start camera'));
    const backBtns = root.querySelectorAll('button').filter((b) => b.textContent.trim() === 'Back' || b.getAttribute('aria-label') === 'Back');
    assert.ok(startCamBtn, 'Must offer explicit Start camera button');
    assert.ok(backBtns.length >= 2, 'Must offer Back exit button');

    // 2. Clicking Start camera triggers permission request; denied state offers help, Try again, and Back
    startCamBtn.click();
    await wait(30);
    assert.equal(calls, 1, 'getUserMedia is called once after clicking Start camera');
    assert.match(root.textContent, /Camera permission blocked/);
    const retryBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Try again'));
    assert.ok(retryBtn, 'Denied state must offer Try again');

    // 3. Hardware missing (NotFoundError) offers no-camera guidance, Try again, Back, and Play on screen
    nextError = Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' });
    retryBtn.click();
    await wait(30);
    assert.equal(calls, 2);
    assert.match(root.textContent, /No camera detected/);
    assert.ok(root.querySelectorAll('button').some((b) => b.textContent.includes('Try again')));
    assert.ok(root.querySelectorAll('button').some((b) => b.textContent.includes('Play on screen')));
    cleanup?.();
  } finally {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav });
  }
});

// ---------------------------------------------------------------------------
// Cross-cutting: Game Review connects mistakes directly to spaced practice in Weakness Lab
// ---------------------------------------------------------------------------
test('Cross-cutting loop: Game Review summary links reviewed mistakes directly to Weakness Lab spaced practice', async () => {
  resetAllState();
  const sampleGame = {
    id: 'loop-g1',
    ms: Date.now(),
    mode: 'coach',
    opp: { id: 'coach', name: 'Coach Elias', elo: 800 },
    color: 'white',
    result: '0-1',
    reason: 'checkmate',
    moves: ['f3', 'e5', 'g4', 'Qh4#'],
    tc: 'none',
  };
  store.set('games', [sampleGame]);
  const root = new FakeNode('main');
  const cleanup = await findRoute(reviewMod, '/review').render(root, {}, { game: sampleGame.id });
  for (let i = 0; i < 40 && !root.querySelector('.rv-practice-cta'); i++) await wait(100);
  const practiceCta = root.querySelector('.rv-practice-cta');
  assert.ok(practiceCta, 'Game Review summary should offer Practice similar positions CTA for mistakes');
  assert.match(practiceCta.getAttribute('href') || '', /^#\/coach\/weaknesses\/train\?mistake=loop-g1%3A/);
  cleanup?.();
});
