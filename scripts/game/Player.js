import { PlayerRole } from './enums.js';
import { Board } from './Board.js';
import { TrackingBoard } from './TrackingBoard.js';
import { MatchStats } from './MatchStats.js';

export class Player {
  constructor(id, nickname, role = PlayerRole.HOST, boardSize = 10) {
    this.id = id;
    this.nickname = (nickname || 'Игрок').trim().slice(0, 32);
    this.role = role;
    this.isReady = false;
    this.ownBoard = new Board(boardSize);
    this.trackingBoard = new TrackingBoard(boardSize);
    this.stats = new MatchStats();
  }

  placeShip(ship, origin, dir) {
    return this.ownBoard.placeShip(ship, origin, dir);
  }

  removeShip(shipId) {
    return this.ownBoard.removeShip(shipId);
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
    this.trackingBoard.applyShotResult(result);
    this.stats.recordShot(result.outcome);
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
