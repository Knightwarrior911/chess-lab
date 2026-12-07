// Units u18–u24: endgames.
const L = (id, title, o) => ({ id, title, ...o });

export const units = [
  {
    id: 'u18', title: 'King and Pawn Endings: Advanced', level: 'intermediate', order: 18,
    description: 'Distant opposition, triangulation, outflanking, breakthroughs, outside and protected passed pawns, and pawn races.',
    lessons: [
      L('u18-l01', 'Distant Opposition and Outflanking', {
        summary: 'Win the opposition from far away, then go around.', minutes: 8,
        intro: [
          { say: 'You already know the opposition: kings facing each other with one square between them, and the side not to move gains ground. Distant opposition is the same idea with three or five squares between the kings on the same file.', fen: '4k3/8/8/8/8/8/8/4K3 w - - 0 1', marks: ['e1', 'e8'] },
          'When the defending king blocks the way, the attacking king can outflank it: step to the side while keeping the opposition, forcing the defender to give way.',
        ],
        themes: ['pawnEndgame'], rating: [1000, 1600], finds: 5, task: 'Find the move that wins the king and pawn ending.', recap: 'Opposition decides king and pawn endings. Count carefully: the right king move often wins, every other one draws.',
      }),
      L('u18-l02', 'Triangulation', {
        summary: 'Lose a move to hand over the opposition.', minutes: 8,
        intro: ['Triangulation is a king manoeuvre over three squares that returns to the same position with the opponent to move. When the defending king has fewer squares available, it cannot copy the manoeuvre, and it falls into zugzwang.'],
        themes: ['zugzwang'], rating: [1200, 1900], finds: 5, task: 'Put your opponent in zugzwang.', recap: 'If the position would be won with the other side to move, look for a way to lose a tempo: triangulation or a spare pawn move.', practiceThemes: ['zugzwang', 'pawnEndgame'],
      }),
      L('u18-l03', 'Breakthroughs', {
        summary: 'Sacrifice pawns to create an unstoppable passer.', minutes: 8,
        intro: [{ say: 'Three pawns against three on the fifth rank. White plays pawn to b six! If Black takes with the a-pawn, c six follows; if the c-pawn takes, a six follows. One white pawn always gets through.', fen: '8/ppp5/8/PPP5/8/8/8/k5K1 w - - 0 1', arrows: [['b5', 'b6']] }],
        themes: ['advancedPawn', 'pawnEndgame'], rating: [1100, 1800], finds: 5, task: 'Find the breakthrough.', recap: 'Advanced pawns facing each other hide breakthrough sacrifices. Count who promotes first.', practiceThemes: ['advancedPawn'],
      }),
      L('u18-l04', 'Outside and Protected Passed Pawns', {
        summary: 'The decoy pawn and the unstoppable pawn.', minutes: 7,
        intro: ['An outside passed pawn is far from the other pawns. The enemy king must go and stop it, and meanwhile your king eats the pawns on the other side.', 'A protected passed pawn is defended by another pawn. The enemy king can never take it, so it ties the defender down forever.'],
        themes: ['pawnEndgame'], rating: [1200, 1900], finds: 5, task: 'Find the winning plan.', recap: 'Passed pawns far from the action, or protected by a pawn, usually decide pawn endings.',
      }),
      L('u18-l05', 'Pawn Races', {
        summary: 'Who queens first, and who queens with check?', minutes: 7,
        intro: ['In a pawn race, count the moves each pawn needs to promote. If both queen, check whether the first new queen can capture the other one, or give check and win it.'],
        themes: ['promotion'], rating: [900, 1600], finds: 5, task: 'Win the race.', recap: 'Count tempi exactly, and look for a queen check or skewer after both sides promote.', practiceThemes: ['promotion', 'advancedPawn'],
      }),
      L('u18-l06', 'Pawn Endings: Harder Cases', {
        summary: 'Mixed pawn endgame calculation.', minutes: 8,
        intro: ['Pawn endings are pure calculation: there are no pieces to hide mistakes. Combine opposition, breakthroughs and counting to find the winning path.'],
        themes: ['pawnEndgame'], rating: [1700, 2300], finds: 5, task: 'Find the winning move.', recap: 'In pawn endings, calculate concretely. General rules help, but counting decides.',
      }),
    ],
  },
  {
    id: 'u19', title: 'Rook Endgames I', level: 'intermediate', order: 19,
    description: 'The two most important rook endgame positions, Lucena and Philidor, plus cutting off the king, rooks behind passed pawns and the Vancura.',
    lessons: [
      L('u19-l01', 'The Lucena Position: Building a Bridge', {
        summary: 'The winning method with rook and pawn against rook.', minutes: 9, example: false,
        intro: [
          { say: 'This is the Lucena position. White\'s king stands in front of its pawn on the seventh rank, and the black king is cut off by one file. White wins by building a bridge.', fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', marks: ['b8', 'b7'] },
          { say: 'First, check the black king away: rook to d one check. Then bring the rook to the fourth rank. When the king comes out and the checks begin, the rook blocks them on the fourth rank: that is the bridge.', fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', arrows: [['c1', 'd1']] },
        ],
        plays: [{ fen: '1K1k4/1P6/8/8/8/8/r7/2R5 w - - 0 1', say: 'Now win it yourself against the engine. Check the king away, put the rook on the fourth rank, and build the bridge, then promote.', goal: 'promote', maxMoves: 40, engine: { depth: 12 } }],
        themes: ['rookEndgame'], rating: [1000, 1700], finds: 4, task: 'Find the best move in this rook ending.', recap: 'Lucena: cut the king off, rook to the fourth rank, walk the king out, and block the checks with the rook.',
      }),
      L('u19-l02', 'The Philidor Defence', {
        summary: 'How to draw rook and pawn against rook.', minutes: 9, example: false,
        intro: [
          { say: 'This is the Philidor position. Black\'s king stands on the pawn\'s queening square. Black\'s rook stays on the sixth rank, so the white king cannot advance.', fen: '4k3/1R6/r7/3KP3/8/8/8/8 b - - 0 1', marks: ['a6', 'b6', 'c6', 'd6', 'e6', 'f6', 'g6', 'h6'] },
          { say: 'The moment the pawn advances to the sixth rank, the king loses its shelter. Then the black rook drops to the first rank and checks from behind forever.', fen: '4k3/1R6/r7/3KP3/8/8/8/8 b - - 0 1' },
        ],
        plays: [{ fen: '4k3/1R6/r7/3KP3/8/8/8/8 b - - 0 1', say: 'You have Black. Hold the draw: rook on the sixth rank until the pawn advances, then check from behind.', goal: 'draw', maxMoves: 30, engine: { depth: 12 } }],
        themes: ['rookEndgame', 'defensiveMove'], rating: [1100, 1900], finds: 4, task: 'Find the defensive move.', recap: 'Philidor: rook on the third rank from your side until the pawn advances, then checks from behind.', practiceThemes: ['rookEndgame'],
      }),
      L('u19-l03', 'Cutting Off the King', {
        summary: 'Keep the defending king far from the pawn.', minutes: 7,
        intro: ['In rook endings, the most important asset is often the position of the kings. Use your rook to cut the enemy king off along a rank or file, away from your passed pawn.'],
        themes: ['rookEndgame'], rating: [1100, 1700], finds: 5, task: 'Find the best rook move.', recap: 'A king cut off by two or more files usually cannot stop a passed pawn.',
      }),
      L('u19-l04', 'Rooks Behind Passed Pawns', {
        summary: "Tarrasch's rule.", minutes: 7,
        intro: ['Siegbert Tarrasch said rooks belong behind passed pawns, whether yours or your opponent\'s. Behind your own pawn, the rook supports it more and more as it advances. Behind the enemy pawn, the rook gains activity as the pawn moves forward.'],
        themes: ['rookEndgame', 'advancedPawn'], rating: [1100, 1900], finds: 5, task: 'Find the strongest move.', recap: 'Rooks behind passed pawns: the most useful rule in rook endgames.', practiceThemes: ['rookEndgame'],
      }),
      L('u19-l05', 'The Vancura Defence', {
        summary: 'Drawing against a rook pawn by attacking it from the side.', minutes: 8,
        intro: ['Against a rook pawn on the sixth rank supported by the rook in front of it, the defender places the rook on the sixth rank, attacking the pawn sideways. The attacking rook is tied to the pawn and the king cannot approach without allowing checks.'],
        themes: ['rookEndgame'], rating: [1500, 2200], finds: 5, task: 'Find the best move.', recap: 'Against rook pawns, sideways defence is the key. The defending king stays near the corner, the rook harasses from the side.',
      }),
    ],
  },
  {
    id: 'u20', title: 'Rook Endgames II', level: 'advanced', order: 20,
    description: 'Practical rook endings: activity, rook against pawns, rook against minor piece and four against three on one wing.',
    lessons: [
      L('u20-l01', 'The Active Rook', {
        summary: 'Activity is worth a pawn.', minutes: 7,
        intro: ['A passive rook defending a pawn is a poor piece. An active rook attacking enemy pawns or cutting the king off is often worth more than the pawn it gives up.'],
        themes: ['rookEndgame'], rating: [1400, 2000], finds: 5, task: 'Activate your rook.', recap: 'In rook endings, prefer activity to passive defence.',
      }),
      L('u20-l02', 'Rook Against Pawns', {
        summary: 'When pawns beat the rook.', minutes: 7,
        intro: ['A rook usually beats a pawn, but advanced pawns supported by their king can draw or even win. The defender must bring the king in front of the pawns; the attacker must cut the king off.'],
        themes: ['rookEndgame', 'promotion'], rating: [1200, 2000], finds: 5, task: 'Find the best move.', recap: 'Count: how many moves to queen, and how many for the king to help.', practiceThemes: ['rookEndgame', 'advancedPawn'],
      }),
      L('u20-l03', 'Rook Endgame Technique', {
        summary: 'Converting an extra pawn.', minutes: 8,
        intro: ['With an extra pawn in a rook ending, keep your rook active, create a passed pawn, and bring your king forward. Avoid trading into positions where the defender\'s king reaches the queening square.'],
        themes: ['rookEndgame', 'crushing'], rating: [1300, 2100], finds: 5, task: 'Find the winning continuation.', recap: 'All rook endings are drawn, Tartakower joked, because technique is hard. Follow the plan: activity, king, passed pawn.', practiceThemes: ['rookEndgame'],
      }),
      L('u20-l04', 'Rook Endgames: Calculation', {
        summary: 'Hard rook endings.', minutes: 8,
        intro: ['These rook endings require precise calculation. Look for checks, rook lifts behind pawns, and skewers along the ranks.'],
        themes: ['rookEndgame'], rating: [1900, 2500], finds: 5, task: 'Find the only winning or saving move.', recap: 'Skewers along ranks and files are common tricks in rook endings.',
      }),
      L('u20-l05', 'Queen and Rook Endings', {
        summary: 'Heavy pieces and exposed kings.', minutes: 7,
        intro: ['With queens and rooks on the board, king safety decides. Look for checks that pick up loose pieces and for mating nets against exposed kings.'],
        themes: ['queenRookEndgame'], rating: [1200, 2000], finds: 5, task: 'Find the best move.', recap: 'With heavy pieces, every check matters.',
      }),
    ],
  },
  {
    id: 'u21', title: 'Minor Piece Endgames', level: 'advanced', order: 21,
    description: 'Bishop against knight, good and bad bishops, the wrong-coloured bishop, opposite- and same-coloured bishops, and knights against pawns.',
    lessons: [
      L('u21-l01', 'Bishop Endgames', {
        summary: 'Good bishops, bad bishops.', minutes: 7,
        intro: ['A bishop is good when your pawns stand on the opposite colour, leaving its diagonals open. Place your pawns on squares your bishop does not control, and attack enemy pawns fixed on your bishop\'s colour.'],
        themes: ['bishopEndgame'], rating: [1100, 1900], finds: 5, task: 'Find the best move.', recap: 'Pawns on the opposite colour to your bishop make it strong.',
      }),
      L('u21-l02', 'The Wrong-Coloured Bishop', {
        summary: 'Why bishop and rook pawn often only draw.', minutes: 6, example: false,
        intro: [{ say: 'White is a bishop and a pawn up, yet it is a draw. The pawn is a rook pawn and the bishop is light-squared, but the queening square h eight is dark. The black king sits in the corner and can never be driven out.', fen: '7k/8/7P/6K1/8/8/8/5B2 w - - 0 1', marks: ['h8'] }],
        themes: ['bishopEndgame'], rating: [1300, 2000], finds: 4, task: 'Find the best move.', recap: 'Bishop and rook pawn: if the bishop cannot control the queening square and the defending king reaches it, it is a draw.',
      }),
      L('u21-l03', 'Opposite-Coloured Bishops', {
        summary: 'Drawish endgames, sharp middlegames.', minutes: 7,
        intro: ['With bishops of opposite colours, the defender can often blockade pawns on squares the attacking bishop cannot touch. Even two extra pawns may not win. The attacker needs passed pawns far apart.'],
        themes: ['bishopEndgame'], rating: [1500, 2200], finds: 4, task: 'Find the best move.', recap: 'Opposite bishops: the defender blockades on its own bishop\'s colour; the attacker needs widely separated passers.',
      }),
      L('u21-l04', 'Knight Endgames', {
        summary: 'Knight endings are like pawn endings.', minutes: 7,
        intro: ['Knight endings behave like pawn endings: an extra pawn is usually enough, and outside passed pawns are very strong because knights struggle against pawns far away.'],
        themes: ['knightEndgame'], rating: [1100, 1900], finds: 5, task: 'Find the best move.', recap: 'Knights are short-range pieces. Passed pawns on the far side of the board trouble them.',
      }),
      L('u21-l05', 'Knight Against Pawns', {
        summary: 'Stopping pawns with a knight.', minutes: 7,
        intro: ['A knight stops a pawn best from in front of it. Rook pawns on the seventh rank are hardest for a knight. Remember that a knight checks by jumping, so it often wins tempi with forks.'],
        themes: ['knightEndgame', 'advancedPawn'], rating: [1200, 2000], finds: 4, task: 'Find the best move.', recap: 'Get the knight in front of the pawn, and watch out for knight forks on the queening square.', practiceThemes: ['knightEndgame'],
      }),
    ],
  },
  {
    id: 'u22', title: 'Queen Endgames', level: 'advanced', order: 22,
    description: 'Queen against pawn on the seventh, queen against rook, queen and pawn technique, and perpetual check.',
    lessons: [
      L('u22-l01', 'Queen Against a Pawn on the Seventh', {
        summary: 'Stair-step checks and the king approach.', minutes: 8, example: false,
        intro: [{ say: 'A queen beats a centre or knight pawn on the seventh rank: check the king until it must stand in front of its pawn, then bring your own king one step closer. Repeat. With a bishop or rook pawn, stalemate tricks often save the defender.', fen: '8/8/8/8/8/8/3kp3/K6Q w - - 0 1', marks: ['e1'] }],
        plays: [{ fen: '8/8/8/8/8/8/3kp3/K6Q w - - 0 1', say: 'Win it: force the king in front of the pawn with checks, then bring your king closer each time.', goal: 'win', maxMoves: 40, engine: { depth: 12 } }],
        themes: ['queenEndgame'], rating: [1000, 1800], finds: 4, task: 'Find the best move.', recap: 'Queen against pawn: checks to force the king in front, then the king approaches. Beware stalemate with bishop and rook pawns.',
      }),
      L('u22-l02', 'Queen Endgames: Technique', {
        summary: 'Centralise the queen, shelter the king.', minutes: 7,
        intro: ['In queen endings, centralise your queen and keep your king sheltered from perpetual checks. Passed pawns are the main winning weapon, especially when they advance with the queen behind them.'],
        themes: ['queenEndgame'], rating: [1300, 2100], finds: 5, task: 'Find the best move.', recap: 'Queen endings: a centralised queen, a safe king and a fast passed pawn.',
      }),
      L('u22-l03', 'Perpetual Check', {
        summary: 'Save the game with endless checks.', minutes: 7,
        intro: ['When you are losing but the enemy king is exposed, a queen can often give check forever. That is a draw by repetition, and it saves many lost games.'],
        themes: ['queenEndgame', 'equality'], all: false, rating: [1300, 2100], finds: 5, task: 'Find the best move.', recap: 'If you cannot win, see whether you can check forever.', practiceThemes: ['queenEndgame'],
      }),
    ],
  },
  {
    id: 'u23', title: 'Theoretical Checkmates', level: 'expert', order: 23,
    description: 'Bishop and knight mate, why two knights cannot force mate, and rook against minor piece.',
    lessons: [
      L('u23-l01', 'Bishop and Knight Mate', {
        summary: 'The hardest basic mate.', minutes: 12, example: false, practice: false,
        intro: [
          { say: 'King, bishop and knight can force mate, but only in a corner the bishop controls. With a light-squared bishop, the mate happens on a eight or h one.', fen: '7k/8/8/8/8/8/8/4KBN1 w - - 0 1', marks: ['a8', 'h1'] },
          'First drive the king to the edge with all three pieces. If it runs to the wrong corner, use the W manoeuvre: the knight hops in a W shape while the bishop and king keep the enemy king on the edge, sliding it toward the right corner.',
        ],
        plays: [{ fen: '7k/8/8/8/8/8/8/4KBN1 w - - 0 1', say: 'Your turn. Mate the king in a light corner within fifty moves.', goal: 'mate', maxMoves: 50, engine: { depth: 10 } }],
        themes: ['mate'], rating: [600, 1200], finds: 3, task: 'Checkmate.', recap: 'Bishop and knight mate: edge first, then the W manoeuvre toward the corner of the bishop\'s colour.',
      }),
      L('u23-l02', 'What Cannot Be Forced', {
        summary: 'Insufficient material and drawn endings.', minutes: 6, example: false, practice: false,
        intro: [
          { say: 'Two knights against a lone king cannot force checkmate. A mate exists only if the defender blunders into it.', fen: '7k/8/8/8/8/8/8/1N2K1N1 w - - 0 1' },
          { say: 'A rook against a bishop or a knight is usually a draw if the defending king stays near the right corner. With the bishop, the defending king hides in the corner the bishop does not control.', fen: '7k/8/6b1/8/8/8/8/R3K3 w - - 0 1' },
        ],
        quiz: [{ q: 'Which material can force checkmate against a lone king?', choices: ['Two knights', 'King and bishop', 'Bishop and knight', 'King and knight'], answer: 2, explain: 'Bishop and knight together can force mate. Two knights cannot force it, and a single minor piece cannot mate at all.', fen: '8/8/8/8/8/8/8/4K2k w - - 0 1' }],
        themes: ['mateIn2'], rating: [900, 1500], finds: 3, task: 'Checkmate in two.', recap: 'Know what wins and what draws. It tells you when to trade and when to keep pieces.',
      }),
    ],
  },
  {
    id: 'u24', title: 'Endgame Strategy', level: 'expert', order: 24,
    description: 'King activity, zugzwang, fortresses, the principle of two weaknesses and converting an extra pawn.',
    lessons: [
      L('u24-l01', 'King Activity', {
        summary: 'The king is a fighting piece.', minutes: 7,
        intro: ['In the endgame, the king is worth about as much as a minor piece. Centralise it, march it toward the enemy pawns, and use it to escort your passed pawn.'],
        themes: ['endgame'], rating: [1300, 2000], finds: 5, task: 'Find the best move.', recap: 'When the queens come off, bring your king to the centre.',
      }),
      L('u24-l02', 'Zugzwang', {
        summary: 'Every move makes things worse.', minutes: 7,
        intro: ['Zugzwang is a position where having to move is a disadvantage. In endgames it decides many games: take away all useful moves from your opponent and they must weaken their position.'],
        themes: ['zugzwang'], rating: [1500, 2300], finds: 5, task: 'Put your opponent in zugzwang.', recap: 'Ask: what would my opponent like to do if they could pass? Then take that away.',
      }),
      L('u24-l03', 'The Principle of Two Weaknesses', {
        summary: 'Stretch the defence until it breaks.', minutes: 7,
        intro: ['One weakness can usually be defended. Create a second weakness on the other side of the board, and the defender cannot cover both. Switching attacks between them wins.'],
        themes: ['endgame', 'advantage'], rating: [1500, 2200], finds: 5, task: 'Find the move that stretches the defence.', recap: 'Attack on both wings. The defender\'s pieces cannot be everywhere.', practiceThemes: ['endgame'],
      }),
      L('u24-l04', 'Converting an Extra Pawn', {
        summary: 'Do not hurry.', minutes: 7,
        intro: ['When you are a pawn up, improve every piece before you push. Trade pieces, not pawns, and when the moment is right, trade into a pawn ending you have calculated to be winning.'],
        themes: ['endgame', 'crushing'], rating: [1300, 2100], finds: 5, task: 'Find the most precise move.', recap: 'Patience converts more extra pawns than speed.', practiceThemes: ['endgame'],
      }),
      L('u24-l05', 'Defending Endgames', {
        summary: 'Fortresses and active defence.', minutes: 7,
        intro: ['When you are worse in the endgame, look for a fortress: a setup the opponent cannot break, or for active counterplay that forces a draw. Passive waiting rarely works.'],
        themes: ['endgame', 'defensiveMove'], rating: [1400, 2200], finds: 5, task: 'Find the best defensive move.', recap: 'Defenders should aim for fortresses, perpetual checks and activity.', practiceThemes: ['endgame'],
      }),
      L('u24-l06', 'Master-Level Endgames', {
        summary: 'Difficult endgame calculation.', minutes: 9,
        intro: ['These endgames come from strong players\' games. Use everything: king activity, zugzwang, passed pawns and calculation.'],
        themes: ['endgame'], rating: [2200, 2800], finds: 6, task: 'Find the best move.', recap: 'Master endgames are about precision. Calculate concretely, then trust the principles.',
      }),
    ],
  },
];
