import { MessageType } from '../server/enums.js';
import { SessionCode } from '../server/SessionCode.js';
import { ProtocolMessage } from '../server/ProtocolMessage.js';
import { BattleHistoryRecord } from '../server/MatchSummary.js';

export class IGameSessionClient {
  async connect(_code, _nick) { throw new Error('Not implemented'); }
  submitFleet(_ships) { throw new Error('Not implemented'); }
  setReady(_ready, _ships = null) { throw new Error('Not implemented'); }
  fireShot(_coord) { throw new Error('Not implemented'); }
  requestRematch() { throw new Error('Not implemented'); }
  onStateUpdate(_cb) { throw new Error('Not implemented'); }
  onMatchFinished(_cb) { throw new Error('Not implemented'); }
  onOpponentLeft(_cb) { throw new Error('Not implemented'); }
  notifyLeaving() { throw new Error('Not implemented'); }
  disconnect(_options) { throw new Error('Not implemented'); }
}

/**
 * Локальный адаптер клиента для игрока-хоста (прямой вызов HostGameSession без сети).
 */
export class LocalHostClientAdapter extends IGameSessionClient {
  constructor(hostSession, localPlayerId = 'host') {
    super();
    this.hostSession = hostSession;
    this.localPlayerId = localPlayerId;
    this._stateListeners = [];
    this._finishListeners = [];
    this._opponentLeftListeners = [];
  }

  async connect(_code, nick) {
    this.hostSession.synchronizer.registerLocalListener(this.localPlayerId, {
      onState: (view) => this._stateListeners.forEach((cb) => cb(view)),
      onSummary: (summary) => this._finishListeners.forEach((cb) => cb(summary)),
      onOpponentLeft: (info) => this._opponentLeftListeners.forEach((cb) => cb(info)),
    });
    return this.hostSession.createSession(nick);
  }

  submitFleet(ships) {
    return this.hostSession.handleFleetSubmit(this.localPlayerId, ships);
  }

  setReady(ready, ships = null) {
    return this.hostSession.handleReadyToggle(this.localPlayerId, ready, ships);
  }

  fireShot(coord) {
    return this.hostSession.handleShotCommand(this.localPlayerId, coord);
  }

  requestRematch() {
    this.hostSession.handleRematchRequest(this.localPlayerId);
  }

  onStateUpdate(cb) {
    this._stateListeners.push(cb);
  }

  onMatchFinished(cb) {
    this._finishListeners.push(cb);
  }

  onOpponentLeft(cb) {
    this._opponentLeftListeners.push(cb);
  }

  notifyLeaving() {
    this.hostSession.notifyPeersHostLeft();
  }

  disconnect(options = {}) {
    this._stateListeners = [];
    this._finishListeners = [];
    this._opponentLeftListeners = [];
    this.hostSession.closeSession(options);
  }
}

/**
 * Сетевой клиент игрока-гостя поверх IPeerTransport (PeerJS / BroadcastChannel).
 */
export class PeerSessionClient extends IGameSessionClient {
  constructor(transport, historyRepo = null) {
    super();
    this.transport = transport;
    this.historyRepo = historyRepo;
    this.hostPeerId = '';
    this.sessionCode = '';
    this._nickname = '';
    this._stateListeners = [];
    this._finishListeners = [];
    this._opponentLeftListeners = [];
    this._lastStateVersion = 0;
    this._lastFinishedVersion = -1;
    this._localDisconnect = false;
    this._opponentLeftNotified = false;
    this._joinRetryTimer = null;
    this._handshakeResolver = null;
    this._handshakeRejecter = null;
    this._cancelHandshake = null;

    this.transport.onMessage((_peerId, msg) => this._handleMessage(msg));
    this.transport.onDisconnect(() => {
      if (!this._localDisconnect) {
        this._emitOpponentLeft({ nickname: '' });
      }
    });
    if (typeof this.transport.onReconnect === 'function') {
      this.transport.onReconnect(() => {
        if (!this._localDisconnect && this.hostPeerId) {
          this._send(MessageType.JOIN_REQUEST, { nickname: this._nickname });
        }
      });
    }
  }

  _waitForHostSnapshot(nick, timeoutMs = 5500) {
    if (this._localDisconnect) return Promise.resolve(false);
    if (this._lastStateVersion > 0) return Promise.resolve(true);

    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        clearInterval(retryTimer);
        if (this._handshakeResolver === onSnapshot) {
          this._handshakeResolver = null;
        }
        if (this._handshakeRejecter === onRejected) {
          this._handshakeRejecter = null;
        }
        if (this._cancelHandshake === cancel) {
          this._cancelHandshake = null;
        }
      };
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ok);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onSnapshot = () => finish(true);
      const onRejected = (reason) => fail(new Error(reason || 'Хост отклонил подключение к комнате.'));
      const cancel = () => finish(false);
      this._handshakeResolver = onSnapshot;
      this._handshakeRejecter = onRejected;
      this._cancelHandshake = cancel;

      this._send(MessageType.JOIN_REQUEST, { nickname: nick });
      const retryTimer = setInterval(() => {
        if (this._localDisconnect) {
          finish(false);
          return;
        }
        if (this._lastStateVersion > 0) {
          finish(true);
          return;
        }
        this._send(MessageType.JOIN_REQUEST, { nickname: nick });
      }, 1000);

      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  async connect(code, nick) {
    const sessionCode = code instanceof SessionCode ? code : new SessionCode(code);
    const hostPeerId = sessionCode.toPeerId();
    if (!sessionCode.value || !hostPeerId) {
      throw new Error('Некорректный код комнаты. Используйте латинские буквы и цифры.');
    }
    this.sessionCode = sessionCode.value;
    this.hostPeerId = hostPeerId;
    this._nickname = nick || '';
    this._lastStateVersion = 0;
    this._lastFinishedVersion = -1;
    this._localDisconnect = false;
    this._opponentLeftNotified = false;
    if (this._joinRetryTimer) {
      clearInterval(this._joinRetryTimer);
      this._joinRetryTimer = null;
    }

    await this.transport.connect(this.hostPeerId);
    if (this._localDisconnect) return;

    if (typeof this.transport.switchToNextBroker === 'function') {
      let joined = false;
      try {
        joined = await this._waitForHostSnapshot(this._nickname, 5500);
        while (!joined && !this._localDisconnect) {
          // Уведомляем хоста на текущем брокере, прежде чем переключиться на следующий,
          // чтобы не оставлять на хосте «призрачное» подключение при односторонней задержке
          this.notifyLeaving();
          const switched = await this.transport.switchToNextBroker();
          if (!switched || this._localDisconnect) break;
          joined = await this._waitForHostSnapshot(this._nickname, 5500);
        }
      } catch (err) {
        this._localDisconnect = true;
        this.transport.close();
        throw err;
      }
      if (this._localDisconnect) return;
      if (!joined) {
        this.notifyLeaving();
        this._localDisconnect = true;
        this.transport.close();
        throw new Error('Комната не найдена или хост не отвечает. Проверьте код и убедитесь, что хост в сети.');
      }
      return;
    }

    this._send(MessageType.JOIN_REQUEST, { nickname: nick });

    // Повторяем JOIN_REQUEST до получения первого снимка состояния (защита от потери первого пакета)
    let attempts = 0;
    this._joinRetryTimer = setInterval(() => {
      attempts += 1;
      if (this._localDisconnect || this._lastStateVersion > 0 || attempts >= 4) {
        clearInterval(this._joinRetryTimer);
        this._joinRetryTimer = null;
        return;
      }
      this._send(MessageType.JOIN_REQUEST, { nickname: nick });
    }, 1200);
  }

  _send(type, payload = {}) {
    if (!this.hostPeerId) return;
    const msg = new ProtocolMessage({
      type,
      sessionCode: this.sessionCode,
      senderId: 'guest',
      stateVersion: this._lastStateVersion,
      payload,
    });
    this.transport.send(this.hostPeerId, msg);
  }

  async _handleMessage(msg) {
    if (this._localDisconnect || !msg || typeof msg !== 'object' || !msg.type) return;
    if (
      this.sessionCode &&
      msg.sessionCode &&
      String(msg.sessionCode).trim().toUpperCase() !== this.sessionCode
    ) {
      return;
    }
    if (msg.type === MessageType.STATE_SNAPSHOT && msg.payload?.view) {
      const view = msg.payload.view;
      if (typeof view.stateVersion === 'number' && view.stateVersion > this._lastStateVersion) {
        this._lastStateVersion = view.stateVersion;
        if (this._joinRetryTimer) {
          clearInterval(this._joinRetryTimer);
          this._joinRetryTimer = null;
        }
        if (this._handshakeResolver) {
          this._handshakeResolver();
        }
        this._stateListeners.forEach((cb) => {
          try {
            cb(view);
          } catch (err) {
            console.warn('Ошибка слушателя состояния клиента:', err);
          }
        });
      }
    } else if (msg.type === MessageType.JOIN_REJECTED) {
      if (this._joinRetryTimer) {
        clearInterval(this._joinRetryTimer);
        this._joinRetryTimer = null;
      }
      if (this._handshakeRejecter) {
        this._handshakeRejecter(msg.payload?.reason || 'Хост отклонил подключение к комнате.');
      }
    } else if (msg.type === MessageType.MATCH_FINISHED && msg.payload?.summary) {
      const msgVersion = msg.stateVersion ?? this._lastStateVersion;
      if (msgVersion === this._lastFinishedVersion) return;
      this._lastFinishedVersion = msgVersion;
      const summary = msg.payload.summary;
      if (this.historyRepo) {
        try {
          const now = new Date();
          const pad2 = (n) => String(n).padStart(2, '0');
          const today = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
          await this.historyRepo.appendRecord(new BattleHistoryRecord({
            opponentNickname: summary.opponentNickname,
            result: summary.outcome,
            battleDate: today,
            startedAt: summary.startedAt,
            finishedAt: summary.finishedAt,
            totalShots: summary.localStats?.totalShots || 0,
            accuracyPercent: summary.localStats?.accuracyPercent || 0,
          }));
        } catch {
          // Ошибка сохранения истории не должна блокировать показ итогов матча
        }
      }
      if (this._localDisconnect) return;
      this._finishListeners.forEach((cb) => {
        try {
          cb(summary);
        } catch (err) {
          console.warn('Ошибка слушателя итогов матча:', err);
        }
      });
    } else if (msg.type === MessageType.PLAYER_LEFT) {
      this._emitOpponentLeft({ nickname: msg.payload?.nickname || '' });
    }
  }

  _emitOpponentLeft(info) {
    if (this._localDisconnect || this._opponentLeftNotified) return;
    this._opponentLeftNotified = true;
    this._opponentLeftListeners.forEach((cb) => {
      try {
        cb(info);
      } catch (err) {
        console.warn('Ошибка слушателя выхода соперника:', err);
      }
    });
  }

  submitFleet(ships) {
    if (!Array.isArray(ships)) return;
    const serialized = ships.map((s) => (typeof s?.toJSON === 'function' ? s.toJSON() : s));
    this._send(MessageType.FLEET_SUBMIT, { ships: serialized, nickname: this._nickname });
  }

  setReady(ready, ships = null) {
    const payload = { ready: Boolean(ready), nickname: this._nickname };
    if (Array.isArray(ships) && ships.length > 0) {
      payload.ships = ships.map((s) => (typeof s?.toJSON === 'function' ? s.toJSON() : s));
    }
    this._send(MessageType.PLAYER_READY, payload);
  }

  fireShot(coord) {
    if (!coord) return;
    this._send(MessageType.SHOT_COMMAND, { coord: { x: coord.x, y: coord.y } });
  }

  requestRematch() {
    this._send(MessageType.REMATCH_REQUEST);
  }

  onStateUpdate(cb) {
    this._stateListeners.push(cb);
  }

  onMatchFinished(cb) {
    this._finishListeners.push(cb);
  }

  onOpponentLeft(cb) {
    this._opponentLeftListeners.push(cb);
  }

  notifyLeaving() {
    this._send(MessageType.PLAYER_LEFT, { nickname: this._nickname });
  }

  disconnect({ notifyPeer = true } = {}) {
    this._localDisconnect = true;
    if (this._cancelHandshake) {
      this._cancelHandshake();
      this._cancelHandshake = null;
    }
    this._handshakeResolver = null;
    this._handshakeRejecter = null;
    if (this._joinRetryTimer) {
      clearInterval(this._joinRetryTimer);
      this._joinRetryTimer = null;
    }
    this._stateListeners = [];
    this._finishListeners = [];
    this._opponentLeftListeners = [];
    if (notifyPeer) {
      this.notifyLeaving();
    }
    this.transport.close();
  }
}
