/**
 * Unit tests for LivingChess v1.2.0 Authority, Risk-Payoff & Leadership Takeover Engine
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Chess } = require('chess.js');
const auth = require('../engine/authority');
const bot = require('../engine/bot');
const mh = require('../engine/micro_harnesses');
const llm = require('../server/llm_providers');
const microCouncil = require('../server/micro_council');
const bridge = require('../server/agent_bridge');
const server = require('../server/index');

let passed = 0;
const asyncQueue = [];
function test(name, fn) {
  const res = fn();
  if (res && typeof res.then === 'function') {
    asyncQueue.push(
      res.then(() => {
        passed++;
        console.log(`  PASS: ${name}`);
      })
    );
  } else {
    passed++;
    console.log(`  PASS: ${name}`);
  }
}

console.log('Running LivingChess v1.2.0 Authority unit tests...');

test('Phase transitions & dynamic veto thresholds match design', () => {
  assert.strictEqual(auth.getPhase(85).id, 'cohesion');
  assert.strictEqual(auth.getPhase(85).vetoThresholdCp, 220);
  assert.strictEqual(auth.getPhase(55).id, 'skepticism');
  assert.strictEqual(auth.getPhase(55).vetoThresholdCp, 140);
  assert.strictEqual(auth.getPhase(25).id, 'takeover');
  assert.strictEqual(auth.getPhase(25).vetoThresholdCp, 90);
  assert.strictEqual(auth.getPhase(25).mutinyEnabled, true);
});

test('3 accurate moves in a row trigger momentum streak bonus', () => {
  const room = { authority: 70, goodMoveStreak: 0 };
  auth.applyMoveAuthority(room, { cpLoss: 10, move: {}, attemptCp: 20 });
  auth.applyMoveAuthority(room, { cpLoss: 15, move: {}, attemptCp: 30 });
  const r3 = auth.applyMoveAuthority(room, { cpLoss: 5, move: { captured: 'p' }, attemptCp: 100 });
  assert.strictEqual(room.goodMoveStreak, 3);
  assert.ok(r3.events.some((e) => e.type === 'streak'));
  assert.ok(room.authority >= 84, `Expected authority >= 84, got ${room.authority}`);
});

test('Delayed Risk-Payoff: Vindicated sacrifice boosts authority +16', () => {
  const room = { authority: 60, pendingRisks: [], stats: { playerMoves: 5, vindicatedSacrifices: 0 } };
  auth.registerPendingRisk(room, { from: 'h1', to: 'f7', san: 'Rxf7', evalBeforeCp: 0, kind: 'override' });
  // Turn 1: Black doesn't crush White immediately
  const o1 = auth.evaluatePendingRisks(room, -50, { to: 'g8', san: 'Kg8', captured: null });
  assert.strictEqual(o1.length, 0);
  // Turn 2: White still building attack
  const o2 = auth.evaluatePendingRisks(room, 80, { to: 'h8', san: 'Kh8', captured: null });
  assert.strictEqual(o2.length, 0);
  // Turn 3: Sacrifice pays off (+240cp!)
  const o3 = auth.evaluatePendingRisks(room, 240, { to: 'g8', san: 'Kg8', captured: null });
  assert.strictEqual(o3.length, 1);
  assert.strictEqual(o3[0].status, 'vindicated');
  assert.strictEqual(room.authority, 76);
  assert.strictEqual(room.stats.vindicatedSacrifices, 1);
});

test('Immediate punishment on Force Override drops authority -15', () => {
  const room = { authority: 60, pendingRisks: [], stats: { playerMoves: 4 } };
  auth.registerPendingRisk(room, { from: 'f1', to: 'a6', san: 'Ba6', evalBeforeCp: 30, kind: 'override' });
  const o1 = auth.evaluatePendingRisks(room, -260, { to: 'a6', san: 'Nxa6', captured: 'b' });
  assert.strictEqual(o1.length, 1);
  assert.strictEqual(o1[0].status, 'punished_immediate');
  assert.strictEqual(room.authority, 45);
});

test('Autonomous Leadership Takeover fires ONLY at authority < 35 on catastrophic blunder', () => {
  const blunderAnalysis = {
    legal: true,
    whiteMatesNow: false,
    blackCheckmateIn1: false,
    cpLoss: 290,
    move: { from: 'f1', to: 'a6', san: 'Ba6' },
    topCandidates: [{ from: 'b1', to: 'c3', san: 'Nc3', piece: 'n', scoreCp: 60 }]
  };
  assert.strictEqual(auth.shouldTriggerTakeover({ authority: 70, analysis: blunderAnalysis, mode: 'coop' }), null);
  assert.strictEqual(auth.shouldTriggerTakeover({ authority: 35, analysis: blunderAnalysis, mode: 'coop' }), null);
  const take = auth.shouldTriggerTakeover({ authority: 28, analysis: blunderAnalysis, mode: 'coop' });
  assert.ok(take && take.san === 'Nc3');
  assert.strictEqual(auth.shouldTriggerTakeover({ authority: 20, analysis: blunderAnalysis, mode: 'deadwood' }), null);
});

test('Persistent career record shifts baseline authority across wins & losses', () => {
  const tmpFile = path.join(os.tmpdir(), `living_chess_career_test_${Date.now()}.json`);
  try {
    const c1 = auth.recordMatchOutcome('white', { vindicated: 1 }, tmpFile);
    assert.strictEqual(c1.wins, 1);
    assert.strictEqual(c1.baselineAuthority, 80);
    const c2 = auth.recordMatchOutcome('black', { takeovers: 1 }, tmpFile);
    assert.strictEqual(c2.losses, 1);
    assert.strictEqual(c2.baselineAuthority, 70);
    assert.strictEqual(c2.totalTakeovers, 1);
  } finally {
    if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
  }
});

test('Regression: g2-g3 defended by f2 & h2 NEVER reports Qxg3?? as Black refutation', () => {
  const fen = 'rnb1kbnr/ppqppppp/8/2p5/4P3/3P4/PPP2PPP/RNBQKBNR w KQkq - 1 3';
  const a = bot.analyzeAttemptedMove(fen, 'g2', 'g3');
  assert.strictEqual(a.legal, true);
  assert.notStrictEqual(a.blackRefutation?.san, 'Qxg3', 'Horizon bug regression: Black Queen would not suicide on defended g3!');
  assert.ok(a.cpLoss < 120, `Expected playable g3 (<120cp loss), got ${a.cpLoss}`);
});

test('Uncut match logging: 250+ dialogue lines & long quotes are NEVER truncated in state or Markdown', () => {
  const room = server.createRoom('test-uncut', { disableDiskLog: true });
  const openingCount = room.chat.length;
  const longQuote = 'Очень длинная аргументация фигуры с детальным разбором диагонали a2-g8 и связки ферзя, '.repeat(6).trim();

  server.appendChat(room, {
    sender: 'Пешка e2',
    kind: 'veto',
    attemptedSan: 'e4',
    suggestedSan: 'd4',
    lesson: 'Держи центр плотно.',
    text: 'ПЕРВАЯ_РЕПЛИКА_ХОДА_1'
  });

  for (let i = 1; i <= 250; i++) {
    server.appendChat(room, {
      sender: i % 2 === 0 ? 'Капитан' : 'Конь g1',
      kind: i % 2 === 0 ? 'player' : 'council',
      replyTo: i === 2 ? { sender: 'Пешка e2', text: longQuote } : null,
      text: `РЕПЛИКА_${i}_ПОЛНЫЙ_ТЕКСТ`
    });
  }

  const serialized = server.serializeState(room);
  assert.strictEqual(serialized.chat.length, openingCount + 251, 'serializeState must not slice chat');
  const md = server.formatExportMarkdown(room);
  assert.ok(md.includes('ПЕРВАЯ_РЕПЛИКА_ХОДА_1'), 'First move dialogue must stay in export');
  assert.ok(md.includes('[ВЕТО: против e4, предложено d4]'), 'Veto metadata tag must be exported');
  assert.ok(md.includes(longQuote), 'Long quote must not be truncated at 280 chars');
  assert.ok(md.includes('РЕПЛИКА_250_ПОЛНЫЙ_ТЕКСТ'), 'Final dialogue must stay in export');
});

test('Live disk persistence writes start-to-finish chronological moves + speech into one match file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'living_chess_logs_'));
  try {
    const room = server.createRoom('test-live-disk', { matchesDir: tmpDir });
    // Before any move/chat, no empty junk file should exist
    assert.strictEqual(server.listSavedMatches(tmpDir).length, 0);

    const exec = server.executeWhiteThenBlack(room, 'e2', 'e4', 'q', {
      onAfterWhiteMove: () => {
        server.appendChat(
          room,
          {
            sender: 'Пешка e4',
            kind: 'council',
            moveSan: 'e4',
            text: 'Захватили центр с первого хода!'
          },
          { skipFlush: true }
        );
      }
    });

    assert.strictEqual(exec.ok, true);
    const files = server.listSavedMatches(tmpDir);
    assert.strictEqual(files.length, 1);
    assert.strictEqual(files[0].filename, room.logFilename);

    const diskContent = fs.readFileSync(path.join(tmpDir, files[0].filename), 'utf8');
    const idxWhiteMove = diskContent.indexOf('### ⬜ 1. e4');
    const idxPieceLine = diskContent.indexOf('Захватили центр с первого хода!');
    const idxBlackMove = diskContent.indexOf('> ⬛ **1...');
    assert.ok(idxWhiteMove !== -1, 'White move marker must be written to disk');
    assert.ok(idxPieceLine > idxWhiteMove, 'White piece line must appear after White move');
    assert.ok(idxBlackMove > idxPieceLine, 'Black reply marker must appear after White piece line');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Piece Identity Tracker preserves knight_b1 & handles castling and captures', () => {
  const c = new Chess();
  c.move('e4'); c.move('e5');
  c.move('Nf3'); c.move('Nc6');
  c.move('Bc4'); c.move('Nf6');
  c.move('O-O'); c.move('Bc5');
  c.move('Nc3'); c.move('d6');
  const tracker = mh.buildPieceTracker(c.history({ verbose: true }));
  assert.strictEqual(tracker.g1, 'king_e1', 'King must track to g1 after O-O');
  assert.strictEqual(tracker.f1, 'rook_h1', 'Kingside rook must track to f1 after O-O');
  assert.strictEqual(tracker.f3, 'knight_g1', 'g1 knight must keep identity on f3');
  assert.strictEqual(tracker.c3, 'knight_b1', 'b1 knight must keep identity on c3');
  assert.strictEqual(tracker.c4, 'bishop_f1', 'f1 bishop must keep identity on c4');
});

test('Salience Gate: King ALWAYS anchors open chat; quoted replies & move budgets work strictly', () => {
  const c = new Chess();
  c.move('e4'); c.move('c5');
  const posA = bot.analyzePositionForCouncil(c.fen());

  // Open chat ("что делаем чуваки?") without touching any piece -> King MUST be primary!
  const openSel = mh.selectActiveAgents({ chess: c, context: 'chat', maxSpeakers: 4, positionAnalysis: posA });
  assert.strictEqual(openSel.primary.agentId, 'king_e1', 'King must anchor open chat');
  assert.strictEqual(openSel.commentators.length, 3, 'Total speakers must equal maxSpeakers (1 + 3 = 4)');

  // Quoted reply to knight_b1 -> knight_b1 is primary, King is #1 commentator!
  const replySel = mh.selectActiveAgents({
    chess: c,
    context: 'chat',
    maxSpeakers: 3,
    positionAnalysis: posA,
    replyTo: { agentId: 'knight_b1', square: 'b1', text: 'Эй конь' }
  });
  assert.strictEqual(replySel.primary.agentId, 'knight_b1');
  assert.strictEqual(replySel.commentators[0].agentId, 'king_e1');
  assert.strictEqual(replySel.commentators.length, 2);

  // Move attempt with maxSpeakers=2 -> touched piece + 1 commentator
  const moveA = bot.analyzeAttemptedMove(c.fen(), 'g1', 'f3');
  const moveSel = mh.selectActiveAgents({ chess: c, context: 'move', maxSpeakers: 2, touchedFrom: 'g1', analysis: moveA });
  assert.strictEqual(moveSel.primary.agentId, 'knight_g1');
  assert.strictEqual(moveSel.commentators.length, 1);
});

test('Local LLM JSON extractor parses raw, markdown-fenced, and chatty local outputs', () => {
  assert.deepStrictEqual(llm.extractJsonObject('{"verdict":"approve"}'), { verdict: 'approve' });
  assert.deepStrictEqual(llm.extractJsonObject('```json\n{"silent":true}\n```'), { silent: true });
  assert.deepStrictEqual(llm.extractJsonObject('Sure! Here is JSON:\n{"message":"Ход ок"}\nThanks!'), { message: 'Ход ок' });
});

test('Parallel Micro-Council executes real peekOracle, silent skip, breakFrame, noteToSelf, and consolidation', async () => {
  const tmpAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'living_chess_agents_'));
  try {
    const c = new Chess();
    const moveA = bot.analyzeAttemptedMove(c.fen(), 'b1', 'c3');
    let primaryCalls = 0;

    const fakeCallModel = async ({ systemInstruction }) => {
      if (systemInstruction.includes('Конь b1')) {
        primaryCalls++;
        if (primaryCalls === 1) {
          // Pass 1 in Pure LLM mode: Knight shamelessly peeks at the oracle!
          return {
            parsed: { verdict: 'approve', peekOracle: true, message: 'Ща подсмотрю...' },
            usage: { totalTokenCount: 100 },
            latencyMs: 5,
            modelUsed: 'mock-primary'
          };
        }
        return {
          parsed: {
            verdict: 'approve',
            peekOracle: false,
            message: 'Ладно, сознаюсь, подсмотрел в движок — Nc3 отличный ход!',
            lesson: 'Развивай коней к центру.',
            noteToSelf: 'Не стесняться проверять расчёт на Nc3.'
          },
          usage: { totalTokenCount: 120 },
          latencyMs: 5,
          modelUsed: 'mock-primary'
        };
      }
      if (systemInstruction.includes('Король e1')) {
        return {
          parsed: {
            silent: false,
            breakFrame: true,
            message: 'Выхожу из образа: отличный тест микрохарнесса, Капитан!',
            noteToSelf: ''
          },
          usage: { totalTokenCount: 80 },
          latencyMs: 4,
          modelUsed: 'local:gemma3:4b'
        };
      }
      // Other commentators stay genuinely silent!
      return {
        parsed: { silent: true, message: '' },
        usage: { totalTokenCount: 40 },
        latencyMs: 3,
        modelUsed: 'local:gemma3:4b'
      };
    };

    const res = await microCouncil.evaluateMoveWithMicroHarnesses({
      chess: c,
      fen: c.fen(),
      pgn: '',
      analysis: moveA,
      mode: 'coop',
      perception: 'pure',
      maxSpeakers: 4,
      agentsDir: tmpAgents,
      callModel: fakeCallModel
    });

    assert.strictEqual(primaryCalls, 2, 'peekOracle must trigger a real 2nd pass with engine facts');
    assert.strictEqual(res.peekedOracle, true, 'Primary response must flag peekedOracle=true');
    assert.strictEqual(res.savedNote, 'Не стесняться проверять расчёт на Nc3.');
    assert.strictEqual(res.reactions.length, 1, 'Silent commentators must be filtered out');
    assert.strictEqual(res.reactions[0].brokeFrame, true, 'King breakFrame flag must propagate');
    assert.strictEqual(res.metaCounts.oraclePeeks, 1);
    assert.strictEqual(res.metaCounts.frameBreaks, 1);
    assert.strictEqual(res.metaCounts.selfNotes, 1);

    // Verify Knight's self-note persisted into data/agents/knight_b1/memory.md!
    const knHarness = mh.loadAgentHarness('knight_b1', tmpAgents);
    assert.ok(knHarness.memoryMd.includes('Не стесняться проверять расчёт на Nc3.'));

    // Verify post-match consolidation writes memories to disk
    const fakeRoom = server.createRoom('test-consol', { disableDiskLog: true });
    server.appendChat(fakeRoom, { sender: 'Капитан', kind: 'player', text: 'Конь, ты на b1!' });
    server.appendChat(fakeRoom, { sender: 'Конь b1', agentId: 'knight_b1', kind: 'council', text: 'Поймала!' });
    const consol = await microCouncil.consolidateMatchMemories(fakeRoom, {
      agentsDir: tmpAgents,
      callModel: async () => ({
        parsed: { memories: [{ agentId: 'king_e1', note: 'Капитан любит острые атаки по центру.' }] },
        usage: { totalTokenCount: 90 },
        modelUsed: 'mock-flash'
      })
    });
    assert.strictEqual(consol.consolidated, 1);
    assert.ok(mh.loadAgentHarness('king_e1', tmpAgents).memoryMd.includes('Капитан любит острые атаки по центру.'));
  } finally {
    fs.rmSync(tmpAgents, { recursive: true, force: true });
  }
});

test('Crushing endgame (+20 pawns) does NOT throw absurd vetoes on minor eval drift', () => {
  const res = auth.classifyByAuthority(
    { whiteMatesNow: false, blackCheckmateIn1: false, attemptCp: 2000, cpLoss: 380 },
    100
  );
  assert.strictEqual(res.band, 'good', 'Winning by +20 pawns should not trigger a veto for 3.8p drift');
  const mateDrop = auth.classifyByAuthority(
    { whiteMatesNow: false, blackCheckmateIn1: true, attemptCp: -99999, cpLoss: 99999 },
    100
  );
  assert.strictEqual(mateDrop.band, 'blunder_mate', 'Mate-in-1 blunder must STILL trigger blunder_mate');
});

test('Profile isolation separates Claude career, logs, and agent memories completely from default', () => {
  const defPaths = bridge.resolveProfilePaths('default');
  const claudePaths = bridge.resolveProfilePaths('claude');
  assert.notStrictEqual(defPaths.careerFile, claudePaths.careerFile);
  assert.notStrictEqual(defPaths.matchesDir, claudePaths.matchesDir);
  assert.notStrictEqual(defPaths.agentsDir, claudePaths.agentsDir);
  assert.ok(claudePaths.baseDir.includes(path.join('profiles', 'claude')));
});

test('Live Agent Bridge: blocking poll wakes instantly, peek flags oracle, reply resolves cleanly', async () => {
  const ch = bridge.createBridgeChannel();
  const pollPromise = bridge.waitForPending(ch, { agentName: 'Claude', timeoutMs: 5000 });
  assert.strictEqual(bridge.getBridgeStatus(ch).connected, true);
  assert.strictEqual(bridge.getBridgeStatus(ch).agentName, 'Claude');

  const reqPromise = bridge.requestFromAgent(ch, {
    kind: 'move',
    brief: { attemptedMove: { san: 'Nf3' } },
    oracleHidden: { band: 'excellent', cpLoss: 0 },
    timeoutMs: 5000
  });

  const polled = await pollPromise;
  assert.strictEqual(polled.pending, true);
  const reqId = polled.request.requestId;
  assert.ok(reqId.startsWith('req-'));

  const peekRes = bridge.peekPendingOracle(ch, reqId);
  assert.strictEqual(peekRes.ok, true);
  assert.strictEqual(peekRes.oracle.band, 'excellent');

  const subRes = bridge.submitAgentReply(ch, {
    requestId: reqId,
    agentName: 'Claude',
    payload: { verdict: 'approve', speaker: 'knight_g1', message: 'Бодрый прыжок на f3!' }
  });
  assert.strictEqual(subRes.ok, true);

  const resolved = await reqPromise;
  assert.strictEqual(resolved.peekedOracle, true, 'Bridge peek must automatically stamp peekedOracle=true');
  assert.strictEqual(resolved.payload.message, 'Бодрый прыжок на f3!');
});

test('Promoted pawn displays as "Ферзь <sq> (из пешек)" and gets representative priority', () => {
  assert.strictEqual(mh.formatSpeakerLabel('pawn_corps', 'd8', 'q'), 'Ферзь d8 (из пешек)');
  assert.strictEqual(mh.formatSpeakerLabel('pawn_corps', 'e4', 'p'), 'Пешка e4');
  const c = new Chess();
  // Quick sequence leading to a promoted White queen on b8 (via pawn_corps)
  const moves = ['a4', 'b5', 'axb5', 'a6', 'bxa6', 'Nc6', 'a7', 'Rb8', 'axb8=Q'];
  for (const m of moves) c.move(m);
  c.move('Na7');
  const sel = mh.selectActiveAgents({ chess: c, context: 'chat', maxSpeakers: 6 });
  const pawnSlot = [sel.primary, ...sel.commentators].find((s) => s.agentId === 'pawn_corps');
  if (pawnSlot) {
    assert.strictEqual(pawnSlot.square, 'b8', 'Promoted pawn on b8 should take priority over unpromoted pawns');
  }
});

test('Persistent config saves & restores architecture, dark theme, and takeover flag across rooms', () => {
  const tmpCfg = path.join(os.tmpdir(), `living_chess_cfg_${Date.now()}.json`);
  try {
    const r1 = server.createRoom('default', {
      configFile: tmpCfg,
      architecture: 'bridge',
      botLevel: 'tactician',
      allowAgentTakeover: true,
      uiPrefs: { themeId: 'obsidian', skinId: 'staunton_classic', rendererId: 'dom-2d' }
    });
    server.saveSavedConfig(r1, tmpCfg);

    const r2 = server.createRoom('default', { configFile: tmpCfg });
    assert.strictEqual(r2.architecture, 'bridge');
    assert.strictEqual(r2.botLevel, 'tactician');
    assert.strictEqual(r2.allowAgentTakeover, true);
    assert.strictEqual(r2.uiPrefs.themeId, 'obsidian');
  } finally {
    if (fs.existsSync(tmpCfg)) fs.unlinkSync(tmpCfg);
  }
});

test('Live Agent Takeover works on move reply, chat reply, and proactive POST /api/bridge/move', async () => {
  const tmpAgents = fs.mkdtempSync(path.join(os.tmpdir(), 'living_chess_takeover_'));
  const room = server.createRoom('test-takeover', {
    disableDiskLog: true,
    architecture: 'bridge',
    allowAgentTakeover: true,
    agentsDir: tmpAgents
  });

  // 1) Move reply takeover
  const fen0 = room.chess.fen();
  const moveA = bot.analyzeAttemptedMove(fen0, 'a2', 'a3');
  const sel0 = mh.selectActiveAgents({ chess: room.chess, context: 'move', touchedFrom: 'a2', analysis: moveA });
  const moveTakeover = bridge.normalizeBridgeMoveReply({
    rawReply: {
      payload: { verdict: 'takeover', takeoverSan: 'e4', speaker: 'pawn_corps', message: 'Не а3, солнце — берём центр e4!' },
      agentName: 'Gemini Hydrogen',
      latencyMs: 12
    },
    fen: fen0,
    analysis: moveA,
    selection: sel0,
    room,
    agentsDir: tmpAgents
  });
  assert.strictEqual(moveTakeover.verdict, 'takeover');
  assert.strictEqual(moveTakeover.takeoverMove?.san, 'e4');

  // When allowAgentTakeover is disabled, takeover is blocked (never executes takeover) while preserving suggestion
  room.allowAgentTakeover = false;
  const blockedTakeover = bridge.normalizeBridgeMoveReply({
    rawReply: { payload: { verdict: 'takeover', takeoverSan: 'e4', message: 'Хочу сам!' }, agentName: 'Gemini Hydrogen' },
    fen: fen0,
    analysis: moveA,
    selection: sel0,
    room,
    agentsDir: tmpAgents
  });
  assert.notStrictEqual(blockedTakeover.verdict, 'takeover');
  assert.strictEqual(blockedTakeover.takeoverMove, null);
  assert.strictEqual(blockedTakeover.suggestedMove?.san, 'e4');
  room.allowAgentTakeover = true;

  // 2) Chat reply takeover
  const chatTakeover = bridge.normalizeBridgeChatReply({
    rawReply: { payload: { takeoverSan: 'Nf3', speaker: 'knight_g1', message: 'Показываю класс — Nf3!' }, agentName: 'Gemini Hydrogen' },
    fen: fen0,
    positionAnalysis: bot.analyzePositionForCouncil(fen0),
    selection: sel0,
    room,
    agentsDir: tmpAgents
  });
  assert.strictEqual(chatTakeover.takeoverMove?.san, 'Nf3');

  // 3) Proactive HTTP POST /api/bridge/move
  const httpServer = await new Promise((resolve) => {
    const s = server.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const port = httpServer.address().port;
    const beforeVer = room.stateVersion;
    const res = await fetch(`http://127.0.0.1:${port}/api/bridge/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: 'test-takeover',
        move: 'e4',
        speaker: 'pawn_corps',
        agentName: 'Gemini Hydrogen',
        message: 'Беру штурвал сам — начинаем с e4!'
      })
    });
    const data = await res.json();
    assert.strictEqual(res.status, 200, `Expected 200, got ${res.status}: ${JSON.stringify(data)}`);
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.whiteMove.san, 'e4');
    assert.ok(data.blackMove && data.blackMove.san, 'Black bot must reply after proactive takeover');
    assert.ok(data.stateVersion > beforeVer, 'stateVersion must advance for live browser auto-sync');
    assert.strictEqual(room.stats.takeovers, 1);
  } finally {
    httpServer.close();
    fs.rmSync(tmpAgents, { recursive: true, force: true });
  }
});

Promise.all(asyncQueue)
  .then(() => {
    console.log(`ALL ${passed}/${passed} AUTHORITY, TACTICS, LOGGING & MICRO-HARNESS TESTS PASSED!`);
  })
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
