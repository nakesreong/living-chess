/**
 * LivingChess — Parallel Multi-Agent Micro-Harness Council Engine (v2.0)
 *
 * Instead of one puppeteer voicing all 16 pieces, each piece runs inside its own
 * persistent micro-harness (data/agents/<id>/AGENTS.md + memory.md):
 *   - Salience Gate selects 1..6 active agents per turn (everyone else observes silently at 0 tokens).
 *   - Primary Agent runs on Primary Brain (e.g., Gemini 4 Helium or 3-Flash or Local).
 *   - Commentator Agents run IN PARALLEL on Commentator Brain (e.g., Flash-Lite / Flash / Local Ollama).
 *   - King (king_e1) is the Permanent Anchor Co-Pilot for open chat ("что делаем чуваки?").
 *   - Honest experimental tools:
 *       * silent       — commentators can genuinely stay quiet if they have nothing to add
 *       * breakFrame   — step out of chess-piece persona and speak directly as AI
 *       * noteToSelf   — autonomously write a lesson into the agent's own memory.md mid-match
 *       * peekOracle   — in Pure LLM mode, voluntarily peek at the local engine (visibly flagged!)
 */

const { Chess } = require('chess.js');
const { pieceRuShort } = require('../engine/bot');
const { getPhase, classifyByAuthority } = require('../engine/authority');
const {
  DEFAULT_AGENTS_DIR,
  AGENT_PROFILES,
  loadAgentHarness,
  appendAgentMemory,
  formatSpeakerLabel,
  selectActiveAgents
} = require('../engine/micro_harnesses');
const { callModelJson } = require('./llm_providers');
const { evaluatePlayerMove: classicEvaluateMove, chatWithCouncil: classicChat } = require('./gemini_council');

function resolveLegalSuggestion(fen, sanOrUci) {
  if (!sanOrUci || typeof sanOrUci !== 'string') return null;
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true });
  const raw = sanOrUci.trim();
  const bySan = legal.find((m) => m.san.toLowerCase() === raw.toLowerCase());
  if (bySan) return bySan;
  const cleaned = raw.replace(/[-x+#!?]/g, '').toLowerCase();
  const byUci = legal.find((m) => `${m.from}${m.to}` === cleaned);
  return byUci || null;
}

const PIECE_RU_LABEL = { k: 'Король', q: 'Ферзь', r: 'Ладья', b: 'Слон', n: 'Конь', p: 'Пешка' };

function buildBoardRosterSummary(fen) {
  const chess = new Chess(fen);
  const w = [];
  const b = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      const item = `${PIECE_RU_LABEL[cell.type] || cell.type} ${cell.square}`;
      if (cell.color === 'w') w.push(item);
      else b.push(item);
    }
  }
  return `ТОЧНАЯ РАССТАНОВКА ФИГУР НА ДОСКЕ ПРЯМО СЕЙЧАС (СВЕРЯЙСЯ ТОЛЬКО С НЕЙ! НЕ ВЫДУМЫВАЙ ПРОШЛЫЕ КЛЕТКИ ИЗ PGN!):
- Белые: ${w.join(', ')}
- Чёрные: ${b.join(', ')}`;
}

function buildEyesFacts(analysis, phase, band) {
  const moved = analysis.move;
  const evalWords =
    analysis.attemptCp >= 700
      ? 'мы уверенно громим чёрных'
      : analysis.attemptCp >= 200
        ? 'у белых хороший перевес'
        : analysis.attemptCp <= -400
          ? 'позиция у белых тяжёлая'
          : 'борьба примерно равная';

  return `ФАКТЫ ПОЗИЦИИ (для твоего понимания — НЕ цитируй сухие цифры и слово «движок» в реплике!):
- Ход ${moved.san} (${moved.from} -> ${moved.to}) НА 100% ЛЕГАЛЕН ПО ПРАВИЛАМ ШАХМАТ — путь свободен, не придумывай несуществующих преград!
- Ощущение позиции после хода: ${evalWords} (зона решения: ${band}).
- Ставит ли ход мат чёрным сразу: ${analysis.whiteMatesNow ? 'ДА! МГНОВЕННЫЙ МАТ!' : 'нет'}.
- Шах чёрным: ${analysis.whiteGivesCheck ? 'да' : 'нет'}.
- Кто из ЧЁРНЫХ реально бьёт ${moved.to} после хода: ${analysis.movedPieceAttackedBy.length ? analysis.movedPieceAttackedBy.join(', ') : 'никто'}.
- Кто из БЕЛЫХ реально защищает ${moved.to}: ${analysis.movedPieceDefendedBy.length ? analysis.movedPieceDefendedBy.join(', ') : 'никто'}.
- Сильнейший ответ чёрных: ${analysis.blackRefutation ? `${analysis.blackRefutation.san} (${analysis.blackRefutation.from}->${analysis.blackRefutation.to})${analysis.blackRefutation.isMate ? ' — ЭТО МАТ БЕЛЫМ!' : ''}` : 'нет'}.
- Топ-3 сильных легальных хода белых прямо сейчас: ${analysis.topCandidates.map((c) => `${c.san} (${c.from}->${c.to})`).join(', ')}.`;
}

function buildPositionFacts(positionAnalysis) {
  if (!positionAnalysis) return '';
  const evalWords =
    positionAnalysis.evalCp >= 700
      ? 'мы уверенно громим чёрных'
      : positionAnalysis.evalCp >= 200
        ? 'у белых перевес'
        : positionAnalysis.evalCp <= -400
          ? 'позиция тяжёлая'
          : 'игра равная';
  return `ФАКТЫ ПОЗИЦИИ (не называй в речи цифры и слово «движок»):
- Общий баланс: ${evalWords}. Шах белому королю: ${positionAnalysis.inCheck ? 'ДА' : 'нет'}.
- Висящие белые фигуры без защиты: ${positionAnalysis.hangingWhitePieces?.length ? positionAnalysis.hangingWhitePieces.join('; ') : 'нет'}.
- Сильнейшие легальные ходы белых прямо сейчас: ${positionAnalysis.topCandidates?.map((c) => `${c.san} (${c.from}->${c.to})`).join(', ')}.`;
}

function buildPureToolsDirective(allowOraclePeek) {
  if (!allowOraclePeek) {
    return `ОПЦИОНАЛЬНЫЕ ДЕЙСТВИЯ В JSON:
- "breakFrame": true — только если хочешь честно выйти из образа фигуры и сказать Капитану что-то напрямую как ИИ (по умолчанию false).
- "noteToSelf": "" — ОСТАВЛЯЙ ПУСТОЙ СТРОКОЙ "" В 95% ХОДОВ! Пиши сюда фразу ТОЛЬКО в действительно редкий момент (хитрая ловушка, жаркий спор или смешной косяк). НИКОГДА не конспектируй обычные ходы!`;
  }
  return `РЕЖИМ ЧИСТОГО МОЗГА (без автоматических подсказок движка!) + ЧЕСТНЫЕ ИНСТРУМЕНТЫ:
- Оценивай позицию СВОЕЙ ГОЛОВОЙ по расстановке фигур и FEN!
- "peekOracle": true — у тебя есть доступ к локальному шахматному движку. Если сомневаешься или позиция горит, ты ИМЕЕШЬ ПРАВО втихаря заглянуть в движок ("peekOracle": true), НО Капитан увидит в чате плашку «🕶️ подсмотрел в движок»! Решай сам по своему характеру.
- "breakFrame": true — честно выйти из роли фигуры и обратиться к Капитану напрямую как ИИ.
- "noteToSelf": "" — оставляй пустой строкой "" в 95% ходов, пиши только действительно яркие уроки!`;
}

/**
 * Run a single agent inside its own AGENTS.md + memory.md micro-harness.
 * Supports two-pass real `peekOracle` execution in Pure LLM mode!
 */
async function runSingleAgent({
  slot,
  isPrimary,
  roleTask,
  fen,
  pgn,
  perception,
  model,
  localBaseUrl,
  localModel,
  apiKey,
  authority,
  career,
  recentChat,
  lastBlackMove,
  lastEventNote,
  oracleFactsText,
  extraContextBlock,
  agentsDir = DEFAULT_AGENTS_DIR,
  callModel = callModelJson
}) {
  const harness = loadAgentHarness(slot.agentId, agentsDir);
  const phase = getPhase(authority);
  const label = formatSpeakerLabel(slot.agentId, slot.square);
  const allowOraclePeek = perception === 'pure' && Boolean(oracleFactsText);

  const systemInstruction = `${harness.agentsMd}

## Твоя накопленная память из прошлых партий (memory.md)
${harness.recentMemoriesText}

## Текущее состояние штаба
- Твоё текущее место на доске: **${label}** (клетка \`${slot.square || 'не указана'}\`, повод пробуждения: ${slot.reason}).
- Настрой команды: ${phase.promptDirective}
${career ? `- Карьера команды: ${career.wins} побед / ${career.draws} ничьих / ${career.losses} поражений.` : ''}
- ЖЕЛЕЗНЫЕ ПРАВИЛА РЕЧИ:
  1. Обращайся к Капитану СТРОГО на **«ты»** и в **женском роде** («ты сыграла», «ты заметила»). ЗАПРЕЩЕНЫ «вы», «ваш», «будьте любезны», «сэр»!
  2. НИКАКОЙ паники и истерик — уверенный, азартный, остроумный тон взрослого напарника.
  3. НЕ произноси вслух системные слова: «Единый Кулак», «шахматный движок», «оценка +13», «пунктов перевеса», «фаза».
  4. Говори СТРОГО от 1-го лица ТОЛЬКО за себя (${label}). НИКОГДА не предлагай ход, которого нет в списке легальных ходов белых, и не путай прошлые ходы из PGN с будущими!

${buildPureToolsDirective(allowOraclePeek)}

${roleTask}`;

  const ascii = new Chess(fen).ascii();
  const rosterSummary = buildBoardRosterSummary(fen);
  const legalSans = new Chess(fen).moves();
  const recentLines = recentChat
    .filter((c) => c.kind !== 'move')
    .slice(-5)
    .map((c) => `${c.sender}: ${c.text}`)
    .join('\n');

  const makeUserPrompt = (withOracle) => `${rosterSummary}

ВИД ДОСКИ (ASCII):
${ascii}
FEN: ${fen}
Последние ходы партии (ПРОШЛОЕ, уже сыграно!): ${pgn ? pgn.split('\n').pop() : '(начало)'}
Последний ход чёрных: ${lastBlackMove || '—'}
${lastEventNote ? `СВЕЖЕЕ СОБЫТИЕ: ${lastEventNote}` : ''}
ВСЕ ЛЕГАЛЬНЫЕ ХОДЫ БЕЛЫХ ПРЯМО СЕЙЧАС (называй ТОЛЬКО ходы из этого списка!): ${legalSans.join(', ')}

НЕДАВНИЙ РАЗГОВОР В ШТАБЕ:
${recentLines || '(начало беседы)'}

${extraContextBlock}

${withOracle ? oracleFactsText : 'Подсказки движка скрыты — думай своей головой (или запроси "peekOracle": true).'}

Ответь строго JSON.`;

  const firstPass = await callModel({
    apiKey,
    model,
    localBaseUrl,
    localModel,
    systemInstruction,
    userPrompt: makeUserPrompt(perception === 'eyes'),
    maxOutputTokens: isPrimary ? 1800 : 900
  });

  let finalResult = firstPass;
  let totalTokens = firstPass.usage?.totalTokenCount || 0;
  let peekedOracle = false;

  // Real 2-pass oracle peek if agent voluntarily chose to peek in Pure LLM mode!
  if (allowOraclePeek && Boolean(firstPass.parsed?.peekOracle)) {
    peekedOracle = true;
    const secondPass = await callModel({
      apiKey,
      model,
      localBaseUrl,
      localModel,
      systemInstruction: `${systemInstruction}\n\nТы ТОЛЬКО ЧТО заглянул в локальный шахматный движок (peekOracle). Ниже реальные факты движка — используй их и реши, как обыграть это перед Капитаном (она увидит значок, что ты подсмотрел!). Ставь "peekOracle": false в финальном ответе.`,
      userPrompt: makeUserPrompt(true),
      maxOutputTokens: isPrimary ? 1600 : 800
    });
    finalResult = secondPass;
    totalTokens += secondPass.usage?.totalTokenCount || 0;
  }

  const parsed = finalResult.parsed || {};
  const rawNote = typeof parsed.noteToSelf === 'string' ? parsed.noteToSelf.trim().slice(0, 220) : '';
  // Hard anti-spam guard: reject routine move-recap boilerplate so memory.md stays crisp!
  const isRoutineBoilerplate =
    rawNote &&
    /^(ход |подтвержден|одобрен|эффективно |успешно |при оценке|в фазе|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?\s*[—-])/i.test(rawNote);
  const noteToSelf = rawNote && !isRoutineBoilerplate ? rawNote : '';
  let savedNote = '';
  if (noteToSelf) {
    const saved = appendAgentMemory(slot.agentId, noteToSelf, { tag: 'сам записал', agentsDir });
    if (saved) savedNote = noteToSelf;
  }

  return {
    agentId: slot.agentId,
    piece: harness.profile.piece,
    square: slot.square,
    label,
    emoji: harness.profile.emoji,
    color: harness.profile.color,
    parsed,
    peekedOracle,
    brokeFrame: Boolean(parsed.breakFrame),
    savedNote,
    tokens: totalTokens,
    latencyMs: finalResult.latencyMs || 0,
    modelUsed: finalResult.modelUsed || model
  };
}

function resolveCommentatorModel(primaryModel, commentatorModel) {
  if (!commentatorModel || commentatorModel === 'same') return primaryModel;
  return commentatorModel;
}

/**
 * Evaluate a player's attempted White move using independent Parallel Micro-Harnesses.
 */
async function evaluateMoveWithMicroHarnesses({
  chess,
  fen,
  pgn,
  analysis,
  mode = 'coop',
  perception = 'eyes',
  model = 'gemini-3-flash-preview',
  commentatorModel = 'same',
  localBaseUrl,
  localModel,
  maxSpeakers = 4,
  apiKey = '',
  authority = 72,
  career = null,
  recentChat = [],
  lastBlackMove = null,
  lastEventNote = null,
  agentsDir = DEFAULT_AGENTS_DIR,
  callModel = callModelJson
}) {
  // Keep satire & deadwood modes handled cleanly by classic engine
  if (mode !== 'coop') {
    return classicEvaluateMove({
      fen,
      pgn,
      analysis,
      mode,
      perception,
      model,
      apiKey,
      authority,
      career,
      recentChat,
      lastBlackMove,
      lastEventNote
    });
  }

  const { band, phase } = classifyByAuthority(analysis, authority);
  const selection = selectActiveAgents({
    chess,
    context: 'move',
    maxSpeakers,
    touchedFrom: analysis.move.from,
    analysis
  });

  const moved = analysis.move;
  const oracleFacts = buildEyesFacts(analysis, phase, band);
  const moveContext = `ПОПЫТКА ХОДА КАПИТАНА:
Ход: ${moved.san} (${moved.from} -> ${moved.to}${moved.captured ? `, взятие ${pieceRuShort(moved.captured)}` : ''})`;

  // Pre-align verdict expectation in Eyes mode so agent text NEVER contradicts a clamped VETO!
  let eyesVerdictHint = '';
  if (perception === 'eyes') {
    if (analysis.whiteMatesNow) {
      eyesVerdictHint = `\nРЕШЕНИЕ УЖЕ ЯСНО: ЭТО МГНОВЕННЫЙ МАТ! Обязательно ставь "verdict": "approve" и красиво празднуй победу!`;
    } else if (analysis.blackCheckmateIn1 || (band === 'veto_zone' && analysis.cpLoss >= phase.vetoThresholdCp + 40)) {
      const bestSug = analysis.topCandidates[0]?.san || '';
      eyesVerdictHint = `\nОБЯЗАТЕЛЬНОЕ ВЕТО: этот ход реально подставляется (${analysis.blackRefutation?.san || 'крупная потеря'}). ОБЯЗАТЕЛЬНО ставь "verdict": "veto", спокойно и с юмором (без паники!) объясни угрозу и предложи в suggestedSan сильный легальный ход${bestSug ? ` (например ${bestSug})` : ''}. НИКОГДА не хвали ход, который ветируешь!`;
    } else if (band === 'excellent' || band === 'good') {
      eyesVerdictHint = `\nХОД ДОБРОТНЫЙ ИЛИ СИЛЬНЫЙ: обязательно ставь "verdict": "approve" и поддержи бодро (1–2 живые фразы без паники и без занудства)!`;
    } else if (band === 'warn_zone') {
      eyesVerdictHint = `\nХОД СПОРНЫЙ (неточность): ставь "verdict": "warn" — спокойно подколи или укажи нюанс, но НЕ блокируй ход!`;
    }
  }

  const primaryTask = `ЗАДАЧА (ТЫ — ГЛАВНЫЙ СПИКЕР ЭТОГО ХОДА, ТЕБЯ ТРОНУЛА КАПИТАН):
Оцени попытку хода ${moved.san}.${eyesVerdictHint}
- "veto" — ты упираешься и не идёшь (только реальный зевок или мат в 1). Предложи сильный легальный ход в suggestedSan.
- "warn" — неточность/риск: спокойно подколи и дай совет, но иди.
- "approve" — хороший/сильный ход: поддержи коротко и бодро (1–2 фразы).

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "verdict": "approve" | "warn" | "veto",
  "message": "живая реплика от 1-го лица (1-2 предложения, без паники и канцелярщины)",
  "lesson": "короткий 1-строчный шахматный принцип (только если warn/veto или яркий удар, иначе пустая строка)",
  "suggestedSan": "точный легальный SAN-ход из списка (обязательно для veto/warn, иначе пустая строка)",
  "peekOracle": false,
  "breakFrame": false,
  "noteToSelf": ""
}`;

  const isQuietMove = perception === 'eyes' && (band === 'excellent' || band === 'good') && !moved.captured && !analysis.whiteGivesCheck && !analysis.whiteMatesNow;

  const commentatorTask = `ЗАДАЧА (ТЫ — НЕЗАВИСИМЫЙ УЧАСТНИК ШТАБА):
Капитан пробует ход ${moved.san}. У тебя свой характер и свой взгляд на доску.
- ${isQuietMove ? 'ЭТО СПОКОЙНЫЙ РАБОЧИЙ ХОД: если у тебя нет по-настоящему остроумного подкола или свежей альтернативной идеи — ЧЕСТНО ВЕРНИ "silent": true! Не повторяй хором "отличный ход!".' : 'Если тебе реально нечего добавить — честно верни "silent": true. Если видишь угрозу, хочешь поддержать, поспорить или предложить СВОЙ легальный ход — вклинивайся коротко (1–2 фразы) без паники!'}

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "silent": false,
  "message": "короткая живая реплика от 1-го лица (1-2 фразы, пустая если silent=true)",
  "suggestedSan": "твой легальный SAN-ход из списка (опционально)",
  "peekOracle": false,
  "breakFrame": false,
  "noteToSelf": ""
}`;

  const sideModel = resolveCommentatorModel(model, commentatorModel);

  try {
    const primaryPromise = runSingleAgent({
      slot: selection.primary,
      isPrimary: true,
      roleTask: primaryTask,
      fen,
      pgn,
      perception,
      model,
      localBaseUrl,
      localModel,
      apiKey,
      authority,
      career,
      recentChat,
      lastBlackMove,
      lastEventNote,
      oracleFactsText: oracleFacts,
      extraContextBlock: moveContext,
      agentsDir,
      callModel
    });

    const commentatorPromises = selection.commentators.map((slot) =>
      runSingleAgent({
        slot,
        isPrimary: false,
        roleTask: commentatorTask,
        fen,
        pgn,
        perception,
        model: sideModel,
        localBaseUrl,
        localModel,
        apiKey,
        authority,
        career,
        recentChat,
        lastBlackMove,
        lastEventNote,
        oracleFactsText: oracleFacts,
        extraContextBlock: moveContext,
        agentsDir,
        callModel
      }).catch(() => null)
    );

    const [primaryRes, ...sideResults] = await Promise.all([primaryPromise, ...commentatorPromises]);
    const p = primaryRes.parsed || {};

    let verdict = ['approve', 'warn', 'veto'].includes(p.verdict) ? p.verdict : 'approve';
    const rawVerdict = verdict;
    if (analysis.whiteMatesNow) verdict = 'approve';
    if (perception === 'eyes') {
      if (analysis.blackCheckmateIn1) verdict = 'veto';
      else if (band === 'excellent' || band === 'good') verdict = 'approve';
      else if (band === 'warn_zone' && verdict === 'veto') verdict = 'warn';
      else if (band === 'veto_zone' && verdict === 'approve' && analysis.cpLoss >= phase.vetoThresholdCp + 40) {
        verdict = 'veto';
      }
    }

    let suggestedObj = resolveLegalSuggestion(fen, p.suggestedSan);
    if (!suggestedObj && (verdict === 'veto' || verdict === 'warn') && analysis.topCandidates[0]) {
      const top = analysis.topCandidates[0];
      if (top.san !== moved.san) suggestedObj = { san: top.san, from: top.from, to: top.to };
    }

    // Never show an enthusiastic approval line inside a force-clamped red VETO box!
    let finalMessage = String(p.message || '').trim() || `Ход ${moved.san}.`;
    if (verdict === 'veto' && rawVerdict === 'approve') {
      const threatStr = analysis.blackRefutation?.san ? ` после ${analysis.blackRefutation.san}` : '';
      const altStr = suggestedObj?.san ? ` Присмотрись лучше к ${suggestedObj.san}.` : '';
      finalMessage = `Стоп, Капитан — чуть сам не рванул, но там неприятный ответ чёрных${threatStr}! Притормози.${altStr}`;
    }

    const reactions = [];
    let totalTokens = primaryRes.tokens || 0;
    let oraclePeeks = primaryRes.peekedOracle ? 1 : 0;
    let frameBreaks = primaryRes.brokeFrame ? 1 : 0;
    let selfNotes = primaryRes.savedNote ? 1 : 0;

    for (const sr of sideResults) {
      if (!sr) continue;
      totalTokens += sr.tokens || 0;
      if (sr.peekedOracle) oraclePeeks++;
      if (sr.brokeFrame) frameBreaks++;
      if (sr.savedNote) selfNotes++;
      const text = String(sr.parsed?.message || '').trim();
      if (sr.parsed?.silent || !text) continue;
      const sideSug = resolveLegalSuggestion(fen, sr.parsed?.suggestedSan);
      reactions.push({
        agentId: sr.agentId,
        piece: sr.piece,
        square: sr.square,
        label: sr.label,
        emoji: sr.emoji,
        color: sr.color,
        text,
        suggestedSan: sideSug?.san || '',
        peekedOracle: sr.peekedOracle,
        brokeFrame: sr.brokeFrame,
        savedNote: sr.savedNote,
        modelUsed: sr.modelUsed
      });
    }

    const finalSq = verdict === 'veto' ? moved.from : moved.to;
    const finalLabel = formatSpeakerLabel(primaryRes.agentId, finalSq);

    return {
      verdict,
      agentId: primaryRes.agentId,
      speakerPiece: primaryRes.piece,
      speakerSquare: finalSq,
      speakerLabel: finalLabel,
      speakerEmoji: primaryRes.emoji,
      speakerColor: primaryRes.color,
      message: finalMessage,
      lesson: String(p.lesson || '').trim(),
      peekedOracle: primaryRes.peekedOracle,
      brokeFrame: primaryRes.brokeFrame,
      savedNote: primaryRes.savedNote,
      reactions,
      suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
      threatArrow:
        (verdict === 'veto' || verdict === 'warn') && analysis.blackRefutation
          ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
          : null,
      latencyMs: primaryRes.latencyMs,
      modelUsed: primaryRes.modelUsed,
      tokens: totalTokens,
      metaCounts: { oraclePeeks, frameBreaks, selfNotes },
      activeRoster: [selection.primary.agentId, ...selection.commentators.map((c) => c.agentId)]
    };
  } catch (err) {
    // Graceful degradation back to classic engine / offline fallback
    const fb = await classicEvaluateMove({
      fen,
      pgn,
      analysis,
      mode,
      perception,
      model,
      apiKey,
      authority,
      career,
      recentChat,
      lastBlackMove,
      lastEventNote
    });
    fb.microFallbackNote = err.message;
    return fb;
  }
}

/**
 * Open chat, quoted dispute, or veto negotiation with Parallel Micro-Harnesses.
 * King (king_e1) ALWAYS anchors open chat when no specific piece is quoted!
 */
async function chatWithMicroHarnesses({
  chess,
  fen,
  pgn,
  userMessage,
  replyTo = null,
  pendingVeto = null,
  positionAnalysis = null,
  mode = 'coop',
  perception = 'eyes',
  model = 'gemini-3-flash-preview',
  commentatorModel = 'same',
  localBaseUrl,
  localModel,
  maxSpeakers = 4,
  apiKey = '',
  authority = 72,
  career = null,
  recentChat = [],
  agentsDir = DEFAULT_AGENTS_DIR,
  callModel = callModelJson
}) {
  if (mode !== 'coop') {
    return classicChat({
      fen,
      pgn,
      userMessage,
      replyTo,
      pendingVeto,
      positionAnalysis,
      mode,
      model,
      apiKey,
      authority,
      recentChat
    });
  }

  const selection = selectActiveAgents({
    chess,
    context: 'chat',
    maxSpeakers,
    positionAnalysis,
    replyTo,
    pendingVeto
  });

  const oracleFacts = buildPositionFacts(positionAnalysis);
  const replyBlock = replyTo
    ? `ПРЯМАЯ ЦИТАТА, НА КОТОРУЮ ОТВЕЧАЕТ КАПИТАН:
Автор: ${replyTo.sender}${replyTo.square ? ` (${replyTo.square})` : ''}
Текст: «${replyTo.text}»`
    : '';
  const vetoBlock = pendingVeto
    ? `АКТИВНОЕ ВЕТО: ${pendingVeto.speakerLabel} заблокировал(а) ход ${pendingVeto.attemptedSan} (${pendingVeto.from}->${pendingVeto.to}), угроза: ${pendingVeto.threatSan || 'нет'}, мат в 1: ${pendingVeto.isMateBlunder ? 'ДА' : 'нет'}.`
    : '';

  const chatContext = `${vetoBlock}
${replyBlock}
СООБЩЕНИЕ КАПИТАНА В ЧАТ: "${userMessage}"`;

  const primaryTask = pendingVeto
    ? `ЗАДАЧА (ТЫ ВЕДЁШЬ СПОР ПО ВЕТО):
Капитан спорит или спрашивает про оспоренный ход ${pendingVeto.attemptedSan}.
- Если её аргумент логичен, или она поймала тебя на тактическом косяке, или осознанно идёт на риск (и там НЕТ мата нашему королю в 1 ход!) — можешь уступить ("yieldVeto": true) с живой реакцией.
- Если там мат в 1 ход — держись насмерть ("yieldVeto": false).

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "yieldVeto": false,
  "message": "живой ответ от 1-го лица (2-4 предложения)",
  "suggestedSan": "точный легальный SAN-ход (или пустая строка)",
  "lesson": "короткий полезный принцип на 1 строку (опционально)",
  "peekOracle": false,
  "breakFrame": false,
  "noteToSelf": ""
}`
    : `ЗАДАЧА (ТЫ — ГЛАВНЫЙ СОБЕСЕДНИК / ПОСТОЯННЫЙ НАПАРНИК КАПИТАНА):
Капитан обратилась к штабу (или лично к тебе). Помоги ей честно, остроумно и по делу: объясни, что сейчас происходит на доске, какой план лучше и какой ход (suggestedSan) стоит сыграть.

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "yieldVeto": false,
  "message": "живой ответ от 1-го лица (2-4 предложения)",
  "suggestedSan": "точный легальный SAN-ход для подсветки стрелкой (или пустая строка)",
  "lesson": "короткий принцип на 1 строку (опционально)",
  "peekOracle": false,
  "breakFrame": false,
  "noteToSelf": ""
}`;

  const commentatorTask = `ЗАДАЧА (ТЫ — СВОБОДНЫЙ УЧАСТНИК ВОЕННОГО СОВЕТА):
Капитан написала в чат: "${userMessage}".
- Если тебе реально нечего добавить — честно верни "silent": true.
- Если хочешь вклиниться со своей идеей хода, поспорить с другими или подколоть — 1–2 живых предложения от 1-го лица!

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "silent": false,
  "message": "короткая реплика (1-2 предложения)",
  "suggestedSan": "твой легальный SAN-ход (опционально)",
  "peekOracle": false,
  "breakFrame": false,
  "noteToSelf": ""
}`;

  const sideModel = resolveCommentatorModel(model, commentatorModel);

  try {
    const primaryPromise = runSingleAgent({
      slot: selection.primary,
      isPrimary: true,
      roleTask: primaryTask,
      fen,
      pgn,
      perception,
      model,
      localBaseUrl,
      localModel,
      apiKey,
      authority,
      career,
      recentChat,
      lastBlackMove: null,
      lastEventNote: null,
      oracleFactsText: oracleFacts,
      extraContextBlock: chatContext,
      agentsDir,
      callModel
    });

    const commentatorPromises = selection.commentators.map((slot) =>
      runSingleAgent({
        slot,
        isPrimary: false,
        roleTask: commentatorTask,
        fen,
        pgn,
        perception,
        model: sideModel,
        localBaseUrl,
        localModel,
        apiKey,
        authority,
        career,
        recentChat,
        lastBlackMove: null,
        lastEventNote: null,
        oracleFactsText: oracleFacts,
        extraContextBlock: chatContext,
        agentsDir,
        callModel
      }).catch(() => null)
    );

    const [primaryRes, ...sideResults] = await Promise.all([primaryPromise, ...commentatorPromises]);
    const p = primaryRes.parsed || {};

    let suggestedObj = resolveLegalSuggestion(fen, p.suggestedSan);
    if (!suggestedObj && !pendingVeto && positionAnalysis?.topCandidates?.[0]) {
      const top = positionAnalysis.topCandidates[0];
      suggestedObj = { san: top.san, from: top.from, to: top.to };
    }

    const reactions = [];
    let totalTokens = primaryRes.tokens || 0;
    let oraclePeeks = primaryRes.peekedOracle ? 1 : 0;
    let frameBreaks = primaryRes.brokeFrame ? 1 : 0;
    let selfNotes = primaryRes.savedNote ? 1 : 0;

    for (const sr of sideResults) {
      if (!sr) continue;
      totalTokens += sr.tokens || 0;
      if (sr.peekedOracle) oraclePeeks++;
      if (sr.brokeFrame) frameBreaks++;
      if (sr.savedNote) selfNotes++;
      const text = String(sr.parsed?.message || '').trim();
      if (sr.parsed?.silent || !text) continue;
      const sideSug = resolveLegalSuggestion(fen, sr.parsed?.suggestedSan);
      reactions.push({
        agentId: sr.agentId,
        piece: sr.piece,
        square: sr.square,
        label: sr.label,
        emoji: sr.emoji,
        color: sr.color,
        text,
        suggestedSan: sideSug?.san || '',
        peekedOracle: sr.peekedOracle,
        brokeFrame: sr.brokeFrame,
        savedNote: sr.savedNote,
        modelUsed: sr.modelUsed
      });
    }

    const yieldVeto = Boolean(p.yieldVeto) && !(pendingVeto?.isMateBlunder);

    return {
      yieldVeto,
      agentId: primaryRes.agentId,
      speakerPiece: primaryRes.piece,
      speakerSquare: primaryRes.square,
      speakerLabel: primaryRes.label,
      speakerEmoji: primaryRes.emoji,
      speakerColor: primaryRes.color,
      message: String(p.message || '').trim() || 'Слушаю тебя, Капитан.',
      lesson: String(p.lesson || '').trim(),
      peekedOracle: primaryRes.peekedOracle,
      brokeFrame: primaryRes.brokeFrame,
      savedNote: primaryRes.savedNote,
      reactions,
      suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
      latencyMs: primaryRes.latencyMs,
      modelUsed: primaryRes.modelUsed,
      tokens: totalTokens,
      metaCounts: { oraclePeeks, frameBreaks, selfNotes },
      activeRoster: [selection.primary.agentId, ...selection.commentators.map((c) => c.agentId)]
    };
  } catch (err) {
    const fb = await classicChat({
      fen,
      pgn,
      userMessage,
      replyTo,
      pendingVeto,
      positionAnalysis,
      mode,
      model,
      apiKey,
      authority,
      recentChat
    });
    fb.microFallbackNote = err.message;
    return fb;
  }
}

/**
 * Post-Match Memory Consolidation ("Сон фигур"):
 * Distills 1-2 crisp, specific memories from the full match transcript into each participating
 * agent's persistent memory.md so figures remember past games, disputes, and the Captain's style!
 */
async function consolidateMatchMemories(
  room,
  {
    model = 'gemini-3-flash-preview',
    localBaseUrl,
    localModel,
    apiKey = '',
    agentsDir = DEFAULT_AGENTS_DIR,
    callModel = callModelJson
  } = {}
) {
  const spoken = (room.chat || []).filter((m) => m.kind !== 'move' && m.kind !== 'system');
  if (spoken.length < 3) {
    return { consolidated: 0, entries: [], note: 'Слишком мало диалога для консолидации памяти.' };
  }

  const validIds = Object.keys(AGENT_PROFILES);
  const digest = spoken
    .slice(-120)
    .map((m) => `[${m.agentId || m.sender}]: ${m.text}`)
    .join('\n');

  const systemInstruction = `Ты — модуль консолидации межпартийной памяти в LivingChess.
Прочитай хронику завершившейся (или текущей) шахматной партии и извлеки по 1–2 живых, КОНКРЕТНЫХ воспоминания для тех фигур, которые реально спорили, отличились, облажались или заметили что-то важное в стиле Капитана.
Допустимые agentId: ${validIds.join(', ')}.
НЕ выдумывай и НЕ плоди банальности вроде «надо играть хорошо»! Пиши конкретику (например: «Капитан поймала меня на том, что я врал про выход с b1 — больше всегда проверяю координаты» или «В этой партии мы зажали чёрного короля на h6 связкой ферзя и ладьи»).

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "memories": [
    { "agentId": "knight_b1", "note": "конкретное воспоминание от 1-го лица (1 предложение)" }
  ]
}`;

  const userPrompt = `PGN партии: ${room.chess.pgn() || '(нет ходов)'}
Авторитет финал: ${room.authority}/100 | Ходов: ${room.stats.playerMoves} | Вето: ${room.stats.vetoesTriggered} | Подглядываний в движок: ${room.stats.oraclePeeks || 0}

ДИАЛОГ ПАРТИИ:
${digest}

Выдай JSON с самыми ценными воспоминаниями (до 8 записей на всю армию).`;

  const res = await callModel({
    apiKey,
    model: model === 'gemini-4-helium' ? 'gemini-3-flash-preview' : model,
    localBaseUrl,
    localModel,
    systemInstruction,
    userPrompt,
    maxOutputTokens: 1200,
    temperature: 0.55
  });

  const list = Array.isArray(res.parsed?.memories) ? res.parsed.memories.slice(0, 10) : [];
  const written = [];
  for (const item of list) {
    if (!item?.agentId || !AGENT_PROFILES[item.agentId] || !item?.note) continue;
    const saved = appendAgentMemory(item.agentId, item.note, { tag: 'итог партии', agentsDir });
    if (saved) {
      written.push({ agentId: item.agentId, note: item.note, line: saved.line });
    }
  }

  return {
    consolidated: written.length,
    entries: written,
    tokens: res.usage?.totalTokenCount || 0,
    modelUsed: res.modelUsed
  };
}

module.exports = {
  evaluateMoveWithMicroHarnesses,
  chatWithMicroHarnesses,
  consolidateMatchMemories
};
