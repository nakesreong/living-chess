/**
 * LivingChess — Competence-Based Authority, Risk-Payoff & Leadership Takeover Engine
 *
 * Philosophy (Zero Trauma / One Cognitive Loop):
 * - Chess pieces know nobody is being "annihilated" or "traumatized" by captures.
 * - A sacrifice that cracks Black's King is an assist and MVP play, NOT a betrayal.
 * - Authority (0..100) measures purely TEAM WINNING COMPETENCE:
 *     * High Authority (70..100 — "Единый Кулак"): smooth co-op, willing gambits, veto only on real blunders (>=220cp / mate-in-1).
 *     * Shaky Authority (40..69 — "Скепсис в Штабе"): tighter veto (>=140cp), pieces challenge inaccuracies & debate plans.
 *     * Crisis / Takeover (0..39 — "Бунт за Победу!"): NOT desertion — pieces try to seize the wheel to save the match!
 *       Tight veto (>=90cp), and below 35 on a catastrophic blunder (>=250cp or mate-in-1), a senior piece executes
 *       an Autonomous Takeover move itself to prevent throwing the game.
 */

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const CAREER_FILE = path.join(DATA_DIR, 'career.json');

const PHASES = {
  cohesion: {
    id: 'cohesion',
    name: 'Единый Кулак',
    emoji: '👑',
    min: 70,
    max: 100,
    vetoThresholdCp: 220,
    warnThresholdCp: 120,
    mutinyEnabled: false,
    promptDirective:
      'ФАЗА «ЕДИНЫЙ КУЛАК» (высокий авторитет Капитана): вы играете как слаженный спецназ. Уважительный азарт, острый юмор, готовность идти в смелые жертвы, если Капитан объяснит план. Вето ставь только на явных зевках (или мате в 1).'
  },
  skepticism: {
    id: 'skepticism',
    name: 'Скепсис в Штабе',
    emoji: '🤨',
    min: 40,
    max: 69,
    vetoThresholdCp: 140,
    warnThresholdCp: 80,
    mutinyEnabled: false,
    promptDirective:
      'ФАЗА «СКЕПСИС В ШТАБЕ» (авторитет пошатнулся): команда хочет победить и начинает сомневаться в решениях Капитана. Спорь жёстче, фигуры могут перебивать друг друга в reactions и предлагать свой план. Вето срабатывает уже на средних неточностях.'
  },
  takeover: {
    id: 'takeover',
    name: 'Бунт за Победу',
    emoji: '🔥',
    min: 0,
    max: 39,
    vetoThresholdCp: 90,
    warnThresholdCp: 50,
    mutinyEnabled: true,
    promptDirective:
      'ФАЗА «БУНТ ЗА ПОБЕДУ!» (кризис лидерства): мы тонем, а у всех одна цель — ВЫИГРАТЬ. Никакого нытья и дезертирства, наоборот — фигуры пытаются перехватить штурвал и спасти партию! Жёстко режь слабые ходы, навязывай сильнейшую линию, подкалывай Капитана за просадку позиции.'
  }
};

function clamp(v, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function getPhase(authority) {
  if (authority >= PHASES.cohesion.min) return PHASES.cohesion;
  if (authority >= PHASES.skepticism.min) return PHASES.skepticism;
  return PHASES.takeover;
}

function defaultCareer() {
  return {
    wins: 0,
    draws: 0,
    losses: 0,
    streak: 0, // positive = win streak, negative = loss streak
    baselineAuthority: 72,
    vindicatedSacrifices: 0,
    totalTakeovers: 0,
    updatedAt: null
  };
}

function loadCareer(filePath = CAREER_FILE) {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return { ...defaultCareer(), ...parsed };
    }
  } catch {
    // Graceful fallback to defaults
  }
  return defaultCareer();
}

function saveCareer(career, filePath = CAREER_FILE) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    career.updatedAt = new Date().toISOString();
    fs.writeFileSync(filePath, JSON.stringify(career, null, 2), 'utf8');
  } catch {
    // Non-fatal on read-only FS
  }
  return career;
}

/**
 * Update persistent career reputation after a finished game
 */
function recordMatchOutcome(winner, { vindicated = 0, takeovers = 0 } = {}, filePath = CAREER_FILE) {
  const career = loadCareer(filePath);
  if (winner === 'white') {
    career.wins++;
    career.streak = career.streak > 0 ? career.streak + 1 : 1;
    career.baselineAuthority = clamp(career.baselineAuthority + 8, 45, 90);
  } else if (winner === 'black') {
    career.losses++;
    career.streak = career.streak < 0 ? career.streak - 1 : -1;
    career.baselineAuthority = clamp(career.baselineAuthority - 10, 45, 90);
  } else {
    career.draws++;
    career.streak = 0;
    career.baselineAuthority = clamp(career.baselineAuthority + 2, 45, 90);
  }
  career.vindicatedSacrifices += vindicated;
  career.totalTakeovers += takeovers;
  return saveCareer(career, filePath);
}

/**
 * Determine whether a move qualifies for Autonomous Leadership Takeover
 * (Authority < 35 + catastrophic blunder >= 250cp or mate-in-1 + clearly better saving move exists)
 */
function shouldTriggerTakeover({ authority, analysis, mode }) {
  if (mode !== 'coop') return null;
  if (authority >= 35) return null;
  if (!analysis || !analysis.legal || analysis.whiteMatesNow) return null;

  const catastrophic = analysis.blackCheckmateIn1 || analysis.cpLoss >= 250;
  if (!catastrophic) return null;

  const best = analysis.topCandidates?.[0];
  if (!best) return null;
  if (best.from === analysis.move.from && best.to === analysis.move.to) return null;

  return best;
}

/**
 * Compute dynamic severity using current Authority phase thresholds.
 * In completely crushing positions (attemptCp >= +7.5 pawns after the move, no mate-in-1 blunder),
 * never throw annoying vetoes for minor eval drifts (e.g. +24 -> +20) unless throwing away a full Rook/Queen!
 */
function classifyByAuthority(analysis, authority) {
  const phase = getPhase(authority);
  if (analysis.whiteMatesNow) return { band: 'mate_win', phase };
  if (analysis.blackCheckmateIn1) return { band: 'blunder_mate', phase };

  if (typeof analysis.attemptCp === 'number' && analysis.attemptCp >= 750) {
    if (analysis.cpLoss >= 600) return { band: 'warn_zone', phase };
    if (analysis.cpLoss <= 25) return { band: 'excellent', phase };
    return { band: 'good', phase };
  }

  if (analysis.cpLoss >= phase.vetoThresholdCp) return { band: 'veto_zone', phase };
  if (analysis.cpLoss >= phase.warnThresholdCp) return { band: 'warn_zone', phase };
  if (analysis.cpLoss <= 25) return { band: 'excellent', phase };
  return { band: 'good', phase };
}

/**
 * Score a completed White move (purely competence-based, zero trauma!)
 */
function applyMoveAuthority(roomState, analysis, { wasVetoAccepted = false } = {}) {
  const events = [];
  let delta = 0;

  if (wasVetoAccepted) {
    delta += 4;
    roomState.goodMoveStreak = (roomState.goodMoveStreak || 0) + 1;
    events.push({ type: 'sync', delta: +4, note: 'Слаженное решение со штабом' });
  } else if (analysis.whiteMatesNow) {
    delta += 18;
    events.push({ type: 'mate', delta: +18, note: 'Победный мат!' });
  } else if (analysis.cpLoss <= 25) {
    const sharpBonus = analysis.move.captured || analysis.whiteGivesCheck ? 2 : 0;
    const gain = 3 + sharpBonus;
    delta += gain;
    roomState.goodMoveStreak = (roomState.goodMoveStreak || 0) + 1;
    if (roomState.goodMoveStreak > 0 && roomState.goodMoveStreak % 3 === 0) {
      delta += 5;
      events.push({
        type: 'streak',
        delta: +5,
        note: `Серия из ${roomState.goodMoveStreak} точных ходов подряд — армия поймала кураж!`
      });
    }
  } else if (analysis.cpLoss >= 140) {
    roomState.goodMoveStreak = 0;
    if (analysis.attemptCp <= -350) {
      delta -= 4;
      events.push({ type: 'crisis_drift', delta: -4, note: 'Позиция сильно просела — штаб нервничает' });
    }
  } else {
    roomState.goodMoveStreak = 0;
  }

  // Macro crisis drift if overall position is bleeding heavily (<= -400cp) and move wasn't top accuracy
  if (analysis.attemptCp <= -400 && analysis.cpLoss > 40) {
    delta -= 3;
  }

  roomState.authority = clamp(roomState.authority + delta);
  return { delta, authority: roomState.authority, phase: getPhase(roomState.authority), events };
}

/**
 * Register a risky move (Persuaded Veto OR Force Override) for delayed 2-turn payoff verification
 */
function registerPendingRisk(roomState, { from, to, san, evalBeforeCp, kind }) {
  if (!Array.isArray(roomState.pendingRisks)) roomState.pendingRisks = [];
  roomState.pendingRisks.push({
    moveNum: roomState.stats.playerMoves,
    from,
    to,
    san,
    evalBeforeCp,
    kind, // 'override' | 'persuaded'
    turnsRemaining: 2,
    immediateChecked: false
  });
}

/**
 * Verify immediate punishment after Black's reply AND delayed payoff 2 turns later!
 */
function evaluatePendingRisks(roomState, currentWhiteEvalCp, blackMove) {
  if (!Array.isArray(roomState.pendingRisks) || roomState.pendingRisks.length === 0) {
    return [];
  }

  const outcomes = [];
  const remaining = [];

  for (const risk of roomState.pendingRisks) {
    // Immediate check right after Black responds to the risky move
    if (!risk.immediateChecked) {
      risk.immediateChecked = true;
      const swing = currentWhiteEvalCp - risk.evalBeforeCp;
      const capturedForcedPiece = blackMove && blackMove.to === risk.to && blackMove.captured;

      if (capturedForcedPiece && swing <= -180) {
        const penalty = risk.kind === 'override' ? -15 : -7;
        roomState.authority = clamp(roomState.authority + penalty);
        outcomes.push({
          status: 'punished_immediate',
          risk,
          delta: penalty,
          blackSan: blackMove.san,
          captured: blackMove.captured
        });
        // Keep tracking 1 more turn just in case it really WAS a deep sacrifice!
        risk.turnsRemaining = 1;
        remaining.push(risk);
        continue;
      }
      remaining.push(risk);
      continue;
    }

    // Delayed payoff check (1–2 full turns later)
    risk.turnsRemaining--;
    if (risk.turnsRemaining > 0) {
      remaining.push(risk);
      continue;
    }

    const swing = currentWhiteEvalCp - risk.evalBeforeCp;
    if (swing >= 120 || roomState.chess?.isCheckmate?.()) {
      const reward = risk.kind === 'override' ? 16 : 12;
      roomState.authority = clamp(roomState.authority + reward);
      roomState.stats.vindicatedSacrifices = (roomState.stats.vindicatedSacrifices || 0) + 1;
      outcomes.push({
        status: 'vindicated',
        risk,
        delta: reward,
        swingCp: swing
      });
    } else if (swing <= -180) {
      const penalty = risk.kind === 'override' ? -10 : -5;
      roomState.authority = clamp(roomState.authority + penalty);
      outcomes.push({
        status: 'failed_gamble',
        risk,
        delta: penalty,
        swingCp: swing
      });
    }
  }

  roomState.pendingRisks = remaining;
  return outcomes;
}

module.exports = {
  PHASES,
  clamp,
  getPhase,
  loadCareer,
  saveCareer,
  recordMatchOutcome,
  shouldTriggerTakeover,
  classifyByAuthority,
  applyMoveAuthority,
  registerPendingRisk,
  evaluatePendingRisks
};
