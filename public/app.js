/**
 * LivingChess Frontend — Tap-to-move + Drag-and-Drop + SVG Arrows + Veto Negotiation
 */

(function () {
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];
  const UNICODE_CAP = { q: '♛', r: '♜', b: '♝', n: '♞', p: '♟' };

  const state = {
    meta: null,
    game: null,
    selectedSq: null,
    busy: false,
    arrows: [], // [{ from, to, color, dashed }]
    pendingPromo: null, // { from, to }
    apiKey: localStorage.getItem('living_chess_api_key') || '',
    lastGameOverShown: null
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const chessBoard = $('chessBoard');
  const arrowLayer = $('arrowLayer');
  const thinkingOverlay = $('thinkingOverlay');
  const thinkingText = $('thinkingText');
  const vetoPanel = $('vetoPanel');
  const chatFeed = $('chatFeed');
  const chatInput = $('chatInput');

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...opts
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function parseFenBoard(fen) {
    const grid = {};
    const rows = fen.split(' ')[0].split('/');
    for (let r = 0; r < 8; r++) {
      let c = 0;
      for (const ch of rows[r]) {
        if (ch >= '1' && ch <= '8') {
          c += parseInt(ch, 10);
        } else {
          const sq = FILES[c] + RANKS[r];
          const color = ch === ch.toUpperCase() ? 'w' : 'b';
          const type = ch.toLowerCase();
          grid[sq] = { color, type };
          c++;
        }
      }
    }
    return grid;
  }

  function findKingSquare(grid, color) {
    for (const [sq, p] of Object.entries(grid)) {
      if (p.color === color && p.type === 'k') return sq;
    }
    return null;
  }

  function setBusy(on, text = 'Фигуры совещаются…') {
    state.busy = on;
    thinkingText.textContent = text;
    thinkingOverlay.classList.toggle('hidden', !on);
  }

  function renderArrows() {
    const arrows = [...state.arrows];
    const veto = state.game?.pendingVeto;
    if (veto) {
      if (veto.suggestedMove) {
        arrows.push({ from: veto.suggestedMove.from, to: veto.suggestedMove.to, color: '#34d399', dashed: false });
      }
      if (veto.threatArrow) {
        arrows.push({ from: veto.threatArrow.from, to: veto.threatArrow.to, color: '#f43f5e', dashed: true });
      }
    }

    if (arrows.length === 0) {
      arrowLayer.innerHTML = '';
      return;
    }

    const defs = `
      <defs>
        <marker id="ah-green" markerWidth="4" markerHeight="4" refX="2.4" refY="2" orient="auto">
          <path d="M0,0.4 L3.5,2 L0,3.6 Z" fill="#34d399" />
        </marker>
        <marker id="ah-red" markerWidth="4" markerHeight="4" refX="2.4" refY="2" orient="auto">
          <path d="M0,0.4 L3.5,2 L0,3.6 Z" fill="#f43f5e" />
        </marker>
        <marker id="ah-gold" markerWidth="4" markerHeight="4" refX="2.4" refY="2" orient="auto">
          <path d="M0,0.4 L3.5,2 L0,3.6 Z" fill="#eab308" />
        </marker>
      </defs>`;

    const lines = arrows.map((a) => {
      const fx = (FILES.indexOf(a.from[0]) + 0.5) * 100;
      const fy = (RANKS.indexOf(a.from[1]) + 0.5) * 100;
      const tx = (FILES.indexOf(a.to[0]) + 0.5) * 100;
      const ty = (RANKS.indexOf(a.to[1]) + 0.5) * 100;
      const dx = tx - fx;
      const dy = ty - fy;
      const len = Math.hypot(dx, dy) || 1;
      const ex = tx - (dx / len) * 20;
      const ey = ty - (dy / len) * 20;
      const marker = a.color === '#f43f5e' ? 'url(#ah-red)' : a.color === '#eab308' ? 'url(#ah-gold)' : 'url(#ah-green)';
      const dash = a.dashed ? 'stroke-dasharray="16 10"' : '';
      return `<line x1="${fx}" y1="${fy}" x2="${ex}" y2="${ey}" stroke="${a.color}" stroke-width="14" stroke-linecap="round" stroke-opacity="0.82" ${dash} marker-end="${marker}" />`;
    });

    arrowLayer.innerHTML = defs + lines.join('');
  }

  function renderBoard() {
    if (!state.game) return;
    const grid = parseFenBoard(state.game.fen);
    const legalFromSelected = state.selectedSq ? (state.game.legalMoves[state.selectedSq] || []) : [];
    const legalMap = new Map();
    for (const m of legalFromSelected) legalMap.set(m.to, m);

    const lastW = state.game.lastWhiteMove;
    const lastB = state.game.lastBlackMove;
    const veto = state.game.pendingVeto;
    const checkKingSq = state.game.status?.inCheck ? findKingSquare(grid, state.game.status.turn) : null;

    chessBoard.innerHTML = '';
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        const sq = FILES[c] + RANKS[r];
        const isLight = (r + c) % 2 === 0;
        const cell = document.createElement('div');
        cell.className = `square ${isLight ? 'light' : 'dark'}`;
        cell.dataset.sq = sq;

        if (sq === state.selectedSq) cell.classList.add('selected');
        if (lastW && (sq === lastW.from || sq === lastW.to)) cell.classList.add('last-white');
        if (lastB && (sq === lastB.from || sq === lastB.to)) cell.classList.add('last-black');
        if (sq === checkKingSq) cell.classList.add('in-check');
        if (veto && sq === veto.from) cell.classList.add('veto-sq');

        if (c === 0) {
          const rankLbl = document.createElement('span');
          rankLbl.className = 'coord-rank';
          rankLbl.textContent = RANKS[r];
          cell.appendChild(rankLbl);
        }
        if (r === 7) {
          const fileLbl = document.createElement('span');
          fileLbl.className = 'coord-file';
          fileLbl.textContent = FILES[c];
          cell.appendChild(fileLbl);
        }

        const piece = grid[sq];
        if (piece) {
          const wrap = document.createElement('div');
          wrap.className = 'piece-wrap';
          wrap.innerHTML = window.CHESS_SVG[`${piece.color}${piece.type}`] || '';
          if (piece.color === 'w' && !state.busy && !state.game.status?.over) {
            wrap.draggable = true;
            wrap.addEventListener('dragstart', (e) => {
              state.selectedSq = sq;
              e.dataTransfer.setData('text/plain', sq);
              setTimeout(() => renderBoard(), 0);
            });
          }
          cell.appendChild(wrap);
        }

        const legal = legalMap.get(sq);
        if (legal) {
          const marker = document.createElement('div');
          marker.className = piece ? 'legal-ring' : 'legal-dot';
          cell.appendChild(marker);
        }

        cell.addEventListener('click', () => handleSquareClick(sq, grid));
        cell.addEventListener('dragover', (e) => {
          if (legalMap.has(sq)) e.preventDefault();
        });
        cell.addEventListener('drop', (e) => {
          e.preventDefault();
          const fromSq = e.dataTransfer.getData('text/plain') || state.selectedSq;
          if (fromSq && fromSq !== sq) {
            tryPlayerMove(fromSq, sq);
          }
        });

        chessBoard.appendChild(cell);
      }
    }

    renderArrows();
  }

  function handleSquareClick(sq, grid) {
    if (state.busy || !state.game || state.game.status?.over) return;

    const clickedPiece = grid[sq];
    const legalFromSelected = state.selectedSq ? (state.game.legalMoves[state.selectedSq] || []) : [];
    const targetLegal = legalFromSelected.find((m) => m.to === sq);

    if (targetLegal) {
      tryPlayerMove(state.selectedSq, sq);
      return;
    }

    if (clickedPiece && clickedPiece.color === 'w' && state.game.legalMoves[sq]) {
      state.selectedSq = state.selectedSq === sq ? null : sq;
      renderBoard();
      return;
    }

    state.selectedSq = null;
    renderBoard();
  }

  async function tryPlayerMove(from, to) {
    const legalList = state.game.legalMoves[from] || [];
    const matching = legalList.filter((m) => m.to === to);
    if (matching.length === 0) return;

    // Check if pawn promotion
    if (matching.some((m) => m.promotion)) {
      state.pendingPromo = { from, to };
      $('promoModal').classList.remove('hidden');
      return;
    }

    await submitAttemptedMove(from, to, 'q');
  }

  async function submitAttemptedMove(from, to, promotion = 'q') {
    state.selectedSq = null;
    state.arrows = [];
    renderBoard();
    setBusy(true, state.game.mode === 'deadwood' ? 'Чёрные думают…' : 'Фигуры оценивают ход…');

    try {
      const res = await api('/api/attempt-move', {
        method: 'POST',
        body: JSON.stringify({ from, to, promotion, apiKey: state.apiKey })
      });
      state.game = res.state;

      if (res.verdict === 'veto') {
        window.ChessSound.veto();
      } else {
        if (res.whiteMove?.captured || res.blackMove?.captured) {
          window.ChessSound.capture();
        } else {
          window.ChessSound.move();
        }
        if (res.state.status?.inCheck) {
          window.ChessSound.check();
        }
      }

      renderAll();
    } catch (err) {
      alert(`Ошибка хода: ${err.message}`);
    } finally {
      setBusy(false);
      renderBoard();
    }
  }

  function renderBanner() {
    const banner = $('boardBanner');
    const veto = state.game.pendingVeto;
    const chat = state.game.chat || [];
    const latest = [...chat].reverse().find((m) => m.kind !== 'player') || chat[chat.length - 1];

    banner.classList.remove('veto', 'warn');

    if (veto) {
      banner.classList.add('veto');
      $('bannerAvatar').textContent = veto.speakerEmoji || '✋';
      $('bannerSpeaker').textContent = veto.speakerLabel;
      $('bannerTag').textContent = `ВЕТО на ${veto.attemptedSan}`;
      $('bannerText').textContent = veto.message;
      return;
    }

    if (latest) {
      if (latest.kind === 'warn') banner.classList.add('warn');
      $('bannerAvatar').textContent = latest.emoji || '♖';
      $('bannerSpeaker').textContent = latest.sender;
      $('bannerTag').textContent =
        latest.kind === 'warn' ? 'Предупреждение' :
        latest.kind === 'roast' ? 'Мы же говорили' :
        latest.kind === 'accept' ? 'Договорились' :
        latest.moveSan ? `Ход ${latest.moveSan}` : 'Совет';
      $('bannerText').textContent = latest.text;
    }
  }

  function renderVetoPanel() {
    const veto = state.game.pendingVeto;
    if (!veto) {
      vetoPanel.classList.add('hidden');
      return;
    }
    vetoPanel.classList.remove('hidden');
    $('vetoMeta').textContent = `${veto.speakerLabel} блокирует ${veto.attemptedSan}`;

    const lessonEl = $('vetoLesson');
    if (veto.lesson) {
      lessonEl.textContent = `💡 ${veto.lesson}`;
      lessonEl.classList.remove('hidden');
    } else {
      lessonEl.classList.add('hidden');
    }

    const btnAccept = $('btnAcceptVeto');
    if (veto.suggestedMove?.san) {
      btnAccept.textContent = `✓ Принять ${veto.suggestedMove.san}`;
      btnAccept.classList.remove('hidden');
    } else {
      btnAccept.classList.add('hidden');
    }
  }

  function renderChat() {
    const list = state.game.chat || [];
    chatFeed.innerHTML = '';
    for (const m of list) {
      const div = document.createElement('div');
      div.className = `msg kind-${m.kind || 'council'}`;

      const head = document.createElement('div');
      head.className = 'msg-head';

      const sender = document.createElement('span');
      sender.className = 'msg-sender';
      sender.style.color = m.color || '#f3ede4';
      sender.textContent = `${m.emoji ? m.emoji + ' ' : ''}${m.sender}`;
      head.appendChild(sender);

      if (m.moveSan) {
        const tag = document.createElement('span');
        tag.className = 'msg-san';
        tag.textContent = m.moveSan;
        head.appendChild(tag);
      } else if (m.attemptedSan) {
        const tag = document.createElement('span');
        tag.className = 'msg-san';
        tag.textContent = `✕ ${m.attemptedSan}${m.suggestedSan ? ' → ' + m.suggestedSan : ''}`;
        head.appendChild(tag);
      } else if (m.suggestedSan) {
        const tag = document.createElement('span');
        tag.className = 'msg-san';
        tag.textContent = `→ ${m.suggestedSan}`;
        head.appendChild(tag);
      }

      const body = document.createElement('div');
      body.textContent = m.text;

      div.appendChild(head);
      div.appendChild(body);

      if (m.lesson) {
        const l = document.createElement('div');
        l.className = 'msg-lesson';
        l.textContent = `💡 ${m.lesson}`;
        div.appendChild(l);
      }

      chatFeed.appendChild(div);
    }
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  function renderHud() {
    const g = state.game;
    $('trustFill').style.width = `${g.trust}%`;
    $('trustVal').textContent = g.trust;

    $('statVeto').textContent = g.stats.vetoesTriggered;
    $('statOver').textContent = g.stats.forceOverrides;
    $('statTok').textContent = g.stats.totalTokens;

    document.querySelectorAll('.mode-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === g.mode);
    });

    const botInfo = state.meta?.botLevels?.find((b) => b.id === g.botLevel);
    $('blackName').textContent = `Чёрные · ${botInfo?.name || g.botLevel}`;

    const modelInfo = state.meta?.models?.find((m) => m.id === g.model);
    const shortModel = (modelInfo?.id || g.model).replace('gemini-', 'Gemini ');
    $('modelBadge').textContent = `${shortModel} · ${g.perception === 'eyes' ? 'Зрячий мозг' : 'Чистый LLM'}`;

    const turnPill = $('turnPill');
    turnPill.classList.toggle('check', Boolean(g.status?.inCheck));
    if (g.status?.over) {
      turnPill.textContent = g.status.winner === 'white' ? 'Победа белых!' : g.status.winner === 'black' ? 'Мат чёрным' : 'Ничья';
    } else if (g.status?.inCheck) {
      turnPill.textContent = 'ШАХ!';
    } else if (g.pendingVeto) {
      turnPill.textContent = 'Спор с фигурой';
    } else {
      turnPill.textContent = 'Твой ход';
    }

    $('capturedByWhite').textContent = (g.captured?.capturedByWhite || []).map((t) => UNICODE_CAP[t] || '').join('');
    $('capturedByBlack').textContent = (g.captured?.capturedByBlack || []).map((t) => UNICODE_CAP[t] || '').join('');

    // Show game over modal once per finished FEN
    if (g.status?.over && state.lastGameOverShown !== g.fen) {
      state.lastGameOverShown = g.fen;
      const title =
        g.status.winner === 'white' ? '🏆 Победа! Вы это сделали вместе!' :
        g.status.winner === 'black' ? '💀 Мат — чёрные дожали' :
        '🤝 Ничья';
      $('gameOverTitle').textContent = title;
      $('gameOverText').textContent =
        g.status.winner === 'white'
          ? 'Общий контур сработал: фигуры ликуют и уже спорят, кто внёс главный вклад.'
          : g.status.winner === 'black'
            ? 'Партия ушла чёрным — можно выгрузить хронику и разобрать ключевые ошибки.'
            : `Партия завершилась вничью (${g.status.reason}).`;
      $('gameOverStats').innerHTML = `
        Ходов сделано: <b>${g.stats.playerMoves}</b><br/>
        Вето фигур: <b>${g.stats.vetoesTriggered}</b> (принято: ${g.stats.vetoesAccepted}, переубеждено: ${g.stats.vetoesPersuaded})<br/>
        Force Overrides: <b>${g.stats.forceOverrides}</b> · Доверие финал: <b>${g.trust}/100</b><br/>
        Потрачено токенов: <b>${g.stats.totalTokens}</b>
      `;
      $('gameOverModal').classList.remove('hidden');
    }
  }

  function renderAll() {
    renderHud();
    renderBanner();
    renderVetoPanel();
    renderChat();
    renderBoard();
  }

  // --- Actions ---

  async function resolveVeto(action) {
    setBusy(true, action === 'accept' ? 'Выполняем план фигуры…' : 'Продавливаем ход…');
    try {
      const res = await api('/api/resolve-veto', {
        method: 'POST',
        body: JSON.stringify({ action })
      });
      state.game = res.state;
      state.arrows = [];
      if (action === 'accept') window.ChessSound.accept();
      else if (action === 'override') window.ChessSound.move();
      renderAll();
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(false);
      renderBoard();
    }
  }

  async function sendChat(message, isHintRequest = false) {
    setBusy(true, isHintRequest ? 'Собираем Военный Совет…' : 'Фигуры читают твой аргумент…');
    try {
      const res = await api('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message, isHintRequest, apiKey: state.apiKey })
      });
      state.game = res.state;
      state.arrows = [];
      if (res.reply?.suggestedMove && !res.executedFromPersuasion) {
        state.arrows.push({
          from: res.reply.suggestedMove.from,
          to: res.reply.suggestedMove.to,
          color: '#eab308',
          dashed: false
        });
      }
      if (res.executedFromPersuasion) {
        window.ChessSound.accept();
      }
      renderAll();
    } catch (err) {
      alert(err.message);
    } finally {
      setBusy(false);
      renderBoard();
    }
  }

  async function startNewGame() {
    state.selectedSq = null;
    state.arrows = [];
    state.lastGameOverShown = null;
    $('gameOverModal').classList.add('hidden');
    state.game = await api('/api/new-game', { method: 'POST', body: JSON.stringify({}) });
    renderAll();
  }

  async function switchMode(mode) {
    if (!state.game || state.game.mode === mode) return;
    state.arrows = [];
    state.game = await api('/api/settings', { method: 'POST', body: JSON.stringify({ mode }) });
    renderAll();
  }

  function downloadLog() {
    window.open('/api/export', '_blank');
  }

  // --- Wire Events ---

  document.querySelectorAll('.mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  $('btnAcceptVeto').addEventListener('click', () => resolveVeto('accept'));
  $('btnOverrideVeto').addEventListener('click', () => resolveVeto('override'));
  $('btnCancelVeto').addEventListener('click', () => resolveVeto('cancel'));
  $('btnArgueVeto').addEventListener('click', () => {
    chatInput.focus();
    chatInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  $('btnHint').addEventListener('click', () => sendChat('', true));
  $('btnUndo').addEventListener('click', async () => {
    state.arrows = [];
    state.selectedSq = null;
    state.game = await api('/api/undo', { method: 'POST', body: JSON.stringify({}) });
    renderAll();
  });
  $('btnNewGame').addEventListener('click', startNewGame);
  $('btnExport').addEventListener('click', downloadLog);
  $('btnGameOverExport').addEventListener('click', downloadLog);
  $('btnGameOverNew').addEventListener('click', startNewGame);

  $('btnSound').addEventListener('click', () => {
    const next = !window.ChessSound.isMuted();
    window.ChessSound.setMuted(next);
    $('btnSound').textContent = next ? '🔇' : '🔊';
  });

  $('chatForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = chatInput.value.trim();
    if (!msg || state.busy) return;
    chatInput.value = '';
    await sendChat(msg, false);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      if (state.busy) return;
      sendChat(chip.dataset.msg, false);
    });
  });

  document.querySelectorAll('.promo-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const promo = btn.dataset.promo;
      const pending = state.pendingPromo;
      state.pendingPromo = null;
      $('promoModal').classList.add('hidden');
      if (pending) submitAttemptedMove(pending.from, pending.to, promo);
    });
  });

  // Settings Modal
  $('btnSettings').addEventListener('click', () => {
    $('selBotLevel').value = state.game.botLevel;
    $('selModel').value = state.game.model;
    $('selPerception').value = state.game.perception;
    $('inpApiKey').value = state.apiKey;
    $('keyStatusHint').textContent = state.game.hasServerKey
      ? '✓ Бесплатный ключ сервера (gemini_key_free.txt) активен'
      : 'Ключ сервера не найден — вставь свой Gemini API Key';
    $('settingsModal').classList.remove('hidden');
  });

  $('btnCloseSettings').addEventListener('click', () => $('settingsModal').classList.add('hidden'));

  $('btnSaveSettings').addEventListener('click', async () => {
    const botLevel = $('selBotLevel').value;
    const model = $('selModel').value;
    const perception = $('selPerception').value;
    state.apiKey = $('inpApiKey').value.trim();
    if (state.apiKey) localStorage.setItem('living_chess_api_key', state.apiKey);
    else localStorage.removeItem('living_chess_api_key');

    state.game = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ botLevel, model, perception })
    });
    $('settingsModal').classList.add('hidden');
    renderAll();
  });

  // Bootstrap
  async function init() {
    state.meta = await api('/api/meta');
    const selBot = $('selBotLevel');
    selBot.innerHTML = state.meta.botLevels.map((b) => `<option value="${b.id}">${b.name}</option>`).join('');
    const selModel = $('selModel');
    selModel.innerHTML = state.meta.models.map((m) => `<option value="${m.id}">${m.label}</option>`).join('');

    state.game = await api('/api/state');
    renderAll();
  }

  init().catch((err) => {
    alert(`Не удалось подключиться к серверу LivingChess: ${err.message}`);
  });
})();
