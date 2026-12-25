/**
 * Unit tests for LivingChess v1.2.0 Authority, Risk-Payoff & Leadership Takeover Engine
 */
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const auth = require('../engine/authority');
const bot = require('../engine/bot');
const server = require('../server/index');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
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

console.log(`ALL ${passed}/${passed} AUTHORITY, TACTICS & LOGGING TESTS PASSED!`);
