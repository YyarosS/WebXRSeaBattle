import { CellState } from './enums.js';
import { Coordinate } from './Coordinate.js';

export class Cell {
  constructor(coord, state = CellState.EMPTY, shipId = null) {
    this.coord = Coordinate.from(coord);
    this.state = state;
    this.shipId = shipId;
  }

  isShootable() {
    return this.state === CellState.EMPTY || this.state === CellState.SHIP;
  }

  hasShip() {
    return this.shipId !== null;
  }

  setState(state) {
    this.state = state;
  }

  assignShip(shipId) {
    const hasId = shipId !== null && shipId !== undefined && shipId !== '';
    this.shipId = hasId ? shipId : null;
    this.state = hasId ? CellState.SHIP : CellState.EMPTY;
  }
}
