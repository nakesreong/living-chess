/**
 * Built-in 2D Piece Skin Packs (registered into LivingThemes.PIECE_SKINS).
 *
 * Want to drop custom AI-generated 2D sprites (PNG/WebP)?
 * Register a skin with `type: 'image', baseUrl: '/skins/my-pack/', ext: 'png'`
 * naming files wk.png, wq.png, wr.png, wb.png, wn.png, wp.png, bk.png...
 *
 * Want to drop AI-generated 3D meshes (GLB/GLTF)?
 * Register a skin with `type: 'mesh3d', baseUrl: '/skins/my-3d/'` for BoardRenderer3D!
 */
(function () {
  const STAUNTON_SHAPES = {
    k: (f, s, a) => `
      <g fill="none" stroke="${s}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22.5 11.63V6M20 8h5" stroke="${s}" stroke-width="1.8"/>
        <path d="M22.5 25s4.5-7.5 3-10.5c0 0-1-2.5-3-2.5s-3 2.5-3 2.5c-1.5 3 3 10.5 3 10.5" fill="${f}"/>
        <path d="M11.5 37c5.5 3.5 15.5 3.5 21 0v-7s9-4.5 6-10.5c-4-6.5-13.5-3.5-16 4V27v-3.5c-3.5-7.5-13-10.5-16-4-3 6 5 10 5 10V37z" fill="${f}"/>
        <path d="M11.5 30c5.5-3 15.5-3 21 0M11.5 33.5c5.5-3 15.5-3 21 0M11.5 37c5.5-3 15.5-3 21 0" stroke="${a}" stroke-width="1.2"/>
      </g>`,
    q: (f, s, a) => `
      <g fill="${f}" stroke="${s}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="6" cy="12" r="2.5"/><circle cx="14" cy="9" r="2.5"/><circle cx="22.5" cy="8" r="2.5"/><circle cx="31" cy="9" r="2.5"/><circle cx="39" cy="12" r="2.5"/>
        <path d="M9 26c8.5-1.5 21-1.5 27 0l2.5-12.5L31 25l-.3-14.1-5.2 13.6-3-14.5-3 14.5-5.2-13.6L14 25 6.5 13.5 9 26z"/>
        <path d="M9 26c0 2 1.5 2 2.5 4 1 1.5 1 1 .5 3.5-1.5 1-1.5 2.5-1.5 2.5-1.5 1.5.5 2.5.5 2.5 6.5 1 16.5 1 23 0 0 0 1.5-1 0-2.5 0 0 .5-1.5-1-2.5-.5-2.5-.5-2 .5-3.5 1-2 2.5-2 2.5-4-8.5-1.5-18.5-1.5-27 0z"/>
        <path d="M11.5 30c3.5-1 18.5-1 22 0M12 33.5c6-1 15-1 21 0" fill="none" stroke="${a}" stroke-width="1.2"/>
      </g>`,
    r: (f, s, a) => `
      <g fill="${f}" stroke="${s}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 39h27v-3H9v3zM12 36v-4h21v4H12zM11 14V9h4v2h5V9h5v2h5V9h4v5"/>
        <path d="M34 14l-3 3H14l-3-3"/>
        <path d="M31 17v12.5H14V17"/>
        <path d="M31 29.5l1.5 2.5h-20l1.5-2.5"/>
        <path d="M11 14h23M14 17h17M14 29.5h17" fill="none" stroke="${a}" stroke-width="1.2"/>
      </g>`,
    b: (f, s, a) => `
      <g fill="none" stroke="${s}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <g fill="${f}">
          <path d="M9 36c3.39-.97 10.11.43 13.5-2 3.39 2.43 10.11 1.03 13.5 2 0 0 1.65.54 3 2-.68.97-1.65.99-3 .5-3.39-.97-10.11.46-13.5-1-3.39 1.46-10.11.03-13.5 1-1.35.49-2.32.47-3-.5 1.35-1.46 3-2 3-2z"/>
          <path d="M15 32c2.5 2.5 12.5 2.5 15 0 .5-1.5 0-2 0-2 0-2.5-2.5-4-2.5-4 5.5-1.5 6-11.5-5-15.5-11 4-10.5 14-5 15.5 0 0-2.5 1.5-2.5 4 0 0-.5.5 0 2z"/>
          <circle cx="22.5" cy="8" r="2.5"/>
        </g>
        <path d="M17.5 26h10M15 30h15m-7.5-14.5v5M20 18h5" stroke="${a}" stroke-width="1.3"/>
      </g>`,
    n: (f, s, a) => `
      <g fill="none" stroke="${s}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
        <path d="M22 10c10.5 1 16.5 8 16 29H15c0-9 10-6.5 8-21" fill="${f}"/>
        <path d="M24 18c.38 2.91-5.55 7.37-8 9-3 2-2.82 4.34-5 4-1.042-.94 1.41-3.04 0-3-1 0 .19 1.23-1 2-1 0-4.003 1-4-4 0-2 6-12 6-12s1.89-1.9 2-3.5c-.73-.994-.5-2-.5-3 1-1 3 2.5 3 2.5h2s.78-1.992 2.5-3c1 0 1 3 1 3" fill="${f}"/>
        <circle cx="9.5" cy="25.5" r=".7" fill="${a}" stroke="${a}"/>
        <circle cx="15" cy="15.5" r="1" fill="${a}" stroke="${a}"/>
      </g>`,
    p: (f, s) => `
      <path d="M22.5 9c-2.21 0-4 1.79-4 4 0 .89.29 1.71.78 2.38C17.33 16.5 16 18.59 16 21c0 2.03.94 3.84 2.41 5.03-3 1.06-7.41 5.55-7.41 13.47h23c0-7.92-4.41-12.41-7.41-13.47 1.47-1.19 2.41-3 2.41-5.03 0-2.41-1.33-4.5-3.28-5.62.49-.67.78-1.49.78-2.38 0-2.21-1.79-4-4-4z"
        fill="${f}" stroke="${s}" stroke-width="1.5" stroke-linecap="round"/>`
  };

  function makeStauntonPack(id, name, palette) {
    const cache = {};
    for (const color of ['w', 'b']) {
      const p = palette[color];
      for (const type of ['k', 'q', 'r', 'b', 'n', 'p']) {
        cache[`${color}${type}`] = `<svg viewBox="0 0 45 45" class="piece-svg piece-${color}" aria-hidden="true">${STAUNTON_SHAPES[type](p.fill, p.stroke, p.accent)}</svg>`;
      }
    }
    return {
      id,
      name,
      type: 'svg',
      rendererKind: '2d',
      renderPiece(color, type) {
        return cache[`${color}${type}`] || '';
      }
    };
  }

  // 1. Classic Ivory & Obsidian Staunton
  const classic = makeStauntonPack('staunton_classic', 'Классика (Слоновая кость)', {
    w: { fill: '#fffaf0', stroke: '#241c15', accent: '#241c15' },
    b: { fill: '#1b1918', stroke: '#090807', accent: '#d6c4a8' }
  });

  // 2. Royal Brass & Blued Steel
  const brass = makeStauntonPack('staunton_brass', 'Латунь и Воронёная Сталь', {
    w: { fill: '#f6d88b', stroke: '#4a310a', accent: '#6b4710' },
    b: { fill: '#1f2937', stroke: '#0b0f17', accent: '#f59e0b' }
  });

  // 3. Cyber Neon Tokens (distinctive geometric contrast for dark theme / mobile)
  const GLYPHS = { k: '♔', q: '♕', r: '♖', b: '♗', n: '♘', p: '♙' };
  const cyber = {
    id: 'cyber_tokens',
    name: 'Кибер-Жетоны (Высокий контраст)',
    type: 'svg',
    rendererKind: '2d',
    renderPiece(color, type) {
      const isW = color === 'w';
      const bg = isW ? '#1e293b' : '#090b10';
      const ring = isW ? '#38bdf8' : '#f43f5e';
      const fg = isW ? '#f8fafc' : '#fda4af';
      return `<svg viewBox="0 0 45 45" class="piece-svg piece-${color}" aria-hidden="true">
        <circle cx="22.5" cy="22.5" r="18.5" fill="${bg}" stroke="${ring}" stroke-width="2.4"/>
        <circle cx="22.5" cy="22.5" r="14.5" fill="none" stroke="${ring}" stroke-opacity="0.32" stroke-width="1"/>
        <text x="22.5" y="29.5" text-anchor="middle" font-size="22" fill="${fg}" font-family="Segoe UI Symbol, sans-serif">${GLYPHS[type] || '?'}</text>
      </svg>`;
    }
  };

  if (window.LivingThemes) {
    window.LivingThemes.registerPieceSkin(classic);
    window.LivingThemes.registerPieceSkin(brass);
    window.LivingThemes.registerPieceSkin(cyber);
  }
})();
