import { CellState, Orientation, ShotOutcome } from './enums.js';
import { Coordinate } from './Coordinate.js';
import { Cell } from './Cell.js';
import { Ship } from './Ship.js';
import { ShotResult } from './ShotResult.js';

export class Board {
  constructor(size = 10) {
    this.size = size;
    this.grid = [];
    this.ships = [];
    this.clear();
  }

  getCell(coord) {
    const c = Coordinate.from(coord);
    return c.isValid(this.size) ? this.grid[c.y][c.x] : null;
  }

  canPlaceShip(size, origin, dir = Orientation.HORIZONTAL) {
    if (!Number.isInteger(size) || size <= 0 || size > this.size) return false;
    if (dir !== Orientation.HORIZONTAL && dir !== Orientation.VERTICAL) return false;
    const probe = new Ship('__probe__', size, origin, dir);
    const cells = probe.getOccupiedCells();
    if (cells.length !== size || !cells.every((c) => c.isValid(this.size))) return false;

    const toCheck = [...cells, ...probe.getHaloCells(this.size)];
    return toCheck.every((c) => !this.getCell(c).hasShip());
  }

  placeShip(ship, origin, dir) {
    if (!ship || typeof ship.id !== 'string' || ship.id.trim().length === 0) return false;
    if (this.ships.some((s) => s.id === ship.id)) return false;
    const targetOrigin = origin ? Coordinate.from(origin) : ship.origin;
    const targetDir = dir || ship.orientation;
    if (!this.canPlaceShip(ship.size, targetOrigin, targetDir)) return false;

    ship.origin = targetOrigin;
    ship.orientation = targetDir;
    ship.hits.clear();
    for (const c of ship.getOccupiedCells()) {
      this.getCell(c).assignShip(ship.id);
    }
    this.ships.push(ship);
    return true;
  }

  removeShip(shipId) {
    const idx = this.ships.findIndex((s) => s.id === shipId);
    if (idx === -1) return false;
    const [removed] = this.ships.splice(idx, 1);
    for (const c of removed.getOccupiedCells()) {
      const cell = this.getCell(c);
      if (cell) cell.assignShip(null);
    }
    return true;
  }

  receiveShot(coord) {
    const c = Coordinate.from(coord);
    const cell = this.getCell(c);
    if (!cell || !cell.isShootable()) {
      return new ShotResult({ coord: c, outcome: ShotOutcome.INVALID });
    }

    if (!cell.hasShip()) {
      cell.setState(CellState.MISS);
      return new ShotResult({ coord: c, outcome: ShotOutcome.MISS });
    }

    const ship = this.ships.find((s) => s.id === cell.shipId);
    if (!ship) {
      return new ShotResult({ coord: c, outcome: ShotOutcome.INVALID });
    }
    ship.registerHit(c);

    if (ship.isSunk()) {
      const sunkCells = ship.getOccupiedCells();
      sunkCells.forEach((sc) => this.getCell(sc).setState(CellState.SUNK));
      const haloCells = this.markHaloAroundShip(ship);
      return new ShotResult({
        coord: c,
        outcome: ShotOutcome.SUNK,
        sunkShipCells: sunkCells,
        haloCells,
        isGameOver: this.allShipsSunk(),
      });
    }

    cell.setState(CellState.HIT);
    return new ShotResult({ coord: c, outcome: ShotOutcome.HIT });
  }

  markHaloAroundShip(ship) {
    const marked = [];
    for (const c of ship.getHaloCells(this.size)) {
      const cell = this.getCell(c);
      if (cell && cell.state === CellState.EMPTY) {
        cell.setState(CellState.BLOCKED);
        marked.push(c);
      }
    }
    return marked;
  }

  allShipsSunk() {
    return this.ships.length > 0 && this.ships.every((s) => s.isSunk());
  }

  clear() {
    this.ships = [];
    this.grid = Array.from({ length: this.size }, (_, y) =>
      Array.from({ length: this.size }, (_, x) => new Cell(new Coordinate(x, y))),
    );
  }
}
