// Bot selection (/bots): hero of the selected bot, category rows, and the game setup sheet.
import { h, icon, avatar, sheet, closeSheets, segmented, toggle, toast, sideKing, ARROW_PREFS, ARROW_LEGEND } from '/js/ui.js';
import { store } from '/js/store.js';
import { frame, navigate, buildPath } from '/js/router.js';
import { fenProblem } from '/js/engine.js';
import { getJSON, estimateStrength } from '/js/screens/home.js';
import { ASSISTS, ASSIST_LABELS, pick, setKids } from '/js/screens/game.js';

const SETUP_KEY = 'chesslab:playSetup';
const TCS = [
  { value: 'none', label: 'None' }, { value: '1+0', label: '1 min' }, { value: '3+0', label: '3 min' }, { value: '3+2', label: '3 | 2' },
  { value: '5+0', label: '5 min' }, { value: '10+0', label: '10 min' }, { value: '15+10', label: '15 | 10' }, { value: '30+0', label: '30 min' },
];
const MODE_DESC = {
  challenge: 'No help at all — just you against the bot.',
  friendly: 'Hints, takebacks, eval bar and move feedback all on. Arrows follow the Arrows switches below.',
  custom: 'Choose exactly which assists you want.',
};
const CATEGORY_ORDER = ['human', 'beginner', 'intermediate', 'advanced', 'expert', 'master', 'engine', 'legends'];

function loadSetup() {
  const s = store.get('settings') || {};
  const defaults = {
    color: 'random', mode: 'friendly', tc: 'none', start: 'standard', course: '', fen: '',
    assist: ['hints', 'takebacks', s.evalBar !== false ? 'eval' : null, s.moveFeedback !== false ? 'feedback' : null].filter(Boolean),
  };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(SETUP_KEY) || '{}') };
  } catch {
    return defaults;
  }
}
function saveSetup(setup) {
  try { localStorage.setItem(SETUP_KEY, JSON.stringify(setup)); } catch { /* private mode */ }
}

function recordOf(id) {
  return { w: 0, l: 0, d: 0, ...(store.get(`bots.${id}`) || {}) };
}

function recommendedBot(data) {
  const games = store.get('games') || [];
  const last = games.find((g) => g.mode === 'bot' && g.opp?.id);
  const lastBot = last && data.bots.find((b) => b.id === last.opp.id);
  if (lastBot) return lastBot;
  const target = estimateStrength() || store.get('coach.playRating') || 800;
  return data.bots.filter((b) => b.category !== 'legends')
    .reduce((best, b) => (Math.abs(b.elo - target) < Math.abs(best.elo - target) ? b : best));
}

function openSetup(bot) {
  const setup = loadSetup();
  const colorBtns = ['white', 'random', 'black'].map((c) => h('button', {
    class: `setup-color${setup.color === c ? ' active' : ''}`,
    onclick: () => {
      setup.color = c;
      colorBtns.forEach((b, i) => b.classList.toggle('active', ['white', 'random', 'black'][i] === c));
    },
  }, sideKing(c), c[0].toUpperCase() + c.slice(1)));

  const modeDesc = h('div', { class: 'setup-mode-desc' }, MODE_DESC[setup.mode]);
  const assistBox = h('div', { class: 'setup-assists' },
    ASSISTS.map((a) => toggle(ASSIST_LABELS[a], setup.assist.includes(a), (v) => {
      setup.assist = v ? [...new Set([...setup.assist, a])] : setup.assist.filter((x) => x !== a);
    })));
  // Arrows are a saved preference shared with Settings and the in-game Options, not part of the mode.
  const arrowBox = h('div', { class: 'setup-assists' },
    ARROW_PREFS.map(({ key, label }) => toggle(label, store.get(`settings.${key}`) === true, (v) => store.set(`settings.${key}`, v))),
    h('div', { class: 'setup-mode-desc' }, `${ARROW_LEGEND} Challenge mode never shows arrows.`));
  assistBox.hidden = setup.mode !== 'custom';
  const modeSeg = segmented([
    { value: 'challenge', label: 'Challenge' }, { value: 'friendly', label: 'Friendly' }, { value: 'custom', label: 'Custom' },
  ], setup.mode, (v) => {
    setup.mode = v;
    modeDesc.textContent = MODE_DESC[v];
    assistBox.hidden = v !== 'custom';
  });

  const tcChips = TCS.map((t) => h('button', {
    class: `chip${setup.tc === t.value ? ' active' : ''}`,
    onclick: () => {
      setup.tc = t.value;
      tcChips.forEach((c, i) => c.classList.toggle('active', TCS[i].value === t.value));
    },
  }, t.label));

  // Start position
  const courseSel = h('select', { class: 'select', onchange: (e) => { setup.course = e.target.value; } }, h('option', { value: '' }, 'Loading openings…'));
  const fenInput = h('input', { class: 'text-input', type: 'text', placeholder: 'Paste a FEN', value: setup.fen || '', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const fenErr = h('div', { class: 'setup-fen-err' });
  fenInput.addEventListener('input', () => {
    setup.fen = fenInput.value.trim();
    fenErr.textContent = setup.fen ? fenProblem(setup.fen) || '' : '';
  });
  const courseWrap = h('div', null, courseSel);
  const fenWrap = h('div', null, fenInput, fenErr);
  const syncStart = () => {
    courseWrap.hidden = setup.start !== 'opening';
    fenWrap.hidden = setup.start !== 'fen';
  };
  const startSeg = segmented([
    { value: 'standard', label: 'Standard' }, { value: 'opening', label: 'Opening' }, { value: 'fen', label: 'Position' },
  ], setup.start, (v) => { setup.start = v; syncStart(); });
  syncStart();
  let courses = [];
  getJSON('/data/openings/courses/index.json').then((list) => {
    courses = (list || []).slice().sort((a, b) => a.name.localeCompare(b.name));
    setKids(courseSel, courses.map((c) => h('option', { value: c.id, selected: c.id === setup.course }, `${c.name} (${c.side === 'white' ? 'White' : 'Black'})`)));
    if (!courses.some((c) => c.id === setup.course) && courses[0]) setup.course = courses[0].id;
  });

  const body = h('div', { class: 'setup' },
    h('div', { class: 'row' }, avatar(bot.avatar, 44), h('div', null, h('div', { style: { fontWeight: 800 } }, bot.name), h('div', { class: 'muted', style: { fontSize: '13px' } }, `Rating ${bot.elo}`))),
    h('div', null, h('div', { class: 'setup-label' }, 'I play as'), h('div', { class: 'setup-colors' }, colorBtns)),
    h('div', null, h('div', { class: 'setup-label' }, 'Mode'), modeSeg, modeDesc, assistBox),
    h('div', null, h('div', { class: 'setup-label' }, 'Arrows'), arrowBox),
    h('div', null, h('div', { class: 'setup-label' }, 'Time control'), h('div', { class: 'setup-tc' }, tcChips)),
    h('div', { class: 'setup-start' }, h('div', { class: 'setup-label' }, 'Start from'), startSeg, courseWrap, fenWrap),
  );

  closeSheets(); // a second tap on Play must not stack another one
  const s = sheet({
    title: 'Game setup', body,
    actions: [{
      label: 'Play', kind: 'primary', onClick: () => {
        const q = { bot: bot.id, color: setup.color, mode: setup.mode, tc: setup.tc };
        if (setup.mode === 'custom') q.assist = setup.assist.join(',') || 'none';
        if (setup.start === 'opening') {
          const c = courses.find((x) => x.id === setup.course);
          if (!c) { toast('Pick an opening', { kind: 'bad' }); return; }
          q.moves = c.first;
          q.from = c.name;
          if (setup.color === 'random') q.color = c.side;
        } else if (setup.start === 'fen') {
          const problem = setup.fen ? fenProblem(setup.fen) : 'Enter a FEN';
          if (problem) { fenErr.textContent = problem; return; }
          q.fen = setup.fen;
        }
        saveSetup(setup);
        s.close();
        navigate(buildPath('/play', q));
      },
    }],
  });
}

async function render(root, params, query) {
  const { body } = frame(root, { title: 'Play Bots', back: false });
  const data = await getJSON('/data/bots.json');
  if (!data) {
    body.append(h('div', { class: 'empty-state' }, h('p', { class: 'muted' }, 'Could not load the bots.')));
    return;
  }
  let selected = data.bots.find((b) => b.id === query.bot) || recommendedBot(data);
  const hero = h('div', { class: 'bots-hero' });
  const tiles = new Map();

  function renderHero() {
    const b = selected;
    const rec = recordOf(b.id);
    const cat = data.categories.find((c) => c.id === b.category);
    const intro = pick(b.chat?.intro) || `Hi, I'm ${b.name}.`;
    setKids(hero,
      h('div', { class: 'bots-speech' }, intro),
      avatar(b.avatar, 112),
      h('div', { class: 'bots-hero-name' }, b.name, rec.w ? h('span', { class: 'bots-tile-check', style: { position: 'static' } }, icon('check')) : null),
      h('div', { class: 'bots-hero-meta' },
        h('span', `${b.elo}`),
        b.country ? h('span', { class: 'play-flag' }, b.country) : null,
        cat ? h('span', cat.name) : null,
        b.style ? h('span', { class: 'muted' }, b.style) : null),
      h('div', { class: 'bots-hero-bio' }, b.bio || ''),
      rec.w + rec.l + rec.d ? h('div', { class: 'bots-record' },
        h('span', { class: 'pill w' }, `${rec.w} W`), h('span', { class: 'pill l' }, `${rec.l} L`), h('span', { class: 'pill' }, `${rec.d} D`)) : null,
      h('button', { class: 'btn btn-primary bots-play', onclick: () => openSetup(selected) }, 'Play'),
    );
  }

  function select(b, scroll = true) {
    selected = b;
    for (const [id, el] of tiles) el.classList.toggle('selected', id === b.id);
    renderHero();
    history.replaceState(null, '', `#${buildPath('/bots', { bot: b.id })}`);
    if (scroll) body.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const coach = data.coach;
  const coachCard = h('a', { class: 'card bots-coach tap', href: '#/play?coach=1' },
    avatar(coach?.avatar || '/img/coach.svg', 48),
    h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', { style: { fontWeight: 800 } }, `Play ${coach?.name || 'Coach Elias'}`),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, `Adapts to you (now ${store.get('coach.playRating') || 800}) and explains every move.`)),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));

  const friendCard = h('a', { class: 'card bots-coach tap', href: '#/play/friend', style: { marginTop: '8px' } },
    h('span', { class: 'wk-cat-icon priority', style: { width: '48px', height: '48px', borderRadius: '14px' } }, icon('users', 24)),
    h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', { style: { fontWeight: 800 } }, 'Play a Friend (2 devices)'),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, 'Create a private room code or share an invite link to play live.')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));

  const cameraCard = h('a', { class: 'card bots-coach tap', href: '#/play/camera', style: { marginTop: '8px' } },
    h('span', { class: 'wk-cat-icon priority', style: { width: '48px', height: '48px', borderRadius: '14px' } }, icon('target', 24)),
    h('div', { style: { flex: 1, minWidth: 0 } },
      h('div', { style: { fontWeight: 800 } }, 'Real board (camera)'),
      h('div', { class: 'muted', style: { fontSize: '13px' } }, 'Play on a real chessboard. The camera copies every move here.')),
    h('span', { class: 'list-item-chevron' }, icon('chevron', 18)));

  const sections = [];
  const cats = data.categories.slice().sort((a, b) => CATEGORY_ORDER.indexOf(a.id) - CATEGORY_ORDER.indexOf(b.id));
  for (const cat of cats) {
    const bots = data.bots.filter((b) => b.category === cat.id).sort((a, b) => a.elo - b.elo);
    if (!bots.length) continue;
    const beaten = bots.filter((b) => recordOf(b.id).w > 0).length;
    sections.push(
      h('div', { class: 'bots-cat-head' },
        h('span', { class: 'bots-cat-name' }, cat.name),
        h('span', { class: 'bots-cat-range' }, `${cat.range ? `${cat.range[0]}–${cat.range[1]}` : ''}${beaten ? ` · ${beaten}/${bots.length} beaten` : ''}`)),
      cat.description ? h('div', { class: 'bots-cat-desc' }, cat.description) : null,
      h('div', { class: 'bots-row' }, bots.map((b) => {
        const rec = recordOf(b.id);
        const el = h('button', { class: `bots-tile${b.id === selected.id ? ' selected' : ''}`, onclick: () => select(b) },
          avatar(b.avatar, 64),
          rec.w ? h('span', { class: 'bots-tile-check' }, icon('check')) : null,
          h('span', { class: 'bots-tile-name' }, b.name.split(' ')[0]),
          h('span', { class: 'bots-tile-elo' }, String(b.elo)));
        tiles.set(b.id, el);
        return el;
      })),
    );
  }
  renderHero();
  body.append(hero, h('div', { class: 'section-title', style: { marginTop: '18px' } }, 'Coach & Friends'), coachCard, friendCard, cameraCard, ...sections.filter(Boolean));
  // bring the selected tile into view inside its row (horizontal only)
  requestAnimationFrame(() => {
    const t = tiles.get(selected.id);
    const row = t?.parentElement;
    if (row) row.scrollLeft = Math.max(0, t.offsetLeft - row.offsetLeft - row.clientWidth / 2 + t.clientWidth / 2);
  });
}

export const routes = [{ path: '/bots', tab: 'bots', title: 'Bots', render }];
