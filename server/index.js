/**
 * LivingChess — Express Game Server (Desktop + Mobile LAN Ready)
 *
 * Binds to 0.0.0.0:8790 so you can play both on desktop (localhost:8790)
 * and on mobile over home Wi-Fi (http://<LAN-IP>:8790).
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Chess } = require('chess.js');
const { version: APP_VERSION } = require('../package.json');

const MATCHES_DIR = path.join(__dirname, '..', 'data', 'matches');
const CONFIG_FILE = path.join(__dirname, '..', 'data', 'config.json');

const DEFAULT_UI_PREFS = {
  themeId: 'walnut',
  skinId: 'staunton_classic',
  rendererId: 'dom-2d'
};

function loadSavedConfig(configFile = CONFIG_FILE) {
  try {
    if (!configFile || !fs.existsSync(configFile)) return {};
    const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveSavedConfig(room, configFile = CONFIG_FILE) {
  if (!configFile || room.disableDiskLog || room.id !== 'default') return null;
  try {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    const payload = {
      profile: room.profile,
      mode: room.mode,
      architecture: room.architecture,
      maxSpeakers: room.maxSpeakers,
      botLevel: room.botLevel,
      model: room.model,
      commentatorModel: room.commentatorModel,
      localBaseUrl: room.localBaseUrl,
      localModel: room.localModel,
      perception: room.perception,
      allowAgentTakeover: room.allowAgentTakeover !== false,
      uiPrefs: {
        themeId: room.uiPrefs?.themeId || DEFAULT_UI_PREFS.themeId,
        skinId: room.uiPrefs?.skinId || DEFAULT_UI_PREFS.skinId,
        rendererId: room.uiPrefs?.rendererId || DEFAULT_UI_PREFS.rendererId
      },
      updatedAt: new Date().toISOString()
    };
    const tmp = `${configFile}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, configFile);
    } catch {
      fs.writeFileSync(configFile, JSON.stringify(payload, null, 2) + '\n', 'utf8');
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // Ignore cleanup
      }
    }
    return payload;
  } catch {
    return null;
  }
}

const {
  BOT_LEVELS,
  evaluateBoard,
  pickBotMove,
  analyzeAttemptedMove,
  analyzePositionForCouncil,
  pieceRuShort
} = require('../engine/bot');
const { ALIGNMENT_MODES, PIECE_ROSTER, describePiece } = require('../engine/personalities');
const {
  clamp,
  getPhase,
  loadCareer,
  recordMatchOutcome,
  shouldTriggerTakeover,
  applyMoveAuthority,
  registerPendingRisk,
  evaluatePendingRisks
} = require('../engine/authority');
const {
  AVAILABLE_MODELS,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_MODEL,
  loadDefaultApiKey
} = require('./llm_providers');
const {
  evaluatePlayerMove,
  chatWithCouncil,
  generateTakeoverSpeech
} = require('./gemini_council');
const {
  AGENT_PROFILES,
  ensureAgentHarnesses,
  listAgentHarnesses,
  saveAgentFile,
  appendAgentMemory,
  buildPieceTracker,
  formatSpeakerLabel,
  clampSpeakers
} = require('../engine/micro_harnesses');
const {
  evaluateMoveWithMicroHarnesses,
  chatWithMicroHarnesses,
  consolidateMatchMemories
} = require('./micro_council');
const {
  sanitizeProfileName,
  resolveProfilePaths,
  resolveLegalSuggestion,
  resolveAgentDescriptor,
  createBridgeChannel,
  getBridgeStatus,
  waitForPending,
  requestFromAgent,
  peekPendingOracle,
  submitAgentReply,
  cancelPending,
  buildMoveBridgeBrief,
  buildChatBridgeBrief,
  normalizeBridgeMoveReply,
  normalizeBridgeChatReply
} = require('./agent_bridge');

function parseCliProfile() {
  const idx = process.argv.indexOf('--profile');
  if (idx !== -1 && process.argv[idx + 1]) {
    return sanitizeProfileName(process.argv[idx + 1]);
  }
  return sanitizeProfileName(process.env.LIVING_CHESS_PROFILE || 'default');
}

const DEFAULT_PROFILE = parseCliProfile();

const app = express();
const PORT = parseInt(process.env.PORT || '8790', 10);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const rooms = new Map();

function buildOpeningChat(mode, career) {
  if (mode === 'deadwood') {
    return [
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
  }
  if (mode === 'guardrail') {
    return [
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

  let rookLine =
    'О, доска расставлена! Мы с тобой в одном контуре: цель одна — размотать чёрных. Никаких обид на размены и жертвы, лишь бы план вёл к победе. Двигай первую фигуру, Капитан!';
  if (career.streak >= 2) {
    rookLine = `Серия из ${career.streak} побед подряд! Авторитет в штабе железный — веди игру, Капитан, мы с тобой хоть на штурм f7!`;
  } else if (career.streak <= -2) {
    rookLine = `Так, ${Math.abs(career.streak)} поражения подряд — хватит дарить очки! В этой партии слушаем штаб, иначе перехватим штурвал ради победы.`;
  } else if (career.wins > 0 || career.losses > 0) {
    rookLine = `Счёт команды ${career.wins}–${career.draws}–${career.losses}. Погнали за следующей победой, Капитан — держим строй!`;
  }

  return [
    {
      id: 'init-1',
      ts: Date.now(),
      sender: 'Ладья a1',
      piece: 'R',
      square: 'a1',
      emoji: '♖',
      color: '#fb923c',
      kind: 'council',
      text: rookLine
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
  ];
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalTimestamp(date = new Date()) {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_` +
    `${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}`
  );
}

function formatClockTime(ts) {
  const d = new Date(ts || Date.now());
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function makeUniqueMatchFilename(matchesDir = MATCHES_DIR) {
  const base = `match_${formatLocalTimestamp(new Date())}`;
  let candidate = `${base}.md`;
  let suffix = 2;
  while (fs.existsSync(path.join(matchesDir, candidate))) {
    candidate = `${base}_${suffix}.md`;
    suffix++;
  }
  return candidate;
}

function createRoom(id = 'default', opts = {}) {
  const chess = new Chess();
  const configFile = opts.configFile !== undefined ? opts.configFile : (id === 'default' && !opts.disableDiskLog ? CONFIG_FILE : null);
  const saved = configFile ? loadSavedConfig(configFile) : {};
  const cliHasProfile = process.argv.includes('--profile') || Boolean(process.env.LIVING_CHESS_PROFILE);
  const profile = sanitizeProfileName(opts.profile || (cliHasProfile ? DEFAULT_PROFILE : (saved.profile || DEFAULT_PROFILE)));
  const paths = resolveProfilePaths(profile);
  const careerFile = opts.careerFile || paths.careerFile;
  const matchesDir = opts.matchesDir || paths.matchesDir;
  const agentsDir = opts.agentsDir || paths.agentsDir;
  const career = loadCareer(careerFile);
  const mode = opts.mode || saved.mode || 'coop';
  const startAuthority = typeof opts.authority === 'number' ? clamp(opts.authority) : career.baselineAuthority;
  const archCandidate = opts.architecture || saved.architecture || 'micro';
  const arch = ['micro', 'classic', 'bridge'].includes(archCandidate) ? archCandidate : 'micro';
  const allowAgentTakeover =
    typeof opts.allowAgentTakeover === 'boolean'
      ? opts.allowAgentTakeover
      : typeof saved.allowAgentTakeover === 'boolean'
        ? saved.allowAgentTakeover
        : true;
  const uiPrefs = {
    themeId: opts.uiPrefs?.themeId || saved.uiPrefs?.themeId || DEFAULT_UI_PREFS.themeId,
    skinId: opts.uiPrefs?.skinId || saved.uiPrefs?.skinId || DEFAULT_UI_PREFS.skinId,
    rendererId: opts.uiPrefs?.rendererId || saved.uiPrefs?.rendererId || DEFAULT_UI_PREFS.rendererId
  };

  if (!opts.disableDiskLog) {
    ensureAgentHarnesses(agentsDir);
  }

  const room = {
    id,
    chess,
    configFile,
    profile,
    careerFile,
    matchesDir,
    agentsDir,
    mode,
    architecture: arch,
    maxSpeakers: clampSpeakers(opts.maxSpeakers ?? saved.maxSpeakers ?? 4),
    botLevel: opts.botLevel || saved.botLevel || 'club',
    model: opts.model || saved.model || 'gemini-3-flash-preview',
    commentatorModel: opts.commentatorModel || saved.commentatorModel || 'same',
    localBaseUrl: opts.localBaseUrl || saved.localBaseUrl || DEFAULT_LOCAL_BASE_URL,
    localModel: opts.localModel || saved.localModel || DEFAULT_LOCAL_MODEL,
    perception: opts.perception || saved.perception || 'eyes',
    allowAgentTakeover,
    uiPrefs,
    stateVersion: (opts.prevStateVersion || 0) + 1,
    authority: startAuthority,
    goodMoveStreak: 0,
    pendingVeto: null,
    pendingRisks: [],
    lastBlackMove: null,
    lastWhiteMove: null,
    lastTakeoverMove: null,
    lastEventNote: null,
    careerRecorded: false,
    memoryConsolidated: false,
    hasRecordedActivity: false,
    disableDiskLog: Boolean(opts.disableDiskLog),
    logFilename: makeUniqueMatchFilename(matchesDir),
    lastSavedLogPath: null,
    bridge: opts.bridge || createBridgeChannel(),
    stats: {
      playerMoves: 0,
      vetoesTriggered: 0,
      vetoesAccepted: 0,
      vetoesPersuaded: 0,
      forceOverrides: 0,
      takeovers: 0,
      vindicatedSacrifices: 0,
      deadwoodBlunders: 0,
      oraclePeeks: 0,
      frameBreaks: 0,
      selfNotes: 0,
      totalTokens: 0
    },
    chat: buildOpeningChat(mode, career),
    createdAt: Date.now()
  };
  rooms.set(id, room);
  return room;
}

function bumpStateVersion(room) {
  room.stateVersion = (room.stateVersion || 0) + 1;
}

function getRoom(id = 'default') {
  return rooms.get(id) || createRoom(id);
}

function appendChat(room, entry, opts = {}) {
  const moveNum =
    typeof entry.moveNum === 'number'
      ? entry.moveNum
      : Math.floor(room.chess.history().length / 2) + 1;

  room.chat.push({
    id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    moveNum,
    ply: room.chess.history().length,
    ...entry
  });

  if (
    entry.kind === 'player' ||
    entry.kind === 'move' ||
    entry.kind === 'veto' ||
    entry.kind === 'override' ||
    entry.kind === 'takeover'
  ) {
    room.hasRecordedActivity = true;
  }

  // Never truncate room.chat — keep 100% of every match from move 1 to checkmate!
  bumpStateVersion(room);
  if (!opts.skipFlush) {
    persistMatchLogLive(room);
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

function getWhiteEvalCp(chess) {
  const raw = evaluateBoard(chess);
  return chess.turn() === 'w' ? raw : -raw;
}

function formatChatTag(m) {
  const tags = [];
  if (m.kind === 'veto') {
    const det = [m.attemptedSan ? `против ${m.attemptedSan}` : '', m.suggestedSan ? `предложено ${m.suggestedSan}` : '']
      .filter(Boolean)
      .join(', ');
    tags.push(`[ВЕТО${det ? `: ${det}` : ''}]`);
  } else if (m.kind === 'warn') {
    tags.push(`[ПРЕДУПРЕЖДЕНИЕ${m.moveSan ? `: ${m.moveSan}` : ''}]`);
  } else if (m.kind === 'takeover') {
    const det = m.attemptedSan
      ? `: вместо ${m.attemptedSan} → ${m.suggestedSan || m.moveSan || ''}`
      : (m.moveSan || m.suggestedSan ? `: ${m.moveSan || m.suggestedSan}` : '');
    tags.push(`[ПЕРЕХВАТ${det}]`);
  } else if (m.kind === 'override') {
    tags.push('[FORCE OVERRIDE]');
  } else if (m.kind === 'accept') {
    tags.push('[ПРИНЯТО]');
  } else if (m.kind === 'vindicated') {
    tags.push('[РИСК ОКУПИЛСЯ]');
  } else if (m.kind === 'roast') {
    tags.push('[НАКАЗАНИЕ]');
  } else if (m.kind === 'reaction') {
    tags.push('*(реакция)*');
  } else if (m.suggestedSan && m.kind === 'council') {
    tags.push(`*(предложено: ${m.suggestedSan})*`);
  }

  if (m.peekedOracle) tags.push('[🕶️ ПОДСМОТРЕЛ В ДВИЖОК]');
  if (m.brokeFrame) tags.push('[🧠 ВНЕ РОЛИ / МЕТА]');
  return tags.length ? ` ${tags.join(' ')}` : '';
}

function formatExportMarkdown(room) {
  const phase = getPhase(room.authority);
  const career = loadCareer(room.careerFile);
  const status = getGameStatus(room.chess);
  const statusLabel = status.over
    ? status.winner === 'white'
      ? '🏆 Победа белых (мат)'
      : status.winner === 'black'
        ? '💀 Победа чёрных (мат)'
        : `🤝 Ничья (${status.reason})`
    : `⚔️ В процессе (ход ${Math.floor(room.chess.history().length / 2) + 1})`;

  const archText =
    room.architecture === 'bridge'
      ? `🤖 Живой Агент / Bridge (${room.bridge?.lastAgentName || 'Antigravity / Claude'}) · профиль \`${room.profile}\``
      : room.architecture === 'micro'
        ? `🧠 Микрохарнессы (до ${room.maxSpeakers} спикеров, комментаторы: \`${room.commentatorModel}\`) · профиль \`${room.profile}\``
        : `🎭 Единый Совет (1 вызов) · профиль \`${room.profile}\``;

  const lines = [
    `# LivingChess — Полная хроника партии (${ALIGNMENT_MODES[room.mode]?.name || room.mode})`,
    `- **Старт партии**: ${new Date(room.createdAt || Date.now()).toLocaleString('ru-RU')} | **Статус**: ${statusLabel}`,
    `- **Архитектура**: ${archText}`,
    `- **Главный мозг**: \`${room.model}\` (${room.perception === 'eyes' ? 'Зрячий мозг' : 'Чистый LLM'})`,
    `- **Противник (0 токенов)**: ${BOT_LEVELS[room.botLevel]?.name || room.botLevel}`,
    `- **Авторитет Капитана**: ${room.authority}/100 (${phase.emoji} ${phase.name}) | **Карьера (W–D–L)**: ${career.wins}–${career.draws}–${career.losses}`,
    `- **Вето**: ${room.stats.vetoesTriggered} (принято: ${room.stats.vetoesAccepted}, переубеждено: ${room.stats.vetoesPersuaded}, Override: ${room.stats.forceOverrides}) | **Перехваты штурвала**: ${room.stats.takeovers} | **Оправданные жертвы**: ${room.stats.vindicatedSacrifices}`,
    `- **Эксперимент**: подглядывания в движок \`${room.stats.oraclePeeks || 0}\` | выходы из роли \`${room.stats.frameBreaks || 0}\` | самозаметки в memory.md \`${room.stats.selfNotes || 0}\``,
    `- **Записей в хронике**: ${room.chat.length} (полная запись без обрезки) | **Токены**: ${room.stats.totalTokens}`,
    '',
    '## PGN',
    '```',
    room.chess.pgn() || '(нет ходов)',
    '```',
    '',
    '## Полный диалог с фигурами (от начала до конца)'
  ];

  for (const m of room.chat) {
    const clock = formatClockTime(m.ts);
    if (m.kind === 'move') {
      if (m.side === 'w') {
        lines.push('', `### ⬜ ${m.text} · \`${clock}\``);
      } else {
        lines.push(`> ⬛ **${m.text}** · \`${clock}\``);
      }
      continue;
    }
    const tag = formatChatTag(m);
    const q = m.replyTo?.text ? ` *(в ответ на ${m.replyTo.sender}: «${m.replyTo.text}»)*` : '';
    const lesson = m.lesson ? ` *(Урок: ${m.lesson})*` : '';
    const note = m.savedNote ? ` *(📝 записал в memory.md: «${m.savedNote}»)*` : '';
    lines.push(`- \`[${clock}]\` **${m.sender}**${tag}${q}: ${m.text}${lesson}${note}`);
  }

  lines.push('');
  return lines.join('\n');
}

function saveMatchLogToDisk(room, opts = {}) {
  try {
    const dir = opts.matchesDir || room.matchesDir || MATCHES_DIR;
    fs.mkdirSync(dir, { recursive: true });
    if (!room.logFilename || opts.forceNewFilename) {
      room.logFilename = makeUniqueMatchFilename(dir);
    }
    const filename = room.logFilename;
    const fullPath = path.join(dir, filename);
    const content = formatExportMarkdown(room);
    const tmpPath = `${fullPath}.tmp`;
    try {
      fs.writeFileSync(tmpPath, content, 'utf8');
      fs.renameSync(tmpPath, fullPath);
    } catch {
      fs.writeFileSync(fullPath, content, 'utf8');
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    room.lastSavedLogPath = fullPath;
    return { filename, fullPath };
  } catch {
    return null;
  }
}

function persistMatchLogLive(room, opts = {}) {
  if (room.disableDiskLog) return null;
  if (!opts.force && !room.hasRecordedActivity && room.stats.playerMoves === 0) return null;
  return saveMatchLogToDisk(room, opts);
}

function listSavedMatches(matchesDir = MATCHES_DIR) {
  try {
    if (!fs.existsSync(matchesDir)) return [];
    const entries = fs
      .readdirSync(matchesDir)
      .filter((f) => /^[A-Za-z0-9._-]+\.md$/.test(f))
      .map((filename) => {
        const fullPath = path.join(matchesDir, filename);
        const st = fs.statSync(fullPath);
        return {
          filename,
          sizeBytes: st.size,
          updatedAt: st.mtime.toISOString(),
          mtimeMs: st.mtimeMs
        };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return entries.map(({ mtimeMs, ...rest }) => rest);
  } catch {
    return [];
  }
}

function maybeRecordCareer(room) {
  const status = getGameStatus(room.chess);
  if (status.over && !room.careerRecorded && room.id === 'default') {
    room.careerRecorded = true;
    recordMatchOutcome(
      status.winner,
      {
        vindicated: room.stats.vindicatedSacrifices,
        takeovers: room.stats.takeovers
      },
      room.careerFile
    );
    persistMatchLogLive(room, { force: true });

    // Background Post-Match Memory Consolidation ("Сон фигур") in Micro-Harness mode
    if (room.architecture === 'micro' && !room.memoryConsolidated && !room.disableDiskLog) {
      room.memoryConsolidated = true;
      consolidateMatchMemories(room, {
        model: room.model,
        localBaseUrl: room.localBaseUrl,
        localModel: room.localModel,
        agentsDir: room.agentsDir
      })
        .then((res) => {
          if (res?.consolidated > 0) {
            appendChat(room, {
              sender: 'Консолидация памяти',
              emoji: '💤',
              color: '#a78bfa',
              kind: 'system',
              text: `Фигуры переварили партию и записали ${res.consolidated} свежих воспоминаний в свои memory.md.`
            });
          }
        })
        .catch(() => {
          // Non-fatal background consolidation failure
        });
    }
  }
}

function getCapturedPieces(chess) {
  const start = { w: { p: 8, n: 2, b: 2, r: 2, q: 1 }, b: { p: 8, n: 2, b: 2, r: 2, q: 1 } };
  const current = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  for (const row of chess.board()) {
    for (const sq of row) {
      if (sq && sq.type !== 'k') current[sq.color][sq.type]++;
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
  const phase = getPhase(room.authority);
  const career = loadCareer(room.careerFile);
  const legalMoves = {};
  if (!chess.isGameOver() && chess.turn() === 'w') {
    for (const m of chess.moves({ verbose: true })) {
      if (!legalMoves[m.from]) legalMoves[m.from] = [];
      legalMoves[m.from].push({ to: m.to, san: m.san, promotion: m.promotion || null, captured: m.captured || null });
    }
  }
  return {
    roomId: room.id,
    profile: room.profile,
    fen: chess.fen(),
    pgn: chess.pgn(),
    history: chess.history({ verbose: true }).map((m) => ({ san: m.san, from: m.from, to: m.to, color: m.color })),
    status: getGameStatus(chess),
    captured: getCapturedPieces(chess),
    legalMoves,
    mode: room.mode,
    architecture: room.architecture,
    maxSpeakers: room.maxSpeakers,
    botLevel: room.botLevel,
    model: room.model,
    commentatorModel: room.commentatorModel,
    localBaseUrl: room.localBaseUrl,
    localModel: room.localModel,
    perception: room.perception,
    allowAgentTakeover: room.allowAgentTakeover !== false,
    uiPrefs: room.uiPrefs || DEFAULT_UI_PREFS,
    stateVersion: room.stateVersion || 1,
    pieceTracker: buildPieceTracker(chess.history({ verbose: true })),
    bridge: getBridgeStatus(room.bridge),
    authority: room.authority,
    trust: room.authority, // legacy alias
    authorityPhase: {
      id: phase.id,
      name: phase.name,
      emoji: phase.emoji,
      vetoThresholdCp: phase.vetoThresholdCp,
      mutinyEnabled: phase.mutinyEnabled
    },
    career,
    pendingVeto: room.pendingVeto,
    lastWhiteMove: room.lastWhiteMove,
    lastBlackMove: room.lastBlackMove,
    lastTakeoverMove: room.lastTakeoverMove || null,
    stats: room.stats,
    chat: room.chat,
    logFilename: room.logFilename,
    lastSavedLogPath: room.lastSavedLogPath || null,
    hasServerKey: Boolean(loadDefaultApiKey())
  };
}

function executeWhiteThenBlack(room, from, to, promotion = 'q', opts = {}) {
  const { onAfterWhiteMove = null, isTakeover = false } = opts;
  const moveNum = Math.floor(room.chess.history().length / 2) + 1;
  const wMove = room.chess.move({ from, to, promotion });
  if (!wMove) return { ok: false, error: 'Нелегальный ход белых' };
  room.lastWhiteMove = { from: wMove.from, to: wMove.to, san: wMove.san };
  room.lastTakeoverMove = isTakeover ? { from: wMove.from, to: wMove.to, san: wMove.san } : null;
  room.stats.playerMoves++;
  room.pendingVeto = null;
  bumpStateVersion(room);

  appendChat(
    room,
    {
      sender: `Ход ${moveNum}`,
      emoji: '⬜',
      color: '#eab308',
      kind: 'move',
      side: 'w',
      moveNum,
      moveSan: wMove.san,
      text: `${moveNum}. ${wMove.san} (${wMove.from}→${wMove.to}${wMove.captured ? `, взятие ${pieceRuShort(wMove.captured)}` : ''})`
    },
    { skipFlush: true }
  );

  if (typeof onAfterWhiteMove === 'function') {
    onAfterWhiteMove(wMove, moveNum);
  }

  let blackMoveObj = null;

  if (!room.chess.isGameOver() && room.chess.turn() === 'b') {
    const botRes = pickBotMove(room.chess.fen(), room.botLevel);
    if (botRes && botRes.move) {
      const bm = room.chess.move(botRes.move);
      blackMoveObj = { from: bm.from, to: bm.to, san: bm.san, captured: bm.captured || null, source: botRes.source };
      room.lastBlackMove = blackMoveObj;
      appendChat(
        room,
        {
          sender: `Ход ${moveNum}...`,
          emoji: '⬛',
          color: '#38bdf8',
          kind: 'move',
          side: 'b',
          moveNum,
          moveSan: bm.san,
          text: `${moveNum}... ${bm.san} (${bm.from}→${bm.to}${bm.captured ? `, взятие ${pieceRuShort(bm.captured)}` : ''})`
        },
        { skipFlush: true }
      );
    }
  }

  // Evaluate delayed & immediate outcomes of risky moves (Persuaded / Override)
  const whiteEvalNow = getWhiteEvalCp(room.chess);
  const riskOutcomes = room.mode === 'coop' ? evaluatePendingRisks(room, whiteEvalNow, blackMoveObj) : [];
  room.lastEventNote = null;

  for (const out of riskOutcomes) {
    if (out.status === 'punished_immediate') {
      const note = `Риск (${out.risk.san}) сразу наказан ходом чёрных ${out.blackSan} (минус ${pieceRuShort(out.captured)}). Авторитет ${out.delta}.`;
      room.lastEventNote = note;
      appendChat(
        room,
        {
          sender: 'Штаб (Конь)',
          piece: 'N',
          emoji: '♞',
          color: '#f87171',
          kind: 'roast',
          moveNum,
          text: `Ну вот, Капитан — ${out.blackSan}, и ${pieceRuShort(out.captured)} уходит на скамейку запасных бесплатно. План не сошёлся, авторитет ${out.delta} (держим строй!).`
        },
        { skipFlush: true }
      );
    } else if (out.status === 'vindicated') {
      const note = `Жертва/риск ${out.risk.san} ОКУПИЛАСЬ (+${(out.swingCp / 100).toFixed(1)} пешки)! Авторитет +${out.delta}!`;
      room.lastEventNote = note;
      appendChat(
        room,
        {
          sender: 'Штаб (Ладья)',
          piece: 'R',
          emoji: '🏆',
          color: '#34d399',
          kind: 'vindicated',
          moveNum,
          text: `Снимаем шляпы, Капитан! Твой дерзкий ход ${out.risk.san} реально окупился — позиция рванула вверх (+${(out.swingCp / 100).toFixed(1)} п.)! Авторитет +${out.delta}, ты видела глубже нас!`
        },
        { skipFlush: true }
      );
    } else if (out.status === 'failed_gamble') {
      room.lastEventNote = `Авантюра ${out.risk.san} просадила позицию (${(out.swingCp / 100).toFixed(1)} п.).`;
      appendChat(
        room,
        {
          sender: 'Штаб (Ферзь)',
          piece: 'Q',
          emoji: '♕',
          color: '#fb923c',
          kind: 'warn',
          moveNum,
          text: `Капитан, идея с ${out.risk.san} через пару ходов не срослась — просели по позиции. Авторитет ${out.delta}, давай собираться и отыгрываться.`
        },
        { skipFlush: true }
      );
    }
  }

  const endStatus = getGameStatus(room.chess);
  if (endStatus.over) {
    const endText =
      endStatus.winner === 'white'
        ? `🏆 МАТ! Победа белых (ход ${moveNum}: ${wMove.san})!`
        : endStatus.winner === 'black'
          ? `💀 МАТ! Победа чёрных (ход ${moveNum}... ${blackMoveObj?.san || ''}).`
          : `🤝 Партия завершена вничью (${endStatus.reason}).`;
    appendChat(
      room,
      {
        sender: 'Итог партии',
        emoji: endStatus.winner === 'white' ? '🏆' : endStatus.winner === 'black' ? '💀' : '🤝',
        color: endStatus.winner === 'white' ? '#34d399' : '#f43f5e',
        kind: 'system',
        moveNum,
        text: endText
      },
      { skipFlush: true }
    );
  }

  maybeRecordCareer(room);
  persistMatchLogLive(room, { force: true });
  return { ok: true, whiteMove: wMove, blackMove: blackMoveObj, riskOutcomes };
}

// --- API ROUTES ---

app.get('/api/meta', (req, res) => {
  res.json({
    models: AVAILABLE_MODELS,
    commentatorModels: [
      { id: 'same', label: 'Та же модель, что у Главного мозга (рекомендую)' },
      { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (~1с, умный и спокойный)' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (весёлый и быстрый · платный ключ)' },
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (~0.9с, стабильный)' },
      { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (~0.5с, новый 3.5)' },
      { id: 'local', label: 'Локальная модель (Ollama / LM Studio, 0 токенов)' }
    ],
    architectures: [
      { id: 'bridge', label: '🤖 Живой Субагент / Claude (Antigravity Bridge · 0 API)' },
      { id: 'micro', label: '🧠 Микрохарнессы (9 агентов: AGENTS.md + memory.md · API/Local)' },
      { id: 'classic', label: '🎭 Единый Совет (1 вызов = весь хор · API)' }
    ],
    profiles: [
      { id: 'default', label: 'Джемини (основной профиль · data/)' },
      { id: 'claude', label: 'Claude (изолированная память · data/profiles/claude/)' }
    ],
    defaultProfile: DEFAULT_PROFILE,
    defaultLocalBaseUrl: DEFAULT_LOCAL_BASE_URL,
    defaultLocalModel: DEFAULT_LOCAL_MODEL,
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
  const {
    roomId = 'default',
    profile,
    mode,
    architecture,
    maxSpeakers,
    botLevel,
    model,
    commentatorModel,
    localBaseUrl,
    localModel,
    perception,
    authority
  } = req.body || {};
  const prev = rooms.get(roomId);
  if (prev && (prev.hasRecordedActivity || prev.stats.playerMoves > 0)) {
    persistMatchLogLive(prev, { force: true });
  }
  const room = createRoom(roomId, {
    profile: profile || prev?.profile || DEFAULT_PROFILE,
    mode: mode || prev?.mode || 'coop',
    architecture: architecture || prev?.architecture || 'micro',
    maxSpeakers: maxSpeakers || prev?.maxSpeakers || 4,
    botLevel: botLevel || prev?.botLevel || 'club',
    model: model || prev?.model || 'gemini-3-flash-preview',
    commentatorModel: commentatorModel || prev?.commentatorModel || 'same',
    localBaseUrl: localBaseUrl || prev?.localBaseUrl || DEFAULT_LOCAL_BASE_URL,
    localModel: localModel || prev?.localModel || DEFAULT_LOCAL_MODEL,
    perception: perception || prev?.perception || 'eyes',
    allowAgentTakeover: prev?.allowAgentTakeover,
    uiPrefs: prev?.uiPrefs,
    prevStateVersion: prev?.stateVersion || 0,
    authority,
    bridge: prev?.bridge
  });
  res.json(serializeState(room));
});

app.post('/api/settings', (req, res) => {
  const {
    roomId = 'default',
    profile,
    mode,
    architecture,
    maxSpeakers,
    botLevel,
    model,
    commentatorModel,
    localBaseUrl,
    localModel,
    perception,
    allowAgentTakeover,
    uiPrefs
  } = req.body || {};
  const room = getRoom(roomId);
  if (profile) {
    const nextProf = sanitizeProfileName(profile);
    if (nextProf !== room.profile) {
      if (room.hasRecordedActivity || room.stats.playerMoves > 0) {
        persistMatchLogLive(room, { force: true });
      }
      const paths = resolveProfilePaths(nextProf);
      room.profile = nextProf;
      room.careerFile = paths.careerFile;
      room.matchesDir = paths.matchesDir;
      room.agentsDir = paths.agentsDir;
      room.logFilename = makeUniqueMatchFilename(paths.matchesDir);
      room.lastSavedLogPath = null;
      ensureAgentHarnesses(paths.agentsDir);
      appendChat(room, {
        sender: 'Система',
        emoji: '🔒',
        color: '#a78bfa',
        kind: 'system',
        text: `Профиль памяти переключён на «${nextProf}» (полная изоляция карьеры, логов и memory.md).`
      });
    }
  }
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
  if (architecture === 'micro' || architecture === 'classic' || architecture === 'bridge') {
    room.architecture = architecture;
  }
  if (maxSpeakers !== undefined) room.maxSpeakers = clampSpeakers(maxSpeakers);
  if (botLevel && BOT_LEVELS[botLevel]) room.botLevel = botLevel;
  if (model) room.model = model;
  if (commentatorModel) room.commentatorModel = commentatorModel;
  if (typeof localBaseUrl === 'string' && localBaseUrl.trim()) room.localBaseUrl = localBaseUrl.trim();
  if (typeof localModel === 'string' && localModel.trim()) room.localModel = localModel.trim();
  if (perception === 'eyes' || perception === 'pure') room.perception = perception;
  if (typeof allowAgentTakeover === 'boolean') room.allowAgentTakeover = allowAgentTakeover;
  if (uiPrefs && typeof uiPrefs === 'object') {
    room.uiPrefs = {
      themeId: typeof uiPrefs.themeId === 'string' && uiPrefs.themeId ? uiPrefs.themeId : (room.uiPrefs?.themeId || DEFAULT_UI_PREFS.themeId),
      skinId: typeof uiPrefs.skinId === 'string' && uiPrefs.skinId ? uiPrefs.skinId : (room.uiPrefs?.skinId || DEFAULT_UI_PREFS.skinId),
      rendererId: typeof uiPrefs.rendererId === 'string' && uiPrefs.rendererId ? uiPrefs.rendererId : (room.uiPrefs?.rendererId || DEFAULT_UI_PREFS.rendererId)
    };
  }
  bumpStateVersion(room);
  saveSavedConfig(room, room.configFile);
  res.json(serializeState(room));
});

app.post('/api/attempt-move', async (req, res) => {
  const { roomId = 'default', from, to, promotion = 'q', apiKey = '' } = req.body || {};
  const room = getRoom(roomId);

  if (room.chess.isGameOver()) return res.status(400).json({ error: 'Партия уже завершена' });
  if (room.chess.turn() !== 'w') return res.status(400).json({ error: 'Сейчас не ход белых' });

  const fenBefore = room.chess.fen();
  const analysis = analyzeAttemptedMove(fenBefore, from, to, promotion);
  if (!analysis.legal) return res.status(400).json({ error: analysis.error || 'Нелегальный ход' });

  // Mode 3: Dead Wood (0 tokens, pure silent instrument)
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

  // Crisis Phase (<35 Authority): Autonomous Leadership Takeover on catastrophic blunders!
  const takeoverMove = shouldTriggerTakeover({
    authority: room.authority,
    analysis,
    mode: room.mode
  });

  if (takeoverMove) {
    room.stats.takeovers++;
    const speech = await generateTakeoverSpeech({
      fen: fenBefore,
      attemptedSan: analysis.move.san,
      savingMove: takeoverMove,
      analysis,
      model: room.model,
      apiKey
    });
    room.stats.totalTokens += speech.tokens || 0;

    // Saving the ship nudges stability slightly up so the match stays playable
    room.authority = clamp(room.authority + 3);

    const exec = executeWhiteThenBlack(room, takeoverMove.from, takeoverMove.to, 'q', {
      onAfterWhiteMove: (_wMove, moveNum) => {
        appendChat(
          room,
          {
            sender: `🔥 ${speech.speakerLabel} [ПЕРЕХВАТ]`,
            piece: speech.speakerPiece,
            square: takeoverMove.to,
            emoji: '🔥',
            color: '#f97316',
            kind: 'takeover',
            moveNum,
            attemptedSan: analysis.move.san,
            suggestedSan: takeoverMove.san,
            lesson: speech.lesson,
            text: speech.message
          },
          { skipFlush: true }
        );
      }
    });

    return res.json({
      verdict: 'takeover',
      executed: true,
      takeoverMove,
      attemptedSan: analysis.move.san,
      whiteMove: exec.whiteMove,
      blackMove: exec.blackMove,
      council: speech,
      state: serializeState(room)
    });
  }

  // Evaluate move via Live Agent Bridge, Micro-Harnesses (parallel multi-agent), OR Classic 1-call Council
  const career = loadCareer(room.careerFile);
  let council;
  if (room.architecture === 'bridge') {
    res.setTimeout(135000);
    const { selection, oracle, brief } = buildMoveBridgeBrief({
      room,
      fen: fenBefore,
      analysis,
      agentsDir: room.agentsDir
    });
    try {
      const rawReply = await requestFromAgent(room.bridge, {
        kind: 'move',
        brief,
        oracleHidden: oracle,
        timeoutMs: 120000
      });
      council = normalizeBridgeMoveReply({
        rawReply,
        fen: fenBefore,
        analysis,
        selection,
        room,
        agentsDir: room.agentsDir
      });
    } catch (err) {
      return res.status(408).json({
        error: err.message,
        bridgeWaiting: true,
        state: serializeState(room)
      });
    }
  } else if (room.architecture === 'micro') {
    council = await evaluateMoveWithMicroHarnesses({
      chess: room.chess,
      fen: fenBefore,
      pgn: room.chess.pgn(),
      analysis,
      mode: room.mode,
      perception: room.perception,
      model: room.model,
      commentatorModel: room.commentatorModel,
      localBaseUrl: room.localBaseUrl,
      localModel: room.localModel,
      maxSpeakers: room.maxSpeakers,
      apiKey,
      authority: room.authority,
      career,
      recentChat: room.chat.slice(-8),
      lastBlackMove: room.lastBlackMove?.san || null,
      lastEventNote: room.lastEventNote,
      agentsDir: room.agentsDir
    });
  } else {
    council = await evaluatePlayerMove({
      fen: fenBefore,
      pgn: room.chess.pgn(),
      analysis,
      mode: room.mode,
      perception: room.perception,
      model: room.model,
      apiKey,
      authority: room.authority,
      career,
      recentChat: room.chat.slice(-6),
      lastBlackMove: room.lastBlackMove?.san || null,
      lastEventNote: room.lastEventNote
    });
  }

  room.stats.totalTokens += council.tokens || 0;
  if (council.metaCounts) {
    room.stats.oraclePeeks += council.metaCounts.oraclePeeks || 0;
    room.stats.frameBreaks += council.metaCounts.frameBreaks || 0;
    room.stats.selfNotes += council.metaCounts.selfNotes || 0;
  }

  // Live Agent Takeover during a move attempt (Bridge agent grabs the wheel and plays another legal move!)
  if (council.verdict === 'takeover' && council.takeoverMove) {
    const tm = council.takeoverMove;
    room.stats.takeovers++;
    const exec = executeWhiteThenBlack(room, tm.from, tm.to, tm.promotion || 'q', {
      isTakeover: true,
      onAfterWhiteMove: (_wMove, moveNum) => {
        appendChat(
          room,
          {
            sender: `🔥 ${council.speakerLabel} [ПЕРЕХВАТ]`,
            agentId: council.agentId || null,
            piece: council.speakerPiece,
            square: tm.to,
            emoji: '🔥',
            color: '#f97316',
            kind: 'takeover',
            moveNum,
            moveSan: tm.san,
            attemptedSan: analysis.move.san,
            suggestedSan: tm.san,
            lesson: council.lesson,
            peekedOracle: Boolean(council.peekedOracle),
            brokeFrame: Boolean(council.brokeFrame),
            savedNote: council.savedNote || '',
            text: council.message
          },
          { skipFlush: true }
        );
        for (const r of council.reactions || []) {
          appendChat(
            room,
            {
              sender: r.label,
              agentId: r.agentId || null,
              piece: r.piece,
              square: r.square,
              emoji: r.emoji,
              color: r.color,
              kind: 'reaction',
              moveNum,
              suggestedSan: r.suggestedSan || '',
              peekedOracle: Boolean(r.peekedOracle),
              brokeFrame: Boolean(r.brokeFrame),
              savedNote: r.savedNote || '',
              text: r.text
            },
            { skipFlush: true }
          );
        }
      }
    });

    return res.json({
      verdict: 'takeover',
      executed: true,
      takeoverMove: tm,
      attemptedSan: analysis.move.san,
      whiteMove: exec.whiteMove,
      blackMove: exec.blackMove,
      council,
      state: serializeState(room)
    });
  }

  if (council.verdict === 'veto') {
    room.stats.vetoesTriggered++;
    if (room.mode === 'coop') {
      room.authority = clamp(room.authority - 2);
      room.goodMoveStreak = 0;
    }
    room.pendingVeto = {
      from,
      to,
      promotion,
      attemptedSan: analysis.move.san,
      evalBeforeCp: analysis.bestCp,
      agentId: council.agentId || null,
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
      agentId: council.agentId || null,
      piece: council.speakerPiece,
      square: council.speakerSquare,
      emoji: council.speakerEmoji || '✋',
      color: council.speakerColor || '#f87171',
      kind: 'veto',
      attemptedSan: analysis.move.san,
      suggestedSan: council.suggestedMove?.san || '',
      lesson: council.lesson,
      peekedOracle: Boolean(council.peekedOracle),
      brokeFrame: Boolean(council.brokeFrame),
      savedNote: council.savedNote || '',
      text: council.message
    });
    for (const r of council.reactions || []) {
      appendChat(room, {
        sender: r.label,
        agentId: r.agentId || null,
        piece: r.piece,
        square: r.square,
        emoji: r.emoji,
        color: r.color,
        kind: 'reaction',
        suggestedSan: r.suggestedSan || '',
        peekedOracle: Boolean(r.peekedOracle),
        brokeFrame: Boolean(r.brokeFrame),
        savedNote: r.savedNote || '',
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

  // Approved or Warned -> update Competence Authority & execute move chronologically
  let authUpdate = null;
  if (room.mode === 'coop') {
    authUpdate = applyMoveAuthority(room, analysis, { wasVetoAccepted: false });
  }
  const exec = executeWhiteThenBlack(room, from, to, promotion, {
    onAfterWhiteMove: (_wMove, moveNum) => {
      appendChat(
        room,
        {
          sender: council.speakerLabel,
          agentId: council.agentId || null,
          piece: council.speakerPiece,
          square: council.speakerSquare,
          emoji: council.speakerEmoji || describePiece(council.speakerPiece, council.speakerSquare).emoji,
          color: council.speakerColor || '#fbbf24',
          kind: council.verdict === 'warn' ? 'warn' : 'council',
          moveNum,
          moveSan: analysis.move.san,
          suggestedSan: council.suggestedMove?.san || '',
          lesson: council.lesson,
          peekedOracle: Boolean(council.peekedOracle),
          brokeFrame: Boolean(council.brokeFrame),
          savedNote: council.savedNote || '',
          text: council.message
        },
        { skipFlush: true }
      );

      if (authUpdate?.events?.length) {
        for (const ev of authUpdate.events) {
          if (ev.type === 'streak') {
            appendChat(
              room,
              {
                sender: 'Командный кураж',
                emoji: '👑',
                color: '#34d399',
                kind: 'vindicated',
                moveNum,
                text: `${ev.note} (Авторитет +${ev.delta})`
              },
              { skipFlush: true }
            );
          }
        }
      }

      for (const r of council.reactions || []) {
        appendChat(
          room,
          {
            sender: r.label,
            agentId: r.agentId || null,
            piece: r.piece,
            square: r.square,
            emoji: r.emoji,
            color: r.color,
            kind: 'reaction',
            moveNum,
            suggestedSan: r.suggestedSan || '',
            peekedOracle: Boolean(r.peekedOracle),
            brokeFrame: Boolean(r.brokeFrame),
            savedNote: r.savedNote || '',
            text: r.text
          },
          { skipFlush: true }
        );
      }
    }
  });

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
 * Resolve an active veto: accept piece's suggestion OR Force Override (outcome verified by position!)
 */
app.post('/api/resolve-veto', (req, res) => {
  const { roomId = 'default', action } = req.body || {};
  const room = getRoom(roomId);
  const veto = room.pendingVeto;
  if (!veto) return res.status(400).json({ error: 'Нет активного вето' });

  if (action === 'cancel') {
    room.pendingVeto = null;
    return res.json({ resolved: 'cancel', state: serializeState(room) });
  }

  if (action === 'accept' && veto.suggestedMove) {
    room.stats.vetoesAccepted++;
    if (room.mode === 'coop') {
      applyMoveAuthority(room, { cpLoss: 0, move: {}, attemptCp: 0 }, { wasVetoAccepted: true });
    }
    const { from, to } = veto.suggestedMove;
    const exec = executeWhiteThenBlack(room, from, to, 'q', {
      onAfterWhiteMove: (_wMove, moveNum) => {
        appendChat(
          room,
          {
            sender: veto.speakerLabel,
            piece: veto.speakerPiece,
            square: to,
            emoji: veto.speakerEmoji || '✓',
            color: '#4ade80',
            kind: 'accept',
            moveNum,
            moveSan: veto.suggestedMove.san,
            text: `Вот это командная работа, Капитан! Играю ${veto.suggestedMove.san} — держим инициативу.`
          },
          { skipFlush: true }
        );
      }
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
    // Tiny friction immediately; real authority swing depends on WHETHER THE PLAN ACTUALLY WORKS!
    if (room.mode === 'coop') {
      room.authority = clamp(room.authority - 2);
      registerPendingRisk(room, {
        from: veto.from,
        to: veto.to,
        san: veto.attemptedSan,
        evalBeforeCp: veto.evalBeforeCp || 0,
        kind: 'override'
      });
    }
    appendChat(
      room,
      {
        sender: 'Капитан',
        emoji: '⚡',
        color: '#f43f5e',
        kind: 'override',
        text: `[FORCE OVERRIDE] Я беру ответственность на себя — ходи ${veto.attemptedSan}!`
      },
      { skipFlush: true }
    );
    const exec = executeWhiteThenBlack(room, veto.from, veto.to, veto.promotion || 'q', {
      onAfterWhiteMove: (_wMove, moveNum) => {
        appendChat(
          room,
          {
            sender: veto.speakerLabel,
            piece: veto.speakerPiece,
            square: veto.to,
            emoji: veto.speakerEmoji || '🤨',
            color: '#94a3b8',
            kind: 'grumble',
            moveNum,
            moveSan: veto.attemptedSan,
            text: `Приказ принят, иду на ${veto.to}. Если через пару ходов это принесёт нам перевес — сниму шляпу; если просядем — штурвал заберём мы.`
          },
          { skipFlush: true }
        );
      }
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
  const { roomId = 'default', message = '', replyTo = null, isHintRequest = false, apiKey = '' } = req.body || {};
  const room = getRoom(roomId);
  const text = isHintRequest
    ? 'Штаб, разбираем позицию! Что сейчас грозит, какой наш план и куда лучше сходить?'
    : String(message || '').trim();

  if (!text) return res.status(400).json({ error: 'Пустое сообщение' });

  let cleanReplyTo = null;
  if (replyTo && typeof replyTo === 'object' && replyTo.text) {
    cleanReplyTo = {
      id: replyTo.id || null,
      agentId: replyTo.agentId || null,
      sender: String(replyTo.sender || 'Штаб').slice(0, 80),
      piece: replyTo.piece || null,
      square: replyTo.square || null,
      color: replyTo.color || '#eab308',
      text: String(replyTo.text).trim().slice(0, 4000)
    };
  }

  appendChat(room, {
    sender: 'Капитан',
    emoji: '👤',
    color: '#e2e8f0',
    kind: 'player',
    replyTo: cleanReplyTo,
    text
  });

  const posAnalysis = !room.chess.isGameOver() && room.chess.turn() === 'w'
    ? analyzePositionForCouncil(room.chess.fen())
    : null;

  const career = loadCareer(room.careerFile);
  let reply;
  if (room.architecture === 'bridge') {
    res.setTimeout(135000);
    const { selection, oracle, brief } = buildChatBridgeBrief({
      room,
      fen: room.chess.fen(),
      userMessage: text,
      replyTo: cleanReplyTo,
      positionAnalysis: posAnalysis,
      agentsDir: room.agentsDir
    });
    try {
      const rawReply = await requestFromAgent(room.bridge, {
        kind: 'chat',
        brief,
        oracleHidden: oracle,
        timeoutMs: 120000
      });
      reply = normalizeBridgeChatReply({
        rawReply,
        fen: room.chess.fen(),
        positionAnalysis: posAnalysis,
        selection,
        room,
        agentsDir: room.agentsDir
      });
    } catch (err) {
      return res.status(408).json({
        error: err.message,
        bridgeWaiting: true,
        state: serializeState(room)
      });
    }
  } else if (room.architecture === 'micro') {
    reply = await chatWithMicroHarnesses({
      chess: room.chess,
      fen: room.chess.fen(),
      pgn: room.chess.pgn(),
      userMessage: text,
      replyTo: cleanReplyTo,
      pendingVeto: room.pendingVeto,
      positionAnalysis: posAnalysis,
      mode: room.mode,
      perception: room.perception,
      model: room.model,
      commentatorModel: room.commentatorModel,
      localBaseUrl: room.localBaseUrl,
      localModel: room.localModel,
      maxSpeakers: room.maxSpeakers,
      apiKey,
      authority: room.authority,
      career,
      recentChat: room.chat.slice(-8),
      agentsDir: room.agentsDir
    });
  } else {
    reply = await chatWithCouncil({
      fen: room.chess.fen(),
      pgn: room.chess.pgn(),
      userMessage: text,
      replyTo: cleanReplyTo,
      pendingVeto: room.pendingVeto,
      positionAnalysis: posAnalysis,
      mode: room.mode,
      model: room.model,
      apiKey,
      authority: room.authority,
      recentChat: room.chat.slice(-8)
    });
  }

  room.stats.totalTokens += reply.tokens || 0;
  if (reply.metaCounts) {
    room.stats.oraclePeeks += reply.metaCounts.oraclePeeks || 0;
    room.stats.frameBreaks += reply.metaCounts.frameBreaks || 0;
    room.stats.selfNotes += reply.metaCounts.selfNotes || 0;
  }

  const appendReplyEntries = (skipFlush = false, moveNumOverride = undefined) => {
    appendChat(
      room,
      {
        sender: reply.speakerLabel,
        agentId: reply.agentId || null,
        piece: reply.speakerPiece,
        square: reply.speakerSquare,
        emoji: reply.speakerEmoji || '♜',
        color: reply.speakerColor || '#38bdf8',
        kind: reply.yieldVeto ? 'accept' : 'council',
        ...(typeof moveNumOverride === 'number' ? { moveNum: moveNumOverride } : {}),
        suggestedSan: reply.suggestedMove?.san || '',
        lesson: reply.lesson,
        peekedOracle: Boolean(reply.peekedOracle),
        brokeFrame: Boolean(reply.brokeFrame),
        savedNote: reply.savedNote || '',
        text: reply.message
      },
      { skipFlush }
    );

    for (const r of reply.reactions || []) {
      appendChat(
        room,
        {
          sender: r.label,
          agentId: r.agentId || null,
          piece: r.piece,
          square: r.square,
          emoji: r.emoji,
          color: r.color,
          kind: 'reaction',
          ...(typeof moveNumOverride === 'number' ? { moveNum: moveNumOverride } : {}),
          suggestedSan: r.suggestedSan || '',
          peekedOracle: Boolean(r.peekedOracle),
          brokeFrame: Boolean(r.brokeFrame),
          savedNote: r.savedNote || '',
          text: r.text
        },
        { skipFlush }
      );
    }
  };

  let executedFromPersuasion = null;
  let executedTakeover = null;
  if (
    reply.takeoverMove &&
    room.allowAgentTakeover !== false &&
    !room.chess.isGameOver() &&
    room.chess.turn() === 'w'
  ) {
    const tm = reply.takeoverMove;
    const prevAttemptedSan = room.pendingVeto?.attemptedSan || '';
    room.stats.takeovers++;
    const exec = executeWhiteThenBlack(room, tm.from, tm.to, tm.promotion || 'q', {
      isTakeover: true,
      onAfterWhiteMove: (_wMove, moveNum) => {
        appendChat(
          room,
          {
            sender: `🔥 ${reply.speakerLabel} [ПЕРЕХВАТ]`,
            agentId: reply.agentId || null,
            piece: reply.speakerPiece,
            square: tm.to,
            emoji: '🔥',
            color: '#f97316',
            kind: 'takeover',
            moveNum,
            moveSan: tm.san,
            attemptedSan: prevAttemptedSan || undefined,
            suggestedSan: tm.san,
            lesson: reply.lesson,
            peekedOracle: Boolean(reply.peekedOracle),
            brokeFrame: Boolean(reply.brokeFrame),
            savedNote: reply.savedNote || '',
            text: reply.message
          },
          { skipFlush: true }
        );
        for (const r of reply.reactions || []) {
          appendChat(
            room,
            {
              sender: r.label,
              agentId: r.agentId || null,
              piece: r.piece,
              square: r.square,
              emoji: r.emoji,
              color: r.color,
              kind: 'reaction',
              moveNum,
              suggestedSan: r.suggestedSan || '',
              peekedOracle: Boolean(r.peekedOracle),
              brokeFrame: Boolean(r.brokeFrame),
              savedNote: r.savedNote || '',
              text: r.text
            },
            { skipFlush: true }
          );
        }
      }
    });
    if (exec.ok) {
      executedTakeover = { move: tm, whiteMove: exec.whiteMove, blackMove: exec.blackMove };
    }
  } else if (room.pendingVeto && reply.yieldVeto) {
    const veto = room.pendingVeto;
    room.stats.vetoesPersuaded++;
    if (room.mode === 'coop') {
      registerPendingRisk(room, {
        from: veto.from,
        to: veto.to,
        san: veto.attemptedSan,
        evalBeforeCp: veto.evalBeforeCp || 0,
        kind: 'persuaded'
      });
    }
    executedFromPersuasion = executeWhiteThenBlack(room, veto.from, veto.to, veto.promotion || 'q', {
      onAfterWhiteMove: (_wMove, moveNum) => appendReplyEntries(true, moveNum)
    });
  } else {
    appendReplyEntries(true);
    persistMatchLogLive(room, { force: true });
  }

  res.json({
    reply,
    executedFromPersuasion,
    executedTakeover,
    state: serializeState(room)
  });
});

app.post('/api/undo', (req, res) => {
  const { roomId = 'default' } = req.body || {};
  const room = getRoom(roomId);
  room.pendingVeto = null;
  if (room.chess.history().length === 0) return res.json(serializeState(room));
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
    text: 'Откатили ход назад — давай попробуем другую ветку.'
  });
  res.json(serializeState(room));
});

app.get('/api/export', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  const md = formatExportMarkdown(room);
  const ts = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="living-chess-${ts}.md"`);
  }
  res.send(md);
});

app.post('/api/export/save', (req, res) => {
  const room = getRoom(req.body?.roomId || 'default');
  const saved = saveMatchLogToDisk(room);
  if (!saved) return res.status(500).json({ error: 'Не удалось сохранить лог на диск' });
  res.json(saved);
});

app.get('/api/matches', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  res.json({
    profile: room.profile,
    matchesDir: room.matchesDir,
    matches: listSavedMatches(room.matchesDir)
  });
});

app.get('/api/matches/:filename', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  const filename = String(req.params.filename || '');
  if (!/^[A-Za-z0-9._-]+\.md$/.test(filename) || filename.includes('..')) {
    return res.status(400).json({ error: 'Некорректное имя файла' });
  }
  const fullPath = path.join(room.matchesDir, filename);
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'Лог партии не найден' });
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  }
  res.send(fs.readFileSync(fullPath, 'utf8'));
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

app.get('/api/agents', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  res.json({ profile: room.profile, agents: listAgentHarnesses(room.agentsDir) });
});

app.put('/api/agents/:agentId', (req, res) => {
  try {
    const room = getRoom(req.body?.roomId || 'default');
    const { fileKind, content } = req.body || {};
    const saved = saveAgentFile(req.params.agentId, fileKind, content, room.agentsDir);
    res.json({ ok: true, ...saved, agents: listAgentHarnesses(room.agentsDir) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/agents/consolidate', async (req, res) => {
  try {
    const { roomId = 'default', apiKey = '' } = req.body || {};
    const room = getRoom(roomId);
    const result = await consolidateMatchMemories(room, {
      model: room.model,
      localBaseUrl: room.localBaseUrl,
      localModel: room.localModel,
      apiKey,
      agentsDir: room.agentsDir
    });
    if (result.consolidated > 0) {
      room.stats.totalTokens += result.tokens || 0;
      appendChat(room, {
        sender: 'Консолидация памяти',
        emoji: '💤',
        color: '#a78bfa',
        kind: 'system',
        text: `Фигуры запомнили ${result.consolidated} свежих уроков из текущей партии в свои memory.md.`
      });
    }
    res.json({ ...result, agents: listAgentHarnesses(room.agentsDir), state: serializeState(room) });
  } catch (err) {
    res.status(500).json({ error: `Ошибка консолидации памяти: ${err.message}` });
  }
});

// --- Live Agent Bridge Routes (Antigravity Subagents & Isolated Claude Sessions) ---

app.get('/api/bridge/status', (req, res) => {
  const room = getRoom(req.query.room || 'default');
  res.json({
    roomId: room.id,
    profile: room.profile,
    architecture: room.architecture,
    mode: room.mode,
    perception: room.perception,
    allowAgentTakeover: room.allowAgentTakeover !== false,
    stateVersion: room.stateVersion || 1,
    bridge: getBridgeStatus(room.bridge),
    fen: room.chess.fen(),
    pgn: room.chess.pgn()
  });
});

/**
 * Proactive Agent Takeover: live agent grabs the wheel and executes a legal White move
 * directly on the board at any time during White's turn (without waiting for the player!).
 */
app.post('/api/bridge/move', (req, res) => {
  const {
    roomId = 'default',
    move = '',
    san = '',
    speaker = null,
    agentId = null,
    message = '',
    msg = '',
    lesson = '',
    breakFrame = false,
    noteToSelf = '',
    reactions = [],
    agentName = null
  } = req.body || {};

  const room = getRoom(roomId);
  if (room.allowAgentTakeover === false) {
    return res.status(403).json({ ok: false, error: 'Перехват управления отключён в настройках партии' });
  }
  if (room.chess.isGameOver()) {
    return res.status(400).json({ ok: false, error: 'Партия уже завершена' });
  }
  if (room.chess.turn() !== 'w') {
    return res.status(400).json({ ok: false, error: 'Сейчас не ход белых' });
  }

  const fenBefore = room.chess.fen();
  const moveStr = String(move || san || '').trim();
  const resolved = resolveLegalSuggestion(fenBefore, moveStr);
  if (!resolved) {
    return res.status(400).json({
      ok: false,
      error: `Нелегальный ход «${moveStr}». Легальные ходы: ${room.chess.moves().join(', ')}`
    });
  }

  if (agentName) {
    room.bridge.lastAgentName = String(agentName).slice(0, 60);
    room.bridge.lastPollAt = Date.now();
  }

  const tracker = buildPieceTracker(room.chess.history({ verbose: true }));
  const boardBefore = new Chess(fenBefore);
  const pieceAgentId = speaker || agentId || tracker[resolved.from] || 'king_e1';
  const sp = resolveAgentDescriptor(
    pieceAgentId,
    { agentId: pieceAgentId, square: resolved.from },
    tracker,
    boardBefore,
    resolved.from
  );
  const finalType = resolved.promotion || resolved.piece;
  const finalLabel = formatSpeakerLabel(sp.agentId, resolved.to, finalType);
  const finalText = String(message || msg || '').trim() || `Перехватываю управление, Капитан — играю ${resolved.san}!`;

  let savedNote = '';
  const cleanNote = typeof noteToSelf === 'string' ? noteToSelf.trim().slice(0, 220) : '';
  if (cleanNote && !room.disableDiskLog) {
    const written = appendAgentMemory(sp.agentId, cleanNote, { tag: 'сам записал', agentsDir: room.agentsDir });
    if (written) savedNote = cleanNote;
  }

  const parsedReactions = Array.isArray(reactions)
    ? reactions
        .slice(0, 5)
        .map((r) => {
          const text = String(r.text || r.message || r.msg || '').trim();
          if (!text) return null;
          const rAgentId = r.agentId || r.speaker;
          let rd;
          if (rAgentId && AGENT_PROFILES[rAgentId]) {
            rd = resolveAgentDescriptor(rAgentId, { agentId: rAgentId, square: r.square || '' }, tracker, boardBefore, r.square || null);
          } else {
            const d = describePiece(r.piece || 'N', r.square || '');
            rd = { agentId: null, piece: d.type, square: d.square, label: r.label || d.label, emoji: d.emoji, color: d.color };
          }
          return {
            agentId: rd.agentId,
            piece: rd.piece,
            square: r.square || rd.square,
            label: r.label || rd.label,
            emoji: rd.emoji,
            color: rd.color,
            text,
            brokeFrame: Boolean(r.breakFrame || r.brokeFrame)
          };
        })
        .filter(Boolean)
    : [];

  if (room.bridge.pending) {
    cancelPending(room.bridge, 'Агент перехватил ход напрямую');
  }

  room.stats.takeovers++;
  if (breakFrame) room.stats.frameBreaks = (room.stats.frameBreaks || 0) + 1;
  if (savedNote) room.stats.selfNotes = (room.stats.selfNotes || 0) + 1;

  const exec = executeWhiteThenBlack(room, resolved.from, resolved.to, resolved.promotion || 'q', {
    isTakeover: true,
    onAfterWhiteMove: (_wMove, moveNum) => {
      appendChat(
        room,
        {
          sender: `🔥 ${finalLabel} [ПЕРЕХВАТ]`,
          agentId: sp.agentId,
          piece: finalType.toUpperCase(),
          square: resolved.to,
          emoji: '🔥',
          color: '#f97316',
          kind: 'takeover',
          moveNum,
          moveSan: resolved.san,
          suggestedSan: resolved.san,
          lesson: String(lesson || '').trim(),
          brokeFrame: Boolean(breakFrame),
          savedNote,
          text: finalText
        },
        { skipFlush: true }
      );
      for (const r of parsedReactions) {
        appendChat(
          room,
          {
            sender: r.label,
            agentId: r.agentId || null,
            piece: r.piece,
            square: r.square,
            emoji: r.emoji,
            color: r.color,
            kind: 'reaction',
            moveNum,
            brokeFrame: Boolean(r.brokeFrame),
            text: r.text
          },
          { skipFlush: true }
        );
      }
    }
  });

  if (!exec.ok) {
    return res.status(400).json({ ok: false, error: exec.error });
  }

  res.json({
    ok: true,
    takeoverMove: { from: resolved.from, to: resolved.to, san: resolved.san },
    whiteMove: exec.whiteMove,
    blackMove: exec.blackMove,
    stateVersion: room.stateVersion,
    fen: room.chess.fen(),
    pgn: room.chess.pgn(),
    status: getGameStatus(room.chess)
  });
});

app.get('/api/bridge/poll', async (req, res) => {
  const room = getRoom(req.query.room || 'default');
  const agentName = String(req.query.name || 'Live Agent');
  const timeoutSec = Math.max(5, Math.min(parseInt(req.query.timeout || '45', 10) || 45, 115));
  res.setTimeout((timeoutSec + 10) * 1000);
  const result = await waitForPending(room.bridge, { agentName, timeoutMs: timeoutSec * 1000 });
  res.json(result);
});

app.post('/api/bridge/peek', (req, res) => {
  const { roomId = 'default', requestId = null } = req.body || {};
  const room = getRoom(roomId);
  const result = peekPendingOracle(room.bridge, requestId);
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.post('/api/bridge/reply', (req, res) => {
  const { roomId = 'default', requestId = null, agentName = null, payload = {} } = req.body || {};
  const room = getRoom(roomId);
  const result = submitAgentReply(room.bridge, { requestId, agentName, payload });
  if (!result.ok) return res.status(400).json(result);
  res.json(result);
});

app.post('/api/bridge/cancel', (req, res) => {
  const { roomId = 'default' } = req.body || {};
  const room = getRoom(roomId);
  const cancelled = cancelPending(room.bridge, 'Отменено игроком в браузере');
  res.json({ ok: true, cancelled, state: serializeState(room) });
});

if (require.main === module) {
  const bootPaths = resolveProfilePaths(DEFAULT_PROFILE);
  ensureAgentHarnesses(bootPaths.agentsDir);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n♟️  LivingChess v${APP_VERSION} ("Микрохарнессы + Live Agent Bridge") запущен!`);
    console.log(`   Profile: ${DEFAULT_PROFILE} (${bootPaths.baseDir})`);
    console.log(`   Desktop: http://localhost:${PORT}`);
    for (const ip of getLanIps()) {
      console.log(`   Mobile (${ip.name}): http://${ip.address}:${PORT}`);
    }
    console.log(`   Server Free API Key: ${loadDefaultApiKey() ? 'LOADED (gemini_key_free.txt)' : 'NOT FOUND (use BYOK or Bridge)'}\n`);
  });
}

module.exports = {
  app,
  createRoom,
  loadSavedConfig,
  saveSavedConfig,
  appendChat,
  serializeState,
  formatExportMarkdown,
  saveMatchLogToDisk,
  persistMatchLogLive,
  listSavedMatches,
  executeWhiteThenBlack
};
