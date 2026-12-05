export class Coordinate {
  constructor(x, y) {
    this.x = Number(x);
    this.y = Number(y);
  }

  static from(raw) {
    return raw instanceof Coordinate ? raw : new Coordinate(raw.x, raw.y);
  }

  isValid(boardSize = 10) {
    return (
      Number.isInteger(this.x) &&
      Number.isInteger(this.y) &&
      this.x >= 0 &&
      this.x < boardSize &&
      this.y >= 0 &&
      this.y < boardSize
    );
  }

  equals(other) {
    return Boolean(other) && this.x === other.x && this.y === other.y;
  }

  toKey() {
    return `${this.x},${this.y}`;
  }
}
