// Real board (/play/camera): two people play on a real chessboard, a fixed camera watches it, and every move they
// make appears in the game here. Setup lines the board up in the picture; /js/vision.js reads the moves.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, svg, icon, avatar, toast, segmented, toggle, confirmDialog } from '/js/ui.js';
import { playBar, optionsSheet, renderMoveList, showVerdict } from '/js/controls.js';
import { store } from '/js/store.js';
import { sound, soundForMove } from '/js/sound.js';
import { voice } from '/js/voice.js';
import { identify } from '/js/catalog.js';
import { navigate, back, buildPath } from '/js/router.js';
import { boardSettings, capturedRow, setKids, copyText, evalBar, engineQueue, evaluateWith, terminalScore, budget } from '/js/screens/game.js';
import { pgnOf } from '/js/screens/me.js';
import { homography, project, orderCorners, makeSampler, cameraAngle, orient, StillDetector, BoardReader } from '/js/vision.js';

const GAME_KEY = 'chesslab:cameraGame';
const SETUP_KEY = 'chesslab:cameraSetup';
const LOOK_MS = 120;        // time between pictures
const HOLD_MS = 600;        // stillness needed before a move is read…
const HOLD_RIM_MS = 1800;   // …and when something new lies across the board's edge (an arm, or a captured piece)
const ASK_MS = 2500;        // stillness before asking which move it was
const WORK_WIDTH = 960;

const load = (key) => { try { return JSON.parse(localStorage.getItem(key)) || null; } catch { return null; } };
const save = (key, value) => {
  try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* private mode */ }
};

function describeCameraFailure(e) {
  if (!navigator?.mediaDevices?.getUserMedia) {
    return {
      title: 'Camera unavailable here',
      reason: 'This page cannot use the camera. Open Chess Lab over https, or at 127.0.0.1 on this computer.',
      help: 'Camera tracking requires a secure https:// connection (or http://127.0.0.1 locally). You can still play on screen without a camera.',
      canRetry: false,
    };
  }
  const name = e?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return {
      title: 'Camera permission blocked',
      reason: 'Camera access is blocked for this site.',
      help: 'Open the site permissions icon in your browser address bar, set Camera to Allow, then tap Try again.',
      canRetry: true,
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
    return {
      title: 'No camera detected',
      reason: 'No camera was found on this device.',
      help: 'Connect a webcam, or open Chess Lab on a phone or tablet positioned above your chessboard, then tap Try again.',
      canRetry: true,
    };
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return {
      title: 'Camera is busy',
      reason: 'The camera is currently being used by another app or tab.',
      help: 'Close other video apps or browser tabs using the camera, then tap Try again.',
      canRetry: true,
    };
  }
  return {
    title: 'Camera did not start',
    reason: `The camera did not start (${e?.message || e}).`,
    help: 'Check your camera connection and browser permissions, then tap Try again.',
    canRetry: true,
  };
}

async function renderCamera(root) {
  const saved = load(GAME_KEY);
  const setup = { corners: null, deviceId: '', white: '', black: '', me: 'white', mirror: false, ...load(SETUP_KEY) };
  if (!setup.white && !setup.black) setup.white = store.get('profile.name') || 'You';

  let dead = false;
  let stream = null;
  let wakeLock = null;
  let live = null; // the running game screen, or null during setup
  let game = null; // {names, me, moves: [uci], startedAt}

  const video = h('video', { class: 'cam-video', playsinline: '', 'webkit-playsinline': '', autoplay: '', muted: '' });
  video.muted = true;
  const canvas = document.createElement('canvas');
  let pen = null;

  const showMirror = () => video.classList.toggle('mirrored', !!setup.mirror);
  showMirror();

  /** Current picture at working size, turned the right way round, or null while the camera has none. */
  function grab() {
    if (video.readyState < 2 || !video.videoWidth) return null;
    const w = Math.min(WORK_WIDTH, video.videoWidth);
    const hgt = Math.round(w * video.videoHeight / video.videoWidth);
    if (canvas.width !== w || canvas.height !== hgt) { canvas.width = w; canvas.height = hgt; }
    pen ||= canvas.getContext('2d', { willReadFrequently: true });
    pen.setTransform(setup.mirror ? -1 : 1, 0, 0, 1, setup.mirror ? w : 0, 0);
    pen.drawImage(video, 0, 0, w, hgt);
    return pen.getImageData(0, 0, w, hgt);
  }

  function stopCamera() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  async function startCamera() {
    stopCamera();
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    const open = (which) => navigator.mediaDevices.getUserMedia({ audio: false, video: { ...size, ...which } });
    let next;
    try {
      next = await open(setup.deviceId ? { deviceId: { exact: setup.deviceId } } : { facingMode: { ideal: 'environment' } });
    } catch (e) {
      if (!setup.deviceId || e?.name === 'NotAllowedError') throw e;
      setup.deviceId = ''; // the remembered camera is gone
      next = await open({ facingMode: { ideal: 'environment' } });
    }
    if (dead) { next.getTracks().forEach((t) => t.stop()); return; }
    stream = next;
    video.srcObject = stream;
    await video.play().catch(() => {});
  }

  async function keepAwake() {
    if (dead || document.hidden || !live) return;
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported, or low battery */ }
    if (dead) wakeLock?.release().catch(() => {});
  }
  const onVisible = () => { if (!document.hidden) { video.play().catch(() => {}); keepAwake(); } };
  document.addEventListener('visibilitychange', onVisible);

  // ---------------------------------------------------------------- setup

  function showSetup() {
    live?.destroy();
    live = null;
    const midGame = !!game?.moves.length;
    const fen = game ? positionOf(game.moves).fen() : START_FEN;
    // Corners are fractions of the picture, clockwise from the top left.
    let corners = setup.corners || [[0.25, 0.15], [0.75, 0.15], [0.85, 0.85], [0.15, 0.85]];
    let drag = -1;

    const overlay = svg('svg', { class: 'cam-overlay', preserveAspectRatio: 'none', viewBox: '0 0 1000 1000' });
    const loupe = h('canvas', { class: 'cam-loupe', width: 120, height: 120, hidden: true });
    const anglePill = h('div', { class: 'cam-angle-pill', hidden: true });
    const stage = h('div', { class: 'cam-stage', hidden: !stream }, video, overlay, loupe, anglePill);
    const gateCard = h('div', { class: 'card cam-gate', hidden: !!stream });
    const note = h('div', { class: 'cam-note', role: 'status' });
    const cameraPick = h('select', { class: 'select', 'aria-label': 'Camera' });
    const flipCamBtn = h('button', {
      class: 'btn btn-secondary btn-sm', type: 'button', 'aria-label': 'Switch camera',
      onclick: () => {
        if (cameraPick.options.length < 2) return;
        cameraPick.selectedIndex = (cameraPick.selectedIndex + 1) % cameraPick.options.length;
        cameraPick.dispatchEvent(new Event('change'));
      },
    }, icon('refresh', 16), 'Switch');
    const cameraRow = h('div', { hidden: true },
      h('div', { class: 'setup-label' }, 'Camera'),
      h('div', { class: 'cam-pick-row' }, cameraPick, flipCamBtn));
    const say = (text, kind = '') => { note.textContent = text; note.className = `cam-note ${kind}`; };

    function renderConsentGate() {
      stage.hidden = true;
      gateCard.hidden = false;
      gateCard.className = 'card cam-gate';
      gateCard.replaceChildren(
        h('div', { class: 'cam-gate-head' },
          h('span', { class: 'wk-cat-icon priority' }, icon('camera', 22)),
          h('div', { class: 'cam-gate-titles' },
            h('div', { class: 'list-item-title' }, 'Use your camera to follow a real board'),
            h('div', { class: 'list-item-sub' }, 'On-device move tracking · Nothing is recorded or uploaded'))),
        h('p', { class: 'cam-gate-body' },
          'Chess Lab watches your physical chessboard from above and copies each move onto the screen for live evaluation and post-game Coach Review. Your browser will only ask for camera access when you tap Start camera.'),
        h('div', { class: 'cam-gate-actions' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => connect(false) }, icon('camera', 18), 'Start camera'),
          h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => back('/bots') }, icon('back', 18), 'Back')));
      say('Position your board, then tap Start camera to connect.');
    }

    function renderRecoveryGate(err) {
      const info = describeCameraFailure(err);
      stage.hidden = true;
      gateCard.hidden = false;
      gateCard.className = 'card cam-gate is-error';
      gateCard.replaceChildren(
        h('div', { class: 'cam-gate-head' },
          h('span', { class: 'wk-cat-icon' }, icon('camera', 22)),
          h('div', { class: 'cam-gate-titles' },
            h('div', { class: 'list-item-title' }, info.title),
            h('div', { class: 'list-item-sub' }, info.reason))),
        h('p', { class: 'cam-gate-body' }, info.help),
        h('div', { class: 'cam-gate-actions' },
          info.canRetry ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => connect(false) }, icon('refresh', 17), 'Try again') : null,
          h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => back('/bots') }, icon('back', 17), 'Back'),
          h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => navigate('/play?coach=1') }, 'Play on screen')));
      say(info.reason, 'bad');
    }

    function updateAngle() {
      if (!video.videoWidth || !video.videoHeight) { anglePill.hidden = true; return; }
      const ordered = orderCorners(corners.map(([x, y]) => [x * video.videoWidth, y * video.videoHeight]));
      if (!ordered) { anglePill.hidden = true; return; }
      const deg = Math.round(cameraAngle(ordered, video.videoWidth, video.videoHeight));
      const kind = deg >= 55 ? 'ok' : deg >= 38 ? 'busy' : 'bad';
      const label = deg >= 55 ? `${deg}° · Great angle` : deg >= 38 ? `${deg}° · OK (higher is better)` : `${deg}° · Too low`;
      anglePill.className = `cam-angle-pill ${kind}`;
      anglePill.textContent = label;
      anglePill.hidden = false;
    }

    function draw() {
      const H = homography(corners.map(([x, y]) => [x * 1000, y * 1000]));
      const lines = [];
      if (H) {
        for (let i = 0; i <= 8; i++) for (const [a, b] of [[project(H, i, 0), project(H, i, 8)], [project(H, 0, i), project(H, 8, i)]]) {
          lines.push(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: i % 8 ? 'cam-grid' : 'cam-edge' }));
        }
      }
      overlay.replaceChildren(...lines);
      handles.forEach((el, i) => { el.style.left = `${corners[i][0] * 100}%`; el.style.top = `${corners[i][1] * 100}%`; });
      updateAngle();
    }

    function zoom(i) {
      if (!video.videoWidth || !video.videoHeight || video.readyState < 2) return;
      const [x, y] = corners[i];
      const c = loupe.getContext('2d');
      const r = Math.max(12, video.videoWidth * 0.035);
      loupe.hidden = false;
      loupe.classList.toggle('right', x < 0.5);
      c.fillStyle = '#111';
      c.fillRect(0, 0, 120, 120);
      const cx = (setup.mirror ? 1 - x : x) * video.videoWidth;
      const cy = y * video.videoHeight;
      const sx0 = Math.max(0, cx - r);
      const sy0 = Math.max(0, cy - r);
      const sx1 = Math.min(video.videoWidth, cx + r);
      const sy1 = Math.min(video.videoHeight, cy + r);
      if (sx1 > sx0 && sy1 > sy0) {
        const scale = 120 / (2 * r);
        const dx = (sx0 - (cx - r)) * scale;
        const dy = (sy0 - (cy - r)) * scale;
        const dw = (sx1 - sx0) * scale;
        const dh = (sy1 - sy0) * scale;
        c.save();
        if (setup.mirror) { c.translate(120, 0); c.scale(-1, 1); }
        c.drawImage(video, sx0, sy0, sx1 - sx0, sy1 - sy0, dx, dy, dw, dh);
        c.restore();
      }
      c.strokeStyle = '#ff5a36';
      c.lineWidth = 1.5;
      c.beginPath(); c.moveTo(60, 0); c.lineTo(60, 120); c.moveTo(0, 60); c.lineTo(120, 60); c.stroke();
    }

    const handles = corners.map((_, i) => {
      const el = h('button', { class: 'cam-handle', type: 'button', 'aria-label': `Board corner ${i + 1}. Drag, or use the arrow keys.` });
      let grip = null;
      const move = (x, y) => {
        corners = corners.map((p, k) => (k === i ? [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))] : p));
        if (agreed) { agreed = null; startBtn.textContent = startLabel; }
        draw();
      };
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        drag = i;
        grip = [e.clientX, e.clientY, ...corners[i]];
        zoom(i);
      });
      el.addEventListener('pointermove', (e) => {
        if (drag !== i) return;
        const box = stage.getBoundingClientRect();
        move(grip[2] + (e.clientX - grip[0]) / box.width, grip[3] + (e.clientY - grip[1]) / box.height);
        zoom(i);
      });
      const drop = () => { drag = -1; loupe.hidden = true; };
      el.addEventListener('pointerup', drop);
      el.addEventListener('pointercancel', drop);
      el.addEventListener('keydown', (e) => {
        const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!step) return;
        e.preventDefault();
        move(corners[i][0] + step[0] * 0.002, corners[i][1] + step[1] * 0.002);
      });
      return el;
    });
    stage.append(...handles);

    const nameField = (side, label) => {
      const input = h('input', { class: 'text-input', type: 'text', maxlength: 24, placeholder: label, value: setup[side], 'aria-label': `${label} player` });
      input.addEventListener('input', () => { setup[side] = input.value; });
      return h('div', { style: { flex: 1, minWidth: 0 } }, h('div', { class: 'setup-label' }, label), input);
    };

    const mirrorSlot = h('div');
    const applyMirror = (on, announce = true) => {
      if (!!setup.mirror === !!on) return;
      setup.mirror = !!on;
      showMirror();
      corners = corners.map(([x, y]) => [1 - x, y]); // the dots stay on the board
      agreed = null;
      startBtn.textContent = startLabel;
      renderMirror();
      draw();
      if (announce) say('Letters and pieces should now read the right way round.');
    };
    function renderMirror() {
      mirrorSlot.replaceChildren(toggle('Mirror picture (for a selfie camera)', setup.mirror, (on) => applyMirror(on, true)));
    }
    const startLabel = midGame ? 'Continue the game' : 'Start game';
    let agreed = null; // corners the player chose to start with in spite of a warning
    const startBtn = h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: true, onclick: () => begin() }, startLabel);
    renderMirror();

    function begin() {
      // Unlock audio inside this tap so iOS Safari plays wooden move sounds when camera triggers moves later.
      sound.unlock();
      if (store.get('settings.cameraSpeakMoves')) voice.unlock();
      const image = grab();
      if (!image) { say('The camera has no picture yet. Try again in a moment.', 'bad'); return; }
      const ordered = orderCorners(corners.map(([x, y]) => [x * image.width, y * image.height]));
      if (!ordered) { say('Drag the four dots to the four corners of the board.', 'bad'); return; }
      const found = orient(ordered, image, fen);
      const key = JSON.stringify(corners);
      if (agreed !== key) {
        const problem = found.accuracy < 0.88
          ? `The pieces do not look like ${midGame ? 'the position on the screen' : 'the starting position'}${found.wrong.length <= 10 ? ` (check ${found.wrong.join(', ')})` : ''}. Check the pieces, the four dots and the light.`
          : !found.squaresOk ? `Each player should have a light square at the right-hand corner. If the real board has that, the picture is mirrored: switch "Mirror picture" ${setup.mirror ? 'off' : 'on'}. If not, turn the board.`
            : cameraAngle(found.corners, image.width, image.height) < 38 ? 'The camera looks from very low, so tall pieces hide the squares behind them. Higher is better.' : '';
        if (problem) {
          agreed = key;
          say(problem, 'bad');
          startBtn.textContent = 'Start anyway';
          return;
        }
      }
      setup.corners = corners;
      save(SETUP_KEY, setup);
      if (!game) game = { names: { w: setup.white.trim() || 'White', b: setup.black.trim() || 'Black' }, me: setup.me, moves: [], startedAt: Date.now() };
      showGame(found.corners, image);
    }

    async function connect(autoMirror = false) {
      if (!navigator?.mediaDevices?.getUserMedia) {
        startBtn.disabled = true;
        renderRecoveryGate(null);
        return;
      }
      startBtn.disabled = true;
      gateCard.hidden = false;
      stage.hidden = true;
      gateCard.className = 'card cam-gate';
      gateCard.replaceChildren(
        h('div', { class: 'row' },
          h('span', { class: 'spinner' }),
          h('div', { class: 'list-item-title' }, 'Starting the camera…')),
        h('p', { class: 'cam-gate-body' }, 'If prompted by your browser, allow camera access so Chess Lab can see the board.'));
      say('Starting the camera…');
      try {
        await startCamera();
        if (dead || live) return;
        const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
        const track = stream.getVideoTracks()[0];
        const settings = track?.getSettings?.() || {};
        const current = settings.deviceId;
        if (autoMirror) {
          const isFront = settings.facingMode === 'user' || /front|facetime|user/i.test(track?.label || '');
          const isBack = settings.facingMode === 'environment' || /back|rear|environment/i.test(track?.label || '');
          if (isFront) applyMirror(true, false);
          else if (isBack) applyMirror(false, false);
        }
        cameraRow.hidden = cams.length < 2;
        cameraPick.replaceChildren(...cams.map((d, i) => h('option', { value: d.deviceId, selected: d.deviceId === current }, d.label || `Camera ${i + 1}`)));
        gateCard.hidden = true;
        stage.hidden = false;
        startBtn.disabled = false;
        draw();
        say('Drag the four dots to the corners of the 64 squares, not the wooden frame.');
      } catch (e) {
        if (dead) return;
        stopCamera();
        renderRecoveryGate(e);
      }
    }
    cameraPick.addEventListener('change', () => { setup.deviceId = cameraPick.value; connect(true); });
    video.onresize = () => {
      if (video.videoWidth) stage.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
      updateAngle();
    };
    video.onresize();

    root.replaceChildren(h('div', { class: 'screen' },
      h('header', { class: 'screen-header' },
        h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/bots') }, icon('back')),
        h('div', { class: 'screen-header-title' }, 'Real board'),
        h('div', { class: 'screen-header-right' })),
      h('div', { class: 'screen-body cam-setup' },
        h('div', { class: 'stack' }, gateCard, stage, note),
        h('div', { class: 'stack' },
          h('ol', { class: 'cam-steps' },
            h('li', 'Fix the camera above the board, looking down as steeply as you can. It must not move during the game.'),
            h('li', midGame ? `Set the pieces as in your game after ${game.moves.length} move${game.moves.length === 1 ? '' : 's'}.` : 'Set up all the pieces for a new game.'),
            h('li', 'Line up the grid with the squares, then play. After each move, take your hand off the board.')),
          cameraRow,
          mirrorSlot,
          midGame ? null : h('div', { class: 'row' }, nameField('white', 'White'), nameField('black', 'Black')),
          midGame ? null : h('div', null, h('div', { class: 'setup-label' }, 'You play'),
            segmented([{ value: 'white', label: 'White' }, { value: 'black', label: 'Black' }], setup.me, (v) => { setup.me = v; })),
          startBtn,
          midGame ? h('button', {
            class: 'btn btn-secondary btn-block', type: 'button',
            onclick: async () => { if (await confirmDialog('Drop this game and start a new one?', { ok: 'New game' })) { game = null; save(GAME_KEY, null); showSetup(); } },
          }, 'New game instead') : null))));
    draw();
    if (stream) {
      gateCard.hidden = true;
      stage.hidden = false;
      video.play().catch(() => {});
      startBtn.disabled = false;
      say('Drag the four dots to the corners of the 64 squares, not the wooden frame.');
    } else if (!navigator?.mediaDevices?.getUserMedia) {
      renderRecoveryGate(null);
    } else {
      renderConsentGate();
    }
  }

  // ----------------------------------------------------------------- game

  function showGame(corners, firstImage) {
    const { width, height } = firstImage;
    const sample = makeSampler(corners, width, height);
    const reader = new BoardReader(corners, width, height);
    const still = new StillDetector();
    let plies = [];
    let fens = [START_FEN];
    let viewPly = 0;
    let synced = true;      // the real board shows the position on the screen
    let boardFen = '';      // what the real board showed when they last agreed
    let patches = sample(firstImage);
    let result = null;      // {result, reason}
    let archiveId = null;
    let asking = false;     // the "which move?" card is open
    let promoted = false;   // the "promoted to a queen" card is open
    const q = engineQueue();
    const bar = evalBar();
    let rating = false;     // the engine is working through unrated moves
    const startScore = { cp: 20 };
    let lastJudge = 0;
    let lastRefresh = Date.now();
    let timer = 0;
    let flashTimer = 0;
    let paused = false;
    let openingName = '';
    let opSeq = 0;
    let gone = false;

    for (const uci of game.moves) record(uci);
    plies.forEach((p, i) => { if (game.ratings?.[i]) Object.assign(p, game.ratings[i]); });
    viewPly = plies.length;
    reader.calibrate(patches, fens.at(-1));
    boardFen = fens.at(-1);

    const titleEl = h('div', { class: 'play-title-main' }, `${game.names.w} – ${game.names.b}`);
    const subEl = h('div', { class: 'play-title-sub' }, 'Real board');
    const dot = h('span', { class: 'cam-dot' });
    const statusEl = h('div', { class: 'cam-status-text', role: 'status' });
    const pauseBtn = h('button', {
      class: 'btn btn-secondary btn-sm cam-pause-btn', type: 'button', 'aria-label': 'Pause camera',
      onclick: () => togglePause(),
    }, icon('pause', 15));
    const lineUp = h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => showSetup() }, 'Line up');
    const outline = svg('svg', { class: 'cam-overlay', preserveAspectRatio: 'none', viewBox: `0 0 ${width} ${height}` },
      svg('polygon', { class: 'cam-edge', points: corners.map((p) => p.join(',')).join(' ') }));
    const previewEl = h('div', { class: 'cam-preview', style: { aspectRatio: `${width} / ${height}` } }, video, outline);
    const dock = h('div', { class: 'cam-dock' },
      previewEl,
      h('div', { class: 'cam-status' }, dot, statusEl),
      h('div', { class: 'cam-dock-actions' }, pauseBtn, lineUp));
    const topStrip = h('div', { class: 'player-strip' });
    const botStrip = h('div', { class: 'player-strip' });
    const boardEl = h('div', { class: 'play-board' });
    const moveListEl = h('div', { class: 'move-list play-moves' });
    const card = h('div', { class: 'play-feedback', hidden: true });
    const controls = playBar({
      options: openOptions,
      takeback: () => { takeBack(); synced = false; },
      back: () => browse(viewPly - 1),
      forward: () => browse(viewPly + 1),
    });
    const flip = () => { board.flip(); render(); };
    const screenEl = h('div', { class: 'screen play-screen mp-screen cam-screen' },
      h('header', { class: 'screen-header' },
        h('button', { class: 'screen-header-back', 'aria-label': 'Back', onclick: () => back('/bots') }, icon('back')),
        h('div', { class: 'screen-header-title play-title' }, titleEl, subEl),
        h('div', { class: 'screen-header-right' }, h('button', { class: 'screen-header-btn', 'aria-label': 'Flip board', onclick: flip }, icon('flip', 20)))),
      dock,
      h('div', { class: 'play-main' }, topStrip, h('div', { class: 'play-board-row' }, bar.el, boardEl), botStrip),
      moveListEl, card, controls.el);
    root.replaceChildren(screenEl);
    video.onresize = () => { if (video.videoWidth && Math.abs(video.videoWidth / video.videoHeight - width / height) > 0.02) status('The camera was turned. Line up the board again.', 'bad'); };
    video.play().catch(() => {});

    const board = new Board(boardEl, {
      fen: fens.at(-1),
      orientation: game.me,
      interactive: 'none',
      ...boardSettings(),
      // Moving a piece on the screen corrects or enters a move by hand.
      onMove: (m) => {
        if (result || viewPly !== plies.length || !play([m.from + m.to + (m.promotion || '')], { onBoard: true })) return false;
        synced = false;
        return true;
      },
    });

    function record(uci) {
      const chess = new Chess(fens.at(-1));
      let mv = null;
      try { mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] }); } catch { return null; }
      plies.push({ san: mv.san, uci, from: mv.from, to: mv.to, color: mv.color, piece: mv.piece, flags: mv.flags, captured: !!mv.captured, promotion: mv.promotion });
      fens.push(chess.fen());
      return mv;
    }

    function syncOpening() {
      const seq = ++opSeq;
      if (!plies.length) { openingName = ''; return; }
      identify(plies.map((p) => p.san)).then((hit) => {
        if (gone || seq !== opSeq) return;
        const next = hit?.name ? hit.name.split(':')[0].trim() : '';
        if (next !== openingName) {
          openingName = next;
          updateSub();
        }
      }).catch(() => {});
    }

    function flashPreview() {
      previewEl.classList.remove('flash');
      clearTimeout(flashTimer);
      void previewEl.offsetWidth;
      previewEl.classList.add('flash');
      flashTimer = setTimeout(() => previewEl.classList.remove('flash'), 650);
    }

    function togglePause() {
      if (result) return;
      paused = !paused;
      pauseBtn.replaceChildren(icon(paused ? 'play' : 'pause', 15));
      pauseBtn.setAttribute('aria-label', paused ? 'Resume camera' : 'Pause camera');
      pauseBtn.classList.toggle('is-paused', paused);
      if (paused) {
        if (asking) closeCard();
        status('Paused', 'paused');
      } else {
        still.reset();
        watching();
      }
    }

    function forget() {
      plies.pop();
      fens.pop();
      if (result) {
        result = null;
        if (archiveId) store.removeGame(archiveId);
        archiveId = null;
      }
    }

    function show(animate = true) {
      const last = plies[viewPly - 1];
      if (board.fen !== fens[viewPly]) board.setPosition(fens[viewPly], { animate, lastMove: last ? [last.from, last.to] : null });
      else board.setLastMove(last?.from, last?.to);
      render();
    }

    /** Add moves to the game. onBoard: the screen board is already animating this move itself. */
    function play(ucis, { onBoard = false, fromCamera = false } = {}) {
      closeCard();
      for (const uci of ucis) if (!record(uci)) return false;
      viewPly = plies.length;
      const last = plies.at(-1);
      sound.play(soundForMove(last, new Chess(fens.at(-1)).inCheck()));
      if (fromCamera) {
        flashPreview();
        if (store.get('settings.cameraSpeakMoves') && voice.enabled) voice.speak(last.san, { inline: true });
      }
      syncOpening();
      const over = ending();
      if (over) finish(over);
      else keep();
      if (onBoard) render();
      else show();
      rate();
      return true;
    }

    function takeBack() {
      if (!plies.length) return;
      closeCard();
      forget();
      viewPly = plies.length;
      syncOpening();
      keep();
      show();
    }

    function keep() {
      game.moves = plies.map((p) => p.uci);
      game.ratings = plies.map((p) => (p.score ? { kind: p.kind, score: p.score, note: p.note } : null));
      save(GAME_KEY, result ? null : game);
    }

    function ending() {
      const c = new Chess(fens.at(-1));
      const key = (f) => f.split(' ').slice(0, 4).join(' ');
      if (c.isCheckmate()) return { result: c.turn() === 'w' ? '0-1' : '1-0', reason: 'checkmate' };
      if (c.isStalemate()) return { result: '1/2-1/2', reason: 'stalemate' };
      if (c.isInsufficientMaterial()) return { result: '1/2-1/2', reason: 'insufficient material' };
      if (fens.filter((f) => key(f) === key(fens.at(-1))).length >= 3) return { result: '1/2-1/2', reason: 'repetition' };
      if (c.isDraw()) return { result: '1/2-1/2', reason: '50-move rule' };
      return null;
    }

    function finish(over) {
      closeCard();
      result = over;
      keep();
      sound.play('end');
      if (plies.length > 1) {
        archiveId = `cam_${game.startedAt}_${Date.now()}`;
        const rec = {
          id: archiveId, ms: Date.now(), mode: 'friend',
          opp: { id: 'friend', name: game.me === 'white' ? game.names.b : game.names.w, elo: null },
          color: game.me, result: over.result, reason: over.reason, moves: plies.map((p) => p.san), tc: 'none',
        };
        store.update('games', (list) => [rec, ...(list || [])].slice(0, 500));
      }
      const winner = over.result === '1-0' ? game.names.w : over.result === '0-1' ? game.names.b : null;
      showVerdict(card, {
        title: winner ? `${winner} won` : 'Draw',
        text: `By ${over.reason}.`,
        actions: [
          archiveId ? { label: 'Review with Coach', kind: 'primary', onClick: () => navigate(buildPath('/review', { game: archiveId, narrate: 1 })) } : null,
          over.reason === 'checkmate' ? { label: 'Take back', onClick: () => { takeBack(); synced = false; } } : null,
          { label: 'New game', onClick: () => { game = null; showSetup(); } },
          archiveId ? { label: 'Copy PGN', onClick: () => copyText(pgnOf((store.get('games') || []).find((g) => g.id === archiveId)), 'PGN copied') } : null,
        ].filter(Boolean),
      });
      render();
    }

    const wants = (key) => store.get(`settings.${key}`) !== false; // evalBar, moveFeedback: the switches of the bot games

    /** Rates moves in the order they were played, both players alike: evaluation bar, badge and explanation. */
    async function rate() {
      if (rating) return;
      rating = true;
      while (!gone && (wants('evalBar') || wants('moveFeedback'))) {
        const i = plies.findIndex((p) => !p.score);
        if (i < 0) break;
        const p = plies[i];
        const before = plies[i - 1];
        let score = null;
        try {
          const ev = await q.run(() => evaluateWith(q, fens[i], p.uci, {
            ...budget('move'), ply: i + 1, prevOpponentClass: before?.kind || null, prev: before ? { to: before.to, captured: before.captured } : null,
          }));
          Object.assign(p, { kind: ev.kind, note: ev.explanation?.text || '' });
          score = ev.evalAfter;
        } catch (e) {
          if (gone || e?.cancelled) break;
          console.warn('move not rated', e);
        }
        p.score = score || terminalScore(fens[i + 1]) || before?.score || startScore; // never try the same move twice
        if (gone) break;
        if (plies[i] !== p) continue; // taken back meanwhile
        keep();
        render();
      }
      rating = false;
    }

    /** Bar, badge and card for the position being looked at. */
    function showRating() {
      const p = plies[viewPly - 1];
      bar.el.hidden = !wants('evalBar');
      bar.orient(board.orientation);
      // Until the engine is done, the bar stays where the last rated move left it.
      const rated = plies.slice(0, viewPly).reverse().find((x) => x.score);
      bar.set(rated?.score || startScore);
      const kind = wants('moveFeedback') ? p?.kind : null;
      board.setBadge(kind ? p.to : null, kind || null);
      if (asking || promoted || result) return;
      if (kind) showVerdict(card, { kind, title: game.names[p.color], san: p.san, text: p.note });
      else card.hidden = true;
    }

    function closeCard() {
      if (result) return;
      const wasOpen = asking || promoted;
      asking = false;
      promoted = false;
      card.hidden = true;
      board.setMarks([]);
      if (wasOpen) showRating();
    }

    /** The real board now shows the screen's position; read the next move against this picture. */
    function agree() {
      reader.accept(patches, fens.at(-1));
      boardFen = fens.at(-1);
      synced = true;
      lastRefresh = Date.now();
    }

    function ask(found) {
      if (asking) return;
      asking = true;
      promoted = false;
      sound.play('notify');
      if (viewPly !== plies.length) browse(plies.length);
      board.setMarks(found.changed.slice(0, 8).map((square) => ({ square, color: 'y' })));
      showVerdict(card, {
        title: synced ? 'Which move was that?' : 'Do the boards match?',
        text: synced
          ? 'The camera is not sure. Pick the move, or make it on the screen.'
          : 'Make the real board look like the screen.',
        actions: [
          ...(synced ? found.suggestions : []).map((m) => ({ label: m.san, kind: 'primary', onClick: () => { play([m.from + m.to + (m.promotion || '')]); agree(); offerPromotion(); } })),
          { label: 'Boards already match', onClick: () => { closeCard(); agree(); } },
        ],
      });
    }

    /** The camera cannot tell a new queen from a new knight: assume a queen, let the players change it. */
    function offerPromotion() {
      const last = plies.at(-1);
      if (!last?.promotion || result) return;
      promoted = true;
      showVerdict(card, {
        title: 'Promoted to a queen',
        text: 'Another piece? Choose it here.',
        actions: [['r', 'Rook'], ['b', 'Bishop'], ['n', 'Knight']].map(([p, label]) => ({
          label, onClick: () => { forget(); play([last.uci.slice(0, 4) + p]); agree(); },
        })),
      });
    }

    function status(text, kind = '') {
      if (statusEl.textContent !== text) statusEl.textContent = text;
      dot.className = `cam-dot ${kind}`;
      previewEl.classList.toggle('is-ok', kind === 'ok');
      previewEl.classList.toggle('is-busy', kind === 'busy');
      previewEl.classList.toggle('is-bad', kind === 'bad');
      previewEl.classList.toggle('is-paused', kind === 'paused');
    }

    const watching = () => (result ? status('Game over') : paused ? status('Paused', 'paused') : status(`Watching · ${plies.length % 2 ? 'Black' : 'White'} to move`, 'ok'));

    function look() {
      if (gone) return;
      timer = setTimeout(look, LOOK_MS);
      if (document.hidden || paused) return;
      const image = grab();
      if (!image || image.width !== width || image.height !== height) {
        if (!image) status('No picture from the camera', 'bad');
        return;
      }
      const now = Date.now();
      const next = sample(image);
      const calm = still.feed(next, now);
      if (result) { status('Game over'); return; }
      if (calm < HOLD_MS) {
        if (asking && calm === 0) closeCard();
        status('Hand on the board', 'busy');
        return;
      }
      if (now - lastJudge < 400) return;
      lastJudge = now;
      patches = next;
      const found = reader.judge(patches, fens.at(-1), synced ? fens.at(-2) : null);
      if (found.type === 'same') {
        if (asking) closeCard();
        // Follow slow changes of daylight, and take up again after a move entered by hand.
        if (!synced || (!found.changed.length && now - lastRefresh > 5000)) agree();
        watching();
        return;
      }
      if (found.type === 'shifted') {
        status('The camera moved or the light changed. Line up the board again.', 'bad');
        return;
      }
      // After Takeback on the screen the real board still shows the move: do not read it again.
      const stale = !synced && found.moves.length && positionOf([...plies.map((p) => p.uci), ...found.moves.map((m) => m.from + m.to + (m.promotion || ''))]).fen().split(' ')[0] === boardFen.split(' ')[0];
      if (found.type === 'unclear' || stale) {
        status(synced ? 'Looking…' : 'Make the real board match the screen', 'busy');
        if (calm > ASK_MS) ask(found);
        return;
      }
      if (calm < HOLD_RIM_MS && found.rim) { status('Looking…', 'busy'); return; }
      const ucis = found.moves.map((m) => m.from + m.to + (m.promotion || ''));
      if (found.type === 'undo') { takeBack(); toast('Move taken back'); }
      else {
        if (found.type === 'replace') forget();
        play(ucis, { fromCamera: true });
      }
      agree();
      if (found.type !== 'undo') offerPromotion();
      watching();
    }

    function updateSub() {
      const prefix = openingName || 'Real board';
      subEl.textContent = result ? 'Game over' : viewPly < plies.length ? 'Looking at an earlier move' : `${prefix} · Move ${Math.floor(plies.length / 2) + 1}`;
    }

    function render() {
      const fen = fens[viewPly];
      const turn = plies.length % 2 ? 'b' : 'w';
      const strip = (el, c) => {
        const active = !result && turn === c;
        el.classList.toggle('to-move', active);
        setKids(el,
          h('div', { class: 'play-strip-avatar' }, avatar(null, 32)),
          h('div', { class: 'play-strip-info' },
            h('div', { class: 'play-strip-line' },
              h('span', { class: 'player-strip-name' }, game.names[c]),
              active ? h('span', { class: 'mp-turn-dot' }) : null),
            h('div', { class: 'player-strip-captured' }, capturedRow(fen, c, START_FEN))));
      };
      strip(topStrip, board.orientation === 'white' ? 'b' : 'w');
      strip(botStrip, board.orientation === 'white' ? 'w' : 'b');
      renderMoveList(moveListEl, plies, { current: viewPly, showKinds: wants('moveFeedback'), onSelect: browse });
      pauseBtn.hidden = !!result;
      lineUp.hidden = !!result;
      showRating();
      updateSub();
      board.setInteractive(result || viewPly < plies.length ? 'none' : turn === 'w' ? 'white' : 'black');
      controls.sync({ takeback: plies.length > 0 && !result, back: viewPly > 0, forward: viewPly < plies.length });
    }

    function browse(i) {
      viewPly = Math.max(0, Math.min(plies.length, i));
      show();
    }

    function openOptions() {
      const end = async (label, over) => { if (await confirmDialog(`${label}?`, { ok: 'End game' }) && !gone) finish(over); };
      optionsSheet({
        buttons: [
          { icon: 'flag', label: 'White resigns', disabled: !!result, run: () => end('White resigns', { result: '0-1', reason: 'resignation' }) },
          { icon: 'flag', label: 'Black resigns', disabled: !!result, run: () => end('Black resigns', { result: '1-0', reason: 'resignation' }) },
          { icon: 'handshake', label: 'Draw agreed', disabled: !!result, run: () => end('Draw agreed', { result: '1/2-1/2', reason: 'agreement' }) },
          { icon: 'refresh', label: 'Line up board', disabled: !!result, run: () => showSetup() },
        ],
        flip,
        toggles: [
          { label: 'Evaluation bar', on: wants('evalBar'), set: (v) => { store.set('settings.evalBar', v); render(); rate(); } },
          { label: 'Rate every move', on: wants('moveFeedback'), set: (v) => { store.set('settings.moveFeedback', v); render(); rate(); } },
          { label: 'Speak moves aloud', on: !!store.get('settings.cameraSpeakMoves'), set: (v) => { store.set('settings.cameraSpeakMoves', v); if (v) voice.unlock(); } },
        ],
        meta: 'Moves are read from the camera on this device. No picture is saved or sent.',
      });
    }

    live = {
      destroy() {
        gone = true;
        clearTimeout(timer);
        clearTimeout(flashTimer);
        q.cancel();
        board.destroy();
      },
    };
    syncOpening();
    watching();
    show(false);
    keepAwake();
    look();
    rate();
  }

  if (saved?.moves?.length && saved.names) game = saved;
  showSetup();

  return () => {
    dead = true;
    live?.destroy();
    stopCamera();
    video.onresize = null;
    wakeLock?.release().catch(() => {});
    document.removeEventListener('visibilitychange', onVisible);
  };
}

function positionOf(ucis) {
  const chess = new Chess();
  for (const u of ucis) { try { chess.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }); } catch { break; } }
  return chess;
}

export const routes = [
  { path: '/play/camera', tab: 'bots', title: 'Real board', hideTabbar: true, render: renderCamera },
];
