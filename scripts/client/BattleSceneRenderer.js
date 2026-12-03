import { CellState, Orientation } from '../game/enums.js';
import { ShipModelLoader } from './ShipModelLoader.js';

const CELL_COLORS = {
  [CellState.EMPTY]: 0x264666,
  [CellState.SHIP]: 0x3b7a9e,
  [CellState.MISS]: 0x89a8b8,
  [CellState.HIT]: 0xff7043,
  [CellState.SUNK]: 0xd32f2f,
  [CellState.BLOCKED]: 0x384b5c,
};

export class BattleSceneRenderer {
  constructor(THREE = null, GLTFLoader = null) {
    this.THREE = THREE;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.sceneRoot = null;
    this.modelLoader = new ShipModelLoader(THREE, GLTFLoader);
    this._enemyGridGroup = null;
    this._ownGridGroup = null;
    this._enemyCells = [];
    this._ownCells = [];
    this._shipsGroup = null;
    this._rafId = null;
    this._cellSize = 0.22;
  }

  init(container) {
    const THREE = this.THREE;
    if (!THREE || !container) return;

    this.scene = new THREE.Scene();
    const w = container.clientWidth || 640;
    const h = container.clientHeight || 400;

    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 100);
    this.camera.position.set(0, 3.2, 3.6);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);

    const ambient = new THREE.AmbientLight(0xffffff, 0.85);
    const dir = new THREE.DirectionalLight(0xdafff4, 0.9);
    dir.position.set(3, 6, 4);
    this.scene.add(ambient, dir);

    this.sceneRoot = new THREE.Group();
    this.scene.add(this.sceneRoot);

    this._ownGridGroup = this._createBoardGroup(-1.3, 'own');
    this._enemyGridGroup = this._createBoardGroup(1.3, 'enemy');
    this._shipsGroup = new THREE.Group();
    this._ownGridGroup.add(this._shipsGroup);

    this.sceneRoot.add(this._ownGridGroup, this._enemyGridGroup);
    this.modelLoader.preloadModels();

    const animate = () => {
      this._rafId = requestAnimationFrame(animate);
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    animate();
  }

  _createBoardGroup(offsetX, kind) {
    const THREE = this.THREE;
    const group = new THREE.Group();
    group.position.set(offsetX, 0, 0);

    const step = this._cellSize + 0.02;
    const half = (9 * step) / 2;
    const geom = new THREE.BoxGeometry(this._cellSize, 0.05, this._cellSize);
    const list = kind === 'own' ? this._ownCells : this._enemyCells;
    list.length = 0;

    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 10; x += 1) {
        const mat = new THREE.MeshStandardMaterial({
          color: CELL_COLORS[CellState.EMPTY],
          transparent: true,
          opacity: 0.85,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.position.set(x * step - half, 0, y * step - half);
        mesh.userData = { x, y, kind };
        group.add(mesh);
        list.push(mesh);
      }
    }
    return group;
  }

  getEnemyGridMeshes() {
    return this._enemyCells;
  }

  getSceneRoot() {
    return this.sceneRoot;
  }

  renderState(view) {
    if (!this.THREE || !view) return;

    this._applyGridColors(this._ownCells, view.ownBoardGrid);
    this._applyGridColors(this._enemyCells, view.trackingGrid);

    if (this._shipsGroup) {
      while (this._shipsGroup.children.length > 0) {
        this._shipsGroup.remove(this._shipsGroup.children[0]);
      }
      const step = this._cellSize + 0.02;
      const half = (9 * step) / 2;

      for (const ship of view.ownShips || []) {
        const mesh = this.modelLoader.createShipMesh(ship, this._cellSize);
        if (!mesh) continue;
        const cx = ship.orientation === Orientation.HORIZONTAL
          ? ship.origin.x + (ship.size - 1) / 2
          : ship.origin.x;
        const cy = ship.orientation === Orientation.VERTICAL
          ? ship.origin.y + (ship.size - 1) / 2
          : ship.origin.y;
        mesh.position.set(cx * step - half, 0.1, cy * step - half);
        this._shipsGroup.add(mesh);
      }
    }
  }

  _applyGridColors(meshes, grid) {
    if (!Array.isArray(grid) || grid.length === 0) return;
    for (const mesh of meshes) {
      const { x, y } = mesh.userData;
      const state = grid[y]?.[x] || CellState.EMPTY;
      mesh.material.color.setHex(CELL_COLORS[state] ?? CELL_COLORS[CellState.EMPTY]);
    }
  }

  playShotEffect(result) {
    if (!this.THREE || !result || !result.coord) return;
    const target = this._enemyCells.find(
      (m) => m.userData.x === result.coord.x && m.userData.y === result.coord.y,
    );
    if (!target) return;
    target.position.y = 0.12;
    setTimeout(() => { target.position.y = 0; }, 220);
  }

  resize(w, h) {
    if (!this.renderer || !this.camera || !w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  dispose() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
    if (this.renderer) this.renderer.dispose();
  }
}
