/**
 * LivingChess — 3D Renderer Drop-in Blueprint (Three.js + AI-generated GLB/GLTF meshes)
 *
 * HOW TO PLUG IN 3D LATER (ZERO changes to app.js, engine/, or server/):
 * 1. Generate 6 piece meshes via Meshy / Tripo3D / Hunyuan3D / Trellis:
 *    public/skins/3d/default/{k,q,r,b,n,p}.glb
 * 2. Load Three.js + GLTFLoader + OrbitControls.
 * 3. Implement the same `mount() / render(snapshot) / destroy()` methods below:
 *    - Map squares a1..h8 -> world coords (x = file - 3.5, z = 3.5 - rank).
 *    - Raycast pointer clicks -> call `callbacks.onSquareClick(sq)`!
 *    - Animate veto shakes by oscillating mesh.position.x + red emissive pulse!
 *    - Swap `ready: true` and select 'three-3d' in Settings!
 */

(function () {
  window.BoardRenderers.register({
    id: 'three-3d',
    name: '3D Сцена (Three.js / GLB меши — слот готов)',
    kind: '3d',
    ready: false,
    create(containerEl) {
      return {
        mount() {
          containerEl.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:center;height:100%;padding:24px;text-align:center;color:#a69c8e;font-size:13px;">
              <div>
                <div style="font-size:28px;margin-bottom:8px;">🧊</div>
                <strong>3D-слот готов к подключению</strong><br/>
                Подкинь Three.js + .glb меши фигур в <code>public/skins/3d/</code> и реализуй <code>board3d.js</code> по контракту <code>render(snapshot)</code>.
              </div>
            </div>`;
        },
        render() {},
        destroy() { containerEl.innerHTML = ''; }
      };
    }
  });
})();
