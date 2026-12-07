import { GamePhase, Orientation } from '../game/enums.js';
import { Coordinate } from '../game/Coordinate.js';
import { Ship } from '../game/Ship.js';
import { Board } from '../game/Board.js';
import { FleetRules } from '../game/FleetRules.js';
import { MqttRelayTransport, PeerJsTransport, BroadcastChannelTransport } from '../server/IPeerTransport.js';
import { LocalFileHistoryRepository } from '../server/BattleHistoryRepository.js';
import { HostGameSession } from '../server/HostGameSession.js';
import { LocalHostClientAdapter, PeerSessionClient } from './IGameSessionClient.js';
import {
  ArMode,
  ArModeController,
  requestMotionPermissions,
  scaleToDisplayPercent,
  displayPercentToScale,
} from './ArTracking.js';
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
    this._selectedShipId = null;
    this._sessionCode = '';
    this._dragState = null;
    this._shipCounter = 0;
    this._sceneInitialized = false;
    this._sceneInitPromise = null;
    this._arInitialized = false;
    this._arInitPromise = null;
    this._resizeBound = false;
    this._connecting = false;
    this._activePointers = new Map();
    this._dragStart = null;
    this._totalDragDist = 0;
    this._lastPinchDist = null;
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

    await this._refreshHistoryVisibility();
    this.hudView.setScreen('menu');

    // Предзагружаем 3D-модели кораблей в фоне, пока пользователь в меню/расстановке
    this.sceneRenderer.modelLoader.preloadModels();
  }

  async _refreshHistoryVisibility() {
    try {
      const records = await this.historyRepo.loadAll();
      this.hudView.setHistoryVisible(Array.isArray(records) && records.length > 0);
    } catch {
      this.hudView.setHistoryVisible(false);
    }
  }

  _buildSharePayload() {
    const code = this._sessionCode || this.sessionClient?.sessionCode || '';
    const url = new URL(window.location.href);
    url.search = '';
    url.hash = '';
    if (code) {
      url.searchParams.set('code', code);
    }
    const inviteUrl = url.toString();
    const shareText = `Присоединяйся в «Морской бой — WebAR»! Код комнаты: ${code}`;
    return { code, inviteUrl, shareText };
  }

  async _copyText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  }

  _getNickname() {
    const raw = this.hudView.els.nicknameInput?.value.trim();
    return raw || 'Капитан';
  }

  _createTransport() {
    const params = new URLSearchParams(window.location.search);
    if (params.get('local') === '1' || params.get('local') === 'true') {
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

    els.btnOpenHistory?.addEventListener('click', () => {
      this.openHistoryScreen().catch((err) => {
        this.hudView.showNotice('Ошибка истории', err?.message || 'Не удалось загрузить историю боёв.');
      });
    });
    els.btnCloseHistory?.addEventListener('click', () => this.hudView.hideHistory());
    els.btnExportHistory?.addEventListener('click', () => {
      this.historyRepo.exportJsonFile().catch((err) => {
        this.hudView.showNotice('Ошибка экспорта', err?.message || 'Не удалось сохранить файл истории.');
      });
    });
    els.inputImportHistory?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const records = await this.historyRepo.importJsonFile(file);
        this.hudView.renderHistory(records);
        await this._refreshHistoryVisibility();
      } catch (err) {
        this.hudView.showNotice('Ошибка импорта', err?.message || 'Не удалось прочитать файл истории.');
      } finally {
        e.target.value = '';
      }
    });

    els.btnAutoPlace?.addEventListener('click', () => {
      if (!this._canEditPlacement()) return;
      this._autoPlaceDraft();
    });
    els.btnRotateShip?.addEventListener('click', () => {
      if (!this._canEditPlacement()) return;
      this._rotateSelectedShip();
    });
    els.btnClearBoard?.addEventListener('click', () => {
      if (!this._canEditPlacement()) return;
      this._draftBoard.clear();
      this._selectedShipId = null;
      this._renderDraftPlacement();
    });

    els.btnReady?.addEventListener('click', () => {
      if (!this.currentView?.opponentJoined || !this._rules.validateFleet(this._draftBoard.ships)) {
        return;
      }
      requestMotionPermissions();
      const nextReady = !this.currentView?.selfReady;
      this.sessionClient?.setReady(nextReady, nextReady ? this._draftBoard.ships : null);
    });

    // Глобальные обработчики перетаскивания кораблей (мышь и тач)
    window.addEventListener('pointermove', (e) => this._onShipDragMove(e));
    window.addEventListener('pointerup', (e) => this._onShipDragEnd(e));
    window.addEventListener('pointercancel', () => this._cancelShipDrag());
    window.addEventListener('keydown', (e) => {
      if ((e.key === 'r' || e.key === 'R' || e.key === 'к' || e.key === 'К') && this._dragState) {
        this._dragState.orientation =
          this._dragState.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL;
        this._placementOrientation = this._dragState.orientation;
        this._updateDragGhostOrientation();
        this._updateDragPreview(this._dragState.lastX, this._dragState.lastY);
      }
    });

    els.btnResetSurface?.addEventListener('click', () => this.arController.resetSurface());
    els.btnToggleAr?.addEventListener('click', () => {
      requestMotionPermissions();
      this.toggleArMode();
    });
    const syncScaleUi = (scale) => {
      const pct = scaleToDisplayPercent(scale);
      if (els.rangeArScale) els.rangeArScale.value = String(pct);
      if (els.arScaleValue) els.arScaleValue.textContent = `${pct}%`;
    };
    syncScaleUi(this.arController.getScale());
    els.btnScaleDown?.addEventListener('click', () => {
      syncScaleUi(this.arController.adjustScale(-0.15));
    });
    els.btnScaleUp?.addEventListener('click', () => {
      syncScaleUi(this.arController.adjustScale(0.15));
    });
    els.rangeArScale?.addEventListener('input', (e) => {
      const pct = Number(e.target.value);
      syncScaleUi(this.arController.setScale(displayPercentToScale(pct)));
    });
    els.btnBackMenu?.addEventListener('click', () => this.leaveSession());
    els.sessionCodeBlock?.addEventListener('click', () => {
      if (!this._sessionCode || !navigator.clipboard) return;
      navigator.clipboard.writeText(this._sessionCode).catch(() => {});
    });
    els.btnShareCode?.addEventListener('click', (e) => {
      e.stopPropagation();
      const { code, inviteUrl, shareText } = this._buildSharePayload();
      if (!code) return;
      this.hudView.openShareModal(code, inviteUrl, shareText);
    });
    els.btnCloseShare?.addEventListener('click', () => this.hudView.hideShareModal());
    els.shareModal?.addEventListener('click', (e) => {
      if (e.target === els.shareModal) this.hudView.hideShareModal();
    });
    els.btnCloseNotice?.addEventListener('click', () => this.hudView.hideNotice());
    els.noticeModal?.addEventListener('click', (e) => {
      if (e.target === els.noticeModal) this.hudView.hideNotice();
    });
    window.addEventListener('beforeunload', () => {
      this.sessionClient?.notifyLeaving();
    });
    window.addEventListener('pagehide', (e) => {
      if (!e?.persisted) {
        this.sessionClient?.notifyLeaving();
      }
    });
    els.shareBtnDiscord?.addEventListener('click', async () => {
      const { inviteUrl, shareText } = this._buildSharePayload();
      const copied = await this._copyText(`${shareText}\n${inviteUrl}`).catch(() => false);
      this.hudView.showShareFeedback(
        copied
          ? 'Приглашение скопировано — вставьте его в чат Discord.'
          : 'Откройте Discord и отправьте код комнаты вручную.',
      );
      window.open('https://discord.com/channels/@me', '_blank', 'noopener,noreferrer');
    });
    els.btnCopyShareCode?.addEventListener('click', async () => {
      const { inviteUrl, shareText } = this._buildSharePayload();
      const copied = await this._copyText(`${shareText}\n${inviteUrl}`).catch(() => false);
      this.hudView.showShareFeedback(
        copied ? 'Приглашение скопировано в буфер обмена.' : 'Не удалось скопировать автоматически.',
      );
    });
    els.btnGameExit?.addEventListener('click', () => this.leaveSession());
    els.btnSummaryMenu?.addEventListener('click', () => this.leaveSession());
    els.btnRematch?.addEventListener('click', () => {
      if (els.btnRematch) {
        els.btnRematch.disabled = true;
        els.btnRematch.textContent = 'Ожидание соперника...';
      }
      this._draftBoard.clear();
      this._selectedShipId = null;
      this.sessionClient?.requestRematch();
    });

    // Разделяем вращение сцены (drag), щипок двумя пальцами (pinch-to-zoom) и прицельный выстрел (tap/click)
    els.arCanvasContainer?.addEventListener('pointerdown', (e) => {
      try {
        els.arCanvasContainer.setPointerCapture?.(e.pointerId);
      } catch { /* ignore */ }
      this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this._activePointers.size === 1) {
        this._dragStart = { x: e.clientX, y: e.clientY };
        this._totalDragDist = 0;
        this._lastPinchDist = null;
      } else if (this._activePointers.size === 2) {
        this._dragStart = null;
        this._totalDragDist = 999; // при щипке не стреляем
        const pts = [...this._activePointers.values()];
        this._lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
    });
    els.arCanvasContainer?.addEventListener('pointermove', (e) => {
      if (this._activePointers.has(e.pointerId)) {
        this._activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this._activePointers.size === 2) {
        const pts = [...this._activePointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (this._lastPinchDist !== null) {
          const delta = (dist - this._lastPinchDist) * 0.004;
          syncScaleUi(this.arController.adjustScale(delta));
        }
        this._lastPinchDist = dist;
        return;
      }
      if (this._dragStart) {
        const dx = e.clientX - this._dragStart.x;
        const dy = e.clientY - this._dragStart.y;
        this._totalDragDist += Math.hypot(dx, dy);
        this._dragStart = { x: e.clientX, y: e.clientY };
        if (this.arController.getMode() === ArMode.PSEUDO_AR) {
          this.arController.pseudoTracker.handleGesture(dx, dy, 0);
        }
        return;
      }
      this._handleBoardHover(e.clientX, e.clientY);
    });
    const finishPointer = (e, allowTap = true) => {
      if (!this._activePointers.has(e.pointerId)) return;
      const wasTap = allowTap && this._activePointers.size === 1 && this._dragStart && this._totalDragDist < 8;
      this._activePointers.delete(e.pointerId);
      if (this._activePointers.size < 2) this._lastPinchDist = null;
      if (this._activePointers.size === 0) this._dragStart = null;
      if (wasTap) {
        this.handleBoardTap(e.clientX, e.clientY);
      }
    };
    els.arCanvasContainer?.addEventListener('pointerup', (e) => finishPointer(e, true));
    els.arCanvasContainer?.addEventListener('pointercancel', (e) => finishPointer(e, false));
    window.addEventListener('pointerup', (e) => finishPointer(e, false));
    window.addEventListener('pointercancel', (e) => finishPointer(e, false));
    window.addEventListener('blur', () => this._resetCanvasPointers());
    els.arCanvasContainer?.addEventListener('pointerleave', () => {
      this.sceneRenderer.setHoverCell(null);
    });
    els.arCanvasContainer?.addEventListener('wheel', (e) => {
      const delta = -Math.sign(e.deltaY) * 0.08;
      syncScaleUi(this.arController.adjustScale(delta));
    }, { passive: true });
  }

  _attachClientCallbacks() {
    const client = this.sessionClient;
    if (!client) return;
    client.onStateUpdate((view) => {
      if (this.sessionClient !== client) return;
      this._onStateUpdate(view);
    });
    client.onMatchFinished((summary) => {
      if (this.sessionClient !== client) return;
      this.hudView.renderMatchSummary(summary);
      this._refreshHistoryVisibility();
    });
    client.onOpponentLeft((info) => {
      if (this.sessionClient !== client) return;
      this._handleOpponentLeft(info);
    });
  }

  _handleOpponentLeft(info = {}) {
    if (!this.sessionClient) return;
    const opponentName = info?.nickname || this.currentView?.opponentNickname || '';
    this.leaveSession({ notifyPeer: false });
    const message = opponentName
      ? `Игрок «${opponentName}» вышел из сессии. Игра приостановлена.`
      : 'Соперник вышел из сессии. Игра приостановлена.';
    this.hudView.showNotice('Соперник вышел', message);
  }

  _resetCanvasPointers() {
    this._activePointers.clear();
    this._dragStart = null;
    this._totalDragDist = 0;
    this._lastPinchDist = null;
  }

  _setMenuBusy(busy, statusText = '') {
    const { btnCreateRoom, btnJoinBattle } = this.hudView.els;
    if (btnCreateRoom) btnCreateRoom.disabled = busy;
    if (btnJoinBattle) btnJoinBattle.disabled = busy;
    this.hudView.showError(statusText);
  }

  async startAsHost(nickname) {
    if (this._connecting) return;
    this._connecting = true;
    this._setMenuBusy(true, 'Создание комнаты...');
    let client = null;
    try {
      if (this.sessionClient) {
        this.sessionClient.disconnect({ notifyPeer: false });
        this.sessionClient = null;
      }
      this.currentView = null;
      const transport = this._createTransport();
      const hostSession = new HostGameSession({ transport, historyRepo: this.historyRepo });
      client = new LocalHostClientAdapter(hostSession);
      this.sessionClient = client;
      this._attachClientCallbacks();

      const codeObj = await client.connect('', nickname);
      if (this.sessionClient !== client) return;
      this._sessionCode = codeObj.value;
      this.hudView.renderLobby(this._sessionCode, {
        joined: Boolean(this.currentView?.opponentJoined),
        ready: Boolean(this.currentView?.opponentReady),
        nickname: this.currentView?.opponentNickname || '',
      }, nickname || this._getNickname());
      this._draftBoard.clear();
      this._selectedShipId = null;
      this.hudView.setScreen('placement');
      this._renderDraftPlacement();
      this._setMenuBusy(false, '');
    } catch (err) {
      if (this.sessionClient === client) {
        this.sessionClient?.disconnect({ notifyPeer: false });
        this.sessionClient = null;
        this.currentView = null;
        this._sessionCode = '';
      }
      this._setMenuBusy(false, err?.message || 'Не удалось создать комнату.');
    } finally {
      this._connecting = false;
    }
  }

  async joinAsGuest(code, nickname) {
    if (this._connecting) return;
    this._connecting = true;
    const normalizedCode = String(code || '').trim().toUpperCase();
    this._setMenuBusy(true, `Подключение к комнате ${normalizedCode}...`);
    let client = null;
    try {
      if (this.sessionClient) {
        this.sessionClient.disconnect({ notifyPeer: false });
        this.sessionClient = null;
      }
      this.currentView = null;
      const transport = this._createTransport();
      client = new PeerSessionClient(transport, this.historyRepo);
      this.sessionClient = client;
      this._attachClientCallbacks();

      this._sessionCode = normalizedCode;
      await client.connect(this._sessionCode, nickname);
      if (this.sessionClient !== client) return;
      this._sessionCode = client.sessionCode || this._sessionCode;
      this.hudView.renderLobby(this._sessionCode, {
        joined: Boolean(this.currentView?.opponentJoined),
        ready: Boolean(this.currentView?.opponentReady),
        nickname: this.currentView?.opponentNickname || '',
      }, nickname || this._getNickname());
      if (!this.currentView || this.currentView.phase === GamePhase.PLACEMENT) {
        this._draftBoard.clear();
        this._selectedShipId = null;
        this.hudView.setScreen('placement');
        this._renderDraftPlacement();
      }
      this._setMenuBusy(false, '');
    } catch (err) {
      if (this.sessionClient === client) {
        this.sessionClient?.disconnect({ notifyPeer: false });
        this.sessionClient = null;
        this.currentView = null;
        this._sessionCode = '';
      }
      this._setMenuBusy(false, err?.message || 'Не удалось подключиться к комнате.');
    } finally {
      this._connecting = false;
    }
  }

  _autoPlaceDraft() {
    this._rules.generateRandomPlacement(this._draftBoard);
    this._selectedShipId = this._draftBoard.ships.at(-1)?.id ?? null;
    this._renderDraftPlacement();
  }

  _rotateSelectedShip() {
    if (!this._selectedShipId) return;
    const ship = this._draftBoard.ships.find((s) => s.id === this._selectedShipId);
    if (!ship) {
      this._selectedShipId = null;
      this._renderDraftPlacement();
      return;
    }

    const altOrientation =
      ship.orientation === Orientation.HORIZONTAL ? Orientation.VERTICAL : Orientation.HORIZONTAL;
    const snapshot = {
      id: ship.id,
      size: ship.size,
      origin: new Coordinate(ship.origin.x, ship.origin.y),
      orientation: ship.orientation,
    };

    this._draftBoard.removeShip(ship.id);

    let placed = false;
    for (let offset = 0; offset < snapshot.size; offset += 1) {
      const candX = altOrientation === Orientation.HORIZONTAL ? snapshot.origin.x - offset : snapshot.origin.x;
      const candY = altOrientation === Orientation.VERTICAL ? snapshot.origin.y - offset : snapshot.origin.y;
      if (candX < 0 || candY < 0) continue;
      const candOrigin = new Coordinate(candX, candY);
      const rotated = new Ship(snapshot.id, snapshot.size, candOrigin, altOrientation);
      if (this._draftBoard.placeShip(rotated, candOrigin, altOrientation)) {
        placed = true;
        break;
      }
    }

    if (!placed) {
      const restored = new Ship(snapshot.id, snapshot.size, snapshot.origin, snapshot.orientation);
      this._draftBoard.placeShip(restored, restored.origin, restored.orientation);
    }

    this._selectedShipId = snapshot.id;
    this._syncDraftAfterEdit();
  }

  _getRemainingShips() {
    const placedCounts = new Map();
    for (const s of this._draftBoard.ships) {
      placedCounts.set(s.size, (placedCounts.get(s.size) || 0) + 1);
    }
    const remaining = [];
    for (const size of SHIP_QUEUE) {
      const count = placedCounts.get(size) || 0;
      if (count > 0) {
        placedCounts.set(size, count - 1);
      } else {
        remaining.push(size);
      }
    }
    return remaining;
  }

  _canEditPlacement() {
    return Boolean(this.currentView?.opponentJoined) && !this.currentView?.selfReady;
  }

  _startShipDrag(e, { source, size, orientation, grabOffset = 0, originalShip = null }) {
    if (!this._canEditPlacement()) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (this._dragState) {
      this._cancelShipDrag();
    }
    e.preventDefault();

    const ghost = document.createElement('div');
    ghost.className = 'ship-drag-ghost';
    for (let i = 0; i < size; i += 1) {
      const seg = document.createElement('span');
      seg.className = 'dock-ship__cell';
      ghost.appendChild(seg);
    }
    document.body.appendChild(ghost);

    this._dragState = {
      pointerId: e.pointerId,
      source,
      size,
      orientation,
      grabOffset,
      originalShip,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      moved: false,
      ghost,
    };
    this._updateDragGhostOrientation();
    this._positionDragGhost(e.clientX, e.clientY);
    this._updateDragPreview(e.clientX, e.clientY);
  }

  _updateDragGhostOrientation() {
    if (!this._dragState?.ghost) return;
    this._dragState.ghost.classList.toggle(
      'ship-drag-ghost--vertical',
      this._dragState.orientation === Orientation.VERTICAL,
    );
  }

  _positionDragGhost(clientX, clientY) {
    if (!this._dragState?.ghost) return;
    this._dragState.ghost.style.left = `${clientX}px`;
    this._dragState.ghost.style.top = `${clientY}px`;
  }

  _getGridCellAtPoint(clientX, clientY) {
    const gridEl = this.hudView.els.placementGrid;
    if (!gridEl) return null;
    const rect = gridEl.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX > rect.right ||
      clientY < rect.top ||
      clientY > rect.bottom
    ) {
      return null;
    }
    const pad = 6;
    const innerW = Math.max(1, rect.width - pad * 2);
    const innerH = Math.max(1, rect.height - pad * 2);
    const x = Math.floor(((clientX - rect.left - pad) / innerW) * this._rules.boardSize);
    const y = Math.floor(((clientY - rect.top - pad) / innerH) * this._rules.boardSize);
    if (x < 0 || y < 0 || x >= this._rules.boardSize || y >= this._rules.boardSize) return null;
    return { x, y };
  }

  _computeDragOrigin(cell, state) {
    const offset = state.grabOffset || 0;
    const ox = state.orientation === Orientation.HORIZONTAL ? cell.x - offset : cell.x;
    const oy = state.orientation === Orientation.VERTICAL ? cell.y - offset : cell.y;
    return new Coordinate(ox, oy);
  }

  _updateDragPreview(clientX, clientY) {
    if (!this._dragState) return;
    const cell = this._getGridCellAtPoint(clientX, clientY);
    if (!cell) {
      this.hudView.clearPlacementPreview();
      return;
    }
    const { size, orientation } = this._dragState;
    const origin = this._computeDragOrigin(cell, this._dragState);
    const probe = new Ship('__preview__', size, origin, orientation);
    const valid = this._draftBoard.canPlaceShip(size, origin, orientation);
    this.hudView.highlightPlacementPreview(probe.getOccupiedCells(), valid);
  }

  _onShipDragMove(e) {
    if (!this._dragState || e.pointerId !== this._dragState.pointerId) return;
    e.preventDefault();
    this._dragState.lastX = e.clientX;
    this._dragState.lastY = e.clientY;
    if (Math.hypot(e.clientX - this._dragState.startX, e.clientY - this._dragState.startY) > 6) {
      this._dragState.moved = true;
    }
    this._positionDragGhost(e.clientX, e.clientY);
    this._updateDragPreview(e.clientX, e.clientY);
  }

  _nextUniqueShipId() {
    let candidate = '';
    do {
      this._shipCounter += 1;
      candidate = `ship-${this._shipCounter}`;
    } while (this._draftBoard.ships.some((s) => s.id === candidate));
    return candidate;
  }

  _onShipDragEnd(e) {
    if (!this._dragState || e.pointerId !== this._dragState.pointerId) return;
    const state = this._dragState;
    this._cleanupDragVisuals();

    // Короткий клик по стоящему кораблю — выделяем его
    if (state.source === 'board' && !state.moved && state.originalShip) {
      const restored = new Ship(
        state.originalShip.id,
        state.originalShip.size,
        state.originalShip.origin,
        state.originalShip.orientation,
      );
      this._draftBoard.placeShip(restored, restored.origin, restored.orientation);
      this._selectedShipId = restored.id;
      this._syncDraftAfterEdit();
      return;
    }

    const cell = this._getGridCellAtPoint(e.clientX, e.clientY);
    if (cell) {
      const origin = this._computeDragOrigin(cell, state);
      const shipId = state.originalShip ? state.originalShip.id : this._nextUniqueShipId();
      const placed = new Ship(shipId, state.size, origin, state.orientation);
      if (this._draftBoard.placeShip(placed, origin, state.orientation)) {
        this._selectedShipId = placed.id;
      } else if (state.originalShip) {
        // Если на новую клетку поставить нельзя, возвращаем корабль на прежнее место
        const restored = new Ship(
          state.originalShip.id,
          state.originalShip.size,
          state.originalShip.origin,
          state.originalShip.orientation,
        );
        this._draftBoard.placeShip(restored, restored.origin, restored.orientation);
        this._selectedShipId = restored.id;
      }
    } else if (state.originalShip && this._selectedShipId === state.originalShip.id) {
      // Если корабль снят с поля — выделяем последний оставшийся на поле
      this._selectedShipId = this._draftBoard.ships.at(-1)?.id ?? null;
    }
    // Если отпустили за пределами сетки — корабль остаётся снятым (возвращён в док)
    this._syncDraftAfterEdit();
  }

  _cancelShipDrag() {
    if (!this._dragState) return;
    const state = this._dragState;
    this._cleanupDragVisuals();
    if (state.originalShip) {
      const restored = new Ship(
        state.originalShip.id,
        state.originalShip.size,
        state.originalShip.origin,
        state.originalShip.orientation,
      );
      this._draftBoard.placeShip(restored, restored.origin, restored.orientation);
    }
    this._renderDraftPlacement();
  }

  _cleanupDragVisuals() {
    if (this._dragState?.ghost?.parentElement) {
      this._dragState.ghost.parentElement.removeChild(this._dragState.ghost);
    }
    this._dragState = null;
    this.hudView.clearPlacementPreview();
  }

  _syncDraftAfterEdit() {
    this._renderDraftPlacement();
  }

  _handleBoardShipPointerDown(e, x, y) {
    if (!this._canEditPlacement()) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (this._dragState) return;
    const cell = this._draftBoard.getCell(new Coordinate(x, y));
    if (!cell?.shipId) return;
    const ship = this._draftBoard.ships.find((s) => s.id === cell.shipId);
    if (!ship) return;

    const grabOffset = ship.orientation === Orientation.HORIZONTAL
      ? x - ship.origin.x
      : y - ship.origin.y;
    const snapshot = {
      id: ship.id,
      size: ship.size,
      origin: new Coordinate(ship.origin.x, ship.origin.y),
      orientation: ship.orientation,
    };
    this._draftBoard.removeShip(ship.id);
    this._renderDraftPlacement();
    this._startShipDrag(e, {
      source: 'board',
      size: snapshot.size,
      orientation: snapshot.orientation,
      grabOffset,
      originalShip: snapshot,
    });
  }

  _renderDraftPlacement() {
    const grid = this._draftBoard.grid.map((row) => row.map((c) => c.state));
    const remainingShips = this._getRemainingShips();
    const selectedShip = this._selectedShipId
      ? this._draftBoard.ships.find((s) => s.id === this._selectedShipId) || null
      : null;
    if (!selectedShip) {
      this._selectedShipId = null;
    }
    this.hudView.renderPlacementHud({
      ready: Boolean(this.currentView?.selfReady),
      opponentJoined: Boolean(this.currentView?.opponentJoined),
      grid,
      remainingShips,
      selfNickname: this._getNickname(),
      selectedShipCoords: selectedShip ? selectedShip.getOccupiedCells() : null,
      onDockPointerDown: (e, size) =>
        this._startShipDrag(e, {
          source: 'dock',
          size,
          orientation: this._placementOrientation,
          grabOffset: 0,
        }),
      onGridPointerDown: (e, x, y) => this._handleBoardShipPointerDown(e, x, y),
    });
  }

  async _ensureSceneReady() {
    if (this._sceneInitialized) return;
    if (this._sceneInitPromise) return this._sceneInitPromise;

    this._sceneInitPromise = (async () => {
      const { arCanvasContainer } = this.hudView.els;
      if (!this.THREE) {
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
    const prevPhase = this.currentView?.phase;
    this.currentView = view;
    const code = this._sessionCode || this.sessionClient?.sessionCode || '';
    this.hudView.renderLobby(code, {
      joined: view.opponentJoined,
      ready: view.opponentReady,
      nickname: view.opponentNickname,
    }, this._getNickname());

    if (view.phase === GamePhase.PLACEMENT) {
      if (prevPhase && prevPhase !== GamePhase.PLACEMENT) {
        this._resetCanvasPointers();
        this.arController.stop();
        this.sceneRenderer.dispose();
        this.hudView.resetArAlertState();
        this._sceneInitialized = false;
        this._sceneInitPromise = null;
        this._arInitialized = false;
        this._arInitPromise = null;
        this._draftBoard.clear();
        this._selectedShipId = null;
        this.hudView.hideMatchSummary();
      }
      this.hudView.setScreen('placement');
      if (!this._dragState) {
        this._renderDraftPlacement();
      }
    } else if (view.phase === GamePhase.BATTLE || view.phase === GamePhase.FINISHED) {
      this.hudView.setScreen('game');
      this.hudView.renderBattleHud(view, this._getNickname());
      await this._ensureSceneReady();
      if (this.currentView !== view) return;
      this.sceneRenderer.renderState(view);
      if (view.lastShotResult) {
        this.sceneRenderer.playShotEffect(view.lastShotResult, view);
      }
      if (view.phase === GamePhase.BATTLE) {
        this._startArTrackingInBackground();
      }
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
    if (!this.THREE) {
      this.hudView.showNotice?.(
        '3D-движок недоступен',
        'Не удалось загрузить Three.js. Проверьте подключение к сети и обновите страницу.',
      );
      return;
    }

    await this._ensureSceneReady();

    this.arController._video = this.hudView.els.arVideo;
    this.arController._root = this.sceneRenderer.getSceneRoot();
    this.arController._ctx = {
      THREE: this.THREE,
      sceneRenderer: this.sceneRenderer,
    };

    const target = this.arController.getMode() === ArMode.SURFACE_AR
      ? ArMode.PSEUDO_AR
      : ArMode.SURFACE_AR;
    this.hudView.resetArAlertState();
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

  leaveSession({ notifyPeer = true } = {}) {
    this._cleanupDragVisuals();
    this._resetCanvasPointers();
    this.arController.stop();
    this.sceneRenderer.dispose();
    this.hudView.resetArAlertState();
    this._sceneInitialized = false;
    this._sceneInitPromise = null;
    this._arInitialized = false;
    this._arInitPromise = null;
    this.sessionClient?.disconnect({ notifyPeer });
    this.sessionClient = null;
    this.currentView = null;
    this._sessionCode = '';
    this._draftBoard.clear();
    this._selectedShipId = null;
    this.hudView.hideMatchSummary();
    this.hudView.hideShareModal();
    this._refreshHistoryVisibility();
    this.hudView.setScreen('menu');
  }
}
