import { Orientation } from './enums.js';
import { Coordinate } from './Coordinate.js';

export class Ship {
  constructor(id, size, origin, orientation = Orientation.HORIZONTAL) {
    this.id = id;
    this.size = Number(size);
    this.origin = Coordinate.from(origin);
    this.orientation = orientation;
    this.hits = new Set();
  }

  getOccupiedCells() {
    const cells = [];
    for (let i = 0; i < this.size; i += 1) {
      const x = this.orientation === Orientation.HORIZONTAL ? this.origin.x + i : this.origin.x;
      const y = this.orientation === Orientation.VERTICAL ? this.origin.y + i : this.origin.y;
      cells.push(new Coordinate(x, y));
    }
    return cells;
  }

  getHaloCells(boardSize = 10) {
    const occupied = this.getOccupiedCells();
    const occupiedKeys = new Set(occupied.map((c) => c.toKey()));
    const seen = new Set();
    const halo = [];

    for (const cell of occupied) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const candidate = new Coordinate(cell.x + dx, cell.y + dy);
          const key = candidate.toKey();
          if (candidate.isValid(boardSize) && !occupiedKeys.has(key) && !seen.has(key)) {
            seen.add(key);
            halo.push(candidate);
          }
        }
      }
    }
    return halo;
  }

  occupies(coord) {
    const target = Coordinate.from(coord);
    return this.getOccupiedCells().some((c) => c.equals(target));
  }

  registerHit(coord) {
    const target = Coordinate.from(coord);
    if (!this.occupies(target)) return false;
    const key = target.toKey();
    if (this.hits.has(key)) return false;
    this.hits.add(key);
    return true;
  }

  isSunk() {
    return this.hits.size >= this.size;
  }

  getRemainingHealth() {
    return Math.max(0, this.size - this.hits.size);
  }

  toJSON() {
    return {
      id: this.id,
      size: this.size,
      origin: { x: this.origin.x, y: this.origin.y },
      orientation: this.orientation,
      hits: [...this.hits],
    };
  }

  static fromJSON(raw) {
    const ship = new Ship(raw.id, raw.size, raw.origin, raw.orientation);
    if (Array.isArray(raw.hits)) {
      raw.hits.forEach((k) => ship.hits.add(k));
    }
    return ship;
  }
}
