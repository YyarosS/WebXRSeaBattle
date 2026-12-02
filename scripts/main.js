const state = {
  screen: 'menu', // 'menu' | 'placement' | 'game'
  role: null, // 'host' | 'guest'
  sessionCode: '',
  selfReady: false,
  opponentJoined: false,
  opponentReady: false,
};

const els = {
  screenMenu: document.getElementById('screen-menu'),
  screenPlacement: document.getElementById('screen-placement'),
  screenGame: document.getElementById('screen-game'),

  btnCreateRoom: document.getElementById('btn-create-room'),
  btnShowJoin: document.getElementById('btn-show-join'),
  joinPanel: document.getElementById('join-panel'),
  inputSessionCode: document.getElementById('input-session-code'),
  joinError: document.getElementById('join-error'),

  btnBackMenu: document.getElementById('btn-back-menu'),
  sessionCodeValue: document.getElementById('session-code-value'),
  opponentCard: document.getElementById('opponent-card'),
  opponentStatus: document.getElementById('opponent-status'),
  btnReady: document.getElementById('btn-ready'),

  btnSimJoin: document.getElementById('btn-sim-join'),
  btnSimReady: document.getElementById('btn-sim-ready'),
  btnGameExit: document.getElementById('btn-game-exit'),
};

// Синхронизация между вкладками браузера для локальной проверки
let channel = null;
try {
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('webxr-seabattle-session');
  }
} catch {
  channel = null;
}

function broadcast(type, payload = {}) {
  if (!channel || !state.sessionCode) return;
  channel.postMessage({
    type,
    sessionCode: state.sessionCode,
    role: state.role,
    ...payload,
  });
}

function generateSessionCode(length = 6) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function setScreen(nextScreen) {
  state.screen = nextScreen;
  els.screenMenu.classList.toggle('hidden', nextScreen !== 'menu');
  els.screenPlacement.classList.toggle('hidden', nextScreen !== 'placement');
  els.screenGame.classList.toggle('hidden', nextScreen !== 'game');
}

function checkStartGame() {
  if (state.screen === 'placement' && state.opponentJoined && state.selfReady && state.opponentReady) {
    setScreen('game');
  }
}

function renderPlacement() {
  els.sessionCodeValue.textContent = state.sessionCode;

  // Кнопка готовности
  const baseLabel = state.role === 'guest' ? 'Готово' : 'Готов';
  els.btnReady.textContent = state.selfReady ? `${baseLabel} ✓` : baseLabel;
  els.btnReady.classList.toggle('btn--ready-active', state.selfReady);

  // Окно соперника
  if (!state.opponentJoined) {
    els.opponentCard.dataset.state = 'empty';
    els.opponentStatus.textContent = 'Ожидание соперника...';
  } else if (!state.opponentReady) {
    els.opponentCard.dataset.state = 'joined';
    els.opponentStatus.textContent = 'Соперник в комнате';
  } else {
    els.opponentCard.dataset.state = 'ready';
    els.opponentStatus.textContent = 'Соперник готов';
  }

  // Демо-кнопки для проверки в одной вкладке
  els.btnSimJoin.disabled = state.opponentJoined;
  els.btnSimReady.disabled = !state.opponentJoined;
  els.btnSimReady.textContent = state.opponentReady ? 'Снять готовность соперника' : 'Соперник готов';
}

function resetToMenu() {
  if (state.sessionCode) {
    broadcast('leave');
  }
  state.role = null;
  state.sessionCode = '';
  state.selfReady = false;
  state.opponentJoined = false;
  state.opponentReady = false;

  els.joinPanel.classList.add('hidden');
  els.inputSessionCode.value = '';
  els.joinError.classList.add('hidden');
  setScreen('menu');
}

// Обработчики главного меню
els.btnCreateRoom.addEventListener('click', () => {
  state.role = 'host';
  state.sessionCode = generateSessionCode();
  state.selfReady = false;
  state.opponentJoined = false;
  state.opponentReady = false;

  renderPlacement();
  setScreen('placement');
});

els.btnShowJoin.addEventListener('click', () => {
  els.joinPanel.classList.toggle('hidden');
  els.joinError.classList.add('hidden');
  if (!els.joinPanel.classList.contains('hidden')) {
    els.inputSessionCode.focus();
  }
});

els.joinPanel.addEventListener('submit', (event) => {
  event.preventDefault();
  const code = els.inputSessionCode.value.trim().toUpperCase();
  if (!code) {
    els.joinError.textContent = 'Введите код сессии для входа.';
    els.joinError.classList.remove('hidden');
    els.inputSessionCode.focus();
    return;
  }

  els.joinError.classList.add('hidden');
  state.role = 'guest';
  state.sessionCode = code;
  state.selfReady = false;
  state.opponentJoined = true;
  state.opponentReady = false;

  renderPlacement();
  setScreen('placement');
  broadcast('join');
});

// Обработчики экрана расстановки
els.btnReady.addEventListener('click', () => {
  state.selfReady = !state.selfReady;
  renderPlacement();
  broadcast('ready', { ready: state.selfReady });
  checkStartGame();
});

els.btnBackMenu.addEventListener('click', resetToMenu);
els.btnGameExit.addEventListener('click', resetToMenu);

// Демо-кнопки (локальная имитация второго игрока)
els.btnSimJoin.addEventListener('click', () => {
  state.opponentJoined = true;
  renderPlacement();
  checkStartGame();
});

els.btnSimReady.addEventListener('click', () => {
  if (!state.opponentJoined) return;
  state.opponentReady = !state.opponentReady;
  renderPlacement();
  checkStartGame();
});

// Приём событий из другой вкладки с тем же кодом сессии
if (channel) {
  channel.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.sessionCode !== state.sessionCode || msg.role === state.role) {
      return;
    }

    if (msg.type === 'join') {
      state.opponentJoined = true;
      renderPlacement();
      broadcast('sync', { ready: state.selfReady });
      checkStartGame();
    } else if (msg.type === 'sync') {
      state.opponentJoined = true;
      state.opponentReady = Boolean(msg.ready);
      renderPlacement();
      checkStartGame();
    } else if (msg.type === 'ready') {
      state.opponentJoined = true;
      state.opponentReady = Boolean(msg.ready);
      renderPlacement();
      checkStartGame();
    } else if (msg.type === 'leave') {
      state.opponentJoined = false;
      state.opponentReady = false;
      renderPlacement();
    }
  });
}
