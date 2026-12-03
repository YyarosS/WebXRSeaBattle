export const GamePhase = Object.freeze({
  LOBBY: 'LOBBY',
  PLACEMENT: 'PLACEMENT',
  BATTLE: 'BATTLE',
  FINISHED: 'FINISHED',
});

export const PlayerRole = Object.freeze({
  HOST: 'HOST',
  GUEST: 'GUEST',
});

export const ShotOutcome = Object.freeze({
  MISS: 'MISS',
  HIT: 'HIT',
  SUNK: 'SUNK',
  INVALID: 'INVALID',
});

export const Orientation = Object.freeze({
  HORIZONTAL: 'HORIZONTAL',
  VERTICAL: 'VERTICAL',
});

export const CellState = Object.freeze({
  EMPTY: 'EMPTY',
  SHIP: 'SHIP',
  MISS: 'MISS',
  HIT: 'HIT',
  SUNK: 'SUNK',
  BLOCKED: 'BLOCKED',
});
