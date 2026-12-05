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
    this.synchronizer.notifyLocalOpponentLeft(this.hostPlayerId, { nickname });
  }

  _ensureGuestRegistered(peerId, nick = 'Соперник') {
    const guestId = 'guest';
    const prevPeerId = this.connectedPeers.get(guestId);
    if (prevPeerId && prevPeerId !== peerId) {
      this._peerToPlayer.delete(prevPeerId);
    }
    this.connectedPeers.set(guestId, peerId);
    this._peerToPlayer.set(peerId, guestId);

    const sanitizedNick = String(nick ?? '').trim().slice(0, 32) || 'Соперник';
    if (!this.engine.getPlayer(guestId)) {
      this.engine.registerPlayer(guestId, sanitizedNick, PlayerRole.GUEST);
    } else {
      this.engine.getPlayer(guestId).nickname = sanitizedNick;
    }

    if (this.engine.phase === GamePhase.LOBBY) {
      this.engine.startPlacement();
    }
    return guestId;
  }

  _onRemoteMessage(peerId, msg) {
    if (!msg || !msg.type) return;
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
        if (playerId && msg.payload?.coord) this.handleShotCommand(playerId, msg.payload.coord);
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
    this.sessionCode = this.codeGenerator.generate();
    this.synchronizer.setSessionCode(this.sessionCode.value);
    await this.transport.host(this.sessionCode.toPeerId());

    this.engine.registerPlayer(this.hostPlayerId, hostNick, PlayerRole.HOST);
    this.engine.startPlacement();
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    return this.sessionCode;
  }

  handleGuestJoin(peerId, nick = 'Соперник') {
    this._ensureGuestRegistered(peerId, nick);
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
  }

  handleFleetSubmit(playerId, ships) {
    if (!this.engine.submitFleet(playerId, ships)) return false;
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
    return true;
  }

  handleReadyToggle(playerId, ready, ships = null) {
    if (ready && Array.isArray(ships) && ships.length > 0) {
      this.engine.submitFleet(playerId, ships);
    }
    const ok = this.engine.setPlayerReady(playerId, ready);
    this.synchronizer.broadcastState(this.engine, this.accessPolicy, this.connectedPeers);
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
    try {
      const hostRecord = this.resultCalculator.buildHistoryRecord(this.engine, this.hostPlayerId);
      await this.historyRepo.appendRecord(hostRecord);
    } catch {
      // Ошибка записи истории не должна блокировать отправку итогов матча игрокам
    }

    for (const playerId of this.engine.players.keys()) {
      const summary = this.resultCalculator.buildSummary(this.engine, playerId);
      const peerId = this.connectedPeers.get(playerId) || null;
      const localId = playerId === this.hostPlayerId ? this.hostPlayerId : null;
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
    this.transport.close();
    this.connectedPeers.clear();
    this._peerToPlayer.clear();
    this._rematchVotes.clear();
  }
}
