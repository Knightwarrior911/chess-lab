// /dev/board-dev.js — manual QA harness for board.js / sound.js / ui.js / app.css.
import { Chess } from '/js/vendor/chess.js';
import { Board, START_FEN } from '/js/board.js';
import { h, toast, sheet, confirmDialog, toggle, avatar, CLASSIFICATIONS } from '/js/ui.js';
import { sound, soundForMove } from '/js/sound.js';

function $(id) { return document.getElementById(id); }

function log(msg) {
  const el = $('log');
  el.textContent = `${new Date().toLocaleTimeString()}  ${msg}\n${el.textContent}`;
}

document.addEventListener('pointerdown', () => sound.unlock(), { once: true });

// ---------------------------------------------------------------- board ---

const board = new Board($('boardHost'), {
  fen: START_FEN,
  orientation: 'white',
  interactive: 'both',
  showCoords: true,
  showLegal: true,
  animationMs: 160,
  autoQueen: false,
  onMove: ({ from, to, promotion }) => {
    const g = new Chess(board.fen);
    const mv = g.move({ from, to, promotion });
    if (mv) {
      sound.play(soundForMove(mv, g.inCheck()));
      log(`${mv.color === 'w' ? 'White' : 'Black'} played ${mv.san}`);
    }
    return true;
  },
  onSquareTap: (square) => log(`tap ${square}`),
});
window.board = board;

// --------------------------------------------------------------- random ---

let randomTimer = null;
function stopRandomGame() {
  if (randomTimer) { clearInterval(randomTimer); randomTimer = null; }
}
function startRandomGame() {
  stopRandomGame();
  board.clearAnnotations();
  board.setPosition(START_FEN, { animate: false });
  log('Random game started.');
  randomTimer = setInterval(() => {
    const g = new Chess(board.fen);
    if (g.isGameOver()) {
      stopRandomGame();
      log(`Game over: ${g.isCheckmate() ? 'checkmate' : g.isDraw() ? 'draw' : 'stopped'}`);
      sound.play('end');
      return;
    }
    const moves = g.moves({ verbose: true });
    const mv = moves[Math.floor(Math.random() * moves.length)];
    const applied = board.playMove({ from: mv.from, to: mv.to, promotion: mv.promotion }, { animate: true });
    if (applied) {
      const g2 = new Chess(board.fen);
      sound.play(soundForMove(applied, g2.inCheck()));
      log(applied.san);
    } else {
      stopRandomGame();
    }
  }, 650);
}

$('btnRandomGame').addEventListener('click', startRandomGame);
$('btnStopGame').addEventListener('click', () => { stopRandomGame(); log('Stopped.'); });
$('btnFlip').addEventListener('click', () => board.flip());
$('btnReset').addEventListener('click', () => {
  stopRandomGame();
  board.clearAnnotations();
  board.setPosition(START_FEN, { animate: false });
  board.setInteractive('both');
  log('Reset to start position.');
});
$('btnPulse').addEventListener('click', () => board.pulse('e4'));
$('btnEnPassant').addEventListener('click', () => {
  stopRandomGame();
  board.setPosition('rnbqkbnr/1pp1pppp/8/p2pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 4', { animate: false });
  board.setInteractive('white');
  log('En passant setup: play exd6 (e5xd6).');
});
$('btnCastle').addEventListener('click', () => {
  stopRandomGame();
  board.setPosition('r3k2r/pppqbppp/2n1bn2/3pp3/3PP3/2N1BN2/PPPQBPPP/R3K2R w KQkq - 8 8', { animate: false });
  board.setInteractive('white');
  log('Castling setup: play O-O or O-O-O.');
});

// ----------------------------------------------------------- annotations --

$('btnArrows').addEventListener('click', () => {
  board.setArrows([
    { from: 'e2', to: 'e4', color: 'g' },
    { from: 'g1', to: 'f3', color: 'b' }, // knight L-arrow
    { from: 'b1', to: 'c3', color: 'o' }, // knight L-arrow
    { from: 'f1', to: 'b5', color: 'r' },
    { from: 'd1', to: 'h5', color: 'y' },
  ]);
  log('Arrows drawn (incl. 2 knight L-arrows).');
});
$('btnMarks').addEventListener('click', () => {
  board.setMarks([
    { square: 'e4', color: 'g' },
    { square: 'd4', color: 'o' },
    { square: 'c4', color: 'r' },
    { square: 'f4', color: 'b' },
    { square: 'g4', color: 'y' },
    { square: 'e5', color: 'sel' },
  ]);
  log('Marks drawn (all colors).');
});

const classificationKinds = Object.keys(CLASSIFICATIONS);
let badgeIdx = -1;
$('btnBadge').addEventListener('click', () => {
  badgeIdx = (badgeIdx + 1) % classificationKinds.length;
  const kind = classificationKinds[badgeIdx];
  board.setBadge('e4', kind);
  log(`Badge: ${kind} (${CLASSIFICATIONS[kind].glyph})`);
});
$('btnClearAnn').addEventListener('click', () => { board.clearAnnotations(); log('Annotations cleared.'); });

// ------------------------------------------------------------ input modes -

$('btnPromo').addEventListener('click', () => {
  stopRandomGame();
  board.setPosition('8/4P3/4k3/8/8/8/8/4K3 w - - 0 1', { animate: false });
  board.setInteractive('white');
  log('Promotion setup: drag or tap e7 -> e8 to open the promotion picker.');
});

$('btnAutoQueen').addEventListener('click', () => {
  board.autoQueen = !board.autoQueen;
  $('btnAutoQueen').textContent = `autoQueen: ${board.autoQueen ? 'on' : 'off'}`;
  log(`autoQueen = ${board.autoQueen}`);
});
$('btnInteractiveBoth').addEventListener('click', () => { board.setInteractive('both'); log('interactive = both'); });
$('btnInteractiveWhite').addEventListener('click', () => { board.setInteractive('white'); log('interactive = white'); });

// --------------------------------------------------------- ui components --

$('btnToastInfo').addEventListener('click', () => toast('Just a heads up.'));
$('btnToastGood').addEventListener('click', () => toast('Nicely played!', { kind: 'good' }));
$('btnToastBad').addEventListener('click', () => toast('That was a blunder.', { kind: 'bad' }));

$('btnSheet').addEventListener('click', () => {
  const s = sheet({
    title: 'Example sheet',
    body: h('div', {},
      h('p', { style: { margin: '0 0 12px', color: 'var(--text-2)' } }, 'This is a bottom sheet body with a toggle inside.'),
      toggle('Sound effects', true, (v) => log(`sound toggle -> ${v}`)),
    ),
    actions: [
      { label: 'Cancel', kind: 'secondary', onClick: () => { s.close(); log('sheet cancelled'); } },
      { label: 'Confirm', kind: 'primary', onClick: () => { s.close(); toast('Confirmed!', { kind: 'good' }); log('sheet confirmed'); } },
    ],
  });
});

$('btnConfirm').addEventListener('click', async () => {
  const ok = await confirmDialog('Resign the game?');
  toast(ok ? 'Resigned' : 'Cancelled', { kind: ok ? 'bad' : 'info' });
  log(`confirmDialog -> ${ok}`);
});

const evalSamples = [50, 72, 30, 95, 8, 50];
let evalIdx = 0;
$('evalBarFill').style.height = '50%';
$('btnEval').addEventListener('click', () => {
  evalIdx = (evalIdx + 1) % evalSamples.length;
  $('evalBarFill').style.height = `${evalSamples[evalIdx]}%`;
  log(`eval bar -> white ${evalSamples[evalIdx]}%`);
});

// ------------------------------------------------------------- move list --

const sampleMoves = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7'];
function renderMoveList(currentIdx) {
  const host = $('moveListHost');
  host.innerHTML = '';
  const list = h('div', { class: 'move-list' });
  let currentEl = null;
  for (let i = 0; i < sampleMoves.length; i++) {
    if (i % 2 === 0) list.appendChild(h('span', { class: 'move-num' }, `${i / 2 + 1}.`));
    const span = h('span', { class: `move-san${i === currentIdx ? ' current' : ''}` }, sampleMoves[i]);
    span.addEventListener('click', () => renderMoveList(i));
    if (i === currentIdx) currentEl = span;
    list.appendChild(span);
  }
  host.appendChild(list);
  if (currentEl) currentEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
renderMoveList(sampleMoves.length - 1);

// ---------------------------------------------------------- player strips -

function renderPlayerStrip(host, { name, rating, captured, clock }) {
  host.innerHTML = '';
  const capturedEl = h('div', { class: 'player-strip-captured' },
    captured.map((code) => h('img', { src: `/img/pieces/cburnett/${code}.svg`, alt: '' })),
    captured.length ? h('span', { class: 'player-strip-diff' }, `+${captured.length}`) : null,
  );
  host.appendChild(h('div', { class: 'player-strip' },
    avatar(null, 32),
    h('div', {},
      h('div', { class: 'player-strip-name' }, name),
      h('div', { class: 'player-strip-rating' }, rating),
      capturedEl,
    ),
    h('div', { class: 'player-strip-clock' }, clock),
  ));
}
renderPlayerStrip($('playerTop'), { name: 'Magnus Bot', rating: '2850', captured: ['bP', 'bP', 'bN'], clock: '4:58' });
renderPlayerStrip($('playerBottom'), { name: 'You', rating: '1200', captured: ['wP'], clock: '5:00' });

// ----------------------------------------------------------- coach bubble -

$('coachBubbleHost').appendChild(h('div', { class: 'coach-bubble' },
  avatar(null, 40),
  h('div', { class: 'coach-bubble-text' }, 'Nice developing move! Castle soon to keep your king safe.'),
));

// ----------------------------------------------------------------- sound --

const soundKinds = ['move', 'capture', 'check', 'castle', 'promote', 'illegal', 'correct', 'wrong', 'start', 'end', 'notify', 'tick'];
const soundGrid = $('soundGrid');
for (const kind of soundKinds) {
  const b = h('button', { class: 'btn btn-secondary' }, kind);
  b.addEventListener('click', () => { sound.unlock(); sound.play(kind); log(`sound: ${kind}`); });
  soundGrid.appendChild(b);
}
