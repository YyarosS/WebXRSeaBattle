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
    if (!result || result.outcome === ShotOutcome.INVALID) return false;
    const c = Coordinate.from(result.coord);
    if (!c.isValid(this.size)) return false;

    const currentState = this.grid[c.y][c.x].state;

    if (result.outcome === ShotOutcome.MISS) {
      if (currentState !== CellState.EMPTY) return false;
      this.grid[c.y][c.x].setState(CellState.MISS);
      return true;
    }

    if (result.outcome === ShotOutcome.HIT) {
      if (currentState === CellState.HIT || currentState === CellState.SUNK) return false;
      this.grid[c.y][c.x].setState(CellState.HIT);
      return true;
    }

    if (result.outcome === ShotOutcome.SUNK) {
      const seen = new Set();
      const sunkCells = [];
      if (Array.isArray(result.sunkShipCells)) {
        for (const raw of result.sunkShipCells) {
          const p = Coordinate.from(raw);
          const key = p.toKey();
          if (p.isValid(this.size) && !seen.has(key)) {
            seen.add(key);
            sunkCells.push(p);
          }
        }
      }
      if (sunkCells.length === 0) {
        sunkCells.push(c);
      }

      const alreadySunk = sunkCells.every((p) => this.grid[p.y][p.x].state === CellState.SUNK);
      for (const p of sunkCells) {
        this.grid[p.y][p.x].setState(CellState.SUNK);
      }
      this.grid[c.y][c.x].setState(CellState.SUNK);
      this.markHalo(result.haloCells);
      if (alreadySunk) return false;

      this.sunkShipsCount += 1;
      const len = sunkCells.length;
      if (this.remainingOpponentShips.has(len)) {
        this.remainingOpponentShips.set(len, Math.max(0, this.remainingOpponentShips.get(len) - 1));
      }
      return true;
    }

    return false;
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
