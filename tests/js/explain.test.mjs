// Tests for public/js/explain.js — the coach's brain. Each case is a hand-picked position
// targeting one concrete tactical/structural idea, asserting the generated text names the right
// squares/pieces (per CONTRACT's "always names concrete squares/pieces" requirement).
import './helpers/setup.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { threats, spokenSan, hints, explainMove, describePosition, flipPerspective, HABITS } = await import('/js/explain.js');
const { see, hanging, motifs, readLine } = await import('/js/tactics.js');

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// --- see() / static exchange evaluation ------------------------------------------------------

test('see(): an undefended piece is worth its full material value to the attacker', () => {
  // Black to move; pawn f5 can take the undefended white knight on e4 for free.
  const fen = '4k3/8/8/5p2/4N3/8/8/4K3 b - - 0 1';
  assert.equal(see(fen, 'e4'), 320);
});

test('see(): capturing a defended piece with a more valuable attacker nets zero (declines the trade)', () => {
  // White bishop b3 could take the pawn on d5, but it is defended by the pawn on c6; recapture
  // loses the exchange (bishop for pawn), so SEE should clamp at 0, not go negative.
  const fen = '4k3/8/2p5/3p4/8/1B6/8/4K3 w - - 0 1';
  assert.equal(see(fen, 'd5'), 0);
});

test('see(): a rook freely winning an undefended queen', () => {
  const fen = '4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1';
  assert.equal(see(fen, 'd5'), 900);
});

// --- hanging() ---------------------------------------------------------------------------------

test('hanging(): finds the undefended black queen with its square and value', () => {
  const fen = '4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1';
  const found = hanging(fen, 'b');
  assert.equal(found.length, 1);
  assert.equal(found[0].square, 'd5');
  assert.equal(found[0].piece, 'q');
  assert.equal(found[0].value, 900);
});

test('hanging(): a side with nothing en prise reports an empty list', () => {
  assert.deepEqual(hanging(START_FEN, 'w'), []);
});

test('see()/hanging(): the king cannot take a defended piece, so a piece next to it is not hanging', () => {
  // Black king f6 "attacks" the knight on e5, but the pawn on d4 defends it.
  assert.deepEqual(hanging('8/8/5k2/4N3/3P4/8/8/4K3 w - - 0 1', 'w'), []);
});

test('see(): a piece defended only by its king and attacked twice is lost', () => {
  // Rxe4 Kxe4 would walk into the second rook, so the king cannot recapture.
  assert.equal(see('4r2k/4r3/8/8/4N3/5K2/8/8 b - - 0 1', 'e4'), 320);
});

// --- motifs() on a PV --------------------------------------------------------------------------

test('motifs(): a knight fork on the queen and rook', () => {
  const fen = '3q1r1k/8/8/6N1/8/8/8/4K3 w - - 0 1';
  assert.ok(motifs(fen, ['g5e6']).includes('fork'));
});

test('motifs(): a rook pin of a knight to the king', () => {
  const fen = '4k3/4n3/8/8/8/8/8/R6K w - - 0 1';
  assert.ok(motifs(fen, ['a1e1']).includes('pin'));
});

test('motifs(): a rook check that wins the queen behind the king is a skewer', () => {
  assert.ok(motifs('4q3/8/4k3/8/8/8/8/R6K w - - 0 1', ['a1e1']).includes('skewer'));
});

test('motifs(): lining up queen and rook with a piece that can just be taken is not a skewer', () => {
  assert.ok(!motifs('3r3k/3q4/8/8/8/8/8/R6K w - - 0 1', ['a1d1']).includes('skewer')); // Qxd1+
});

test('motifs(): a back-rank checkmate', () => {
  const fen = '6k1/5ppp/8/8/8/8/8/R6K w - - 0 1';
  const found = motifs(fen, ['a1a8']);
  assert.ok(found.includes('mateThreat'));
  assert.ok(found.includes('backRankMate'));
});

test('motifs(): moving a knight off the file reveals a discovered check', () => {
  const fen = '2k5/8/2N5/8/8/8/8/2R4K w - - 0 1';
  assert.ok(motifs(fen, ['c6b4']).includes('discoveredAttack'));
});

test('motifs(): a pawn push to the last rank is a promotion', () => {
  const fen = '8/4P3/8/8/4k3/8/8/4K3 w - - 0 1';
  assert.ok(motifs(fen, ['e7e8q']).includes('promotion'));
});

test('motifs(): a capture that leaves a second piece loose is hangingPiece, not a deflection', () => {
  // Rxd5 wins the pawn and attacks the undefended knight on d8; nothing was dragged away from a duty.
  const found = motifs('3n1k2/8/8/3p4/8/8/8/3RK3 w - - 0 1', ['d1d5']);
  assert.ok(found.includes('hangingPiece'));
  assert.ok(!found.includes('deflection'));
});

// --- threats() -----------------------------------------------------------------------------------

test('threats(): warns about a mate the opponent would deliver with a free move', () => {
  // It is Black to move; if Black could pass, White's Ra8 would be mate next.
  const fen = '6k1/5ppp/8/8/8/8/5PPP/R5K1 b - - 0 1';
  const result = threats(fen);
  assert.match(result.text, /mate/i);
  assert.ok(result.arrows.length >= 1);
});

test('threats(): names the hanging piece and square when there is no mate threat', () => {
  // Black to move; the white rook on d1 is hanging to nothing of Black's, but Black's own queen
  // on d5 is hanging to the rook.
  const fen = '4k3/8/8/3q4/8/8/8/3RK3 b - - 0 1';
  const result = threats(fen);
  assert.match(result.text, /d5/);
  assert.match(result.text, /queen/i);
});

// --- hints() ------------------------------------------------------------------------------------

test('hints(): idea first, then the piece, then a full arrow for the best move', () => {
  const fen = '3q1r1k/8/8/6N1/8/8/8/4K3 w - - 0 1';
  const levels = hints(fen, { uci: 'g5e6', san: 'Ne6' });
  assert.equal(levels.length, 3);
  assert.ok(levels[0].text && !levels[0].arrows);
  assert.match(levels[0].text, /fork/i);
  assert.equal(levels[1].marks[0].square, 'g5');
  assert.ok(levels[2].arrows && levels[2].arrows[0].from === 'g5' && levels[2].arrows[0].to === 'e6');
});

// --- spokenSan() ---------------------------------------------------------------------------------

test('spokenSan(): converts common SAN shapes to natural speech', () => {
  assert.equal(spokenSan('Nf3'), 'knight to f3');
  assert.equal(spokenSan('exd5'), 'e takes d5');
  assert.equal(spokenSan('O-O'), 'castles kingside');
  assert.equal(spokenSan('O-O-O'), 'castles queenside');
  assert.equal(spokenSan('Qh8#'), 'queen to h8 checkmate');
  assert.equal(spokenSan('e8=Q+'), 'e8 promoting to queen check');
});

// --- describePosition() --------------------------------------------------------------------------

test('describePosition(): the starting position is level with both kings uncastled', () => {
  const result = describePosition(START_FEN);
  assert.match(result.text, /Material is level/i);
  assert.match(result.text, /White can still castle/i);
  assert.match(result.text, /Black can still castle/i);
  assert.ok(result.items.some((it) => it.label === 'Material'));
});

// --- explainMove() --------------------------------------------------------------------------------

test('explainMove(): a blunder names the loose piece, the refutation and the better alternative', () => {
  // White Nf2, Ke1 vs black Ke8, pawn f5. Nf2-e4 walks straight into the pawn's capture; Nd3 was safe.
  const fenBefore = '4k3/8/8/5p2/8/8/5N2/4K3 w - - 0 1';
  const result = explainMove({
    fenBefore,
    uci: 'f2e4',
    kind: 'blunder',
    best: { uci: 'f2d3' },
    evalBefore: { cp: 20 },
    evalAfter: { cp: -300 },
    color: 'w',
    replyPv: ['f5e4'],
  });
  assert.equal(result.short, 'Blunder');
  assert.match(result.text, /knight on e4/i);
  assert.match(result.text, /fxe4/);
  assert.match(result.text, /Nd3/);
  assert.doesNotMatch(result.text, /kept everything protected/);
  assert.equal(result.marks[0].square, 'e4');
});

test('explainMove(): a move that walks into a fork says so', () => {
  // h3?? ignores the knight on d4: Nc2+ forks the king on e1 and the rook on a1. Ra4 attacked the knight.
  const fenBefore = '4k3/8/8/8/3n4/8/7P/R3K3 w - - 0 1';
  const result = explainMove({
    fenBefore,
    uci: 'h2h3',
    kind: 'blunder',
    best: { uci: 'a1a4' },
    evalBefore: { cp: 0 },
    evalAfter: { cp: -500 },
    color: 'w',
    replyPv: ['d4c2', 'e1d2', 'c2a1'],
  });
  assert.match(result.text, /fork/i);
  assert.match(result.text, /Nc2\+/);
  assert.match(result.text, /rook on a1/);
});

test('explainMove(): no endgame boilerplate on an opening move and no early-queen nag on a recapture', () => {
  const r1 = explainMove({ fenBefore: 'rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2', uci: 'c2c4', kind: 'book', best: { uci: 'c2c4' }, evalBefore: { cp: 20 }, evalAfter: { cp: 20 }, color: 'w' });
  assert.doesNotMatch(r1.text, /endgame/i);
  const r2 = explainMove({ fenBefore: 'rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2', uci: 'd8d5', kind: 'good', best: { uci: 'd8d5' }, evalBefore: { cp: 30 }, evalAfter: { cp: 30 }, color: 'b' });
  assert.doesNotMatch(r2.text, /queen out this early/i);
});

test('explainMove(): a brilliant sacrifice is praised as such', () => {
  const fenBefore = '4k3/8/8/5p2/8/8/5N2/4K3 w - - 0 1';
  const result = explainMove({
    fenBefore,
    uci: 'f2e4',
    kind: 'brilliant',
    best: { uci: 'f2e4' },
    evalBefore: { cp: 50 },
    evalAfter: { cp: 60 },
    color: 'w',
  });
  assert.match(result.text, /Brilliant/);
  assert.match(result.text, /Ne4/);
  assert.ok(result.arrows.length >= 1);
});

test('explainMove(): a missed mate in 1 is called out with the mating move', () => {
  const fenBefore = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
  const result = explainMove({
    fenBefore,
    uci: 'g1f1',
    kind: 'miss',
    best: { uci: 'a1a8', pv: ['a1a8'] },
    evalBefore: { mate: 1 },
    evalAfter: { cp: 500 },
    color: 'w',
  });
  assert.match(result.text, /missed checkmate/i);
  assert.match(result.text, /Ra8/);
  assert.doesNotMatch(result.text, /protected/);
});

test('explainMove(): a best move that starts a forced mate says so', () => {
  const result = explainMove({
    fenBefore: START_FEN,
    uci: 'e2e4',
    kind: 'best',
    best: { uci: 'e2e4', pv: ['e2e4', 'e7e5', 'd1h5'] },
    evalBefore: { mate: 2 },
    evalAfter: { mate: 2 },
    color: 'w',
  });
  assert.match(result.text, /mate in 2/i);
});

test('explainMove(): good moves get a concrete reason instead of engine boilerplate', () => {
  const r = explainMove({ fenBefore: START_FEN, uci: 'g1f3', kind: 'best', best: { uci: 'g1f3' }, evalBefore: { cp: 25 }, evalAfter: { cp: 25 }, color: 'w' });
  assert.match(r.text, /develops your knight/);
  assert.doesNotMatch(r.text, /engine/i);
  const castle = explainMove({ fenBefore: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', uci: 'e1g1', kind: 'best', best: { uci: 'e1g1' }, evalBefore: { cp: 30 }, evalAfter: { cp: 30 }, color: 'w' });
  assert.match(castle.text, /king/);
});

test('threats(): in check, the coach names the checking piece instead of "no threats"', () => {
  const t = threats('4k3/8/8/8/8/8/3q4/4K3 w - - 0 1');
  assert.match(t.text, /in check from the queen on d2/);
  assert.deepEqual(t.arrows, [{ from: 'd2', to: 'e1', color: 'r' }]);
});

test('explainMove(): equal knight trade is NEVER falsely described as "knight is unprotected"', () => {
  // White plays Nxe5 capturing a black knight; Black recaptures dxe5. Even if judged an inaccuracy,
  // net material delta is 0 so Coach must NOT claim "your knight on e5 is unprotected"!
  const fenBefore = 'r1bqkb1r/ppp2ppp/3p4/4n3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 4';
  const r = explainMove({
    fenBefore,
    uci: 'f3e5',
    kind: 'inaccuracy',
    best: { uci: 'd2d4' },
    evalBefore: { cp: 60 },
    evalAfter: { cp: 0 },
    color: 'w',
    replyPv: ['d6e5'],
  });
  assert.doesNotMatch(r.text, /unprotected|undefended|loses your knight/i);
});

test('see(): pinned attacker cannot legally capture so see() returns 0', () => {
  // White rook on e1 pins Black knight on e5 to Black king on e8. Black knight cannot capture White bishop on c4!
  const fen = '4k3/8/8/4n3/2B5/8/8/4R1K1 b - - 0 1';
  assert.equal(see(fen, 'c4'), 0);
});

test('human coach persona: never refers to itself as "the engine" in position or move explanations', () => {
  const pos = describePosition(START_FEN, { cp: 35 });
  assert.doesNotMatch(pos.text, /\bengine\b/i);
  const mv = explainMove({
    fenBefore: START_FEN,
    uci: 'e2e4',
    kind: 'best',
    best: { uci: 'e2e4' },
    evalBefore: { cp: 30 },
    evalAfter: { cp: 30 },
    color: 'w',
  });
  assert.doesNotMatch(mv.text, /\bengine\b/i);
});

// --- causes: why the mistake happened, not only what it lost -------------------------------------

const slip = (o) => explainMove({ kind: 'blunder', best: null, evalBefore: { cp: 0 }, ...o });

test('cause guard: moving the only defender names the piece it was guarding', () => {
  // The knight on c3 protects the bishop on d5; once it goes to a4, Rxd5 wins the bishop.
  const r = slip({ fenBefore: '3r2k1/5ppp/8/3B4/8/2N5/5PPP/6K1 w - - 0 1', uci: 'c3a4', evalAfter: { cp: -330 }, color: 'w', replyPv: ['d8d5'] });
  assert.equal(r.cause, 'guard');
  assert.match(r.text, /guarding the bishop on d5/);
});

test('cause ignored: a threat that was already on the board is called out as such', () => {
  // The bishop on b5 is attacked by the pawn on a6 before White plays h3.
  const r = slip({ fenBefore: 'r3k3/1p6/p7/1B6/8/8/6PP/6K1 w - - 0 1', uci: 'h2h3', evalAfter: { cp: -330 }, color: 'w', replyPv: ['a6b5'] });
  assert.equal(r.cause, 'ignored');
  assert.match(r.text, /already a threat/);
  assert.equal(r.lesson, HABITS.ignored.tip);
});

test('cause backRank: a back-rank mate is explained by the missing escape square', () => {
  const r = slip({ fenBefore: 'r5k1/5ppp/8/8/8/1N6/5PPP/6K1 w - - 0 1', uci: 'b3d4', evalAfter: { mate: -1 }, color: 'w', replyPv: ['a8a1'] });
  assert.equal(r.cause, 'backRank');
  assert.match(r.text, /back rank/);
});

test('good moves carry no cause or lesson', () => {
  const r = explainMove({ fenBefore: START_FEN, uci: 'e2e4', kind: 'best', best: { uci: 'e2e4' }, evalBefore: { cp: 30 }, evalAfter: { cp: 30 }, color: 'w' });
  assert.equal(r.cause, null);
  assert.equal(r.lesson, null);
});

test('a two-step tactic is told as setup and payoff', () => {
  // 1...Qxd4 2.Qxd4 Nc2+ forks king and queen.
  const line = readLine('r3k1nr/pp3ppp/1q2b3/8/1n1B4/6P1/P2QPPBP/R3K1NR b KQkq - 0 13', ['b6d4', 'd2d4', 'b4c2', 'e1f1', 'c2d4']);
  assert.ok(line.findings.some((f) => f.tag === 'attraction' && f.ply === 0));
  assert.ok(line.findings.some((f) => f.tag === 'fork' && f.ply === 2));
});

test('readLine survives en passant, where the captured pawn is not on the target square', () => {
  const line = readLine('4k3/8/8/8/3Pp3/8/8/4K2R b K d3 0 1', ['e4d3', 'e1d2', 'e8d7', 'd2d3']);
  assert.equal(line.steps.length, 4);
});

test('a recapture is called taking back, not winning a free piece', () => {
  const r = explainMove({
    fenBefore: 'rnbqkbnr/ppp2ppp/8/3P4/8/8/PPP2PPP/RNBQKBNR b KQkq - 0 4', uci: 'd8d5', kind: 'best', best: { uci: 'd8d5', pv: ['d8d5'] },
    evalBefore: { cp: 0 }, evalAfter: { cp: 0 }, color: 'b', prev: { to: 'd5', captured: 'p' },
  });
  assert.match(r.text, /takes back/);
  assert.doesNotMatch(r.text, /wins/);
});

test('threats(): an engine line turns a two-move idea into a named threat', () => {
  // White threatens Nc7+ forking king and rook; nothing is hanging yet.
  const fen = 'r3k3/pp3ppp/8/3N4/8/8/PP3PPP/6K1 b - - 0 1';
  const t = threats(fen, { pv: ['d5c7', 'e8d7', 'c7a8'], score: { cp: 500 } });
  assert.equal(t.threatUci, 'd5c7');
  assert.match(t.text, /forks your king on e8 and rook on a8/);
});

test('describePosition(): gives the student a plan, addressed to them', () => {
  const d = describePosition('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4', { cp: 20 }, { color: 'w', student: true });
  assert.match(d.text, /Your plan: get your king castled/);
  assert.ok(d.items.some((it) => it.label === 'Plan'));
});

test('flipPerspective(): swaps sides without mangling either', () => {
  assert.equal(flipPerspective('forks their king on e8 and queen on d7'), 'forks your king on e8 and queen on d7');
  assert.equal(flipPerspective('gives you a passed pawn and hits their rook'), 'gives them a passed pawn and hits your rook');
});

test('giving a knight for a pawn is named as such even when the long line wins some of it back', () => {
  // Real engine line at depth 18: Black is +4, yet the material count at its end is nearly level.
  const r = slip({
    fenBefore: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 1 5', uci: 'f3e5', evalAfter: { cp: -400 }, color: 'w',
    replyPv: ['c6e5', 'c4b3', 'd7d5', 'd3d4', 'c8g4', 'f2f3', 'g4f3', 'g2f3', 'c5d4'],
  });
  assert.equal(r.cause, 'landed');
  assert.match(r.text, /win a pawn, but Nxe5 takes your knight/);
});
