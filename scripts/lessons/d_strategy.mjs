// Units u27–u32: structures, minor pieces, attack, planning, converting/defending, classics.
import { readFileSync } from 'node:fs';
const L = (id, title, o) => ({ id, title, ...o });
const famous = JSON.parse(readFileSync(new URL('../../public/data/masters/famous.json', import.meta.url), 'utf8'));
const game = (id) => famous.find((g) => g.id === id);
/** Notes keyed by '18w' / '22b' (move number + side) → array aligned with the game's plies. */
function classic(id, say, keyed) {
  const g = game(id);
  const moves = g.moves.trim();
  const n = moves.split(/\s+/).length;
  const notes = Array(n).fill(null);
  for (const [k, text] of Object.entries(keyed)) {
    const ply = (parseInt(k, 10) - 1) * 2 + (k.endsWith('b') ? 1 : 0);
    if (ply < n) notes[ply] = text;
  }
  notes[n - 1] = notes[n - 1] || `${g.result === '1-0' ? 'White wins' : g.result === '0-1' ? 'Black wins' : 'A draw'} — ${g.white} against ${g.black}, ${g.year}.`;
  return { say, moves, notes };
}

export const units = [
  {
    id: 'u27', title: 'Pawn Structures II', level: 'advanced', order: 27,
    description: 'The structures that shape whole games: the isolated queen pawn, Carlsbad and the minority attack, the Maroczy bind, the Stonewall, King\'s Indian chains and the Hedgehog.',
    lessons: [
      L('u27-l01', 'The Isolated Queen Pawn', {
        summary: 'Dynamic strength or static weakness.', minutes: 8,
        intro: [
          { say: 'Black has an isolated pawn on d five: no pawn on the c or e files can ever defend it. In the middlegame it gives Black space and open lines for the pieces. In the endgame it becomes a target.', line: 'd4 d5 c4 e6 Nc3 c5 cxd5 exd5 Nf3 Nc6 g3 Nf6 Bg2 Be7 O-O O-O', marks: ['d5'] },
          { say: 'The side with the isolated pawn wants active pieces and an attack, often supported by the pawn break d five to d four. The other side wants to blockade the square in front of the pawn, here d four, and trade pieces.', line: 'd4 d5 c4 e6 Nc3 c5 cxd5 exd5 Nf3 Nc6 g3 Nf6 Bg2 Be7 O-O O-O', marks: ['d4'], arrows: [['f3', 'd4']] },
        ],
        quiz: [{ q: 'Which plan suits the side playing AGAINST the isolated pawn?', choices: ['Open the position and attack the king', 'Blockade the square in front of the pawn and trade pieces', 'Advance the h-pawn immediately', 'Avoid all exchanges'], answer: 1, explain: 'Blockade and simplification: fewer pieces means less dynamism for the isolated pawn and more pressure on it.' }],
        opening: 'queens-gambit-declined', themes: ['middlegame'], rating: [1200, 2000], finds: 4, task: 'A position from a Queen\'s Gambit structure. Find the best move.',
        recap: 'Isolated queen pawn: the owner plays for activity and attack; the opponent blockades and trades.', practiceThemes: ['middlegame'],
      }),
      L('u27-l02', 'Carlsbad and the Minority Attack', {
        summary: 'Two pawns attack three.', minutes: 8,
        intro: [
          { say: 'This is the Carlsbad structure from the Exchange Queen\'s Gambit. White has two queenside pawns against three. White plays the minority attack: pawns to b four and b five to create a weak pawn on c six.', line: 'd4 d5 c4 e6 Nc3 Nf6 cxd5 exd5 Bg5 c6 e3 Be7 Bd3 Nbd7 Qc2 O-O Nge2 Re8', arrows: [['b2', 'b4'], ['b4', 'b5']], marks: ['c6'] },
          'Black usually answers on the kingside, using the e-file and the outpost on e four for a knight, sometimes with a direct attack against the white king.',
        ],
        opening: 'queens-gambit-declined', themes: ['middlegame'], rating: [1400, 2100], finds: 4, task: 'Find the best move.',
        recap: 'Carlsbad: White attacks with the minority on the queenside; Black seeks play in the centre and kingside.', practiceThemes: ['middlegame'],
      }),
      L('u27-l03', 'The Maroczy Bind', {
        summary: 'Pawns on c4 and e4 clamp the d5 square.', minutes: 7,
        intro: [{ say: 'With pawns on c four and e four against a Sicilian, White grips the d five square and limits Black\'s pawn breaks. Black must stay patient and prepare b five or d five, or trade pieces to ease the cramp.', line: 'e4 c5 Nf3 Nc6 d4 cxd4 Nxd4 g6 c4 Nf6 Nc3 d6 Be2 Nxd4 Qxd4 Bg7 Be3 O-O', marks: ['c4', 'e4', 'd5'] }],
        opening: 'sicilian-defense', themes: ['middlegame'], rating: [1300, 2100], finds: 4, task: 'A Sicilian position. Find the best move.',
        recap: 'Space advantage: the cramped side trades pieces and prepares freeing breaks.', practiceThemes: ['middlegame'],
      }),
      L('u27-l04', 'The Stonewall', {
        summary: 'A fortress of pawns and a hole on e5.', minutes: 7,
        intro: [{ say: 'In the Stonewall Dutch, Black builds pawns on c six, d five, e six and f five. The centre is rock solid and Black can attack on the kingside, but the e five square is a permanent hole that White loves to occupy with a knight.', line: 'd4 f5 g3 Nf6 Bg2 e6 Nf3 d5 O-O Bd6 c4 c6', marks: ['c6', 'd5', 'e6', 'f5', 'e5'] }],
        opening: 'dutch-defense', themes: ['middlegame'], rating: [1200, 2100], finds: 4, task: 'A Dutch Defence position. Find the best move.',
        recap: 'Every pawn structure has holes. Find the squares the pawns can no longer guard and put a piece there.', practiceThemes: ['middlegame'],
      }),
      L('u27-l05', "King's Indian Pawn Chains", {
        summary: 'Attack the base of the chain.', minutes: 8,
        intro: [{ say: 'After pawn to d five, the centre is locked. Both sides attack where their pawn chain points: White on the queenside with c five, Black on the kingside with f five and a pawn storm. It is a race.', line: 'd4 Nf6 c4 g6 Nc3 Bg7 e4 d6 Nf3 O-O Be2 e5 O-O Nc6 d5 Ne7', arrows: [['c4', 'c5'], ['f7', 'f5', 'b']] }],
        opening: 'kings-indian-defense', themes: ['middlegame'], rating: [1300, 2200], finds: 4, task: "A King's Indian position. Find the best move.",
        recap: 'With a locked centre, attack on the side where your pawn chain points, and strike at the base of the enemy chain.', practiceThemes: ['middlegame'],
      }),
      L('u27-l06', 'The Hedgehog', {
        summary: 'Coiled up, waiting to strike.', minutes: 7,
        intro: [{ say: 'In the Hedgehog, Black keeps pawns on a six, b six, d six and e six. It looks passive, but the pawns control many squares, and the breaks b five and d five can explode at the right moment.', line: 'c4 c5 Nf3 Nf6 g3 b6 Bg2 Bb7 O-O e6 Nc3 Be7 d4 cxd4 Qxd4 d6 Rd1 a6 b3 Nbd7', marks: ['a6', 'b6', 'd6', 'e6'] }],
        opening: 'english-opening', themes: ['middlegame'], rating: [1200, 2100], finds: 4, task: 'An English Opening position. Find the best move.',
        recap: 'Flexible structures wait for the right pawn break. Prepare it, then strike.', practiceThemes: ['middlegame'],
      }),
    ],
  },
  {
    id: 'u28', title: 'Bishops and Knights', level: 'advanced', order: 28,
    description: 'The bishop pair, good and bad bishops, knight outposts and choosing the right pieces to exchange.',
    lessons: [
      L('u28-l01', 'The Bishop Pair', {
        summary: 'Two bishops in open positions.', minutes: 7,
        intro: [{ say: 'After White takes on c six, Black has a damaged pawn structure but the two bishops. In open positions, two bishops cover both colours and are often worth half a pawn.', line: 'e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6', marks: ['c8', 'f8'] }, 'The side with the bishops opens the position; the side with the knights keeps it closed and looks for outposts.'],
        themes: ['advantage'], rating: [1300, 2000], finds: 4, task: 'Find the best move.', recap: 'Bishop pair: open the position.', practiceThemes: ['advantage'],
      }),
      L('u28-l02', 'Good and Bad Bishops', {
        summary: 'Pawns decide which bishop is good.', minutes: 7,
        intro: [{ say: 'In the French Advance, Black\'s pawns sit on e six and d five, light squares. The bishop on c eight is hemmed in by its own pawns: a bad bishop. Black often tries to trade it or bring it out via d seven and b five.', line: 'e4 e6 d4 d5 e5 c5 c3 Nc6 Nf3', marks: ['c8'], arrows: [['c8', 'd7', 'b'], ['d7', 'b5', 'b']] }],
        themes: ['middlegame'], opening: 'french-defense', rating: [1200, 2000], finds: 4, task: 'A French Defence position. Find the best move.', recap: 'A bishop blocked by its own pawns is bad. Trade it, activate it, or move the pawns.', practiceThemes: ['middlegame'],
      }),
      L('u28-l03', 'Knight Outposts', {
        summary: 'Squares no pawn can attack.', minutes: 7,
        intro: [{ say: 'In this Najdorf structure, the d five square can no longer be attacked by a black pawn. A white knight landing there would be very strong; Black must fight for it with every piece.', line: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be2 e5 Nb3 Be7 O-O O-O', marks: ['d5'], arrows: [['c3', 'd5']] }],
        themes: ['middlegame'], opening: 'sicilian-defense', rating: [1400, 2100], finds: 4, task: 'Find the best move.', recap: 'Outposts are squares in enemy territory that enemy pawns cannot attack. Knights love them.', practiceThemes: ['middlegame'],
      }),
      L('u28-l04', 'Exchanging the Right Pieces', {
        summary: 'Trade your bad pieces, keep your good ones.', minutes: 7,
        intro: ['Before every exchange, ask which piece is better: yours or theirs. Trade your worst piece for their best, keep the piece that fits the pawn structure, and when ahead, trade into a simpler win.'],
        themes: ['advantage'], rating: [1500, 2200], finds: 4, task: 'Find the best move.', recap: 'Exchanges change the position more than any other move. Choose them carefully.', practiceThemes: ['advantage'],
      }),
    ],
  },
  {
    id: 'u29', title: 'Attacking the King', level: 'expert', order: 29,
    description: 'Opposite-side castling and pawn storms, opening lines, sacrifices against the castled king, and the king stuck in the centre.',
    lessons: [
      L('u29-l01', 'Opposite-Side Castling', {
        summary: 'Pawn storms and the race.', minutes: 8,
        intro: [{ say: 'In the Yugoslav Attack against the Dragon, White castles queenside and storms with h four and h five; Black attacks on the queenside along the c-file. Speed is everything, and material matters less than tempo.', line: 'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6 Be3 Bg7 f3 O-O Qd2 Nc6 Bc4 Bd7 O-O-O', arrows: [['h2', 'h4'], ['h4', 'h5'], ['a8', 'c8', 'b']] }],
        themes: ['kingsideAttack'], rating: [1300, 2000], finds: 5, task: 'Find the attacking move.', recap: 'Opposite castling: push the pawns toward the enemy king and open files fast.',
      }),
      L('u29-l02', 'Attacking on the Queenside', {
        summary: 'Kings castled long are targets too.', minutes: 7,
        intro: ['When the king castles queenside, the a, b and c files become attacking lanes. Pawn storms, rook lifts and sacrifices on b two or b seven open the king.'],
        themes: ['queensideAttack'], rating: [1300, 2100], finds: 5, task: 'Find the attacking move.', recap: 'The same attacking principles apply on both wings.',
      }),
      L('u29-l03', 'The Exposed King', {
        summary: 'When the king has lost its shelter.', minutes: 7,
        intro: ['A king that has lost its pawn cover can be hunted by queen and rooks. Bring every piece, keep giving checks or making threats, and do not let the defender regroup.'],
        themes: ['exposedKing'], rating: [1500, 2200], finds: 5, task: 'Hunt the king.', recap: 'Against an exposed king, every tempo counts. Checks, threats, more pieces.',
      }),
      L('u29-l04', 'Attacking Sacrifices', {
        summary: 'Break the shelter with material.', minutes: 8,
        intro: ['Sacrifices on h seven, g seven, f seven and e six destroy the king\'s shelter. Before sacrificing, count your attackers against the defenders and check that the follow-up is forcing.'],
        themes: ['kingsideAttack', 'sacrifice'], rating: [1700, 2400], finds: 5, task: 'Find the breakthrough.', recap: 'Attack with more pieces than the defender has. Then sacrifice.', practiceThemes: ['kingsideAttack', 'sacrifice'],
      }),
    ],
  },
  {
    id: 'u30', title: 'Planning and Imbalances', level: 'expert', order: 30,
    description: 'Evaluating a position, weak squares, space, prophylaxis and making a plan from the imbalances.',
    lessons: [
      L('u30-l01', 'Evaluating a Position', {
        summary: 'Material, king safety, activity, structure.', minutes: 7,
        intro: ['To make a plan, first evaluate. Compare material, king safety, piece activity, pawn structure and space. The differences between the two sides are called imbalances, and your plan should exploit yours.', 'If you cannot find a plan, improve your worst piece. That is always a good plan.'],
        themes: ['advantage'], rating: [1600, 2300], finds: 4, task: 'Find the move that fits the position.', recap: 'Evaluate, list the imbalances, then pick a plan that uses them.',
      }),
      L('u30-l02', 'Quiet Strong Moves', {
        summary: 'Improve, restrict, prepare.', minutes: 7,
        intro: ['Many of the best moves are not tactics but quiet improvements: a knight heading to an outpost, a rook to an open file, a pawn move that takes squares from enemy pieces.'],
        themes: ['quietMove'], rating: [1600, 2400], finds: 5, task: 'Find the strong quiet move.', recap: 'When nothing forcing works, improve your pieces and restrict your opponent\'s.',
      }),
      L('u30-l03', 'Prophylaxis', {
        summary: 'Stop the opponent\'s plan first.', minutes: 7,
        intro: ['Prophylaxis means asking what your opponent wants and preventing it before it happens. Petrosian and Karpov were masters of it: their opponents often ran out of good ideas.'],
        themes: ['defensiveMove'], rating: [1600, 2400], finds: 5, task: 'What does your opponent want? Stop it.', recap: 'Ask "what is my opponent\'s threat or plan?" every move, even when nothing is attacked.',
      }),
      L('u30-l04', 'Holding the Balance', {
        summary: 'Find the move that keeps equality.', minutes: 7,
        intro: ['In equal positions, the goal is often not to win immediately but to avoid weaknesses and keep chances. These positions require finding the only move that keeps the balance.'],
        themes: ['equality'], rating: [1600, 2400], finds: 5, task: 'Find the move that keeps the balance.', recap: 'Not every position can be won. Keeping the balance is a skill too.',
      }),
    ],
  },
  {
    id: 'u31', title: 'Converting and Defending', level: 'master', order: 31,
    description: 'Turn advantages into wins, simplify cleanly, defend worse positions and make practical decisions.',
    lessons: [
      L('u31-l01', 'Converting a Winning Position', {
        summary: 'Win cleanly.', minutes: 7,
        intro: ['In a winning position, look for the clearest route, not the prettiest. Eliminate counterplay, trade attackers, and calculate forcing lines to the end.'],
        themes: ['crushing'], rating: [1800, 2500], finds: 5, task: 'Find the cleanest win.', recap: 'Clear and safe beats brilliant and risky.',
      }),
      L('u31-l02', 'Using an Advantage', {
        summary: 'Turn a small edge into a big one.', minutes: 7,
        intro: ['A small advantage grows through accurate moves: improving pieces, creating weaknesses and exchanging the defender\'s best pieces.'],
        themes: ['advantage'], rating: [1800, 2500], finds: 5, task: 'Find the best move.', recap: 'Advantages are converted one improvement at a time.',
      }),
      L('u31-l03', 'Stubborn Defence', {
        summary: 'Make it hard for your opponent.', minutes: 7,
        intro: ['When you are worse, set problems: create threats, keep pieces active, and look for the move that requires your opponent to find something difficult.'],
        themes: ['defensiveMove'], rating: [1800, 2500], finds: 5, task: 'Find the toughest defence.', recap: 'Defend actively and set problems. Many games are saved this way.',
      }),
      L('u31-l04', 'Master Tactics', {
        summary: 'Positions from master games.', minutes: 9,
        intro: ['These puzzles come from games between masters. Use every tool you have learned.'],
        themes: ['master'], rating: [1900, 2700], finds: 6, task: 'Find the best move.', recap: 'Masters lose to the same tactics you have studied, just more deeply hidden.',
      }),
      L('u31-l05', 'Super-Grandmaster Positions', {
        summary: 'From the games of the world\'s best.', minutes: 10,
        intro: ['These positions arose in games between elite grandmasters. Take your time.'],
        themes: ['superGM'], rating: [1800, 2800], finds: 5, task: 'Find the best move.', recap: 'Studying the best players\' games is the fastest way to raise your level.', practiceThemes: ['superGM', 'masterVsMaster'],
      }),
    ],
  },
  {
    id: 'u32', title: 'Learning from the Classics', level: 'master', order: 32,
    description: 'Narrated walkthroughs of the most famous games ever played.',
    lessons: [
      L('u32-l01', 'The Immortal Game, 1851', {
        summary: 'Anderssen sacrifices almost everything.', minutes: 10, example: false,
        intro: ['In London in eighteen fifty-one, Adolf Anderssen sacrificed a bishop, both rooks and his queen to checkmate Lionel Kieseritzky with his three remaining minor pieces. It became known as the Immortal Game.'],
        demos: [classic('immortal-game', 'Watch the romantic era at its most daring.', { '2w': 'The King\'s Gambit: White offers a pawn for quick development.', '3b': 'Black checks with the queen, and White\'s king must move.', '4b': 'Black offers a pawn to pull the bishop away.', '11w': 'Anderssen leaves the bishop on b five hanging and plays for the attack.', '18w': 'Bishop to d six! Anderssen offers both rooks.', '22w': 'The queen sacrifice!' })],
        themes: ['sacrifice'], rating: [1200, 1900], finds: 3, task: 'Find the sacrifice.', recap: 'Development and initiative can be worth more than material, when the attack is forcing.', practiceThemes: ['sacrifice'],
      }),
      L('u32-l02', 'The Evergreen Game, 1852', {
        summary: 'Anderssen again, with a stunning finish.', minutes: 10, example: false,
        intro: ['A year later Anderssen produced another masterpiece against Jean Dufresne, ending with a queen sacrifice and a mate by bishops.'],
        demos: [classic('evergreen-game', 'Watch the attack build through the centre.', { '4w': 'The Evans Gambit: a pawn for rapid development.', '19w': 'The rook takes on e seven with check, the start of the finish.', '21w': 'The queen sacrifice opens the way for the bishops.' })],
        themes: ['sacrifice', 'kingsideAttack'], all: false, rating: [1300, 2000], finds: 3, task: 'Find the attacking move.', recap: 'Open lines toward an uncastled king and every piece becomes an attacker.', practiceThemes: ['sacrifice'],
      }),
      L('u32-l03', 'The Opera Game, 1858', {
        summary: 'Morphy in Paris.', minutes: 8, example: false,
        intro: ['Paul Morphy played this game during an opera performance in Paris against the Duke of Brunswick and Count Isouard. It remains the clearest demonstration of development and open lines.'],
        demos: [classic('opera-game', 'Every move develops or opens a line.', { '3b': 'The pin on the knight.', '11w': 'A sacrifice to keep the black king in the centre.', '14w': 'Another sacrifice to clear the d-file.', '17w': 'The queen sacrifice!' })],
        themes: ['opening'], rating: [1000, 1600], finds: 3, task: 'Find the best move.', recap: 'Develop with tempo, castle, open lines, and attack the king left in the centre.',
      }),
      L('u32-l04', 'The Game of the Century, 1956', {
        summary: 'Thirteen-year-old Bobby Fischer\'s queen sacrifice.', minutes: 12, example: false,
        intro: ['At thirteen, Bobby Fischer beat Donald Byrne with a queen sacrifice so deep that it was called the Game of the Century.'],
        demos: [classic('game-of-the-century', 'Watch for move seventeen.', { '11b': 'Fischer offers the knight on a four, threatening to open lines.', '17b': 'The queen sacrifice! Black gets a whirlwind of minor pieces and rooks in return.', '18b': 'The windmill begins: the bishop collects material with discovered checks.' })],
        themes: ['discoveredCheck'], rating: [1300, 2000], finds: 3, task: 'Find the discovered check.', recap: 'Fischer saw that his minor pieces and rook would overwhelm White\'s queen. Calculation plus coordination.', practiceThemes: ['discoveredAttack', 'sacrifice'],
      }),
      L('u32-l05', "Rubinstein's Immortal, 1907", {
        summary: 'A cascade of sacrifices.', minutes: 10, example: false,
        intro: ['Akiba Rubinstein against Georg Rotlewi in Lodz. Rubinstein sacrificed his queen and both rooks were offered in a finish that is still studied today.'],
        demos: [classic('rubinsteins-immortal', 'Watch the bishops on the long diagonals.', { '22b': 'Rubinstein leaves his queen hanging and captures on c three.', '23b': 'Rook to d two! Another offer, and nothing can be taken safely.' })],
        themes: ['sacrifice', 'kingsideAttack'], all: false, rating: [1500, 2200], finds: 3, task: 'Find the attacking blow.', recap: 'Two bishops aimed at the king can justify enormous sacrifices.', practiceThemes: ['sacrifice'],
      }),
      L('u32-l06', "Kasparov's Immortal, 1999", {
        summary: 'Kasparov against Topalov at Wijk aan Zee.', minutes: 12, example: false,
        intro: ['Garry Kasparov played a rook sacrifice on d four and chased the black king across the whole board. It is considered one of the greatest games ever played.'],
        demos: [classic('kasparovs-immortal', 'Watch for move twenty-four.', { '24w': 'The rook sacrifice on d four! It drags the black king into the open.', '25w': 'The king hunt begins.' })],
        themes: ['exposedKing'], rating: [1700, 2400], finds: 3, task: 'Hunt the king.', recap: 'Kasparov calculated that the black king would never find shelter. Deep calculation creates immortal games.', practiceThemes: ['exposedKing'],
      }),
      L('u32-l07', 'Karpov against Kasparov, 1985', {
        summary: 'The octopus knight.', minutes: 12, example: false,
        intro: ['In game sixteen of their first full World Championship match, Kasparov planted a knight on d three that paralysed White\'s whole position. It shows how one dominant piece can decide a game.'],
        demos: [classic('karpov-kasparov-1985-g16', 'Watch the black knight settle on d three.', { '16b': 'The knight heads for the dream square d three.' })],
        themes: ['middlegame'], rating: [1800, 2500], finds: 3, task: 'Find the best move.', recap: 'A piece on a dominant outpost can be worth more than material.', practiceThemes: ['middlegame'],
      }),
    ],
  },
];
