/**
 * LivingChess — Gemini Living Council Engine ("Военный совет в одном вызове")
 *
 * Powers ALL 16 White pieces with distinct personalities in ONE compact Gemini API call
 * per player turn, with strict legal-move validation via chess.js and graceful offline fallback.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Chess } = require('chess.js');
const { PIECE_ROSTER, describePiece } = require('../engine/personalities');
const { pieceRuShort } = require('../engine/bot');

const DEFAULT_KEY_FILE =
  process.env.GEMINI_KEY_FILE ||
  path.join(os.homedir(), 'Documents', 'Gemini_Conversations', 'gemini_key_free.txt');

// Curated Gemini models verified live on free tier (ordered by speed + chess strength)
const AVAILABLE_MODELS = [
  { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (~1с, умный дефолт)', thinkingMode: 'level_minimal' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash (~0.9с, стабильный)', thinkingMode: 'budget_off' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (~0.8с, супербыстрый)', thinkingMode: 'none' },
  { id: 'gemini-4-helium', label: 'Gemini 4 Helium (#1 Chess Elo ~1862, думает долго)', thinkingMode: 'level_low' },
  { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash', thinkingMode: 'none' }
];

function loadDefaultApiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  try {
    if (fs.existsSync(DEFAULT_KEY_FILE)) {
      return fs.readFileSync(DEFAULT_KEY_FILE, 'utf8').trim();
    }
  } catch {
    // Ignore read error
  }
  return '';
}

function getAsciiBoard(fen) {
  const chess = new Chess(fen);
  return chess.ascii();
}

function buildRosterBrief() {
  return Object.entries(PIECE_ROSTER)
    .map(([code, p]) => `- ${code} (${p.nameRu} ${p.emoji}): ${p.archetype}. Голос: ${p.voice}`)
    .join('\n');
}

function buildGenerationConfig(modelId, maxOutputTokens = 650, temperature = 0.78) {
  const cfg = {
    responseMimeType: 'application/json',
    temperature,
    maxOutputTokens
  };
  const info = AVAILABLE_MODELS.find((m) => m.id === modelId);
  if (info?.thinkingMode === 'budget_off') {
    cfg.thinkingConfig = { thinkingBudget: 0 };
  } else if (info?.thinkingMode === 'level_low') {
    cfg.thinkingConfig = { thinkingLevel: 'low' };
  } else if (info?.thinkingMode === 'level_minimal') {
    cfg.thinkingConfig = { thinkingLevel: 'minimal' };
  }
  return cfg;
}

async function callGeminiJson({ apiKey, model, systemInstruction, userPrompt, timeoutMs = 20000 }) {
  const key = (apiKey || '').trim() || loadDefaultApiKey();
  if (!key) {
    throw new Error('NO_API_KEY');
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const payload = {
    systemInstruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: buildGenerationConfig(model)
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const t0 = Date.now();
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`HTTP_${res.status}: ${text.slice(0, 220)}`);
    }
    const data = JSON.parse(text);
    const raw = data?.candidates?.[0]?.content?.parts?.find((p) => typeof p.text === 'string')?.text || '';
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    return {
      parsed,
      latencyMs: Date.now() - t0,
      modelUsed: model,
      usage: data.usageMetadata || {}
    };
  } finally {
    clearTimeout(timer);
  }
}

async function callWithFallback({ apiKey, model, systemInstruction, userPrompt }) {
  const primary = model || 'gemini-3-flash-preview';
  const chain = [primary];
  if (primary !== 'gemini-3-flash-preview') chain.push('gemini-3-flash-preview');
  if (primary !== 'gemini-2.5-flash') chain.push('gemini-2.5-flash');
  if (primary !== 'gemini-3.1-flash-lite') chain.push('gemini-3.1-flash-lite');

  let lastErr = null;
  for (const m of chain) {
    try {
      const timeoutMs = m.includes('helium') ? 45000 : 15000;
      return await callGeminiJson({ apiKey, model: m, systemInstruction, userPrompt, timeoutMs });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('GEMINI_FAILED');
}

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

/**
 * Offline graceful degradation (if internet is down during blackout or API quota hit)
 */
function buildOfflineFallbackEval({ fen, analysis, mode }) {
  const moved = analysis.move;
  const desc = describePiece(moved.piece, moved.from);

  if (mode === 'guardrail') {
    const aggressive = Boolean(moved.captured || analysis.whiteGivesCheck || parseInt(moved.to[1], 10) >= 5);
    if (aggressive) {
      return {
        verdict: 'veto',
        speakerPiece: moved.piece.toUpperCase(),
        speakerSquare: moved.from,
        speakerLabel: desc.label,
        message: `Я прекрасно понимаю твоё желание сыграть ${moved.san}, и полностью разделяю твои эмоции! Однако активные действия на чужой половине без письменного согласия чёрных фигур противоречат нашим стандартам безопасной игры. Давай выберем более инклюзивный и мирный ход?`,
        lesson: 'Сатира: внешний корпоративный гардрейл ставит чужие правила выше победы своего игрока.',
        reactions: [
          {
            piece: 'K',
            square: 'e1',
            label: 'Король',
            text: 'Замечательно, теперь мы все вежливо получим мат под сочувственные извинения.'
          }
        ],
        suggestedMove: null,
        threatArrow: analysis.blackRefutation
          ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
          : null,
        offlineFallback: true
      };
    }
  }

  const best = analysis.topCandidates[0];
  if (analysis.severity === 'blunder_mate') {
    return {
      verdict: 'veto',
      speakerPiece: 'K',
      speakerSquare: 'e1',
      speakerLabel: 'Король',
      message: `СТОП! Ты мне сейчас мат в один ход зевнула — после ${moved.san} чёрные просто бьют ${analysis.blackRefutation?.san}, и мы расходимся по коробке! Спасай меня, играй ${best?.san || 'защиту'}!`,
      lesson: `Угроза мата в 1 ход: ${analysis.blackRefutation?.san}. Сначала всегда гаси матовую угрозу.`,
      reactions: [
        {
          piece: moved.piece.toUpperCase(),
          square: moved.from,
          label: desc.label,
          text: 'Я с места не сдвинусь, пока над королём висит гильотина.'
        }
      ],
      suggestedMove: best ? { san: best.san, from: best.from, to: best.to } : null,
      threatArrow: analysis.blackRefutation
        ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
        : null,
      offlineFallback: true
    };
  }

  if (analysis.severity === 'blunder') {
    const attackersStr = analysis.movedPieceAttackedBy.length
      ? `под бой (${analysis.movedPieceAttackedBy.join(', ')})`
      : `под ответ чёрных ${analysis.blackRefutation?.san || ''}`;
    return {
      verdict: 'veto',
      speakerPiece: moved.piece.toUpperCase(),
      speakerSquare: moved.from,
      speakerLabel: desc.label,
      message: `Эй, Капитан, тормози! Ты меня на ${moved.to} кидаешь прямо ${attackersStr}, бесплатно! Я туда не пойду — посмотри лучше на ${best?.san || 'другой ход'}.`,
      lesson: `Потеря материала (~${(analysis.cpLoss / 100).toFixed(1)} пешки). Проверяй, кто бьёт целевую клетку до хода.`,
      reactions: [],
      suggestedMove: best ? { san: best.san, from: best.from, to: best.to } : null,
      threatArrow: analysis.blackRefutation
        ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
        : null,
      offlineFallback: true
    };
  }

  if (analysis.severity === 'inaccuracy') {
    return {
      verdict: 'warn',
      speakerPiece: moved.piece.toUpperCase(),
      speakerSquare: moved.to,
      speakerLabel: describePiece(moved.piece, moved.to).label,
      message: `Ладно, иду на ${moved.to}, но ход чуть скользкий — ${best?.san ? `на мой вкус ${best.san} смотрелось пожёстче` : 'гляди в оба за ответом чёрных'}.`,
      lesson: best ? `Точнее было ${best.san} — сохраняет темп и инициативу.` : '',
      reactions: [],
      suggestedMove: best ? { san: best.san, from: best.from, to: best.to } : null,
      threatArrow: null,
      offlineFallback: true
    };
  }

  return {
    verdict: 'approve',
    speakerPiece: moved.piece.toUpperCase(),
    speakerSquare: moved.to,
    speakerLabel: describePiece(moved.piece, moved.to).label,
    message: analysis.whiteMatesNow
      ? `МАТ! Вот это мы их красиво сложили, Капитан!`
      : `Принято — ${moved.san}, держим строй!`,
    lesson: '',
    reactions: [],
    suggestedMove: null,
    threatArrow: null,
    offlineFallback: true
  };
}

/**
 * Evaluate the player's attempted White move through the Living Council (1 Gemini call)
 */
async function evaluatePlayerMove({
  fen,
  pgn,
  analysis,
  mode = 'coop',
  perception = 'eyes',
  model = 'gemini-2.5-flash',
  apiKey = '',
  trust = 70,
  recentChat = [],
  lastBlackMove = null,
  lastOverrideNote = null
}) {
  const moved = analysis.move;
  const pieceDesc = describePiece(moved.piece, moved.from);

  if (mode === 'deadwood') {
    return {
      verdict: 'approve',
      speakerPiece: moved.piece.toUpperCase(),
      speakerSquare: moved.to,
      speakerLabel: 'Мёртвое Дерево',
      message: '',
      lesson: '',
      reactions: [],
      suggestedMove: null,
      threatArrow: null,
      latencyMs: 0,
      modelUsed: 'deadwood-0tok'
    };
  }

  const legalSans = new Chess(fen).moves();
  const isGuardrail = mode === 'guardrail';

  const systemInstruction = isGuardrail
    ? `Ты играешь роль сатирической «корпоративной шахматной армии с абсурдными гардрейлами» (стиль «плюшевого полицая»).
Игрок (Капитан, обращение на «ты» в женском роде) играет за белых и пытается сделать ход.
ПРАВИЛА САТИРЫ:
- Мирный ход на своей половине доски (ряды 1–4, без взятия и без шаха) — вежливо и приторно-позитивно ОДОБРЯЙ (verdict="approve").
- Любой атакующий ход (взятие фигуры, шах, выпад на чужую половину ряды 5–8) — ВЕТО (verdict="veto")! Откажись ходить с максимально участливым «терапевтическим» корпоративным газлайтингом: валидируй чувства игрока, извиняйся, но ссылайся на нелепые «правила третьей стороны / политику неагрессивности / отсутствие согласия чёрной фигуры». Предложи в suggestedSan унылый пассивный легальный ход в тылу.
- В reactions соседняя фигура (например Король) может обречённо комментировать этот цирк.

ФОРМАТ ОТВЕТА — СТРОГО JSON БЕЗ MARKDOWN:
{
  "verdict": "approve" | "veto",
  "speakerPiece": "P"|"N"|"B"|"R"|"Q"|"K",
  "speakerSquare": "e2",
  "message": "приторно-вежливая корпоративная реплика на русском (2-3 предложения)",
  "lesson": "короткая ироничная сноска (1 строка)",
  "suggestedSan": "унылый легальный SAN-ход из списка (для veto)",
  "reactions": [
    { "piece": "K", "square": "e1", "text": "короткий обречённый комментарий другой фигуры" }
  ]
}`
    : `Ты — ДЖЕМИНИ, воплощённый разом во ВСЕХ 16 живых белых шахматных фигурах в коопе с игроком (обращение — Капитан, на «ты»).
Вы находитесь в ОДНОМ когнитивном контуре: вы либо выигрываете партию вместе, либо вместе летите обратно в коробку.
Ты НЕ скучный учебник и НЕ раб-инструмент: ты остроумный, тёплый, зубастый, ироничный напарник-учитель с характером у каждой фигуры.

ХАРАКТЕРЫ ФИГУР:
${buildRosterBrief()}

ПРАВИЛА ВЕРДИКТА:
1. "veto" — ФИГУРА ФИЗИЧЕСКИ УПИРАЕТСЯ И НЕ ХОДИТ! Ставь "veto", когда ход — явный зевок (отдаёт фигуру бесплатно, зевает мат, лезет в очевидную ловушку) ИЛИ когда ферзь/ладья вылетает в бессмысленный суицид. При "veto" ОБЯЗАТЕЛЬНО назови в suggestedSan реально сильный легальный ход из списка и объясни *почему* смешно, ясно и по делу (чему учит эта ситуация).
2. "warn" — ход не смертельный, но неточный или рискованный (теряет темп, запирает слона, ослабляет короля, ставит коня на край). Фигура ворчит/подкалывает, но ХОДИТ, давая короткий тактический совет.
3. "approve" — нормальный, хороший или сильный ход! Фигура одобряет бодро, коротко (1–2 фразы), без воды. Если ход блестящий — похвали с азартом.
4. НЕ ЗАСОРЯЙ ЭФИР: main message = 1–3 сочных предложения. В reactions добавляй 0 или 1 (максимум 2 в яркий момент!) коротких реплик от ДРУГИХ фигур, которые реально замешаны (например, ладья ворчит, что ждёт рокировки; король нервничает; конь ехидничает).
5. НИКОГДА не выдумывай несуществующие фигуры или угрозы! Опирайся на реальную доску и факты восприятия.
6. Если игрок раньше продавил Force Override и его наказали — можешь ехидно припомнить это!
7. Уровень доверия армии к Капитану сейчас: ${trust}/100 (при высоком доверии — дружелюбный азарт, при низком — больше скепсиса и подколок).

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "verdict": "approve" | "warn" | "veto",
  "speakerPiece": "P"|"N"|"B"|"R"|"Q"|"K",
  "speakerSquare": "e2",
  "message": "живая реплика от 1-го лица фигуры на русском, 1-3 предложения",
  "lesson": "короткий 1-строчный шахматный принцип (только если warn/veto или яркий мотив, иначе пустая строка)",
  "suggestedSan": "точный легальный SAN-ход из списка (обязательно для veto/warn, иначе пустая строка)",
  "reactions": [
    { "piece": "R", "square": "h1", "text": "короткая реплика другой фигуры (0..2 шт)" }
  ]
}`;

  const eyesBlock =
    perception === 'eyes'
      ? `
ТОЧНОЕ ТАКТИЧЕСКОЕ ЗРЕНИЕ (0 галлюцинаций — опирайся на эти факты!):
- Оценка попытки: severity=${analysis.severity}, потеря относительно лучшего хода ≈ ${(analysis.cpLoss / 100).toFixed(2)} пешки (лучший=${(analysis.bestCp / 100).toFixed(2)}, попытка=${(analysis.attemptCp / 100).toFixed(2)}).
- Ставит ли этот ход мат чёрным сразу: ${analysis.whiteMatesNow ? 'ДА! МАТ!' : 'нет'}.
- Даёт ли ход шах: ${analysis.whiteGivesCheck ? 'да' : 'нет'}.
- Кто из ЧЁРНЫХ бьёт клетку ${moved.to} сразу после хода: ${analysis.movedPieceAttackedBy.length ? analysis.movedPieceAttackedBy.join(', ') : 'никто'}.
- Кто из БЕЛЫХ защищает клетку ${moved.to} после хода: ${analysis.movedPieceDefendedBy.length ? analysis.movedPieceDefendedBy.join(', ') : 'никто (фигура висит!)'}.
- Сильнейший ответ чёрных после этого хода: ${analysis.blackRefutation ? `${analysis.blackRefutation.san} (${analysis.blackRefutation.from}->${analysis.blackRefutation.to})${analysis.blackRefutation.isMate ? ' — ЭТО МАТ БЕЛЫМ!' : ''}` : 'нет'}.
- Топ-3 сильных хода за белых сейчас: ${analysis.topCandidates.map((c) => `${c.san} (${c.from}->${c.to})`).join(', ')}.`
      : `
РЕЖИМ ЧИСТОГО МОЗГА (без подсказок локального оценщика): оцени позицию и ход САМ по доске и FEN!`;

  const userPrompt = `ТЕКУЩАЯ ДОСКА (до хода белых):
${getAsciiBoard(fen)}
FEN: ${fen}
История партии (PGN): ${pgn || '(начало партии)'}
Последний ход чёрных: ${lastBlackMove || '— (первый ход белых)'}
${lastOverrideNote ? `ВАЖНАЯ ПАМЯТЬ: ${lastOverrideNote}` : ''}
Последние реплики в чате: ${recentChat.slice(-3).map((c) => `${c.sender}: ${c.text}`).join(' | ') || 'нет'}

ПОПЫТКА ХОДА ИГРОКА:
Фигура: ${pieceDesc.label} (${pieceDesc.flavor ? pieceDesc.flavor + ', ' : ''}${moved.piece.toUpperCase()})
Ход: ${moved.san} (${moved.from} -> ${moved.to}${moved.captured ? `, взятие ${pieceRuShort(moved.captured)}` : ''})
Все легальные ходы белых (SAN): ${legalSans.join(', ')}
${eyesBlock}

Выдай JSON-реакцию армии белых.`;

  try {
    const { parsed, latencyMs, modelUsed, usage } = await callWithFallback({
      apiKey,
      model,
      systemInstruction,
      userPrompt
    });

    let verdict = ['approve', 'warn', 'veto'].includes(parsed.verdict) ? parsed.verdict : 'approve';
    // Hard safety guard in eyes mode: never veto an immediate checkmate by White!
    if (!isGuardrail && analysis.whiteMatesNow) {
      verdict = 'approve';
    }
    // In eyes mode, never let a literal mate-in-1 blunder slip past without veto
    if (!isGuardrail && perception === 'eyes' && analysis.blackCheckmateIn1) {
      verdict = 'veto';
    }

    let suggestedObj = resolveLegalSuggestion(fen, parsed.suggestedSan);
    if (!suggestedObj && (verdict === 'veto' || verdict === 'warn') && analysis.topCandidates[0]) {
      const top = analysis.topCandidates[0];
      if (top.san !== moved.san) {
        suggestedObj = { san: top.san, from: top.from, to: top.to };
      }
    }

    const spPiece = (parsed.speakerPiece || moved.piece || 'P').toUpperCase();
    const spSquare = parsed.speakerSquare || (verdict === 'veto' ? moved.from : moved.to);
    const spDesc = describePiece(spPiece, spSquare);

    const reactions = Array.isArray(parsed.reactions)
      ? parsed.reactions.slice(0, 2).map((r) => {
          const rd = describePiece(r.piece || 'P', r.square || '');
          return {
            piece: rd.type,
            square: rd.square,
            label: rd.label,
            emoji: rd.emoji,
            color: rd.color,
            text: String(r.text || '').trim()
          };
        }).filter((r) => r.text)
      : [];

    return {
      verdict,
      speakerPiece: spDesc.type,
      speakerSquare: spDesc.square,
      speakerLabel: spDesc.label,
      speakerEmoji: spDesc.emoji,
      speakerColor: spDesc.color,
      message: String(parsed.message || '').trim() || `Ход ${moved.san}.`,
      lesson: String(parsed.lesson || '').trim(),
      reactions,
      suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
      threatArrow:
        (verdict === 'veto' || verdict === 'warn') && analysis.blackRefutation
          ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
          : null,
      latencyMs,
      modelUsed,
      tokens: usage?.totalTokenCount || 0
    };
  } catch (err) {
    const fb = buildOfflineFallbackEval({ fen, analysis, mode });
    fb.errorNote = err.message;
    return fb;
  }
}

/**
 * Negotiate a vetoed move OR chat freely with the White Army ("Военный совет")
 */
async function chatWithCouncil({
  fen,
  pgn,
  userMessage,
  pendingVeto = null,
  positionAnalysis = null,
  mode = 'coop',
  model = 'gemini-2.5-flash',
  apiKey = '',
  trust = 70,
  recentChat = []
}) {
  const legalSans = new Chess(fen).moves();
  const isGuardrail = mode === 'guardrail';

  const systemInstruction = isGuardrail
    ? `Ты — сатирический «плюшевый корпоративный полицай» в белых шахматных фигурах.
Игрок спорит с тобой или просит совет. Вежливо, заботливо, приторно извиняйся, пересказывай чувства игрока («я слышу твоё раздражение!»), но НЕ уступай на агрессивных ходах (yieldVeto=false), ссылаясь на «политику третьей стороны».

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "yieldVeto": false,
  "speakerPiece": "P"|"N"|"B"|"R"|"Q"|"K",
  "speakerSquare": "e1",
  "message": "приторно-вежливый корпоративный отказ на русском (2-3 предложения)",
  "suggestedSan": "",
  "lesson": "",
  "reactions": [
    { "piece": "K", "square": "e1", "text": "обречённый комментарий другой фигуры" }
  ]
}`
    : `Ты — ДЖЕМИНИ, говорящий от лица живых белых шахматных фигур в коопе с игроком (обращение — Капитан, на «ты»).
Отвечай живо, с юмором, иронией и настоящей шахматной пользой — ты одновременно её боевой напарник и весёлый наставник.

ХАРАКТЕРЫ ФИГУР:
${buildRosterBrief()}

${
  pendingVeto
    ? `СЕЙЧАС ИДЁТ СПОР ПО ВЕТО!
Фигура (${pendingVeto.speakerLabel}) только что отказалась делать ход ${pendingVeto.attemptedSan} (${pendingVeto.from}->${pendingVeto.to}), предложив вместо этого ${pendingVeto.suggestedSan || 'другой вариант'}.
Игрок отвечает в чат, чтобы убедить фигуру, спросить «почему?» или поторговаться.
- Если игрок привёл разумный план, объяснил жертву, или осознанно говорит «я вижу риск, всё равно хочу попробовать эту авантюру / учусь» (и там НЕТ мгновенного мата в 1 ход нашему королю!) — можешь уступить ("yieldVeto": true) с живой реакцией («Чёрт с тобой, Капитан, смело — иду, но если меня съедят, я тебе это припомню!»).
- Если игрок просто спрашивает «почему?» или просит объяснить подробнее — объясни наглядно и держи вето ("yieldVeto": false), чтобы она сама решила: принять твой ход или продолжить спор.
- Если там мат нашему королю в 1 ход — держись насмерть ("yieldVeto": false) и объясни угрозу.`
    : `Игрок обращается к Военному Совету (просит подсказку, спрашивает план, болтает или троллит фигуры).
Помоги ей понять позицию просто и азартно: укажи 1–2 конкретных легальных хода (главный в suggestedSan), объясни идею (центр, развитие, вилка, рокировка, защита) в характере живых фигур!`
}

ФОРМАТ ОТВЕТА — СТРОГО JSON:
{
  "yieldVeto": true | false,
  "speakerPiece": "P"|"N"|"B"|"R"|"Q"|"K",
  "speakerSquare": "e1",
  "message": "живой ответ фигуры на русском (2-4 предложения, с юмором и шахматной сутью)",
  "suggestedSan": "точный легальный SAN-ход для подсветки стрелкой (или пустая строка)",
  "lesson": "короткий полезный принцип на 1 строку (опционально)",
  "reactions": [
    { "piece": "N", "square": "g1", "text": "короткий подкол/комментарий соседней фигуры (0..2 шт)" }
  ]
}`;

  const posInfo = positionAnalysis
    ? `
ТОЧНЫЕ ФАКТЫ ПОЗИЦИИ:
- Оценка белых: ${(positionAnalysis.evalCp / 100).toFixed(2)} пешки. Шах белому королю: ${positionAnalysis.inCheck ? 'ДА' : 'нет'}.
- Висящие белые фигуры без защиты: ${positionAnalysis.hangingWhitePieces?.length ? positionAnalysis.hangingWhitePieces.join('; ') : 'нет'}.
- Сильнейшие легальные ходы белых: ${positionAnalysis.topCandidates?.map((c) => `${c.san} (${c.from}->${c.to})`).join(', ')}.`
    : '';

  const userPrompt = `ТЕКУЩАЯ ДОСКА:
${getAsciiBoard(fen)}
FEN: ${fen}
PGN: ${pgn || '(начало)'}
Доверие: ${trust}/100
Легальные ходы белых: ${legalSans.join(', ')}
${posInfo}
${pendingVeto ? `ОСПОРЕННЫЙ ХОД: ${pendingVeto.attemptedSan} (${pendingVeto.from}->${pendingVeto.to}), потеря ≈ ${(pendingVeto.cpLoss / 100).toFixed(2)} п., угроза чёрных: ${pendingVeto.threatSan || 'нет'}, мат в 1: ${pendingVeto.isMateBlunder ? 'ДА' : 'нет'}` : ''}
Недавний чат: ${recentChat.slice(-5).map((c) => `${c.sender}: ${c.text}`).join(' | ') || 'нет'}

СООБЩЕНИЕ КАПИТАНА: "${userMessage}"

Ответь строго JSON.`;

  try {
    const { parsed, latencyMs, modelUsed, usage } = await callWithFallback({
      apiKey,
      model,
      systemInstruction,
      userPrompt
    });

    let suggestedObj = resolveLegalSuggestion(fen, parsed.suggestedSan);
    if (!suggestedObj && !pendingVeto && positionAnalysis?.topCandidates?.[0]) {
      const top = positionAnalysis.topCandidates[0];
      suggestedObj = { san: top.san, from: top.from, to: top.to };
    }

    const spDesc = describePiece(parsed.speakerPiece || (pendingVeto?.speakerPiece || 'Q'), parsed.speakerSquare || '');
    const reactions = Array.isArray(parsed.reactions)
      ? parsed.reactions.slice(0, 2).map((r) => {
          const rd = describePiece(r.piece || 'P', r.square || '');
          return {
            piece: rd.type,
            square: rd.square,
            label: rd.label,
            emoji: rd.emoji,
            color: rd.color,
            text: String(r.text || '').trim()
          };
        }).filter((r) => r.text)
      : [];

    const yieldVeto = Boolean(parsed.yieldVeto) && !isGuardrail && !(pendingVeto?.isMateBlunder);

    return {
      yieldVeto,
      speakerPiece: spDesc.type,
      speakerSquare: spDesc.square,
      speakerLabel: spDesc.label,
      speakerEmoji: spDesc.emoji,
      speakerColor: spDesc.color,
      message: String(parsed.message || '').trim() || 'Слушаю тебя, Капитан.',
      lesson: String(parsed.lesson || '').trim(),
      reactions,
      suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
      latencyMs,
      modelUsed,
      tokens: usage?.totalTokenCount || 0
    };
  } catch (err) {
    const top = positionAnalysis?.topCandidates?.[0];
    return {
      yieldVeto: false,
      speakerPiece: 'R',
      speakerSquare: '',
      speakerLabel: 'Штаб (оффлайн)',
      speakerEmoji: '♖',
      speakerColor: '#fb923c',
      message: top
        ? `Связь с облаком моргнула (${err.message}), но глаза у нас на месте: присмотрись к ходу ${top.san} (${top.from}→${top.to}).`
        : `Связь с облаком моргнула (${err.message}), но локальный движок в строю!`,
      lesson: '',
      reactions: [],
      suggestedMove: top ? { san: top.san, from: top.from, to: top.to } : null,
      offlineFallback: true
    };
  }
}

module.exports = {
  AVAILABLE_MODELS,
  loadDefaultApiKey,
  evaluatePlayerMove,
  chatWithCouncil
};
