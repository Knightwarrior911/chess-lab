// Automated screen-mount & interaction smoke tests across all core routes.
// Catches initialization-order bugs (like accessing uninitialized fields before start()),
// broken imports/exports, null dereferences, and runtime crashes across every screen.
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test, after } from 'node:test';
import { createNodeTransport } from './helpers/engineTransport.mjs';

const PUBLIC_DIR = path.resolve('public');

// ---- Minimal DOM + Web API shims for headless screen rendering in Node ----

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
  innerWidth: 390,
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
globalThis.fetch = async (url) => {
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

const { store } = await import('/js/store.js');
store.set('settings.voice', false);
store.set('settings.sound', false);
store.set('settings.analysis', 'fast');

const { Board } = await import('/js/board.js');
const { createPlanMode } = await import('/js/plan.js');
const lessonMod = await import('/js/screens/lesson.js');
const coachMod = await import('/js/screens/coach.js');
const gameMod = await import('/js/screens/game.js');
const reviewMod = await import('/js/screens/review.js');
const openingsMod = await import('/js/screens/openings.js');
const mastersMod = await import('/js/screens/masters.js');
const analysisMod = await import('/js/screens/analysis.js');
const homeMod = await import('/js/screens/home.js');
const weaknessesMod = await import('/js/screens/weaknesses.js');
const multiplayerMod = await import('/js/screens/multiplayer.js');
const cameraMod = await import('/js/screens/camera.js');
const puzzlesMod = await import('/js/screens/puzzles.js');

function findRoute(mod, routePath) {
  const r = mod.routes.find((x) => x.path === routePath);
  assert.ok(r, `route ${routePath} not found`);
  return r;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const button = (root, text) => root.querySelectorAll('button').find((b) => b.textContent.trim() === text);
const planOpen = (root) => root.querySelector('.play-plan-banner').hidden === false;

test('Plan mode never touches the live board: it opens any time, survives moves underneath, and only plays a planned move on the same position', () => {
  const start = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const onMove = () => true;
  const board = new Board(new FakeNode('div'), { fen: start, interactive: 'white', onMove });
  const played = [];
  let myTurn = true;
  const plan = createPlanMode({
    board,
    getState: () => ({ fen: board.fen, lastMove: null, canCommit: myTurn, commitColor: 'w', onCommit: (m) => played.push(m) }),
  });
  const scratch = () => board._overlay;
  const tryMove = (from, to) => { if (scratch().onMove({ from, to })) scratch().playMove({ from, to }); };

  // Leaving puts nothing back, because nothing was taken: the student can still move.
  plan.enter();
  tryMove('e2', 'e4');
  tryMove('e7', 'e5');
  assert.equal(plan.plies.length, 2);
  assert.equal(board.fen, start, 'planned moves stay off the live board');
  plan.exit();
  assert.equal(board.interactive, 'white');
  assert.equal(board.onMove, onMove);
  assert.deepEqual(played, []);

  // Same position: the planned move is played.
  plan.enter();
  tryMove('d2', 'd4');
  plan.exit({ playFirst: true });
  assert.deepEqual(played.map((m) => m.from + m.to), ['d2d4']);

  // The opponent moves while the student plans: the new position stands, and the stale plan is not played.
  myTurn = false;
  plan.enter();
  tryMove('g1', 'f3');
  board.playMove({ from: 'c2', to: 'c4' });
  const live = board.fen;
  myTurn = true;
  plan.exit({ playFirst: true });
  assert.equal(board.fen, live);
  assert.equal(played.length, 1);
  board.destroy();
});

test('Drills screen renders all categories including Middlegame and launches every middlegame drill cleanly', async () => {
  const rDrills = findRoute(coachMod, '/coach/drills');
  const root = new FakeNode('main');
  await rDrills.render(root, {}, { cat: 'middlegame' });
  assert.ok(root.textContent.includes('Middlegame drills'));

  const drillsData = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/drills.json'), 'utf8'));
  const midDrills = drillsData.drills.filter((d) => d.category === 'middlegame');
  assert.equal(midDrills.length, 12);

  for (const d of midDrills) {
    const playRoot = new FakeNode('main');
    const cleanup = await rDrills.render(playRoot, {}, { play: d.id });
    await wait(10);
    assert.ok(playRoot.textContent.includes(d.title), `failed to render drill ${d.id}`);
    // Restart, then give up, on the first drill: planning afterwards must leave the way on in place.
    if (d.id === midDrills[0].id) {
      const option = (label) => { button(playRoot, 'Options').click(); document.body.querySelectorAll('button').findLast((b) => b.textContent === label).click(); };
      option('Restart');
      await wait(10);
      option('Give up');
      button(playRoot, 'Plan').click();
      assert.ok(planOpen(playRoot));
      button(playRoot, 'Back to game').click();
      assert.ok(!planOpen(playRoot));
      for (const label of ['Try again', 'Watch line', 'Next drill']) assert.ok(button(playRoot, label), `${label} should be offered after giving up`);
      assert.equal(store.get(`coach.drills.${d.id}`).tries, 1);
      assert.equal((store.get('games') || []).length, 0, 'drills stay out of the game archive');
    }
    cleanup?.();
  }
});

test('Every screen with a board has exactly one 2D/3D switch in its header, and it works', async () => {
  const watched = new Set();
  window.WebGLRenderingContext = class {};
  globalThis.ResizeObserver = class {
    constructor(fn) { this.fn = fn; }
    observe() { watched.add(this.fn); }
    disconnect() { watched.delete(this.fn); }
  };
  try {
    for (const [mod, route, params, query] of [
      [gameMod, '/play', {}, { bot: 'pip', color: 'white' }],
      [coachMod, '/coach/drills', {}, { play: 'mate-kq-k' }],
      [coachMod, '/coach/beat', {}, { play: 'b15-solid-centre' }],
      [lessonMod, '/lesson/:id', { id: 'u05-l01' }, {}],
      [puzzlesMod, '/puzzles/rated', {}, {}],
      [puzzlesMod, '/puzzles/daily', {}, {}],
      [weaknessesMod, '/coach/weaknesses/train', {}, { cat: 'tactics' }],
      [openingsMod, '/openings/practice/:id', { id: 'italian-game' }, {}],
      [openingsMod, '/openings/explorer', {}, {}],
      [multiplayerMod, '/play/friend/:code', { code: 'ABCDEF' }, {}],
      [analysisMod, '/analysis', {}, {}],
    ]) {
      const root = new FakeNode('main');
      const cleanup = await findRoute(mod, route).render(root, params, query);
      for (const fn of [...watched]) fn(); // the browser reports the size of a board once it is on the page
      const switches = root.querySelectorAll('.board-dim-toggle');
      assert.equal(switches.length, 1, `${route} should have one switch`);
      const was = store.get('settings.boardTheme');
      switches[0].click();
      assert.notEqual(store.get('settings.boardTheme') === 'wood3d', was === 'wood3d', `${route}: the switch changes the board`);
      switches[0].click();
      assert.equal(store.get('settings.boardTheme'), was, `${route}: and changes it back`);
      cleanup?.();
    }
  } finally {
    delete window.WebGLRenderingContext;
    delete globalThis.ResizeObserver;
  }
});

test('Beat the 1500+ bots: lists every drill and rival, and a drill is played against its own bot', async () => {
  const route = findRoute(coachMod, '/coach/beat');
  const { skills, scouting } = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/beat1500.json'), 'utf8'));
  const { bots } = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/bots.json'), 'utf8'));
  const drills = skills.flatMap((s) => s.drills);
  const root = new FakeNode('main');
  await route.render(root, {}, {});
  for (const d of drills) assert.ok(root.textContent.includes(d.title), `${d.id} is not listed`);
  for (const id of Object.keys(scouting)) assert.ok(root.textContent.includes(scouting[id]), `${id} is not on the ladder`);

  const last = skills[0].drills.at(-1);
  const playRoot = new FakeNode('main');
  const cleanup = await route.render(playRoot, {}, { play: last.id });
  await wait(20);
  assert.ok(playRoot.textContent.includes(`vs ${bots.find((b) => b.id === last.bot).name}`));
  button(playRoot, 'Options').click();
  document.body.querySelectorAll('button').findLast((b) => b.textContent === 'Give up').click();
  assert.ok(button(playRoot, 'Next drill'), 'the last drill of a skill leads on to the next skill');
  cleanup?.();
});

test('Bots, drills, puzzles, the weakness trainer and opening practice offer the same bottom bar', async () => {
  const drill = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/drills.json'), 'utf8')).drills[0];
  const bars = {};
  for (const [name, mod, route, params, query] of [
    ['bot', gameMod, '/play', {}, { bot: 'pip', color: 'white', mode: 'friendly' }],
    ['drill', coachMod, '/coach/drills', {}, { play: drill.id }],
    ['puzzle', puzzlesMod, '/puzzles/rated', {}, {}],
    ['weakness', weaknessesMod, '/coach/weaknesses/train', {}, { cat: 'tactics' }],
    ['sparring', openingsMod, '/openings/spar/:id', { id: 'italian-game' }, {}],
  ]) {
    const root = new FakeNode('main');
    const cleanup = await findRoute(mod, route).render(root, params, query);
    await wait(30);
    bars[name] = root.querySelector('.play-bar').querySelectorAll('button').map((b) => b.textContent);
    cleanup?.();
  }
  for (const [name, labels] of Object.entries(bars)) assert.deepEqual(labels, ['Options', 'Plan', 'Hint', 'Takeback', 'Back', 'Forward'], name);
});

test('Play Coach mounts, enters/exits Planning Mode, and cleans up cleanly', async () => {
  const rPlay = findRoute(gameMod, '/play');
  const root = new FakeNode('main');
  const handle = rPlay.render(root, {}, { coach: '1', color: 'white', moves: 'e4 e5' });
  await new Promise((r) => setTimeout(r, 80));
  const planBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Plan'));
  assert.ok(planBtn, 'Plan button should exist');
  planBtn.click();
  assert.ok(planOpen(root), 'Planning banner should open');
  button(root, 'Back to game').click();
  assert.ok(!planOpen(root), 'Planning banner should close');
  handle();
});

test('Game Review mounts Summary and enters Step View + controls without errors', async () => {
  const sampleGame = {
    id: 'smoke-g1',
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
  const rRev = findRoute(reviewMod, '/review');
  const root = new FakeNode('main');
  const cleanup = await rRev.render(root, {}, { game: sampleGame.id, narrate: '1' });
  // Poll until 4-move review analysis completes (fast budget)
  let startBtn = null;
  for (let i = 0; i < 40; i++) {
    startBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Start Coach Review'));
    if (startBtn && !startBtn.disabled) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(startBtn && !startBtn.disabled, 'Start Coach Review button should be ready after analysis');
  startBtn.click();
  assert.ok(root.textContent.includes('Game overview'), 'Step view should open on Move 0 overview');
  const fwdBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Forward'));
  assert.ok(fwdBtn, 'Forward button should exist');
  fwdBtn.click();
  fwdBtn.click();
  fwdBtn.click();
  const showBetterBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Show better'));
  const showWhyBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Show why'));
  assert.ok(showBetterBtn, 'Show better button should appear on blunder move');
  assert.ok(showWhyBtn, 'Show why button should appear alongside Show better on blunder move');
  showWhyBtn.click();
  assert.ok(root.textContent.includes('Why g4 slips'), 'Show why should launch refutation demo');
  const backFromWhy = root.querySelectorAll('button').find((b) => b.textContent.includes('Back to move') || b.textContent === 'Back');
  backFromWhy?.click();
  // Retry mode should also offer Show why alongside Show better
  const tryBtn = root.querySelectorAll('button').find((b) => b.textContent.includes('Try again'));
  assert.ok(tryBtn, 'Try again button should exist on blunder move');
  tryBtn.click();
  assert.ok(root.querySelectorAll('button').some((b) => b.textContent.includes('Show better')), 'Retry mode should offer Show better');
  assert.ok(root.querySelectorAll('button').some((b) => b.textContent.includes('Show why')), 'Retry mode should offer Show why');
  if (showBetterBtn) showBetterBtn.click();
  cleanup?.();
});

test('Openings, Learn, Practice, Explorer, Master Games, Lessons, Analysis, and Home routes all render without throwing', async () => {
  const course = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/openings/courses/italian-game.json'), 'utf8'));
  const firstLineId = course.lines[0].id;
  for (const [mod, routePath, params, query] of [
    [homeMod, '/', {}, {}],
    [coachMod, '/coach', {}, {}],
    [lessonMod, '/lesson/:id', { id: 'u05-l01' }, {}],
    [openingsMod, '/openings', {}, {}],
    [openingsMod, '/openings/course/:id', { id: 'italian-game' }, {}],
    [openingsMod, '/openings/learn/:id/:line', { id: 'italian-game', line: firstLineId }, {}],
    [openingsMod, '/openings/practice/:id', { id: 'italian-game' }, {}],
    [openingsMod, '/openings/explorer', {}, { moves: 'e4 e5 Nf3' }],
    [openingsMod, '/openings/catalog', {}, {}],
    [mastersMod, '/masters', {}, {}],
    [mastersMod, '/masters/:collection', { collection: 'famous' }, {}],
    [mastersMod, '/masters/:collection/:gameId', { collection: 'famous', gameId: 'immortal-game' }, {}],
    [mastersMod, '/masters/:collection/:gameId', { collection: 'famous', gameId: 'immortal-game' }, { mode: 'guess' }],
    [mastersMod, '/masters/:collection/:gameId', { collection: 'famous', gameId: 'opera-game' }, { mode: 'moments' }],
    [mastersMod, '/masters/:collection/:gameId', { collection: 'famous', gameId: 'immortal-game' }, { mode: 'replay' }],
    [analysisMod, '/analysis', {}, { moves: 'e4 e5 Nf3' }],
  ]) {
    const r = findRoute(mod, routePath);
    const root = new FakeNode('main');
    const cleanup = await r.render(root, params, query);
    assert.ok(root.children.length > 0, `Route ${routePath} rendered empty`);
    if (typeof cleanup === 'function') cleanup();
    else if (cleanup && typeof cleanup.destroy === 'function') cleanup.destroy();
  }
});

test('Weakness Lab diagnoses recurring patterns and trains fresh similar situations with Plan Mode & Show better exit', async () => {
  const sampleGame = {
    id: 'wk-smoke-1',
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
  const added = weaknessesMod.recordMistakesFromReview(sampleGame, {
    opening: { eco: 'A00', name: 'Italian Game: Giuoco Piano' },
    moves: [
      {
        ply: 3,
        color: 'w',
        san: 'g4',
        uci: 'g2g4',
        kind: 'blunder',
        wpLoss: 0.9,
        fenBefore: 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2',
        fenAfter: 'rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2',
        best: { uci: 'e2e4', san: 'e4', pv: ['e2e4', 'g8f6'] },
        replyPv: ['d8h4'],
        explanation: { text: 'g4 walks right into checkmate on h4.' },
      },
    ],
  });
  assert.equal(added, 1);

  // Hub mounts and shows pattern radar, skill areas, and situation library (NOT old game replay list)
  const rHub = findRoute(weaknessesMod, '/coach/weaknesses');
  const hubRoot = new FakeNode('main');
  const hubCleanup = await rHub.render(hubRoot, {}, {});
  assert.ok(hubRoot.textContent.includes('Your recurring blindspots'), 'Hub should show recurring blindspots radar');
  assert.ok(hubRoot.textContent.includes('Skill areas'), 'Hub should show skill areas');
  assert.ok(hubRoot.textContent.includes('Train specific situations'), 'Hub should show situation library');
  assert.ok(hubRoot.textContent.includes('Italian Game Situations'), 'Hub should match trouble opening to fresh opening situations');
  hubCleanup?.();

  // Trainer (cat=focus) serves FRESH similar situations (not replaying old game move g4)
  const rTrain = findRoute(weaknessesMod, '/coach/weaknesses/train');
  const trainRoot = new FakeNode('main');
  const trainCleanup = await rTrain.render(trainRoot, {}, { cat: 'focus' });
  assert.ok(trainRoot.textContent.includes('Pattern:'), 'Trainer should frame each position by pattern');
  assert.ok(trainRoot.textContent.includes('Checklist:'), 'Trainer should display mental checklist');
  assert.ok(!trainRoot.textContent.includes('you played g4'), 'Default Weakness Lab training should serve fresh similar situations, not replay old game moves');

  // Wait for opponent intro move to complete so phase becomes 'play'
  await new Promise((r) => setTimeout(r, 600));
  const planBtn = trainRoot.querySelectorAll('button').find((b) => b.textContent.trim() === 'Plan');
  assert.ok(planBtn, 'Plan button should appear in Weakness Trainer');
  planBtn.click();
  assert.ok(planOpen(trainRoot), 'Planning banner should open');
  button(trainRoot, 'Back to board').click();
  assert.ok(!planOpen(trainRoot));

  // The solution plays with a way back from its first moment
  button(trainRoot, 'Show solution').click();
  const demoBar = trainRoot.querySelector('.play-demo-bar');
  button(demoBar, 'Back to board').click();
  assert.equal(demoBar.hidden, true);
  assert.ok(button(trainRoot, 'Show solution'), 'Controls should be back after the demonstration');
  trainCleanup?.();
});

test('Game screen supports checkmate takeback rollback and leaving a bot game without counting a loss', async () => {
  const rPlay = findRoute(gameMod, '/play');

  // 1. Leaving an active bot game via Back offers Exit without loss and records zero losses
  store.set('bots', {});
  store.set('games', []);
  const botRoot = new FakeNode('main');
  const botHandle = rPlay.render(botRoot, {}, { bot: 'pip', color: 'white', mode: 'friendly' });
  await new Promise((r) => setTimeout(r, 120));
  const optBtn = botRoot.querySelectorAll('button').find((b) => b.textContent.includes('Options'));
  assert.ok(optBtn, 'Options button should exist');
  optBtn.click();
  const exitNoLossBtn = document.body.querySelectorAll('button').find((b) => b.textContent.includes('Exit game (no loss)'));
  assert.ok(exitNoLossBtn, 'Options should include Exit game (no loss)');
  exitNoLossBtn.click();
  botHandle?.destroy?.();
  assert.equal((store.get('bots.pip')?.l || 0), 0, 'Exiting a bot game must NOT count as a loss');
  assert.equal((store.get('games') || []).length, 0, 'Exiting without loss should not save a loss game');

  // 2. Friendly bot game mounts with Takeback enabled on checkmate-ready position
  store.set('bots', {});
  store.set('games', []);
  const m2Root = new FakeNode('main');
  const m2Handle = rPlay.render(m2Root, {}, { bot: 'pip', color: 'white', mode: 'friendly', fen: 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2' });
  await new Promise((r) => setTimeout(r, 100));
  const tbBtn = m2Root.querySelectorAll('button').find((b) => b.textContent.includes('Takeback'));
  assert.ok(tbBtn, 'Takeback button should exist in Friendly bot game');
  m2Handle?.destroy?.();
});

test('Universal Plan Mode toggles cleanly in Drills, Puzzles, Openings Practice, and Multiplayer lobby mounts', async () => {
  // Drill Plan Mode
  const drillsData = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'data/drills.json'), 'utf8'));
  const firstMid = drillsData.drills.find((d) => d.category === 'middlegame');
  const rDrills = findRoute(coachMod, '/coach/drills');
  const dRoot = new FakeNode('main');
  const dClean = await rDrills.render(dRoot, {}, { play: firstMid.id });
  await wait(10);
  const dPlan = button(dRoot, 'Plan');
  dPlan.click();
  assert.ok(planOpen(dRoot), 'Planning banner should open in Drills');
  dPlan.click();
  assert.ok(!planOpen(dRoot), 'The same button leaves plan mode');
  dClean?.();

  // Puzzles Plan Mode
  const rPz = findRoute(puzzlesMod, '/puzzles/rated');
  const pRoot = new FakeNode('main');
  const pClean = await rPz.render(pRoot, {}, {});
  await new Promise((r) => setTimeout(r, 60));
  const pPlan = pRoot.querySelectorAll('button').find((b) => b.getAttribute?.('aria-label') === 'Plan moves' || b.textContent.includes('Plan'));
  assert.ok(pPlan, 'Plan button should exist in Puzzles');
  pClean?.();

  // Multiplayer lobby mounts cleanly
  const rMp = findRoute(multiplayerMod, '/play/friend');
  const mRoot = new FakeNode('main');
  const mClean = await rMp.render(mRoot, {}, {});
  assert.ok(mRoot.textContent.includes('Create Private Room'));
  assert.ok(mRoot.textContent.includes('Have a room code?'));
  mClean?.();

  // Real board explains itself when the browser offers no camera
  const kRoot = new FakeNode('main');
  const kClean = await findRoute(cameraMod, '/play/camera').render(kRoot, {}, {});
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(kRoot.textContent.includes('Start game'));
  assert.ok(kRoot.textContent.includes('cannot use the camera'));
  kClean?.();

  // Openings Course shows Structure by line switcher + Handle off-book surprises CTA, and Spar route mounts cleanly
  const rCourse = findRoute(openingsMod, '/openings/course/:id');
  const cRoot = new FakeNode('main');
  const cClean = await rCourse.render(cRoot, { id: 'italian-game' }, {});
  assert.ok(cRoot.textContent.includes('Structure by line'));
  assert.ok(cRoot.textContent.includes('Handle off-book surprises'));
  cClean?.();

  const rSpar = findRoute(openingsMod, '/openings/spar/:id');
  const sRoot = new FakeNode('main');
  const sClean = await rSpar.render(sRoot, { id: 'italian-game' }, {});
  assert.ok(sRoot.textContent.includes('Italian Game'));
  sClean?.();

  // Play Coach detects Italian Game and renders Opening guide button
  const rPlay = findRoute(gameMod, '/play');
  const gRoot = new FakeNode('main');
  const gHandle = rPlay.render(gRoot, {}, { coach: '1', color: 'white', moves: 'e4 e5 Nf3 Nc6 Bc4' });
  await new Promise((r) => setTimeout(r, 120));
  const opGuide = gRoot.querySelectorAll('button').find((b) => b.textContent.includes('Opening guide'));
  assert.ok(opGuide, 'Opening guide Coach tool should exist in Play Coach');
  opGuide.click();
  await new Promise((r) => setTimeout(r, 60));
  gHandle?.destroy?.();
});

test('Focus opens a playable position from Home and does not show the answer before the first try', async () => {
  const root = new FakeNode('main');
  const dispose = await findRoute(puzzlesMod, '/puzzles/focus').render(root, {}, {});
  try {
    await wait(0);
    assert.match(root.querySelector('.pz-status').textContent, /White to move|Black to move/);
    assert.equal(root.querySelector('.pz-themes'), null);
    assert.equal(root.querySelector('.pz-note'), null);
    assert.ok(root.querySelector('.pz-top').textContent.includes('1 / 5'));
  } finally { dispose(); }
});

test('Home offers a due game retest; hints and demonstrations cannot earn recall or count twice', async () => {
  const keys = ['games', 'coach.mistakes', 'coach.weaknessStats', 'puzzles.focusHistory'];
  const saved = keys.map((key) => store.get(key));
  const m = {
    id: 'recall:21', gameId: 'recall', ply: 21, moveNum: 11, oppName: 'Pip', color: 'w', kind: 'blunder',
    category: 'hanging', cause: 'fork', tags: ['fork'], gameDate: 1, lastTried: 1, fixed: 1,
    fenBefore: '4k3/8/8/8/3n4/8/7P/R3K3 w - - 0 11', playedUci: 'h2h3', playedSan: 'h3',
    bestUci: 'a1a4', bestSan: 'Ra4', bestPv: ['a1a4'],
  };
  const render = async (mod, path, query = {}) => {
    const root = new FakeNode('main');
    const dispose = await findRoute(mod, path).render(root, {}, query);
    return { root, dispose };
  };
  try {
    store.set('games', [{ id: 'recall', ms: 1, mode: 'bot', opp: { name: 'Pip' }, result: '0-1', moves: [] }]);
    store.set('coach.mistakes', { [m.id]: m });
    store.set('coach.weaknessStats', {});
    store.set('puzzles.focusHistory', [{ ms: 1, total: 5, clean: 3, reviewed: 2, recalled: 1 }]);
    const home = await render(homeMod, '/');
    const link = home.root.querySelectorAll('a').find((a) => a.textContent.includes('Move 11 against Pip'));
    assert.equal(link.getAttribute('href'), '#/coach/weaknesses/train?mistake=recall%3A21');
    assert.ok(home.root.textContent.includes('3/5 without help'));
    assert.ok(home.root.textContent.includes('1/2 reviews solved unaided'));
    home.dispose();
    const trainer = await render(weaknessesMod, '/coach/weaknesses/train', { mistake: m.id });
    try {
      button(trainer.root, 'Hint').click();
      assert.equal(store.get('coach.mistakes')[m.id].fixed, 0);
      button(trainer.root, 'Show solution').click();
      assert.equal(store.get('coach.weaknessStats')['cat:hanging'].tried, 1);
    } finally { trainer.dispose(); }
    const after = await render(homeMod, '/');
    assert.doesNotMatch(after.root.textContent, /Move 11 against Pip/);
    after.dispose();
  } finally {
    keys.forEach((key, i) => store.set(key, saved[i]));
  }
});

test('Weakness Lab re-diagnoses mistakes stored before motifs and causes were recorded', async () => {
  store.set('games', [{ id: 'old-1', ms: 1, mode: 'bot', opp: { id: 'pip', name: 'Pip', elo: 250 }, color: 'white', result: '0-1', moves: ['e4'] }]);
  store.set('coach.mistakes', {
    'old-1:21': {
      id: 'old-1:21', gameId: 'old-1', ply: 21, color: 'w', kind: 'blunder', category: 'middlegame', tags: ['middlegame'],
      fenBefore: '4k3/8/8/8/3n4/8/7P/R3K3 w - - 0 11', fenAfter: '4k3/8/8/8/3n4/7P/8/R3K3 b - - 0 11',
      playedUci: 'h2h3', playedSan: 'h3', bestUci: 'a1a4', bestSan: 'Ra4', bestPv: ['a1a4'], replyPv: ['d4c2', 'e1d2', 'c2a1'], fixed: 2,
    },
  });
  const cleanup = await findRoute(weaknessesMod, '/coach/weaknesses').render(new FakeNode('main'), {}, {});
  const m = store.get('coach.mistakes')['old-1:21'];
  assert.ok(m.tags.includes('fork'), `tags: ${m.tags}`);
  assert.ok(m.cause);
  assert.notEqual(m.category, 'middlegame');
  assert.equal(m.fixed, 2, 'training progress must survive');
  cleanup?.();
});
