// Units u11–u16: discovered attacks, defender tactics, advanced motifs, mating patterns, calculation.
const L = (id, title, o) => ({ id, title, ...o });

export const units = [
  {
    id: 'u11', title: 'Discovered Attacks and Double Check', level: 'intermediate', order: 11,
    description: 'Unleash a hidden piece by moving the one in front of it: discovered attacks, discovered checks, double checks and the windmill.',
    lessons: [
      L('u11-l01', 'The Discovered Attack', {
        summary: 'Move one piece to unmask another.', minutes: 7,
        intro: ['A discovered attack happens when you move a piece out of the way and reveal an attack by the piece behind it, usually a bishop, rook or queen.', 'The magic is that the piece you move can make its own threat at the same time. Now there are two attacks with one move.'],
        themes: ['discoveredAttack'], rating: [700, 1300], finds: 5, task: 'Find the discovered attack.',
        recap: 'Look for your long-range pieces hidden behind your own pieces. Moving the front piece with a threat creates two attacks at once.',
      }),
      L('u11-l02', 'Discovered Check', {
        summary: 'The deadliest discovery: uncover a check.', minutes: 7,
        intro: ['When the hidden piece gives check, your opponent must deal with the check, so the piece you moved can do almost anything: grab a queen, capture a rook, or land on a protected square.'],
        themes: ['discoveredCheck'], rating: [800, 1500], finds: 5, task: 'Use a discovered check to win material.',
        recap: 'With a discovered check available, the moving piece is free to capture anything on the board.',
      }),
      L('u11-l03', 'Double Check', {
        summary: 'Two checks at once: only the king can move.', minutes: 7,
        intro: ['A double check is a discovered check where the moving piece also gives check. Nothing can block two checks and nothing can capture two attackers, so the king must move.', 'Double checks are often the start of a mating attack because the king has so few choices.'],
        themes: ['doubleCheck'], rating: [800, 1500], finds: 5, task: 'Find the double check.',
        recap: 'When a double check is possible, look at where the king can go. Often it leads straight to mate.',
      }),
      L('u11-l04', 'The Windmill', {
        summary: 'Repeated discovered checks that sweep the board.', minutes: 8,
        intro: ['A windmill is a series of discovered checks: a rook or bishop gives check, steps away with a capture while revealing another check, and comes back to repeat. Each turn it wins material.', 'The most famous windmill was played by Carlos Torre against Emanuel Lasker in nineteen twenty-five, winning almost all of Black\'s pieces.'],
        themes: ['discoveredCheck'], rating: [1500, 2200], finds: 5, maxPlies: 9, task: 'Find the discovered check sequence.',
        recap: 'If a discovered check comes back again and again, keep collecting material on every turn.',
      }),
      L('u11-l05', 'Mixed Discoveries', {
        summary: 'Harder discovered attacks.', minutes: 8,
        intro: ['Now the discovered attacks are hidden deeper. Sometimes you must first force the enemy king or queen onto the line, then unleash the discovery.'],
        themes: ['discoveredAttack'], rating: [1400, 2000], finds: 6, task: 'Find the winning discovery.',
        recap: 'Lines matter. Whenever an enemy king or queen sits on the same line as one of your long-range pieces, look for a discovery.',
      }),
    ],
  },
  {
    id: 'u12', title: 'Removing the Defender', level: 'intermediate', order: 12,
    description: 'When a piece is defended, attack the defender: capture it, deflect it, decoy the enemy king or overload a piece with two jobs.',
    lessons: [
      L('u12-l01', 'Capture the Defender', {
        summary: 'Take the piece that holds everything together.', minutes: 7,
        intro: ['Sometimes the target is protected by just one piece. Capture that protector, even at a cost, and the target falls.'],
        themes: ['capturingDefender'], rating: [900, 1500], finds: 5, task: 'Remove the defender.',
        recap: 'Ask which enemy piece is doing the most defending work, then take it.',
      }),
      L('u12-l02', 'Deflection', {
        summary: 'Lure a defender away from its post.', minutes: 7,
        intro: ['Deflection forces a defending piece to leave its job, usually with a check or a capture it must answer. Once it moves, what it was guarding collapses.'],
        themes: ['deflection'], rating: [900, 1500], finds: 5, task: 'Deflect the defender.',
        recap: 'If a piece guards something important, give it a reason to move.',
      }),
      L('u12-l03', 'Attraction and Decoy', {
        summary: 'Drag a piece onto a fatal square.', minutes: 7,
        intro: ['Attraction, also called a decoy, is the opposite of deflection: you sacrifice to pull an enemy piece, very often the king, onto a square where it can be forked, mated or skewered.'],
        themes: ['attraction'], rating: [1000, 1600], finds: 5, task: 'Lure the enemy piece onto a bad square.',
        recap: 'Imagine the enemy king or queen on a different square. If a tactic would work there, find a sacrifice that drags it there.',
      }),
      L('u12-l04', 'Overloaded Pieces', {
        summary: 'One defender, two jobs.', minutes: 7,
        intro: ['A piece is overloaded when it defends two things at once. Attack one of them and the defender cannot cope: whatever it does, the other target falls.'],
        themes: ['deflection', 'capturingDefender'], all: false, rating: [1200, 1800], finds: 5, task: 'Find the overloaded defender and exploit it.',
        recap: 'List what each enemy piece defends. A piece with two duties is a weakness.',
      }),
      L('u12-l05', 'Defender Tactics Mixed', {
        summary: 'Harder deflections and decoys.', minutes: 8,
        intro: ['These positions combine the ideas: remove one defender, then deflect another, then win.'],
        themes: ['deflection'], rating: [1600, 2200], finds: 6, task: 'Find the winning combination.',
        recap: 'Combinations are just simple tactics chained together. Break them into steps.', practiceThemes: ['deflection', 'attraction', 'capturingDefender'],
      }),
    ],
  },
  {
    id: 'u13', title: 'Advanced Tactical Motifs', level: 'advanced', order: 13,
    description: 'Interference, clearance, X-rays, in-between moves, trapped pieces and quiet killer moves.',
    lessons: [
      L('u13-l01', 'Interference', {
        summary: 'Cut the line between a defender and what it guards.', minutes: 7,
        intro: ['Interference places a piece between an enemy defender and the square or piece it protects. Even if your piece can be captured, the line is broken.'],
        themes: ['interference'], rating: [1200, 1900], finds: 5, task: 'Break the defensive line.', recap: 'Look at the lines enemy pieces use to defend. Can you block one with tempo?',
      }),
      L('u13-l02', 'Clearance', {
        summary: 'Get your own piece out of the way.', minutes: 7,
        intro: ['Sometimes your own piece stands on the square or line another piece needs. A clearance sacrifice moves it away with tempo, opening the line for the decisive blow.'],
        themes: ['clearance'], rating: [1200, 1900], finds: 5, task: 'Clear the way.', recap: 'If a great square is occupied by your own piece, move it with a threat.',
      }),
      L('u13-l03', 'X-Ray Attacks', {
        summary: 'Attack through an enemy piece.', minutes: 7,
        intro: ['An X-ray is an attack or defence through another piece. For example, your rook defends a square through the enemy rook in front of it: when that rook captures, your rook recaptures.'],
        themes: ['xRayAttack'], rating: [1100, 1900], finds: 5, task: 'Find the X-ray tactic.', recap: 'Pieces on the same line influence each other, even through other pieces.',
      }),
      L('u13-l04', 'The In-Between Move', {
        summary: 'Zwischenzug: insert a stronger move before recapturing.', minutes: 7,
        intro: ['An in-between move, or zwischenzug, is a forcing move played instead of the expected recapture. A check or a bigger threat comes first, and the recapture can wait.'],
        themes: ['intermezzo'], rating: [1200, 1900], finds: 5, task: 'Is there something better than the obvious recapture?', recap: 'Never recapture automatically. Check for forcing moves first.',
      }),
      L('u13-l05', 'Trapping Pieces', {
        summary: 'Hunt down pieces that have no safe squares.', minutes: 7,
        intro: ['A piece without safe squares can be won by simply attacking it. Bishops that grab pawns on the edge and queens deep in enemy territory are frequent victims.'],
        themes: ['trappedPiece'], rating: [1100, 1800], finds: 5, task: 'Trap the piece.', recap: 'Count the escape squares of enemy pieces. Zero means it may be trapped.',
      }),
      L('u13-l06', 'Quiet Moves', {
        summary: 'The non-forcing move that cannot be stopped.', minutes: 8,
        intro: ['Not every winning move is a check or capture. A quiet move creates a threat so strong that the opponent cannot parry it, or prevents their only defence.'],
        themes: ['quietMove'], rating: [1400, 2100], finds: 5, task: 'Find the quiet winning move.', recap: 'If forcing moves do not work, look for a calm move that creates two threats or takes away the key defence.',
      }),
      L('u13-l07', 'Sacrifices', {
        summary: 'Give material to get more.', minutes: 8,
        intro: ['A sacrifice gives up material for something bigger: mate, more material back, or a winning attack. Calculate the forcing line to the end before you sacrifice.'],
        themes: ['sacrifice'], rating: [1300, 2000], finds: 6, task: 'Find the winning sacrifice.', recap: 'Sacrifices work when the follow-up is forcing. Checks and threats make them sound.',
      }),
    ],
  },
  {
    id: 'u14', title: 'Mating Patterns I', level: 'intermediate', order: 14,
    description: 'The classic checkmate pictures every player must recognise: back rank, smothered, Anastasia, Arabian, Boden, double bishop, hook, dovetail and more.',
    lessons: [
      L('u14-l01', 'Back-Rank Mate', {
        summary: 'A rook or queen mates a king trapped behind its pawns.', minutes: 6,
        intro: [{ say: 'The king is boxed in by its own pawns. A rook or queen on the back rank gives mate.', fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', arrows: [['a1', 'a8', 'r']] }],
        themes: ['backRankMate'], rating: [800, 1500], finds: 5, task: 'Find the back-rank mate.', recap: 'Kings without an escape square are vulnerable along the back rank.',
      }),
      L('u14-l02', 'Smothered Mate', {
        summary: 'A knight mates a king surrounded by its own pieces.', minutes: 7,
        intro: [{ say: 'In a smothered mate the king is surrounded by its own pieces, and a knight delivers checkmate. Often the queen is sacrificed first to force a rook onto the last free square.', fen: '6rk/6pp/7N/8/8/8/8/6K1 w - - 0 1', marks: ['h8', 'g8', 'g7', 'h7'], arrows: [['h6', 'f7']] }],
        themes: ['smotheredMate'], rating: [900, 1800], finds: 5, task: 'Find the smothered mate.', recap: 'A cornered king blocked by its own pieces invites a knight mate.',
      }),
      L('u14-l03', 'Anastasia and Arabian Mates', {
        summary: 'Knight and rook working together.', minutes: 7,
        intro: ['In the Arabian mate, a knight protects a rook that mates a king in the corner. In Anastasia\'s mate, a knight cuts off the king\'s escape while a rook or queen mates along the edge file.'],
        themes: ['anastasiaMate'], rating: [900, 1700], finds: 3, task: 'Find the mate with knight and rook.', recap: 'Knight plus rook or queen on the edge is a deadly team.', practiceThemes: ['anastasiaMate', 'arabianMate'],
      }),
      L('u14-l04', 'Arabian Mate', {
        summary: 'The oldest recorded mating pattern.', minutes: 6,
        intro: ['The Arabian mate is over a thousand years old: a rook next to a cornered king, protected by a knight that also covers the escape square.'],
        themes: ['arabianMate'], rating: [800, 1700], finds: 4, task: 'Find the Arabian mate.', recap: 'Rook beside the king, knight protecting it and covering the last square.',
      }),
      L('u14-l05', 'Boden and Double Bishop Mates', {
        summary: 'Two bishops on criss-crossing diagonals.', minutes: 7,
        intro: ["Boden's mate uses two bishops on crossing diagonals against a king castled on the queenside, usually after a queen sacrifice opens the way. The double bishop mate uses two bishops side by side on parallel diagonals."],
        themes: ['bodenMate'], rating: [900, 1800], finds: 4, task: 'Find the bishop mate.', recap: 'Two bishops cut the king off from all its squares.', practiceThemes: ['bodenMate', 'doubleBishopMate'],
      }),
      L('u14-l06', 'Hook and Dovetail Mates', {
        summary: 'Rook, knight and pawn; queen on the diagonal.', minutes: 7,
        intro: ['In the hook mate, a rook protected by a knight, itself protected by a pawn, mates the king. In the dovetail mate, a queen right next to the king mates it while the king\'s own pieces block the escape squares behind it.'],
        themes: ['dovetailMate'], rating: [900, 1700], finds: 4, task: 'Find the mate.', recap: 'Recognising the picture tells you where the mating move must go.', practiceThemes: ['hookMate', 'dovetailMate'],
      }),
      L('u14-l07', "Epaulette and Swallow's Tail", {
        summary: 'A king blocked on both sides by its own rooks or pieces.', minutes: 6,
        intro: ['In the epaulette mate, the king\'s own pieces stand on both sides of it like shoulder pads, and a queen mates it from the front. The swallow\'s tail is a close relative, with the queen supported from behind.'],
        themes: ['epauletteMate'], rating: [900, 1800], finds: 4, task: 'Find the mate.', recap: 'Pieces on both sides of a king leave it no escape.', practiceThemes: ['epauletteMate', 'swallowstailMate'],
      }),
    ],
  },
  {
    id: 'u15', title: 'Mating Patterns II and King Attacks', level: 'advanced', order: 15,
    description: 'Opera, Morphy, Pillsbury, kill box, corner and Vukovic mates, plus the sacrifices that break open a castled king.',
    lessons: [
      L('u15-l01', 'Opera and Morphy Mates', {
        summary: 'Rook and bishop finish the king.', minutes: 7,
        intro: ['The Opera mate, named after Morphy\'s game at the Paris opera, is a rook mating on the back rank protected by a bishop. Morphy\'s mate uses a bishop on the long diagonal and a rook to trap the king in the corner.'],
        themes: ['operaMate'], rating: [900, 1800], finds: 4, task: 'Find the rook and bishop mate.', recap: 'Rook plus bishop is one of the most common mating teams.', practiceThemes: ['operaMate', 'morphysMate'],
      }),
      L('u15-l02', "Pillsbury's Mate and the Corner", {
        summary: 'Rook and bishop against a fianchetto king.', minutes: 7,
        intro: ["Pillsbury's mate is a rook mating on the g-file or the back rank while a bishop covers the long diagonal. Corner mates trap a king in the corner with a rook or queen and a minor piece."],
        themes: ['pillsburysMate'], rating: [1000, 1900], finds: 4, task: 'Find the mate.', recap: 'Open files next to a cornered king are lethal.', practiceThemes: ['pillsburysMate', 'cornerMate'],
      }),
      L('u15-l03', 'Kill Box and Vukovic Mates', {
        summary: 'Rook and queen boxes; rook and knight on the edge.', minutes: 7,
        intro: ['In the kill box mate, a rook gives check next to the king while the queen covers the box of escape squares diagonally. In Vukovic\'s mate, a rook mates on the edge protected by a king or knight.'],
        themes: ['killBoxMate'], rating: [1000, 1900], finds: 4, task: 'Find the mate.', recap: 'Learn these pictures and you will spot mates in seconds.', practiceThemes: ['killBoxMate', 'vukovicMate'],
      }),
      L('u15-l04', 'Sacrifices on f7 and f2', {
        summary: 'The weakest square in the opening.', minutes: 7,
        intro: ['Early in the game f seven and f two are defended only by the king. Sacrifices there drag the king out, and quick development finishes it.'],
        themes: ['attackingF2F7'], rating: [1000, 1800], finds: 5, task: 'Strike at f7 or f2.', recap: 'An uncastled king with a weak f-pawn is a target for every piece.',
      }),
      L('u15-l05', 'Breaking Open the Castled King', {
        summary: 'Sacrifices on h7, g7 and h6.', minutes: 8,
        intro: [
          { say: 'The Greek gift is the most famous sacrifice: a bishop takes on h seven with check, the knight jumps to g five, and the queen comes to h five. It works when the defending knight has left f six and the attacking pieces are ready.', line: 'e4 e6 d4 d5 Nc3 Nf6 e5 Nfd7 Nf3 Be7 Bd3 O-O', arrows: [['d3', 'h7', 'r'], ['f3', 'g5'], ['d1', 'h5']] },
        ],
        themes: ['kingsideAttack', 'sacrifice'], rating: [1300, 2100], finds: 6, task: 'Find the attacking breakthrough.', recap: 'Count attackers against defenders near the king. When you have more, a sacrifice often breaks through.', practiceThemes: ['kingsideAttack'],
      }),
      L('u15-l06', 'Mate in Two', {
        summary: 'Two-move mating combinations.', minutes: 7, example: false,
        intro: ['Every mating pattern you have learned appears here. Find the forcing first move that leads to mate on the next move whatever the defence.'],
        themes: ['mateIn2'], rating: [1100, 1800], finds: 7, task: 'Checkmate in two moves.', ok: 'Checkmate!', recap: 'Forcing first moves, checks and captures, are usually the key to short mates.',
      }),
      L('u15-l07', 'Mate in Three', {
        summary: 'Longer forced mates.', minutes: 8, example: false,
        intro: ['Three-move mates require calculation. Find a forcing line, and check every defence your opponent has.'],
        themes: ['mateIn3'], rating: [1300, 2100], finds: 6, maxPlies: 5, task: 'Checkmate in three moves.', ok: 'Checkmate!', recap: 'Calculate forcing lines to the very end.',
      }),
    ],
  },
  {
    id: 'u16', title: 'Calculation and Defence', level: 'expert', order: 16,
    description: 'Candidate moves, forcing lines, visualisation and blunder-checking the opponent; plus defensive resources that save lost positions.',
    lessons: [
      L('u16-l01', 'Candidate Moves', {
        summary: 'List options before calculating.', minutes: 7,
        intro: ['Before calculating, list your candidate moves: the two or three serious options in the position. Then calculate each in turn. This stops you from falling in love with your first idea.', 'Start with the most forcing candidates. They are the easiest to calculate and the most likely to win.'],
        themes: ['long'], rating: [1500, 2100], finds: 5, maxPlies: 7, task: 'List your candidates, calculate, then play the best move.', recap: 'Candidates first, calculation second, and the most forcing candidate first of all.',
      }),
      L('u16-l02', 'Calculating Forcing Lines', {
        summary: 'Long mates and combinations.', minutes: 8, example: false,
        intro: ['Forcing lines can be calculated far ahead because the opponent has few answers. Keep the position in your head and check every reply.'],
        themes: ['mateIn4'], rating: [1500, 2300], finds: 5, maxPlies: 7, task: 'Find the forced mate.', ok: 'Checkmate!', recap: 'Visualise each position after every move of the line. Practice makes it easier.',
      }),
      L('u16-l03', 'Defensive Moves', {
        summary: 'Find the only move that holds.', minutes: 7,
        intro: ['Defence is as important as attack. When your opponent threatens something, look for the move that parries the threat and, if possible, creates a counter-threat.'],
        themes: ['defensiveMove'], rating: [1400, 2100], finds: 5, task: 'Find the only defence.', recap: 'Active defence, with counter-threats, is usually better than passive defence.',
      }),
      L('u16-l04', 'Saving Lost Positions', {
        summary: 'Perpetual check, stalemate tricks and counterattacks.', minutes: 8,
        intro: ['When you are losing, look for drawing resources: perpetual check against an exposed king, stalemate tricks when your king has no moves, or a counterattack that forces your opponent to repeat.'],
        themes: ['equality'], rating: [1300, 2100], finds: 5, task: 'Find the move that saves the game.', recap: 'Never resign too early. Look for perpetual check, stalemate and fortresses.',
      }),
      L('u16-l05', 'Quiet Defence and Prophylaxis', {
        summary: 'Calm moves that kill the attack.', minutes: 7,
        intro: ['Sometimes the best defence is a quiet move: covering a key square, giving the king air, or removing the piece that the attack depends on.'],
        themes: ['defensiveMove', 'quietMove'], rating: [1500, 2300], finds: 5, task: 'Find the calm, strong move.', recap: 'Prophylaxis means stopping the opponent\'s idea before it happens.',
      }),
      L('u16-l06', 'Mate in Five', {
        summary: 'The longest forced mates.', minutes: 9, example: false,
        intro: ['These are long, forcing sequences. Take your time, and use every pattern you know.'],
        themes: ['mateIn5'], rating: [1400, 2400], finds: 4, maxPlies: 9, task: 'Find the forced mate.', ok: 'Checkmate!', recap: 'Long mates are many short patterns linked together.',
      }),
    ],
  },
];
