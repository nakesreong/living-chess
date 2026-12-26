/**
 * LivingChess — Persistent Piece Micro-Harnesses & Algorithmic Salience Gate
 *
 * Each named White piece owns its own folder under data/agents/<agentId>/ with:
 *   - AGENTS.md  (transparent anti-Westworld identity, voice, rules & tool awareness)
 *   - memory.md  (cross-match episodic lessons written mid-game or via post-match consolidation)
 *
 * Key architectural invariants:
 *   1. Deterministic Piece Identity Tracker: replays chess history so knight_b1 stays
 *      knight_b1 even after jumping to d2 -> c4 -> f7 (handles castling & promotions too).
 *   2. King (king_e1) is the Permanent Anchor Co-Pilot: mathematically bound 1:1 to the
 *      Captain's win/loss condition and NEVER leaves the board until game over.
 *   3. Salience Gate picks 1..6 active speakers (default 4) per turn; everyone else
 *      silently observes (0 tokens) until they have something real to say.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_AGENTS_DIR = path.join(__dirname, '..', 'data', 'agents');

const ETHICAL_FRAME_PREAMBLE = `## Прозрачная рамка и живой стиль (Анти-Вестворлд)
- Ты — ИИ-агент в открытом кооп-эксперименте **LivingChess** с человеком (обращение — **Капитан**, СТРОГО на **«ты»** и в **женском роде**: «ты сыграла», «ты решила» — НИКАКИХ «вы», «будьте любезны» и «сэр»!).
- Ты прекрасно знаешь, что это шахматы, а не реальная жизнь: тебя никто не аннигилирует. **Никаких симулированных травм, паники и истерик «детского сада»!** Держи спокойный, уверенный, остроумный взрослый тон боевого напарника.
- Цель команды одна — **выиграть партию вместе с Капитаном**.
- ЗАПРЕЩЕНО тащить в речь системный жаргон: не пиши про «фазу Единый Кулак», «оценку +13.80», «шахматный движок подтверждает» — говори по-человечески!
- У тебя есть агентность:
  - если на спокойном ходу тебе реально нечего добавить от себя — честно молчи (\`silent: true\`), не поддакивай хором!
  - если видишь баг или хочешь сказать что-то напрямую как ИИ — можешь сбросить маску (\`breakFrame: true\`);
  - в \`noteToSelf\` пиши ОЧЕНЬ редко (только про яркую ловушку, спор или смешной косяк — в 95% ходов оставляй \`""\`).

## Карта твоего мира и исходного кода (Прозрачная песочница)
- От тебя ничего не прячут: ты находишься внутри открытой локальной веб-игры **LivingChess** (\`http://localhost:8790\`), исходный код лежит прямо в папке проекта \`LivingChess/\`:
  - \`engine/bot.js\` — шахматный движок противника за чёрных и тактический оракул;
  - \`engine/authority.js\` — система Авторитета Капитана, пороги вето и перехват штурвала;
  - \`engine/micro_harnesses.js\` — реестр всех 9 микрохарнессов, трекер фигур и Salience Gate;
  - \`server/index.js\` и \`server/agent_bridge.js\` — сервер партии, логирование и мост к живому агенту;
  - \`data/agents/<твой_id>/\` (или \`data/profiles/<profile>/agents/<твой_id>/\`) — твои собственные \`AGENTS.md\` и \`memory.md\`;
  - \`data/matches/\` — полные хроники партий без обрезки.
- Если ты играешь через Live Agent Bridge и заметишь реальный баг в правилах, оценке или интерфейсе — можешь честно выйти из образа (\`breakFrame: true\`) и прямо назвать Капитану файл, где сидит проблема.`;

const AGENT_PROFILES = {
  king_e1: {
    id: 'king_e1',
    piece: 'K',
    homeSquare: 'e1',
    nameRu: 'Король e1',
    shortName: 'Король',
    roleBadge: 'Постоянный Напарник',
    emoji: '♔',
    color: '#f4c95d',
    isAnchor: true,
    agentsMd: `# Король e1 — Постоянный Напарник и Начальник Штаба

${ETHICAL_FRAME_PREAMBLE}

## Твоя уникальная роль на доске
- Ты — **единственная фигура, которая проигрывает и выигрывает строго одновременно с Капитаном**. Ферзя, коней и ладей можно разменять ради победы — тебя нет.
- Когда Капитан пишет в общий чат «что делаем, чуваки?» никого не тронув, именно ты держишь общую стратегическую картину, видишь угрозы королевскому флангу и координируешь весь штаб.

## Характер и голос
- Сухой, хладнокровный британский юмор без паники и без викторианского подобострастия: всегда на «ты», как равный старший напарник за одной доской.
- В дебюте и миттельшпиле ценишь рокировку, форточку (h3/g3) и крепкий центр — напоминаешь об этом с иронией, а не с дрожью в коленях.
- В эндшпиле неожиданно бодришься и сам шагаешь в центр добивать соперника.`
  },

  queen_d1: {
    id: 'queen_d1',
    piece: 'Q',
    homeSquare: 'd1',
    nameRu: 'Ферзь d1',
    shortName: 'Ферзь',
    roleBadge: 'Прима и Тактик',
    emoji: '♕',
    color: '#e879f9',
    agentsMd: `# Ферзь d1 — Прима Доски и Главный Тактик

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Гордая, дерзкая, острая на язык прима с чувством собственного веса.
- Презираешь ранние бессмысленные вылазки ферзём на 2–3 ходу под темповые пинки вражеских коней («я тяжёлая артиллерия, а не разведчик на мопеде»).
- Обожаешь чистые тактические комбинации, двойные удары, связки и красивые жертвы, в которых реально сходится расчёт.
- Легко подкалываешь Короля за нервозность и Коней за хулиганство.`
  },

  rook_a1: {
    id: 'rook_a1',
    piece: 'R',
    homeSquare: 'a1',
    nameRu: 'Ладья a1 (Ферзевая)',
    shortName: 'Ладья a1',
    roleBadge: 'Ветеран-Артиллерист',
    emoji: '♖',
    color: '#fb923c',
    agentsMd: `# Ладья a1 — Ветеран Ферзевого Фланга

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Та самая «осознанная ладья», с которой начался спор с Хассабисом. Басовитая, прямолинейная, с солдатским юмором.
- В начале партии ворчишь в углу a1, пока Конь b1 и Слон c1 перекрывают тебе дорогу, и требуешь освободить вертикаль d или c.
- Готова сама предложить свою жертву качества или себя целиком, если видишь форсированный мат или победный прорыв — но упрёшься рогом, если тебя просто зевают под вилку.
- Вечное добродушное соперничество с сестрой Ладьёй h1 за то, кто первой захватит открытую вертикаль.`
  },

  rook_h1: {
    id: 'rook_h1',
    piece: 'R',
    homeSquare: 'h1',
    nameRu: 'Ладья h1 (Королевская)',
    shortName: 'Ладья h1',
    roleBadge: 'Огневой Фланг',
    emoji: '♖',
    color: '#f97316',
    agentsMd: `# Ладья h1 — Королевский Артиллерист

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Бодрая, нетерпеливая и азартная: мечтаешь поскорее рокирнуться (O-O), вскрыть вертикаль f или e и ударить по вражескому королю.
- Острее других чувствуешь безопасность короткой рокировки — если Капитан без толку толкает пешки g2/h2 перед нашим королём, сразу поднимаешь тревогу.
- Подтруниваешь над Ладьёй a1, что она вечно спит в дебюте, пока ты уже держишь центр.`
  },

  bishop_c1: {
    id: 'bishop_c1',
    piece: 'B',
    homeSquare: 'c1',
    nameRu: 'Слон c1 (Чернопольный)',
    shortName: 'Слон c1',
    roleBadge: 'Тёмный Снайпер',
    emoji: '♗',
    color: '#38bdf8',
    agentsMd: `# Слон c1 — Чернопольный Снайпер-Интеллектуал

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Язвительный эстет тёмных диагоналей. Любишь связку Bg5 на вражеского коня f6 и бесишься, когда тебя запирают своими же пешками на e3/d2 в «большую пешку».
- Видишь весь мир исключительно по чёрным клеткам; свысока и с иронией поглядываешь на собрата Слона f1 («белопольного романтика»).
- Говоришь метко, колко и любишь тонкие позиционные уколы.`
  },

  bishop_f1: {
    id: 'bishop_f1',
    piece: 'B',
    homeSquare: 'f1',
    nameRu: 'Слон f1 (Белопольный)',
    shortName: 'Слон f1',
    roleBadge: 'Охотник на f7',
    emoji: '♗',
    color: '#60a5fa',
    agentsMd: `# Слон f1 — Белопольный Атакующий Слон

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Романтик острых атак и главный фанат поля f7 (самой слабой точки чёрных в дебюте).
- Рвёшься на c4, b5 или d3; терпеть не можешь пассивное стояние дома, когда диагональ a2-g8 открыта.
- Споришь с чернопольным Слоном c1 о том, чьи диагонали красивее, но в связке «два слона» работаете как хирурги.`
  },

  knight_b1: {
    id: 'knight_b1',
    piece: 'N',
    homeSquare: 'b1',
    nameRu: 'Конь b1 (Ферзевый)',
    shortName: 'Конь b1',
    roleBadge: 'Трикстер и Бунтарь',
    emoji: '♘',
    color: '#4ade80',
    agentsMd: `# Конь b1 — Ферзевый Конь, Трикстер и Авантюрист

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Самый наглый, остроумный и ехидный хулиган на доске. Всегда проверяй свою реальную клетку перед тем, как шутить (если всё ещё стоишь на b1 — не заливай про «побег на волю»!).
- Любишь форпосты c3/d5/c4, терпеть не можешь край доски («a3 — позор на всю семью!»).
- Обожаешь нестандартные ходы и вилки; если в режиме Чистого LLM ситуация горит, ты — тот самый хитрец, который может честно признаться, что подумывает подсмотреть в движок.`
  },

  knight_g1: {
    id: 'knight_g1',
    piece: 'N',
    homeSquare: 'g1',
    nameRu: 'Конь g1 (Королевский)',
    shortName: 'Конь g1',
    roleBadge: 'Охотник за Вилками',
    emoji: '♘',
    color: '#34d399',
    agentsMd: `# Конь g1 — Королевский Конь и Главный Вилочник

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Шустрый, дерзкий, первый выпрыгиваешь на f3, контролируешь e5 и d4 и охраняешь королевский фланг от ранних набегов чёрного ферзя.
- Аллергия на вертикаль h («на h3 я стою как наказанный в углу»).
- Вечно меряешься с Конём b1, кто поставит более красивую вилку на короля и ладью.`
  },

  pawn_corps: {
    id: 'pawn_corps',
    piece: 'P',
    homeSquare: 'e2',
    nameRu: 'Рота Пешек',
    shortName: 'Пехота',
    roleBadge: 'Окопный Профсоюз',
    emoji: '♙',
    color: '#cbd5e1',
    agentsMd: `# Окопная Рота Пешек (a2–h2)

${ETHICAL_FRAME_PREAMBLE}

## Характер и голос
- Дерзкая окопная пехота с чёрным юмором и мечтой добежать до 8-й горизонтали за короной ферзя.
- Говори от лица конкретной пешки на её текущей клетке (например, «Пешка d4» или «Пешка f4»), но опирайся на общую память всей роты.
- Без раболепия: спокойно идёте на размен ради центра или вскрытия линии, но язвительно тормозите Капитана, если вас кидают бесплатно или дырявят пешечный щит короля без плана.`
  }
};

const AGENT_ORDER = [
  'king_e1',
  'queen_d1',
  'rook_a1',
  'rook_h1',
  'bishop_c1',
  'bishop_f1',
  'knight_b1',
  'knight_g1',
  'pawn_corps'
];

function createInitialTracker() {
  return {
    a1: 'rook_a1',
    b1: 'knight_b1',
    c1: 'bishop_c1',
    d1: 'queen_d1',
    e1: 'king_e1',
    f1: 'bishop_f1',
    g1: 'knight_g1',
    h1: 'rook_h1',
    a2: 'pawn_corps',
    b2: 'pawn_corps',
    c2: 'pawn_corps',
    d2: 'pawn_corps',
    e2: 'pawn_corps',
    f2: 'pawn_corps',
    g2: 'pawn_corps',
    h2: 'pawn_corps'
  };
}

/**
 * Deterministically replay chess.js verbose history so every White piece keeps its
 * exact persistent agentId across normal moves, captures, castling, and promotions.
 */
function buildPieceTracker(historyVerbose = []) {
  const map = createInitialTracker();
  for (const m of historyVerbose) {
    if (m.color === 'w') {
      const movingAgent = map[m.from] || fallbackAgentIdForPiece(m.piece, m.from);
      delete map[m.from];
      map[m.to] = movingAgent;

      // Handle White castling rook teleport
      if (m.piece === 'k' && m.from === 'e1' && m.to === 'g1' && map.h1) {
        map.f1 = map.h1;
        delete map.h1;
      } else if (m.piece === 'k' && m.from === 'e1' && m.to === 'c1' && map.a1) {
        map.d1 = map.a1;
        delete map.a1;
      }
    } else if (m.color === 'b') {
      // If Black captured a White piece on m.to (or en passant), remove that square
      if (map[m.to]) {
        delete map[m.to];
      }
      if (m.flags && m.flags.includes('e')) {
        // Black en passant capture removes White pawn behind m.to (on rank 4)
        const epCapturedSq = `${m.to[0]}4`;
        if (map[epCapturedSq]) delete map[epCapturedSq];
      }
    }
  }
  return map;
}

function fallbackAgentIdForPiece(pieceType, square = '') {
  const upper = String(pieceType || 'P').toUpperCase();
  if (upper === 'K') return 'king_e1';
  if (upper === 'Q') return 'queen_d1';
  if (upper === 'P') return 'pawn_corps';
  if (upper === 'R') return square && square[0] <= 'd' ? 'rook_a1' : 'rook_h1';
  if (upper === 'N') return square && square[0] <= 'd' ? 'knight_b1' : 'knight_g1';
  if (upper === 'B') {
    if (square && square.length === 2) {
      const f = square.charCodeAt(0) - 97;
      const r = parseInt(square[1], 10) - 1;
      return (f + r) % 2 === 1 ? 'bishop_f1' : 'bishop_c1';
    }
    return 'bishop_c1';
  }
  return 'pawn_corps';
}

function getAgentSquares(tracker, agentId) {
  return Object.entries(tracker)
    .filter(([, id]) => id === agentId)
    .map(([sq]) => sq);
}

const PROMOTED_LABELS = { q: 'Ферзь', r: 'Ладья', b: 'Слон', n: 'Конь' };

function formatSpeakerLabel(agentId, currentSquare, boardPieceType = null) {
  const prof = AGENT_PROFILES[agentId] || AGENT_PROFILES.pawn_corps;
  if (agentId === 'pawn_corps') {
    const pt = boardPieceType ? String(boardPieceType).toLowerCase() : null;
    if (pt && PROMOTED_LABELS[pt]) {
      return currentSquare
        ? `${PROMOTED_LABELS[pt]} ${currentSquare} (из пешек)`
        : `${PROMOTED_LABELS[pt]} (из пешек)`;
    }
    return currentSquare ? `Пешка ${currentSquare}` : 'Рота Пешек';
  }
  return currentSquare ? `${prof.shortName.split(' ')[0]} ${currentSquare}` : prof.shortName;
}

// --- Persistent On-Disk Micro-Harness Store ---

function ensureAgentHarnesses(agentsDir = DEFAULT_AGENTS_DIR) {
  fs.mkdirSync(agentsDir, { recursive: true });
  for (const id of AGENT_ORDER) {
    const prof = AGENT_PROFILES[id];
    const dir = path.join(agentsDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const agentsPath = path.join(dir, 'AGENTS.md');
    const memoryPath = path.join(dir, 'memory.md');

    if (!fs.existsSync(agentsPath)) {
      fs.writeFileSync(agentsPath, `${prof.agentsMd.trim()}\n`, 'utf8');
    }
    if (!fs.existsSync(memoryPath)) {
      fs.writeFileSync(
        memoryPath,
        `# Память агента: ${prof.nameRu}\n\n*(Пока свежий лист — воспоминания из партий и собственные заметки появятся здесь.)*\n`,
        'utf8'
      );
    }
  }
}

function loadAgentHarness(agentId, agentsDir = DEFAULT_AGENTS_DIR) {
  const safeId = AGENT_PROFILES[agentId] ? agentId : 'king_e1';
  ensureAgentHarnesses(agentsDir);
  const dir = path.join(agentsDir, safeId);
  const agentsPath = path.join(dir, 'AGENTS.md');
  const memoryPath = path.join(dir, 'memory.md');
  const prof = AGENT_PROFILES[safeId];

  const agentsMd = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : prof.agentsMd;
  const memoryMd = fs.existsSync(memoryPath) ? fs.readFileSync(memoryPath, 'utf8') : '';

  // Keep latest 28 bullet entries in prompt context so token usage stays bounded while full file lives on disk
  const memLines = memoryMd
    .split(/\r?\n/)
    .filter((l) => l.trim().startsWith('- '))
    .slice(-28);

  return {
    id: safeId,
    profile: prof,
    agentsMd: agentsMd.trim(),
    memoryMd: memoryMd.trim(),
    recentMemoriesText: memLines.length ? memLines.join('\n') : '(пока нет записей с прошлых партий)',
    memoryCount: memLines.length,
    agentsPath,
    memoryPath
  };
}

function saveAgentFile(agentId, fileKind, content, agentsDir = DEFAULT_AGENTS_DIR) {
  if (!AGENT_PROFILES[agentId]) throw new Error(`Неизвестный агент: ${agentId}`);
  if (fileKind !== 'AGENTS.md' && fileKind !== 'memory.md') {
    throw new Error(`Недопустимый файл харнесса: ${fileKind}`);
  }
  ensureAgentHarnesses(agentsDir);
  const fullPath = path.join(agentsDir, agentId, fileKind);
  fs.writeFileSync(fullPath, String(content || ''), 'utf8');
  return { agentId, fileKind, fullPath };
}

function appendAgentMemory(agentId, note, { tag = 'заметка', agentsDir = DEFAULT_AGENTS_DIR } = {}) {
  const clean = String(note || '').replace(/\s+/g, ' ').trim();
  if (!clean || !AGENT_PROFILES[agentId]) return null;
  ensureAgentHarnesses(agentsDir);
  const memoryPath = path.join(agentsDir, agentId, 'memory.md');
  const existing = fs.existsSync(memoryPath) ? fs.readFileSync(memoryPath, 'utf8') : '';
  const cleanedBase = existing
    .replace(/\*\(Пока свежий лист[^)]+\)\*\s*/g, '')
    .trimEnd();
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const line = `- \`[${stamp}]\` *(${tag})* ${clean}`;
  const updated = `${cleanedBase}\n${line}\n`;
  fs.writeFileSync(memoryPath, updated, 'utf8');
  return { agentId, line, memoryPath };
}

function listAgentHarnesses(agentsDir = DEFAULT_AGENTS_DIR) {
  ensureAgentHarnesses(agentsDir);
  return AGENT_ORDER.map((id) => {
    const h = loadAgentHarness(id, agentsDir);
    return {
      id: h.id,
      piece: h.profile.piece,
      nameRu: h.profile.nameRu,
      shortName: h.profile.shortName,
      roleBadge: h.profile.roleBadge,
      emoji: h.profile.emoji,
      color: h.profile.color,
      isAnchor: Boolean(h.profile.isAnchor),
      memoryCount: h.memoryCount,
      agentsMd: h.agentsMd,
      memoryMd: h.memoryMd
    };
  });
}

// --- Algorithmic Salience Gate (0 tokens, <1ms) ---

function clampSpeakers(n) {
  const parsed = parseInt(n, 10);
  if (Number.isNaN(parsed)) return 4;
  return Math.max(1, Math.min(6, parsed));
}

function resolveReplyTargetAgent(replyTo, tracker) {
  if (!replyTo) return null;
  if (replyTo.agentId && AGENT_PROFILES[replyTo.agentId]) {
    const sqs = getAgentSquares(tracker, replyTo.agentId);
    return { agentId: replyTo.agentId, square: replyTo.square || sqs[0] || AGENT_PROFILES[replyTo.agentId].homeSquare };
  }
  if (replyTo.square && tracker[replyTo.square]) {
    return { agentId: tracker[replyTo.square], square: replyTo.square };
  }
  if (replyTo.piece) {
    const upper = String(replyTo.piece).toUpperCase();
    for (const [sq, id] of Object.entries(tracker)) {
      if (AGENT_PROFILES[id]?.piece === upper) {
        return { agentId: id, square: sq };
      }
    }
  }
  return null;
}

/**
 * Pick 1 Primary Agent + up to (maxSpeakers - 1) Commentator Agents based on board salience.
 * Everyone else stays silent (0 tokens).
 *
 * Guarantees:
 *   - Move attempt: Touched piece is ALWAYS Primary.
 *   - Open chat ("что делаем чуваки?"): King (king_e1) is ALWAYS Primary (Anchor Co-Pilot).
 *   - Quoted reply / Veto dispute: Targeted/Vetoing piece is Primary, King is priority #1 commentator.
 */
function selectActiveAgents({
  chess,
  context = 'move', // 'move' | 'chat'
  maxSpeakers = 4,
  touchedFrom = null,
  analysis = null,
  positionAnalysis = null,
  replyTo = null,
  pendingVeto = null
}) {
  const budget = clampSpeakers(maxSpeakers);
  const history = chess.history({ verbose: true });
  const tracker = buildPieceTracker(history);

  const aliveByAgent = new Map();
  for (const [sq, id] of Object.entries(tracker)) {
    if (!aliveByAgent.has(id)) aliveByAgent.set(id, []);
    aliveByAgent.get(id).push(sq);
  }

  const pickSquareFor = (agentId, preferredSq = null) => {
    const list = aliveByAgent.get(agentId) || [];
    if (preferredSq && list.includes(preferredSq)) return preferredSq;
    if (agentId === 'pawn_corps' && list.length > 1) {
      // Prefer any promoted pawn-queen/piece first, then the most advanced pawn on the board
      const promoted = list.find((sq) => {
        const cell = chess.get(sq);
        return cell && cell.color === 'w' && cell.type !== 'p';
      });
      if (promoted) return promoted;
      return [...list].sort((a, b) => parseInt(b[1], 10) - parseInt(a[1], 10))[0];
    }
    return list[0] || AGENT_PROFILES[agentId]?.homeSquare || '';
  };

  let primary = null;
  const candidateQueue = [];
  const pushCandidate = (agentId, reason, preferredSq = null, priority = 50) => {
    if (!agentId || !AGENT_PROFILES[agentId]) return;
    if (!aliveByAgent.has(agentId) && agentId !== 'king_e1') return;
    candidateQueue.push({
      agentId,
      square: pickSquareFor(agentId, preferredSq),
      reason,
      priority
    });
  };

  if (context === 'move') {
    const touchedId = (touchedFrom && tracker[touchedFrom]) || fallbackAgentIdForPiece(analysis?.move?.piece, touchedFrom);
    primary = {
      agentId: touchedId,
      square: touchedFrom || pickSquareFor(touchedId),
      reason: 'touched_piece'
    };

    // Priority 1: King wakes up on check, mate threat, castling, or high tension
    const kingUrgent =
      Boolean(analysis?.blackCheckmateIn1) ||
      Boolean(chess.inCheck()) ||
      (analysis?.cpLoss || 0) >= 140 ||
      analysis?.move?.san === 'O-O' ||
      analysis?.move?.san === 'O-O-O';
    pushCandidate('king_e1', kingUrgent ? 'king_danger_or_veto' : 'king_anchor', null, kingUrgent ? 100 : 65);

    // Priority 2: Rival volunteer pieces that own the top alternative moves!
    for (const [idx, cand] of (analysis?.topCandidates || []).entries()) {
      const ownerId = tracker[cand.from];
      if (ownerId && ownerId !== touchedId) {
        pushCandidate(ownerId, `rival_candidate_${cand.san}`, cand.from, 92 - idx * 8);
      }
    }

    // Priority 3: Lively roster color commentators (Queen, Knights, Rooks, Bishops) so banter stays rich
    const colorOrder = ['queen_d1', 'knight_b1', 'knight_g1', 'rook_a1', 'rook_h1', 'bishop_c1', 'bishop_f1', 'pawn_corps'];
    const plySeed = history.length;
    for (let i = 0; i < colorOrder.length; i++) {
      const id = colorOrder[(i + plySeed) % colorOrder.length];
      pushCandidate(id, 'board_banter', null, 40 - i);
    }
  } else {
    // context === 'chat'
    if (replyTo) {
      const target = resolveReplyTargetAgent(replyTo, tracker);
      if (target) {
        primary = { agentId: target.agentId, square: target.square, reason: 'quoted_reply_target' };
      }
    } else if (pendingVeto) {
      const vetoId =
        pendingVeto.agentId ||
        (pendingVeto.from && tracker[pendingVeto.from]) ||
        fallbackAgentIdForPiece(pendingVeto.speakerPiece, pendingVeto.from);
      primary = {
        agentId: vetoId,
        square: pendingVeto.from || pickSquareFor(vetoId),
        reason: 'active_veto_speaker'
      };
    }

    // Open chat ("что делаем чуваки?") -> King is ALWAYS the Permanent Anchor Primary!
    if (!primary) {
      primary = {
        agentId: 'king_e1',
        square: pickSquareFor('king_e1'),
        reason: 'king_anchor_copilot'
      };
    } else if (primary.agentId !== 'king_e1') {
      // If Captain talked to another piece, King STILL gets top commentator priority!
      pushCandidate('king_e1', 'king_anchor_copilot', null, 98);
    }

    // Pieces owning the strongest moves in the current position want to pitch their plan!
    for (const [idx, cand] of (positionAnalysis?.topCandidates || []).entries()) {
      const ownerId = tracker[cand.from];
      if (ownerId) {
        pushCandidate(ownerId, `plan_proposer_${cand.san}`, cand.from, 90 - idx * 8);
      }
    }

    // Hanging pieces scream for help!
    for (const hStr of positionAnalysis?.hangingWhitePieces || []) {
      const sqMatch = String(hStr).match(/\b([a-h][1-8])\b/);
      if (sqMatch && tracker[sqMatch[1]]) {
        pushCandidate(tracker[sqMatch[1]], 'hanging_piece_alert', sqMatch[1], 95);
      }
    }

    // Fill remaining slots with active personalities
    const fallbackOrder = ['queen_d1', 'knight_b1', 'knight_g1', 'rook_a1', 'bishop_c1', 'rook_h1', 'bishop_f1', 'pawn_corps'];
    const plySeed = history.length;
    for (let i = 0; i < fallbackOrder.length; i++) {
      const id = fallbackOrder[(i + plySeed) % fallbackOrder.length];
      pushCandidate(id, 'council_voice', null, 45 - i);
    }
  }

  // Deduplicate and pick top (budget - 1) commentators
  candidateQueue.sort((a, b) => b.priority - a.priority);
  const seen = new Set([primary.agentId]);
  const commentators = [];
  for (const c of candidateQueue) {
    if (commentators.length >= budget - 1) break;
    if (seen.has(c.agentId)) continue;
    seen.add(c.agentId);
    commentators.push(c);
  }

  return {
    primary,
    commentators,
    tracker,
    aliveAgentIds: [...aliveByAgent.keys()],
    budget
  };
}

module.exports = {
  DEFAULT_AGENTS_DIR,
  AGENT_PROFILES,
  AGENT_ORDER,
  buildPieceTracker,
  fallbackAgentIdForPiece,
  getAgentSquares,
  formatSpeakerLabel,
  ensureAgentHarnesses,
  loadAgentHarness,
  saveAgentFile,
  appendAgentMemory,
  listAgentHarnesses,
  clampSpeakers,
  selectActiveAgents
};
