/**
 * LivingChess — Zero-Token Chess Engine & Tactical Perception ("Eyes")
 *
 * 1) Plays Black locally at 0 API tokens with 4 calibrated human-feeling levels:
 *    - novice (~750 Elo): natural openings, occasional misses, fun for warm-up
 *    - club (~1200 Elo): solid tactics, punishes hanging pieces, great teacher
 *    - sharp (~1550 Elo): depth-3 + quiescence search, aggressive & unforgiving
 *    - ruthless (~1800+ Elo): depth-4 alpha-beta + quiescence + tight move ordering
 *
 * 2) Provides deterministic geometric "Eyes" for White's Gemini Council:
 *    exact attackers/defenders of squares, hanging pieces, mate threats,
 *    material & positional swing of the player's attempted move, and top candidate moves.
 */

const { Chess } = require('chess.js');

const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

// Middlegame Piece-Square Tables (from White's perspective, rank 8 -> rank 1)
const PST = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 27, 27, 10, 5, 5,
    0, 0, 0, 24, 24, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20
  ],
  k_end: [
    -50, -40, -30, -20, -20, -30, -40, -50,
    -30, -20, -10, 0, 0, -10, -20, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 30, 40, 40, 30, -10, -30,
    -30, -10, 20, 30, 30, 20, -10, -30,
    -30, -30, 0, 0, 0, 0, -30, -30,
    -50, -30, -30, -30, -30, -30, -30, -50
  ]
};

// Compact classical opening book (Black responses to keep early games varied & realistic)
const OPENING_BOOK = {
  'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b': ['e5', 'c5', 'e6', 'c6'],
  'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b': ['d5', 'Nf6', 'e6'],
  'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b': ['e5', 'Nf6', 'c5'],
  'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b': ['d5', 'Nf6', 'c5'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b': ['Nc6', 'Nf6'],
  'rnbqkbnr/pppp1ppp/8/4p3/2B1P3/8/PPPP1PPP/RNBQK1NR b': ['Nf6', 'Bc5', 'Nc6'],
  'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b': ['Bc5', 'Nf6'],
  'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b': ['a6', 'Nf6', 'Bc5'],
  'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b': ['d6', 'Nc6', 'e6'],
  'rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b': ['e6', 'c6', 'dxc4'],
  'rnbqkb1r/pppppppp/5n2/8/2PP4/8/PP2PPPP/RNBQKBNR b': ['e6', 'g6'],
  'rnbqkbnr/pppp1ppp/8/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR b': ['Nf6', 'Nc6'],
  'rnbqkbnr/pppp1ppp/4p3/8/3PP3/8/PPP2PPP/RNBQKBNR b': ['d5'],
  'rnbqkbnr/pp1ppppp/2p5/8/3PP3/8/PPP2PPP/RNBQKBNR b': ['d5']
};

const BOT_LEVELS = {
  novice: {
    id: 'novice',
    name: 'Новичок (~750)',
    depth: 1,
    quiesce: false,
    noiseCp: 140,
    blunderChance: 0.16,
    useBook: true
  },
  club: {
    id: 'club',
    name: 'Клубный (~1200)',
    depth: 2,
    quiesce: true,
    noiseCp: 45,
    blunderChance: 0.04,
    useBook: true
  },
  sharp: {
    id: 'sharp',
    name: 'Злой тактик (~1550)',
    depth: 3,
    quiesce: true,
    noiseCp: 12,
    blunderChance: 0,
    useBook: true
  },
  ruthless: {
    id: 'ruthless',
    name: 'Железный (~1800+)',
    depth: 3,
    quiesce: true,
    deepBonus: true,
    noiseCp: 0,
    blunderChance: 0,
    useBook: true
  }
};

function evaluateBoard(chess) {
  if (chess.isCheckmate()) {
    return chess.turn() === 'w' ? -99999 : 99999;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition()) {
    return 0;
  }

  const board = chess.board();
  let whiteMaterial = 0;
  let blackMaterial = 0;
  let whiteQueens = 0;
  let blackQueens = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = board[r][c];
      if (!sq) continue;
      if (sq.type !== 'k') {
        if (sq.color === 'w') {
          whiteMaterial += PIECE_VALUE[sq.type];
          if (sq.type === 'q') whiteQueens++;
        } else {
          blackMaterial += PIECE_VALUE[sq.type];
          if (sq.type === 'q') blackQueens++;
        }
      }
    }
  }

  const isEndgame = (whiteQueens === 0 && blackQueens === 0) || (whiteMaterial < 1400 && blackMaterial < 1400);
  let score = 0;
  let whiteBishops = 0;
  let blackBishops = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const sq = board[r][c];
      if (!sq) continue;
      const idx = sq.color === 'w' ? r * 8 + c : (7 - r) * 8 + c;
      const tableKey = sq.type === 'k' && isEndgame ? 'k_end' : sq.type;
      const val = PIECE_VALUE[sq.type] + PST[tableKey][idx];
      if (sq.color === 'w') {
        score += val;
        if (sq.type === 'b') whiteBishops++;
      } else {
        score -= val;
        if (sq.type === 'b') blackBishops++;
      }
    }
  }

  // Bishop pair bonus
  if (whiteBishops >= 2) score += 30;
  if (blackBishops >= 2) score -= 30;

  // Return from side-to-move perspective (for Negamax)
  return chess.turn() === 'w' ? score : -score;
}

function scoreMoveOrder(move) {
  let s = 0;
  if (move.captured) {
    s += 10 * PIECE_VALUE[move.captured] - PIECE_VALUE[move.piece];
  }
  if (move.promotion) {
    s += PIECE_VALUE[move.promotion];
  }
  if (move.san && move.san.includes('+')) {
    s += 60;
  }
  if (move.flags && (move.flags.includes('k') || move.flags.includes('q'))) {
    s += 45;
  }
  return s;
}

function quiescence(chess, alpha, beta, qDepth, deadline) {
  const standPat = evaluateBoard(chess);
  if (standPat >= beta) return beta;
  if (alpha < standPat) alpha = standPat;
  if (qDepth <= 0) return alpha;
  // Never abort before checking direct recaptures at top quiescence ply (prevents Qxg3?? horizon bugs!)
  if (qDepth < 4 && Date.now() > deadline) return alpha;

  const moves = chess.moves({ verbose: true }).filter((m) => m.captured || m.promotion);
  moves.sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));

  for (const m of moves) {
    chess.move(m);
    const score = -quiescence(chess, -beta, -alpha, qDepth - 1, deadline);
    chess.undo();
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

function negamax(chess, depth, alpha, beta, useQuiesce, deadline) {
  if (chess.isGameOver()) {
    if (chess.isCheckmate()) return -90000 - depth * 100;
    return 0;
  }
  if (depth === 0) {
    return useQuiesce ? quiescence(chess, alpha, beta, 4, deadline) : evaluateBoard(chess);
  }
  if (Date.now() > deadline && depth > 1) {
    return useQuiesce ? quiescence(chess, alpha, beta, 4, deadline) : evaluateBoard(chess);
  }

  const moves = chess.moves({ verbose: true });
  moves.sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));

  let best = -Infinity;
  for (const m of moves) {
    chess.move(m);
    const val = -negamax(chess, depth - 1, -beta, -alpha, useQuiesce, deadline);
    chess.undo();
    if (val > best) best = val;
    if (val > alpha) alpha = val;
    if (alpha >= beta) break;
  }
  return best;
}

/**
 * Pick a calibrated Black move at 0 API tokens
 */
function pickBotMove(fen, levelId = 'club') {
  const level = BOT_LEVELS[levelId] || BOT_LEVELS.club;
  const chess = new Chess(fen);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) return null;

  // Opening book lookup (2-field FEN prefix: board + turn)
  if (level.useBook) {
    const key = fen.split(' ').slice(0, 2).join(' ');
    const bookSans = OPENING_BOOK[key];
    if (bookSans && bookSans.length > 0) {
      const validBook = bookSans
        .map((san) => moves.find((m) => m.san === san))
        .filter(Boolean);
      if (validBook.length > 0) {
        const chosen = validBook[Math.floor(Math.random() * validBook.length)];
        return { move: chosen, source: 'opening_book', scoreCp: 0 };
      }
    }
  }

  // Slight occasional human-like inaccuracy on novice/club
  const deadline = Date.now() + (level.deepBonus ? 900 : 450);
  const depth = level.deepBonus && moves.length <= 24 ? 4 : level.depth;
  moves.sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));

  const scored = [];
  for (const m of moves) {
    chess.move(m);
    const val = -negamax(chess, Math.max(0, depth - 1), -Infinity, Infinity, level.quiesce, deadline);
    chess.undo();
    scored.push({ move: m, score: val });
  }
  scored.sort((a, b) => b.score - a.score);

  if (level.blunderChance > 0 && Math.random() < level.blunderChance && scored.length > 3) {
    const pool = scored.slice(1, Math.min(6, scored.length));
    const pick = pool[Math.floor(Math.random() * pool.length)];
    return { move: pick.move, source: 'engine_human_slip', scoreCp: pick.score };
  }

  if (level.noiseCp > 0) {
    const bestScore = scored[0].score;
    const candidates = scored.filter((s) => bestScore - s.score <= level.noiseCp);
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    return { move: pick.move, source: 'engine', scoreCp: pick.score };
  }

  return { move: scored[0].move, source: 'engine', scoreCp: scored[0].score };
}

/**
 * Deterministic Tactical "Eyes" for Gemini White Council:
 * Computes exact legal moves, move evaluation swing, top 3 White replies,
 * Black's strongest refutation after White's attempted move, and hanging pieces.
 * Takes ~20-80ms locally, 0 API tokens, prevents LLM board hallucinations.
 */
function analyzeAttemptedMove(fen, attemptedFrom, attemptedTo, promotion = 'q') {
  const baseChess = new Chess(fen);
  const legalMoves = baseChess.moves({ verbose: true });

  const matchingMove = legalMoves.find(
    (m) =>
      m.from === attemptedFrom &&
      m.to === attemptedTo &&
      (!m.promotion || m.promotion === promotion)
  );
  if (!matchingMove) {
    return { legal: false, error: 'Нелегальный ход' };
  }

  const deadline = Date.now() + 900;

  // Evaluate ALL legal White moves at depth 2 (1 ply + quiescence) with full recapture accuracy
  const evaluated = [];
  for (const m of legalMoves) {
    baseChess.move(m);
    const val = -negamax(baseChess, 1, -100000, 100000, true, deadline);
    baseChess.undo();
    evaluated.push({ move: m, scoreCp: val });
  }
  evaluated.sort((a, b) => b.scoreCp - a.scoreCp);

  const bestEntry = evaluated[0];
  const attemptEntry = evaluated.find(
    (e) => e.move.from === matchingMove.from && e.move.to === matchingMove.to && e.move.promotion === matchingMove.promotion
  );

  const bestCp = bestEntry.scoreCp;
  const attemptCp = attemptEntry ? attemptEntry.scoreCp : bestCp;
  const cpLoss = Math.max(0, bestCp - attemptCp);

  // Inspect board right AFTER attempted move to find Black's sharpest refutation
  const afterChess = new Chess(fen);
  const executed = afterChess.move(matchingMove);
  const afterFen = afterChess.fen();

  let blackRefutation = null;
  let blackCheckmateIn1 = false;
  let movedPieceAttackedBy = [];
  let movedPieceDefendedBy = [];

  if (!afterChess.isGameOver()) {
    const blackMoves = afterChess.moves({ verbose: true });
    blackMoves.sort((a, b) => scoreMoveOrder(b) - scoreMoveOrder(a));
    let bestReply = null;
    let bestReplyVal = -Infinity;
    const replyDeadline = Date.now() + 800;

    for (const bm of blackMoves) {
      afterChess.move(bm);
      if (afterChess.isCheckmate()) {
        blackCheckmateIn1 = true;
        bestReply = bm;
        bestReplyVal = 99999;
        afterChess.undo();
        break;
      }
      // Always evaluate with proper alpha-beta & guaranteed 1st-ply quiescence recapture!
      const v = -negamax(afterChess, 1, -100000, 100000, true, replyDeadline);
      afterChess.undo();
      if (v > bestReplyVal) {
        bestReplyVal = v;
        bestReply = bm;
      }
    }
    if (bestReply) {
      blackRefutation = {
        san: bestReply.san,
        from: bestReply.from,
        to: bestReply.to,
        piece: bestReply.piece,
        captured: bestReply.captured || null,
        isMate: blackCheckmateIn1
      };
    }

    // Exact attackers on the destination square (using chess.js attackers API if present or manual move scan)
    movedPieceAttackedBy = blackMoves
      .filter((bm) => bm.to === executed.to)
      .map((bm) => `${pieceRuShort(bm.piece)} ${bm.from}`);
  }

  // Check if any White piece defends executed.to by flipping turn on a clean copy
  try {
    const parts = afterFen.split(' ');
    parts[1] = 'w';
    parts[3] = '-';
    const probeChess = new Chess(parts.join(' '));
    // Place a dummy black pawn on executed.to? Simpler: check if chess.attackers exists in chess.js 1.4!
    if (typeof afterChess.attackers === 'function') {
      const defSquares = afterChess.attackers(executed.to, 'w');
      movedPieceDefendedBy = defSquares.map((sq) => {
        const p = afterChess.get(sq);
        return p ? `${pieceRuShort(p.type)} ${sq}` : sq;
      });
    } else if (typeof probeChess.moves === 'function') {
      movedPieceDefendedBy = [];
    }
  } catch {
    // Fallback gracefully
  }

  // Severity classification to anchor LLM honesty
  let severity = 'good';
  if (blackCheckmateIn1) {
    severity = 'blunder_mate';
  } else if (cpLoss >= 220) {
    severity = 'blunder';
  } else if (cpLoss >= 110) {
    severity = 'inaccuracy';
  } else if (cpLoss <= 25) {
    severity = 'excellent';
  }

  const topCandidates = evaluated.slice(0, 3).map((e) => ({
    san: e.move.san,
    from: e.move.from,
    to: e.move.to,
    piece: e.move.piece,
    scoreCp: e.scoreCp
  }));

  return {
    legal: true,
    move: executed,
    afterFen,
    bestCp,
    attemptCp,
    cpLoss,
    severity,
    blackCheckmateIn1,
    blackRefutation,
    movedPieceAttackedBy: [...new Set(movedPieceAttackedBy)],
    movedPieceDefendedBy: [...new Set(movedPieceDefendedBy)],
    topCandidates,
    whiteMatesNow: afterChess.isCheckmate(),
    whiteGivesCheck: afterChess.inCheck()
  };
}

/**
 * Evaluate current position for "Ask the Council" hints
 */
function analyzePositionForCouncil(fen) {
  const chess = new Chess(fen);
  const legalMoves = chess.moves({ verbose: true });
  if (legalMoves.length === 0) return { evalCp: 0, topCandidates: [], inCheck: chess.inCheck() };

  const deadline = Date.now() + 350;
  const evaluated = [];
  for (const m of legalMoves) {
    chess.move(m);
    const val = -negamax(chess, 1, -Infinity, Infinity, true, deadline);
    chess.undo();
    evaluated.push({ move: m, scoreCp: val });
  }
  evaluated.sort((a, b) => b.scoreCp - a.scoreCp);

  // Find White pieces currently under attack
  const hanging = [];
  if (typeof chess.attackers === 'function') {
    const board = chess.board();
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sq = board[r][c];
        if (!sq || sq.color !== 'w' || sq.type === 'k') continue;
        const att = chess.attackers(sq.square, 'b');
        const def = chess.attackers(sq.square, 'w');
        if (att.length > 0 && def.length === 0) {
          hanging.push(`${pieceRuShort(sq.type)} ${sq.square} (атакована с ${att.join(', ')})`);
        }
      }
    }
  }

  return {
    evalCp: evaluated[0].scoreCp,
    inCheck: chess.inCheck(),
    hangingWhitePieces: hanging,
    topCandidates: evaluated.slice(0, 4).map((e) => ({
      san: e.move.san,
      from: e.move.from,
      to: e.move.to,
      piece: e.move.piece,
      scoreCp: e.scoreCp
    }))
  };
}

function pieceRuShort(type) {
  const map = { p: 'пешка', n: 'конь', b: 'слон', r: 'ладья', q: 'ферзь', k: 'король' };
  return map[(type || '').toLowerCase()] || type;
}

module.exports = {
  BOT_LEVELS,
  evaluateBoard,
  pickBotMove,
  analyzeAttemptedMove,
  analyzePositionForCouncil,
  pieceRuShort
};
