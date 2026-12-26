/**
 * LivingChess Pure Game & Council Controller
 *
 * Completely decoupled from board visuals (2D DOM/SVG vs custom sprites vs future 3D Three.js).
 * Pushes immutable ViewSnapshots into the active BoardRenderer mounted inside #boardMount.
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
    arrows: [],
    pendingPromo: null,
    apiKey: localStorage.getItem('living_chess_api_key') || '',
    themeId: localStorage.getItem('living_chess_theme') || 'walnut',
    skinId: localStorage.getItem('living_chess_skin') || 'staunton_classic',
    rendererId: localStorage.getItem('living_chess_renderer') || 'dom-2d',
    activeRenderer: null,
    lastStateVersion: 0,
    replyTarget: null, // { id, agentId, sender, piece, square, color, text }
    bannerPayload: null,
    lastGameOverShown: null,
    agentsCache: [],
    activeAgentId: 'king_e1',
    activeAgentFile: 'memory.md'
  };

  const $ = (id) => document.getElementById(id);
  const boardMount = $('boardMount');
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
          grid[sq] = { color, type: ch.toLowerCase() };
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
    $('btnCancelBridge').classList.toggle('hidden', !(on && state.game?.architecture === 'bridge'));
  }

  // --- Pluggable Renderer Lifecycle ---

  function mountRenderer(rendererId) {
    if (state.activeRenderer) {
      state.activeRenderer.destroy();
      state.activeRenderer = null;
    }
    const desc = window.BoardRenderers.get(rendererId);
    state.rendererId = desc.id;
    state.activeRenderer = desc.create(boardMount, {
      onSquareClick: handleSquareClick,
      onSquareSelect: (sq, fromDrag) => {
        if (state.busy || !state.game || state.game.status?.over) return;
        if (state.game.legalMoves[sq]) {
          state.selectedSq = sq;
          if (fromDrag) setTimeout(() => renderBoard(), 0);
          else renderBoard();
        }
      },
      onMoveAttempt: (from, to) => {
        if (!state.busy && state.game && !state.game.status?.over) {
          tryPlayerMove(from, to);
        }
      }
    });
    state.activeRenderer.mount();
  }

  function buildBoardSnapshot() {
    if (!state.game) return null;
    const grid = parseFenBoard(state.game.fen);
    const legalTargets = state.selectedSq ? (state.game.legalMoves[state.selectedSq] || []) : [];
    const veto = state.game.pendingVeto;
    const arrows = [...state.arrows];
    if (veto) {
      if (veto.suggestedMove) {
        arrows.push({ from: veto.suggestedMove.from, to: veto.suggestedMove.to, color: '#34d399', dashed: false });
      }
      if (veto.threatArrow) {
        arrows.push({ from: veto.threatArrow.from, to: veto.threatArrow.to, color: '#f43f5e', dashed: true });
      }
    } else if (state.game.lastTakeoverMove) {
      arrows.push({
        from: state.game.lastTakeoverMove.from,
        to: state.game.lastTakeoverMove.to,
        color: '#f97316',
        dashed: false
      });
    }

    return {
      fen: state.game.fen,
      grid,
      selectedSq: state.selectedSq,
      legalTargets,
      lastWhiteMove: state.game.lastWhiteMove,
      lastBlackMove: state.game.lastBlackMove,
      checkKingSq: state.game.status?.inCheck ? findKingSquare(grid, state.game.status.turn) : null,
      vetoSq: veto ? veto.from : null,
      arrows,
      busy: state.busy,
      gameOver: Boolean(state.game.status?.over),
      skin: window.LivingThemes.getPieceSkin(state.skinId),
      theme: window.LivingThemes.BOARD_THEMES[state.themeId] || window.LivingThemes.BOARD_THEMES.walnut
    };
  }

  function renderBoard() {
    if (!state.activeRenderer || !state.game) return;
    state.activeRenderer.render(buildBoardSnapshot());
  }

  // --- Pure Game Interaction Logic ---

  function handleSquareClick(sq) {
    if (state.busy || !state.game || state.game.status?.over) return;
    const grid = parseFenBoard(state.game.fen);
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
      state.lastStateVersion = state.game.stateVersion || state.lastStateVersion;

      if (res.verdict === 'veto') {
        window.ChessSound.veto();
      } else if (res.verdict === 'takeover') {
        window.ChessSound.takeover();
      } else {
        if (res.whiteMove?.captured || res.blackMove?.captured) window.ChessSound.capture();
        else window.ChessSound.move();
        if (res.state.status?.inCheck) window.ChessSound.check();
      }

      renderAll();
    } catch (err) {
      alert(`Ошибка хода: ${err.message}`);
    } finally {
      setBusy(false);
      renderBoard();
    }
  }

  // --- HUD & War Room UI ---

  function setReplyTarget(target) {
    state.replyTarget = target;
    const bar = $('replyPreview');
    if (!target) {
      bar.classList.add('hidden');
      return;
    }
    $('replyStripe').style.background = target.color || '#eab308';
    $('replyPreviewHead').textContent = `↩ Ответ для ${target.sender}`;
    $('replyPreviewText').textContent = `«${target.text}»`;
    bar.classList.remove('hidden');
    chatInput.focus();
    chatInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function autoSizeTextarea() {
    chatInput.style.height = 'auto';
    const maxH = 150;
    const nextH = Math.min(chatInput.scrollHeight, maxH);
    chatInput.style.height = `${nextH}px`;
    chatInput.style.overflowY = chatInput.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function renderBanner() {
    const banner = $('boardBanner');
    const veto = state.game.pendingVeto;
    const chat = state.game.chat || [];
    const latest = [...chat].reverse().find((m) => m.kind !== 'player' && m.kind !== 'move') || chat[chat.length - 1];

    banner.classList.remove('veto', 'warn', 'takeover', 'vindicated');

    if (veto) {
      banner.classList.add('veto');
      $('bannerAvatar').textContent = veto.speakerEmoji || '✋';
      $('bannerSpeaker').textContent = veto.speakerLabel;
      $('bannerTag').textContent = `ВЕТО на ${veto.attemptedSan}`;
      $('bannerText').textContent = veto.message;
      state.bannerPayload = {
        id: 'banner-veto',
        agentId: veto.agentId || null,
        sender: veto.speakerLabel,
        piece: veto.speakerPiece,
        square: veto.speakerSquare,
        color: '#f43f5e',
        text: veto.message
      };
      return;
    }

    if (latest) {
      if (latest.kind === 'warn') banner.classList.add('warn');
      if (latest.kind === 'takeover') banner.classList.add('takeover');
      if (latest.kind === 'vindicated') banner.classList.add('vindicated');
      $('bannerAvatar').textContent = latest.emoji || '♖';
      $('bannerSpeaker').textContent = latest.sender;
      $('bannerTag').textContent =
        latest.kind === 'takeover' ? 'ПЕРЕХВАТ ШТУРВАЛА!' :
        latest.kind === 'vindicated' ? 'Риск окупился!' :
        latest.kind === 'warn' ? 'Предупреждение' :
        latest.kind === 'roast' ? 'План не сошёлся' :
        latest.kind === 'accept' ? 'Договорились' :
        latest.moveSan ? `Ход ${latest.moveSan}` : 'Совет';
      $('bannerText').textContent = latest.text;
      state.bannerPayload = {
        id: latest.id,
        agentId: latest.agentId || null,
        sender: latest.sender,
        piece: latest.piece || null,
        square: latest.square || null,
        color: latest.color || '#eab308',
        text: latest.text
      };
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
      if (m.kind === 'move') {
        const pill = document.createElement('div');
        pill.className = `msg kind-move ${m.side === 'w' ? 'move-white' : 'move-black'}`;
        pill.textContent = `${m.emoji || ''} ${m.text}`;
        chatFeed.appendChild(pill);
        continue;
      }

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

      if (m.peekedOracle) {
        const b = document.createElement('span');
        b.className = 'msg-badge-oracle';
        b.textContent = '🕶️ подсмотрел в движок';
        head.appendChild(b);
      }
      if (m.brokeFrame) {
        const b = document.createElement('span');
        b.className = 'msg-badge-meta';
        b.textContent = '🧠 вне роли';
        head.appendChild(b);
      }

      if (m.kind !== 'player' && m.kind !== 'system' && m.kind !== 'override') {
        const replyBtn = document.createElement('button');
        replyBtn.type = 'button';
        replyBtn.className = 'msg-reply-btn';
        replyBtn.textContent = '↩ Ответить';
        replyBtn.title = 'Цитировать эту реплику (можно выделить часть текста мышкой)';
        replyBtn.addEventListener('click', () => {
          const sel = window.getSelection ? window.getSelection().toString().trim() : '';
          const quoteText = sel && m.text.includes(sel) ? sel : m.text;
          setReplyTarget({
            id: m.id,
            agentId: m.agentId || null,
            sender: m.sender,
            piece: m.piece || null,
            square: m.square || null,
            color: m.color || '#eab308',
            text: quoteText
          });
        });
        head.appendChild(replyBtn);
      }

      div.appendChild(head);

      if (m.replyTo && m.replyTo.text) {
        const q = document.createElement('div');
        q.className = 'msg-quote';
        q.style.borderLeftColor = m.replyTo.color || '#eab308';
        const qa = document.createElement('div');
        qa.className = 'msg-quote-author';
        qa.style.color = m.replyTo.color || '#fde68a';
        qa.textContent = m.replyTo.sender || 'Штаб';
        const qt = document.createElement('div');
        qt.className = 'msg-quote-text';
        qt.textContent = m.replyTo.text;
        q.appendChild(qa);
        q.appendChild(qt);
        div.appendChild(q);
      }

      const body = document.createElement('div');
      body.className = 'msg-body';
      body.textContent = m.text;
      div.appendChild(body);

      if (m.lesson) {
        const l = document.createElement('div');
        l.className = 'msg-lesson';
        l.textContent = `💡 ${m.lesson}`;
        div.appendChild(l);
      }
      if (m.savedNote) {
        const sn = document.createElement('div');
        sn.className = 'msg-self-note';
        sn.textContent = `📝 Записал в memory.md: ${m.savedNote}`;
        div.appendChild(sn);
      }
      chatFeed.appendChild(div);
    }
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  function renderHud() {
    const g = state.game;
    const auth = typeof g.authority === 'number' ? g.authority : g.trust;
    const phase = g.authorityPhase || { id: 'cohesion', name: 'Единый Кулак', emoji: '👑', vetoThresholdCp: 220 };

    $('trustFill').style.width = `${auth}%`;
    $('trustVal').textContent = auth;
    $('phaseEmoji').textContent = phase.emoji;
    $('phaseLabel').textContent = phase.name;

    const pill = $('authorityPill');
    pill.classList.remove('phase-cohesion', 'phase-skepticism', 'phase-takeover');
    pill.classList.add(`phase-${phase.id}`);
    pill.title = `Авторитет Капитана: ${auth}/100 (${phase.name}) · Порог вето: ${(phase.vetoThresholdCp / 100).toFixed(1)} пешки${phase.mutinyEnabled ? ' · При <35 фигуры перехватывают штурвал на грубых зевках!' : ''}`;

    const c = g.career || { wins: 0, draws: 0, losses: 0 };
    $('statCareer').textContent = `${c.wins}-${c.draws}-${c.losses}`;
    $('statVeto').textContent = g.stats.vetoesTriggered;
    $('statTakeover').textContent = g.stats.takeovers || 0;
    $('statTok').textContent = g.stats.totalTokens;

    document.querySelectorAll('.mode-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === g.mode);
    });

    const botInfo = state.meta?.botLevels?.find((b) => b.id === g.botLevel);
    $('blackName').textContent = `Чёрные · ${botInfo?.name || g.botLevel}`;

    const modelInfo = state.meta?.models?.find((m) => m.id === g.model);
    const shortModel =
      g.model === 'local'
        ? `Local (${g.localModel || 'Ollama'})`
        : (modelInfo?.id || g.model).replace('gemini-', 'Gemini ');
    const profTag = g.profile && g.profile !== 'default' ? ` · 🔒 ${g.profile}` : '';
    if (g.architecture === 'bridge') {
      const agName = g.bridge?.agentName || 'Antigravity / Claude';
      $('modelBadge').textContent = `🤖 Bridge (${agName})${profTag} · ${g.perception === 'eyes' ? 'Зрячий мозг' : 'Чистый LLM'}`;
    } else {
      const archLabel = g.architecture === 'micro' ? `Микрохарнессы (до ${g.maxSpeakers || 4})` : 'Единый совет';
      $('modelBadge').textContent = `${archLabel}${profTag} · ${shortModel} · ${g.perception === 'eyes' ? 'Зрячий мозг' : 'Чистый LLM'}`;
    }

    renderBridgeBar();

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
        Force Overrides: <b>${g.stats.forceOverrides}</b> · Перехваты штурвала: <b>${g.stats.takeovers || 0}</b> · Оправданные жертвы: <b>${g.stats.vindicatedSacrifices || 0}</b><br/>
        Авторитет финал: <b>${auth}/100 (${phase.name})</b> · Карьера: <b>${c.wins}–${c.draws}–${c.losses}</b><br/>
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
    const replyTo = isHintRequest ? null : state.replyTarget;
    if (!isHintRequest) setReplyTarget(null);
    setBusy(true, isHintRequest ? 'Собираем Военный Совет…' : 'Фигуры читают твой аргумент…');
    try {
      const res = await api('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message, replyTo, isHintRequest, apiKey: state.apiKey })
      });
      state.game = res.state;
      state.lastStateVersion = state.game.stateVersion || state.lastStateVersion;
      state.arrows = [];
      if (res.reply?.suggestedMove && !res.executedFromPersuasion && !res.executedTakeover) {
        state.arrows.push({
          from: res.reply.suggestedMove.from,
          to: res.reply.suggestedMove.to,
          color: '#eab308',
          dashed: false
        });
      }
      if (res.executedTakeover) window.ChessSound.takeover();
      else if (res.executedFromPersuasion) window.ChessSound.accept();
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

  async function loadSelectedLog(sourceKey) {
    $('logViewer').value = 'Загружаем хронику партии…';
    try {
      const url = sourceKey === '__current__'
        ? '/api/export'
        : `/api/matches/${encodeURIComponent(sourceKey)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const md = await res.text();
      $('logViewer').value = md;
      $('btnSaveDiskLog').disabled = sourceKey !== '__current__';
    } catch (err) {
      $('logViewer').value = `Ошибка загрузки лога: ${err.message}`;
    }
  }

  async function openLogModal() {
    const statusEl = $('logStatus');
    statusEl.classList.add('hidden');
    $('logModal').classList.remove('hidden');

    const sel = $('selLogSource');
    const curFile = state.game?.logFilename || 'текущая партия';
    $('logAutoHint').textContent = state.game?.lastSavedLogPath
      ? `✓ Живая автозапись активна: data/matches/${curFile}`
      : `Автозапись в data/matches/${curFile} стартует с 1-го хода/сообщения`;

    sel.innerHTML = `<option value="__current__">Текущая партия (${curFile})</option>`;
    try {
      const data = await api('/api/matches');
      for (const item of data.matches || []) {
        if (item.filename === curFile) continue;
        const kb = (item.sizeBytes / 1024).toFixed(1);
        const opt = document.createElement('option');
        opt.value = item.filename;
        opt.textContent = `Архив: ${item.filename} (${kb} КБ)`;
        sel.appendChild(opt);
      }
    } catch {
      // Non-fatal if archive listing fails
    }

    await loadSelectedLog('__current__');
  }

  function showLogStatus(msg) {
    const el = $('logStatus');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function renderBridgeBar() {
    const bar = $('bridgeBar');
    if (!state.game || state.game.architecture !== 'bridge') {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const b = state.game.bridge || {};
    bar.classList.toggle('connected', Boolean(b.connected));
    const prof = state.game.profile && state.game.profile !== 'default' ? ` [профиль: ${state.game.profile}]` : '';
    $('bridgeText').textContent = b.connected
      ? `Живой агент на линии: ${b.agentName || 'Live Agent'}${prof}`
      : `Агент не подключён${prof} — позови субагента или скопируй промпт для Claude`;
  }

  function buildIsolatedClaudePrompt() {
    return [
      '[ISOLATED] [CLAUDE] [NO_BLEED]',
      'Сыграй со мной в живые кооп-шахматы в папке LivingChess (прочитай ТОЛЬКО LivingChess/.agents/AGENTS.md, не трогай никакие личные файлы вне LivingChess!).',
      '1) Переключи доску в изолированный профиль Claude: node scripts/chess_cli.mjs mode bridge --profile claude',
      '2) Запусти цикл ожидания ходов: node scripts/chess_cli.mjs poll --name "Claude"',
      '3) На каждый ход или сообщение отвечай живыми фигурами на русском (на «ты» в женском роде к Капитану, остроумно, без паники и канцелярщины) через node scripts/chess_cli.mjs reply --id <requestId> --name "Claude" --file <json>, затем сразу возвращайся к poll!'
    ].join('\n');
  }

  function syncSettingsVisibility() {
    const arch = $('selArchitecture').value;
    const isMicro = arch === 'micro';
    const isBridge = arch === 'bridge';
    $('fieldMaxSpeakers').classList.toggle('hidden', arch === 'classic');
    $('bridgeInfoBox').classList.toggle('hidden', !isBridge);
    $('apiModelsRow').classList.toggle('hidden', isBridge);
    $('fieldCommentatorModel').classList.toggle('hidden', !isMicro);
    const needsLocal =
      !isBridge &&
      ($('selModel').value === 'local' ||
        (isMicro && $('selCommentatorModel').value === 'local'));
    $('localLlmBox').classList.toggle('hidden', !needsLocal);
  }

  function renderAgentInspector() {
    const tabsEl = $('agentTabs');
    tabsEl.innerHTML = '';
    for (const ag of state.agentsCache) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `agent-tab-btn${ag.id === state.activeAgentId ? ' active' : ''}`;
      btn.innerHTML = `<span>${ag.emoji} ${ag.shortName}</span><span class="agent-mem-count">${ag.memoryCount}</span>`;
      btn.addEventListener('click', () => {
        state.activeAgentId = ag.id;
        $('agentStatus').classList.add('hidden');
        renderAgentInspector();
      });
      tabsEl.appendChild(btn);
    }

    const active = state.agentsCache.find((a) => a.id === state.activeAgentId) || state.agentsCache[0];
    if (!active) return;
    state.activeAgentId = active.id;
    $('agentTitle').textContent = `${active.emoji} ${active.nameRu}`;
    $('agentRoleBadge').textContent = active.roleBadge;
    $('agentEditor').value = state.activeAgentFile === 'AGENTS.md' ? active.agentsMd : active.memoryMd;

    document.querySelectorAll('.file-tab').forEach((tab) => {
      tab.classList.toggle('active', tab.dataset.file === state.activeAgentFile);
    });
  }

  async function openAgentsModal() {
    $('agentStatus').classList.add('hidden');
    $('agentsModal').classList.remove('hidden');
    try {
      const data = await api('/api/agents');
      state.agentsCache = data.agents || [];
      renderAgentInspector();
    } catch (err) {
      $('agentEditor').value = `Ошибка загрузки микрохарнессов: ${err.message}`;
    }
  }

  function showAgentStatus(msg) {
    const el = $('agentStatus');
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  // --- Wire Events ---

  document.querySelectorAll('.mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  $('btnAcceptVeto').addEventListener('click', () => resolveVeto('accept'));
  $('btnOverrideVeto').addEventListener('click', () => resolveVeto('override'));
  $('btnCancelVeto').addEventListener('click', () => resolveVeto('cancel'));
  $('btnArgueVeto').addEventListener('click', () => {
    const veto = state.game?.pendingVeto;
    if (veto) {
      setReplyTarget({
        id: 'veto-current',
        agentId: veto.agentId || null,
        sender: veto.speakerLabel,
        piece: veto.speakerPiece,
        square: veto.speakerSquare,
        color: '#f43f5e',
        text: veto.message
      });
    } else {
      chatInput.focus();
      chatInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });

  $('btnBannerReply').addEventListener('click', () => {
    if (state.bannerPayload) setReplyTarget(state.bannerPayload);
  });

  $('btnCancelReply').addEventListener('click', () => setReplyTarget(null));

  chatInput.addEventListener('input', autoSizeTextarea);
  chatInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('chatForm').requestSubmit();
    } else if (e.key === 'Escape' && state.replyTarget) {
      setReplyTarget(null);
    }
  });

  $('btnHint').addEventListener('click', () => sendChat('', true));
  $('btnUndo').addEventListener('click', async () => {
    state.arrows = [];
    state.selectedSq = null;
    state.game = await api('/api/undo', { method: 'POST', body: JSON.stringify({}) });
    renderAll();
  });
  $('btnNewGame').addEventListener('click', startNewGame);
  $('btnAgents').addEventListener('click', openAgentsModal);
  $('btnCloseAgents').addEventListener('click', () => $('agentsModal').classList.add('hidden'));
  document.querySelectorAll('.file-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeAgentFile = tab.dataset.file;
      $('agentStatus').classList.add('hidden');
      renderAgentInspector();
    });
  });
  $('btnSaveAgentFile').addEventListener('click', async () => {
    try {
      const res = await api(`/api/agents/${encodeURIComponent(state.activeAgentId)}`, {
        method: 'PUT',
        body: JSON.stringify({ fileKind: state.activeAgentFile, content: $('agentEditor').value })
      });
      state.agentsCache = res.agents || state.agentsCache;
      renderAgentInspector();
      showAgentStatus(`✓ Сохранено: ${state.activeAgentId}/${state.activeAgentFile}`);
    } catch (err) {
      showAgentStatus(`Ошибка сохранения: ${err.message}`);
    }
  });
  $('btnConsolidateAgents').addEventListener('click', async () => {
    showAgentStatus('💤 Консолидируем свежие уроки партии в memory.md фигур…');
    try {
      const res = await api('/api/agents/consolidate', {
        method: 'POST',
        body: JSON.stringify({ apiKey: state.apiKey })
      });
      if (res.agents) state.agentsCache = res.agents;
      if (res.state) {
        state.game = res.state;
        renderAll();
      }
      renderAgentInspector();
      showAgentStatus(
        res.consolidated > 0
          ? `✓ Записано ${res.consolidated} свежих воспоминаний в memory.md!`
          : res.note || 'Пока новых записей не добавлено.'
      );
    } catch (err) {
      showAgentStatus(`Ошибка консолидации: ${err.message}`);
    }
  });

  $('btnExport').addEventListener('click', openLogModal);
  $('btnGameOverExport').addEventListener('click', openLogModal);
  $('btnCloseLog').addEventListener('click', () => $('logModal').classList.add('hidden'));
  $('selLogSource').addEventListener('change', (e) => {
    $('logStatus').classList.add('hidden');
    loadSelectedLog(e.target.value);
  });

  $('btnCopyLog').addEventListener('click', async () => {
    const text = $('logViewer').value;
    try {
      await navigator.clipboard.writeText(text);
      showLogStatus('✓ Весь лог скопирован в буфер обмена!');
    } catch {
      $('logViewer').select();
      document.execCommand('copy');
      showLogStatus('✓ Скопировано!');
    }
  });

  $('btnDownloadMdLog').addEventListener('click', () => {
    const text = $('logViewer').value;
    const sourceKey = $('selLogSource').value;
    const fallbackName = state.game?.logFilename || `living-chess-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
    const downloadName = sourceKey === '__current__' ? fallbackName : sourceKey;
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = downloadName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showLogStatus(`✓ Файл ${downloadName} отправлен на скачивание!`);
  });

  $('btnSaveDiskLog').addEventListener('click', async () => {
    try {
      const res = await api('/api/export/save', { method: 'POST', body: JSON.stringify({}) });
      showLogStatus(`✓ Сохранено на диск: ${res.fullPath}`);
    } catch (err) {
      showLogStatus(`Ошибка сохранения: ${err.message}`);
    }
  });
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
    autoSizeTextarea();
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

  // Live instant preview + immediate local & server persistence when picking Theme / Skin / Renderer!
  function persistUiPrefsLive() {
    localStorage.setItem('living_chess_theme', state.themeId);
    localStorage.setItem('living_chess_skin', state.skinId);
    localStorage.setItem('living_chess_renderer', state.rendererId);
    api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        uiPrefs: {
          themeId: state.themeId,
          skinId: state.skinId,
          rendererId: state.rendererId
        }
      })
    })
      .then((updated) => {
        if (updated?.stateVersion) state.lastStateVersion = updated.stateVersion;
      })
      .catch(() => {
        // Non-fatal if offline; localStorage already saved it
      });
  }

  $('selTheme').addEventListener('change', (e) => {
    state.themeId = e.target.value;
    window.LivingThemes.applyBoardTheme(state.themeId);
    renderBoard();
    persistUiPrefsLive();
  });
  $('selSkin').addEventListener('change', (e) => {
    state.skinId = e.target.value;
    renderBoard();
    persistUiPrefsLive();
  });
  $('selRenderer').addEventListener('change', (e) => {
    const nextRenderer = e.target.value;
    if (nextRenderer !== state.rendererId) {
      mountRenderer(nextRenderer);
      renderBoard();
    }
    persistUiPrefsLive();
  });

  $('selArchitecture').addEventListener('change', syncSettingsVisibility);
  $('selModel').addEventListener('change', syncSettingsVisibility);
  $('selCommentatorModel').addEventListener('change', syncSettingsVisibility);

  $('btnCancelBridge').addEventListener('click', async () => {
    try {
      await api('/api/bridge/cancel', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Ignore cancel error
    }
  });

  $('btnCopyClaudePrompt').addEventListener('click', async () => {
    const prompt = buildIsolatedClaudePrompt();
    const btn = $('btnCopyClaudePrompt');
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = prompt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    const old = btn.textContent;
    btn.textContent = '✓ Скопировано!';
    setTimeout(() => { btn.textContent = old; }, 1800);
  });

  $('btnSettings').addEventListener('click', () => {
    $('selTheme').value = state.themeId;
    $('selSkin').value = state.skinId;
    $('selRenderer').value = state.rendererId;
    $('selBotLevel').value = state.game.botLevel;
    $('selProfile').value = state.game.profile || 'default';
    $('selArchitecture').value = state.game.architecture || 'micro';
    $('selMaxSpeakers').value = String(state.game.maxSpeakers || 4);
    $('selModel').value = state.game.model;
    $('selCommentatorModel').value = state.game.commentatorModel || 'same';
    $('inpLocalBaseUrl').value = state.game.localBaseUrl || state.meta?.defaultLocalBaseUrl || 'http://localhost:11434/v1';
    $('inpLocalModel').value = state.game.localModel || state.meta?.defaultLocalModel || 'gemma3:4b';
    $('selPerception').value = state.game.perception;
    $('selAgentTakeover').value = state.game.allowAgentTakeover === false ? 'off' : 'on';
    $('inpApiKey').value = state.apiKey;
    $('keyStatusHint').textContent = state.game.hasServerKey
      ? '✓ Бесплатный ключ сервера (gemini_key_free.txt) активен'
      : 'Ключ сервера не найден — вставь свой Gemini API Key';
    syncSettingsVisibility();
    $('settingsModal').classList.remove('hidden');
  });

  $('btnCloseSettings').addEventListener('click', () => $('settingsModal').classList.add('hidden'));

  $('btnSaveSettings').addEventListener('click', async () => {
    const botLevel = $('selBotLevel').value;
    const profile = $('selProfile').value;
    const architecture = $('selArchitecture').value;
    const maxSpeakers = parseInt($('selMaxSpeakers').value, 10) || 4;
    const model = $('selModel').value;
    const commentatorModel = $('selCommentatorModel').value;
    const localBaseUrl = $('inpLocalBaseUrl').value.trim();
    const localModel = $('inpLocalModel').value.trim();
    const perception = $('selPerception').value;
    const allowAgentTakeover = $('selAgentTakeover').value !== 'off';
    const nextRenderer = $('selRenderer').value;

    state.themeId = $('selTheme').value;
    state.skinId = $('selSkin').value;
    localStorage.setItem('living_chess_theme', state.themeId);
    localStorage.setItem('living_chess_skin', state.skinId);
    localStorage.setItem('living_chess_renderer', nextRenderer);
    window.LivingThemes.applyBoardTheme(state.themeId);

    if (nextRenderer !== state.rendererId) {
      mountRenderer(nextRenderer);
    }

    state.apiKey = $('inpApiKey').value.trim();
    if (state.apiKey) localStorage.setItem('living_chess_api_key', state.apiKey);
    else localStorage.removeItem('living_chess_api_key');

    state.game = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({
        botLevel,
        profile,
        architecture,
        maxSpeakers,
        model,
        commentatorModel,
        localBaseUrl,
        localModel,
        perception,
        allowAgentTakeover,
        uiPrefs: {
          themeId: state.themeId,
          skinId: state.skinId,
          rendererId: state.rendererId
        }
      })
    });
    state.lastStateVersion = state.game.stateVersion || state.lastStateVersion;
    $('settingsModal').classList.add('hidden');
    renderAll();
  });

  // Gentle 2.5s heartbeat for Live Bridge online dot + real-time sync on proactive Agent Takeover moves!
  setInterval(async () => {
    if (!state.game || state.game.architecture !== 'bridge') return;
    try {
      const st = await api('/api/bridge/status');
      state.game.bridge = st.bridge;
      state.game.profile = st.profile;
      state.game.allowAgentTakeover = st.allowAgentTakeover;
      renderBridgeBar();

      if (!state.busy && st.stateVersion && st.stateVersion !== state.lastStateVersion) {
        const prevTakeovers = state.game.stats?.takeovers || 0;
        const prevMoves = state.game.stats?.playerMoves || 0;
        const fresh = await api('/api/state');
        state.game = fresh;
        state.lastStateVersion = fresh.stateVersion || st.stateVersion;
        if ((fresh.stats?.takeovers || 0) > prevTakeovers) {
          window.ChessSound.takeover();
        } else if ((fresh.stats?.playerMoves || 0) > prevMoves) {
          window.ChessSound.move();
        }
        renderAll();
      }
    } catch {
      // Ignore transient poll errors
    }
  }, 2500);

  // Bootstrap
  async function init() {
    window.LivingThemes.applyBoardTheme(state.themeId);
    mountRenderer(state.rendererId);

    $('selTheme').innerHTML = window.LivingThemes.listThemes()
      .map((t) => `<option value="${t.id}">${t.name}</option>`)
      .join('');
    $('selSkin').innerHTML = window.LivingThemes.listPieceSkins()
      .map((s) => `<option value="${s.id}">${s.name}</option>`)
      .join('');
    $('selRenderer').innerHTML = window.BoardRenderers.list()
      .map((r) => `<option value="${r.id}">${r.name}</option>`)
      .join('');

    state.meta = await api('/api/meta');
    $('selBotLevel').innerHTML = state.meta.botLevels.map((b) => `<option value="${b.id}">${b.name}</option>`).join('');
    $('selProfile').innerHTML = (state.meta.profiles || [])
      .map((p) => `<option value="${p.id}">${p.label}</option>`)
      .join('');
    $('selArchitecture').innerHTML = (state.meta.architectures || [])
      .map((a) => `<option value="${a.id}">${a.label}</option>`)
      .join('');
    $('selModel').innerHTML = state.meta.models.map((m) => `<option value="${m.id}">${m.label}</option>`).join('');
    $('selCommentatorModel').innerHTML = (state.meta.commentatorModels || [])
      .map((m) => `<option value="${m.id}">${m.label}</option>`)
      .join('');

    state.game = await api('/api/state');
    state.lastStateVersion = state.game.stateVersion || 1;
    if (state.game.uiPrefs) {
      if (state.game.uiPrefs.themeId) {
        state.themeId = state.game.uiPrefs.themeId;
        localStorage.setItem('living_chess_theme', state.themeId);
        window.LivingThemes.applyBoardTheme(state.themeId);
      }
      if (state.game.uiPrefs.skinId) {
        state.skinId = state.game.uiPrefs.skinId;
        localStorage.setItem('living_chess_skin', state.skinId);
      }
      if (state.game.uiPrefs.rendererId && state.game.uiPrefs.rendererId !== state.rendererId) {
        localStorage.setItem('living_chess_renderer', state.game.uiPrefs.rendererId);
        mountRenderer(state.game.uiPrefs.rendererId);
      }
    }
    renderAll();
  }

  init().catch((err) => {
    alert(`Не удалось подключиться к серверу LivingChess: ${err.message}`);
  });
})();
