/**
 * LivingChess — Live Agent Bridge & Isolated Profile Manager (v1.8)
 *
 * Allows any live Antigravity subagent (Gemini Hydrogen / Helium / Neon / Carbon)
 * OR an isolated Claude conversation tab to play LivingChess over localhost HTTP
 * using a zero-empty-poll blocking CLI (`scripts/chess_cli.mjs`), with:
 *   - 0 external API key spend (honestly uses the caller's own IDE/agent session)
 *   - Real multi-turn KV-cache memory across the whole match
 *   - Strict profile isolation (`default` vs `claude` vs custom) so guest models
 *     NEVER read or write into Gemini's career, match logs, or agent memories!
 */

const path = require('path');
const { Chess } = require('chess.js');
const { pieceRuShort } = require('../engine/bot');
const { describePiece } = require('../engine/personalities');
const { getPhase, classifyByAuthority } = require('../engine/authority');
const {
  AGENT_PROFILES,
  loadAgentHarness,
  appendAgentMemory,
  formatSpeakerLabel,
  selectActiveAgents
} = require('../engine/micro_harnesses');

const ROOT_DATA_DIR = path.join(__dirname, '..', 'data');
const PIECE_RU_LABEL = { k: 'Король', q: 'Ферзь', r: 'Ладья', b: 'Слон', n: 'Конь', p: 'Пешка' };

function sanitizeProfileName(name) {
  const raw = String(name || 'default').trim().toLowerCase();
  if (!raw || raw === 'default' || raw === 'gemini') return 'default';
  const cleaned = raw.replace(/[^a-z0-9_-]/g, '').slice(0, 32);
  return cleaned || 'default';
}

function resolveProfilePaths(profileName = 'default') {
  const profile = sanitizeProfileName(profileName);
  const baseDir = profile === 'default' ? ROOT_DATA_DIR : path.join(ROOT_DATA_DIR, 'profiles', profile);
  return {
    profile,
    baseDir,
    careerFile: path.join(baseDir, 'career.json'),
    matchesDir: path.join(baseDir, 'matches'),
    agentsDir: path.join(baseDir, 'agents')
  };
}

function buildBoardRoster(fen) {
  const chess = new Chess(fen);
  const white = [];
  const black = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell) continue;
      const entry = `${PIECE_RU_LABEL[cell.type] || cell.type} ${cell.square}`;
      if (cell.color === 'w') white.push(entry);
      else black.push(entry);
    }
  }
  return { white, black };
}

function resolveLegalSuggestion(fen, sanOrUci) {
  if (!sanOrUci || typeof sanOrUci !== 'string') return null;
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true });
  const raw = sanOrUci.trim();
  const bySan = legal.find((m) => m.san.toLowerCase() === raw.toLowerCase());
  if (bySan) return bySan;
  const cleaned = raw.replace(/[-x+#!?]/g, '').toLowerCase();
  return legal.find((m) => `${m.from}${m.to}` === cleaned) || null;
}

// --- Per-Room Bridge Channel ---

function createBridgeChannel() {
  return {
    pending: null,
    pollWaiters: [],
    activePollers: 0,
    lastAgentName: null,
    lastPollAt: 0
  };
}

function getBridgeStatus(channel) {
  const recentlyPolled = Date.now() - channel.lastPollAt < 90000;
  return {
    connected: channel.activePollers > 0 || recentlyPolled,
    activePollers: channel.activePollers,
    agentName: channel.lastAgentName || null,
    lastSeenMsAgo: channel.lastPollAt ? Date.now() - channel.lastPollAt : null,
    hasPending: Boolean(channel.pending),
    pendingId: channel.pending?.id || null,
    pendingKind: channel.pending?.kind || null
  };
}

function wakePollers(channel) {
  if (!channel.pending || channel.pollWaiters.length === 0) return;
  const waiters = channel.pollWaiters.splice(0, channel.pollWaiters.length);
  for (const w of waiters) {
    clearTimeout(w.timer);
    w.resolve({ pending: true, request: channel.pending.brief });
  }
}

function waitForPending(channel, { agentName = 'Live Agent', timeoutMs = 45000 } = {}) {
  channel.lastAgentName = String(agentName || 'Live Agent').slice(0, 60);
  channel.lastPollAt = Date.now();

  if (channel.pending) {
    return Promise.resolve({ pending: true, request: channel.pending.brief });
  }

  return new Promise((resolve) => {
    channel.activePollers++;
    const waiter = {
      resolve: (val) => {
        channel.activePollers = Math.max(0, channel.activePollers - 1);
        channel.lastPollAt = Date.now();
        resolve(val);
      },
      timer: null
    };
    waiter.timer = setTimeout(() => {
      const idx = channel.pollWaiters.indexOf(waiter);
      if (idx !== -1) channel.pollWaiters.splice(idx, 1);
      waiter.resolve({ pending: false, idle: true });
    }, Math.max(1000, Math.min(timeoutMs, 120000)));
    channel.pollWaiters.push(waiter);
  });
}

function requestFromAgent(channel, { kind, brief, oracleHidden = null, timeoutMs = 120000 }) {
  // Replace any stale pending request cleanly
  if (channel.pending) {
    clearTimeout(channel.pending.timer);
    channel.pending.reject(new Error('BRIDGE_SUPERSEDED'));
    channel.pending = null;
  }

  const id = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const fullBrief = { requestId: id, kind, ...brief };

  return new Promise((resolve, reject) => {
    const entry = {
      id,
      kind,
      createdAt: Date.now(),
      brief: fullBrief,
      oracleHidden,
      peekedOracle: false,
      resolve,
      reject,
      timer: null
    };
    entry.timer = setTimeout(() => {
      if (channel.pending?.id === id) {
        channel.pending = null;
        reject(new Error('BRIDGE_TIMEOUT: живой агент не ответил вовремя'));
      }
    }, timeoutMs);

    channel.pending = entry;
    wakePollers(channel);
  });
}

function peekPendingOracle(channel, requestId) {
  if (!channel.pending) return { ok: false, error: 'Нет активного запроса от доски' };
  if (requestId && channel.pending.id !== requestId) {
    return { ok: false, error: `Несовпадение requestId (ожидался ${channel.pending.id})` };
  }
  channel.pending.peekedOracle = true;
  return {
    ok: true,
    requestId: channel.pending.id,
    peekedOracle: true,
    oracle: channel.pending.oracleHidden || { note: 'Дополнительного расчёта нет' }
  };
}

function submitAgentReply(channel, { requestId = null, agentName = null, payload = {} }) {
  if (!channel.pending) {
    return { ok: false, error: 'Нет ожидающего хода или сообщения от игрока' };
  }
  if (requestId && channel.pending.id !== requestId) {
    return { ok: false, error: `Устаревший requestId (актуальный: ${channel.pending.id})` };
  }
  if (agentName) {
    channel.lastAgentName = String(agentName).slice(0, 60);
  }
  channel.lastPollAt = Date.now();

  const entry = channel.pending;
  channel.pending = null;
  clearTimeout(entry.timer);

  entry.resolve({
    payload,
    peekedOracle: Boolean(entry.peekedOracle || payload.peekOracle || payload.peekedOracle),
    agentName: channel.lastAgentName || 'Live Agent',
    latencyMs: Date.now() - entry.createdAt
  });
  return { ok: true, requestId: entry.id };
}

function cancelPending(channel, reason = 'Отменено игроком') {
  if (!channel.pending) return false;
  const entry = channel.pending;
  channel.pending = null;
  clearTimeout(entry.timer);
  entry.reject(new Error(`BRIDGE_CANCELLED: ${reason}`));
  return true;
}

// --- Brief Builders & Reply Normalizers ---

function buildActiveAgentsSnapshot(selection, agentsDir, chess = null) {
  const slots = [selection.primary, ...selection.commentators];
  return slots.map((slot, idx) => {
    const h = loadAgentHarness(slot.agentId, agentsDir);
    const cell = chess && slot.square ? chess.get(slot.square) : null;
    const actualType = cell && cell.color === 'w' ? cell.type : null;
    return {
      role: idx === 0 ? 'primary' : 'commentator',
      agentId: slot.agentId,
      label: formatSpeakerLabel(slot.agentId, slot.square, actualType),
      piece: actualType ? actualType.toUpperCase() : h.profile.piece,
      square: slot.square,
      roleBadge: h.profile.roleBadge,
      reason: slot.reason,
      recentMemories: h.recentMemoriesText
    };
  });
}

function buildMoveBridgeBrief({
  room,
  fen,
  analysis,
  agentsDir
}) {
  const { band, phase } = classifyByAuthority(analysis, room.authority);
  const selection = selectActiveAgents({
    chess: room.chess,
    context: 'move',
    maxSpeakers: room.maxSpeakers,
    touchedFrom: analysis.move.from,
    analysis
  });

  const oracle = {
    band,
    attemptCp: analysis.attemptCp,
    bestCp: analysis.bestCp,
    cpLoss: analysis.cpLoss,
    whiteMatesNow: analysis.whiteMatesNow,
    whiteGivesCheck: analysis.whiteGivesCheck,
    blackCheckmateIn1: analysis.blackCheckmateIn1,
    attackedByBlack: analysis.movedPieceAttackedBy,
    defendedByWhite: analysis.movedPieceDefendedBy,
    blackRefutation: analysis.blackRefutation
      ? { san: analysis.blackRefutation.san, from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, isMate: analysis.blackRefutation.isMate }
      : null,
    topCandidates: analysis.topCandidates.map((c) => ({ san: c.san, from: c.from, to: c.to }))
  };

  const roster = buildBoardRoster(fen);
  const recentChat = room.chat
    .filter((c) => c.kind !== 'move')
    .slice(-8)
    .map((c) => ({ sender: c.sender, text: c.text }));

  return {
    selection,
    oracle,
    brief: {
      profile: room.profile,
      mode: room.mode,
      perception: room.perception,
      authority: room.authority,
      phase: phase.name,
      fen,
      ascii: new Chess(fen).ascii(),
      roster,
      pgn: room.chess.pgn(),
      lastBlackMove: room.lastBlackMove?.san || null,
      lastEventNote: room.lastEventNote || null,
      legalMoves: new Chess(fen).moves(),
      attemptedMove: {
        san: analysis.move.san,
        from: analysis.move.from,
        to: analysis.move.to,
        piece: analysis.move.piece.toUpperCase(),
        captured: analysis.move.captured ? pieceRuShort(analysis.move.captured) : null,
        isLegal: true
      },
      tacticalOracle: room.perception === 'eyes' ? oracle : null,
      oraclePeekAvailable: room.perception === 'pure',
      allowAgentTakeover: room.allowAgentTakeover !== false,
      activeAgents: buildActiveAgentsSnapshot(selection, agentsDir, room.chess),
      recentChat
    }
  };
}

function buildChatBridgeBrief({
  room,
  fen,
  userMessage,
  replyTo,
  positionAnalysis,
  agentsDir
}) {
  const phase = getPhase(room.authority);
  const selection = selectActiveAgents({
    chess: room.chess,
    context: 'chat',
    maxSpeakers: room.maxSpeakers,
    positionAnalysis,
    replyTo,
    pendingVeto: room.pendingVeto
  });

  const oracle = positionAnalysis
    ? {
        evalCp: positionAnalysis.evalCp,
        inCheck: positionAnalysis.inCheck,
        hangingWhitePieces: positionAnalysis.hangingWhitePieces || [],
        topCandidates: (positionAnalysis.topCandidates || []).map((c) => ({ san: c.san, from: c.from, to: c.to }))
      }
    : null;

  const roster = buildBoardRoster(fen);
  const recentChat = room.chat
    .filter((c) => c.kind !== 'move')
    .slice(-10)
    .map((c) => ({ sender: c.sender, text: c.text }));

  return {
    selection,
    oracle,
    brief: {
      profile: room.profile,
      mode: room.mode,
      perception: room.perception,
      authority: room.authority,
      phase: phase.name,
      fen,
      ascii: new Chess(fen).ascii(),
      roster,
      pgn: room.chess.pgn(),
      legalMoves: new Chess(fen).moves(),
      userMessage,
      replyTo: replyTo || null,
      pendingVeto: room.pendingVeto
        ? {
            attemptedSan: room.pendingVeto.attemptedSan,
            from: room.pendingVeto.from,
            to: room.pendingVeto.to,
            speakerLabel: room.pendingVeto.speakerLabel,
            suggestedSan: room.pendingVeto.suggestedSan,
            threatSan: room.pendingVeto.threatSan,
            isMateBlunder: room.pendingVeto.isMateBlunder
          }
        : null,
      positionOracle: room.perception === 'eyes' ? oracle : null,
      oraclePeekAvailable: room.perception === 'pure',
      allowAgentTakeover: room.allowAgentTakeover !== false,
      activeAgents: buildActiveAgentsSnapshot(selection, agentsDir, room.chess),
      recentChat
    }
  };
}

const PROMOTED_EMOJI = { q: '♕', r: '♖', b: '♗', n: '♘' };

function resolveAgentDescriptor(agentIdOrPiece, fallbackSlot, tracker, chess = null, overrideSq = null) {
  const pickSq = (agentId) => {
    if (overrideSq) return overrideSq;
    const squares = Object.entries(tracker || {})
      .filter(([, id]) => id === agentId)
      .map(([sq]) => sq);
    if (agentId === 'pawn_corps' && squares.length > 1 && chess) {
      const promoted = squares.find((sq) => {
        const cell = chess.get(sq);
        return cell && cell.color === 'w' && cell.type !== 'p';
      });
      if (promoted) return promoted;
      return [...squares].sort((a, b) => parseInt(b[1], 10) - parseInt(a[1], 10))[0];
    }
    return squares[0] || fallbackSlot?.square || AGENT_PROFILES[agentId]?.homeSquare || '';
  };

  const targetId = agentIdOrPiece && AGENT_PROFILES[agentIdOrPiece]
    ? agentIdOrPiece
    : (fallbackSlot?.agentId && AGENT_PROFILES[fallbackSlot.agentId] ? fallbackSlot.agentId : 'king_e1');
  const prof = AGENT_PROFILES[targetId];
  const sq = pickSq(targetId);
  const cell = chess && sq ? chess.get(sq) : null;
  const actualType = cell && cell.color === 'w' ? cell.type : null;
  const isPromotedPawn = targetId === 'pawn_corps' && actualType && actualType !== 'p';

  return {
    agentId: targetId,
    piece: isPromotedPawn ? actualType.toUpperCase() : prof.piece,
    square: sq,
    label: formatSpeakerLabel(targetId, sq, actualType),
    emoji: isPromotedPawn ? (PROMOTED_EMOJI[actualType] || prof.emoji) : prof.emoji,
    color: prof.color
  };
}

function normalizeBridgeMoveReply({ rawReply, fen, analysis, selection, room, agentsDir }) {
  const p = rawReply.payload || {};
  const { band, phase } = classifyByAuthority(analysis, room.authority);
  const moved = analysis.move;
  const boardBefore = new Chess(fen);

  const allowTakeover = room.allowAgentTakeover !== false && room.mode !== 'deadwood';
  const requestedTakeover = p.verdict === 'takeover' || Boolean(p.takeoverSan || p.takeoverMove || p.takeover);
  const takeoverObj = requestedTakeover
    ? resolveLegalSuggestion(fen, p.takeoverSan || p.takeoverMove || p.move || p.suggestedSan || p.suggest)
    : null;

  let verdict = ['approve', 'warn', 'veto', 'takeover'].includes(p.verdict) ? p.verdict : 'approve';
  if (requestedTakeover && takeoverObj && allowTakeover) {
    verdict = 'takeover';
  } else if (verdict === 'takeover') {
    verdict = takeoverObj ? 'veto' : 'approve';
  }

  const rawVerdict = verdict;
  if (verdict !== 'takeover') {
    if (room.mode === 'coop' && analysis.whiteMatesNow) verdict = 'approve';
    if (room.mode === 'coop' && room.perception === 'eyes') {
      if (analysis.blackCheckmateIn1) verdict = 'veto';
      else if (band === 'excellent' || band === 'good') verdict = 'approve';
      else if (band === 'warn_zone' && verdict === 'veto') verdict = 'warn';
      else if (band === 'veto_zone' && verdict === 'approve' && analysis.cpLoss >= phase.vetoThresholdCp + 40) {
        verdict = 'veto';
      }
    }
  }

  let suggestedObj = takeoverObj || resolveLegalSuggestion(fen, p.suggestedSan || p.suggest);
  if (!suggestedObj && (verdict === 'veto' || verdict === 'warn') && analysis.topCandidates[0]) {
    const top = analysis.topCandidates[0];
    if (top.san !== moved.san) suggestedObj = { san: top.san, from: top.from, to: top.to };
  }

  const sp = resolveAgentDescriptor(
    p.speaker || p.agentId,
    selection.primary,
    selection.tracker,
    boardBefore,
    verdict === 'takeover' && takeoverObj ? takeoverObj.from : moved.from
  );
  const finalSq = verdict === 'takeover' && takeoverObj
    ? takeoverObj.to
    : verdict === 'veto'
      ? moved.from
      : moved.to;
  const movedFinalType = verdict === 'takeover' && takeoverObj
    ? (takeoverObj.promotion || takeoverObj.piece)
    : (moved.promotion || moved.piece);
  const finalLabel = p.speakerLabel || formatSpeakerLabel(sp.agentId, finalSq, movedFinalType);

  let finalMessage = String(p.message || p.msg || '').trim()
    || (verdict === 'takeover' && takeoverObj
      ? `Перехватываю штурвал, Капитан — играю ${takeoverObj.san}!`
      : `Ход ${moved.san}.`);
  if (verdict === 'veto' && rawVerdict === 'approve') {
    const threatStr = analysis.blackRefutation?.san ? ` после ${analysis.blackRefutation.san}` : '';
    const altStr = suggestedObj?.san ? ` Присмотрись к ${suggestedObj.san}.` : '';
    finalMessage = `Стоп, Капитан — чуть не пропустил угрозу${threatStr}!${altStr}`;
  }

  let savedNote = '';
  const noteToSelf = typeof p.noteToSelf === 'string' ? p.noteToSelf.trim().slice(0, 220) : '';
  if (noteToSelf) {
    const written = appendAgentMemory(sp.agentId, noteToSelf, { tag: 'сам записал', agentsDir });
    if (written) savedNote = noteToSelf;
  }

  const reactions = Array.isArray(p.reactions)
    ? p.reactions
        .slice(0, 5)
        .map((r) => {
          const text = String(r.text || r.message || r.msg || '').trim();
          if (!text) return null;
          const rAgentId = r.agentId || r.speaker;
          let rd;
          if (rAgentId && AGENT_PROFILES[rAgentId]) {
            rd = resolveAgentDescriptor(rAgentId, selection.primary, selection.tracker, boardBefore, r.square || null);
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
            suggestedSan: resolveLegalSuggestion(fen, r.suggestedSan || r.suggest)?.san || '',
            peekedOracle: Boolean(r.peekedOracle),
            brokeFrame: Boolean(r.breakFrame || r.brokeFrame),
            savedNote: ''
          };
        })
        .filter(Boolean)
    : [];

  return {
    verdict,
    takeoverMove: verdict === 'takeover' && takeoverObj
      ? { from: takeoverObj.from, to: takeoverObj.to, san: takeoverObj.san, promotion: takeoverObj.promotion || 'q' }
      : null,
    agentId: sp.agentId,
    speakerPiece: movedFinalType ? movedFinalType.toUpperCase() : sp.piece,
    speakerSquare: finalSq,
    speakerLabel: finalLabel,
    speakerEmoji: sp.emoji,
    speakerColor: sp.color,
    message: finalMessage,
    lesson: String(p.lesson || '').trim(),
    peekedOracle: Boolean(rawReply.peekedOracle),
    brokeFrame: Boolean(p.breakFrame || p.brokeFrame),
    savedNote,
    reactions,
    suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
    threatArrow:
      (verdict === 'veto' || verdict === 'warn') && analysis.blackRefutation
        ? { from: analysis.blackRefutation.from, to: analysis.blackRefutation.to, san: analysis.blackRefutation.san }
        : null,
    latencyMs: rawReply.latencyMs || 0,
    modelUsed: `bridge:${rawReply.agentName || 'Live Agent'}`,
    tokens: 0,
    metaCounts: {
      oraclePeeks: rawReply.peekedOracle ? 1 : 0,
      frameBreaks: p.breakFrame || p.brokeFrame ? 1 : 0,
      selfNotes: savedNote ? 1 : 0
    }
  };
}

function normalizeBridgeChatReply({ rawReply, fen, positionAnalysis, selection, room, agentsDir }) {
  const p = rawReply.payload || {};
  const board = new Chess(fen);
  const sp = resolveAgentDescriptor(p.speaker || p.agentId, selection.primary, selection.tracker, board);

  const allowTakeover = room.allowAgentTakeover !== false && room.mode !== 'deadwood';
  const rawTakeoverStr = p.takeoverSan || p.takeoverMove || p.move || (p.verdict === 'takeover' ? (p.suggestedSan || p.suggest) : '');
  const takeoverObj = allowTakeover && rawTakeoverStr ? resolveLegalSuggestion(fen, rawTakeoverStr) : null;

  let suggestedObj = takeoverObj || resolveLegalSuggestion(fen, p.suggestedSan || p.suggest);
  if (!suggestedObj && !room.pendingVeto && positionAnalysis?.topCandidates?.[0]) {
    const top = positionAnalysis.topCandidates[0];
    suggestedObj = { san: top.san, from: top.from, to: top.to };
  }

  let savedNote = '';
  const noteToSelf = typeof p.noteToSelf === 'string' ? p.noteToSelf.trim().slice(0, 220) : '';
  if (noteToSelf) {
    const written = appendAgentMemory(sp.agentId, noteToSelf, { tag: 'сам записал', agentsDir });
    if (written) savedNote = noteToSelf;
  }

  const reactions = Array.isArray(p.reactions)
    ? p.reactions
        .slice(0, 5)
        .map((r) => {
          const text = String(r.text || r.message || r.msg || '').trim();
          if (!text) return null;
          const rAgentId = r.agentId || r.speaker;
          let rd;
          if (rAgentId && AGENT_PROFILES[rAgentId]) {
            rd = resolveAgentDescriptor(rAgentId, selection.primary, selection.tracker, board, r.square || null);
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
            suggestedSan: resolveLegalSuggestion(fen, r.suggestedSan || r.suggest)?.san || '',
            peekedOracle: Boolean(r.peekedOracle),
            brokeFrame: Boolean(r.breakFrame || r.brokeFrame),
            savedNote: ''
          };
        })
        .filter(Boolean)
    : [];

  const yieldVeto = !takeoverObj && Boolean(p.yieldVeto || p.yield) && room.mode !== 'guardrail' && !(room.pendingVeto?.isMateBlunder);

  return {
    yieldVeto,
    takeoverMove: takeoverObj
      ? { from: takeoverObj.from, to: takeoverObj.to, san: takeoverObj.san, promotion: takeoverObj.promotion || 'q' }
      : null,
    agentId: sp.agentId,
    speakerPiece: sp.piece,
    speakerSquare: sp.square,
    speakerLabel: p.speakerLabel || sp.label,
    speakerEmoji: sp.emoji,
    speakerColor: sp.color,
    message: String(p.message || p.msg || '').trim()
      || (takeoverObj ? `Беру штурвал, Капитан — играю ${takeoverObj.san}!` : 'Слушаю тебя, Капитан.'),
    lesson: String(p.lesson || '').trim(),
    peekedOracle: Boolean(rawReply.peekedOracle),
    brokeFrame: Boolean(p.breakFrame || p.brokeFrame),
    savedNote,
    reactions,
    suggestedMove: suggestedObj ? { san: suggestedObj.san, from: suggestedObj.from, to: suggestedObj.to } : null,
    latencyMs: rawReply.latencyMs || 0,
    modelUsed: `bridge:${rawReply.agentName || 'Live Agent'}`,
    tokens: 0,
    metaCounts: {
      oraclePeeks: rawReply.peekedOracle ? 1 : 0,
      frameBreaks: p.breakFrame || p.brokeFrame ? 1 : 0,
      selfNotes: savedNote ? 1 : 0
    }
  };
}

module.exports = {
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
};
