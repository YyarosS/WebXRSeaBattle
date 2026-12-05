function toStrictNumber(val) {
  if (typeof val === 'number') return val;
  if (typeof val === 'string' && val.trim() !== '') return Number(val);
  return NaN;
}

export class Coordinate {
  constructor(x, y) {
    this.x = toStrictNumber(x);
    this.y = toStrictNumber(y);
  }

  static from(raw) {
    if (raw instanceof Coordinate) return raw;
    if (!raw || typeof raw !== 'object') return new Coordinate(NaN, NaN);
    return new Coordinate(raw.x, raw.y);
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
