/**
 * LivingChess — Pluggable Visual Themes & Piece Skin Registry
 *
 * Completely decoupled from game logic and server state.
 * Adding a new 2D SVG skin, PNG/WebP sprite folder, or future 3D GLB/GLTF mesh pack
 * only requires registering an entry here — zero changes to app.js or chess logic.
 */

window.LivingThemes = (function () {
  const BOARD_THEMES = {
    walnut: {
      id: 'walnut',
      name: 'Орех и Латунь (Noir)',
      vars: {
        '--bg': '#11100f',
        '--surface': '#1b1917',
        '--surface-2': '#24211e',
        '--border': '#332e29',
        '--text': '#f3ede4',
        '--muted': '#a69c8e',
        '--gold': '#eab308',
        '--sq-light': '#e7d7bd',
        '--sq-dark': '#9c724d',
        '--coord-light': '#7c5838',
        '--coord-dark': '#ebd9be',
        '--frame-bg': 'linear-gradient(145deg, #2b241d, #191512)',
        '--frame-border': '#3c332a'
      }
    },
    obsidian: {
      id: 'obsidian',
      name: 'Обсидиан и Кибер-Сланцы',
      vars: {
        '--bg': '#0b0e14',
        '--surface': '#131823',
        '--surface-2': '#1b2231',
        '--border': '#29344a',
        '--text': '#e8eef8',
        '--muted': '#8a99b5',
        '--gold': '#38bdf8',
        '--sq-light': '#c8d3e3',
        '--sq-dark': '#495a74',
        '--coord-light': '#3b4a62',
        '--coord-dark': '#d8e2f0',
        '--frame-bg': 'linear-gradient(145deg, #1b2434, #0f141e)',
        '--frame-border': '#31405a'
      }
    },
    emerald: {
      id: 'emerald',
      name: 'Турнирный Изумруд',
      vars: {
        '--bg': '#0d1310',
        '--surface': '#141e19',
        '--surface-2': '#1c2923',
        '--border': '#2b3f35',
        '--text': '#edf5f0',
        '--muted': '#90ab9d',
        '--gold': '#f59e0b',
        '--sq-light': '#eeeed2',
        '--sq-dark': '#6d9455',
        '--coord-light': '#557840',
        '--coord-dark': '#f1f2da',
        '--frame-bg': 'linear-gradient(145deg, #203127, #111b15)',
        '--frame-border': '#324c3e'
      }
    },
    velvet: {
      id: 'velvet',
      name: 'Алый Бархат и Кость',
      vars: {
        '--bg': '#140c0f',
        '--surface': '#1f1318',
        '--surface-2': '#2a1a21',
        '--border': '#422833',
        '--text': '#f7ecee',
        '--muted': '#b5949f',
        '--gold': '#f4c95d',
        '--sq-light': '#f0dfd4',
        '--sq-dark': '#854251',
        '--coord-light': '#6e3140',
        '--coord-dark': '#f5e6dc',
        '--frame-bg': 'linear-gradient(145deg, #351b24, #1a0d12)',
        '--frame-border': '#522c39'
      }
    }
  };

  /**
   * Piece Skin Registry:
   * - type: 'svg' -> calls renderPiece(color, pieceType) returning SVG markup
   * - type: 'image' -> uses baseUrl + `${color}${pieceType}.${ext}` (drop custom PNG/WebP sprites!)
   * - type: 'mesh3d' -> future Three.js GLB/GLTF pack manifest: { baseUrl, files: { k, q, r, b, n, p } }
   */
  const PIECE_SKINS = {};

  function registerPieceSkin(skin) {
    PIECE_SKINS[skin.id] = skin;
  }

  function applyBoardTheme(themeId) {
    const theme = BOARD_THEMES[themeId] || BOARD_THEMES.walnut;
    const root = document.documentElement;
    for (const [k, v] of Object.entries(theme.vars)) {
      root.style.setProperty(k, v);
    }
    return theme;
  }

  return {
    BOARD_THEMES,
    PIECE_SKINS,
    registerPieceSkin,
    applyBoardTheme,
    listThemes: () => Object.values(BOARD_THEMES),
    listPieceSkins: () => Object.values(PIECE_SKINS),
    getPieceSkin: (id) => PIECE_SKINS[id] || PIECE_SKINS.staunton_classic || Object.values(PIECE_SKINS)[0]
  };
})();
