import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CellState, GamePhase, Orientation, ShotOutcome } from '../scripts/game/enums.js';
import { Ship } from '../scripts/game/Ship.js';
import { ShotResult } from '../scripts/game/ShotResult.js';
import { BattleOutcome, MessageType } from '../scripts/server/enums.js';
import { IPeerTransport } from '../scripts/server/IPeerTransport.js';
import { HostGameSession } from '../scripts/server/HostGameSession.js';
import { LocalFileHistoryRepository } from '../scripts/server/BattleHistoryRepository.js';
import {
  IGameSessionClient,
  LocalHostClientAdapter,
  PeerSessionClient,
} from '../scripts/client/IGameSessionClient.js';
import { GridRaycaster } from '../scripts/client/GridRaycaster.js';
import { ShipModelLoader } from '../scripts/client/ShipModelLoader.js';
import { BattleSceneRenderer } from '../scripts/client/BattleSceneRenderer.js';
import {
  MIN_AR_SCALE,
  MAX_AR_SCALE,
  ArMode,
  scaleToDisplayPercent,
  displayPercentToScale,
  requestMotionPermissions,
  IArTrackingStrategy,
  EighthWallSurfaceTracker,
  PseudoArCameraTracker,
  ArModeController,
} from '../scripts/client/ArTracking.js';
import { HudView } from '../scripts/client/HudView.js';
import { AppController } from '../scripts/client/AppController.js';

function makeMockElement(tag = 'div', id = '') {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    href: '',
    disabled: false,
    type: '',
    style: {},
    dataset: {},
    children: [],
    parentElement: null,
    clientWidth: 800,
    clientHeight: 600,
    classList: {
      add(...cs) { cs.forEach((c) => classes.add(c)); },
      remove(...cs) { cs.forEach((c) => classes.delete(c)); },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) { this[k] = v; },
    appendChild(child) {
      child.parentElement = el;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) this.children.splice(idx, 1);
      child.parentElement = null;
      return child;
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent(ev, payload = {}) {
      (listeners.get(ev) || []).forEach((fn) => fn(payload));
    },
    querySelectorAll(sel) {
      const clsNames = sel.split(',').map((s) => s.trim().replace(/^\./, ''));
      return this.children.filter((c) => clsNames.some((n) => c.classList.contains(n)));
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 312, bottom: 312, width: 312, height: 312 };
    },
    focus() {},
  };
  return el;
}

function makeMockDocument() {
  const byId = new Map();
  const ids = [
    'screen-menu', 'screen-placement', 'screen-game',
    'input-nickname', 'btn-create-room', 'btn-show-join', 'btn-join-battle', 'btn-open-history',
    'join-panel', 'input-session-code', 'join-error',
    'btn-back-menu', 'session-code-block', 'session-code-value', 'btn-share-code',
    'placement-grid', 'placement-dock', 'btn-auto-place', 'btn-rotate-ship', 'btn-clear-board',
    'placement-hint', 'placement-self-card', 'placement-self-name', 'opponent-card', 'opponent-status', 'btn-ready',
    'ar-video', 'ar-canvas-container', 'player-card-self', 'player-name-self',
    'player-card-opponent', 'player-name-opponent', 'btn-reset-surface', 'btn-toggle-ar',
    'btn-scale-down', 'btn-scale-up', 'range-ar-scale', 'ar-scale-value', 'btn-game-exit',
    'modal-summary', 'summary-title', 'summary-details', 'btn-rematch', 'btn-summary-menu',
    'modal-history', 'history-table-body', 'btn-export-history', 'input-import-history', 'btn-close-history',
    'modal-share', 'share-modal-code', 'share-link-telegram', 'share-link-whatsapp', 'share-link-vk',
    'share-btn-discord', 'btn-copy-share-code', 'btn-close-share', 'share-feedback',
    'modal-notice', 'notice-modal-title', 'notice-modal-message', 'btn-close-notice',
  ];
  for (const id of ids) byId.set(id, makeMockElement('div', id));
  const body = makeMockElement('body');
  return {
    body,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) { return makeMockElement(tag); },
  };
}

function makeMockThree() {
  class Vector2 {
    constructor(x = 0, y = 0) { this.x = x; this.y = y; }
  }
  class Vector3 {
    constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
    set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
    setScalar(s) { this.x = s; this.y = s; this.z = s; return this; }
    copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
    lerpVectors(a, b, u) {
      this.x = a.x + (b.x - a.x) * u;
      this.y = a.y + (b.y - a.y) * u;
      this.z = a.z + (b.z - a.z) * u;
      return this;
    }
    applyQuaternion() { return this; }
    normalize() { return this; }
  }
  class Color {
    constructor(hex = 0xffffff) { this.hex = hex; }
    clone() { return new Color(this.hex); }
    multiplyScalar() { return this; }
    lerp() { return this; }
    setHex(h) { this.hex = h; return this; }
  }
  class Object3D {
    constructor() {
      this.position = new Vector3();
      this.rotation = new Vector3();
      this.scale = new Vector3(1, 1, 1);
      this.quaternion = {};
      this.visible = true;
      this.children = [];
      this.parent = null;
      this.userData = {};
    }
    add(...objs) {
      objs.forEach((o) => { o.parent = this; this.children.push(o); });
    }
    remove(obj) {
      const i = this.children.indexOf(obj);
      if (i !== -1) this.children.splice(i, 1);
      obj.parent = null;
    }
    traverse(fn) {
      fn(this);
      this.children.forEach((c) => c.traverse(fn));
    }
    clone() {
      const c = new Object3D();
      c.isMesh = this.isMesh;
      c.geometry = this.geometry;
      c.material = this.material;
      c.children = this.children.map((ch) => ch.clone());
      return c;
    }
    updateMatrixWorld() {}
    getWorldPosition(out) { out.copy(this.position); return out; }
    lookAt() {}
  }
  class Group extends Object3D {}
  class Scene extends Object3D {}
  class Mesh extends Object3D {
    constructor(geom, mat) { super(); this.isMesh = true; this.geometry = geom; this.material = mat; }
  }
  class PerspectiveCamera extends Object3D {
    constructor(fov, aspect, near, far) { super(); this.fov = fov; this.aspect = aspect; this.near = near; this.far = far; }
    updateProjectionMatrix() {}
  }
  class Box3 {
    constructor() { this.min = new Vector3(-0.5, 0, -1); this.max = new Vector3(0.5, 0.5, 1); }
    setFromObject() { return this; }
    getSize(out) { out.set(1, 0.5, 2); return out; }
    getCenter(out) { out.set(0, 0.25, 0); return out; }
  }
  class Raycaster {
    constructor() { this._hits = []; }
    setFromCamera(pointer, camera) { this.lastPointer = { x: pointer.x, y: pointer.y }; this.lastCamera = camera; }
    intersectObjects(targets) { return this._hits.length ? this._hits : (targets[0]?.__hit ? [{ object: targets[0] }] : []); }
  }
  class Material {
    constructor(opts = {}) { Object.assign(this, opts); if (opts.color !== undefined) this.color = new Color(opts.color); }
    clone() { return new Material({ ...this }); }
  }
  class WebGLRenderer {
    constructor() { this.domElement = makeMockElement('canvas'); this.outputColorSpace = null; }
    setSize() {}
    setPixelRatio() {}
    render() {}
    dispose() { this.disposed = true; }
  }
  return {
    Vector2, Vector3, Color, Group, Scene, Mesh, PerspectiveCamera, Box3, Raycaster, WebGLRenderer,
    BoxGeometry: class {}, RingGeometry: class {}, TorusGeometry: class {}, ConeGeometry: class {}, SphereGeometry: class {},
    MeshStandardMaterial: Material,
    MeshBasicMaterial: Material,
    HemisphereLight: class extends Object3D {},
    DirectionalLight: class extends Object3D {},
    DoubleSide: 2,
    SRGBColorSpace: 'srgb',
  };
}

class MockTransport extends IPeerTransport {
  constructor() {
    super();
    this.sent = [];
    this.closed = false;
    this._msgHandlers = [];
    this._discHandlers = [];
  }
  async host() {}
  async connect() {}
  send(peerId, msg) { this.sent.push({ peerId, msg }); }
  onMessage(cb) { this._msgHandlers.push(cb); }
  onDisconnect(cb) { this._discHandlers.push(cb); }
  close() { this.closed = true; }
  emitMessage(peerId, msg) { this._msgHandlers.forEach((cb) => cb(peerId, msg)); }
  emitDisconnect(peerId) { this._discHandlers.forEach((cb) => cb(peerId)); }
}

describe('IGameSessionClient, LocalHostClientAdapter & PeerSessionClient', () => {
  it('base IGameSessionClient throws Not implemented', async () => {
    const c = new IGameSessionClient();
    await assert.rejects(() => c.connect('A', 'B'), /Not implemented/);
    assert.throws(() => c.submitFleet([]), /Not implemented/);
    assert.throws(() => c.setReady(true), /Not implemented/);
    assert.throws(() => c.fireShot({ x: 0, y: 0 }), /Not implemented/);
    assert.throws(() => c.requestRematch(), /Not implemented/);
    assert.throws(() => c.onStateUpdate(() => {}), /Not implemented/);
    assert.throws(() => c.onMatchFinished(() => {}), /Not implemented/);
    assert.throws(() => c.onOpponentLeft(() => {}), /Not implemented/);
    assert.throws(() => c.notifyLeaving(), /Not implemented/);
    assert.throws(() => c.disconnect(), /Not implemented/);
  });

  it('LocalHostClientAdapter delegates to HostGameSession', async () => {
    const transport = new MockTransport();
    const session = new HostGameSession({ transport });
    const adapter = new LocalHostClientAdapter(session);
    const states = [];
    adapter.onStateUpdate((v) => states.push(v));
    adapter.onMatchFinished(() => {});
    adapter.onOpponentLeft(() => {});
    const code = await adapter.connect('', 'Captain');
    assert.equal(code.value.length, 6);
    assert.equal(states.length, 1);
    adapter.notifyLeaving();
    adapter.disconnect({ notifyPeer: false });
    assert.equal(transport.closed, true);
  });

  it('PeerSessionClient deduplicates STATE_SNAPSHOT and MATCH_FINISHED and survives historyRepo failure', async () => {
    const transport = new MockTransport();
    const failingRepo = {
      async appendRecord() { throw new Error('storage error'); },
    };
    const client = new PeerSessionClient(transport, failingRepo);
    const states = [];
    const finishes = [];
    const lefts = [];
    client.onStateUpdate((v) => states.push(v));
    client.onMatchFinished((s) => finishes.push(s));
    client.onOpponentLeft((info) => lefts.push(info));

    await client.connect('ABC234', 'Guest');
    // Duplicate snapshot with same stateVersion must be ignored
    await client._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      payload: { view: { stateVersion: 2, phase: GamePhase.PLACEMENT } },
    });
    await client._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      payload: { view: { stateVersion: 2, phase: GamePhase.PLACEMENT } },
    });
    assert.equal(states.length, 1);
    // Join retry timer must be cleared immediately once first snapshot arrives
    assert.equal(client._joinRetryTimer, null);

    // MATCH_FINISHED delivered even if historyRepo throws, and deduplicated on redelivery
    const finishMsg = {
      type: MessageType.MATCH_FINISHED,
      stateVersion: 5,
      payload: { summary: { outcome: BattleOutcome.WIN, opponentNickname: 'Host', localStats: { totalShots: 20, accuracyPercent: 100 } } },
    };
    await client._handleMessage(finishMsg);
    await client._handleMessage(finishMsg);
    assert.equal(finishes.length, 1);

    client.submitFleet([new Ship('s1', 1, { x: 0, y: 0 }, Orientation.HORIZONTAL)]);
    client.setReady(true);
    client.fireShot({ x: 1, y: 2 });
    client.requestRematch();

    await client._handleMessage({ type: MessageType.PLAYER_LEFT, payload: { nickname: 'Host' } });
    assert.equal(lefts.length, 1);

    client.disconnect({ notifyPeer: true });
    assert.equal(transport.closed, true);
  });

  it('PeerSessionClient validates session code, handles JOIN_REJECTED immediately, and ignores foreign sessionCode messages', async () => {
    const transport = new MockTransport();
    let brokerSwitches = 0;
    transport.switchToNextBroker = async () => {
      brokerSwitches += 1;
      return false;
    };
    const client = new PeerSessionClient(transport);

    // Invalid (Cyrillic / empty) code is rejected immediately without network calls
    await assert.rejects(() => client.connect('АБВГДЕ', 'Guest'), /Некорректный код комнаты/);
    await assert.rejects(() => client.connect('   ', 'Guest'), /Некорректный код комнаты/);

    // JOIN_REJECTED from host aborts handshake immediately without switching brokers
    const origSend = transport.send.bind(transport);
    transport.send = (peerId, msg) => {
      origSend(peerId, msg);
      if (msg.type === MessageType.JOIN_REQUEST) {
        queueMicrotask(() => {
          transport.emitMessage(peerId, {
            type: MessageType.JOIN_REJECTED,
            sessionCode: 'ABC234',
            payload: { reason: 'Игра в этой комнате уже началась.' },
          });
        });
      }
    };
    await assert.rejects(
      () => client.connect('ABC234', 'Guest'),
      /Игра в этой комнате уже началась/,
    );
    assert.equal(brokerSwitches, 0);

    // Foreign sessionCode snapshots must be ignored
    const transport2 = new MockTransport();
    const client2 = new PeerSessionClient(transport2);
    const states = [];
    client2.onStateUpdate((v) => states.push(v));
    await client2.connect('ABC234', 'Guest');
    await client2._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      sessionCode: 'ZZZZ99',
      payload: { view: { stateVersion: 1, phase: GamePhase.PLACEMENT } },
    });
    assert.equal(states.length, 0);

    await client2._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      sessionCode: 'ABC234',
      payload: { view: { stateVersion: 1, phase: GamePhase.PLACEMENT } },
    });
    assert.equal(states.length, 1);

    // Messages arriving after disconnect() must be ignored
    client2.disconnect({ notifyPeer: false });
    await client2._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      sessionCode: 'ABC234',
      payload: { view: { stateVersion: 2, phase: GamePhase.BATTLE } },
    });
    assert.equal(states.length, 1);
  });

  it('PeerSessionClient ignores stale stateVersion, switches broker on handshake timeout, and resends JOIN_REQUEST on reconnect', async () => {
    const transport = new MockTransport();
    const reconnectHandlers = [];
    transport.onReconnect = (cb) => reconnectHandlers.push(cb);

    let brokerIdx = 0;
    transport.switchToNextBroker = async () => {
      brokerIdx += 1;
      return brokerIdx === 1;
    };

    const origSend = transport.send.bind(transport);
    transport.send = (peerId, msg) => {
      origSend(peerId, msg);
      // Respond only on the second broker (brokerIdx === 1)
      if (brokerIdx === 1 && msg.type === MessageType.JOIN_REQUEST) {
        queueMicrotask(() => {
          transport.emitMessage(peerId, {
            type: MessageType.STATE_SNAPSHOT,
            sessionCode: 'ABC234',
            payload: { view: { stateVersion: 3, phase: GamePhase.PLACEMENT } },
          });
        });
      }
    };

    const client = new PeerSessionClient(transport);
    // Speed up handshake timeout for unit test
    const origWait = client._waitForHostSnapshot.bind(client);
    client._waitForHostSnapshot = (nick) => origWait(nick, 40);

    const states = [];
    client.onStateUpdate((v) => states.push(v));
    await client.connect('ABC234', 'Guest');

    assert.equal(brokerIdx, 1);
    assert.equal(states.length, 1);
    assert.equal(states[0].stateVersion, 3);

    // Stale snapshot with older stateVersion (2 < 3) must be ignored
    await client._handleMessage({
      type: MessageType.STATE_SNAPSHOT,
      sessionCode: 'ABC234',
      payload: { view: { stateVersion: 2, phase: GamePhase.LOBBY } },
    });
    assert.equal(states.length, 1);

    // Reconnect re-sends JOIN_REQUEST
    const sentBefore = transport.sent.length;
    reconnectHandlers.forEach((cb) => cb());
    assert.equal(transport.sent.length, sentBefore + 1);
    assert.equal(transport.sent[transport.sent.length - 1].msg.type, MessageType.JOIN_REQUEST);

    client.disconnect({ notifyPeer: false });
  });
});

describe('GridRaycaster', () => {
  it('picks cells and guards against zero-dimension viewportRect', () => {
    const THREE = makeMockThree();
    const rc = new GridRaycaster(THREE);
    const mesh = new THREE.Mesh();
    mesh.userData = { x: 4, y: 5 };
    mesh.__hit = true;
    const cam = new THREE.PerspectiveCamera();

    const coord = rc.pickCell(100, 50, cam, [mesh], { left: 0, top: 0, width: 200, height: 100 });
    assert.deepEqual({ x: coord.x, y: coord.y }, { x: 4, y: 5 });

    // Zero width/height must return null instead of NaN pointer
    assert.equal(rc.pickCell(10, 10, cam, [mesh], { left: 0, top: 0, width: 0, height: 100 }), null);
    assert.equal(rc.pickCell(10, 10, cam, [mesh], { left: 0, top: 0, width: 100, height: 0 }), null);
    assert.equal(rc.pickCell(0, 0, null, [mesh]), null);
  });
});

describe('ShipModelLoader', () => {
  it('creates procedural fallback and handles cached models with shader materials lacking .color', () => {
    const THREE = makeMockThree();
    const loader = new ShipModelLoader(THREE, null);
    const ship = new Ship('s1', 3, { x: 0, y: 0 }, Orientation.VERTICAL);

    const fallbackMesh = loader.createShipMesh(ship, 0.22, { sunk: true });
    assert.ok(fallbackMesh);
    assert.equal(fallbackMesh.rotation.y, -Math.PI / 2);

    // Cached model whose material has NO color property (e.g. ShaderMaterial)
    const scene = new THREE.Group();
    const shaderMat = { clone() { return { clone: this.clone }; } };
    const meshNode = new THREE.Mesh({}, shaderMat);
    scene.add(meshNode);
    loader.modelCache.set(3, scene);

    const cloned = loader.createShipMesh(ship, 0.22, { sunk: true, isEnemy: true });
    assert.ok(cloned);

    // Cached model with standard PBR material receives player tint color
    const pbrScene = new THREE.Group();
    const pbrMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0x000000),
    });
    pbrScene.add(new THREE.Mesh({}, pbrMat));
    loader.modelCache.set(2, pbrScene);

    const ownShip = loader.createShipMesh(new Ship('s2', 2, { x: 0, y: 0 }, Orientation.HORIZONTAL), 0.22, { isEnemy: false });
    const enemyShip = loader.createShipMesh(new Ship('s3', 2, { x: 0, y: 0 }, Orientation.HORIZONTAL), 0.22, { isEnemy: true });
    let ownTint = null;
    let enemyTint = null;
    let uiBaseTint = null;
    let hasCamoHook = false;
    ownShip.traverse((n) => {
      if (n.isMesh && n.material?.userData?.camoMaskTint) {
        ownTint = n.material.userData.playerTintHex;
        uiBaseTint = n.material.userData.uiBaseTintHex;
        hasCamoHook = typeof n.material.onBeforeCompile === 'function';
      }
    });
    enemyShip.traverse((n) => {
      if (n.isMesh && n.material?.userData?.camoMaskTint) {
        enemyTint = n.material.userData.playerTintHex;
      }
    });
    assert.equal(ownTint, 0x65ddd6);
    assert.equal(enemyTint, 0xff7043);
    assert.equal(uiBaseTint, 0x463b78);
    assert.equal(hasCamoHook, true);
  });
});

describe('BattleSceneRenderer', () => {
  it('uses result.shooterId for projectile direction and cleans state on dispose', async () => {
    const THREE = makeMockThree();
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = () => 42;
    globalThis.cancelAnimationFrame = () => {};

    try {
      const renderer = new BattleSceneRenderer(THREE, null);
      const container = makeMockElement('div');
      await renderer.init(container);

      const emptyGrid = Array.from({ length: 10 }, () => Array(10).fill(CellState.EMPTY));
      const view = {
        phase: GamePhase.FINISHED,
        selfPlayerId: 'host',
        currentTurnPlayerId: '',
        ownBoardGrid: emptyGrid,
        trackingGrid: emptyGrid,
        ownShips: [new Ship('s1', 1, { x: 0, y: 0 }, Orientation.HORIZONTAL).toJSON()],
        sunkOpponentShips: [],
      };
      renderer.renderState(view);

      // Zero-size ship must NOT be treated as sunk
      assert.equal(renderer._isShipSunkOnGrid({ size: 0, origin: { x: 0, y: 0 }, orientation: Orientation.HORIZONTAL }, emptyGrid), false);

      // Shot by host on game-over (where currentTurnPlayerId is '') must fly from ownTargetZ to enemyTargetZ
      renderer.playShotEffect(
        new ShotResult({ shooterId: 'host', coord: { x: 2, y: 3 }, outcome: ShotOutcome.SUNK, isGameOver: true }),
        view,
      );
      assert.equal(renderer._projectiles.length, 1);
      assert.equal(renderer._projectiles[0].start.z, renderer._ownTargetZ);

      // INVALID shot must NOT spawn projectile
      renderer.playShotEffect(
        new ShotResult({ shooterId: 'host', coord: { x: 2, y: 3 }, outcome: ShotOutcome.INVALID }),
        view,
      );
      assert.equal(renderer._projectiles.length, 1);

      renderer.setHoverCell({ x: 3, y: 4 });
      assert.equal(renderer._hoverReticle.visible, true);
      renderer.setHoverCell(null);
      assert.equal(renderer._hoverReticle.visible, false);

      renderer.resize(400, 300);
      renderer.resetCameraToDefault();
      renderer.dispose();
      assert.equal(renderer._projectiles.length, 0);
      assert.equal(renderer._lastView, null);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancel;
    }
  });

  it('applies loaded water shader surface to both boards and animates UV offsets and wave vertices', async () => {
    const THREE = makeMockThree();
    THREE.RepeatWrapping = 1000;
    const prevRaf = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = () => 43;
    globalThis.cancelAnimationFrame = () => {};

    const makeTex = () => ({
      wrapS: 0,
      wrapT: 0,
      needsUpdate: false,
      repeat: { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } },
      offset: { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } },
      clone() { return makeTex(); },
    });

    class MockWaterLoader {
      load(url, onLoad) {
        if (url.includes('water_surface.glb')) {
          const scene = new THREE.Group();
          const geom = {
            attributes: { position: { array: new Float32Array([0, 0, 0, 1, 0, 1]), needsUpdate: false } },
            clone() {
              return {
                attributes: { position: { array: Float32Array.from(this.attributes.position.array), needsUpdate: false } },
                clone: this.clone,
              };
            },
          };
          const mat = new THREE.MeshStandardMaterial({
            map: makeTex(),
            normalMap: makeTex(),
            roughnessMap: makeTex(),
            normalScale: { x: 1, y: 1, set(x, y) { this.x = x; this.y = y; } },
          });
          scene.add(new THREE.Mesh(geom, mat));
          onLoad({ scene });
          return;
        }
        onLoad({ scene: new THREE.Group() });
      }
    }

    try {
      const renderer = new BattleSceneRenderer(THREE, MockWaterLoader);
      const container = makeMockElement('div');
      await renderer.init(container);
      await renderer.modelLoader.preloadModels();

      assert.equal(renderer._waterSurfaces.length, 2);
      const primary = renderer._waterSurfaces[0].primary;
      assert.equal(primary.materials.length, 1);
      assert.equal(primary.materials[0].normalMap.wrapS, THREE.RepeatWrapping);

      renderer._tickAnimations(1.5);
      assert.notEqual(primary.materials[0].normalMap.offset.x, 0);
      assert.equal(primary.waveMeshes[0].posAttr.needsUpdate, true);

      renderer.dispose();
      assert.equal(renderer._waterSurfaces.length, 0);
      assert.equal(renderer._waterMounts.length, 0);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
      globalThis.cancelAnimationFrame = prevCancel;
    }
  });
});

describe('ArTracking', () => {
  it('handles scale conversions safely with NaN, strategies, and ArModeController active strategy filtering', async () => {
    assert.equal(scaleToDisplayPercent(MIN_AR_SCALE), 0);
    assert.equal(scaleToDisplayPercent(MAX_AR_SCALE), 100);
    assert.equal(Number.isFinite(scaleToDisplayPercent(NaN)), true);
    assert.equal(displayPercentToScale(0), MIN_AR_SCALE);
    assert.equal(displayPercentToScale(100), MAX_AR_SCALE);
    requestMotionPermissions();

    const base = new IArTrackingStrategy();
    await assert.rejects(() => base.start(), /Not implemented/);
    assert.throws(() => base.stop(), /Not implemented/);
    assert.throws(() => base.isTracking(), /Not implemented/);
    assert.throws(() => base.getMode(), /Not implemented/);
    assert.throws(() => base.onTrackingChange(() => {}), /Not implemented/);

    const surface = new EighthWallSurfaceTracker();
    assert.equal(surface.setScale(NaN), 1);
    assert.equal(surface.getScale(), 1);
    assert.equal(surface.getMode(), ArMode.SURFACE_AR);

    const pseudo = new PseudoArCameraTracker();
    assert.equal(pseudo.setScale(NaN), 1);
    await pseudo.start(null, null);
    assert.equal(pseudo.isTracking(), true);
    pseudo.handleGesture(10, 5, 2);
    pseudo.handleGesture(NaN, NaN, NaN);
    assert.equal(Number.isFinite(pseudo.boardYaw), true);
    assert.equal(Number.isFinite(pseudo.boardPitch), true);
    assert.equal(Number.isFinite(pseudo.boardScale), true);
    assert.equal(pseudo.getMode(), ArMode.PSEUDO_AR);
    pseudo.stop();
    assert.equal(pseudo.isTracking(), false);

    // ArModeController ignores stale tracking events from inactive strategy
    const controller = new ArModeController(surface, pseudo);
    const events = [];
    controller.onTrackingChange((mode, ok) => events.push({ mode, ok }));
    await controller.switchMode(ArMode.PSEUDO_AR);
    const countAfterSwitch = events.length;
    surface._setTracking(true); // inactive strategy emits event
    assert.equal(events.length, countAfterSwitch);

    assert.equal(Number.isFinite(controller.setScale(NaN)), true);
    controller.adjustScale(0.2);
    assert.ok(controller.getScale() > 1);
  });

  it('restores anchor distance after board leaves and re-enters camera view under SLAM drift', () => {
    const THREE = makeMockThree();
    const surface = new EighthWallSurfaceTracker();
    const root = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);

    surface._THREE = THREE;
    surface._sceneRoot = root;
    surface.userScale = 1.2;

    // Исходное размещение: камера в (0, 1.15, 0), поле на расстоянии 1.5
    camera.position.set(0, 1.15, 0);
    root.position.set(0, 0, -0.96);
    root.scale.setScalar(surface._baseScale * surface.userScale);
    const initialDist = Math.hypot(
      root.position.x - camera.position.x,
      root.position.y - camera.position.y,
      root.position.z - camera.position.z,
    );
    surface._anchorDist = initialDist;
    surface._prevTrackingNormal = true;

    let visible = true;
    let centered = true;
    surface._evaluateRootVisibility = () => ({ anyVisible: visible, centerCentered: centered });

    // Стабильный кадр в центре — дистанция сохраняется
    surface._stabilizeRootDistance(camera, true);
    assert.ok(Math.abs(surface._anchorDist - initialDist) < 1e-6);

    // Камеру отвели в сторону: поле полностью вне кадра, SLAM уводит позицию камеры далеко назад
    visible = false;
    centered = false;
    camera.position.set(0, 2.4, 2.2);
    surface._stabilizeRootDistance(camera, true);
    assert.equal(surface._wasOutOfView, true);
    assert.ok(Math.abs(surface._anchorDist - initialDist) < 1e-6);

    // Камеру вернули обратно на поле — дистанция должна восстановиться к initialDist, scale неизменен
    visible = true;
    centered = true;
    surface._stabilizeRootDistance(camera, true);
    const restoredDist = Math.hypot(
      root.position.x - camera.position.x,
      root.position.y - camera.position.y,
      root.position.z - camera.position.z,
    );
    assert.ok(Math.abs(restoredDist - initialDist) < 1e-4);
    assert.ok(Math.abs(root.scale.x - surface._baseScale * surface.userScale) < 1e-6);
  });
});

describe('HudView', () => {
  it('renders screens, escapes HTML in summary & history (XSS protection), and handles missing oppStatus', () => {
    const doc = makeMockDocument();
    const hud = new HudView(doc);

    hud.setScreen('placement');
    assert.equal(hud.currentScreen, 'placement');
    hud.showError('err');
    assert.equal(hud.els.joinError.textContent, 'err');
    hud.setHistoryVisible(true);
    hud.openShareModal('ABC234', 'https://ex.com/?code=ABC234', 'Join');
    hud.hideShareModal();
    hud.showNotice('Title', 'Msg');
    hud.hideNotice();

    // Missing oppStatus must not throw
    hud.renderLobby('ABC234', null, 'Me');
    assert.equal(hud.els.opponentCard.dataset.state, 'empty');

    // XSS payload in opponentNickname must be escaped
    hud.renderMatchSummary({
      outcome: BattleOutcome.WIN,
      opponentNickname: '<img src=x onerror=alert(1)>',
      startedAt: '10:00:00',
      finishedAt: '10:01:00',
      durationSec: 60,
      localStats: { totalShots: 10, hits: 5, accuracyPercent: 50 },
    });
    assert.equal(hud.els.summaryDetails.innerHTML.includes('<img'), false);
    assert.equal(hud.els.summaryDetails.innerHTML.includes('&lt;img'), true);

    hud.renderHistory([{
      opponentNickname: '<script>alert(1)</script>',
      result: BattleOutcome.LOSS,
      battleDate: '2026-05-01',
      startedAt: '10:00:00',
      finishedAt: '10:01:00',
      accuracyPercent: 30,
    }]);
    assert.equal(hud.els.historyTableBody.innerHTML.includes('<script>'), false);
    assert.equal(hud.els.historyTableBody.innerHTML.includes('&lt;script&gt;'), true);
    hud.hideHistory();

    // FINISHED phase must not mark opponent card active
    hud.renderBattleHud({
      phase: GamePhase.FINISHED,
      currentTurnPlayerId: '',
      selfPlayerId: 'host',
      opponentNickname: 'Opp',
    }, 'Me');
    assert.equal(hud.els.playerCardSelf.dataset.active, 'false');
    assert.equal(hud.els.playerCardOpponent.dataset.active, 'false');
  });
});

describe('AppController', () => {
  it('does not delete board ship on right-click, generates unique ship IDs after auto-place, and cancels drag on leave', async () => {
    const doc = makeMockDocument();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = {
      location: { search: '', href: 'https://example.com/' },
      addEventListener() {},
      removeEventListener() {},
    };

    try {
      const app = new AppController({ THREE: null, GLTFLoader: null, doc });
      app.currentView = { phase: GamePhase.PLACEMENT, opponentJoined: true, selfReady: false };
      app._autoPlaceDraft();
      assert.equal(app._draftBoard.ships.length, 10);

      // Right-click (button: 2) on a placed ship must NOT remove it from the board!
      const firstShip = app._draftBoard.ships[0];
      app._handleBoardShipPointerDown(
        { button: 2, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} },
        firstShip.origin.x,
        firstShip.origin.y,
      );
      assert.equal(app._draftBoard.ships.length, 10);

      // Remove ship-5 and drag a new ship from dock -> generated ID must NOT collide with existing ship-1!
      const ship5 = app._draftBoard.ships.find((s) => s.id === 'ship-5');
      const oldOrigin = ship5.origin;
      const oldSize = ship5.size;
      const oldDir = ship5.orientation;
      app._draftBoard.removeShip('ship-5');
      app._startShipDrag(
        { button: 0, pointerId: 2, clientX: 10, clientY: 10, preventDefault() {} },
        { source: 'dock', size: oldSize, orientation: oldDir },
      );
      // Drop at the freed cell
      const px = 6 + (oldOrigin.x + 0.5) * 30;
      const py = 6 + (oldOrigin.y + 0.5) * 30;
      app._onShipDragEnd({ pointerId: 2, clientX: px, clientY: py });
      const ids = app._draftBoard.ships.map((s) => s.id);
      assert.equal(new Set(ids).size, ids.length);

      // Transition from FINISHED back to PLACEMENT clears draft board and hides summary modal
      app.currentView = { phase: GamePhase.FINISHED };
      app.hudView.els.summaryModal.classList.remove('hidden');
      await app._onStateUpdate({
        phase: GamePhase.PLACEMENT,
        opponentJoined: true,
        opponentReady: false,
        opponentNickname: 'Opp',
        selfReady: false,
      });
      assert.equal(app._draftBoard.ships.length, 0);
      assert.equal(app.hudView.els.summaryModal.classList.contains('hidden'), true);

      // Active drag ghost is cleaned up on leaveSession
      app._startShipDrag(
        { button: 0, pointerId: 3, clientX: 10, clientY: 10, preventDefault() {} },
        { source: 'dock', size: 1, orientation: Orientation.HORIZONTAL },
      );
      assert.ok(app._dragState);
      app.leaveSession({ notifyPeer: false });
      assert.equal(app._dragState, null);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('btnReady atomically submits fleet and toggles ready for both host and guest', async () => {
    const doc = makeMockDocument();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;
    globalThis.window = {
      location: { search: '', href: 'https://example.com/' },
      addEventListener() {},
      removeEventListener() {},
    };

    try {
      const transport = new MockTransport();
      const hostSession = new HostGameSession({ transport });
      const app = new AppController({ THREE: null, GLTFLoader: null, doc });
      app._bindUiEvents();
      app.sessionClient = new LocalHostClientAdapter(hostSession);
      app._attachClientCallbacks();
      await app.sessionClient.connect('', 'Host');

      // До подключения соперника расстановка и кнопка «Готово» у хоста заблокированы
      assert.equal(app.currentView.opponentJoined, false);
      assert.equal(app.hudView.els.btnAutoPlace.disabled, true);
      assert.equal(app.hudView.els.btnReady.disabled, true);
      app.hudView.els.btnAutoPlace.dispatchEvent('click');
      assert.equal(app._draftBoard.ships.length, 0);

      // Подключается гость -> расстановка разблокируется
      transport.emitMessage('guest-peer', {
        type: MessageType.JOIN_REQUEST,
        payload: { nickname: 'Guest' },
      });
      assert.equal(app.currentView.opponentJoined, true);
      assert.equal(app.hudView.els.btnAutoPlace.disabled, false);

      app._autoPlaceDraft();
      assert.equal(app.hudView.els.btnReady.disabled, false);

      // Click Ready as Host -> becomes ready ("Отмена")
      app.hudView.els.btnReady.dispatchEvent('click');
      assert.equal(app.currentView.selfReady, true);
      assert.equal(app.hudView.els.btnReady.textContent, 'Отмена');

      // Click again -> cancels ready ("Готово")
      app.hudView.els.btnReady.dispatchEvent('click');
      assert.equal(app.currentView.selfReady, false);
      assert.equal(app.hudView.els.btnReady.textContent, 'Готово');

      // Click Ready again, then Guest sends single atomic PLAYER_READY with ships -> BATTLE starts
      app.hudView.els.btnReady.dispatchEvent('click');
      assert.equal(app.currentView.selfReady, true);

      transport.emitMessage('guest-peer', {
        type: MessageType.PLAYER_READY,
        payload: {
          ready: true,
          ships: app._draftBoard.ships.map((s) => s.toJSON()),
        },
      });
      assert.equal(hostSession.engine.phase, GamePhase.BATTLE);
      assert.equal(app.currentView.phase, GamePhase.BATTLE);

      // Guest leaves -> host returns to menu and MUST NOT be bounced back to placement by trailing broadcastState
      transport.emitMessage('guest-peer', {
        type: MessageType.PLAYER_LEFT,
        payload: { nickname: 'Guest' },
      });
      assert.equal(app.sessionClient, null);
      assert.equal(app.hudView.currentScreen, 'menu');
      assert.equal(app.hudView.els.noticeModal.classList.contains('hidden'), false);
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it('_createTransport selects BroadcastChannel on ?local=1, MqttRelay when mqtt exists, and PeerJs as fallback', () => {
    const doc = makeMockDocument();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    globalThis.document = doc;

    try {
      const app = new AppController({ THREE: null, GLTFLoader: null, doc });

      globalThis.window = { location: { search: '?local=1' }, mqtt: {}, Peer: class {} };
      assert.equal(app._createTransport().constructor.name, 'BroadcastChannelTransport');

      globalThis.window = { location: { search: '' }, mqtt: { connect() {} }, Peer: class {} };
      assert.equal(app._createTransport().constructor.name, 'MqttRelayTransport');

      globalThis.window = { location: { search: '' }, Peer: class {} };
      assert.equal(app._createTransport().constructor.name, 'PeerJsTransport');

      globalThis.window = { location: { search: '' } };
      assert.equal(app._createTransport().constructor.name, 'BroadcastChannelTransport');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });
});
