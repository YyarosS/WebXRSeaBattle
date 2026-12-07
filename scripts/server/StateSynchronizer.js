import { MessageType } from './enums.js';
import { ProtocolMessage } from './ProtocolMessage.js';

export class StateSynchronizer {
  constructor(transport, sessionCode = '') {
    this.stateVersion = 0;
    this.transport = transport;
    this.sessionCode = sessionCode;
    this._localListeners = new Map(); // playerId -> { onState, onSummary }
  }

  setSessionCode(code) {
    this.sessionCode = code;
  }

  registerLocalListener(playerId, handlers) {
    this._localListeners.set(playerId, handlers);
  }

  unregisterLocalListener(playerId) {
    this._localListeners.delete(playerId);
  }

  clearLocalListeners() {
    this._localListeners.clear();
  }

  nextVersion() {
    this.stateVersion += 1;
    return this.stateVersion;
  }

  broadcastState(engine, policy, peers, lastShotResult = null) {
    const version = this.nextVersion();
    for (const playerId of engine.players.keys()) {
      const view = policy.buildPlayerView(engine, playerId, version, lastShotResult);
      if (!view) continue;

      const local = this._localListeners.get(playerId);
      if (local && local.onState) {
        try {
          local.onState(view);
        } catch (err) {
          console.warn('Ошибка локального слушателя состояния:', err);
        }
      }

      const peerId = peers.get(playerId);
      if (peerId) {
        this.sendSnapshot(peerId, view);
      }
    }
  }

  sendSnapshot(peerId, view) {
    if (!peerId || !this.transport) return;
    const msg = new ProtocolMessage({
      type: MessageType.STATE_SNAPSHOT,
      sessionCode: this.sessionCode,
      senderId: 'host',
      stateVersion: view.stateVersion,
      payload: { view },
    });
    this.transport.send(peerId, msg);
  }

  sendMatchSummary(peerId, summary, localPlayerId = null) {
    if (localPlayerId) {
      const local = this._localListeners.get(localPlayerId);
      if (local && local.onSummary) {
        try {
          local.onSummary(summary);
        } catch (err) {
          console.warn('Ошибка локального слушателя итогов матча:', err);
        }
      }
    }
    if (peerId && this.transport) {
      const msg = new ProtocolMessage({
        type: MessageType.MATCH_FINISHED,
        sessionCode: this.sessionCode,
        senderId: 'host',
        stateVersion: this.stateVersion,
        payload: { summary },
      });
      this.transport.send(peerId, msg);
    }
  }

  sendPlayerLeft(peerId, info = {}) {
    if (!peerId || !this.transport) return;
    const msg = new ProtocolMessage({
      type: MessageType.PLAYER_LEFT,
      sessionCode: this.sessionCode,
      senderId: 'host',
      stateVersion: this.stateVersion,
      payload: info,
    });
    this.transport.send(peerId, msg);
  }

  sendJoinRejected(peerId, reason = '') {
    if (!peerId || !this.transport) return;
    const msg = new ProtocolMessage({
      type: MessageType.JOIN_REJECTED,
      sessionCode: this.sessionCode,
      senderId: 'host',
      stateVersion: this.stateVersion,
      payload: { reason },
    });
    this.transport.send(peerId, msg);
  }

  notifyLocalOpponentLeft(playerId, info = {}) {
    const local = this._localListeners.get(playerId);
    if (local && local.onOpponentLeft) {
      try {
        local.onOpponentLeft(info);
      } catch (err) {
        console.warn('Ошибка локального слушателя выхода соперника:', err);
      }
    }
  }
}
