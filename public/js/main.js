// App entry: loads screen modules, routes the hash, renders the tab bar, applies settings.
import { h, icon, toast } from '/js/ui.js';
import { store } from '/js/store.js';
import { sound } from '/js/sound.js';
import { voice } from '/js/voice.js';
import { currentPath, onRouteChange, parse, navigate } from '/js/router.js';

const SCREENS = ['home', 'me', 'bots', 'game', 'review', 'analysis', 'coach', 'lesson', 'masters', 'puzzles', 'openings'];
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
  voice.stop();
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

function applySettings() {
  const s = store.get('settings') || {};
  document.documentElement.dataset.boardTheme = s.boardTheme || 'green';
  sound.setEnabled(s.sound !== false);
  voice.setEnabled(s.voice !== false);
  if (s.voiceName) voice.setVoice(s.voiceName);
  voice.setRate(s.voiceRate || 1);
}

function unlockOnce() {
  const unlock = () => {
    sound.unlock();
    voice.unlock();
    window.removeEventListener('pointerdown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
}

async function boot() {
  applySettings();
  store.subscribe(applySettings);
  unlockOnce();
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
    navigator.serviceWorker.register('/sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) toast('Update ready — reopen the app to use it');
        });
      });
    }).catch(() => {});
  }
}

boot();
