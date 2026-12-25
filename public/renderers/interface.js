/**
 * LivingChess — Pluggable BoardRenderer Contract & Registry
 *
 * Game logic (`app.js`, `server/`, `engine/`) NEVER touches DOM squares, SVG pieces,
 * or WebGL/Three.js scenes directly. It only pushes an immutable ViewSnapshot to the
 * active renderer and listens to two pure user intents:
 *   - callbacks.onSquareClick(square)
 *   - callbacks.onMoveAttempt(fromSquare, toSquare)
 *
 * ViewSnapshot shape passed to `renderer.render(snapshot)`:
 * {
 *   fen: string,
 *   grid: { [square]: { color: 'w'|'b', type: 'k'|'q'|'r'|'b'|'n'|'p' } },
 *   selectedSq: string | null,
 *   legalTargets: Array<{ to, san, promotion, captured }>,
 *   lastWhiteMove: { from, to, san } | null,
 *   lastBlackMove: { from, to, san } | null,
 *   checkKingSq: string | null,
 *   vetoSq: string | null,
 *   arrows: Array<{ from, to, color, dashed }>,
 *   busy: boolean,
 *   gameOver: boolean,
 *   skin: PieceSkinObject,
 *   theme: BoardThemeObject
 * }
 *
 * To add a 3D Three.js / WebGL renderer with AI-generated .glb/.gltf meshes:
 * Implement `{ id, name, kind: '3d', create(containerEl, callbacks) }` returning
 * `{ mount(), render(snapshot), playVetoEffect(square), destroy() }`
 * and call `window.BoardRenderers.register(...)`. Zero edits to `app.js` required!
 */

window.BoardRenderers = (function () {
  const renderers = {};

  function register(descriptor) {
    if (!descriptor || !descriptor.id || typeof descriptor.create !== 'function') {
      throw new Error('Invalid BoardRenderer descriptor');
    }
    renderers[descriptor.id] = descriptor;
  }

  function get(id) {
    return renderers[id] || renderers['dom-2d'] || Object.values(renderers)[0];
  }

  function list() {
    return Object.values(renderers).map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind || '2d',
      ready: r.ready !== false
    }));
  }

  return { register, get, list };
})();
