export const ArMode = Object.freeze({
  SURFACE_AR: 'SURFACE_AR',
  PSEUDO_AR: 'PSEUDO_AR',
});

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
    this._baseScale = 0.28;
    this.userScale = 1;
    this._listeners = [];
  }

  _waitForXr8(timeoutMs = 15000) {
    if (typeof window !== 'undefined' && window.XR8) {
      return Promise.resolve(window.XR8);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        window.removeEventListener('xrloaded', onLoaded);
        reject(new Error('8th Wall XR8 не загрузился (таймаут)'));
      }, timeoutMs);

      const onLoaded = () => {
        clearTimeout(timer);
        if (window.XR8) {
          resolve(window.XR8);
        } else {
          reject(new Error('8th Wall XR8 недоступен после xrloaded'));
        }
      };

      window.addEventListener('xrloaded', onLoaded, { once: true });
    });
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
    this._tracking = false;

    // Скрываем обычный <video>, так как 8th Wall рисует поток камеры на свой WebGL-canvas
    video.style.display = 'none';

    const hostEl = video.parentElement;
    const canvas = document.createElement('canvas');
    canvas.className = 'xr8-canvas';
    const syncCanvasSize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = hostEl.clientWidth || window.innerWidth || 640;
      const h = hostEl.clientHeight || window.innerHeight || 480;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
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
      const settleOk = () => {
        if (startSettled) return;
        startSettled = true;
        resolve();
      };
      const settleErr = (err) => {
        if (startSettled) return;
        startSettled = true;
        reject(err instanceof Error ? err : new Error(String(err || 'Ошибка запуска 8th Wall')));
      };

      const seaBattleModule = {
        name: 'sea-battle-slam',
        onStart: () => {
          const xrScene = XR8.Threejs.xrScene();
          if (!xrScene) {
            settleErr(new Error('Не удалось получить сцену XR8.Threejs'));
            return;
          }
          const { scene, camera, renderer } = xrScene;

          if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
            renderer.outputColorSpace = THREE.SRGBColorSpace;
          }

          // Освещение для 3D-моделей кораблей и поля
          const hemi = new THREE.HemisphereLight(0xdaf7ff, 0x1a2844, 1.25);
          const dir = new THREE.DirectionalLight(0xffffff, 1.4);
          dir.position.set(4, 8, 5);
          const rim = new THREE.DirectionalLight(0x65ddd6, 0.55);
          rim.position.set(-5, 4, -4);
          scene.add(hemi, dir, rim);

          // Начальная высота камеры над плоскостью стола (y = 0)
          camera.position.set(0, 1.35, 0);
          XR8.XrController.updateCameraProjectionMatrix({
            origin: camera.position,
            facing: camera.quaternion,
          });

          if (root) {
            root.position.set(0, 0, -1.65);
            root.rotation.set(0, 0, 0);
            root.scale.setScalar(this._baseScale * this.userScale);
            root.visible = true;
            scene.add(root);
          }

          this._sceneRenderer?.setExternalRenderActive(true, camera);
          this._running = true;
          this._setTracking(true);
          settleOk();
        },
        onUpdate: ({ processCpuResult }) => {
          const status = processCpuResult?.reality?.trackingStatus;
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

  resetSurface() {
    if (!this._running || !window.XR8?.XrController) return;
    try {
      window.XR8.XrController.recenter();
    } catch { /* ignore */ }
  }

  stop() {
    this._running = false;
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
    this.userScale = Math.max(0.4, Math.min(2.5, factor));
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
  }

  async start(video, root, { sceneRenderer = null } = {}) {
    this.videoElement = video;
    this._sceneRoot = root;
    sceneRenderer?.setExternalRenderActive(false, null);
    sceneRenderer?.resetCameraToDefault?.();
    if (this._sceneRoot) {
      this._sceneRoot.position.set(0, 0, 0);
      this._sceneRoot.visible = true;
    }
    this._applyTransform();

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && video) {
      try {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        video.playsInline = true;
        video.muted = true;
        video.srcObject = this.mediaStream;
        await video.play();
      } catch {
        // Если камера недоступна (напр. ПК без камеры), 3D-арена работает поверх морского градиента
        this.mediaStream = null;
      }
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
    this.boardYaw += dx * 0.006;
    this.boardPitch = Math.max(-0.35, Math.min(1.15, this.boardPitch + dy * 0.006));
    if (pinch) {
      this.boardScale = Math.max(0.4, Math.min(2.5, this.boardScale + pinch * 0.003));
    }
    this._applyTransform();
  }

  setScale(factor) {
    this.boardScale = Math.max(0.4, Math.min(2.5, factor));
    this._applyTransform();
    return this.boardScale;
  }

  getScale() {
    return this.boardScale;
  }

  stop() {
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
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
    this.surfaceTracker.onTrackingChange((ok) => cb(this.currentMode, ok, this.lastError));
    this.pseudoTracker.onTrackingChange((ok) => cb(this.currentMode, ok, this.lastError));
  }

  async initAuto(video, root, ctx = {}) {
    this._video = video;
    this._root = root;
    this._ctx = ctx;
    this.lastError = '';
    try {
      await this.switchMode(ArMode.SURFACE_AR);
      this.isSurfaceAvailable = true;
    } catch (err) {
      this.isSurfaceAvailable = false;
      this.lastError = err?.message || 'SLAM недоступен';
      console.warn('[8thWall SLAM fallback]', err);
      await this.fallbackToPseudoAr();
    }
    return this.currentMode;
  }

  async switchMode(mode) {
    if (this.activeStrategy) {
      this.activeStrategy.stop();
    }
    if (mode === ArMode.SURFACE_AR) {
      this.lastError = '';
    }
    const next = mode === ArMode.SURFACE_AR ? this.surfaceTracker : this.pseudoTracker;
    await next.start(this._video, this._root, this._ctx);
    this.activeStrategy = next;
    this.currentMode = next.getMode();
    this._listeners.forEach((cb) => cb(this.currentMode, this.isTracking(), this.lastError));
  }

  async fallbackToPseudoAr() {
    await this.switchMode(ArMode.PSEUDO_AR);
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
    const clamped = Math.max(0.4, Math.min(2.5, factor));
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
