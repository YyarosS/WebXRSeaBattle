export const ArMode = Object.freeze({
  MARKER_AR: 'MARKER_AR',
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
 * Трекинг физического изображения-маркера через MindAR.
 */
export class MindArMarkerTracker extends IArTrackingStrategy {
  constructor(markerFileUrl = './assets/targets.mind') {
    super();
    this.mindarThree = null;
    this.markerFileUrl = markerFileUrl;
    this.anchor = null;
    this._mindarContainer = null;
    this._sceneRenderer = null;
    this._sceneRoot = null;
    this._baseScale = 0.32;
    this.userScale = 1;
    this._tracking = false;
    this._listeners = [];
  }

  async _markerExists() {
    if (typeof fetch !== 'function') return false;
    try {
      const res = await fetch(this.markerFileUrl, { method: 'HEAD' });
      return res.ok;
    } catch {
      return false;
    }
  }

  async _loadMindArCtor() {
    if (typeof window !== 'undefined' && window.MINDAR?.IMAGE?.MindARThree) {
      return window.MINDAR.IMAGE.MindARThree;
    }
    try {
      const mod = await import('mindar-image-three');
      return mod.MindARThree || null;
    } catch {
      return null;
    }
  }

  async start(video, root, { THREE = null, sceneRenderer = null } = {}) {
    const MindARThree = await this._loadMindArCtor();
    const hasMarker = await this._markerExists();
    if (!MindARThree || !hasMarker || !video?.parentElement) {
      throw new Error('MindAR или файл маркера (.mind) недоступен');
    }

    this._sceneRenderer = sceneRenderer;
    const hostEl = video.parentElement;
    const container = document.createElement('div');
    container.className = 'mindar-layer';
    hostEl.appendChild(container);
    this._mindarContainer = container;

    this.mindarThree = new MindARThree({
      container,
      imageTargetSrc: this.markerFileUrl,
    });
    const { renderer, scene, camera } = this.mindarThree;

    // Освещение в сцене MindAR — без него MeshStandardMaterial на 3D-моделях будет чёрным
    if (THREE) {
      const hemi = new THREE.HemisphereLight(0xdaf7ff, 0x1a2844, 1.2);
      const dir = new THREE.DirectionalLight(0xffffff, 1.35);
      dir.position.set(2, 4, 3);
      scene.add(hemi, dir);
    }

    const anchorObj = this.mindarThree.addAnchor(0);
    this.anchor = anchorObj.group;
    this._sceneRoot = root;

    if (root) {
      root.position.set(0, 0, 0);
      root.scale.setScalar(this._baseScale * this.userScale);
      // Поля лежат в плоскости XZ: без поворота по X они горизонтальны при трекинге вертикального маркера
      root.rotation.set(0, 0, 0);
      this.anchor.add(root);
    }

    anchorObj.onTargetFound = () => {
      this._tracking = true;
      this._listeners.forEach((cb) => cb(true));
    };
    anchorObj.onTargetLost = () => {
      this._tracking = false;
      this._listeners.forEach((cb) => cb(false));
    };

    try {
      await this.mindarThree.start();
    } catch (err) {
      this.stop();
      throw err;
    }

    this._sceneRenderer?.setExternalRenderActive(true, camera);
    renderer.setAnimationLoop(() => {
      renderer.render(scene, camera);
    });
  }

  stop() {
    if (this.mindarThree) {
      try {
        this.mindarThree.renderer?.setAnimationLoop(null);
        this.mindarThree.stop();
      } catch { /* ignore */ }
      this.mindarThree = null;
    }
    if (this._mindarContainer?.parentElement) {
      this._mindarContainer.parentElement.removeChild(this._mindarContainer);
    }
    this._mindarContainer = null;
    this._sceneRenderer?.setExternalRenderActive(false, null);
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
    return ArMode.MARKER_AR;
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
  }
}

/**
 * Резервный режим псевдо-AR: видеопоток камеры через getUserMedia
 * + управление ориентацией и масштабом 3D-поля жестами при отсутствии маркера.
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
    this._applyTransform();

    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && video) {
      try {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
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
    this._sceneRoot.rotation.x = this.boardPitch;
    this._sceneRoot.rotation.y = this.boardYaw;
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
 * Контроллер переключения стратегий AR / псевдо-AR (ArModeController).
 */
export class ArModeController {
  constructor(markerTracker = new MindArMarkerTracker(), pseudoTracker = new PseudoArCameraTracker()) {
    this.markerTracker = markerTracker;
    this.pseudoTracker = pseudoTracker;
    this.activeStrategy = null;
    this.currentMode = ArMode.PSEUDO_AR;
    this.isMarkerAvailable = false;
    this._video = null;
    this._root = null;
    this._ctx = {};
    this._listeners = [];
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
    this.markerTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
    this.pseudoTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
  }

  async initAuto(video, root, ctx = {}) {
    this._video = video;
    this._root = root;
    this._ctx = ctx;
    try {
      await this.switchMode(ArMode.MARKER_AR);
      this.isMarkerAvailable = true;
    } catch {
      this.isMarkerAvailable = false;
      await this.fallbackToPseudoAr();
    }
    return this.currentMode;
  }

  async switchMode(mode) {
    if (this.activeStrategy) {
      this.activeStrategy.stop();
    }
    const next = mode === ArMode.MARKER_AR ? this.markerTracker : this.pseudoTracker;
    await next.start(this._video, this._root, this._ctx);
    this.activeStrategy = next;
    this.currentMode = next.getMode();
    this._listeners.forEach((cb) => cb(this.currentMode, this.isTracking()));
  }

  async fallbackToPseudoAr() {
    await this.switchMode(ArMode.PSEUDO_AR);
  }

  getMode() {
    return this.currentMode;
  }

  isTracking() {
    return this.activeStrategy ? this.activeStrategy.isTracking() : false;
  }

  setScale(factor) {
    const clamped = Math.max(0.4, Math.min(2.5, factor));
    this.markerTracker.userScale = clamped;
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
    return this.markerTracker.userScale;
  }
}
