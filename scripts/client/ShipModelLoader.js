import { Orientation } from '../game/enums.js';

const MODEL_PATHS = {
  1: './Models/LP_Models/ship_1cell.glb',
  2: './Models/LP_Models/ship_2cell.glb',
  3: './Models/LP_Models/ship_3cell.glb',
};

const WATER_MODEL_PATH = './Models/LP_Models/water_surface.glb';

export const PLAYER_TINT_COLORS = {
  own: 0x65ddd6,
  enemy: 0xff7043,
};

// Цвет из палитры UI (--color-bg #2E1846 / .card #36395f / --color-surface #41637F) для серой базы корпуса
export const UI_SHIP_BASE_TINT = 0x463b78;

export class ShipModelLoader {
  constructor(THREE = null, GLTFLoader = null) {
    this.THREE = THREE;
    this.gltfLoader = GLTFLoader ? new GLTFLoader() : null;
    this.modelCache = new Map();
    this.waterTemplate = null;
    this._metricsCache = new Map();
    this._preloadPromise = null;
  }

  getWaterTemplate() {
    return this.waterTemplate;
  }

  preloadModels() {
    if (!this.gltfLoader) return Promise.resolve();
    if (this._preloadPromise) return this._preloadPromise;

    const entries = Object.entries(MODEL_PATHS);
    const shipTasks = entries.map(([size, url]) =>
      new Promise((resolve) => {
        this.gltfLoader.load(
          url,
          (gltf) => {
            const numSize = Number(size);
            this.modelCache.set(numSize, gltf.scene);
            if (this.THREE) {
              const box = new this.THREE.Box3().setFromObject(gltf.scene);
              const dims = new this.THREE.Vector3();
              const center = new this.THREE.Vector3();
              box.getSize(dims);
              box.getCenter(center);
              this._metricsCache.set(gltf.scene, { dims, center, minY: box.min.y });
            }
            resolve();
          },
          undefined,
          (err) => {
            if (size !== '4') {
              console.warn(`Не удалось загрузить 3D-модель ${url}:`, err);
            }
            resolve();
          },
        );
      }),
    );

    const waterTask = new Promise((resolve) => {
      this.gltfLoader.load(
        WATER_MODEL_PATH,
        (gltf) => {
          this.waterTemplate = gltf.scene;
          resolve();
        },
        undefined,
        (err) => {
          console.warn(`Не удалось загрузить шейдер воды ${WATER_MODEL_PATH}:`, err);
          resolve();
        },
      );
    });

    this._preloadPromise = Promise.all([...shipTasks, waterTask]);
    return this._preloadPromise;
  }

  _getTemplate(size) {
    if (this.modelCache.has(size)) return this.modelCache.get(size);
    // Если нет отдельной модели для 4-палубного корабля, используем 3-палубный с масштабированием
    if (size === 4 && this.modelCache.has(3)) return this.modelCache.get(3);
    for (let s = size; s >= 1; s -= 1) {
      if (this.modelCache.has(s)) return this.modelCache.get(s);
    }
    return null;
  }

  createShipMesh(ship, cellSize = 0.22, { sunk = false, isEnemy = false, tintColor = null } = {}) {
    const THREE = this.THREE;
    if (!THREE) return null;

    const wrapper = new THREE.Group();
    const cached = this._getTemplate(ship.size);
    const step = cellSize + 0.02;
    const targetLen = (ship.size * step - 0.02) * 0.92;
    const tintHex = tintColor ?? (isEnemy ? PLAYER_TINT_COLORS.enemy : PLAYER_TINT_COLORS.own);
    const tint = new THREE.Color(tintHex);

    if (cached) {
      const model = cached.clone(true);
      model.traverse((node) => {
        if (!node.isMesh) return;
        node.castShadow = true;
        node.receiveShadow = true;
        if (node.material) {
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          const clonedMats = mats.map((m) => {
            const c = m.clone();
            this._applyCamoTintMaterial(c, { tint, tintHex, sunk });
            return c;
          });
          node.material = Array.isArray(node.material) ? clonedMats : clonedMats[0];
        }
      });

      let metrics = this._metricsCache.get(cached);
      if (!metrics) {
        const box = new THREE.Box3().setFromObject(model);
        const dims = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(dims);
        box.getCenter(center);
        metrics = { dims, center, minY: box.min.y };
        this._metricsCache.set(cached, metrics);
      }
      const { dims, center, minY } = metrics;

      // Модели вытянуты вдоль Z (dims.z > dims.x) или вдоль X (dims.x > dims.z).
      // Нормализуем так, чтобы внутри wrapper корабль всегда смотрел вдоль оси +X (HORIZONTAL).
      const alongZ = dims.z >= dims.x;
      const lengthAxisDim = alongZ ? dims.z : dims.x;
      const widthAxisDim = alongZ ? dims.x : dims.z;

      const scaleLen = targetLen / Math.max(lengthAxisDim, 0.001);
      const maxWidth = cellSize * 0.88;
      const scaleWidth = widthAxisDim * scaleLen > maxWidth
        ? maxWidth / Math.max(widthAxisDim, 0.001)
        : scaleLen;
      const scaleY = Math.min(scaleLen, scaleWidth * 1.15);

      // Центрируем модель по X/Z и ставим киль на y = 0
      model.position.set(-center.x, -minY, -center.z);

      const pivot = new THREE.Group();
      pivot.add(model);

      if (alongZ) {
        pivot.scale.set(scaleWidth, scaleY, scaleLen);
        pivot.rotation.y = Math.PI / 2;
      } else {
        pivot.scale.set(scaleLen, scaleY, scaleWidth);
      }

      wrapper.add(pivot);
    } else {
      // Резервный процедурный корпус корабля (если .glb не загрузился)
      const hullColor = new THREE.Color(0x6e8594).lerp(tint, 0.55);
      if (sunk) hullColor.multiplyScalar(0.5);
      const hullGeom = new THREE.BoxGeometry(targetLen, cellSize * 0.36, cellSize * 0.62);
      const hullMat = new THREE.MeshStandardMaterial({
        color: hullColor,
        emissive: tintHex,
        emissiveIntensity: sunk ? 0.22 : 0.14,
        metalness: 0.35,
        roughness: 0.45,
      });
      const hull = new THREE.Mesh(hullGeom, hullMat);
      hull.position.y = cellSize * 0.18;

      const bridgeColor = new THREE.Color(0xd0e2ea).lerp(tint, 0.4);
      if (sunk) bridgeColor.multiplyScalar(0.45);
      const bridgeGeom = new THREE.BoxGeometry(targetLen * 0.32, cellSize * 0.32, cellSize * 0.42);
      const bridgeMat = new THREE.MeshStandardMaterial({
        color: bridgeColor,
        emissive: tintHex,
        emissiveIntensity: sunk ? 0.18 : 0.12,
        metalness: 0.2,
        roughness: 0.5,
      });
      const bridge = new THREE.Mesh(bridgeGeom, bridgeMat);
      bridge.position.y = cellSize * 0.5;
      wrapper.add(hull, bridge);
    }

    if (ship.orientation === Orientation.VERTICAL) {
      wrapper.rotation.y = -Math.PI / 2;
    }

    if (sunk) {
      wrapper.rotation.z = 0.24;
      const sinkOffset = cellSize * 0.16;
      wrapper.children.forEach((child) => {
        child.position.y -= sinkOffset;
      });
    }

    return wrapper;
  }

  _applyCamoTintMaterial(mat, { tint, tintHex, sunk }) {
    if (!mat) return;

    // Для потопленных кораблей затемняем корпус и добавляем тёплый тлеющий отблеск,
    // но не заливаем всю модель сплошным цветом — сам tint игрока идёт по маске камуфляжа.
    if (sunk) {
      if (mat.color && typeof mat.color.clone === 'function') {
        mat.color = mat.color.clone().multiplyScalar(0.52);
      }
      if (mat.emissive && typeof mat.emissive.setHex === 'function') {
        mat.emissive.setHex(0x3a0f08);
        mat.emissiveIntensity = 0.35;
      }
    }

    mat.userData = {
      ...(mat.userData || {}),
      playerTintHex: tintHex,
      uiBaseTintHex: UI_SHIP_BASE_TINT,
      camoMaskTint: true,
    };

    const uiBaseTint = new this.THREE.Color(UI_SHIP_BASE_TINT);

    // Две маски по линейной яркости текстуры кораблей:
    // 1) светлые пятна камуфляжа (0.18–0.23) -> tint цвета игрока (#65ddd6 / #ff7043)
    // 2) средне-серая основа корпуса и палубы (0.08–0.13) -> tint цвета палитры UI (#463b78)
    // 3) тёмная ватерлиния (~0.02) остаётся тёмной
    mat.customProgramCacheKey = () => 'ship-camo-mask-tint-v2';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uPlayerTint = { value: tint };
      shader.uniforms.uUiBaseTint = { value: uiBaseTint };
      shader.uniforms.uTintStrength = { value: sunk ? 0.72 : 0.92 };
      shader.uniforms.uUiTintStrength = { value: sunk ? 0.55 : 0.85 };
      shader.uniforms.uTintEmissive = { value: sunk ? 0.08 : 0.18 };
      shader.uniforms.uUiEmissive = { value: sunk ? 0.03 : 0.08 };

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uPlayerTint;
uniform vec3 uUiBaseTint;
uniform float uTintStrength;
uniform float uUiTintStrength;
uniform float uTintEmissive;
uniform float uUiEmissive;`,
        )
        .replace(
          '#include <map_fragment>',
          `float shipCamoMask = 0.0;
float shipBaseMask = 0.0;
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  float texLuma = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  shipCamoMask = smoothstep( 0.145, 0.185, texLuma );
  shipBaseMask = smoothstep( 0.045, 0.080, texLuma ) * ( 1.0 - shipCamoMask );
  vec3 tintedBase = mix( sampledDiffuseColor.rgb, uUiBaseTint * ( texLuma * 4.2 + 0.14 ), uUiTintStrength );
  vec3 tintedCamo = mix( sampledDiffuseColor.rgb, uPlayerTint * ( texLuma * 2.5 + 0.16 ), uTintStrength );
  sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, tintedBase, shipBaseMask );
  sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, tintedCamo, shipCamoMask );
  diffuseColor *= sampledDiffuseColor;
#endif`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
totalEmissiveRadiance += uUiBaseTint * ( shipBaseMask * uUiEmissive );
totalEmissiveRadiance += uPlayerTint * ( shipCamoMask * uTintEmissive );`,
        );
    };
    mat.needsUpdate = true;
  }
}
