// App entry: loads screen modules, routes the hash, renders the tab bar, applies settings.
import { h, icon, avatar, toast, formatCoachText, voiceWave, closeSheets } from '/js/ui.js';
import { store } from '/js/store.js';
import { sound } from '/js/sound.js';
import { voice } from '/js/voice.js';
import { currentPath, onRouteChange, parse, navigate } from '/js/router.js';
import { registerBoard3DModule } from '/js/board.js';

const SCREENS = ['home', 'me', 'bots', 'game', 'review', 'analysis', 'coach', 'lesson', 'masters', 'puzzles', 'openings', 'weaknesses', 'multiplayer', 'camera'];
const TABS = [
  { id: 'home', label: 'Home', icon: 'home', path: '/' },
  { id: 'coach', label: 'Coach', icon: 'coach', path: '/coach' },
  { id: 'bots', label: 'Bots', icon: 'bot', path: '/bots' },
  { id: 'puzzles', label: 'Puzzles', icon: 'puzzle', path: '/puzzles' },
  { id: 'openings', label: 'Openings', icon: 'book', path: '/openings' },
];

const view = document.getElementById('view');
const tabbar = document.getElementById('tabbar');
const routes = [];
const lastPathForTab = {};
let cleanup = null;
let renderSeq = 0;

function compile(route) {
  const names = [];
  const re = new RegExp('^' + route.path.replace(/\/+$/, '').replace(/:([A-Za-z_]+)/g, (_, n) => { names.push(n); return '([^/]+)'; }) + '/?$');
  return { ...route, re, names };
}

function match(path) {
  for (const r of routes) {
    const m = r.re.exec(path);
    if (m) {
      const params = {};
      r.names.forEach((n, i) => { params[n] = decodeURIComponent(m[i + 1]); });
      return { route: r, params };
    }
  }
  return null;
}

function renderTabbar(activeTab) {
  tabbar.replaceChildren(...TABS.map((t) => h('a', {
    class: `tabbar-item${t.id === activeTab ? ' active' : ''}`,
    href: '#' + (t.id === activeTab ? t.path : (lastPathForTab[t.id] || t.path)),
    onclick: (e) => {
      if (t.id === activeTab) { e.preventDefault(); navigate(t.path); }
    },
  }, icon(t.icon), h('span', t.label))));
}

async function render(fullPath) {
  const seq = ++renderSeq;
  const { path, query } = parse(fullPath);
  const found = match(path);
  if (typeof cleanup === 'function') {
    try { cleanup(); } catch (e) { console.error(e); }
  }
  cleanup = null;
  closeSheets();
  voice.stop();
  voice.dismissCaption();
  view.replaceChildren();
  if (!found) {
    navigate('/', { replace: true });
    return;
  }
  const { route, params } = found;
  const tab = route.tab || 'home';
  if (!route.hideTabbar) lastPathForTab[tab] = fullPath;
  tabbar.hidden = !!route.hideTabbar;
  renderTabbar(tab);
  document.title = route.title ? `${route.title} · Chess Lab` : 'Chess Lab';
  const root = h('div', { class: 'view-root' });
  view.append(root);
  try {
    const result = await route.render(root, params, query);
    if (seq !== renderSeq) {
      if (typeof result === 'function') result();
      return;
    }
    cleanup = result;
  } catch (err) {
    console.error(err);
    if (seq !== renderSeq) return;
    root.replaceChildren(h('div', { class: 'screen' }, h('div', { class: 'screen-body empty-state' },
      h('h2', 'Something went wrong'), h('p', { class: 'muted' }, String(err?.message || err)),
      h('button', { class: 'btn btn-primary', onclick: () => navigate('/') }, 'Go home'))));
  }
}

const darkQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function resolveTheme(pref) {
  if (pref === 'dark') return 'dark';
  if (pref === 'auto') return darkQuery?.matches ? 'dark' : 'light';
  return 'light';
}

function applySettings() {
  let s = store.get('settings') || {};
  // One-time v32 upgrade: activate Real 3D Staunton wood board by default on existing installs
  // (stamps updatedAt.settings so cloud sync propagates it; any later user switch is preserved).
  if (!s.boardThemeV32) {
    store.update('settings', (cur) => ({
      ...(cur || {}),
      boardTheme: 'wood3d',
      board3dAngle: cur?.board3dAngle || 'seated',
      boardThemeV32: true,
    }));
    s = store.get('settings') || s;
  }
  const resolved = resolveTheme(s.theme || 'light');
  document.documentElement.dataset.theme = resolved;
  const boardTheme = s.boardTheme || 'wood3d';
  document.documentElement.dataset.boardTheme = boardTheme;
  document.documentElement.dataset.board3dAngle = s.board3dAngle || 'seated';
  if (boardTheme === 'wood3d' && typeof window !== 'undefined' && typeof window.WebGLRenderingContext !== 'undefined') {
    import('/js/board3d.js').then((mod) => {
      registerBoard3DModule(mod);
      return mod.preload3D();
    }).catch(() => {});
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#252320' : '#f4f3ef');
  sound.setEnabled(s.sound !== false);
  voice.setEnabled(s.voice !== false);
  voice.setCaptions(s.captions !== false);
  voice.setVoice(s.voiceName || null);
  voice.setRate(s.voiceRate || 1);
}
darkQuery?.addEventListener?.('change', () => {
  if ((store.get('settings.theme') || 'light') === 'auto') applySettings();
});

/**
 * Global floating visual Coach Caption bar: ensures that whenever Coach Elias speaks on a screen
 * without a visible inline coach bubble (or when forced, e.g., Settings voice test), users with
 * audio muted still see the full formatted coach commentary and can toggle audio in one tap.
 */
function mountLiveCaption() {
  const statusEl = h('span', { class: 'cc-status' });
  const textEl = h('div', { class: 'cc-text' });
  const muteBtn = h('button', {
    class: 'cc-btn',
    type: 'button',
    'aria-label': 'Toggle coach voice',
    onclick: () => {
      voice.unlock();
      const next = !voice.enabled;
      store.set('settings.voice', next);
      voice.setEnabled(next);
      if (next && voice.state.text) voice.speak(voice.state.text, { forceCaption: voice.state.forceCaption, inline: voice.state.inline });
    },
  });
  const closeBtn = h('button', {
    class: 'cc-btn',
    type: 'button',
    'aria-label': 'Dismiss caption',
    onclick: () => { clearTimeout(hideTimer); bar.classList.remove('show'); voice.dismissCaption(); },
  }, icon('close', 15));

  const av = avatar('/img/coach.svg', 34);
  const bar = h('aside', { class: 'coach-caption', role: 'status', 'aria-live': 'polite' },
    av,
    h('div', { class: 'cc-body' },
      h('div', { class: 'cc-head' }, h('span', { class: 'cc-name' }, 'Coach Elias'), statusEl),
      textEl,
    ),
    h('div', { class: 'cc-actions' }, muteBtn, closeBtn),
  );
  document.getElementById('app').appendChild(bar);

  let hideTimer = 0;
  let lastId = -1;

  voice.subscribe((st) => {
    const hasInline = !st.forceCaption && (st.inline || !!view.querySelector('[data-coach-inline]'));
    const shouldShow = !!st.text && (st.forceCaption || (st.captions && !hasInline));

    if (!shouldShow) {
      clearTimeout(hideTimer);
      bar.classList.remove('show');
      return;
    }

    if (st.id !== lastId) {
      lastId = st.id;
      textEl.replaceChildren(formatCoachText(st.text));
    }

    av.classList.toggle('speaking', st.speaking);
    muteBtn.replaceChildren(icon(st.enabled ? 'volume' : 'volume-off', 16));
    muteBtn.classList.toggle('muted', !st.enabled);

    if (!st.enabled) {
      statusEl.replaceChildren(h('span', { class: 'cc-badge muted' }, 'Audio off · Reading'));
    } else if (st.loading) {
      statusEl.replaceChildren(h('span', { class: 'cc-badge' }, 'Connecting…'));
    } else if (st.speaking) {
      statusEl.replaceChildren(h('span', { class: 'cc-badge live' }, voiceWave(), st.source === 'neural' ? 'HD Voice' : 'Speaking'));
    } else {
      statusEl.replaceChildren(h('span', { class: 'cc-badge' }, 'Coach note'));
    }

    bar.classList.toggle('has-tabbar', !tabbar.hidden);
    bar.classList.add('show');

    clearTimeout(hideTimer);
    if (!st.speaking && !st.loading) {
      const words = st.text.split(/\s+/).length;
      const ms = st.enabled ? 3800 : Math.max(4800, Math.min(9500, 2400 + words * 280));
      hideTimer = setTimeout(() => { bar.classList.remove('show'); voice.dismissCaption(); }, ms);
    }
  });
}

function unlockOnce() {
  // iOS Safari requires touchend/click (not just pointerdown) to reliably unlock
  // both HTMLAudioElement and AudioContext; both unlock() calls are fast no-ops once unlocked.
  const unlock = () => {
    sound.unlock();
    voice.unlock();
  };
  for (const ev of ['pointerdown', 'touchstart', 'touchend', 'click']) {
    window.addEventListener(ev, unlock, { capture: true, passive: true });
  }
}

/**
 * The taller root in app.css only helps when iOS answers by growing the app to the full screen. When it
 * does not, the page stays taller than the screen and can slide under the finger: go back to a root that fits.
 */
function settleHeight() {
  const root = document.documentElement;
  let timer = 0;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (root.offsetHeight > window.innerHeight + 1) root.classList.add('fit-screen');
    }, 1500);
  };
  window.addEventListener('resize', arm);
  arm();
}

async function boot() {
  settleHeight();
  applySettings();
  store.subscribe(applySettings);
  unlockOnce();
  mountLiveCaption();
  const loaded = await Promise.allSettled(SCREENS.map((name) => import(`/js/screens/${name}.js`)));
  loaded.forEach((res, i) => {
    if (res.status === 'fulfilled') {
      for (const r of res.value.routes || []) routes.push(compile(r));
    } else {
      console.error(`screen ${SCREENS[i]} failed to load`, res.reason);
    }
  });
  // Longer / more specific patterns first so '/puzzles/rated' beats '/puzzles/:x'.
  routes.sort((a, b) => b.path.split('/').length - a.path.split('/').length || a.names.length - b.names.length);
  onRouteChange(render);
  render(currentPath());
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadController = !!navigator.serviceWorker.controller;
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && !reloaded) {
        reloaded = true;
        location.reload();
      }
    });
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
      reg.update().catch(() => {});
    }).catch(() => {});
  }
}

boot();
