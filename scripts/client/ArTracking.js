export const MIN_AR_SCALE = 0.4;
export const MAX_AR_SCALE = 2.4;

export function scaleToDisplayPercent(scale) {
  const num = Number(scale);
  const safe = Number.isFinite(num) ? num : 1;
  const clamped = Math.max(MIN_AR_SCALE, Math.min(MAX_AR_SCALE, safe));
  return Math.round(((clamped - MIN_AR_SCALE) / (MAX_AR_SCALE - MIN_AR_SCALE)) * 100);
}

export function displayPercentToScale(percent) {
  const clampedPct = Math.max(0, Math.min(100, Number(percent) || 0));
  return MIN_AR_SCALE + (clampedPct / 100) * (MAX_AR_SCALE - MIN_AR_SCALE);
}

export const ArMode = Object.freeze({
  SURFACE_AR: 'SURFACE_AR',
  PSEUDO_AR: 'PSEUDO_AR',
});

/**
 * Запрос разрешений на датчики ориентации/движения для iOS Safari 13+.
 * Должен вызываться из обработчика пользовательского клика (user gesture).
 */
export function requestMotionPermissions() {
  if (typeof window === 'undefined') return;
  try {
    if (typeof window.DeviceOrientationEvent?.requestPermission === 'function') {
      window.DeviceOrientationEvent.requestPermission().catch(() => {});
    }
  } catch { /* ignore */ }
  try {
    if (typeof window.DeviceMotionEvent?.requestPermission === 'function') {
      window.DeviceMotionEvent.requestPermission().catch(() => {});
    }
  } catch { /* ignore */ }
}

export class IArTrackingStrategy {
  async start(_video, _root, _ctx) { throw new Error('Not implemented'); }
  stop() { throw new Error('Not implemented'); }
  isTracking() { throw new Error('Not implemented'); }
  getMode() { throw new Error('Not implemented'); }
  onTrackingChange(_cb) { throw new Error('Not implemented'); }
}

/**
 * Безмаркерный Visual-Inertial SLAM-трекинг поверхностей (стол/пол) через 8th Wall (@8thwall/engine-binary).
 * Работает в iOS Safari и на Android (включая устройства без ARCore) без установки приложений.
 */
export class EighthWallSurfaceTracker extends IArTrackingStrategy {
  constructor() {
    super();
    this._canvas = null;
    this._video = null;
    this._sceneRenderer = null;
    this._sceneRoot = null;
    this._resizeHandler = null;
    this._running = false;
    this._tracking = false;
    this._baseScale = 0.26;
    this.userScale = 1;
    this._THREE = null;
    this._needsInitialPlacement = false;
    this._anchorDist = 0;
    this._wasOutOfView = false;
    this._prevCamPos = null;
    this._hasPrevCamPos = false;
    this._prevTrackingNormal = false;
    this._stabilizeFrames = 0;
    this._frustum = null;
    this._projScreenMatrix = null;
    this._tmpCamPos = null;
    this._tmpVec = null;
    this._tmpDir = null;
    this._listeners = [];
  }

  async _waitForXr8(timeoutMs = 12000) {
    let XR8 = typeof window !== 'undefined' ? window.XR8 : null;

    if (!XR8) {
      if (typeof window !== 'undefined' && window.__xr8LoadError) {
        throw new Error(window.__xr8LoadError);
      }

      XR8 = await new Promise((resolve, reject) => {
        let settled = false;
        const done = (ok, val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          clearInterval(poll);
          window.removeEventListener('xrloaded', onLoaded);
          window.removeEventListener('XRloaded', onLoaded);
          window.removeEventListener('xrloaderror', onLoadError);
          if (ok) resolve(val);
          else reject(val);
        };

        const onLoaded = () => {
          if (window.XR8) done(true, window.XR8);
        };

        const onLoadError = () => {
          done(false, new Error(window.__xr8LoadError || 'Ошибка загрузки 8th Wall XR8'));
        };

        const timer = setTimeout(() => {
          done(false, new Error('8th Wall XR8 не загрузился (таймаут)'));
        }, timeoutMs);

        const poll = setInterval(() => {
          if (window.XR8) done(true, window.XR8);
          else if (window.__xr8LoadError) onLoadError();
        }, 100);

        window.addEventListener('xrloaded', onLoaded, { once: true });
        window.addEventListener('XRloaded', onLoaded, { once: true });
        window.addEventListener('xrloaderror', onLoadError, { once: true });
      });
    }

    if (!XR8.XrController && typeof XR8.loadChunk === 'function') {
      await Promise.race([
        XR8.loadChunk('slam'),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Таймаут загрузки SLAM-модуля 8th Wall')), 10000),
        ),
      ]);
    }
    if (!XR8.XrController) {
      throw new Error('8th Wall SLAM-модуль (XrController) недоступен');
    }

    return XR8;
  }

  async start(video, root, { THREE = null, sceneRenderer = null } = {}) {
    if (!video?.parentElement || !THREE || !sceneRenderer) {
      throw new Error('8th Wall: отсутствует контейнер или Three.js');
    }

    const XR8 = await this._waitForXr8();
    // XR8.Threejs.pipelineModule() использует глобальный window.THREE
    window.THREE = THREE;

    this._video = video;
    this._sceneRenderer = sceneRenderer;
    this._sceneRoot = root;
    this._THREE = THREE;
    this._tracking = false;
    this._needsInitialPlacement = true;
    this._anchorDist = 0;
    this._wasOutOfView = false;
    this._prevCamPos = new THREE.Vector3();
    this._hasPrevCamPos = false;
    this._prevTrackingNormal = false;
    this._stabilizeFrames = 0;
    this._tmpCamPos = new THREE.Vector3();
    this._tmpVec = new THREE.Vector3();
    this._tmpDir = new THREE.Vector3();
    this._frustum = typeof THREE.Frustum === 'function' ? new THREE.Frustum() : null;
    this._projScreenMatrix = typeof THREE.Matrix4 === 'function' ? new THREE.Matrix4() : null;

    const hostEl = video.parentElement;
    const canvas = document.createElement('canvas');
    canvas.className = 'xr8-canvas';
    const syncCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = hostEl.clientWidth || window.innerWidth || 640;
      const h = hostEl.clientHeight || window.innerHeight || 480;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = '100%';
      canvas.style.height = '100%';
    };
    syncCanvasSize();
    hostEl.appendChild(canvas);
    this._canvas = canvas;
    this._resizeHandler = syncCanvasSize;
    window.addEventListener('resize', syncCanvasSize);

    try {
      XR8.clearCameraPipelineModules();
    } catch { /* ignore */ }

    XR8.XrController.configure({ disableWorldTracking: false });

    let startSettled = false;
    await new Promise((resolve, reject) => {
      const startTimer = setTimeout(() => {
        settleErr(new Error('Таймаут запуска камеры / 8th Wall SLAM'));
      }, 12000);

      const settleOk = () => {
        if (startSettled) return;
        startSettled = true;
        clearTimeout(startTimer);
        resolve();
      };
      const settleErr = (err) => {
        if (startSettled) return;
        startSettled = true;
        clearTimeout(startTimer);
        reject(err instanceof Error ? err : new Error(String(err || 'Ошибка запуска 8th Wall')));
      };

      const seaBattleModule = {
        name: 'sea-battle-slam',
        onStart: ({ canvasWidth, canvasHeight } = {}) => {
          const xrScene = XR8.Threejs.xrScene();
          if (!xrScene) {
            settleErr(new Error('Не удалось получить сцену XR8.Threejs'));
            return;
          }
          const { scene, camera, renderer } = xrScene;

          // Важно: updateStyle = false, чтобы на смартфонах с dpr > 1 canvas не выходил за экран
          renderer.setSize(canvasWidth || canvas.width, canvasHeight || canvas.height, false);
          canvas.style.width = '100%';
          canvas.style.height = '100%';

          if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
            renderer.outputColorSpace = THREE.SRGBColorSpace;
          }

          // Скрываем обычный <video>, так как 8th Wall рисует поток камеры на свой WebGL-canvas
          video.style.display = 'none';

          // Освещение для 3D-моделей кораблей и поля
          const hemi = new THREE.HemisphereLight(0xdaf7ff, 0x1a2844, 1.25);
          const dir = new THREE.DirectionalLight(0xffffff, 1.4);
          dir.position.set(4, 8, 5);
          const rim = new THREE.DirectionalLight(0x65ddd6, 0.55);
          rim.position.set(-5, 4, -4);
          scene.add(hemi, dir, rim);

          // Начальная позиция и наклон камеры над столом (y = 0)
          camera.position.set(0, 1.15, 0);
          camera.rotation.set(-0.52, 0, 0);
          camera.updateMatrixWorld(true);
          XR8.XrController.updateCameraProjectionMatrix({
            origin: camera.position,
            facing: camera.quaternion,
          });

          if (root) {
            root.scale.setScalar(this._baseScale * this.userScale);
            root.visible = true;
            scene.add(root);
            this._placeRootInFrontOfCamera(camera);
          }

          this._sceneRenderer?.setExternalRenderActive(true, camera);
          this._running = true;
          this._setTracking(true);
          settleOk();
        },
        onCanvasSizeChange: ({ canvasWidth, canvasHeight } = {}) => {
          const xrScene = XR8.Threejs.xrScene();
          if (xrScene?.renderer && canvasWidth && canvasHeight) {
            xrScene.renderer.setSize(canvasWidth, canvasHeight, false);
          }
          if (this._canvas) {
            this._canvas.style.width = '100%';
            this._canvas.style.height = '100%';
          }
        },
        onCameraStatusChange: ({ status, reason } = {}) => {
          if (status === 'failed') {
            settleErr(new Error(reason ? `Камера: ${reason}` : 'Нет доступа к камере'));
          }
        },
        onUpdate: ({ processCpuResult }) => {
          const reality = processCpuResult?.reality;
          if (!reality) return;
          const xrScene = XR8.Threejs.xrScene();
          const status = reality.trackingStatus;
          const isNormal = status ? status === 'NORMAL' : this._tracking;

          if (this._needsInitialPlacement && reality.position && reality.rotation) {
            if (xrScene?.camera) {
              this._placeRootInFrontOfCamera(xrScene.camera);
              this._needsInitialPlacement = false;
            }
          } else if (xrScene?.camera) {
            this._stabilizeRootDistance(xrScene.camera, isNormal);
          }

          if (!status) return;
          this._setTracking(status === 'NORMAL');
        },
        onException: (err) => {
          settleErr(err);
        },
      };

      XR8.addCameraPipelineModules([
        XR8.GlTextureRenderer.pipelineModule(),
        XR8.Threejs.pipelineModule(),
        XR8.XrController.pipelineModule(),
        seaBattleModule,
      ]);

      try {
        XR8.run({
          canvas,
          allowedDevices: XR8.XrConfig.device().ANY,
          cameraConfig: { direction: XR8.XrConfig.camera().BACK },
        });
      } catch (err) {
        settleErr(err);
      }
    }).catch((err) => {
      this.stop();
      throw err;
    });
  }

  _setTracking(next) {
    if (this._tracking === next) return;
    this._tracking = next;
    this._listeners.forEach((cb) => cb(next));
  }

  _placeRootInFrontOfCamera(camera) {
    const THREE = this._THREE;
    if (!this._sceneRoot || !camera || !THREE) return;

    camera.updateMatrixWorld(true);
    const camPos = new THREE.Vector3();
    const camDir = new THREE.Vector3(0, 0, -1);
    camera.getWorldPosition(camPos);
    camDir.applyQuaternion(camera.quaternion).normalize();

    // Поворачиваем поля по горизонтали лицом к камере
    const yaw = Math.atan2(-camDir.x, -camDir.z);

    if (camDir.y < -0.15) {
      // Камера направлена вниз на стол/пол — пересекаем луч взгляда с плоскостью стола (y = 0)
      const tRaw = (0 - camPos.y) / camDir.y;
      const dist = Math.max(0.85, Math.min(2.3, tRaw));
      this._sceneRoot.position.set(
        camPos.x + camDir.x * dist,
        0,
        camPos.z + camDir.z * dist,
      );
    } else {
      // Камера смотрит прямо — размещаем поля прямо по центру взгляда на комфортной дистанции
      const dist = 1.55;
      this._sceneRoot.position.set(
        camPos.x + camDir.x * dist,
        Math.max(-0.5, camPos.y + camDir.y * dist - 0.15),
        camPos.z + camDir.z * dist,
      );
    }

    this._sceneRoot.rotation.set(0, yaw, 0);
    this._sceneRoot.scale.setScalar(this._baseScale * this.userScale);
    this._sceneRoot.visible = true;

    const placedDist = typeof camPos.distanceTo === 'function'
      ? camPos.distanceTo(this._sceneRoot.position)
      : Math.hypot(
        camPos.x - this._sceneRoot.position.x,
        camPos.y - this._sceneRoot.position.y,
        camPos.z - this._sceneRoot.position.z,
      );
    if (Number.isFinite(placedDist) && placedDist > 0.1) {
      this._anchorDist = placedDist;
    }
    this._wasOutOfView = false;
    this._stabilizeFrames = 0;
    if (this._prevCamPos) {
      this._prevCamPos.copy(camPos);
      this._hasPrevCamPos = true;
    }
  }

  _evaluateRootVisibility(camera) {
    if (!this._sceneRoot || !camera || !this._THREE) {
      return { anyVisible: true, centerCentered: true };
    }
    if (!this._frustum || !this._projScreenMatrix || !this._tmpVec) {
      return { anyVisible: true, centerCentered: true };
    }
    if (!camera.projectionMatrix || !camera.matrixWorldInverse) {
      return { anyVisible: true, centerCentered: true };
    }

    camera.updateMatrixWorld(true);
    this._sceneRoot.updateMatrixWorld(true);
    this._projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projScreenMatrix);

    // Контрольные точки в локальных координатах sceneRoot: центр и 4 угла обоих полей
    const samplePoints = [
      [0, 0, 0],
      [-1.3, 0, -2.6],
      [1.3, 0, -2.6],
      [-1.3, 0, 2.6],
      [1.3, 0, 2.6],
    ];

    let anyVisible = false;
    let centerCentered = false;
    for (let i = 0; i < samplePoints.length; i += 1) {
      const [lx, ly, lz] = samplePoints[i];
      this._tmpVec.set(lx, ly, lz);
      if (typeof this._sceneRoot.localToWorld === 'function') {
        this._sceneRoot.localToWorld(this._tmpVec);
      } else {
        this._tmpVec.x += this._sceneRoot.position.x;
        this._tmpVec.y += this._sceneRoot.position.y;
        this._tmpVec.z += this._sceneRoot.position.z;
      }

      if (this._frustum.containsPoint(this._tmpVec)) {
        anyVisible = true;
        if (i === 0 && typeof this._tmpVec.project === 'function') {
          this._tmpVec.project(camera);
          centerCentered =
            Math.abs(this._tmpVec.x) < 0.72 &&
            Math.abs(this._tmpVec.y) < 0.72 &&
            this._tmpVec.z >= -1 &&
            this._tmpVec.z <= 1;
        }
      }
    }

    return { anyVisible, centerCentered };
  }

  _stabilizeRootDistance(camera, trackingNormal) {
    if (!this._sceneRoot || !camera || !this._THREE) return;
    if (!this._tmpCamPos) this._tmpCamPos = new this._THREE.Vector3();
    if (!this._tmpDir) this._tmpDir = new this._THREE.Vector3();
    if (!this._prevCamPos) this._prevCamPos = new this._THREE.Vector3();

    camera.updateMatrixWorld(true);
    camera.getWorldPosition(this._tmpCamPos);

    const rootPos = this._sceneRoot.position;
    const dx = rootPos.x - this._tmpCamPos.x;
    const dy = rootPos.y - this._tmpCamPos.y;
    const dz = rootPos.z - this._tmpCamPos.z;
    const currDist = Math.hypot(dx, dy, dz);
    if (!Number.isFinite(currDist) || currDist < 0.05) return;

    if (this._anchorDist <= 0) {
      this._anchorDist = currDist;
    }

    const jumpDist = this._hasPrevCamPos
      ? Math.hypot(
        this._tmpCamPos.x - this._prevCamPos.x,
        this._tmpCamPos.y - this._prevCamPos.y,
        this._tmpCamPos.z - this._prevCamPos.z,
      )
      : 0;
    const relocalized = (!this._prevTrackingNormal && trackingNormal) || jumpDist > 0.35;

    const { anyVisible, centerCentered } = this._evaluateRootVisibility(camera);

    if (!anyVisible) {
      // Поле полностью ушло из кадра — фиксируем флаг, опорную дистанцию не перезаписываем
      this._wasOutOfView = true;
    } else {
      if (this._wasOutOfView || relocalized) {
        // При возврате поля в кадр или релокализации SLAM компенсируем дрейф дистанции
        this._stabilizeFrames = 15;
        this._wasOutOfView = false;
      }

      if (this._stabilizeFrames > 0) {
        const relDiff = Math.abs(currDist - this._anchorDist) / Math.max(this._anchorDist, 0.05);
        if (relDiff > 0.04) {
          const invLen = 1 / currDist;
          this._tmpDir.set(dx * invLen, dy * invLen, dz * invLen);
          this._sceneRoot.position.set(
            this._tmpCamPos.x + this._tmpDir.x * this._anchorDist,
            this._tmpCamPos.y + this._tmpDir.y * this._anchorDist,
            this._tmpCamPos.z + this._tmpDir.z * this._anchorDist,
          );
          this._sceneRoot.scale.setScalar(this._baseScale * this.userScale);
        }
        this._stabilizeFrames -= 1;
      } else if (trackingNormal && centerCentered && jumpDist < 0.08) {
        // При стабильном просмотре поля в центре кадра разрешаем свободное 6DoF приближение/отдаление
        this._anchorDist = currDist;
      }
    }

    this._prevCamPos.copy(this._tmpCamPos);
    this._hasPrevCamPos = true;
    this._prevTrackingNormal = Boolean(trackingNormal);
  }

  resetSurface() {
    if (!this._running || !window.XR8?.XrController) return;
    try {
      window.XR8.XrController.recenter();
      this._needsInitialPlacement = true;
      this._wasOutOfView = false;
      this._stabilizeFrames = 0;
      const xrScene = window.XR8.Threejs?.xrScene?.();
      if (xrScene?.camera) {
        this._placeRootInFrontOfCamera(xrScene.camera);
      }
    } catch { /* ignore */ }
  }

  stop() {
    this._running = false;
    this._anchorDist = 0;
    this._wasOutOfView = false;
    this._hasPrevCamPos = false;
    this._prevTrackingNormal = false;
    this._stabilizeFrames = 0;
    this._prevCamPos = null;
    this._frustum = null;
    this._projScreenMatrix = null;
    this._tmpCamPos = null;
    this._tmpVec = null;
    this._tmpDir = null;
    if (this._resizeHandler) {
      window.removeEventListener('resize', this._resizeHandler);
      this._resizeHandler = null;
    }
    if (typeof window !== 'undefined' && window.XR8) {
      try {
        window.XR8.stop();
        window.XR8.clearCameraPipelineModules();
      } catch { /* ignore */ }
    }
    if (this._canvas?.parentElement) {
      this._canvas.parentElement.removeChild(this._canvas);
    }
    this._canvas = null;
    if (this._video) {
      this._video.style.display = '';
    }
    this._sceneRenderer?.setExternalRenderActive(false, null);
    this._sceneRenderer?.resetCameraToDefault?.();
    this._tracking = false;
  }

  setScale(factor) {
    const num = Number(factor);
    const safe = Number.isFinite(num) ? num : this.userScale;
    this.userScale = Math.max(MIN_AR_SCALE, Math.min(MAX_AR_SCALE, safe));
    if (this._sceneRoot) {
      this._sceneRoot.scale.setScalar(this._baseScale * this.userScale);
    }
    return this.userScale;
  }

  getScale() {
    return this.userScale;
  }

  isTracking() {
    return this._tracking;
  }

  getMode() {
    return ArMode.SURFACE_AR;
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
  }
}

/**
 * Резервный режим псевдо-AR: видеопоток камеры через getUserMedia
 * + управление ориентацией и масштабом 3D-поля жестами.
 */
export class PseudoArCameraTracker extends IArTrackingStrategy {
  constructor() {
    super();
    this.mediaStream = null;
    this.videoElement = null;
    this.boardPitch = 0.22;
    this.boardYaw = 0;
    this.boardScale = 1;
    this._sceneRoot = null;
    this._tracking = false;
    this._listeners = [];
    this._startToken = 0;
  }

  async start(video, root, { sceneRenderer = null } = {}) {
    const token = ++this._startToken;
    this.videoElement = video;
    this._sceneRoot = root;
    if (video) {
      video.style.display = '';
    }
    sceneRenderer?.setExternalRenderActive(false, null);
    sceneRenderer?.resetCameraToDefault?.();
    if (this._sceneRoot) {
      this._sceneRoot.position.set(0, 0, 0);
      this._sceneRoot.visible = true;
    }
    this._applyTransform();

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && video) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (token !== this._startToken) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        this.mediaStream = stream;
        video.playsInline = true;
        video.muted = true;
        video.srcObject = this.mediaStream;
        await video.play();
      } catch {
        // Если камера недоступна (напр. ПК без камеры), 3D-арена работает поверх морского градиента
        this.mediaStream = null;
      }
    }

    if (token !== this._startToken) {
      this.stop();
      return;
    }

    this._tracking = true;
    this._listeners.forEach((cb) => cb(true));
  }

  _applyTransform() {
    if (!this._sceneRoot) return;
    this._sceneRoot.rotation.set(this.boardPitch, this.boardYaw, 0);
    this._sceneRoot.scale.setScalar(this.boardScale);
  }

  handleGesture(dx = 0, dy = 0, pinch = 0) {
    const sdx = Number.isFinite(dx) ? dx : 0;
    const sdy = Number.isFinite(dy) ? dy : 0;
    const sp = Number.isFinite(pinch) ? pinch : 0;
    this.boardYaw += sdx * 0.006;
    this.boardPitch = Math.max(-0.35, Math.min(1.15, this.boardPitch + sdy * 0.006));
    if (sp) {
      this.boardScale = Math.max(MIN_AR_SCALE, Math.min(MAX_AR_SCALE, this.boardScale + sp * 0.003));
    }
    this._applyTransform();
  }

  setScale(factor) {
    const num = Number(factor);
    const safe = Number.isFinite(num) ? num : this.boardScale;
    this.boardScale = Math.max(MIN_AR_SCALE, Math.min(MAX_AR_SCALE, safe));
    this._applyTransform();
    return this.boardScale;
  }

  getScale() {
    return this.boardScale;
  }

  stop() {
    this._startToken += 1;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    this._tracking = false;
  }

  isTracking() {
    return this._tracking;
  }

  getMode() {
    return ArMode.PSEUDO_AR;
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
  }
}

/**
 * Контроллер переключения стратегий AR (8th Wall SLAM) / псевдо-AR.
 */
export class ArModeController {
  constructor(surfaceTracker = new EighthWallSurfaceTracker(), pseudoTracker = new PseudoArCameraTracker()) {
    this.surfaceTracker = surfaceTracker;
    this.pseudoTracker = pseudoTracker;
    this.activeStrategy = null;
    this.currentMode = ArMode.PSEUDO_AR;
    this.isSurfaceAvailable = false;
    this.lastError = '';
    this._video = null;
    this._root = null;
    this._ctx = {};
    this._listeners = [];
    this._switching = false;
    this._opToken = 0;
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
    this.surfaceTracker.onTrackingChange((ok) => {
      if (this.activeStrategy === this.surfaceTracker) {
        cb(this.currentMode, ok, this.lastError);
      }
    });
    this.pseudoTracker.onTrackingChange((ok) => {
      if (this.activeStrategy === this.pseudoTracker) {
        cb(this.currentMode, ok, this.lastError);
      }
    });
  }

  async initAuto(video, root, ctx = {}) {
    const token = ++this._opToken;
    this._video = video;
    this._root = root;
    this._ctx = ctx;
    this.lastError = '';
    try {
      await this.switchMode(ArMode.SURFACE_AR, token);
      if (token !== this._opToken) return this.currentMode;
      this.isSurfaceAvailable = true;
    } catch (err) {
      if (token !== this._opToken) return this.currentMode;
      this.isSurfaceAvailable = false;
      this.lastError = err?.message || 'SLAM недоступен';
      console.warn('[8thWall SLAM fallback]', err);
      await this.fallbackToPseudoAr(token);
    }
    return this.currentMode;
  }

  async switchMode(mode, externalToken = null) {
    if (this._switching && externalToken === null) return;
    const token = externalToken ?? ++this._opToken;
    this._switching = true;
    try {
      if (this.activeStrategy) {
        this.activeStrategy.stop();
        this.activeStrategy = null;
      }
      if (mode === ArMode.SURFACE_AR) {
        this.lastError = '';
      }
      const next = mode === ArMode.SURFACE_AR ? this.surfaceTracker : this.pseudoTracker;
      await next.start(this._video, this._root, this._ctx);
      if (token !== this._opToken) {
        next.stop();
        return;
      }
      this.activeStrategy = next;
      this.currentMode = next.getMode();
      this._listeners.forEach((cb) => cb(this.currentMode, this.isTracking(), this.lastError));
    } finally {
      if (token === this._opToken) {
        this._switching = false;
      }
    }
  }

  async fallbackToPseudoAr(externalToken = null) {
    await this.switchMode(ArMode.PSEUDO_AR, externalToken);
  }

  stop() {
    this._opToken += 1;
    this._switching = false;
    try { this.surfaceTracker.stop(); } catch { /* ignore */ }
    try { this.pseudoTracker.stop(); } catch { /* ignore */ }
    this.activeStrategy = null;
    this._root = null;
    this._ctx = {};
  }

  resetSurface() {
    if (this.currentMode === ArMode.SURFACE_AR && typeof this.surfaceTracker.resetSurface === 'function') {
      this.surfaceTracker.resetSurface();
    }
  }

  getMode() {
    return this.currentMode;
  }

  isTracking() {
    return this.activeStrategy ? this.activeStrategy.isTracking() : false;
  }

  setScale(factor) {
    const num = Number(factor);
    const safe = Number.isFinite(num) ? num : this.getScale();
    const clamped = Math.max(MIN_AR_SCALE, Math.min(MAX_AR_SCALE, safe));
    this.surfaceTracker.userScale = clamped;
    this.pseudoTracker.boardScale = clamped;
    if (this.activeStrategy && typeof this.activeStrategy.setScale === 'function') {
      this.activeStrategy.setScale(clamped);
    }
    return clamped;
  }

  adjustScale(delta) {
    return this.setScale(this.getScale() + delta);
  }

  getScale() {
    if (this.activeStrategy && typeof this.activeStrategy.getScale === 'function') {
      return this.activeStrategy.getScale();
    }
    return this.surfaceTracker.userScale;
  }
}
