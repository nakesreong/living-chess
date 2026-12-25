/**
 * LivingChess — Default 2D DOM + SVG Board Renderer (`dom-2d`)
 *
 * Supports:
 * - SVG piece skin packs (`skin.type === 'svg'`)
 * - Custom PNG/WebP sprite packs (`skin.type === 'image'`)
 * - Tap-to-move (mobile friendly) + Desktop drag-and-drop
 * - Live SVG tactical & threat arrow overlays
 * - Veto shake effect on the refusing piece square
 */

(function () {
  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const RANKS = ['8', '7', '6', '5', '4', '3', '2', '1'];

  function renderPieceMarkup(skin, color, type) {
    if (!skin) return '';
    if (skin.type === 'image') {
      const ext = skin.ext || 'png';
      const src = `${skin.baseUrl.replace(/\/$/, '')}/${color}${type}.${ext}`;
      return `<img class="piece-img piece-${color}" src="${src}" alt="${color}${type}" draggable="false" />`;
    }
    if (typeof skin.renderPiece === 'function') {
      return skin.renderPiece(color, type);
    }
    return '';
  }

  function create2DRenderer(containerEl, callbacks) {
    let boardEl = null;
    let arrowSvg = null;
    let lastSnapshot = null;

    function mount() {
      containerEl.innerHTML = '';
      boardEl = document.createElement('div');
      boardEl.className = 'chess-board';
      boardEl.setAttribute('aria-label', 'Шахматная доска 2D');

      arrowSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      arrowSvg.setAttribute('class', 'arrow-layer');
      arrowSvg.setAttribute('viewBox', '0 0 800 800');
      arrowSvg.setAttribute('preserveAspectRatio', 'none');

      containerEl.appendChild(boardEl);
      containerEl.appendChild(arrowSvg);
    }

    function renderArrows(arrows) {
      if (!arrowSvg) return;
      if (!arrows || arrows.length === 0) {
        arrowSvg.innerHTML = '';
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
        const marker =
          a.color === '#f43f5e' ? 'url(#ah-red)' :
          a.color === '#eab308' ? 'url(#ah-gold)' : 'url(#ah-green)';
        const dash = a.dashed ? 'stroke-dasharray="16 10"' : '';
        return `<line x1="${fx}" y1="${fy}" x2="${ex}" y2="${ey}" stroke="${a.color}" stroke-width="14" stroke-linecap="round" stroke-opacity="0.82" ${dash} marker-end="${marker}" />`;
      });

      arrowSvg.innerHTML = defs + lines.join('');
    }

    function render(snapshot) {
      lastSnapshot = snapshot;
      if (!boardEl || !snapshot) return;

      const {
        grid,
        selectedSq,
        legalTargets,
        lastWhiteMove,
        lastBlackMove,
        checkKingSq,
        vetoSq,
        arrows,
        busy,
        gameOver,
        skin
      } = snapshot;

      const legalMap = new Map();
      for (const m of legalTargets || []) legalMap.set(m.to, m);

      boardEl.innerHTML = '';
      for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
          const sq = FILES[c] + RANKS[r];
          const isLight = (r + c) % 2 === 0;
          const cell = document.createElement('div');
          cell.className = `square ${isLight ? 'light' : 'dark'}`;
          cell.dataset.sq = sq;

          if (sq === selectedSq) cell.classList.add('selected');
          if (lastWhiteMove && (sq === lastWhiteMove.from || sq === lastWhiteMove.to)) cell.classList.add('last-white');
          if (lastBlackMove && (sq === lastBlackMove.from || sq === lastBlackMove.to)) cell.classList.add('last-black');
          if (sq === checkKingSq) cell.classList.add('in-check');
          if (sq === vetoSq) cell.classList.add('veto-sq');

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
            wrap.innerHTML = renderPieceMarkup(skin, piece.color, piece.type);
            if (piece.color === 'w' && !busy && !gameOver) {
              wrap.draggable = true;
              wrap.addEventListener('dragstart', (e) => {
                e.dataTransfer.setData('text/plain', sq);
                callbacks.onSquareSelect?.(sq, true);
              });
            }
            cell.appendChild(wrap);
          }

          if (legalMap.has(sq)) {
            const marker = document.createElement('div');
            marker.className = piece ? 'legal-ring' : 'legal-dot';
            cell.appendChild(marker);
          }

          cell.addEventListener('click', () => callbacks.onSquareClick?.(sq));
          cell.addEventListener('dragover', (e) => {
            if (legalMap.has(sq)) e.preventDefault();
          });
          cell.addEventListener('drop', (e) => {
            e.preventDefault();
            const fromSq = e.dataTransfer.getData('text/plain') || lastSnapshot?.selectedSq;
            if (fromSq && fromSq !== sq) {
              callbacks.onMoveAttempt?.(fromSq, sq);
            }
          });

          boardEl.appendChild(cell);
        }
      }

      renderArrows(arrows);
    }

    function destroy() {
      containerEl.innerHTML = '';
      boardEl = null;
      arrowSvg = null;
    }

    return { mount, render, destroy };
  }

  window.BoardRenderers.register({
    id: 'dom-2d',
    name: '2D Доска (SVG / Спрайты)',
    kind: '2d',
    ready: true,
    create: create2DRenderer
  });
})();
