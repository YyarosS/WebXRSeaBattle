import { GamePhase, PlayerRole, ShotOutcome } from '../game/enums.js';
import { GameEngine } from '../game/GameEngine.js';
import { MessageType } from './enums.js';
import { SessionCodeGenerator } from './SessionCode.js';
import { FleetAccessPolicy } from './FleetAccessPolicy.js';
import { StateSynchronizer } from './StateSynchronizer.js';
import { MatchResultCalculator } from './MatchResultCalculator.js';
import { LocalFileHistoryRepository } from './BattleHistoryRepository.js';

export class HostGameSession {
  constructor({
    transport,
    engine = new GameEngine(),
    codeGenerator = new SessionCodeGenerator(),
    accessPolicy = new FleetAccessPolicy(),
    resultCalculator = new MatchResultCalculator(),
    historyRepo = new LocalFileHistoryRepository(),
  }) {
    this.sessionCode = null;
    this.engine = engine;
    this.transport = transport;
    this.codeGenerator = codeGenerator;
    this.accessPolicy = accessPolicy;
    this.synchronizer = new StateSynchronizer(transport);
    this.resultCalculator = resultCalculator;
    this.historyRepo = historyRepo;
    this.connectedPeers = new Map(); // playerId -> peerId
    this._peerToPlayer = new Map();  // peerId -> playerId
    this.hostPlayerId = 'host';
    this._rematchVotes = new Set();

    this._bindTransportEvents();
  }

  _bindTransportEvents() {
    this.transport.onMessage((peerId, msg) => this._onRemoteMessage(peerId, msg));
    this.transport.onDisconnect((peerId) => {
      this._handlePeerLeft(peerId);
    });
    if (typeof this.transport.onReconnect === 'function') {
      this.transport.onReconnect(() => {
        if (this.connectedPeers.size > 0) {
          this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
        }
      });
    }
  }

  _handlePeerLeft(peerId, payload = {}) {
    const playerId = this._peerToPlayer.get(peerId);
    if (!playerId) return;
    if (this.connectedPeers.get(playerId) !== peerId) {
      this._peerToPlayer.delete(peerId);
      return;
    }
    const nickname = this.engine.getPlayer(playerId)?.nickname || payload?.nickname || '';
    this._peerToPlayer.delete(peerId);
    this.connectedPeers.delete(playerId);
    this._rematchVotes.delete(playerId);
    this.engine.players.delete(playerId);

    const host = this.engine.getPlayer(this.hostPlayerId);
    if (this.engine.phase === GamePhase.BATTLE) {
      host?.reset();
      this.engine.startPlacement();
    } else if (this.engine.phase === GamePhase.PLACEMENT && host) {
      host.isReady = false;
    }
    this.synchronizer.notifyLocalOpponentLeft(this.hostPlayerId, { nickname });
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
  }

  _ensureGuestRegistered(peerId, nick = 'Соперник') {
    if (typeof peerId !== 'string' || !peerId.trim()) return null;
    const guestId = 'guest';
    const prevPeerId = this.connectedPeers.get(guestId);
    const inLobbyOrPlacement =
      this.engine.phase === GamePhase.LOBBY || this.engine.phase === GamePhase.PLACEMENT;

    if (prevPeerId && prevPeerId !== peerId) {
      // Во время боя или на экране итогов не допускаем подмену активного соперника
      if (!inLobbyOrPlacement) return null;
      // В лобби/расстановке разрешаем переподключение гостя с новым peerId
      this._peerToPlayer.delete(prevPeerId);
      const existingGuest = this.engine.getPlayer(guestId);
      if (existingGuest) {
        existingGuest.ownBoard.clear();
        existingGuest.isReady = false;
      }
    } else if (!prevPeerId && !inLobbyOrPlacement) {
      return null;
    }

    const sanitizedNick = String(nick ?? '').trim().slice(0, 32) || 'Соперник';
    if (!this.engine.getPlayer(guestId)) {
      const reg = this.engine.registerPlayer(guestId, sanitizedNick, PlayerRole.GUEST);
      if (!reg) return null;
    } else {
      this.engine.getPlayer(guestId).nickname = sanitizedNick;
    }

    this.connectedPeers.set(guestId, peerId);
    this._peerToPlayer.set(peerId, guestId);

    if (this.engine.phase === GamePhase.LOBBY) {
      this.engine.startPlacement();
    }
    return guestId;
  }

  _onRemoteMessage(peerId, msg) {
    if (!msg || typeof msg !== 'object' || !msg.type) return;
    if (
      this.sessionCode &&
      msg.sessionCode &&
      String(msg.sessionCode).trim().toUpperCase() !== this.sessionCode.value
    ) {
      return;
    }
    let playerId = this._peerToPlayer.get(peerId);

    switch (msg.type) {
      case MessageType.JOIN_REQUEST:
        this.handleGuestJoin(peerId, msg.payload?.nickname || 'Гость');
        break;
      case MessageType.FLEET_SUBMIT:
        if (!playerId && msg.senderId === 'guest') {
          playerId = this._ensureGuestRegistered(peerId, msg.payload?.nickname || 'Гость');
        }
        if (playerId) this.handleFleetSubmit(playerId, msg.payload?.ships || []);
        break;
      case MessageType.PLAYER_READY:
        if (!playerId && msg.senderId === 'guest') {
          playerId = this._ensureGuestRegistered(peerId, msg.payload?.nickname || 'Гость');
        }
        if (playerId) {
          this.handleReadyToggle(playerId, Boolean(msg.payload?.ready), msg.payload?.ships || null);
        }
        break;
      case MessageType.SHOT_COMMAND:
        if (playerId && msg.payload?.coord) {
          this.handleShotCommand(playerId, msg.payload.coord).catch(() => {});
        }
        break;
      case MessageType.REMATCH_REQUEST:
        if (playerId) this.handleRematchRequest(playerId);
        break;
      case MessageType.PLAYER_LEFT:
        this._handlePeerLeft(peerId, msg.payload || {});
        break;
      default:
        break;
    }
  }

  async createSession(hostNick = 'Капитан') {
    this.connectedPeers.clear();
    this._peerToPlayer.clear();
    this._rematchVotes.clear();

    const sanitizedHostNick = String(hostNick ?? '').trim().slice(0, 32) || 'Капитан';
    this.engine.registerPlayer(this.hostPlayerId, sanitizedHostNick, PlayerRole.HOST);
    this.engine.startPlacement();

    const code = this.codeGenerator.generate();
    this.sessionCode = code;
    this.synchronizer.setSessionCode(code.value);
    try {
      await this.transport.host(code.toPeerId());
    } catch (err) {
      this.sessionCode = null;
      this.synchronizer.setSessionCode('');
      this.engine.players.delete(this.hostPlayerId);
      throw err;
    }

    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    return this.sessionCode;
  }

  handleGuestJoin(peerId, nick = 'Соперник') {
    const guestId = this._ensureGuestRegistered(peerId, nick);
    if (!guestId) {
      if (typeof peerId === 'string' && peerId.trim()) {
        const reason =
          this.engine.phase === GamePhase.BATTLE || this.engine.phase === GamePhase.FINISHED
            ? 'Игра в этой комнате уже началась.'
            : 'Не удалось подключиться к комнате.';
        this.synchronizer.sendJoinRejected(peerId, reason);
      }
      return false;
    }
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    return true;
  }

  handleFleetSubmit(playerId, ships) {
    if (!this.engine.submitFleet(playerId, ships)) return false;
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    return true;
  }

  handleReadyToggle(playerId, ready, ships = null) {
    if (ready && Array.isArray(ships) && ships.length > 0) {
      if (!this.engine.submitFleet(playerId, ships)) return false;
    }
    const ok = this.engine.setPlayerReady(playerId, ready);
    if (ok) {
      this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    }
    return ok;
  }

  async handleShotCommand(playerId, coord) {
    const result = this.engine.processShot(playerId, coord);
    if (result.outcome === ShotOutcome.INVALID) return result;

    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers, result);

    if (result.isGameOver && this.engine.phase === GamePhase.FINISHED) {
      await this._finalizeMatch();
    }
    return result;
  }

  async _finalizeMatch() {
    // Фиксируем запись истории и итоги синхронно до любых await, чтобы реванш не стёр статистику
    const hostRecord = this.resultCalculator.buildHistoryRecord(this.engine, this.hostPlayerId);
    const deliveries = [];
    for (const playerId of this.engine.players.keys()) {
      deliveries.push({
        summary: this.resultCalculator.buildSummary(this.engine, playerId),
        peerId: this.connectedPeers.get(playerId) || null,
        localId: playerId === this.hostPlayerId ? this.hostPlayerId : null,
      });
    }

    try {
      await this.historyRepo.appendRecord(hostRecord);
    } catch {
      // Ошибка записи истории не должна блокировать отправку итогов матча игрокам
    }

    for (const { peerId, summary, localId } of deliveries) {
      this.synchronizer.sendMatchSummary(peerId, summary, localId);
    }
  }

  handleRematchRequest(playerId) {
    if (this.engine.phase !== GamePhase.FINISHED) return;
    if (!this.engine.players.has(playerId) || this.engine.players.size < 2) return;
    this._rematchVotes.add(playerId);
    if (this._rematchVotes.size >= this.engine.players.size) {
      this._rematchVotes.clear();
      this.engine.resetForRematch();
      this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    }
  }

  notifyPeersHostLeft() {
    const nickname = this.engine.getPlayer(this.hostPlayerId)?.nickname || '';
    for (const peerId of this.connectedPeers.values()) {
      this.synchronizer.sendPlayerLeft(peerId, { nickname });
    }
  }

  closeSession({ notifyPeer = true } = {}) {
    if (notifyPeer) {
      this.notifyPeersHostLeft();
    }
    this.synchronizer.clearLocalListeners();
    this.transport.close();
    this.connectedPeers.clear();
    this._peerToPlayer.clear();
    this._rematchVotes.clear();
  }
}
