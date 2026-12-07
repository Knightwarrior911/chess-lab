// Units u06–u08: opening principles, tactical basics, playing your first games.
export const units = [
  {
    id: 'u06', title: 'Opening Principles', level: 'beginner', order: 6,
    description: 'How to start a game well: fight for the centre, develop quickly, castle early, and avoid the classic beginner traps.',
    lessons: [
      {
        id: 'u06-l01', title: 'Fight for the Centre', minutes: 6, summary: 'Why the four central squares matter and how pawns claim them.',
        objectives: ['Name the four central squares', 'Use pawns to claim space', 'Punish opponents who ignore the centre'],
        intro: [
          { say: 'The four squares in the middle of the board, d four, e four, d five and e five, are the centre. Pieces placed there reach the most squares and can switch quickly between both sides of the board.', line: '', marks: ['d4', 'e4', 'd5', 'e5'] },
          { say: 'The most popular first move, pawn to e four, grabs a central square and opens lines for the queen and the light-squared bishop.', line: 'e4', arrows: [['d1', 'h5'], ['f1', 'a6']] },
          { say: 'Black answers in kind with pawn to e five, and White adds the knight to f three, attacking the pawn and developing toward the centre at the same time. Every move works for the centre.', line: 'e4 e5 Nf3', arrows: [['f3', 'e5', 'r']] },
          { say: 'When both centre pawns stand side by side, like White pawns on d four and e four, we call it an ideal centre. It takes space and pushes enemy pieces back.', line: 'e4 e6 d4', marks: ['d4', 'e4'] },
        ],
        quiz: [{ q: 'Which of these is a central square?', choices: ['a4', 'e5', 'h7', 'b2'], answer: 1, explain: 'e five is one of the four central squares, together with d four, e four and d five.' }],
        themes: ['opening'], rating: [400, 900], finds: 4, task: 'Opening mistakes can be punished. Find the move that wins material.',
        recap: 'Remember: start with a central pawn, develop toward the centre, and when your opponent neglects the centre or leaves something loose, take advantage.',
        practiceThemes: ['opening'], ratingOffset: -100,
      },
      {
        id: 'u06-l02', title: 'Develop Your Pieces', minutes: 7, summary: 'Bring knights and bishops out quickly to active squares.',
        objectives: ['Develop knights before bishops', 'Develop with a purpose', 'Count developed pieces'],
        intro: [
          { say: 'Development means moving your knights and bishops off the back rank so they join the fight. A piece that never moves is like playing a piece down.', line: '' },
          { say: 'A good rule is knights before bishops. Knights have fewer good squares, usually f three and c three for White, so it is easy to decide where they belong.', line: 'e4 e5 Nf3 Nc6', marks: ['f3', 'c6'] },
        ],
        demos: [{
          say: 'Watch a healthy opening called the Italian Game. Count how each move brings a new piece into play.',
          moves: 'e4 e5 Nf3 Nc6 Bc4 Bc5 c3 Nf6 d3 d6 O-O O-O',
          notes: ['White claims the centre.', 'Black does the same.', 'The knight develops and attacks e five.', 'Black defends with a developing move.', 'The bishop aims at the weak f seven square.', 'Black mirrors, eyeing f two.', 'White prepares a pawn to d four later.', 'Another knight joins the game.', 'A modest move that supports the centre and opens the dark-squared bishop.', 'Black does the same.', 'White castles: king safe, rook ready.', 'Both sides are developed and safe. A model start.'],
        }],
        quiz: [{ q: 'After one e four e five two knight f three, which move develops a piece AND defends the pawn on e five?', line: 'e4 e5 Nf3', choices: ['Pawn to f six', 'Knight to c six', 'Queen to e seven', 'Pawn to h six'], answer: 1, explain: 'Knight to c six develops a piece toward the centre and protects e five. Pawn to f six weakens the king, and queen to e seven blocks the bishop.' }],
        themes: ['opening'], rating: [500, 1000], finds: 4, task: 'Find the strongest move.',
        recap: 'Develop knights and bishops quickly, toward the centre, and try to make every move do two jobs.',
      },
      {
        id: 'u06-l03', title: 'Castle Early', minutes: 6, summary: 'King safety and connecting the rooks.',
        objectives: ['Know when to castle', 'Recognise a king stuck in the centre', 'Punish an uncastled king'],
        intro: [
          { say: 'Castling does two jobs in one move: it tucks the king behind a wall of pawns and brings a rook toward the centre.', line: 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O', marks: ['g1', 'f1'] },
          { say: 'Once the files in the centre open, an uncastled king becomes a target for rooks and queens. Try to castle within the first ten moves.', line: 'e4 e5 Nf3 Nc6 Bc4 Nf6 d4 exd4 O-O', arrows: [['f1', 'e1']] },
          { say: 'After castling, do not push the pawns in front of your king without a good reason. Each pawn move there creates a hole that enemy pieces can use.', line: 'e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6', marks: ['f2', 'g2', 'h2'] },
        ],
        themes: ['exposedKing'], rating: [500, 1100], finds: 4, task: 'The enemy king is exposed. Find the strongest move.',
        recap: 'Castle early, keep your king shelter intact, and when your opponent leaves the king in the centre, open lines toward it.',
      },
      {
        id: 'u06-l04', title: "Scholar's Mate and Early Queen Attacks", minutes: 7, summary: 'The four-move checkmate, how to stop it, and why early queen moves backfire.',
        objectives: ['Spot the attack on f7', 'Defend calmly', 'Gain time against an early queen'],
        intro: [{ say: 'The weakest square at the start of the game is f seven for Black, and f two for White, because only the king defends it. Beginners often aim the queen and bishop at it.', line: 'e4 e5 Bc4 Nc6 Qh5', arrows: [['h5', 'f7', 'r'], ['c4', 'f7', 'r']] }],
        demos: [
          { say: 'If Black ignores the threat, the game ends quickly.', moves: 'e4 e5 Bc4 Nc6 Qh5 Nf6 Qxf7#', notes: [null, null, null, null, 'The queen attacks f seven and the pawn on e five.', 'Black attacks the queen but forgets f seven.', 'Checkmate. The bishop protects the queen.'] },
          { say: 'Now the right defence. Block the queen and then chase it with developing moves.', moves: 'e4 e5 Qh5 Nc6 Bc4 g6 Qf3 Nf6', notes: [null, null, null, 'Defends e five.', 'Now f seven is attacked twice.', 'Calmly blocks the queen and attacks it.', 'The queen moves again, renewing the threat on f seven.', 'Blocked with a developing move. Black is already better: the white queen wasted time.'] },
        ],
        themes: ['attackingF2F7'], rating: [400, 900], finds: 4, task: 'Look at the weak f-pawn. Find the winning move.',
        recap: 'Guard f seven, block early queen attacks with developing moves, and you will gain time while the queen runs around.',
      },
      {
        id: 'u06-l05', title: 'Common Opening Traps', minutes: 7, summary: 'Grabbing pawns, moving one piece twice, and trapped pieces.',
        objectives: ['Avoid greedy pawn grabs', 'Avoid moving one piece many times', 'Spot pieces that can be trapped'],
        intro: [
          'In the opening, time matters more than a pawn. Every move spent grabbing material or shuffling one piece is a move your opponent uses to develop.',
          { say: 'A classic trap: after this sequence Black grabbed a pawn with the queen, and now the queen is in danger of being trapped. Greedy queens get hunted.', line: 'e4 e5 Nf3 Nc6 Bc4 Nd4 Nxe5 Qg5', arrows: [['g5', 'g2', 'r'], ['g5', 'e5', 'r']] },
        ],
        demos: [{ say: "Here is Legal's Mate, one of the oldest traps. White gives up the queen to deliver mate with the minor pieces.", moves: 'e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1 Bxf7+ Ke7 Nd5#', notes: [null, null, null, null, null, 'The bishop pins the knight to the queen.', null, 'A slow move.', 'White ignores the pin!', 'Black grabs the queen.', 'Check.', 'The king is forced up.', 'Checkmate by three minor pieces.'] }],
        themes: ['trappedPiece'], rating: [500, 1100], finds: 4, task: 'An enemy piece is short of squares. Find the move that traps or wins it.',
        recap: 'Do not grab material if it costs development, keep your pieces where they have retreat squares, and look for enemy pieces with no way back.',
      },
      {
        id: 'u06-l06', title: 'A Model Opening: the Opera Game', minutes: 8, summary: "Morphy's famous game shows every opening principle in action.", example: false,
        objectives: ['See rapid development win', 'See the punishment of a king in the centre'],
        intro: ['In eighteen fifty-eight, Paul Morphy played this game at the Paris opera. It is the perfect lesson in development: Morphy brings out every piece while his opponents waste time.'],
        demos: [{
          say: 'Watch how quickly White develops and opens lines.',
          moves: 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#',
          notes: [null, null, 'White opens the centre at once.', 'Black pins the knight.', null, 'Black gives up the bishop, handing White the bishop pair.', 'The queen recaptures and stays active.', null, 'The bishop aims at f seven.', 'Black develops, but the queen on f three hits f seven twice.', 'The queen attacks two weak points: b seven and f seven.', 'Black defends f seven, but the queen now blocks the bishop.', 'Another piece develops.', null, 'The last minor piece joins, pinning the knight.', 'Black attacks the bishop.', 'A sacrifice to open lines while the black king is stuck.', null, null, 'Black can only block.', 'Castling brings the rook straight onto the open file.', null, 'Another sacrifice.', null, 'The last white rook joins the attack.', null, null, null, 'The queen sacrifice!', null, 'Checkmate with the last two pieces. Every white piece took part.'],
        }],
        themes: ['opening'], rating: [700, 1200], finds: 3, task: 'Use the lead in development. Find the strongest move.',
        recap: 'Morphy won because he developed every piece, castled, and opened lines while his opponent was still undeveloped. Copy that recipe in your own games.',
      },
    ],
  },
  {
    id: 'u07', title: 'Tactical Basics', level: 'novice', order: 7,
    description: 'The everyday tactics that decide most games: free pieces, threats, simple forks and pins, mate in one, and a thinking routine that finds them.',
    lessons: [
      {
        id: 'u07-l01', title: 'Free Pieces', minutes: 6, summary: 'Spot undefended enemy pieces and take them.',
        intro: ['Most games between developing players are decided by free pieces: something is attacked and not defended. Before every move, scan the board for enemy pieces that nobody protects.', 'Then ask the same question about your own pieces. A piece that is attacked and undefended is called hanging.'],
        themes: ['hangingPiece'], rating: [400, 900], finds: 6, task: 'Something is hanging. Find it and take it.', ok: 'Free material is the easiest way to win.',
        recap: 'Scan for loose pieces every move, for both sides. Taking free material and not giving it away will win you most of your games.',
      },
      {
        id: 'u07-l02', title: 'Attackers and Defenders', minutes: 7, summary: 'Count before you capture.',
        intro: ['When a piece is attacked by more pieces than defend it, it can usually be won. When it is attacked and defended equally, a capture often just trades.', 'Also compare values. Taking a defended rook with a pawn wins material even though the pawn is recaptured.', 'A powerful trick is to capture or chase away the defender first. Then the piece it was protecting falls.'],
        themes: ['capturingDefender'], rating: [500, 1100], finds: 5, task: 'Remove the defender and win material.',
        recap: 'Count attackers and defenders, compare piece values, and remember that removing a defender is often the key.',
      },
      {
        id: 'u07-l03', title: 'Threats and How to Answer Them', minutes: 7, summary: 'See what your opponent wants and stop it.',
        intro: ["After every move your opponent makes, ask: what does this move threaten? It might attack a piece, prepare a check, or set up a mate.", 'There are several ways to meet a threat: move the attacked piece, defend it, block the attack, capture the attacker, or create a bigger threat of your own.'],
        themes: ['defensiveMove'], rating: [500, 1100], finds: 5, task: 'Your opponent has a threat. Find the move that defends.', ok: 'Good defence saves games.',
        recap: 'Always ask what your opponent threatens before you play your own idea.',
      },
      {
        id: 'u07-l04', title: 'Your First Forks and Pins', minutes: 7, summary: 'Attack two things at once, and freeze pieces in place.',
        intro: ['A fork is one piece attacking two enemy pieces at the same time. Your opponent can only save one.', 'A pin is when a piece cannot move because a more valuable piece stands behind it on the same line. Bishops, rooks and queens make pins.'],
        themes: ['fork'], rating: [500, 900], finds: 5, task: 'Find a fork that wins material.',
        recap: 'Forks and pins are the two most common tactics. You will study each in depth in the tactics units.', practiceThemes: ['fork', 'pin'],
      },
      {
        id: 'u07-l05', title: 'Mate in One', minutes: 6, summary: 'Never miss a one-move checkmate.',
        intro: ['Before anything else, check whether you have a checkmate. Look at every check you can give and ask whether the king can escape, block, or capture.'],
        themes: ['mateIn1'], rating: [400, 900], finds: 7, task: 'Checkmate in one move.', ok: 'Checkmate!', example: false,
        recap: 'Checks first, every time. It takes two seconds and it is how games are won.',
      },
      {
        id: 'u07-l06', title: 'Checks, Captures and Threats', minutes: 8, summary: 'A thinking routine that finds tactics.',
        intro: ['Strong players look at forcing moves first: checks, then captures, then threats. Forcing moves limit your opponent\'s answers, which makes them easy to calculate.', 'Run through this list on every move. The tactic is usually hiding in one of them.'],
        themes: ['short'], rating: [600, 1100], finds: 6, task: 'Checks, captures, threats. Find the best move.',
        recap: 'Checks, captures, threats: for you and for your opponent, every single move.', practiceThemes: ['short'],
      },
    ],
  },
  {
    id: 'u08', title: 'Playing Your First Games', level: 'novice', order: 8,
    description: 'Turn knowledge into results: a move-by-move thinking process, blunder checks, converting an advantage and finishing the game.',
    lessons: [
      {
        id: 'u08-l01', title: 'A Thinking Process', minutes: 6, summary: 'What to ask yourself on every move.',
        intro: ['Here is a simple routine. One: what did my opponent\'s last move do? Two: do I have checks, captures or threats? Three: what is my plan? Four: is my move safe?', 'The fourth question is the blunder check. Imagine your move on the board and look at every check and capture your opponent would have.'],
        themes: ['middlegame'], rating: [600, 1000], finds: 5, task: 'Use the routine. Find the best move.',
        recap: 'Follow the routine until it becomes a habit: their move, my forcing moves, my plan, blunder check.',
      },
      {
        id: 'u08-l02', title: 'The Blunder Check', minutes: 6, summary: 'Make sure your move does not lose material.',
        intro: ['Most lost games are not lost to brilliant play but to a single careless move. Before you let go of a piece, look at what your move leaves undefended and what new lines it opens.'],
        themes: ['defensiveMove'], rating: [700, 1200], finds: 5, task: 'Careful: find the safe, strong move.',
        recap: 'Pause before every move. The blunder check is the cheapest rating points you will ever earn.',
      },
      {
        id: 'u08-l03', title: 'Converting a Material Advantage', minutes: 7, summary: 'Being ahead is only half the job.',
        intro: ['When you are ahead in material, trade pieces. Every trade makes your extra material count for more, and leaves your opponent fewer chances to attack.', 'Keep your pieces safe, avoid unnecessary risks, and use your extra piece to win more material or create a passed pawn.'],
        themes: ['crushing'], rating: [600, 1100], finds: 5, task: 'You are winning. Find the most convincing move.',
        recap: 'Ahead in material: trade pieces, not pawns, stay safe, and make progress one step at a time.',
      },
      {
        id: 'u08-l04', title: 'Finishing the Game', minutes: 7, summary: 'Mate in two with queen and rook.',
        intro: ['A winning position still has to be finished. Look for forcing sequences: a check that drives the king to a bad square, followed by mate.'],
        themes: ['mateIn2'], rating: [500, 1000], finds: 6, task: 'Checkmate in two moves.', ok: 'Checkmate!',
        recap: 'With an attack, look for checks that herd the king toward the edge, then deliver mate.',
      },
      {
        id: 'u08-l05', title: 'Typical Beginner Mistakes', minutes: 7, summary: 'Learn from the most common errors.',
        intro: ['The most common mistakes: leaving pieces undefended, moving the queen too early, ignoring the opponent\'s threats, and forgetting about back-rank mates.', 'In these positions your opponent has just made one of those mistakes. Punish it.'],
        themes: ['hangingPiece'], rating: [800, 1200], finds: 6, task: 'Your opponent slipped. Punish the mistake.',
        recap: 'Every one of these mistakes is easy to avoid with the thinking routine. Use it in your games against the bots.',
      },
      {
        id: 'u08-l06', title: 'The Back Rank', minutes: 6, summary: 'A king with no escape square is in danger.',
        intro: [{ say: 'When a castled king sits behind three unmoved pawns, a rook or queen landing on the back rank can deliver checkmate. Making an escape square, for example with pawn to h three, prevents it.', fen: '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1', arrows: [['d1', 'd8', 'r']] }],
        themes: ['backRankMate'], rating: [500, 1000], finds: 5, task: 'Exploit the weak back rank.',
        recap: 'Give your own king air when you have time, and look for back-rank mates against your opponent.',
      },
    ],
  },
];
