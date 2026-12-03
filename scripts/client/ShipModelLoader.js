import { Orientation } from '../game/enums.js';

const MODEL_PATHS = {
  1: './Models/LP_Models/ship_1cell.glb',
  2: './Models/LP_Models/ship_2cell.glb',
  3: './Models/LP_Models/ship_3cell.glb',
  4: './Models/LP_Models/ship_4cell.glb',
};

export class ShipModelLoader {
  constructor(THREE = null, GLTFLoader = null) {
    this.THREE = THREE;
    this.gltfLoader = GLTFLoader ? new GLTFLoader() : null;
    this.modelCache = new Map();
  }

  async preloadModels() {
    if (!this.gltfLoader) return;
    const entries = Object.entries(MODEL_PATHS);
    await Promise.all(
      entries.map(([size, url]) =>
        new Promise((resolve) => {
          this.gltfLoader.load(
            url,
            (gltf) => {
              this.modelCache.set(Number(size), gltf.scene);
              resolve();
            },
            undefined,
            () => resolve(), // при отсутствии .glb используем процедурную модель
          );
        }),
      ),
    );
  }

  createShipMesh(ship, cellSize = 0.22) {
    const THREE = this.THREE;
    if (!THREE) return null;

    const cached = this.modelCache.get(ship.size);
    let mesh;

    if (cached) {
      mesh = cached.clone(true);
      const box = new THREE.Box3().setFromObject(mesh);
      const dims = new THREE.Vector3();
      box.getSize(dims);
      const targetLen = ship.size * cellSize * 0.9;
      const maxDim = Math.max(dims.x, dims.z, 0.001);
      mesh.scale.setScalar(targetLen / maxDim);
    } else {
      const geom = new THREE.BoxGeometry(ship.size * cellSize * 0.85, cellSize * 0.42, cellSize * 0.65);
      const mat = new THREE.MeshStandardMaterial({ color: 0x65ddd6, metalness: 0.25, roughness: 0.45 });
      mesh = new THREE.Mesh(geom, mat);
    }

    if (ship.orientation === Orientation.VERTICAL) {
      mesh.rotation.y = Math.PI / 2;
    }
    return mesh;
  }
}
