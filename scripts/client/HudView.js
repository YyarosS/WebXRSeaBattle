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

    this.els = {
      nicknameInput: doc.getElementById('input-nickname'),
      transportToggle: doc.getElementById('toggle-local-transport'),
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
      placementGrid: doc.getElementById('placement-grid'),
      btnAutoPlace: doc.getElementById('btn-auto-place'),
      btnRotateShip: doc.getElementById('btn-rotate-ship'),
      btnClearBoard: doc.getElementById('btn-clear-board'),
      placementHint: doc.getElementById('placement-hint'),
      opponentCard: doc.getElementById('opponent-card'),
      opponentStatus: doc.getElementById('opponent-status'),
      btnReady: doc.getElementById('btn-ready'),

      arVideo: doc.getElementById('ar-video'),
      arCanvasContainer: doc.getElementById('ar-canvas-container'),
      arModeBadge: doc.getElementById('ar-mode-badge'),
      btnResetSurface: doc.getElementById('btn-reset-surface'),
      btnToggleAr: doc.getElementById('btn-toggle-ar'),
      btnToggleRadar: doc.getElementById('btn-toggle-radar'),
      radarDrawer: doc.getElementById('radar-drawer'),
      btnScaleDown: doc.getElementById('btn-scale-down'),
      btnScaleUp: doc.getElementById('btn-scale-up'),
      rangeArScale: doc.getElementById('range-ar-scale'),
      arScaleValue: doc.getElementById('ar-scale-value'),
      turnBanner: doc.getElementById('turn-banner'),
      enemyBattleGrid: doc.getElementById('enemy-battle-grid'),
      ownBattleGrid: doc.getElementById('own-battle-grid'),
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

  renderLobby(code, oppStatus) {
    if (this.els.sessionCodeValue) {
      this.els.sessionCodeValue.textContent = code || '------';
    }
    if (!this.els.opponentCard || !this.els.opponentStatus) return;

    if (!oppStatus.joined) {
      this.els.opponentCard.dataset.state = 'empty';
      this.els.opponentStatus.textContent = 'Ожидание соперника...';
    } else if (!oppStatus.ready) {
      this.els.opponentCard.dataset.state = 'joined';
      this.els.opponentStatus.textContent = `${oppStatus.nickname || 'Соперник'} в комнате`;
    } else {
      this.els.opponentCard.dataset.state = 'ready';
      this.els.opponentStatus.textContent = `${oppStatus.nickname || 'Соперник'} готов`;
    }
  }

  renderPlacementHud(ready, oppReady, grid, onCellClick, hintText = '') {
    if (this.els.btnReady) {
      this.els.btnReady.textContent = ready ? 'Готов ✓' : 'Готов';
      this.els.btnReady.classList.toggle('btn--ready-active', ready);
    }
    if (this.els.placementHint && hintText) {
      this.els.placementHint.textContent = hintText;
    }
    if (this.els.placementGrid && grid) {
      this._renderGrid(this.els.placementGrid, grid, onCellClick, true);
    }
  }

  renderBattleHud(view, onEnemyCellClick) {
    if (!view) return;
    const isMyTurn = view.currentTurnPlayerId === view.selfPlayerId;
    if (this.els.turnBanner) {
      this.els.turnBanner.textContent = isMyTurn
        ? 'Ваш ход — выберите клетку соперника'
        : `Ход соперника (${view.opponentNickname || 'Соперник'})...`;
      this.els.turnBanner.dataset.turn = isMyTurn ? 'self' : 'opponent';
    }
    if (this.els.enemyBattleGrid) {
      this._renderGrid(this.els.enemyBattleGrid, view.trackingGrid, isMyTurn ? onEnemyCellClick : null, false);
    }
    if (this.els.ownBattleGrid) {
      this._renderGrid(this.els.ownBattleGrid, view.ownBoardGrid, null, true);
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

  renderMatchSummary(summary) {
    if (!this.els.summaryModal || !summary) return;
    const label = OUTCOME_LABELS[summary.outcome] || summary.outcome;
    this.els.summaryTitle.textContent = label;
    const stats = summary.localStats || {};
    this.els.summaryDetails.innerHTML = `
      <p>Соперник: <strong>${summary.opponentNickname}</strong></p>
      <p>Время боя: <strong>${summary.startedAt} – ${summary.finishedAt}</strong> (${summary.durationSec} с)</p>
      <p>Выстрелы: <strong>${stats.totalShots ?? 0}</strong>, попадания: <strong>${stats.hits ?? 0}</strong></p>
      <p>Точность: <strong>${stats.accuracyPercent ?? 0}%</strong></p>
    `;
    this.els.summaryModal.classList.remove('hidden');
  }

  hideMatchSummary() {
    this.els.summaryModal?.classList.add('hidden');
  }

  renderHistory(records) {
    if (!this.els.historyModal || !this.els.historyTableBody) return;
    if (!records || records.length === 0) {
      this.els.historyTableBody.innerHTML = '<tr><td colspan="6">История боёв пока пуста</td></tr>';
    } else {
      this.els.historyTableBody.innerHTML = records
        .map((r) => `
          <tr>
            <td>${r.opponentNickname}</td>
            <td>${OUTCOME_LABELS[r.result] || r.result}</td>
            <td>${r.battleDate}</td>
            <td>${r.startedAt}</td>
            <td>${r.finishedAt}</td>
            <td>${r.accuracyPercent ?? 0}%</td>
          </tr>
        `)
        .join('');
    }
    this.els.historyModal.classList.remove('hidden');
  }

  hideHistory() {
    this.els.historyModal?.classList.add('hidden');
  }

  showArStatusBadge(mode, ok, errorMsg = '') {
    if (this.els.btnResetSurface) {
      this.els.btnResetSurface.classList.toggle('hidden', mode !== ArMode.SURFACE_AR);
    }
    if (!this.els.arModeBadge) return;
    if (mode === ArMode.SURFACE_AR) {
      this.els.arModeBadge.textContent = ok
        ? '8th Wall SLAM • Стол зафиксирован'
        : '8th Wall SLAM • Калибровка...';
    } else if (errorMsg) {
      this.els.arModeBadge.textContent = `Псевдо-AR (${errorMsg})`;
    } else {
      this.els.arModeBadge.textContent = ok
        ? 'Псевдо-AR (Камера) • Активен'
        : 'Псевдо-AR (Камера) • Поиск...';
    }
  }
}
