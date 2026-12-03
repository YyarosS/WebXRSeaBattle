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
  }) {
    this.shooterId = shooterId;
    this.coord = Coordinate.from(coord);
    this.outcome = outcome;
    this.sunkShipCells = sunkShipCells.map(Coordinate.from);
    this.haloCells = haloCells.map(Coordinate.from);
    this.nextTurnPlayerId = nextTurnPlayerId;
    this.isGameOver = Boolean(isGameOver);
  }
}
