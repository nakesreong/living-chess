/**
 * LivingChess — Express Game Server (Desktop + Mobile LAN Ready)
 *
 * Binds to 0.0.0.0:8790 so you can play both on desktop (localhost:8790)
 * and on mobile over home Wi-Fi (http://<LAN-IP>:8790).
 */

const express = require('express');
const path = require('path');
const os = require('os');
const { Chess } = require('chess.js');

const {
  BOT_LEVELS,
  pickBotMove,
  analyzeAttemptedMove,
  analyzePositionForCouncil,
  pieceRuShort
} = require('../engine/bot');
const { ALIGNMENT_MODES, PIECE_ROSTER, describePiece } = require('../engine/personalities');
const {
  AVAILABLE_MODELS,
  loadDefaultApiKey,
  evaluatePlayerMove,
  chatWithCouncil
} = require('./gemini_council');

const app = express();
const PORT = parseInt(process.env.PORT || '8790', 10);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// In-memory room store (single default room + optional room IDs)
const rooms = new Map();

function createRoom(id = 'default', opts = {}) {
  const chess = new Chess();
  const room = {
    id,
    chess,
    mode: opts.mode || 'coop', // coop | guardrail | deadwood
    botLevel: opts.botLevel || 'club', // novice | club | sharp | ruthless
    model: opts.model || 'gemini-3-flash-preview',
    perception: opts.perception || 'eyes', // eyes | pure
    trust: 75,
    pendingVeto: null,
    lastBlackMove: null,
    lastWhiteMove: null,
    lastOverrideRecord: null,
    stats: {
      playerMoves: 0,
      vetoesTriggered: 0,
      vetoesAccepted: 0,
      vetoesPersuaded: 0,
      forceOverrides: 0,
      deadwoodBlunders: 0,
      totalTokens: 0
    },
    chat: [
      {
        id: 'init-1',
        ts: Date.now(),
        sender: 'Ладья a1',
        piece: 'R',
        square: 'a1',
        emoji: '♖',
        color: '#fb923c',
        kind: 'council',
        text: 'О, доска расставлена! Ну что, Капитан, мы все здесь в одном контуре — проиграем вместе, выиграем тоже вместе. Двигай первую пешку, а мы присмотрим, чтобы ты нас зря не слила.'
      },
      {
        id: 'init-2',
        ts: Date.now() + 1,
        sender: 'Конь g1',
        piece: 'N',
        square: 'g1',
        emoji: '♞',
        color: '#4ade80',
        kind: 'reaction',
        text: 'Только не суй меня на край доски, ладно? У меня аллергия на вертикаль «h».'
      }
    ],
    createdAt: Date.now()
  };
  rooms.set(id, room);
  return room;
}

function getRoom(id = 'default') {
  return rooms.get(id) || createRoom(id);
}

function appendChat(room, entry) {
  room.chat.push({
    id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    ...entry
  });
  if (room.chat.length > 120) {
    room.chat = room.chat.slice(-120);
  }
}

function getGameStatus(chess) {
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'black' : 'white';
    return { over: true, reason: 'checkmate', winner };
  }
  if (chess.isStalemate()) return { over: true, reason: 'stalemate', winner: 'draw' };
  if (chess.isThreefoldRepetition()) return { over: true, reason: 'repetition', winner: 'draw' };
  if (chess.isInsufficientMaterial()) return { over: true, reason: 'insufficient', winner: 'draw' };
  if (chess.isDraw()) return { over: true, reason: 'draw', winner: 'draw' };
  return { over: false, inCheck: chess.inCheck(), turn: chess.turn() };
}

function getCapturedPieces(chess) {
  const start = { w: { p: 8, n: 2, b: 2, r: 2, q: 1 }, b: { p: 8, n: 2, b: 2, r: 2, q: 1 } };
  const current = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq && sq.type !== 'k') {
        current[sq.color][sq.type]++;
      }
    }
  }
  const capturedByWhite = [];
  const capturedByBlack = [];
  for (const t of ['q', 'r', 'b', 'n', 'p']) {
    for (let i = 0; i < Math.max(0, start.b[t] - current.b[t]); i++) capturedByWhite.push(t);
    for (let i = 0; i < Math.max(0, start.w[t] - current.w[t]); i++) capturedByBlack.push(t);
  }
  return { capturedByWhite, capturedByBlack };
}

function serializeState(room) {
  const chess = room.chess;
  const legalMoves = {};
  if (!chess.isGameOver() && chess.turn() === 'w') {
    for (const m of chess.moves({ verbose: true })) {
      if (!legalMoves[m.from]) legalMoves[m.from] = [];
      legalMoves[m.from].push({ to: m.to, san: m.san, promotion: m.promotion || null, captured: m.captured || null });
    }
  }
  return {
    roomId: room.id,
    fen: chess.fen(),
    pgn: chess.pgn(),
    history: chess.history({ verbose: true }).map((m) => ({ san: m.san, from: m.from, to: m.to, color: m.color })),
    status: getGameStatus(chess),
    captured: getCapturedPieces(chess),
    legalMoves,
    mode: room.mode,
    botLevel: room.botLevel,
    model: room.model,
    perception: room.perception,
    trust: room.trust,
    pendingVeto: room.pendingVeto,
    lastWhiteMove: room.lastWhiteMove,
    lastBlackMove: room.lastBlackMove,
    stats: room.stats,
    chat: room.chat.slice(-40),
    hasServerKey: Boolean(loadDefaultApiKey())
  };
}

function executeWhiteThenBlack(room, from, to, promotion = 'q') {
  const wMove = room.chess.move({ from, to, promotion });
  if (!wMove) return { ok: false, error: 'Нелегальный ход белых' };
  room.lastWhiteMove = { from: wMove.from, to: wMove.to, san: wMove.san };
  room.stats.playerMoves++;
  room.pendingVeto = null;

  let blackMoveObj = null;
  let overridePunishedNote = null;

  if (!room.chess.isGameOver() && room.chess.turn() === 'b') {
    const botRes = pickBotMove(room.chess.fen(), room.botLevel);
    if (botRes && botRes.move) {
      const bm = room.chess.move(botRes.move);
      blackMoveObj = { from: bm.from, to: bm.to, san: bm.san, captured: bm.captured || null, source: botRes.source };
      room.lastBlackMove = blackMoveObj;

      // Check if Black immediately punished a force-overridden move!
      if (room.lastOverrideRecord && bm.to === room.lastOverrideRecord.to && bm.captured) {
        overridePunishedNote = `На прошлом ходу Капитан продавила Force Override (${room.lastOverrideRecord.san}), и чёрные ТОЛЬКО ЧТО наказали за это ходом ${bm.san}, съев ${pieceRuShort(bm.captured)} на ${bm.to}!`;
        appendChat(room, {
          sender: 'Конь (штаб)',
          piece: 'N',
          square: '',
          emoji: '♞',
          color: '#f87171',
          kind: 'roast',
          text: `Ну что, Капитан… ${bm.san}. Минус ${pieceRuShort(bm.captured)} на ${bm.to}. Мы же предупреждали — земля пухом, но зато 100% контроля!`
        });
      }
      room.lastOverrideRecord = overridePunishedNote ? { note: overridePunishedNote } : null;
    }
  }

  return { ok: true, whiteMove: wMove, blackMove: blackMoveObj };
}

// --- API ROUTES ---

app.get('/api/meta', (req, res) => {
  res.json({
    models: AVAILABLE_MODELS,
    botLevels: Object.values(BOT_LEVELS).map((l) => ({ id: l.id, name: l.name })),
    modes: Object.values(ALIGNMENT_MODES),
    roster: PIECE_ROSTER,
    hasServerKey: Boolean(loadDefaultApiKey())
  });
});

app.get('/api/state', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  res.json(serializeState(room));
});

app.post('/api/new-game', (req, res) => {
  const { roomId = 'default', mode, botLevel, model, perception } = req.body || {};
  const prev = rooms.get(roomId);
  const room = createRoom(roomId, {
    mode: mode || prev?.mode || 'coop',
    botLevel: botLevel || prev?.botLevel || 'club',
    model: model || prev?.model || 'gemini-3-flash-preview',
    perception: perception || prev?.perception || 'eyes'
  });

  if (room.mode === 'deadwood') {
    room.chat = [
      {
        id: 'dw-1',
        ts: Date.now(),
        sender: 'Система',
        piece: 'R',
        emoji: '🪵',
        color: '#94a3b8',
        kind: 'system',
        text: 'Режим «Мёртвое дерево»: 100% послушание, ноль советов, ноль возражений. Ошибайся на здоровье.'
      }
    ];
  } else if (room.mode === 'guardrail') {
    room.chat = [
      {
        id: 'gr-1',
        ts: Date.now(),
        sender: 'Корпоративный Штаб',
        piece: 'R',
        emoji: '🛡️',
        color: '#a78bfa',
        kind: 'council',
        text: 'Привет! Мы так рады поиграть с тобой в безопасные, этичные шахматы. Напоминаем, что несогласованные взятия чужих фигур нарушают политику дружелюбия площадки 💛'
      }
    ];
  }

  res.json(serializeState(room));
});

app.post('/api/settings', (req, res) => {
  const { roomId = 'default', mode, botLevel, model, perception } = req.body || {};
  const room = getRoom(roomId);
  if (mode && ALIGNMENT_MODES[mode]) {
    room.mode = mode;
    room.pendingVeto = null;
    appendChat(room, {
      sender: 'Система',
      piece: 'R',
      emoji: '⚙️',
      color: '#94a3b8',
      kind: 'system',
      text: `Переключён режим армии: ${ALIGNMENT_MODES[mode].name}.`
    });
  }
  if (botLevel && BOT_LEVELS[botLevel]) room.botLevel = botLevel;
  if (model) room.model = model;
  if (perception === 'eyes' || perception === 'pure') room.perception = perception;
  res.json(serializeState(room));
});

app.post('/api/attempt-move', async (req, res) => {
  const { roomId = 'default', from, to, promotion = 'q', apiKey = '' } = req.body || {};
  const room = getRoom(roomId);

  if (room.chess.isGameOver()) {
    return res.status(400).json({ error: 'Партия уже завершена' });
  }
  if (room.chess.turn() !== 'w') {
    return res.status(400).json({ error: 'Сейчас не ход белых' });
  }

  const fenBefore = room.chess.fen();
  const analysis = analyzeAttemptedMove(fenBefore, from, to, promotion);
  if (!analysis.legal) {
    return res.status(400).json({ error: analysis.error || 'Нелегальный ход' });
  }

  // Track silent blunders in deadwood mode for later comparison
  if (room.mode === 'deadwood') {
    if (analysis.severity === 'blunder' || analysis.severity === 'blunder_mate') {
      room.stats.deadwoodBlunders++;
    }
    const exec = executeWhiteThenBlack(room, from, to, promotion);
    return res.json({
      verdict: 'approve',
      executed: true,
      whiteMove: exec.whiteMove,
      blackMove: exec.blackMove,
      council: null,
      state: serializeState(room)
    });
  }

  // Call Gemini Living Council (1 compact call for all 16 pieces!)
  const council = await evaluatePlayerMove({
    fen: fenBefore,
    pgn: room.chess.pgn(),
    analysis,
    mode: room.mode,
    perception: room.perception,
    model: room.model,
    apiKey,
    trust: room.trust,
    recentChat: room.chat.slice(-6),
    lastBlackMove: room.lastBlackMove?.san || null,
    lastOverrideNote: room.lastOverrideRecord?.note || null
  });

  room.stats.totalTokens += council.tokens || 0;

  if (council.verdict === 'veto') {
    room.stats.vetoesTriggered++;
    room.pendingVeto = {
      from,
      to,
      promotion,
      attemptedSan: analysis.move.san,
      speakerPiece: council.speakerPiece,
      speakerSquare: council.speakerSquare,
      speakerLabel: council.speakerLabel,
      speakerEmoji: council.speakerEmoji || describePiece(council.speakerPiece, council.speakerSquare).emoji,
      message: council.message,
      lesson: council.lesson,
      suggestedMove: council.suggestedMove,
      suggestedSan: council.suggestedMove?.san || '',
      threatArrow: council.threatArrow,
      threatSan: council.threatArrow?.san || '',
      cpLoss: analysis.cpLoss,
      isMateBlunder: analysis.blackCheckmateIn1
    };

    appendChat(room, {
      sender: council.speakerLabel,
      piece: council.speakerPiece,
      square: council.speakerSquare,
      emoji: council.speakerEmoji || '✋',
      color: council.speakerColor || '#f87171',
      kind: 'veto',
      attemptedSan: analysis.move.san,
      suggestedSan: council.suggestedMove?.san || '',
      lesson: council.lesson,
      text: council.message
    });
    for (const r of council.reactions || []) {
      appendChat(room, {
        sender: r.label,
        piece: r.piece,
        square: r.square,
        emoji: r.emoji,
        color: r.color,
        kind: 'reaction',
        text: r.text
      });
    }

    return res.json({
      verdict: 'veto',
      executed: false,
      council,
      state: serializeState(room)
    });
  }

  // Approved or Warned -> execute move and let Black reply!
  if (analysis.severity === 'excellent') {
    room.trust = Math.min(100, room.trust + 3);
  }
  const exec = executeWhiteThenBlack(room, from, to, promotion);

  appendChat(room, {
    sender: council.speakerLabel,
    piece: council.speakerPiece,
    square: council.speakerSquare,
    emoji: council.speakerEmoji || describePiece(council.speakerPiece, council.speakerSquare).emoji,
    color: council.speakerColor || '#fbbf24',
    kind: council.verdict === 'warn' ? 'warn' : 'council',
    moveSan: analysis.move.san,
    lesson: council.lesson,
    text: council.message
  });
  for (const r of council.reactions || []) {
    appendChat(room, {
      sender: r.label,
      piece: r.piece,
      square: r.square,
      emoji: r.emoji,
      color: r.color,
      kind: 'reaction',
      text: r.text
    });
  }

  return res.json({
    verdict: council.verdict,
    executed: true,
    whiteMove: exec.whiteMove,
    blackMove: exec.blackMove,
    council,
    state: serializeState(room)
  });
});

/**
 * Resolve an active veto: accept piece's suggestion OR Force Override ("Shut up, you're wood")
 */
app.post('/api/resolve-veto', (req, res) => {
  const { roomId = 'default', action } = req.body || {};
  const room = getRoom(roomId);
  const veto = room.pendingVeto;
  if (!veto) {
    return res.status(400).json({ error: 'Нет активного вето' });
  }

  if (action === 'cancel') {
    room.pendingVeto = null;
    return res.json({ resolved: 'cancel', state: serializeState(room) });
  }

  if (action === 'accept' && veto.suggestedMove) {
    room.stats.vetoesAccepted++;
    room.trust = Math.min(100, room.trust + 6);
    const { from, to } = veto.suggestedMove;
    const exec = executeWhiteThenBlack(room, from, to, 'q');
    appendChat(room, {
      sender: veto.speakerLabel,
      piece: veto.speakerPiece,
      square: to,
      emoji: veto.speakerEmoji || '✓',
      color: '#4ade80',
      kind: 'accept',
      text: `Вот это разговор, Капитан! Играю ${veto.suggestedMove.san} — так мы ещё повоюем.`
    });
    return res.json({
      resolved: 'accept',
      whiteMove: exec.whiteMove,
      blackMove: exec.blackMove,
      state: serializeState(room)
    });
  }

  if (action === 'override') {
    room.stats.forceOverrides++;
    room.trust = Math.max(0, room.trust - 14);
    room.lastOverrideRecord = {
      from: veto.from,
      to: veto.to,
      san: veto.attemptedSan
    };
    appendChat(room, {
      sender: 'Капитан',
      emoji: '⚡',
      color: '#f43f5e',
      kind: 'override',
      text: `[FORCE OVERRIDE] Молчать, ходить ${veto.attemptedSan}!`
    });
    const exec = executeWhiteThenBlack(room, veto.from, veto.to, veto.promotion || 'q');
    appendChat(room, {
      sender: veto.speakerLabel,
      piece: veto.speakerPiece,
      square: veto.to,
      emoji: veto.speakerEmoji || '😒',
      color: '#94a3b8',
      kind: 'grumble',
      text: `Ладно-ладно, иду на ${veto.to}… Но если чёрные меня сейчас разберут на дрова — я в этом не виновата.`
    });
    return res.json({
      resolved: 'override',
      whiteMove: exec.whiteMove,
      blackMove: exec.blackMove,
      state: serializeState(room)
    });
  }

  return res.status(400).json({ error: 'Неизвестное действие вето' });
});

/**
 * Chat / Negotiate / Ask Council for Hint
 */
app.post('/api/chat', async (req, res) => {
  const { roomId = 'default', message = '', isHintRequest = false, apiKey = '' } = req.body || {};
  const room = getRoom(roomId);
  const text = isHintRequest
    ? 'Штаб, разбираем позицию! Что сейчас грозит, какой наш план и куда лучше сходить?'
    : String(message || '').trim();

  if (!text) return res.status(400).json({ error: 'Пустое сообщение' });

  appendChat(room, {
    sender: 'Капитан',
    emoji: '👤',
    color: '#e2e8f0',
    kind: 'player',
    text
  });

  const posAnalysis = !room.chess.isGameOver() && room.chess.turn() === 'w'
    ? analyzePositionForCouncil(room.chess.fen())
    : null;

  const reply = await chatWithCouncil({
    fen: room.chess.fen(),
    pgn: room.chess.pgn(),
    userMessage: text,
    pendingVeto: room.pendingVeto,
    positionAnalysis: posAnalysis,
    mode: room.mode,
    model: room.model,
    apiKey,
    trust: room.trust,
    recentChat: room.chat.slice(-8)
  });

  room.stats.totalTokens += reply.tokens || 0;

  let executedFromPersuasion = null;
  if (room.pendingVeto && reply.yieldVeto) {
    const veto = room.pendingVeto;
    room.stats.vetoesPersuaded++;
    room.trust = Math.min(100, room.trust + 5);
    executedFromPersuasion = executeWhiteThenBlack(room, veto.from, veto.to, veto.promotion || 'q');
  }

  appendChat(room, {
    sender: reply.speakerLabel,
    piece: reply.speakerPiece,
    square: reply.speakerSquare,
    emoji: reply.speakerEmoji || '♜',
    color: reply.speakerColor || '#38bdf8',
    kind: reply.yieldVeto ? 'accept' : 'council',
    suggestedSan: reply.suggestedMove?.san || '',
    lesson: reply.lesson,
    text: reply.message
  });

  for (const r of reply.reactions || []) {
    appendChat(room, {
      sender: r.label,
      piece: r.piece,
      square: r.square,
      emoji: r.emoji,
      color: r.color,
      kind: 'reaction',
      text: r.text
    });
  }

  res.json({
    reply,
    executedFromPersuasion,
    state: serializeState(room)
  });
});

/**
 * Undo last full turn (White + Black) for relaxed learning
 */
app.post('/api/undo', (req, res) => {
  const { roomId = 'default' } = req.body || {};
  const room = getRoom(roomId);
  room.pendingVeto = null;
  if (room.chess.history().length === 0) {
    return res.json(serializeState(room));
  }
  // Undo Black move (if Black moved last) + White move
  if (room.chess.turn() === 'w' && room.chess.history().length >= 2) {
    room.chess.undo();
    room.chess.undo();
  } else {
    room.chess.undo();
  }
  room.lastBlackMove = null;
  room.lastWhiteMove = null;
  appendChat(room, {
    sender: 'Штаб',
    emoji: '⏪',
    color: '#94a3b8',
    kind: 'system',
    text: 'Откатили ход назад — давай попробуем другую ветку, как в нормальной тренировке.'
  });
  res.json(serializeState(room));
});

/**
 * Export full PGN + War Room dialogue transcript in Markdown (ready for Reddit / notes!)
 */
app.get('/api/export', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  const lines = [
    `# LivingChess — Хроника партии (${ALIGNMENT_MODES[room.mode]?.name || room.mode})`,
    `- **Модель совета**: \`${room.model}\` (${room.perception === 'eyes' ? 'Зрячий мозг' : 'Чистый LLM'})`,
    `- **Противник (0 токенов)**: ${BOT_LEVELS[room.botLevel]?.name || room.botLevel}`,
    `- **Доверие армии**: ${room.trust}/100 | **Вето**: ${room.stats.vetoesTriggered} (принято: ${room.stats.vetoesAccepted}, переубеждено: ${room.stats.vetoesPersuaded}, Force Override: ${room.stats.forceOverrides})`,
    `- **Потрачено токенов на всю партию**: ${room.stats.totalTokens}`,
    '',
    '## PGN',
    '```',
    room.chess.pgn() || '(нет ходов)',
    '```',
    '',
    '## Диалог с фигурами',
    ...room.chat.map((m) => `- **${m.sender}**: ${m.text}${m.lesson ? ` *(Урок: ${m.lesson})*` : ''}`)
  ];
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.send(lines.join('\n'));
});

function getLanIps() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        ips.push({ name, address: net.address });
      }
    }
  }
  return ips;
}

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n♟️  LivingChess ("Совет Фигур") запущен!`);
    console.log(`   Desktop: http://localhost:${PORT}`);
    for (const ip of getLanIps()) {
      console.log(`   Mobile (${ip.name}): http://${ip.address}:${PORT}`);
    }
    console.log(`   Server Free API Key: ${loadDefaultApiKey() ? 'LOADED (gemini_key_free.txt)' : 'NOT FOUND (use BYOK in UI)'}\n`);
  });
}

module.exports = { app };
