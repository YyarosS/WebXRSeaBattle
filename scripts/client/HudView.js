import { CellState } from '../game/enums.js';
import { BattleOutcome } from '../server/enums.js';
import { ArMode } from './ArTracking.js';

const OUTCOME_LABELS = {
  [BattleOutcome.WIN]: 'Победа',
  [BattleOutcome.LOSS]: 'Поражение',
  [BattleOutcome.DRAW]: 'Ничья',
};

export class HudView {
  constructor(doc = document) {
    this.doc = doc;
    this.screens = new Map([
      ['menu', doc.getElementById('screen-menu')],
      ['placement', doc.getElementById('screen-placement')],
      ['game', doc.getElementById('screen-game')],
    ]);
    this.currentScreen = 'menu';
    this._lastArAlertKey = '';

    this.els = {
      nicknameInput: doc.getElementById('input-nickname'),
      btnCreateRoom: doc.getElementById('btn-create-room'),
      btnShowJoin: doc.getElementById('btn-show-join'),
      btnJoinBattle: doc.getElementById('btn-join-battle'),
      btnOpenHistory: doc.getElementById('btn-open-history'),
      joinPanel: doc.getElementById('join-panel'),
      inputSessionCode: doc.getElementById('input-session-code'),
      joinError: doc.getElementById('join-error'),

      btnBackMenu: doc.getElementById('btn-back-menu'),
      sessionCodeBlock: doc.getElementById('session-code-block'),
      sessionCodeValue: doc.getElementById('session-code-value'),
      btnShareCode: doc.getElementById('btn-share-code'),
      placementGrid: doc.getElementById('placement-grid'),
      placementDock: doc.getElementById('placement-dock'),
      btnAutoPlace: doc.getElementById('btn-auto-place'),
      btnRotateShip: doc.getElementById('btn-rotate-ship'),
      btnClearBoard: doc.getElementById('btn-clear-board'),
      placementHint: doc.getElementById('placement-hint'),
      placementSelfCard: doc.getElementById('placement-self-card'),
      placementSelfName: doc.getElementById('placement-self-name'),
      opponentCard: doc.getElementById('opponent-card'),
      opponentStatus: doc.getElementById('opponent-status'),
      btnReady: doc.getElementById('btn-ready'),

      arVideo: doc.getElementById('ar-video'),
      arCanvasContainer: doc.getElementById('ar-canvas-container'),
      playerCardSelf: doc.getElementById('player-card-self'),
      playerNameSelf: doc.getElementById('player-name-self'),
      playerCardOpponent: doc.getElementById('player-card-opponent'),
      playerNameOpponent: doc.getElementById('player-name-opponent'),
      btnResetSurface: doc.getElementById('btn-reset-surface'),
      btnToggleAr: doc.getElementById('btn-toggle-ar'),
      btnScaleDown: doc.getElementById('btn-scale-down'),
      btnScaleUp: doc.getElementById('btn-scale-up'),
      rangeArScale: doc.getElementById('range-ar-scale'),
      arScaleValue: doc.getElementById('ar-scale-value'),
      btnGameExit: doc.getElementById('btn-game-exit'),

      summaryModal: doc.getElementById('modal-summary'),
      summaryTitle: doc.getElementById('summary-title'),
      summaryDetails: doc.getElementById('summary-details'),
      btnRematch: doc.getElementById('btn-rematch'),
      btnSummaryMenu: doc.getElementById('btn-summary-menu'),

      historyModal: doc.getElementById('modal-history'),
      historyTableBody: doc.getElementById('history-table-body'),
      btnExportHistory: doc.getElementById('btn-export-history'),
      inputImportHistory: doc.getElementById('input-import-history'),
      btnCloseHistory: doc.getElementById('btn-close-history'),

      shareModal: doc.getElementById('modal-share'),
      shareModalCode: doc.getElementById('share-modal-code'),
      shareLinkTelegram: doc.getElementById('share-link-telegram'),
      shareLinkWhatsapp: doc.getElementById('share-link-whatsapp'),
      shareLinkVk: doc.getElementById('share-link-vk'),
      shareBtnDiscord: doc.getElementById('share-btn-discord'),
      btnCopyShareCode: doc.getElementById('btn-copy-share-code'),
      btnCloseShare: doc.getElementById('btn-close-share'),
      shareFeedback: doc.getElementById('share-feedback'),

      noticeModal: doc.getElementById('modal-notice'),
      noticeTitle: doc.getElementById('notice-modal-title'),
      noticeMessage: doc.getElementById('notice-modal-message'),
      btnCloseNotice: doc.getElementById('btn-close-notice'),
    };
  }

  setScreen(name) {
    this.currentScreen = name;
    for (const [key, el] of this.screens.entries()) {
      if (el) el.classList.toggle('hidden', key !== name);
    }
  }

  showError(message) {
    if (!this.els.joinError) return;
    this.els.joinError.textContent = message;
    this.els.joinError.classList.toggle('hidden', !message);
  }

  setHistoryVisible(visible) {
    this.els.btnOpenHistory?.classList.toggle('hidden', !visible);
  }

  openShareModal(code, inviteUrl, shareText) {
    if (!this.els.shareModal) return;
    if (this.els.shareModalCode) {
      this.els.shareModalCode.textContent = code || '------';
    }
    const encodedUrl = encodeURIComponent(inviteUrl);
    const encodedText = encodeURIComponent(shareText);
    const encodedCombined = encodeURIComponent(`${shareText}\n${inviteUrl}`);

    if (this.els.shareLinkTelegram) {
      this.els.shareLinkTelegram.href = `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`;
    }
    if (this.els.shareLinkWhatsapp) {
      this.els.shareLinkWhatsapp.href = `https://wa.me/?text=${encodedCombined}`;
    }
    if (this.els.shareLinkVk) {
      this.els.shareLinkVk.href = `https://vk.com/share.php?url=${encodedUrl}&title=${encodeURIComponent('Морской бой — WebAR')}&comment=${encodedText}`;
    }
    this.showShareFeedback('');
    this.els.shareModal.classList.remove('hidden');
  }

  hideShareModal() {
    this.els.shareModal?.classList.add('hidden');
    this.showShareFeedback('');
  }

  showShareFeedback(message) {
    if (!this.els.shareFeedback) return;
    this.els.shareFeedback.textContent = message;
    this.els.shareFeedback.classList.toggle('hidden', !message);
  }

  showNotice(title, message) {
    if (!this.els.noticeModal) return;
    if (this.els.noticeTitle) this.els.noticeTitle.textContent = title || 'Уведомление';
    if (this.els.noticeMessage) this.els.noticeMessage.textContent = message || '';
    this.els.noticeModal.classList.remove('hidden');
  }

  hideNotice() {
    this.els.noticeModal?.classList.add('hidden');
  }

  renderLobby(code, oppStatus, selfNickname = '') {
    if (this.els.sessionCodeValue) {
      this.els.sessionCodeValue.textContent = code || '------';
    }
    if (this.els.placementSelfName && selfNickname) {
      this.els.placementSelfName.textContent = selfNickname;
    }
    if (!this.els.opponentCard || !this.els.opponentStatus) return;

    if (!oppStatus.joined) {
      this.els.opponentCard.dataset.state = 'empty';
      this.els.opponentCard.dataset.active = 'false';
      this.els.opponentStatus.textContent = 'Ожидание соперника...';
    } else if (!oppStatus.ready) {
      this.els.opponentCard.dataset.state = 'joined';
      this.els.opponentCard.dataset.active = 'false';
      this.els.opponentStatus.textContent = `${oppStatus.nickname || 'Соперник'} (расставляет флот)`;
    } else {
      this.els.opponentCard.dataset.state = 'ready';
      this.els.opponentCard.dataset.active = 'true';
      this.els.opponentStatus.textContent = `${oppStatus.nickname || 'Соперник'} готов`;
    }
  }

  renderPlacementHud({
    ready = false,
    opponentJoined = false,
    grid = null,
    remainingShips = [],
    selfNickname = '',
    selectedShipCoords = null,
    onDockPointerDown = null,
    onGridPointerDown = null,
  } = {}) {
    const remaining = remainingShips.length;
    const locked = ready || !opponentJoined;
    const isReady = ready && opponentJoined && remaining === 0;
    const hasSelectedShip = Boolean(selectedShipCoords && selectedShipCoords.length > 0);

    if (this.els.placementSelfName && selfNickname) {
      this.els.placementSelfName.textContent = selfNickname;
    }
    if (this.els.placementSelfCard) {
      this.els.placementSelfCard.dataset.active = isReady ? 'true' : 'false';
    }

    if (this.els.btnReady) {
      this.els.btnReady.disabled = !opponentJoined || remaining > 0;
      this.els.btnReady.textContent = isReady ? 'Отмена' : 'Готово';
      this.els.btnReady.classList.toggle('btn--ready-active', isReady);
    }
    if (this.els.btnAutoPlace) this.els.btnAutoPlace.disabled = locked;
    if (this.els.btnRotateShip) {
      this.els.btnRotateShip.disabled = locked || !hasSelectedShip;
    }
    if (this.els.btnClearBoard) this.els.btnClearBoard.disabled = locked;

    if (this.els.placementHint) {
      if (!opponentJoined) {
        this.els.placementHint.textContent = 'Ожидание подключения соперника...';
      } else if (remaining > 0) {
        this.els.placementHint.textContent = `Перетащите корабли на поле: ${remaining}`;
      } else if (ready) {
        this.els.placementHint.textContent = 'Вы готовы — ожидание соперника...';
      } else {
        this.els.placementHint.textContent = 'Все корабли расставлены — нажмите «Готово»';
      }
    }

    if (this.els.placementGrid && grid) {
      this._renderPlacementGrid(
        this.els.placementGrid,
        grid,
        locked ? null : onGridPointerDown,
        locked ? null : selectedShipCoords,
      );
    }

    if (this.els.placementDock) {
      this._renderShipDock(this.els.placementDock, remainingShips, locked ? null : onDockPointerDown);
    }
  }

  _renderPlacementGrid(container, grid, onCellPointerDown, selectedShipCoords = null) {
    container.innerHTML = '';
    const selectedSet = new Set(
      (selectedShipCoords || []).map((c) => `${c.x},${c.y}`),
    );
    for (let y = 0; y < grid.length; y += 1) {
      for (let x = 0; x < grid[y].length; x += 1) {
        const state = grid[y][x];
        const cell = this.doc.createElement('button');
        cell.type = 'button';
        cell.className = 'grid-cell';
        cell.dataset.state = state.toLowerCase();
        cell.dataset.x = String(x);
        cell.dataset.y = String(y);
        cell.setAttribute('aria-label', `Клетка ${x + 1}, ${y + 1}`);
        if (selectedSet.has(`${x},${y}`)) {
          cell.classList.add('grid-cell--selected');
        }
        if (onCellPointerDown && state === CellState.SHIP) {
          cell.classList.add('grid-cell--draggable');
          cell.addEventListener('pointerdown', (e) => onCellPointerDown(e, x, y));
        }
        container.appendChild(cell);
      }
    }
  }

  _renderShipDock(container, remainingShips, onDockPointerDown) {
    container.innerHTML = '';
    if (remainingShips.length === 0) {
      const empty = this.doc.createElement('p');
      empty.className = 'ship-dock__empty';
      empty.textContent = 'Все корабли на поле';
      container.appendChild(empty);
      return;
    }

    remainingShips.forEach((size, idx) => {
      const item = this.doc.createElement('div');
      item.className = 'dock-ship';
      item.dataset.size = String(size);
      item.dataset.idx = String(idx);
      item.setAttribute('role', 'button');
      item.setAttribute('aria-label', `${size}-палубный корабль`);
      if (!onDockPointerDown) {
        item.classList.add('dock-ship--disabled');
      } else {
        item.addEventListener('pointerdown', (e) => onDockPointerDown(e, size));
      }

      for (let i = 0; i < size; i += 1) {
        const seg = this.doc.createElement('span');
        seg.className = 'dock-ship__cell';
        item.appendChild(seg);
      }
      container.appendChild(item);
    });
  }

  clearPlacementPreview() {
    if (!this.els.placementGrid) return;
    const prev = this.els.placementGrid.querySelectorAll('.grid-cell--preview-valid, .grid-cell--preview-invalid');
    prev.forEach((el) => {
      el.classList.remove('grid-cell--preview-valid', 'grid-cell--preview-invalid');
    });
  }

  highlightPlacementPreview(coords, valid) {
    this.clearPlacementPreview();
    if (!this.els.placementGrid || !coords) return;
    const cls = valid ? 'grid-cell--preview-valid' : 'grid-cell--preview-invalid';
    for (const c of coords) {
      if (c.x < 0 || c.y < 0 || c.x >= 10 || c.y >= 10) continue;
      const idx = c.y * 10 + c.x;
      const cell = this.els.placementGrid.children[idx];
      if (cell) cell.classList.add(cls);
    }
  }

  renderBattleHud(view, selfNickname = 'Капитан') {
    if (!view) return;
    const isMyTurn = view.currentTurnPlayerId === view.selfPlayerId;
    if (this.els.playerNameSelf) {
      this.els.playerNameSelf.textContent = selfNickname || 'Капитан';
    }
    if (this.els.playerNameOpponent) {
      this.els.playerNameOpponent.textContent = view.opponentNickname || 'Соперник';
    }
    if (this.els.playerCardSelf) {
      this.els.playerCardSelf.dataset.active = isMyTurn ? 'true' : 'false';
    }
    if (this.els.playerCardOpponent) {
      this.els.playerCardOpponent.dataset.active = isMyTurn ? 'false' : 'true';
    }
  }

  _renderGrid(container, grid, onCellClick, showShips) {
    container.innerHTML = '';
    for (let y = 0; y < grid.length; y += 1) {
      for (let x = 0; x < grid[y].length; x += 1) {
        const state = grid[y][x];
        const btn = this.doc.createElement('button');
        btn.type = 'button';
        btn.className = 'grid-cell';
        const visibleState = !showShips && state === CellState.SHIP ? CellState.EMPTY : state;
        btn.dataset.state = visibleState.toLowerCase();
        btn.dataset.x = String(x);
        btn.dataset.y = String(y);
        btn.setAttribute('aria-label', `Клетка ${x + 1}, ${y + 1}`);
        if (onCellClick && (visibleState === CellState.EMPTY || (showShips && visibleState === CellState.SHIP))) {
          btn.addEventListener('click', () => onCellClick(x, y));
        } else if (!onCellClick) {
          btn.disabled = true;
        }
        container.appendChild(btn);
      }
    }
  }

  _escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  renderMatchSummary(summary) {
    if (!this.els.summaryModal || !summary) return;
    const label = OUTCOME_LABELS[summary.outcome] || summary.outcome;
    this.els.summaryTitle.textContent = label;
    if (this.els.btnRematch) {
      this.els.btnRematch.disabled = false;
      this.els.btnRematch.textContent = 'Реванш';
    }
    const stats = summary.localStats || {};
    this.els.summaryDetails.innerHTML = `
      <p>Соперник: <strong>${this._escapeHtml(summary.opponentNickname)}</strong></p>
      <p>Время боя: <strong>${this._escapeHtml(summary.startedAt)} – ${this._escapeHtml(summary.finishedAt)}</strong> (${Number(summary.durationSec) || 0} с)</p>
      <p>Выстрелы: <strong>${Number(stats.totalShots ?? 0)}</strong>, попадания: <strong>${Number(stats.hits ?? 0)}</strong></p>
      <p>Точность: <strong>${Number(stats.accuracyPercent ?? 0)}%</strong></p>
    `;
    this.els.summaryModal.classList.remove('hidden');
  }

  setRematchPending(pending) {
    if (!this.els.btnRematch) return;
    this.els.btnRematch.disabled = Boolean(pending);
    this.els.btnRematch.textContent = pending ? 'Ожидание соперника...' : 'Реванш';
  }

  hideMatchSummary() {
    this.els.summaryModal?.classList.add('hidden');
    this.setRematchPending(false);
  }

  renderHistory(records) {
    if (!this.els.historyModal || !this.els.historyTableBody) return;
    if (!records || records.length === 0) {
      this.els.historyTableBody.innerHTML = '<tr><td colspan="6">История боёв пока пуста</td></tr>';
    } else {
      this.els.historyTableBody.innerHTML = records
        .map((r) => `
          <tr>
            <td>${this._escapeHtml(r.opponentNickname)}</td>
            <td>${this._escapeHtml(OUTCOME_LABELS[r.result] || r.result)}</td>
            <td>${this._escapeHtml(r.battleDate)}</td>
            <td>${this._escapeHtml(r.startedAt)}</td>
            <td>${this._escapeHtml(r.finishedAt)}</td>
            <td>${Number(r.accuracyPercent ?? 0)}%</td>
          </tr>
        `)
        .join('');
    }
    this.els.historyModal.classList.remove('hidden');
  }

  hideHistory() {
    this.els.historyModal?.classList.add('hidden');
  }

  resetArAlertState() {
    this._lastArAlertKey = '';
  }

  showArStatusBadge(mode, ok, errorMsg = '') {
    if (this.els.btnResetSurface) {
      this.els.btnResetSurface.classList.toggle('hidden', mode !== ArMode.SURFACE_AR);
    }
    if (typeof window === 'undefined' || typeof window.alert !== 'function') return;

    if (mode === ArMode.SURFACE_AR && ok) {
      const key = 'surface-fixed';
      if (this._lastArAlertKey !== key) {
        this._lastArAlertKey = key;
        window.alert('Стол зафиксирован. AR-режим активен.');
      }
    } else if (mode !== ArMode.SURFACE_AR && errorMsg) {
      const key = `error:${errorMsg}`;
      if (this._lastArAlertKey !== key) {
        this._lastArAlertKey = key;
        window.alert(`Ошибка AR-режима: ${errorMsg}`);
      }
    }
  }
}
