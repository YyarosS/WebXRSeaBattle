import { CellState, ShotOutcome } from './enums.js';
import { Coordinate } from './Coordinate.js';
import { Cell } from './Cell.js';

export class TrackingBoard {
  constructor(size = 10, fleetComposition = new Map([[4, 1], [3, 2], [2, 3], [1, 4]])) {
    this.size = size;
    this._initialComposition = new Map(fleetComposition);
    this.grid = [];
    this.sunkShipsCount = 0;
    this.remainingOpponentShips = new Map();
    this.clear();
  }

  canShootAt(coord) {
    const c = Coordinate.from(coord);
    if (!c.isValid(this.size)) return false;
    return this.grid[c.y][c.x].isShootable();
  }

  applyShotResult(result) {
    if (!result || result.outcome === ShotOutcome.INVALID) return;
    const c = Coordinate.from(result.coord);
    if (!c.isValid(this.size)) return;

    if (result.outcome === ShotOutcome.MISS) {
      this.grid[c.y][c.x].setState(CellState.MISS);
    } else if (result.outcome === ShotOutcome.HIT) {
      this.grid[c.y][c.x].setState(CellState.HIT);
    } else if (result.outcome === ShotOutcome.SUNK) {
      const sunkCells = Array.isArray(result.sunkShipCells) && result.sunkShipCells.length > 0
        ? result.sunkShipCells.map(Coordinate.from).filter((p) => p.isValid(this.size))
        : [c];
      const alreadySunk = sunkCells.every((p) => this.grid[p.y][p.x].state === CellState.SUNK);
      for (const p of sunkCells) {
        this.grid[p.y][p.x].setState(CellState.SUNK);
      }
      this.grid[c.y][c.x].setState(CellState.SUNK);
      this.markHalo(result.haloCells);
      if (!alreadySunk) {
        this.sunkShipsCount += 1;
        const len = sunkCells.length;
        if (this.remainingOpponentShips.has(len)) {
          this.remainingOpponentShips.set(len, Math.max(0, this.remainingOpponentShips.get(len) - 1));
        }
      }
    }
  }

  markHalo(cells) {
    for (const raw of cells || []) {
      const c = Coordinate.from(raw);
      if (c.isValid(this.size) && this.grid[c.y][c.x].state === CellState.EMPTY) {
        this.grid[c.y][c.x].setState(CellState.BLOCKED);
      }
    }
  }

  getCellState(coord) {
    const c = Coordinate.from(coord);
    return c.isValid(this.size) ? this.grid[c.y][c.x].state : null;
  }

  isAllOpponentFleetSunk() {
    for (const count of this.remainingOpponentShips.values()) {
      if (count > 0) return false;
    }
    return true;
  }

  clear() {
    this.sunkShipsCount = 0;
    this.remainingOpponentShips = new Map(this._initialComposition);
    this.grid = Array.from({ length: this.size }, (_, y) =>
      Array.from({ length: this.size }, (_, x) => new Cell(new Coordinate(x, y))),
    );
  }
}
