import { Orientation } from './enums.js';
import { Coordinate } from './Coordinate.js';
import { Ship } from './Ship.js';
import { Board } from './Board.js';

export class FleetRules {
  constructor() {
    this.boardSize = 10;
    this.fleetComposition = new Map([
      [4, 1],
      [3, 2],
      [2, 3],
      [1, 4],
    ]);
    this.allowCornerTouch = false;
    this.extraTurnOnHit = true;
  }

  getTotalShips() {
    let total = 0;
    for (const count of this.fleetComposition.values()) total += count;
    return total;
  }

  getTotalDecks() {
    let total = 0;
    for (const [size, count] of this.fleetComposition.entries()) total += size * count;
    return total;
  }

  validateFleet(ships) {
    if (!Array.isArray(ships) || ships.length !== this.getTotalShips()) return false;

    const counts = new Map();
    const probeBoard = new Board(this.boardSize);

    for (const raw of ships) {
      if (!raw || typeof raw !== 'object') return false;
      if (typeof raw.id !== 'string' || raw.id.trim().length === 0) return false;
      const ship = new Ship(raw.id, raw.size, raw.origin, raw.orientation);
      if (!this.fleetComposition.has(ship.size)) return false;
      counts.set(ship.size, (counts.get(ship.size) || 0) + 1);
      if (counts.get(ship.size) > this.fleetComposition.get(ship.size)) return false;
      if (!probeBoard.placeShip(ship, ship.origin, ship.orientation)) {
        return false;
      }
    }

    for (const [size, expected] of this.fleetComposition.entries()) {
      if ((counts.get(size) || 0) !== expected) return false;
    }
    return true;
  }

  generateRandomPlacement(board) {
    const sizes = [];
    for (const [size, count] of this.fleetComposition.entries()) {
      for (let i = 0; i < count; i += 1) sizes.push(size);
    }

    const boardSize = board.size || this.boardSize;

    for (let attempt = 0; attempt < 100; attempt += 1) {
      board.clear();
      let placedAll = true;
      let shipIndex = 1;

      for (const size of sizes) {
        let placed = false;
        for (let tries = 0; tries < 200; tries += 1) {
          const dir = Math.random() < 0.5 ? Orientation.HORIZONTAL : Orientation.VERTICAL;
          const x = Math.floor(Math.random() * boardSize);
          const y = Math.floor(Math.random() * boardSize);
          const ship = new Ship(`ship-${shipIndex}`, size, new Coordinate(x, y), dir);
          if (board.placeShip(ship, ship.origin, dir)) {
            placed = true;
            shipIndex += 1;
            break;
          }
        }
        if (!placed) {
          placedAll = false;
          break;
        }
      }

      if (placedAll) return [...board.ships];
    }
    board.clear();
    throw new Error('Не удалось сгенерировать случайную расстановку флота');
  }
}
