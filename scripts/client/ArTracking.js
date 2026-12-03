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

function resize2cover(srcW, srcH, dstW, dstH) {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const width = Math.round(srcW * scale);
  const height = Math.round(srcH * scale);
  const x = Math.round((dstW - width) * 0.5);
  const y = Math.round((dstH - height) * 0.5);
  return { x, y, width, height };
}

/**
 * Безмаркерный SLAM-трекинг поверхностей (стол/пол) через AlvaAR (WebAssembly).
 * Работает в iOS Safari и Android Chrome без установки приложений.
 */
export class AlvaArSurfaceTracker extends IArTrackingStrategy {
  constructor() {
    super();
    this.alva = null;
    this.applyPose = null;
    this.mediaStream = null;
    this.videoElement = null;
    this._sceneRenderer = null;
    this._sceneRoot = null;
    this._planeAnchor = null;
    this._procCanvas = null;
    this._procCtx = null;
    this._pointsCanvas = null;
    this._pointsCtx = null;
    this._rafId = null;
    this._running = false;
    this._planeAnchored = false;
    this._tracking = false;
    this._lastFrameTime = 0;
    this._baseScale = 0.25;
    this.userScale = 1;
    this._listeners = [];
  }

  async _loadAlvaModules() {
    const [{ AlvaAR }, { AlvaARConnectorTHREE }] = await Promise.all([
      import('../vendor/alva-ar/alva_ar.js'),
      import('../vendor/alva-ar/alva_ar_three.js'),
    ]);
    return { AlvaAR, AlvaARConnectorTHREE };
  }

  async start(video, root, { THREE = null, sceneRenderer = null } = {}) {
    if (!video || !THREE || !sceneRenderer?.scene || !sceneRenderer?.camera) {
      throw new Error('AlvaAR: отсутствует видеопоток или 3D-сцена');
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Камера недоступна в текущем браузере');
    }

    this.videoElement = video;
    this._sceneRenderer = sceneRenderer;
    this._sceneRoot = root;
    this._planeAnchored = false;
    this._tracking = false;

    const { AlvaAR, AlvaARConnectorTHREE } = await this._loadAlvaModules();
    this.applyPose = AlvaARConnectorTHREE.Initialize(THREE);

    // Запускаем тыловую камеру
    this.mediaStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
    video.playsInline = true;
    video.muted = true;
    video.srcObject = this.mediaStream;
    await video.play();

    if (!video.videoWidth || !video.videoHeight) {
      await new Promise((resolve) => {
        video.addEventListener('loadedmetadata', resolve, { once: true });
      });
    }

    // Расчёт разрешения для быстрого SLAM на мобильных (до 480 px по большей стороне)
    const hostEl = video.parentElement;
    const viewW = hostEl?.clientWidth || window.innerWidth || 640;
    const viewH = hostEl?.clientHeight || window.innerHeight || 480;
    const maxDim = 480;
    const downScale = Math.min(1, maxDim / Math.max(viewW, viewH));
    const procW = Math.max(160, Math.round(viewW * downScale));
    const procH = Math.max(160, Math.round(viewH * downScale));

    this._procCanvas = document.createElement('canvas');
    this._procCanvas.width = procW;
    this._procCanvas.height = procH;
    this._procCtx = this._procCanvas.getContext('2d', { alpha: false, willReadFrequently: true });

    // Полупрозрачный слой для отображения ключевых точек SLAM при поиске поверхности
    if (hostEl) {
      const ptsCanvas = document.createElement('canvas');
      ptsCanvas.className = 'alva-points-canvas';
      ptsCanvas.width = procW;
      ptsCanvas.height = procH;
      hostEl.appendChild(ptsCanvas);
      this._pointsCanvas = ptsCanvas;
      this._pointsCtx = ptsCanvas.getContext('2d');
    }

    this.alva = await AlvaAR.Initialize(procW, procH);

    // Настраиваем камеру Three.js под AlvaAR
    const camera = sceneRenderer.camera;
    camera.fov = 60;
    camera.near = 0.01;
    camera.far = 1000;
    camera.rotation.reorder('YXZ');
    camera.updateProjectionMatrix();
    sceneRenderer.setExternalRenderActive(false, null);

    // Якорь плоскости: у AlvaAR плоскость лежит в локальной XY, нормаль — +Z;
    // поворачиваем sceneRoot на +90° по X, чтобы поля (XZ) легли на плоскость стола.
    this._planeAnchor = new THREE.Group();
    this._planeAnchor.visible = false;
    sceneRenderer.scene.add(this._planeAnchor);

    if (root) {
      root.position.set(0, 0, 0);
      root.rotation.set(Math.PI / 2, 0, 0);
      root.scale.setScalar(this._baseScale * this.userScale);
      root.visible = true;
      this._planeAnchor.add(root);
    }

    this._running = true;
    this._lastFrameTime = 0;

    const crop = resize2cover(video.videoWidth, video.videoHeight, procW, procH);
    const frameIntervalMs = 1000 / 30;

    const tick = (now) => {
      if (!this._running) return;
      this._rafId = requestAnimationFrame(tick);

      if (document.hidden || video.readyState < 2) return;
      if (now - this._lastFrameTime < frameIntervalMs) return;
      this._lastFrameTime = now;

      this._procCtx.drawImage(
        video,
        0, 0, video.videoWidth, video.videoHeight,
        crop.x, crop.y, crop.width, crop.height,
      );
      const imageData = this._procCtx.getImageData(0, 0, procW, procH);
      const pose = this.alva.findCameraPose(imageData);

      if (pose) {
        this._clearPointsOverlay();
        this.applyPose(pose, camera.quaternion, camera.position);

        if (!this._planeAnchored) {
          const planePose = this.alva.findPlane();
          if (planePose) {
            this.applyPose(planePose, this._planeAnchor.quaternion, this._planeAnchor.position);
            this._planeAnchored = true;
            this._planeAnchor.visible = true;
            this._setTracking(true);
          }
        } else {
          this._planeAnchor.visible = true;
          this._setTracking(true);
        }
      } else {
        if (this._planeAnchor) {
          this._planeAnchor.visible = false;
        }
        this._setTracking(false);
        this._drawFeaturePoints(this.alva.getFramePoints());
      }
    };

    this._rafId = requestAnimationFrame(tick);
  }

  _setTracking(next) {
    if (this._tracking === next) return;
    this._tracking = next;
    this._listeners.forEach((cb) => cb(next));
  }

  _clearPointsOverlay() {
    if (!this._pointsCtx || !this._pointsCanvas) return;
    this._pointsCtx.clearRect(0, 0, this._pointsCanvas.width, this._pointsCanvas.height);
  }

  _drawFeaturePoints(dots) {
    if (!this._pointsCtx || !this._pointsCanvas) return;
    const ctx = this._pointsCtx;
    ctx.clearRect(0, 0, this._pointsCanvas.width, this._pointsCanvas.height);
    if (!dots || dots.length === 0) return;
    ctx.fillStyle = 'rgba(101, 221, 214, 0.85)';
    for (const p of dots) {
      ctx.fillRect(p.x - 1, p.y - 1, 3, 3);
    }
  }

  resetSurface() {
    this._planeAnchored = false;
    if (this._planeAnchor) {
      this._planeAnchor.visible = false;
    }
    try {
      this.alva?.reset();
    } catch { /* ignore */ }
    this._setTracking(false);
  }

  stop() {
    this._running = false;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
    }
    if (this._pointsCanvas?.parentElement) {
      this._pointsCanvas.parentElement.removeChild(this._pointsCanvas);
    }
    this._pointsCanvas = null;
    this._pointsCtx = null;
    this._procCanvas = null;
    this._procCtx = null;

    if (this._sceneRoot && this._sceneRenderer?.scene) {
      this._sceneRenderer.scene.add(this._sceneRoot);
      this._sceneRoot.position.set(0, 0, 0);
      this._sceneRoot.rotation.set(0, 0, 0);
      this._sceneRoot.scale.setScalar(1);
      this._sceneRoot.visible = true;
    }
    if (this._planeAnchor && this._sceneRenderer?.scene) {
      this._sceneRenderer.scene.remove(this._planeAnchor);
    }
    this._planeAnchor = null;
    this._sceneRenderer?.resetCameraToDefault?.();
    this.alva = null;
    this._planeAnchored = false;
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
 * Контроллер переключения стратегий AR (AlvaAR) / псевдо-AR.
 */
export class ArModeController {
  constructor(surfaceTracker = new AlvaArSurfaceTracker(), pseudoTracker = new PseudoArCameraTracker()) {
    this.surfaceTracker = surfaceTracker;
    this.pseudoTracker = pseudoTracker;
    this.activeStrategy = null;
    this.currentMode = ArMode.PSEUDO_AR;
    this.isSurfaceAvailable = false;
    this._video = null;
    this._root = null;
    this._ctx = {};
    this._listeners = [];
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
    this.surfaceTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
    this.pseudoTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
  }

  async initAuto(video, root, ctx = {}) {
    this._video = video;
    this._root = root;
    this._ctx = ctx;
    try {
      await this.switchMode(ArMode.SURFACE_AR);
      this.isSurfaceAvailable = true;
    } catch {
      this.isSurfaceAvailable = false;
      await this.fallbackToPseudoAr();
    }
    return this.currentMode;
  }

  async switchMode(mode) {
    if (this.activeStrategy) {
      this.activeStrategy.stop();
    }
    const next = mode === ArMode.SURFACE_AR ? this.surfaceTracker : this.pseudoTracker;
    await next.start(this._video, this._root, this._ctx);
    this.activeStrategy = next;
    this.currentMode = next.getMode();
    this._listeners.forEach((cb) => cb(this.currentMode, this.isTracking()));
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
