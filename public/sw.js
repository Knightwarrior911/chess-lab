// Chess Lab service worker — offline-first shell + assets, network-first HTML,
// never caches /api/ (progress sync must always hit the network or fail loudly).

const VERSION = 'v41';
const CACHE = `chesslab-${VERSION}`;
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/css/app.css?v=41',
  '/css/screens/shell.css?v=41',
  '/css/screens/play.css?v=41',
  '/css/screens/coach.css?v=41',
  '/css/screens/puzzles.css?v=41',
  '/css/screens/openings.css?v=41',
  '/css/screens/phone.css?v=41',
  '/img/coach.svg',
  '/data/drills.json',
  '/data/beat1500.json',
  '/data/lessons/index.json',
  '/data/bots.json',
  '/data/puzzles/manifest.json',
  '/data/openings/courses/index.json',
  '/data/tips.json',
  '/js/engine/stockfish-19-lite-single.js',
  '/js/engine/stockfish-19-lite-single.wasm',
  '/js/vendor/chess.js',
  '/js/main.js?v=41',
  '/js/retest.js',
  '/js/ui.js',
  '/js/store.js',
  '/js/board.js',
  '/js/board3d.js',
  '/js/vendor/three.min.js',
  '/js/vendor/GLTFLoader.js',
  '/models/staunton.glb',
  '/models/board_cabinet.glb',
  '/js/plan.js',
  '/js/controls.js',
  '/js/goal.js',
  '/js/voice.js',
  '/js/sound.js',
  '/js/engine.js',
  '/js/human.js',
  '/js/analysis.js',
  '/js/explain.js',
  '/js/tactics.js',
  '/js/vision.js',
  '/js/strategy.js',
  '/js/glicko.js',
  '/js/puzzledb.js',
  '/js/mini.js',
  '/js/router.js',
  '/js/explorer.js',
  '/js/catalog.js',
  '/js/screens/home.js',
  '/js/screens/me.js',
  '/js/screens/bots.js',
  '/js/screens/game.js',
  '/js/screens/review.js',
  '/js/screens/analysis.js',
  '/js/screens/coach.js',
  '/js/screens/lesson.js',
  '/js/screens/masters.js',
  '/js/screens/puzzles.js',
  '/js/screens/openings.js',
  '/js/screens/weaknesses.js',
  '/js/screens/multiplayer.js',
  '/js/screens/camera.js',
];
const NETWORK_FIRST_PREFIXES = ['/js/', '/css/'];
const SWR_PREFIXES = ['/img/', '/icons/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const response = await fetch(url, { cache: 'no-cache' });
            if (response.ok) await cache.put(url, response);
          } catch {
            // Tolerate assets that don't exist yet (other modules still building).
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => name.startsWith('chesslab-') && name !== CACHE).map((name) => caches.delete(name))
      );
      await self.clients.claim();
    })()
  );
});

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

async function networkFirstNavigation(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put('/index.html', response.clone());
    return response;
  } catch {
    const cached = await cache.match('/index.html');
    if (cached) return cached;
    throw new Error('offline and no cached shell');
  }
}

async function networkFirstAsset(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    return cached || Response.error();
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  return cached || (await network) || Response.error();
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request, { cache: 'no-cache' });
  if (response.ok) cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (!isSameOrigin(url)) return;
  if (url.pathname.startsWith('/api/')) return; // never cache progress sync

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }
  if (url.pathname.startsWith('/data/')) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (url.pathname.startsWith('/js/engine/') || url.pathname.startsWith('/js/vendor/')) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (NETWORK_FIRST_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(networkFirstAsset(request));
    return;
  }
  if (SWR_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
