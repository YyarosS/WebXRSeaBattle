import { PlayerRole } from './enums.js';
import { Board } from './Board.js';
import { TrackingBoard } from './TrackingBoard.js';
import { MatchStats } from './MatchStats.js';

export class Player {
  constructor(id, nickname, role = PlayerRole.HOST, boardSize = 10, fleetComposition = undefined) {
    this.id = id;
    const trimmed = String(nickname ?? '').trim().slice(0, 32);
    this.nickname = trimmed || 'Игрок';
    this.role = role;
    this.isReady = false;
    this.ownBoard = new Board(boardSize);
    this.trackingBoard = new TrackingBoard(boardSize, fleetComposition);
    this.stats = new MatchStats();
  }

  placeShip(ship, origin, dir) {
    const ok = this.ownBoard.placeShip(ship, origin, dir);
    if (ok) this.isReady = false;
    return ok;
  }

  removeShip(shipId) {
    const ok = this.ownBoard.removeShip(shipId);
    if (ok) this.isReady = false;
    return ok;
  }

  autoPlaceFleet(rules) {
    this.isReady = false;
    return rules.generateRandomPlacement(this.ownBoard);
  }

  hasCompleteFleet(rules) {
    return rules.validateFleet(this.ownBoard.ships);
  }

  receiveShot(coord) {
    return this.ownBoard.receiveShot(coord);
  }

  recordShotResult(result) {
    if (!result) return false;
    const applied = this.trackingBoard.applyShotResult(result);
    if (applied) {
      this.stats.recordShot(result.outcome);
    }
    return applied;
  }

  hasLost() {
    return this.ownBoard.allShipsSunk();
  }

  reset() {
    this.isReady = false;
    this.ownBoard.clear();
    this.trackingBoard.clear();
    this.stats.reset();
  }
}
