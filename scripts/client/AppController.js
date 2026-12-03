import { GamePhase, Orientation } from '../game/enums.js';
import { Coordinate } from '../game/Coordinate.js';
import { Ship } from '../game/Ship.js';
import { Board } from '../game/Board.js';
import { FleetRules } from '../game/FleetRules.js';
import { MqttRelayTransport, PeerJsTransport, BroadcastChannelTransport } from '../server/IPeerTransport.js';
import { LocalFileHistoryRepository } from '../server/BattleHistoryRepository.js';
import { HostGameSession } from '../server/HostGameSession.js';
import { LocalHostClientAdapter, PeerSessionClient } from './IGameSessionClient.js';
import { ArMode, ArModeController, requestMotionPermissions } from './ArTracking.js';
import { BattleSceneRenderer } from './BattleSceneRenderer.js';
import { GridRaycaster } from './GridRaycaster.js';
import { HudView } from './HudView.js';

const SHIP_QUEUE = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];

export class AppController {
  constructor({ THREE = null, GLTFLoader = null, doc = document } = {}) {
    this.THREE = THREE;
    this.sessionClient = null;
    this.arController = new ArModeController();
    this.sceneRenderer = new BattleSceneRenderer(THREE, GLTFLoader);
    this.raycaster = new GridRaycaster(THREE);
    this.hudView = new HudView(doc);
    this.historyRepo = new LocalFileHistoryRepository();
    this.currentView = null;

    this._rules = new FleetRules();
    this._draftBoard = new Board(this._rules.boardSize);
    this._placementOrientation = Orientation.HORIZONTAL;
    this._sessionCode = '';
    this._sceneInitialized = false;
    this._sceneInitPromise = null;
    this._arInitialized = false;
    this._arInitPromise = null;
    this._resizeBound = false;
  }

  async init() {
    this._bindUiEvents();
    this.arController.onTrackingChange((mode, ok, errorMsg) => {
      this.hudView.showArStatusBadge(mode, ok, errorMsg);
    });

    const params = new URLSearchParams(window.location.search);
    const joinCode = params.get('code');
    if (joinCode && this.hudView.els.inputSessionCode) {
      this.hudView.els.inputSessionCode.value = joinCode.toUpperCase();
      this.hudView.els.joinPanel?.classList.remove('hidden');
    }

    this.hudView.setScreen('menu');
  }

  _getNickname() {
    const raw = this.hudView.els.nicknameInput?.value.trim();
    return raw || 'Капитан';
  }

  _createTransport() {
    if (this.hudView.els.transportToggle?.checked) {
      return new BroadcastChannelTransport();
    }
    if (typeof window.mqtt !== 'undefined') {
      return new MqttRelayTransport();
    }
    if (typeof window.Peer !== 'undefined') {
      return new PeerJsTransport();
    }
    return new BroadcastChannelTransport();
  }

  _bindUiEvents() {
    const { els } = this.hudView;

    els.btnCreateRoom?.addEventListener('click', () => {
      this.startAsHost(this._getNickname()).catch((err) => this.hudView.showError(err.message));
    });

    els.btnShowJoin?.addEventListener('click', () => {
      els.joinPanel?.classList.toggle('hidden');
      this.hudView.showError('');
      els.inputSessionCode?.focus();
    });

    els.joinPanel?.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = els.inputSessionCode?.value.trim().toUpperCase();
      if (!code) {
        this.hudView.showError('Введите код сессии.');
        return;
      }
      this.joinAsGuest(code, this._getNickname()).catch((err) => this.hudView.showError(err.message));
    });

    els.btnOpenHistory?.addEventListener('click', () => this.openHistoryScreen());
    els.btnCloseHistory?.addEventListener('click', () => this.hudView.hideHistory());
    els.btnExportHistory?.addEventListener('click', () => this.historyRepo.exportJsonFile());
    els.inputImportHistory?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const records = await this.historyRepo.importJsonFile(file);
      this.hudView.renderHistory(records);
    });

    els.btnAutoPlace?.addEventListener('click', () => this._autoPlaceDraft());
    els.btnRotateShip?.addEventListener('click', () => {
      this._placementOrientation =
        this._placementOrientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL;
      this._renderDraftPlacement();
    });
    els.btnClearBoard?.addEventListener('click', () => {
      this._draftBoard.clear();
      this._renderDraftPlacement();
    });

    els.btnReady?.addEventListener('click', () => {
      requestMotionPermissions();
      if (!this._rules.validateFleet(this._draftBoard.ships)) {
        this._autoPlaceDraft();
      }
      this.sessionClient?.submitFleet(this._draftBoard.ships);
      const nextReady = !this.currentView?.selfReady;
      this.sessionClient?.setReady(nextReady);
    });

    els.btnResetSurface?.addEventListener('click', () => this.arController.resetSurface());
    els.btnToggleAr?.addEventListener('click', () => {
      requestMotionPermissions();
      this.toggleArMode();
    });
    els.btnToggleRadar?.addEventListener('click', () => {
      els.radarDrawer?.classList.toggle('hidden');
    });
    const syncScaleUi = (scale) => {
      const pct = Math.round(scale * 100);
      if (els.rangeArScale) els.rangeArScale.value = String(pct);
      if (els.arScaleValue) els.arScaleValue.textContent = `${pct}%`;
    };
    els.btnScaleDown?.addEventListener('click', () => {
      syncScaleUi(this.arController.adjustScale(-0.15));
    });
    els.btnScaleUp?.addEventListener('click', () => {
      syncScaleUi(this.arController.adjustScale(0.15));
    });
    els.rangeArScale?.addEventListener('input', (e) => {
      const pct = Number(e.target.value) || 100;
      syncScaleUi(this.arController.setScale(pct / 100));
    });
    els.btnBackMenu?.addEventListener('click', () => this.leaveSession());
    els.sessionCodeBlock?.addEventListener('click', () => {
      if (!this._sessionCode || !navigator.clipboard) return;
      navigator.clipboard.writeText(this._sessionCode).catch(() => {});
    });
    els.btnGameExit?.addEventListener('click', () => this.leaveSession());
    els.btnSummaryMenu?.addEventListener('click', () => this.leaveSession());
    els.btnRematch?.addEventListener('click', () => {
      this.hudView.hideMatchSummary();
      this._draftBoard.clear();
      this.sessionClient?.requestRematch();
    });

    // Разделяем вращение сцены (drag), щипок двумя пальцами (pinch-to-zoom) и прицельный выстрел (tap/click)
    const activePointers = new Map();
    let dragStart = null;
    let totalDragDist = 0;
    let lastPinchDist = null;

    els.arCanvasContainer?.addEventListener('pointerdown', (e) => {
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (activePointers.size === 1) {
        dragStart = { x: e.clientX, y: e.clientY };
        totalDragDist = 0;
        lastPinchDist = null;
      } else if (activePointers.size === 2) {
        dragStart = null;
        totalDragDist = 999; // при щипке не стреляем
        const pts = [...activePointers.values()];
        lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    });
    els.arCanvasContainer?.addEventListener('pointermove', (e) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (activePointers.size === 2) {
        const pts = [...activePointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (lastPinchDist !== null) {
          const delta = (dist - lastPinchDist) * 0.004;
          syncScaleUi(this.arController.adjustScale(delta));
        }
        lastPinchDist = dist;
        return;
      }
      if (dragStart) {
        const dx = e.clientX - dragStart.x;
        const dy = e.clientY - dragStart.y;
        totalDragDist += Math.hypot(dx, dy);
        dragStart = { x: e.clientX, y: e.clientY };
        if (this.arController.getMode() === ArMode.PSEUDO_AR) {
          this.arController.pseudoTracker.handleGesture(dx, dy, 0);
        }
        return;
      }
      this._handleBoardHover(e.clientX, e.clientY);
    });
    const finishPointer = (e) => {
      const wasTap = activePointers.size === 1 && dragStart && totalDragDist < 8;
      activePointers.delete(e.pointerId);
      if (activePointers.size < 2) lastPinchDist = null;
      if (activePointers.size === 0) dragStart = null;
      if (wasTap) {
        this.handleBoardTap(e.clientX, e.clientY);
      }
    };
    els.arCanvasContainer?.addEventListener('pointerup', finishPointer);
    els.arCanvasContainer?.addEventListener('pointercancel', (e) => {
      activePointers.delete(e.pointerId);
      if (activePointers.size === 0) dragStart = null;
      lastPinchDist = null;
    });
    els.arCanvasContainer?.addEventListener('pointerleave', () => {
      this.sceneRenderer.setHoverCell(null);
    });
    els.arCanvasContainer?.addEventListener('wheel', (e) => {
      const delta = -Math.sign(e.deltaY) * 0.08;
      syncScaleUi(this.arController.adjustScale(delta));
    }, { passive: true });
  }

  _attachClientCallbacks() {
    this.sessionClient.onStateUpdate((view) => this._onStateUpdate(view));
    this.sessionClient.onMatchFinished((summary) => {
      this.hudView.renderMatchSummary(summary);
    });
  }

  _setMenuBusy(busy, statusText = '') {
    const { btnCreateRoom, btnJoinBattle } = this.hudView.els;
    if (btnCreateRoom) btnCreateRoom.disabled = busy;
    if (btnJoinBattle) btnJoinBattle.disabled = busy;
    this.hudView.showError(statusText);
  }

  async startAsHost(nickname) {
    this._setMenuBusy(true, 'Создание комнаты...');
    try {
      const transport = this._createTransport();
      const hostSession = new HostGameSession({ transport, historyRepo: this.historyRepo });
      this.sessionClient = new LocalHostClientAdapter(hostSession);
      this._attachClientCallbacks();

      const codeObj = await this.sessionClient.connect('', nickname);
      this._sessionCode = codeObj.value;
      this._draftBoard.clear();
      this._autoPlaceDraft();
      this.hudView.setScreen('placement');
      this._renderDraftPlacement();
      this._setMenuBusy(false, '');
    } catch (err) {
      this.sessionClient = null;
      this._setMenuBusy(false, err?.message || 'Не удалось создать комнату.');
    }
  }

  async joinAsGuest(code, nickname) {
    this._setMenuBusy(true, `Подключение к комнате ${code}...`);
    try {
      const transport = this._createTransport();
      this.sessionClient = new PeerSessionClient(transport, this.historyRepo);
      this._attachClientCallbacks();

      this._sessionCode = code.toUpperCase();
      await this.sessionClient.connect(this._sessionCode, nickname);
      this._draftBoard.clear();
      this._autoPlaceDraft();
      this.hudView.setScreen('placement');
      this._renderDraftPlacement();
      this._setMenuBusy(false, '');
    } catch (err) {
      this.sessionClient = null;
      this._setMenuBusy(false, err?.message || 'Не удалось подключиться к комнате.');
    }
  }

  _autoPlaceDraft() {
    this._rules.generateRandomPlacement(this._draftBoard);
    this._renderDraftPlacement();
    if (this.sessionClient) {
      this.sessionClient.submitFleet(this._draftBoard.ships);
    }
  }

  _handlePlacementCellClick(x, y) {
    const nextSize = SHIP_QUEUE[this._draftBoard.ships.length];
    if (!nextSize) return;
    const ship = new Ship(`ship-${this._draftBoard.ships.length + 1}`, nextSize, new Coordinate(x, y), this._placementOrientation);
    if (this._draftBoard.placeShip(ship, ship.origin, this._placementOrientation)) {
      this._renderDraftPlacement();
      if (this._rules.validateFleet(this._draftBoard.ships)) {
        this.sessionClient?.submitFleet(this._draftBoard.ships);
      }
    }
  }

  _renderDraftPlacement() {
    const remaining = SHIP_QUEUE.length - this._draftBoard.ships.length;
    const nextSize = SHIP_QUEUE[this._draftBoard.ships.length];
    const dirLabel = this._placementOrientation === Orientation.HORIZONTAL ? 'горизонтально' : 'вертикально';
    const hint = remaining > 0
      ? `Поставьте ${nextSize}-палубный корабль (${dirLabel}), осталось: ${remaining}`
      : 'Все 10 кораблей расставлены — нажмите «Готов»';
    const grid = this._draftBoard.grid.map((row) => row.map((c) => c.state));
    this.hudView.renderPlacementHud(
      Boolean(this.currentView?.selfReady),
      Boolean(this.currentView?.opponentReady),
      grid,
      (x, y) => this._handlePlacementCellClick(x, y),
      hint,
    );
  }

  async _ensureSceneReady() {
    if (this._sceneInitialized) return;
    if (this._sceneInitPromise) return this._sceneInitPromise;

    this._sceneInitPromise = (async () => {
      const { arCanvasContainer, radarDrawer } = this.hudView.els;
      if (!this.THREE) {
        // Офлайн без Three.js — автоматически показываем 2D-радар
        radarDrawer?.classList.remove('hidden');
        this._sceneInitialized = true;
        return;
      }

      await this.sceneRenderer.init(arCanvasContainer);

      if (!this._resizeBound) {
        this._resizeBound = true;
        window.addEventListener('resize', () => {
          const el = this.hudView.els.arCanvasContainer;
          if (el) this.sceneRenderer.resize(el.clientWidth, el.clientHeight);
        });
      }

      this._sceneInitialized = true;
    })();

    return this._sceneInitPromise;
  }

  _startArTrackingInBackground() {
    if (this._arInitialized || this._arInitPromise || !this.THREE) return;

    const { arVideo } = this.hudView.els;
    this._arInitPromise = this.arController
      .initAuto(arVideo, this.sceneRenderer.getSceneRoot(), {
        THREE: this.THREE,
        sceneRenderer: this.sceneRenderer,
      })
      .then(() => {
        this._arInitialized = true;
      })
      .catch((err) => {
        console.warn('[AR init error]', err);
      });
  }

  _handleBoardHover(screenX, screenY) {
    if (!this.currentView || this.currentView.phase !== GamePhase.BATTLE) {
      this.sceneRenderer.setHoverCell(null);
      return;
    }
    if (this.currentView.currentTurnPlayerId !== this.currentView.selfPlayerId) {
      this.sceneRenderer.setHoverCell(null);
      return;
    }
    const container = this.hudView.els.arCanvasContainer;
    const camera = this.sceneRenderer.getActiveCamera();
    if (!container || !camera) return;

    const coord = this.raycaster.pickCell(
      screenX,
      screenY,
      camera,
      this.sceneRenderer.getEnemyGridMeshes(),
      container.getBoundingClientRect(),
    );
    this.sceneRenderer.setHoverCell(coord);
  }

  async _onStateUpdate(view) {
    this.currentView = view;
    this.hudView.renderLobby(this._sessionCode, {
      joined: view.opponentJoined,
      ready: view.opponentReady,
      nickname: view.opponentNickname,
    });

    if (view.phase === GamePhase.PLACEMENT) {
      this.hudView.setScreen('placement');
      this._renderDraftPlacement();
    } else if (view.phase === GamePhase.BATTLE || view.phase === GamePhase.FINISHED) {
      this.hudView.setScreen('game');
      this.hudView.renderBattleHud(view, (x, y) => {
        this.sessionClient?.fireShot(new Coordinate(x, y));
      });
      await this._ensureSceneReady();
      this.sceneRenderer.renderState(view);
      if (view.lastShotResult) {
        this.sceneRenderer.playShotEffect(view.lastShotResult);
      }
      this._startArTrackingInBackground();
    }
  }

  handleBoardTap(screenX, screenY) {
    if (!this.currentView || this.currentView.phase !== GamePhase.BATTLE) return;
    if (this.currentView.currentTurnPlayerId !== this.currentView.selfPlayerId) return;
    const container = this.hudView.els.arCanvasContainer;
    const camera = this.sceneRenderer.getActiveCamera();
    if (!container || !camera) return;

    const coord = this.raycaster.pickCell(
      screenX,
      screenY,
      camera,
      this.sceneRenderer.getEnemyGridMeshes(),
      container.getBoundingClientRect(),
    );
    if (coord) {
      this.sessionClient?.fireShot(coord);
    }
  }

  async toggleArMode() {
    const target = this.arController.getMode() === ArMode.SURFACE_AR
      ? ArMode.PSEUDO_AR
      : ArMode.SURFACE_AR;
    try {
      await this.arController.switchMode(target);
    } catch (err) {
      this.arController.lastError = err?.message || 'SLAM недоступен';
      await this.arController.fallbackToPseudoAr();
    }
  }

  async openHistoryScreen() {
    const records = await this.historyRepo.loadAll();
    this.hudView.renderHistory(records);
  }

  leaveSession() {
    this.arController.activeStrategy?.stop();
    this._sceneInitialized = false;
    this._sceneInitPromise = null;
    this._arInitialized = false;
    this._arInitPromise = null;
    this.hudView.els.radarDrawer?.classList.add('hidden');
    this.sessionClient?.disconnect();
    this.sessionClient = null;
    this.currentView = null;
    this._sessionCode = '';
    this._draftBoard.clear();
    this.hudView.hideMatchSummary();
    this.hudView.setScreen('menu');
  }
}
