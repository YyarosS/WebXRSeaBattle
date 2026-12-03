export const ArMode = Object.freeze({
  MARKER_AR: 'MARKER_AR',
  PSEUDO_AR: 'PSEUDO_AR',
});

export class IArTrackingStrategy {
  async start(_video, _root) { throw new Error('Not implemented'); }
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

  async start(video, root) {
    const MindARThree = await this._loadMindArCtor();
    const hasMarker = await this._markerExists();
    if (!MindARThree || !hasMarker || !video?.parentElement) {
      throw new Error('MindAR или файл маркера (.mind) недоступен');
    }

    this.mindarThree = new MindARThree({
      container: video.parentElement,
      imageTargetSrc: this.markerFileUrl,
    });
    const { renderer, scene, camera } = this.mindarThree;
    const anchorObj = this.mindarThree.addAnchor(0);
    this.anchor = anchorObj.group;

    if (root) {
      root.scale.setScalar(0.35);
      root.rotation.set(Math.PI / 2, 0, 0);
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

    await this.mindarThree.start();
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
    this._tracking = false;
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
    this.boardPitch = 0.45;
    this.boardYaw = 0;
    this.boardScale = 1;
    this._sceneRoot = null;
    this._tracking = false;
    this._listeners = [];
  }

  async start(video, root) {
    this.videoElement = video;
    this._sceneRoot = root;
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
        // Если камера недоступна (напр. ПК без камеры), 3D-поле всё равно работает поверх фона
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
    this.boardPitch = Math.max(-0.2, Math.min(1.25, this.boardPitch + dy * 0.006));
    if (pinch) {
      this.boardScale = Math.max(0.5, Math.min(2.0, this.boardScale + pinch * 0.003));
    }
    this._applyTransform();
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
    this._listeners = [];
  }

  onTrackingChange(cb) {
    this._listeners.push(cb);
    this.markerTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
    this.pseudoTracker.onTrackingChange((ok) => cb(this.currentMode, ok));
  }

  async initAuto(video, root) {
    this._video = video;
    this._root = root;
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
    await next.start(this._video, this._root);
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
}
