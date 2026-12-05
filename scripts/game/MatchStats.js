import { ShotOutcome } from './enums.js';

export class MatchStats {
  constructor() {
    this.reset();
  }

  recordShot(outcome) {
    if (outcome !== ShotOutcome.HIT && outcome !== ShotOutcome.SUNK && outcome !== ShotOutcome.MISS) {
      return;
    }
    this.totalShots += 1;
    if (outcome === ShotOutcome.HIT || outcome === ShotOutcome.SUNK) {
      this.hits += 1;
      if (outcome === ShotOutcome.SUNK) {
        this.shipsSunk += 1;
      }
    } else if (outcome === ShotOutcome.MISS) {
      this.misses += 1;
    }
    this.accuracyPercent = this.totalShots > 0
      ? Math.round((this.hits / this.totalShots) * 1000) / 10
      : 0;
  }

  reset() {
    this.totalShots = 0;
    this.hits = 0;
    this.misses = 0;
    this.shipsSunk = 0;
    this.accuracyPercent = 0;
  }
}
