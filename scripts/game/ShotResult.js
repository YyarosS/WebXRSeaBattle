import { ShotOutcome } from './enums.js';
import { Coordinate } from './Coordinate.js';

export class ShotResult {
  constructor({
    shooterId = '',
    coord,
    outcome = ShotOutcome.INVALID,
    sunkShipCells = [],
    haloCells = [],
    nextTurnPlayerId = '',
    isGameOver = false,
  } = {}) {
    this.shooterId = shooterId;
    this.coord = Coordinate.from(coord);
    this.outcome = outcome;
    this.sunkShipCells = Array.isArray(sunkShipCells) ? sunkShipCells.map((c) => Coordinate.from(c)) : [];
    this.haloCells = Array.isArray(haloCells) ? haloCells.map((c) => Coordinate.from(c)) : [];
    this.nextTurnPlayerId = nextTurnPlayerId;
    this.isGameOver = Boolean(isGameOver);
  }
}
