import { CellState, Orientation, ShotOutcome } from '../game/enums.js';
import { PLAYER_TINT_COLORS, ShipModelLoader } from './ShipModelLoader.js';

const CELL_COLORS = {
  [CellState.EMPTY]: 0x163d5c,
  [CellState.SHIP]: 0x1d5278,
  [CellState.MISS]: 0x265470,
  [CellState.HIT]: 0x8f2d1c,
  [CellState.SUNK]: 0x6b1414,
  [CellState.BLOCKED]: 0x162a3d,
};

export class BattleSceneRenderer {
  constructor(THREE = null, GLTFLoader = null) {
    this.THREE = THREE;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.sceneRoot = null;
    this.modelLoader = new ShipModelLoader(THREE, GLTFLoader);

    this._ownGridGroup = null;
    this._enemyGridGroup = null;
    this._ownCells = [];
    this._enemyCells = [];
    this._cellMaterials = null;
    this._ownShipsGroup = null;
    this._enemyShipsGroup = null;
    this._ownMarkersGroup = null;
    this._enemyMarkersGroup = null;
    this._effectsGroup = null;
    this._hoverReticle = null;

    this._animatedShips = [];
    this._animatedFires = [];
    this._projectiles = [];
    this._waterMounts = [];
    this._waterSurfaces = [];
    this._sharedResources = null;
    this._lastView = null;
    this._externalCamera = null;
    this._externalRenderActive = false;
    this._container = null;
    this._rafId = null;
    this._cellSize = 0.22;
    this._cellGap = 0.02;
    this._boardOffsetZ = 1.42;
    this._ownTargetZ = -1.42;
    this._enemyTargetZ = 1.42;
    this._layoutInitialized = false;
    this._clockStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  }

  get _step() {
    return this._cellSize + this._cellGap;
  }

  get _halfBoard() {
    return (9 * this._step) / 2;
  }

  async init(container) {
    const THREE = this.THREE;
    if (!THREE || !container) return;
    this._container = container;

    this.scene = new THREE.Scene();
    const winW = typeof window !== 'undefined' ? window.innerWidth : 800;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 500;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    const w = container.clientWidth || winW || 800;
    const h = container.clientHeight || winH || 500;

    this.camera = new THREE.PerspectiveCamera(46, w / h, 0.1, 100);
    this.camera.position.set(0, 4.4, 4.8);
    this.camera.lookAt(0, -0.1, 0.25);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(dpr, 2));
    if ('outputColorSpace' in this.renderer && THREE.SRGBColorSpace) {
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xdaf7ff, 0x1a2844, 1.15);
    const dir = new THREE.DirectionalLight(0xffffff, 1.35);
    dir.position.set(4, 8, 5);
    const rim = new THREE.DirectionalLight(0x65ddd6, 0.55);
    rim.position.set(-5, 4, -4);
    this.scene.add(hemi, dir, rim);

    const cellOpacities = {
      [CellState.EMPTY]: 0.22,
      [CellState.SHIP]: 0.36,
      [CellState.MISS]: 0.46,
      [CellState.HIT]: 0.78,
      [CellState.SUNK]: 0.80,
      [CellState.BLOCKED]: 0.38,
    };
    this._cellMaterials = Object.fromEntries(
      Object.entries(CELL_COLORS).map(([state, color]) => [
        state,
        new THREE.MeshStandardMaterial({
          color,
          metalness: 0.15,
          roughness: 0.25,
          transparent: true,
          depthWrite: false,
          opacity: cellOpacities[state] ?? 0.5,
        }),
      ]),
    );

    this.sceneRoot = new THREE.Group();
    this.scene.add(this.sceneRoot);

    this._ownGridGroup = this._createBoardGroup(-this._boardOffsetZ, 'own', PLAYER_TINT_COLORS.own);
    this._enemyGridGroup = this._createBoardGroup(this._boardOffsetZ, 'enemy', PLAYER_TINT_COLORS.enemy);

    this._ownShipsGroup = new THREE.Group();
    this._ownMarkersGroup = new THREE.Group();
    this._ownGridGroup.add(this._ownShipsGroup, this._ownMarkersGroup);

    this._enemyShipsGroup = new THREE.Group();
    this._enemyMarkersGroup = new THREE.Group();
    this._enemyGridGroup.add(this._enemyShipsGroup, this._enemyMarkersGroup);

    this._effectsGroup = new THREE.Group();
    this.sceneRoot.add(this._ownGridGroup, this._enemyGridGroup, this._effectsGroup);

    // 3D-прицел на вражеском поле
    this._hoverReticle = this._createHoverReticle();
    this._hoverReticle.visible = false;
    this._enemyGridGroup.add(this._hoverReticle);

    const animate = (now) => {
      this._rafId = requestAnimationFrame(animate);
      this._tickAnimations((now - this._clockStart) * 0.001);
      if (!this._externalRenderActive && this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }
    };
    this._rafId = requestAnimationFrame(animate);

    // Загружаем 3D-модели и шейдер воды в фоне, не блокируя показ сцены и запуск AR
    this._applyLoadedWaterSurface();
    this.modelLoader.preloadModels().then(() => {
      this._applyLoadedWaterSurface();
      if (this._lastView) {
        this.renderState(this._lastView);
      }
    });
  }

  _createBoardGroup(offsetZ, kind, accentHex) {
    const THREE = this.THREE;
    const group = new THREE.Group();
    group.position.set(0, 0, offsetZ);

    const boardSpan = 10 * this._step;

    // Морская подложка (глубокое основание поля под слоем воды)
    const baseGeom = new THREE.BoxGeometry(boardSpan + 0.16, 0.05, boardSpan + 0.16);
    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x071a2d,
      metalness: 0.25,
      roughness: 0.35,
      transparent: true,
      opacity: 0.92,
    });
    const baseMesh = new THREE.Mesh(baseGeom, baseMat);
    baseMesh.position.y = -0.052;
    group.add(baseMesh);

    // Контейнер для анимированной поверхности воды из Blender (water_surface.glb)
    const waterMount = new THREE.Group();
    waterMount.position.y = -0.018;
    group.add(waterMount);
    this._waterMounts.push({
      mount: waterMount,
      span: boardSpan + 0.14,
      phase: kind === 'own' ? 0.0 : 1.7,
    });

    // Светящаяся рамка вокруг поля (бирюзовая — свой флот, коралловая — враг)
    const frameThick = 0.045;
    const frameH = 0.055;
    const frameMat = new THREE.MeshStandardMaterial({
      color: accentHex,
      emissive: accentHex,
      emissiveIntensity: 0.35,
      roughness: 0.3,
    });
    const halfSpan = (boardSpan + 0.14) / 2;
    const hBarGeom = new THREE.BoxGeometry(boardSpan + 0.18, frameH, frameThick);
    const vBarGeom = new THREE.BoxGeometry(frameThick, frameH, boardSpan + 0.14);

    const topBar = new THREE.Mesh(hBarGeom, frameMat);
    topBar.position.set(0, 0.0, -halfSpan);
    const botBar = new THREE.Mesh(hBarGeom, frameMat);
    botBar.position.set(0, 0.0, halfSpan);
    const leftBar = new THREE.Mesh(vBarGeom, frameMat);
    leftBar.position.set(-halfSpan, 0.0, 0);
    const rightBar = new THREE.Mesh(vBarGeom, frameMat);
    rightBar.position.set(halfSpan, 0.0, 0);
    group.add(topBar, botBar, leftBar, rightBar);

    // Сетка клеток 10x10 (разделяем 6 материалов по состояниям вместо 200 уникальных)
    const geom = new THREE.BoxGeometry(this._cellSize, 0.024, this._cellSize);
    const defaultMat = this._cellMaterials[CellState.EMPTY];
    const list = kind === 'own' ? this._ownCells : this._enemyCells;
    list.length = 0;

    for (let y = 0; y < 10; y += 1) {
      for (let x = 0; x < 10; x += 1) {
        const mesh = new THREE.Mesh(geom, defaultMat);
        mesh.position.set(x * this._step - this._halfBoard, 0.004, y * this._step - this._halfBoard);
        mesh.renderOrder = 2;
        mesh.userData = { x, y, kind };
        group.add(mesh);
        list.push(mesh);
      }
    }

    return group;
  }

  _createHoverReticle() {
    const THREE = this.THREE;
    const geom = new THREE.RingGeometry(this._cellSize * 0.32, this._cellSize * 0.48, 24);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x65ddd6,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    const ring = new THREE.Mesh(geom, mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.035;
    return ring;
  }

  setHoverCell(coord) {
    if (!this._hoverReticle) return;
    if (!coord) {
      this._hoverReticle.visible = false;
      return;
    }
    this._hoverReticle.position.set(
      coord.x * this._step - this._halfBoard,
      0.035,
      coord.y * this._step - this._halfBoard,
    );
    this._hoverReticle.visible = true;
  }

  getEnemyGridMeshes() {
    return this._enemyCells;
  }

  getSceneRoot() {
    return this.sceneRoot;
  }

  getActiveCamera() {
    return this._externalRenderActive && this._externalCamera ? this._externalCamera : this.camera;
  }

  setExternalRenderActive(active, externalCamera = null) {
    this._externalRenderActive = Boolean(active);
    this._externalCamera = active ? externalCamera : null;

    if (this.renderer?.domElement) {
      this.renderer.domElement.style.display = active ? 'none' : 'block';
    }

    if (!active && this.scene && this.sceneRoot) {
      if (this.sceneRoot.parent !== this.scene) {
        this.sceneRoot.position.set(0, 0, 0);
        this.sceneRoot.rotation.set(0, 0, 0);
        this.sceneRoot.scale.setScalar(1);
        this.scene.add(this.sceneRoot);
      }
      this.sceneRoot.visible = true;
      const w = this._container?.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0);
      const h = this._container?.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0);
      if (w && h) this.resize(w, h);
    }
  }

  renderState(view) {
    this._lastView = view;
    if (!this.THREE || !view) return;

    // Вертикальная компоновка: ближнее поле (+Z) — атакуемое, дальнее (-Z) — атакующее
    const isMyTurn = view.currentTurnPlayerId === view.selfPlayerId;
    this._enemyTargetZ = isMyTurn ? this._boardOffsetZ : -this._boardOffsetZ;
    this._ownTargetZ = isMyTurn ? -this._boardOffsetZ : this._boardOffsetZ;
    if (!this._layoutInitialized && this._ownGridGroup && this._enemyGridGroup) {
      this._ownGridGroup.position.set(0, 0, this._ownTargetZ);
      this._enemyGridGroup.position.set(0, 0, this._enemyTargetZ);
      this._layoutInitialized = true;
    }

    this._applyGridColors(this._ownCells, view.ownBoardGrid);
    this._applyGridColors(this._enemyCells, view.trackingGrid);

    this._animatedShips.length = 0;
    this._animatedFires.length = 0;

    // 1. Свои 3D-корабли
    this._renderShipsGroup(this._ownShipsGroup, view.ownShips || [], view.ownBoardGrid, false);

    // 2. Потопленные 3D-корабли соперника
    this._renderShipsGroup(this._enemyShipsGroup, view.sunkOpponentShips || [], view.trackingGrid, true);

    // 3. 3D-маркеры попаданий и промахов на обеих досках
    this._renderBoardMarkers(this._ownMarkersGroup, view.ownBoardGrid);
    this._renderBoardMarkers(this._enemyMarkersGroup, view.trackingGrid);
  }

  _isShipSunkOnGrid(ship, grid) {
    if (!ship || !Number.isInteger(ship.size) || ship.size <= 0) return false;
    if (!Array.isArray(grid) || grid.length === 0) return false;
    for (let i = 0; i < ship.size; i += 1) {
      const x = ship.orientation === Orientation.HORIZONTAL ? ship.origin.x + i : ship.origin.x;
      const y = ship.orientation === Orientation.VERTICAL ? ship.origin.y + i : ship.origin.y;
      const st = grid[y]?.[x];
      if (st !== CellState.SUNK) return false;
    }
    return true;
  }

  _getSharedResources() {
    if (this._sharedResources) return this._sharedResources;
    const THREE = this.THREE;
    if (!THREE) return null;
    this._sharedResources = {
      missGeom: new THREE.TorusGeometry(this._cellSize * 0.24, 0.014, 8, 18),
      missMat: new THREE.MeshStandardMaterial({
        color: 0xdaf7ff,
        emissive: 0x65ddd6,
        emissiveIntensity: 0.25,
        roughness: 0.3,
      }),
      flameGeom: new THREE.ConeGeometry(this._cellSize * 0.22, this._cellSize * 0.65, 7),
      flameHitMat: new THREE.MeshStandardMaterial({
        color: 0xff8f00,
        emissive: 0xff5722,
        emissiveIntensity: 0.85,
        roughness: 0.4,
      }),
      flameSunkMat: new THREE.MeshStandardMaterial({
        color: 0xff3d00,
        emissive: 0xd50000,
        emissiveIntensity: 0.85,
        roughness: 0.4,
      }),
      smokeGeom: new THREE.SphereGeometry(this._cellSize * 0.16, 8, 8),
      smokeMat: new THREE.MeshStandardMaterial({
        color: 0x2b2b33,
        transparent: true,
        opacity: 0.65,
        roughness: 0.9,
      }),
      shellGeom: new THREE.SphereGeometry(0.045, 10, 10),
      shellMat: new THREE.MeshBasicMaterial({ color: 0xffe082 }),
    };
    return this._sharedResources;
  }

  _disposeSubtree(obj, { disposeGeometry = false, disposeTextures = false } = {}) {
    if (!obj || typeof obj.traverse !== 'function') return;
    obj.traverse((node) => {
      if (!node.isMesh) return;
      if (disposeGeometry && typeof node.geometry?.dispose === 'function') {
        node.geometry.dispose();
      }
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (const m of mats) {
          if (disposeTextures) {
            for (const key of ['map', 'normalMap', 'roughnessMap']) {
              if (typeof m?.[key]?.dispose === 'function') m[key].dispose();
            }
          }
          if (typeof m?.dispose === 'function') m.dispose();
        }
      }
    });
  }

  _renderShipsGroup(group, ships, grid, isEnemy) {
    if (!group) return;
    while (group.children.length > 0) {
      const child = group.children[0];
      this._disposeSubtree(child, { disposeGeometry: false, disposeTextures: false });
      group.remove(child);
    }

    for (let idx = 0; idx < ships.length; idx += 1) {
      const ship = ships[idx];
      const sunk = isEnemy || this._isShipSunkOnGrid(ship, grid);
      const tintColor = isEnemy ? PLAYER_TINT_COLORS.enemy : PLAYER_TINT_COLORS.own;
      const mesh = this.modelLoader.createShipMesh(ship, this._cellSize, { sunk, isEnemy, tintColor });
      if (!mesh) continue;

      const cx = ship.orientation === Orientation.HORIZONTAL
        ? ship.origin.x + (ship.size - 1) / 2
        : ship.origin.x;
      const cy = ship.orientation === Orientation.VERTICAL
        ? ship.origin.y + (ship.size - 1) / 2
        : ship.origin.y;

      const baseY = sunk ? 0.0 : 0.025;
      mesh.position.set(cx * this._step - this._halfBoard, baseY, cy * this._step - this._halfBoard);
      group.add(mesh);

      if (!sunk) {
        this._animatedShips.push({
          mesh,
          baseY,
          phase: idx * 0.9 + cx * 0.4,
        });
      }
    }
  }

  _renderBoardMarkers(group, grid) {
    const THREE = this.THREE;
    const res = this._getSharedResources();
    if (!group || !Array.isArray(grid) || !res) return;

    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }

    for (let y = 0; y < grid.length; y += 1) {
      for (let x = 0; x < grid[y].length; x += 1) {
        const state = grid[y][x];
        const px = x * this._step - this._halfBoard;
        const pz = y * this._step - this._halfBoard;

        if (state === CellState.MISS) {
          const ring = new THREE.Mesh(res.missGeom, res.missMat);
          ring.rotation.x = Math.PI / 2;
          ring.position.set(px, 0.032, pz);
          group.add(ring);
        } else if (state === CellState.HIT || state === CellState.SUNK) {
          const fireGroup = new THREE.Group();
          fireGroup.position.set(px, 0.04, pz);

          const flame = new THREE.Mesh(
            res.flameGeom,
            state === CellState.SUNK ? res.flameSunkMat : res.flameHitMat,
          );
          flame.position.y = this._cellSize * 0.32;
          fireGroup.add(flame);

          const smoke = new THREE.Mesh(res.smokeGeom, res.smokeMat);
          smoke.position.set(0.02, this._cellSize * 0.72, -0.01);
          fireGroup.add(smoke);

          group.add(fireGroup);
          this._animatedFires.push({
            mesh: flame,
            phase: x * 0.7 + y * 1.1,
          });
        }
      }
    }
  }

  _applyGridColors(meshes, grid) {
    if (!Array.isArray(grid) || grid.length === 0 || !this._cellMaterials) return;
    const fallbackMat = this._cellMaterials[CellState.EMPTY];
    for (const mesh of meshes) {
      const { x, y } = mesh.userData;
      const state = grid[y]?.[x] || CellState.EMPTY;
      mesh.material = this._cellMaterials[state] || fallbackMat;
    }
  }

  playShotEffect(result, view = this._lastView) {
    const THREE = this.THREE;
    const res = this._getSharedResources();
    if (!THREE || !res || !result || !result.coord || result.outcome === ShotOutcome.INVALID || !this._effectsGroup) return;

    const isMyTurnNow = view ? view.currentTurnPlayerId === view.selfPlayerId : true;
    const shooterIsSelf = result.shooterId && view?.selfPlayerId
      ? result.shooterId === view.selfPlayerId
      : (result.outcome === ShotOutcome.MISS ? !isMyTurnNow : isMyTurnNow);
    const fromGroup = shooterIsSelf ? this._ownGridGroup : this._enemyGridGroup;
    const toGroup = shooterIsSelf ? this._enemyGridGroup : this._ownGridGroup;
    const fromZ = shooterIsSelf ? this._ownTargetZ : this._enemyTargetZ;
    const toZ = shooterIsSelf ? this._enemyTargetZ : this._ownTargetZ;

    const targetX = result.coord.x * this._step - this._halfBoard;
    const localTargetZ = result.coord.y * this._step - this._halfBoard;
    const targetZ = toZ + localTargetZ;

    // Снаряд летит со стороны атакующего поля в выбранную клетку атакуемого по параболе
    const shell = new THREE.Mesh(res.shellGeom, res.shellMat);

    const start = new THREE.Vector3(0, 0.3, fromZ);
    const end = new THREE.Vector3(targetX, 0.06, targetZ);
    shell.position.copy(start);
    this._effectsGroup.add(shell);

    this._projectiles.push({
      mesh: shell,
      fromGroup,
      toGroup,
      localTargetZ,
      start,
      end,
      startedAt: (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001,
      duration: 0.38,
    });
  }

  _applyLoadedWaterSurface() {
    const THREE = this.THREE;
    const template = this.modelLoader.getWaterTemplate();
    if (!THREE || !template || this._waterMounts.length === 0) return;

    this._waterSurfaces.length = 0;

    // Вычисляем масштаб исходной модели воды из Blender под размер поля
    let scaleX = 1;
    let scaleZ = 1;
    let centerX = 0;
    let centerZ = 0;
    let minY = 0;
    if (typeof THREE.Box3 === 'function' && typeof THREE.Vector3 === 'function') {
      const box = new THREE.Box3().setFromObject(template);
      const dims = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(dims);
      box.getCenter(center);
      centerX = center.x;
      centerZ = center.z;
      minY = box.min.y;
      scaleX = dims.x > 0.001 ? 1 / dims.x : 1;
      scaleZ = dims.z > 0.001 ? 1 / dims.z : 1;
    }

    for (const slot of this._waterMounts) {
      const { mount, span, phase } = slot;
      while (mount.children.length > 0) {
        const child = mount.children[0];
        this._disposeSubtree(child, { disposeGeometry: true, disposeTextures: true });
        mount.remove(child);
      }

      const primary = this._createWaterLayer(template, {
        span,
        scaleX,
        scaleZ,
        centerX,
        centerZ,
        minY,
        repeat: 1.55,
        transparent: false,
        opacity: 1,
        yOffset: 0,
        depthWrite: true,
        renderOrder: 0,
        animateVertices: true,
      });

      const secondary = this._createWaterLayer(template, {
        span,
        scaleX,
        scaleZ,
        centerX,
        centerZ,
        minY,
        repeat: 2.15,
        transparent: true,
        opacity: 0.34,
        yOffset: 0.005,
        depthWrite: false,
        renderOrder: 1,
        animateVertices: false,
      });

      mount.add(primary.group, secondary.group);
      this._waterSurfaces.push({
        phase,
        primary,
        secondary,
      });
    }
  }

  _createWaterLayer(template, opts) {
    const THREE = this.THREE;
    const {
      span, scaleX, scaleZ, centerX, centerZ, minY,
      repeat, transparent, opacity, yOffset, depthWrite, renderOrder, animateVertices,
    } = opts;

    const cloneTex = (tex) => {
      if (!tex) return null;
      const cloned = typeof tex.clone === 'function' ? tex.clone() : tex;
      if (THREE.RepeatWrapping !== undefined) {
        cloned.wrapS = THREE.RepeatWrapping;
        cloned.wrapT = THREE.RepeatWrapping;
      }
      if (cloned.repeat && typeof cloned.repeat.set === 'function') {
        cloned.repeat.set(repeat, repeat);
      }
      cloned.needsUpdate = true;
      return cloned;
    };

    const model = template.clone(true);
    const materials = [];
    const waveMeshes = [];

    model.traverse((node) => {
      if (!node.isMesh) return;
      node.receiveShadow = true;
      node.renderOrder = renderOrder;

      if (animateVertices && node.geometry) {
        if (typeof node.geometry.clone === 'function') {
          node.geometry = node.geometry.clone();
        }
        const posAttr = node.geometry.attributes?.position;
        if (posAttr?.array) {
          waveMeshes.push({
            posAttr,
            basePositions: Float32Array.from(posAttr.array),
          });
        }
      }

      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        const clonedMats = mats.map((m) => {
          const c = typeof m.clone === 'function' ? m.clone() : m;
          c.map = cloneTex(c.map);
          c.normalMap = cloneTex(c.normalMap);
          c.roughnessMap = cloneTex(c.roughnessMap);
          c.transparent = transparent;
          c.opacity = opacity;
          c.depthWrite = depthWrite;
          materials.push(c);
          return c;
        });
        node.material = Array.isArray(node.material) ? clonedMats : clonedMats[0];
      }
    });

    model.position.set(-centerX, -minY, -centerZ);

    const group = new THREE.Group();
    group.add(model);
    group.scale.set(span * scaleX, 1, span * scaleZ);
    group.position.y = yOffset;

    return { group, materials, waveMeshes };
  }

  _tickAnimations(t) {
    // Плавная смена ближнего/дальнего поля при переходе хода
    if (this._ownGridGroup) {
      this._ownGridGroup.position.z += (this._ownTargetZ - this._ownGridGroup.position.z) * 0.14;
    }
    if (this._enemyGridGroup) {
      this._enemyGridGroup.position.z += (this._enemyTargetZ - this._enemyGridGroup.position.z) * 0.14;
    }

    // Анимация воды (перекрёстный скроллинг UV-карт, пульсация бликов и 3D-волны вершин)
    for (const water of this._waterSurfaces) {
      const { phase, primary, secondary } = water;

      for (const mat of primary.materials) {
        if (mat.map?.offset?.set) {
          mat.map.offset.set((t * 0.028 + phase * 0.1) % 1, (t * 0.017) % 1);
        }
        if (mat.normalMap?.offset?.set) {
          mat.normalMap.offset.set((t * 0.046 + phase * 0.1) % 1, (-t * 0.031) % 1);
        }
        if (mat.roughnessMap?.offset?.set) {
          mat.roughnessMap.offset.set((t * 0.028 + phase * 0.1) % 1, (t * 0.017) % 1);
        }
        if (mat.normalScale?.set) {
          const ns = 0.88 + Math.sin(t * 1.4 + phase) * 0.14;
          mat.normalScale.set(ns, ns);
        }
      }

      for (const mat of secondary.materials) {
        if (mat.map?.offset?.set) {
          mat.map.offset.set((-t * 0.021 + phase * 0.3) % 1, (t * 0.032) % 1);
        }
        if (mat.normalMap?.offset?.set) {
          mat.normalMap.offset.set((-t * 0.039 + phase * 0.3) % 1, (-t * 0.044) % 1);
        }
        mat.opacity = 0.30 + Math.sin(t * 1.2 + phase) * 0.06;
      }

      for (const wm of primary.waveMeshes) {
        const arr = wm.posAttr.array;
        const base = wm.basePositions;
        for (let i = 0; i < arr.length; i += 3) {
          const vx = base[i];
          const vy = base[i + 1];
          const vz = base[i + 2];
          arr[i + 1] = vy
            + Math.sin(vx * 2.5 + t * 1.9 + phase) * 0.0045
            + Math.cos(vz * 2.3 - t * 1.5 + phase * 0.7) * 0.0045;
        }
        wm.posAttr.needsUpdate = true;
      }
    }

    // Плавная качка кораблей на воде
    for (const item of this._animatedShips) {
      item.mesh.position.y = item.baseY + Math.sin(t * 2.1 + item.phase) * 0.014;
      item.mesh.rotation.z = Math.sin(t * 1.6 + item.phase) * 0.04;
    }

    // Пульсация огня на подбитых клетках
    for (const f of this._animatedFires) {
      const s = 0.88 + Math.sin(t * 7.5 + f.phase) * 0.18;
      f.mesh.scale.set(1, s, 1);
    }

    // Полёт 3D-снарядов (динамически привязан к текущему положению движущихся полей)
    const nowSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
    for (let i = this._projectiles.length - 1; i >= 0; i -= 1) {
      const p = this._projectiles[i];
      if (p.fromGroup) p.start.z = p.fromGroup.position.z;
      if (p.toGroup) p.end.z = p.toGroup.position.z + p.localTargetZ;
      const u = Math.min(1, (nowSec - p.startedAt) / p.duration);
      p.mesh.position.lerpVectors(p.start, p.end, u);
      p.mesh.position.y += Math.sin(u * Math.PI) * 1.15;
      if (u >= 1) {
        this._effectsGroup?.remove(p.mesh);
        this._projectiles.splice(i, 1);
      }
    }
  }

  resetCameraToDefault() {
    if (!this.camera) return;
    this.camera.fov = 46;
    this.camera.near = 0.1;
    this.camera.far = 100;
    this.camera.position.set(0, 4.4, 4.8);
    this.camera.lookAt(0, -0.1, 0.25);
    this.camera.updateProjectionMatrix();
  }

  resize(w, h) {
    if (!this.renderer || !this.camera || !w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  dispose() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }

    for (const slot of this._waterMounts) {
      this._disposeSubtree(slot.mount, { disposeGeometry: true, disposeTextures: true });
    }
    this._disposeSubtree(this._ownShipsGroup, { disposeGeometry: false, disposeTextures: false });
    this._disposeSubtree(this._enemyShipsGroup, { disposeGeometry: false, disposeTextures: false });
    if (this._cellMaterials) {
      for (const mat of Object.values(this._cellMaterials)) {
        if (typeof mat?.dispose === 'function') mat.dispose();
      }
      this._cellMaterials = null;
    }
    if (this._sharedResources) {
      for (const r of Object.values(this._sharedResources)) {
        if (typeof r?.dispose === 'function') r.dispose();
      }
      this._sharedResources = null;
    }
    if (this._hoverReticle) {
      this._disposeSubtree(this._hoverReticle, { disposeGeometry: true, disposeTextures: false });
      this._hoverReticle = null;
    }

    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    this._ownGridGroup = null;
    this._enemyGridGroup = null;
    this._ownShipsGroup = null;
    this._enemyShipsGroup = null;
    this._ownMarkersGroup = null;
    this._enemyMarkersGroup = null;
    this._effectsGroup = null;
    this._ownCells = [];
    this._enemyCells = [];
    this._animatedShips = [];
    this._animatedFires = [];
    this._projectiles = [];
    this._waterMounts = [];
    this._waterSurfaces = [];
    this._lastView = null;
    this.scene = null;
    this.camera = null;
    this.sceneRoot = null;
    this._layoutInitialized = false;
    this._externalRenderActive = false;
    this._externalCamera = null;
  }
}
