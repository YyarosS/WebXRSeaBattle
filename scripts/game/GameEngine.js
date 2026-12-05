import { GamePhase, PlayerRole, ShotOutcome } from './enums.js';
import { Coordinate } from './Coordinate.js';
import { Ship } from './Ship.js';
import { ShotResult } from './ShotResult.js';
import { FleetRules } from './FleetRules.js';
import { Player } from './Player.js';

export class GameEngine {
  constructor(rules = new FleetRules()) {
    this.phase = GamePhase.LOBBY;
    this.players = new Map();
    this.currentTurnPlayerId = '';
    this.winnerId = null;
    this.rules = rules;
    this.turnHistory = [];
    this.startedAt = null;
    this.finishedAt = null;
  }

  registerPlayer(id, nick, role = PlayerRole.HOST) {
    if (typeof id !== 'string' || id.trim().length === 0) return null;
    if (this.phase === GamePhase.BATTLE || this.phase === GamePhase.FINISHED) return null;
    if (this.players.has(id)) return this.players.get(id);
    if (this.players.size >= 2) return null;

    const player = new Player(id, nick, role, this.rules.boardSize, this.rules.fleetComposition);
    this.players.set(id, player);
    return player;
  }

  startPlacement() {
    this.phase = GamePhase.PLACEMENT;
    this.currentTurnPlayerId = '';
    this.winnerId = null;
    this.turnHistory = [];
    this.startedAt = null;
    this.finishedAt = null;
    for (const player of this.players.values()) {
      player.isReady = false;
    }
  }

  submitFleet(playerId, ships) {
    const player = this.players.get(playerId);
    if (!player || this.phase !== GamePhase.PLACEMENT || this.players.size < 2) return false;
    if (!this.rules.validateFleet(ships)) return false;

    player.isReady = false;
    player.ownBoard.clear();
    for (const raw of ships) {
      const ship = new Ship(raw.id, raw.size, raw.origin, raw.orientation);
      player.ownBoard.placeShip(ship, ship.origin, ship.orientation);
    }
    return true;
  }

  setPlayerReady(playerId, ready) {
    const player = this.players.get(playerId);
    if (!player || this.phase !== GamePhase.PLACEMENT) return false;
    if (ready && this.players.size < 2) return false;
    if (ready && !player.hasCompleteFleet(this.rules)) return false;

    player.isReady = Boolean(ready);
    if (this.areBothPlayersReady()) {
      const host = [...this.players.values()].find((p) => p.role === PlayerRole.HOST);
      this.startBattle(host ? host.id : playerId);
    }
    return true;
  }

  areBothPlayersReady() {
    if (this.players.size < 2) return false;
    return [...this.players.values()].every((p) => p.isReady && p.hasCompleteFleet(this.rules));
  }

  startBattle(firstTurnId) {
    if (this.players.size < 2) return false;
    this.phase = GamePhase.BATTLE;
    this.currentTurnPlayerId = this.players.has(firstTurnId)
      ? firstTurnId
      : (this.players.keys().next().value || '');
    this.winnerId = null;
    this.turnHistory = [];
    this.startedAt = new Date();
    this.finishedAt = null;
    return true;
  }

  getOpponent(playerId) {
    for (const [id, player] of this.players.entries()) {
      if (id !== playerId) return player;
    }
    return null;
  }

  canShoot(shooterId, coord) {
    if (this.phase !== GamePhase.BATTLE) return false;
    if (shooterId !== this.currentTurnPlayerId) return false;
    const shooter = this.players.get(shooterId);
    const target = this.getOpponent(shooterId);
    if (!shooter || !target) return false;
    const c = Coordinate.from(coord);
    return c.isValid(this.rules.boardSize) && shooter.trackingBoard.canShootAt(c);
  }

  processShot(shooterId, coord) {
    const c = Coordinate.from(coord);
    if (!this.canShoot(shooterId, c)) {
      return new ShotResult({
        shooterId,
        coord: c,
        outcome: ShotOutcome.INVALID,
        nextTurnPlayerId: this.currentTurnPlayerId,
      });
    }

    const shooter = this.players.get(shooterId);
    const target = this.getOpponent(shooterId);
    const result = target.receiveShot(c);
    result.shooterId = shooterId;
    if (result.outcome === ShotOutcome.INVALID) {
      result.nextTurnPlayerId = this.currentTurnPlayerId;
      return result;
    }

    shooter.recordShotResult(result);

    const winner = this.checkVictory();
    if (winner) {
      result.isGameOver = true;
      result.nextTurnPlayerId = '';
      this.currentTurnPlayerId = '';
      this.winnerId = winner;
      this.phase = GamePhase.FINISHED;
      this.finishedAt = new Date();
    } else {
      const keepTurn =
        this.rules.extraTurnOnHit &&
        (result.outcome === ShotOutcome.HIT || result.outcome === ShotOutcome.SUNK);
      this.currentTurnPlayerId = keepTurn ? shooterId : target.id;
      result.nextTurnPlayerId = this.currentTurnPlayerId;
    }

    this.turnHistory.push(result);
    return result;
  }

  checkVictory() {
    for (const [id, player] of this.players.entries()) {
      if (player.hasLost()) {
        const winner = this.getOpponent(id);
        return winner ? winner.id : null;
      }
    }
    return null;
  }

  getPlayer(playerId) {
    return this.players.get(playerId) || null;
  }

  resetForRematch() {
    for (const player of this.players.values()) {
      player.reset();
    }
    this.startPlacement();
  }
}
