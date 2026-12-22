// Live 2-Player Multiplayer (/play/friend):
// Private room codes & shareable iOS invite links for playing a friend on two iPhones.
// Syncs moves, clocks, draw/takeback offers, and rematches via /api/rooms; saves finished
// games to the local Game Archive for immediate Game Review with Coach Elias.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, icon, avatar, toast, sheet, confirmDialog, toggle } from '/js/ui.js';
import { store } from '/js/store.js';
import { sound, soundForMove } from '/js/sound.js';
import { navigate, back, frame, buildPath } from '/js/router.js';
import {
  boardSettings, capturedRow, renderMoveList, setKids, copyText, colorName,
} from '/js/screens/game.js';
import { pgnOf } from '/js/screens/me.js';
import { createPlanMode } from '/js/plan.js';

const ACTIVE_KEY = 'chesslab:activeRoom';
const NICK_KEY = 'chesslab:friendNick';
const TCS = [
  { id: 'none', label: 'No clock' },
  { id: '3+0', label: '3 min' },
  { id: '5+0', label: '5 min' },
  { id: '5+3', label: '5 | 3' },
  { id: '10+0', label: '10 min' },
  { id: '10+5', label: '10 | 5' },
  { id: '15+10', label: '15 | 10' },
  { id: '30+0', label: '30 min' },
];

function fmtCode(code) {
  const s = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 6 ? `${s.slice(0, 3)} · ${s.slice(3)}` : s;
}

function fmtClock(ms) {
  const s = Math.max(0, Math.ceil((ms || 0) / 1000));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  if (ms != null && ms < 20000 && ms > 0) {
    return `${m}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
  }
  return `${m}:${String(sec).padStart(2, '0')}`;
}

function savedNick() {
  try {
    const n = localStorage.getItem(NICK_KEY);
    if (n) return n;
  } catch { /* ignore */ }
  const prof = store.get('profile.name');
  return prof && prof !== 'You' ? prof : '';
}

function saveNick(name) {
  const clean = String(name || '').trim().slice(0, 24);
  if (!clean) return;
  try { localStorage.setItem(NICK_KEY, clean); } catch { /* ignore */ }
  if ((store.get('profile.name') || 'You') === 'You') store.set('profile.name', clean);
}

function loadActiveRoom() {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveActiveRoom(info) {
  try {
    if (!info) localStorage.removeItem(ACTIVE_KEY);
    else localStorage.setItem(ACTIVE_KEY, JSON.stringify(info));
  } catch { /* ignore */ }
}

function inviteUrl(code) {
  return `${location.origin}/#${buildPath('/play/friend', { join: code })}`;
}

async function apiFetch(path, { method = 'GET', body = null, token = null, timeoutMs = 10000, signal = null } = {}) {
  const headers = { 'X-Chess-Request': '1' };
  if (body != null) headers['Content-Type'] = 'application/json';
  if (token) headers['X-Room-Token'] = token;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const resp = await fetch(path, {
      method,
      headers,
      body: body != null ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await resp.json(); } catch { data = null; }
    if (!resp.ok) {
      const err = new Error(data?.error || `Request failed (${resp.status})`);
      err.status = resp.status;
      throw err;
    }
    return data;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function shareInvite(code, hostName) {
  const url = inviteUrl(code);
  const text = `${hostName || 'I'} invited you to a live Chess Lab game! Room code: ${code}`;
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({ title: 'Play Chess with me', text, url });
      return;
    } catch (e) {
      if (e?.name === 'AbortError') return;
    }
  }
  await copyText(`${text}\n${url}`, 'Invite link copied');
}

// ------------------------------------------------------------------ Lobby

async function renderLobby(root, params, query = {}) {
  const { body } = frame(root, { title: 'Play a Friend', back: '/', bodyClass: 'mp-lobby' });
  const active = loadActiveRoom();
  const joinParam = String(query.join || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  let name = savedNick();
  let color = 'random';
  let tc = '10+0';
  let allowTakebacks = true;
  let dead = false;

  const stack = h('div', { class: 'stack' });
  body.append(stack);

  // 1. Direct invite landing card (when brother taps shared link!)
  if (joinParam.length === 6) {
    const inviteSlot = h('div', { class: 'card mp-invite-card' },
      h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', `Checking room ${fmtCode(joinParam)}…`)));
    stack.append(inviteSlot);

    apiFetch(`/api/rooms/${encodeURIComponent(joinParam)}`, {
      token: active?.code === joinParam ? active.token : null,
    }).then((res) => {
      if (dead) return;
      const room = res.room;
      if (room.yourColor && active?.code === joinParam) {
        navigate(`/play/friend/${joinParam}`, { replace: true });
        return;
      }
      const host = room.white?.name || room.black?.name || 'Your friend';
      const openSeat = !room.white ? 'White' : !room.black ? 'Black' : null;
      const nickIn = h('input', {
        class: 'text-input',
        type: 'text',
        placeholder: 'Your name',
        value: name || '',
        maxlength: 24,
        'aria-label': 'Your name',
      });
      const joinBtn = h('button', {
        class: 'btn btn-primary btn-block',
        disabled: !openSeat,
        onclick: async () => {
          const myName = nickIn.value.trim() || 'Friend';
          saveNick(myName);
          joinBtn.disabled = true;
          joinBtn.textContent = 'Joining…';
          try {
            const j = await apiFetch(`/api/rooms/${encodeURIComponent(joinParam)}/join`, {
              method: 'POST',
              body: { name: myName },
            });
            saveActiveRoom({ code: j.code, token: j.token, color: j.color, name: myName, oppName: host });
            navigate(`/play/friend/${j.code}`, { replace: true });
          } catch (e) {
            toast(e.message || 'Could not join room', { kind: 'bad' });
            joinBtn.disabled = false;
            joinBtn.textContent = 'Join Game';
          }
        },
      }, openSeat ? `Join ${host}'s Game (as ${openSeat})` : 'Room is already full');

      inviteSlot.replaceChildren(...[
        h('div', { class: 'home-card-kicker' }, 'Game invite'),
        h('div', { class: 'mp-invite-title' }, `${host} invited you to play`),
        h('div', { class: 'list-item-sub' }, `Room ${fmtCode(joinParam)} · ${room.tc?.label || 'No clock'}${room.allowTakebacks ? ' · Friendly takebacks on' : ''}`),
        openSeat ? h('div', { style: { marginTop: '10px' } }, nickIn) : null,
        h('div', { style: { marginTop: '10px' } }, joinBtn),
      ].filter(Boolean));
    }).catch((e) => {
      if (dead) return;
      inviteSlot.replaceChildren(
        h('div', { class: 'list-item-title' }, 'Invite link expired or not found'),
        h('div', { class: 'list-item-sub' }, e.message || 'Create a new room below and share the link.'));
    });
  }

  // 2. Rejoin active room banner (if user closed Safari/PWA mid-game)
  if (active?.code && active?.token && active.code !== joinParam) {
    const rejoinSlot = h('div');
    stack.append(rejoinSlot);
    apiFetch(`/api/rooms/${encodeURIComponent(active.code)}`, { token: active.token }).then((res) => {
      if (dead) return;
      const r = res.room;
      if (!r || r.status === 'over' || !r.yourColor) {
        saveActiveRoom(null);
        return;
      }
      const opp = r.yourColor === 'w' ? r.black?.name : r.white?.name;
      rejoinSlot.replaceChildren(h('div', { class: 'card mp-rejoin-card' },
        h('div', { class: 'row' },
          h('span', { class: 'wk-cat-icon priority' }, icon('users', 20)),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { class: 'list-item-title' }, opp ? `Resume game vs ${opp}` : `Open room ${fmtCode(active.code)}`),
            h('div', { class: 'list-item-sub' }, r.status === 'waiting' ? 'Waiting for your friend to join' : `${r.moves.length} moves played · ${r.turn === r.yourColor ? 'Your turn' : 'Their turn'}`)),
          h('button', { class: 'btn btn-primary btn-sm', onclick: () => navigate(`/play/friend/${active.code}`) }, 'Resume'))));
    }).catch(() => {});
  }

  // 3. Create Private Room card
  const nameInput = h('input', {
    class: 'text-input',
    type: 'text',
    placeholder: 'Your name (e.g. Vinit)',
    value: name,
    maxlength: 24,
    'aria-label': 'Your display name',
  });
  nameInput.addEventListener('input', () => { name = nameInput.value; });

  const colorOpts = ['white', 'random', 'black'];
  const king = (c) => h('span', { class: `setup-king ${c}`, style: c === 'random' ? null : { backgroundImage: `url(/img/pieces/cburnett/${c === 'white' ? 'w' : 'b'}K.svg)` } });
  const colorBtns = colorOpts.map((c) => h('button', {
    class: `setup-color${color === c ? ' active' : ''}`,
    type: 'button',
    onclick: () => {
      color = c;
      colorBtns.forEach((b, i) => b.classList.toggle('active', colorOpts[i] === c));
    },
  }, king(c), c[0].toUpperCase() + c.slice(1)));

  const tcChips = TCS.map((t) => h('button', {
    class: `chip${tc === t.id ? ' active' : ''}`,
    type: 'button',
    onclick: () => {
      tc = t.id;
      tcChips.forEach((b, i) => b.classList.toggle('active', TCS[i].id === t.id));
    },
  }, t.label));

  const createBtn = h('button', {
    class: 'btn btn-primary btn-block',
    onclick: async () => {
      const myName = nameInput.value.trim() || store.get('profile.name') || 'Player 1';
      saveNick(myName);
      createBtn.disabled = true;
      createBtn.textContent = 'Creating room…';
      try {
        const res = await apiFetch('/api/rooms', {
          method: 'POST',
          body: { name: myName, color, tc, allowTakebacks },
        });
        saveActiveRoom({ code: res.code, token: res.token, color: res.color, name: myName });
        navigate(`/play/friend/${res.code}`);
      } catch (e) {
        toast(e.message || 'Could not create room', { kind: 'bad' });
        createBtn.disabled = false;
        createBtn.textContent = 'Create Private Room';
      }
    },
  }, icon('users', 19), h('span', 'Create Private Room'));

  stack.append(h('div', { class: 'card stack mp-card' },
    h('div', null,
      h('div', { class: 'home-card-kicker' }, 'Live 2-player on two devices'),
      h('div', { class: 'home-card-title' }, 'Start a game with your brother or a friend'),
      h('div', { class: 'home-card-sub' }, 'Create a private room and send the link via iMessage or WhatsApp. No login needed for your friend — and both of you can review the game with Coach Elias afterward.')),
    h('div', null, h('div', { class: 'setup-label' }, 'Your name'), nameInput),
    h('div', null, h('div', { class: 'setup-label' }, 'You play as'), h('div', { class: 'setup-colors' }, colorBtns)),
    h('div', null, h('div', { class: 'setup-label' }, 'Time control'), h('div', { class: 'setup-tc' }, tcChips)),
    toggle('Allow friendly takebacks', allowTakebacks, (v) => { allowTakebacks = v; }),
    createBtn));

  // 4. Join by Room Code card
  const codeInput = h('input', {
    class: 'text-input mp-code-input',
    type: 'text',
    placeholder: 'Enter 6-letter code (e.g. K7M4QP)',
    maxlength: 9,
    autocapitalize: 'characters',
    autocomplete: 'off',
    spellcheck: 'false',
    'aria-label': 'Room code',
  });
  const joinCodeBtn = h('button', {
    class: 'btn btn-secondary',
    onclick: async () => {
      const code = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (code.length !== 6) { toast('Enter a 6-character room code', { kind: 'bad' }); return; }
      const myName = nameInput.value.trim() || savedNick() || 'Friend';
      saveNick(myName);
      joinCodeBtn.disabled = true;
      try {
        const existingTok = active?.code === code ? active.token : null;
        const j = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
          method: 'POST',
          token: existingTok,
          body: { name: myName },
        });
        saveActiveRoom({ code: j.code, token: j.token, color: j.color, name: myName });
        navigate(`/play/friend/${j.code}`);
      } catch (e) {
        toast(e.message || 'Could not join room', { kind: 'bad' });
      } finally {
        joinCodeBtn.disabled = false;
      }
    },
  }, 'Join');

  stack.append(h('div', { class: 'card stack' },
    h('div', { class: 'list-item-title' }, 'Have a room code?'),
    h('div', { class: 'row' }, codeInput, joinCodeBtn)));

  return () => { dead = true; };
}

// ------------------------------------------------------------------ Live Room

async function renderRoom(root, params) {
  const code = String(params.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const saved = loadActiveRoom();
  const token = saved?.code === code ? saved.token : null;

  if (!code || code.length !== 6) {
    navigate('/play/friend', { replace: true });
    return;
  }

  let dead = false;
  let room = null;
  let serverOffsetMs = 0; // serverNow - Date.now()
  let pollTimer = null;
  let pollInFlight = false;
  let activePollCtrl = null;
  let lastSyncAt = Date.now();
  let clockTimer = null;
  let timeoutClaimed = false;
  let savedToArchiveId = null;
  let sendingMove = false;
  let syncEpoch = 0; // incremented on every local action so stale in-flight polls are discarded
  let viewPly = 0;
  let plies = []; // [{san, uci, from, to, color, captured}]
  let fens = [START_FEN];
  let chess = new Chess(START_FEN);
  let myColor = saved?.code === code ? saved.color : null;
  let overSheet = null;
  const clockEls = { w: null, b: null };
  let lastStripSig = '';

  // Layout
  const titleEl = h('div', { class: 'play-title-main' }, 'Play a Friend');
  const subEl = h('div', { class: 'play-title-sub' }, `Room ${fmtCode(code)}`);
  const planHeadBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Plan moves', title: 'Plan mode' }, icon('compass', 20));
  const flipBtn = h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board' }, icon('flip', 20));
  const header = h('header', { class: 'screen-header' },
    h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => leaveRoom() }, icon('back')),
    h('div', { class: 'screen-header-title play-title' }, titleEl, subEl),
    h('div', { class: 'screen-header-right' }, planHeadBtn, flipBtn));

  const waitPanel = h('div', { class: 'mp-wait-panel', hidden: true });
  const bannerEl = h('div', { class: 'mp-offer-banner', hidden: true });
  const topStrip = h('div', { class: 'player-strip' });
  const botStrip = h('div', { class: 'player-strip' });
  const boardEl = h('div', { class: 'play-board' });
  const moveListEl = h('div', { class: 'move-list play-moves' });
  const overInline = h('div', { class: 'play-feedback', hidden: true });
  const barEl = h('div', { class: 'play-bar' });
  const screenEl = h('div', { class: 'screen play-screen mp-screen' });

  const board = new Board(boardEl, {
    fen: START_FEN,
    orientation: myColor === 'b' ? 'black' : 'white',
    interactive: 'none',
    ...boardSettings(),
    onMove: (m) => tryCommitLocalMove(m, { animateBoard: false }),
    onSquareTap: () => {
      // Never let a player feel stuck because they accidentally tapped an earlier move in the move list!
      if (!plan.active && room && room.status === 'playing' && room.turn === myColor && viewPly < plies.length && !sendingMove) {
        browse(plies.length);
        toast('Returned to live position — your turn', { kind: 'info' });
      }
    },
  });

  const plan = createPlanMode({
    board,
    screenEl,
    onChange: (on) => {
      planHeadBtn.classList.toggle('plan-active', on);
      renderBar();
    },
    onExit: ({ committed } = {}) => {
      // CRITICAL: If opponent moved (or game ended/changed) while in Plan Mode, plan.js restored
      // the pre-plan baseFen and savedInteractive='none'. Always re-sync to the live room state!
      if (dead || !room) return;
      if (!committed || !sendingMove) {
        const targetFen = fens[viewPly] || START_FEN;
        const lp = plies[viewPly - 1];
        if (board.fen !== targetFen) {
          board.setPosition(targetFen, { animate: true, lastMove: lp ? [lp.from, lp.to] : null });
        } else if (lp) {
          board.setLastMove(lp.from, lp.to);
        }
        updateHeader();
        updateInteractive();
        renderStrips();
        renderMoves();
        renderWaitAndBanners();
        renderBar();
      }
    },
    getState: () => {
      if (!room || room.status === 'waiting') return null;
      const isLive = viewPly === plies.length;
      const myTurn = room.status === 'playing' && room.turn === myColor && isLive && !sendingMove;
      const lp = plies[viewPly - 1];
      return {
        fen: fens[viewPly] || START_FEN,
        lastMove: lp ? [lp.from, lp.to] : null,
        interactive: myTurn ? (myColor === 'w' ? 'white' : 'black') : 'none',
        onMove: (m) => tryCommitLocalMove(m, { animateBoard: false }),
        canCommit: myTurn,
        commitColor: myColor,
        onCommit: (mv) => tryCommitLocalMove(mv, { animateBoard: true }),
      };
    },
  });

  planHeadBtn.onclick = () => {
    if (!room || room.status === 'waiting') return;
    plan.toggle();
  };
  flipBtn.onclick = () => { board.flip(); renderStrips(); };

  screenEl.append(
    header,
    waitPanel,
    bannerEl,
    plan.barEl,
    h('div', { class: 'play-main' }, topStrip, h('div', { class: 'play-board-row' }, boardEl), botStrip),
    moveListEl,
    overInline,
    barEl,
  );
  root.append(screenEl);

  function rebuildFromMoves(moveObjs) {
    const c = new Chess(START_FEN);
    const nextPlies = [];
    const nextFens = [START_FEN];
    for (const m of moveObjs || []) {
      let mv = null;
      try {
        mv = c.move(m.uci ? { from: m.uci.slice(0, 2), to: m.uci.slice(2, 4), promotion: m.uci[4] || undefined } : m.san);
      } catch { mv = null; }
      if (!mv) break;
      nextPlies.push({ san: mv.san, uci: mv.from + mv.to + (mv.promotion || ''), from: mv.from, to: mv.to, color: mv.color, captured: !!mv.captured });
      nextFens.push(c.fen());
    }
    chess = c;
    plies = nextPlies;
    fens = nextFens;
  }

  function liveClocks() {
    if (!room?.clock) return null;
    const base = { w: room.clock.w, b: room.clock.b };
    if (room.status === 'playing' && room.clock.turnStartedAt != null) {
      const elapsed = Math.max(0, (Date.now() + serverOffsetMs) - room.clock.turnStartedAt);
      base[room.turn] = Math.max(0, base[room.turn] - elapsed);
    }
    return base;
  }

  /** Fast clock-only text update (runs 4x/sec with ZERO DOM teardown or image reloading). */
  function updateClocksOnly() {
    if (!room?.clock) return;
    const clk = liveClocks();
    if (!clk) return;
    for (const c of ['w', 'b']) {
      const el = clockEls[c];
      if (!el) continue;
      const ms = clk[c];
      const txt = fmtClock(ms);
      if (el.textContent !== txt) el.textContent = txt;
      const active = room.status === 'playing' && room.turn === c;
      const low = ms < 20000;
      el.classList.toggle('running', active);
      el.classList.toggle('low', low);
    }
  }

  function renderStrips(force = false) {
    if (!room) return;
    const topColor = board.orientation === 'white' ? 'b' : 'w';
    const botColor = topColor === 'w' ? 'b' : 'w';
    const fen = fens[viewPly] || START_FEN;
    const sig = `${board.orientation}|${room.status}|${room.turn}|${room.white?.name || ''}|${room.black?.name || ''}|${fen.split(' ')[0]}|${room.clock ? 1 : 0}`;
    if (!force && sig === lastStripSig) {
      updateClocksOnly();
      return;
    }
    lastStripSig = sig;
    const clk = liveClocks();
    clockEls.w = null;
    clockEls.b = null;
    const fillStrip = (el, c) => {
      const seat = c === 'w' ? room.white : room.black;
      const isMe = c === myColor;
      const active = room.status === 'playing' && room.turn === c;
      const name = seat ? `${seat.name}${isMe ? ' (You)' : ''}` : 'Waiting…';
      const ms = clk ? clk[c] : null;
      const low = ms != null && ms < 20000;
      const clockNode = clk ? h('div', { class: `player-strip-clock${active ? ' running' : ''}${low ? ' low' : ''}` }, fmtClock(ms)) : null;
      if (clockNode) clockEls[c] = clockNode;
      el.classList.toggle('to-move', active);
      setKids(el,
        h('div', { class: 'play-strip-avatar' }, avatar(null, 32)),
        h('div', { class: 'play-strip-info' },
          h('div', { class: 'play-strip-line' },
            h('span', { class: 'player-strip-name' }, name),
            active ? h('span', { class: 'mp-turn-dot' }) : null),
          h('div', { class: 'player-strip-captured' }, capturedRow(fen, c, START_FEN))),
        clockNode);
    };
    fillStrip(topStrip, topColor);
    fillStrip(botStrip, botColor);
  }

  function updateInteractive() {
    if (plan.active) return;
    const ok = !!(room && room.status === 'playing' && myColor && room.turn === myColor && viewPly === plies.length && !sendingMove);
    board.setInteractive(ok ? (myColor === 'w' ? 'white' : 'black') : 'none');
  }

  function renderMoves() {
    renderMoveList(moveListEl, plies, {
      startFen: START_FEN,
      current: viewPly,
      showKinds: false,
      onSelect: (p) => browse(p),
    });
  }

  function updateHeader() {
    if (!room) return;
    const opp = myColor === 'w' ? room.black?.name : room.white?.name;
    titleEl.textContent = opp ? `vs ${opp}` : 'Play a Friend';
    if (room.status === 'playing' && viewPly < plies.length && !plan.active) {
      subEl.textContent = room.turn === myColor
        ? `Viewing move ${Math.ceil(viewPly / 2)} · Your turn (tap board or Live)`
        : `Viewing move ${Math.ceil(viewPly / 2)} of ${Math.ceil(plies.length / 2)}`;
      return;
    }
    subEl.textContent = [
      `Room ${fmtCode(code)}`,
      room.tc?.label || null,
      room.status === 'playing' ? (room.turn === myColor ? 'Your turn' : `${opp || 'Friend'}'s turn`) : room.status === 'over' ? 'Game over' : 'Waiting',
    ].filter(Boolean).join(' · ');
  }

  function browse(i) {
    if (plan.active) plan.exit({ restoreBoard: false });
    i = Math.max(0, Math.min(plies.length, i));
    viewPly = i;
    const lp = plies[i - 1];
    board.setPosition(fens[i], { animate: true, lastMove: lp ? [lp.from, lp.to] : null });
    updateHeader();
    updateInteractive();
    renderStrips();
    renderMoves();
    renderWaitAndBanners();
    renderBar();
  }

  function renderWaitAndBanners() {
    if (!room) return;
    if (room.status === 'waiting') {
      waitPanel.hidden = false;
      const hostName = room.white?.name || room.black?.name || 'You';
      setKids(waitPanel,
        h('div', { class: 'mp-wait-card' },
          h('div', { class: 'home-card-kicker' }, 'Waiting for your friend'),
          h('button', {
            class: 'mp-big-code',
            type: 'button',
            onclick: () => copyText(code, 'Room code copied'),
          }, fmtCode(code), h('small', 'Tap to copy code')),
          h('div', { class: 'mp-wait-actions' },
            h('button', { class: 'btn btn-primary', style: { flex: 2 }, onclick: () => shareInvite(code, hostName) }, icon('share', 18), 'Share Invite Link'),
            h('button', { class: 'btn btn-secondary', style: { flex: 1 }, onclick: () => copyText(inviteUrl(code), 'Link copied') }, 'Copy Link'))));
    } else {
      waitPanel.hidden = true;
      waitPanel.replaceChildren();
    }

    // Incoming offers or rematch alert
    const opp = myColor === 'w' ? 'b' : 'w';
    const oppName = (opp === 'w' ? room.white?.name : room.black?.name) || 'Opponent';
    if (room.status === 'over' && room.rematchCode) {
      bannerEl.hidden = false;
      setKids(bannerEl,
        h('span', { class: 'mp-offer-text' }, `${oppName} started a rematch!`),
        h('button', { class: 'btn btn-primary btn-sm', onclick: () => joinRematch(room.rematchCode) }, 'Join Rematch'));
    } else if (room.status === 'playing' && room.drawOffer === opp) {
      bannerEl.hidden = false;
      setKids(bannerEl,
        h('span', { class: 'mp-offer-text' }, `${oppName} offered a draw`),
        h('div', { class: 'row', style: { gap: '6px' } },
          h('button', { class: 'btn btn-primary btn-sm', onclick: () => sendAction({ type: 'draw_accept' }) }, 'Accept'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => sendAction({ type: 'draw_decline' }) }, 'Decline')));
    } else if (room.status === 'playing' && room.takebackOffer === opp) {
      bannerEl.hidden = false;
      setKids(bannerEl,
        h('span', { class: 'mp-offer-text' }, `${oppName} asked for a takeback`),
        h('div', { class: 'row', style: { gap: '6px' } },
          h('button', { class: 'btn btn-primary btn-sm', onclick: () => sendAction({ type: 'takeback_accept' }) }, 'Allow'),
          h('button', { class: 'btn btn-secondary btn-sm', onclick: () => sendAction({ type: 'takeback_decline' }) }, 'Decline')));
    } else if (room.status === 'playing' && (room.drawOffer === myColor || room.takebackOffer === myColor)) {
      bannerEl.hidden = false;
      setKids(bannerEl, h('span', { class: 'mp-offer-text' }, room.drawOffer === myColor ? 'Draw offer sent — waiting for reply…' : 'Takeback requested — waiting for reply…'));
    } else {
      bannerEl.hidden = true;
      bannerEl.replaceChildren();
    }
  }

  function renderBar() {
    const mk = (ic, label, fn, cls = '', disabled = false) =>
      h('button', { class: `play-bar-btn ${cls}`, onclick: fn, disabled }, icon(ic), h('span', label));
    if (plan.active) {
      setKids(barEl, mk('compass', 'Back to game', () => plan.exit(), 'plan-on'));
      return;
    }
    const canAct = !!(room && room.status === 'playing' && myColor);
    const liveBtn = viewPly < plies.length ? mk('last', 'Live', () => browse(plies.length), 'mp-live-btn') : null;
    setKids(barEl,
      mk('settings', 'Options', () => openOptions()),
      mk('compass', 'Plan', () => plan.toggle(), '', !room || room.status === 'waiting'),
      room?.allowTakebacks && canAct ? mk('undo', 'Takeback', () => sendAction({ type: 'takeback_offer' }), '', plies.length === 0) : null,
      liveBtn || mk('prev', 'Back', () => browse(viewPly - 1), '', viewPly === 0),
      mk('next', 'Forward', () => browse(viewPly + 1), '', viewPly >= plies.length),
    );
  }

  function openOptions() {
    if (!room) return;
    const actions = [];
    if (room.status === 'playing' && myColor) {
      actions.push({ label: 'Offer draw', kind: 'secondary', onClick: () => { s.close(); sendAction({ type: 'draw_offer' }); } });
      if (room.allowTakebacks && plies.length > 0) {
        actions.push({ label: 'Request takeback', kind: 'secondary', onClick: () => { s.close(); sendAction({ type: 'takeback_offer' }); } });
      }
      actions.push({
        label: 'Resign', kind: 'danger',
        onClick: async () => {
          s.close();
          if (await confirmDialog('Resign this game?', { ok: 'Resign' })) sendAction({ type: 'resign' });
        },
      });
    }
    actions.push({ label: 'Share invite link', kind: 'secondary', onClick: () => { s.close(); shareInvite(code, saved?.name); } });
    const s = sheet({
      title: `Room ${fmtCode(code)}`,
      body: h('div', { class: 'muted', style: { fontSize: '13.5px' } }, `${room.tc?.label || 'No clock'}${room.allowTakebacks ? ' · Friendly takebacks enabled' : ''}`),
      actions,
    });
  }

  function saveFinishedGameToArchive() {
    if (!room || room.status !== 'over' || !myColor || savedToArchiveId) return savedToArchiveId;
    const opp = myColor === 'w' ? room.black : room.white;
    const id = `mp_${code}_${room.createdAt || Date.now()}`;
    const rec = {
      id,
      ms: room.updatedAt || Date.now(),
      mode: 'friend',
      opp: { id: 'friend', name: opp?.name || 'Friend', elo: null },
      color: colorName(myColor),
      result: room.result || '*',
      reason: room.reason || '',
      moves: plies.map((p) => p.san),
      tc: room.tc?.label || 'none',
    };
    store.update('games', (list) => [rec, ...(list || []).filter((x) => x.id !== id)].slice(0, 500));
    savedToArchiveId = id;
    saveActiveRoom(null);
    return id;
  }

  function renderGameOver() {
    if (!room || room.status !== 'over') {
      overInline.hidden = true;
      return;
    }
    const gid = saveFinishedGameToArchive();
    const won = (room.result === '1-0' && myColor === 'w') || (room.result === '0-1' && myColor === 'b');
    const draw = room.result === '1/2-1/2';
    const opp = myColor === 'w' ? room.black?.name : room.white?.name;
    const headline = draw ? 'Draw' : won ? 'You Won!' : `${opp || 'Opponent'} Won`;
    setKids(overInline,
      h('div', { class: 'play-over-inline' },
        h('div', { class: 'play-over-inline-title' }, headline, h('span', { class: 'muted' }, ` · ${room.reason || ''}`)),
        h('div', { class: 'play-over-inline-btns' },
          gid ? h('button', { class: 'btn btn-primary', onclick: () => navigate(buildPath('/review', { game: gid, narrate: 1 })) }, 'Review with Coach') : null,
          h('button', { class: 'btn btn-secondary', onclick: () => requestRematch() }, room.rematchCode ? 'Join Rematch' : 'Rematch'),
          h('button', { class: 'btn btn-secondary', onclick: () => {
            const g = (store.get('games') || []).find((x) => x.id === gid);
            if (g) copyText(pgnOf(g), 'PGN copied');
          } }, 'PGN'))));
    overInline.style.setProperty('--fb-color', won ? 'var(--green)' : draw ? 'var(--muted)' : 'var(--c-blunder)');
    overInline.hidden = false;
  }

  let rematchBusy = false;
  async function requestRematch() {
    if (!room || rematchBusy) return;
    rematchBusy = true;
    try {
      if (room.rematchCode) {
        await joinRematch(room.rematchCode);
        return;
      }
      const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/action`, {
        method: 'POST', token, body: { type: 'rematch' }, timeoutMs: 12000,
      });
      const rc = res.extra?.rematchCode;
      const rt = res.extra?.rematchToken;
      const col = res.extra?.rematchColor;
      if (rc && rt) {
        saveActiveRoom({ code: rc, token: rt, color: col, name: saved?.name });
        navigate(`/play/friend/${rc}`, { replace: true });
      } else if (rc) {
        // Opponent beat us to creating the rematch room — join their room automatically!
        await joinRematch(rc);
      }
    } catch (e) {
      toast(e.message || 'Could not start rematch', { kind: 'bad' });
    } finally {
      rematchBusy = false;
    }
  }

  async function joinRematch(rematchCode) {
    const myName = saved?.name || savedNick() || store.get('profile.name') || 'Player';
    try {
      const j = await apiFetch(`/api/rooms/${encodeURIComponent(rematchCode)}/join`, {
        method: 'POST', body: { name: myName }, timeoutMs: 12000,
      });
      saveActiveRoom({ code: j.code, token: j.token, color: j.color, name: myName });
      navigate(`/play/friend/${j.code}`, { replace: true });
    } catch (e) {
      toast(e.message || 'Could not join rematch', { kind: 'bad' });
    }
  }

  async function sendAction(payload) {
    if (!token || dead) return false;
    ++syncEpoch;
    try {
      const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/action`, {
        method: 'POST', token, body: payload, timeoutMs: 12000,
      });
      if (dead) return false;
      lastSyncAt = Date.now();
      if (res.serverNow) serverOffsetMs = res.serverNow - Date.now();
      if (res.room) applyRoomState(res.room, { local: true });
      schedulePoll();
      return true;
    } catch (e) {
      if (dead) return false;
      if (payload?.type !== 'claim_timeout') {
        toast(e.message || 'Action failed', { kind: 'bad' });
      }
      if (e.status === 409) pollOnce({ force: true });
      return false;
    }
  }

  function isThreefoldWith(nextFen) {
    const key = (f) => String(f || '').split(' ').slice(0, 4).join(' ');
    const target = key(nextFen);
    let hits = 1;
    for (const f of fens) {
      if (key(f) === target) hits++;
    }
    return hits >= 3;
  }

  /**
   * Synchronous gate for Board.onMove (returns true so Board plays ONE smooth glide animation
   * without _finalizeMove cancelling it!) and Plan Mode onCommit (animateBoard=true).
   */
  function tryCommitLocalMove({ from, to, promotion }, { animateBoard = false } = {}) {
    if (!room || room.status !== 'playing' || room.turn !== myColor || sendingMove || viewPly !== plies.length) {
      return false;
    }
    const test = new Chess(chess.fen());
    let mv = null;
    try { mv = test.move({ from, to, promotion }); } catch { mv = null; }
    if (!mv) return false;

    const expectedPly = plies.length;
    sendingMove = true;
    ++syncEpoch;
    if (activePollCtrl) { try { activePollCtrl.abort(); } catch { /* ignore */ } }
    board.setInteractive('none');
    if (animateBoard) {
      board.playMove({ from, to, promotion }, { animate: true });
    }
    sound.play(soundForMove(mv, test.inCheck()));

    let gameOver = null;
    if (test.isCheckmate()) gameOver = { result: myColor === 'w' ? '1-0' : '0-1', reason: 'checkmate' };
    else if (test.isStalemate()) gameOver = { result: '1/2-1/2', reason: 'stalemate' };
    else if (isThreefoldWith(test.fen())) gameOver = { result: '1/2-1/2', reason: 'repetition' };
    else if (test.isInsufficientMaterial()) gameOver = { result: '1/2-1/2', reason: 'insufficient material' };
    else if (test.isDraw()) gameOver = { result: '1/2-1/2', reason: '50-move rule' };

    sendMoveToServer(mv, test.fen(), expectedPly, gameOver);
    return true;
  }

  async function sendMoveToServer(mv, fenAfter, expectedPly, gameOver) {
    try {
      const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}/action`, {
        method: 'POST',
        token,
        timeoutMs: 12000,
        body: {
          type: 'move',
          uci: mv.from + mv.to + (mv.promotion || ''),
          san: mv.san,
          fenAfter,
          expectedPly,
          gameOver,
        },
      });
      if (dead) return;
      lastSyncAt = Date.now();
      if (res.serverNow) serverOffsetMs = res.serverNow - Date.now();
      sendingMove = false;
      if (res.room) applyRoomState(res.room, { local: true });
      else updateInteractive();
      schedulePoll();
    } catch (e) {
      sendingMove = false;
      if (dead) return;
      toast(e.message || 'Connection hiccup — syncing game…', { kind: 'bad' });
      const lp = plies[plies.length - 1];
      board.setPosition(chess.fen(), { animate: true, lastMove: lp ? [lp.from, lp.to] : null });
      updateInteractive();
      // Immediately force-fetch full server state in case the move actually committed before response dropped!
      await pollOnce({ force: true });
      schedulePoll();
    }
  }

  function applyRoomState(next, { initial = false, local = false } = {}) {
    // Strictly monotonic version check: NEVER regress to an older room state.
    if (!initial && room && next.v != null && room.v != null && next.v <= room.v) return;
    const prevStatus = room?.status;
    const prevLen = plies.length;
    const wasAtLive = viewPly === prevLen;
    room = next;
    if (next.yourColor) myColor = next.yourColor;
    if (initial && myColor) board.setOrientation(myColor === 'b' ? 'black' : 'white');

    rebuildFromMoves(next.moves);
    const newLen = plies.length;

    const opp = myColor === 'w' ? room.black?.name : room.white?.name;

    if (prevStatus === 'waiting' && room.status === 'playing') {
      sound.play('start');
      toast(`${opp || 'Your friend'} joined — game on!`, { kind: 'good' });
    }

    if (plan.active) {
      if (newLen > prevLen && !local) {
        const last = plies[newLen - 1];
        sound.play('notify');
        toast(`${opp || 'Friend'} played ${last.san} — tap Back to see`, { kind: 'info' });
      }
      viewPly = newLen;
    } else if (wasAtLive || initial || newLen !== prevLen) {
      viewPly = newLen;
      const last = plies[newLen - 1];
      const targetFen = fens[viewPly];
      // If the board already matches targetFen (e.g. optimistic local move), do NOT reset/flash pieces!
      if (board.fen === targetFen) {
        if (last) board.setLastMove(last.from, last.to);
      } else if (!local && !initial && newLen === prevLen + 1 && last && board.fen === fens[prevLen]) {
        const applied = board.playMove({ from: last.from, to: last.to, promotion: last.uci[4] || undefined }, { animate: true });
        if (!applied || board.fen !== targetFen) {
          board.setPosition(targetFen, { animate: false, lastMove: [last.from, last.to] });
        }
        sound.play(soundForMove({ captured: last.captured, san: last.san }, chess.inCheck()));
      } else {
        board.setPosition(targetFen, { animate: !initial && !local, lastMove: last ? [last.from, last.to] : null });
      }
    }

    if (prevStatus !== 'over' && room.status === 'over') {
      sound.play('end');
      clearInterval(clockTimer);
      clockTimer = null;
      if (plan.active) plan.exit({ restoreBoard: true });
      if (!local && room.reason === 'resignation') {
        const won = (room.result === '1-0' && myColor === 'w') || (room.result === '0-1' && myColor === 'b');
        if (won) toast(`${opp || 'Opponent'} resigned — You won!`, { kind: 'good' });
      }
    }

    updateHeader();
    renderWaitAndBanners();
    renderStrips();
    renderMoves();
    renderGameOver();
    updateInteractive();
    renderBar();
  }

  async function pollOnce({ force = false } = {}) {
    if (dead || sendingMove) return;
    if (!force && document.hidden) return;
    if (pollInFlight) {
      if (!force) return;
      if (activePollCtrl) { try { activePollCtrl.abort(); } catch { /* ignore */ } }
    }
    const pollEpoch = syncEpoch;
    const ctrl = new AbortController();
    activePollCtrl = ctrl;
    pollInFlight = true;
    try {
      const qv = (!force && room?.v != null) ? `?v=${room.v}` : '';
      const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}${qv}`, {
        token,
        timeoutMs: 9000,
        signal: ctrl.signal,
      });
      if (dead || sendingMove || pollEpoch !== syncEpoch) return;
      lastSyncAt = Date.now();
      if (res.serverNow) serverOffsetMs = res.serverNow - Date.now();
      if ((res.changed || force) && res.room) {
        applyRoomState(res.room, { initial: !room });
      }
    } catch { /* transient network blip or timeout; next poll retries cleanly */ }
    finally {
      if (activePollCtrl === ctrl) {
        activePollCtrl = null;
        pollInFlight = false;
      }
    }
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    if (dead) return;
    // Fast 700ms polling when waiting for friend to join or move; relaxed when game is over.
    const waitingOnOther = !room || room.status === 'waiting' || (room.status === 'playing' && room.turn !== myColor);
    const ms = room?.status === 'over' ? 2500 : waitingOnOther ? 700 : 1200;
    pollTimer = setTimeout(async () => {
      try {
        await pollOnce();
      } finally {
        schedulePoll();
      }
    }, ms);
  }

  function tickClocks() {
    if (dead || !room) return;
    // Watchdog: even in untimed games, if polling stalled (e.g. iOS Safari timer freeze), kick it alive!
    if (!document.hidden && !sendingMove && !pollInFlight && room.status !== 'over' && Date.now() - lastSyncAt > 4500) {
      pollOnce({ force: true }).finally(() => schedulePoll());
    }
    if (room.status !== 'playing' || !room.clock) return;
    updateClocksOnly();
    const clk = liveClocks();
    if (clk && room.turn !== myColor && clk[room.turn] <= 0 && !timeoutClaimed) {
      timeoutClaimed = true;
      sendAction({ type: 'claim_timeout' }).then((ok) => {
        if (!ok && !dead && room?.status === 'playing') {
          setTimeout(() => { timeoutClaimed = false; }, 1500);
        }
      });
    }
  }

  async function leaveRoom() {
    if (room && room.status === 'playing' && myColor) {
      const s = sheet({
        title: 'Leave game?',
        body: h('div', { class: 'muted', style: { fontSize: '14px', lineHeight: '1.45' } },
          'You can step away and rejoin later, or resign to end the match for both players.'),
        actions: [
          { label: 'Resign & leave', kind: 'danger', onClick: async () => { s.close(); await sendAction({ type: 'resign' }); back('/play/friend'); } },
          { label: 'Leave (rejoin later)', kind: 'secondary', onClick: () => { s.close(); back('/play/friend'); } },
          { label: 'Stay', kind: 'primary', onClick: () => s.close() },
        ],
      });
      return;
    }
    back('/play/friend');
  }

  const onWake = () => {
    if (!document.hidden && !dead) {
      pollOnce({ force: true }).finally(() => schedulePoll());
    }
  };
  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('pageshow', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('online', onWake);

  // Initial load: if user doesn't hold a token yet, redirect to lobby invite view so they can join cleanly
  try {
    const res = await apiFetch(`/api/rooms/${encodeURIComponent(code)}`, { token, timeoutMs: 12000 });
    if (dead) return;
    lastSyncAt = Date.now();
    if (res.serverNow) serverOffsetMs = res.serverNow - Date.now();
    if (!res.room.yourColor) {
      navigate(buildPath('/play/friend', { join: code }), { replace: true });
      return;
    }
    applyRoomState(res.room, { initial: true });
    schedulePoll();
    clockTimer = setInterval(tickClocks, 250);
  } catch (e) {
    if (dead) return;
    toast(e.message || 'Room not found', { kind: 'bad' });
    saveActiveRoom(null);
    navigate('/play/friend', { replace: true });
  }

  return () => {
    dead = true;
    clearTimeout(pollTimer);
    clearInterval(clockTimer);
    if (activePollCtrl) { try { activePollCtrl.abort(); } catch { /* ignore */ } }
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('pageshow', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('online', onWake);
    if (overSheet) overSheet.close();
    plan.destroy();
    board.destroy();
  };
}

export const routes = [
  { path: '/play/friend', tab: 'bots', title: 'Play a Friend', render: renderLobby },
  { path: '/play/friend/:code', tab: 'bots', title: 'Play a Friend', hideTabbar: true, render: renderRoom },
];
