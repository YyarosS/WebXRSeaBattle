import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { GamePhase, PlayerRole, ShotOutcome, Orientation, CellState } from '../scripts/game/enums.js';
import { Coordinate } from '../scripts/game/Coordinate.js';
import { Cell } from '../scripts/game/Cell.js';
import { Ship } from '../scripts/game/Ship.js';
import { ShotResult } from '../scripts/game/ShotResult.js';
import { Board } from '../scripts/game/Board.js';
import { TrackingBoard } from '../scripts/game/TrackingBoard.js';
import { FleetRules } from '../scripts/game/FleetRules.js';
import { MatchStats } from '../scripts/game/MatchStats.js';
import { Player } from '../scripts/game/Player.js';
import { GameEngine } from '../scripts/game/GameEngine.js';

function makeValidFleet() {
  return [
    new Ship('s4-1', 4, { x: 0, y: 0 }, Orientation.HORIZONTAL),
    new Ship('s3-1', 3, { x: 5, y: 0 }, Orientation.HORIZONTAL),
    new Ship('s3-2', 3, { x: 0, y: 2 }, Orientation.HORIZONTAL),
    new Ship('s2-1', 2, { x: 4, y: 2 }, Orientation.HORIZONTAL),
    new Ship('s2-2', 2, { x: 7, y: 2 }, Orientation.HORIZONTAL),
    new Ship('s2-3', 2, { x: 0, y: 4 }, Orientation.HORIZONTAL),
    new Ship('s1-1', 1, { x: 3, y: 4 }, Orientation.HORIZONTAL),
    new Ship('s1-2', 1, { x: 5, y: 4 }, Orientation.HORIZONTAL),
    new Ship('s1-3', 1, { x: 7, y: 4 }, Orientation.HORIZONTAL),
    new Ship('s1-4', 1, { x: 9, y: 4 }, Orientation.HORIZONTAL),
  ];
}

describe('game/enums', () => {
  it('exposes frozen enum objects', () => {
    assert.ok(Object.isFrozen(GamePhase));
    assert.ok(Object.isFrozen(PlayerRole));
    assert.ok(Object.isFrozen(ShotOutcome));
    assert.ok(Object.isFrozen(Orientation));
    assert.ok(Object.isFrozen(CellState));
    assert.equal(GamePhase.BATTLE, 'BATTLE');
  });
});

describe('Coordinate', () => {
  it('constructs, validates, compares, and serializes keys', () => {
    const c = new Coordinate(3, 7);
    assert.equal(c.isValid(10), true);
    assert.equal(c.toKey(), '3,7');
    assert.equal(c.equals(new Coordinate(3, 7)), true);
    assert.equal(c.equals({ x: 3, y: 7 }), true);
    assert.equal(c.equals(null), false);
    assert.equal(Coordinate.from(c), c);
    assert.deepEqual(Coordinate.from({ x: 1, y: 2 }), new Coordinate(1, 2));
  });

  it('rejects out-of-bounds, non-integer, null, empty-string, and boolean coordinates', () => {
    assert.equal(new Coordinate(-1, 0).isValid(10), false);
    assert.equal(new Coordinate(10, 0).isValid(10), false);
    assert.equal(new Coordinate(1.5, 2).isValid(10), false);
    assert.equal(new Coordinate(null, 0).isValid(10), false);
    assert.equal(new Coordinate('', 0).isValid(10), false);
    assert.equal(new Coordinate(false, true).isValid(10), false);
    assert.equal(Coordinate.from(null).isValid(10), false);
    assert.equal(Coordinate.from(undefined).isValid(10), false);
  });
});

describe('Cell', () => {
  it('handles state transitions and ship assignment including falsy-like id', () => {
    const cell = new Cell({ x: 0, y: 0 });
    assert.equal(cell.isShootable(), true);
    assert.equal(cell.hasShip(), false);

    cell.assignShip('ship-1');
    assert.equal(cell.hasShip(), true);
    assert.equal(cell.state, CellState.SHIP);
    assert.equal(cell.isShootable(), true);

    cell.setState(CellState.HIT);
    assert.equal(cell.isShootable(), false);

    cell.assignShip(0);
    assert.equal(cell.hasShip(), true);
    assert.equal(cell.state, CellState.SHIP);

    cell.assignShip(null);
    assert.equal(cell.hasShip(), false);
    assert.equal(cell.state, CellState.EMPTY);
  });
});

describe('Ship', () => {
  it('computes occupied cells, halo cells, hits, health, and serialization', () => {
    const hShip = new Ship('s1', 3, { x: 1, y: 1 }, Orientation.HORIZONTAL);
    assert.deepEqual(
      hShip.getOccupiedCells().map((c) => c.toKey()),
      ['1,1', '2,1', '3,1'],
    );
    assert.equal(hShip.occupies({ x: 2, y: 1 }), true);
    assert.equal(hShip.occupies({ x: 2, y: 2 }), false);

    const halo = hShip.getHaloCells(10);
    assert.equal(halo.length, 12);
    assert.equal(halo.some((c) => c.equals({ x: 2, y: 1 })), false);

    assert.equal(hShip.registerHit({ x: 9, y: 9 }), false);
    assert.equal(hShip.registerHit({ x: 1, y: 1 }), true);
    assert.equal(hShip.registerHit({ x: 1, y: 1 }), false);
    assert.equal(hShip.getRemainingHealth(), 2);
    assert.equal(hShip.isSunk(), false);

    hShip.registerHit({ x: 2, y: 1 });
    hShip.registerHit({ x: 3, y: 1 });
    assert.equal(hShip.isSunk(), true);
    assert.equal(hShip.getRemainingHealth(), 0);

    const roundtrip = Ship.fromJSON(hShip.toJSON());
    assert.equal(roundtrip.id, 's1');
    assert.equal(roundtrip.isSunk(), true);
  });

  it('rejects invalid orientation or non-positive size and ignores bogus hits in fromJSON', () => {
    const badDir = new Ship('bad', 3, { x: 0, y: 0 }, 'DIAGONAL');
    assert.deepEqual(badDir.getOccupiedCells(), []);

    const zeroShip = new Ship('zero', 0, { x: 0, y: 0 }, Orientation.HORIZONTAL);
    assert.deepEqual(zeroShip.getOccupiedCells(), []);
    assert.equal(zeroShip.isSunk(), false);

    const poisoned = Ship.fromJSON({
      id: 'p1',
      size: 2,
      origin: { x: 0, y: 0 },
      orientation: Orientation.HORIZONTAL,
      hits: ['0,0', '9,9', 'bogus'],
    });
    assert.equal(poisoned.hits.size, 1);
    assert.equal(poisoned.isSunk(), false);
  });
});

describe('ShotResult', () => {
  it('normalizes coordinates and boolean flags', () => {
    const r = new ShotResult({
      shooterId: 'host',
      coord: { x: 2, y: 3 },
      outcome: ShotOutcome.SUNK,
      sunkShipCells: [{ x: 2, y: 3 }],
      haloCells: [{ x: 1, y: 2 }],
      nextTurnPlayerId: 'host',
      isGameOver: 1,
    });
    assert.ok(r.coord instanceof Coordinate);
    assert.ok(r.sunkShipCells[0] instanceof Coordinate);
    assert.ok(r.haloCells[0] instanceof Coordinate);
    assert.equal(r.isGameOver, true);
  });
});

describe('Board', () => {
  it('places, removes, receives shots, marks halo, and detects allShipsSunk', () => {
    const board = new Board(10);
    assert.equal(board.allShipsSunk(), false);
    assert.equal(board.getCell({ x: 10, y: 0 }), null);

    const ship = new Ship('s1', 2, { x: 0, y: 0 }, Orientation.HORIZONTAL);
    assert.equal(board.canPlaceShip(2, { x: 0, y: 0 }, Orientation.HORIZONTAL), true);
    assert.equal(board.placeShip(ship), true);

    // Adjacent/corner touch is disallowed
    assert.equal(board.canPlaceShip(1, { x: 2, y: 1 }, Orientation.HORIZONTAL), false);

    // Duplicate ship ID must be rejected
    const dup = new Ship('s1', 1, { x: 5, y: 5 }, Orientation.HORIZONTAL);
    assert.equal(board.placeShip(dup), false);

    // Invalid direction or size must be rejected
    assert.equal(board.canPlaceShip(4, { x: 5, y: 5 }, 'INVALID'), false);
    assert.equal(board.canPlaceShip(0, { x: 5, y: 5 }, Orientation.HORIZONTAL), false);

    // Miss
    const miss = board.receiveShot({ x: 5, y: 5 });
    assert.equal(miss.outcome, ShotOutcome.MISS);
    assert.equal(board.receiveShot({ x: 5, y: 5 }).outcome, ShotOutcome.INVALID);

    // Hit then Sunk
    const hit = board.receiveShot({ x: 0, y: 0 });
    assert.equal(hit.outcome, ShotOutcome.HIT);
    assert.equal(hit.isGameOver, false);

    const sunk = board.receiveShot({ x: 1, y: 0 });
    assert.equal(sunk.outcome, ShotOutcome.SUNK);
    assert.equal(sunk.isGameOver, true);
    assert.equal(board.getCell({ x: 2, y: 0 }).state, CellState.BLOCKED);
    assert.equal(board.allShipsSunk(), true);

    // Remove ship
    assert.equal(board.removeShip('s1'), true);
    assert.equal(board.removeShip('nonexistent'), false);
    assert.equal(board.getCell({ x: 0, y: 0 }).hasShip(), false);
  });
});

describe('TrackingBoard', () => {
  it('tracks shots, marks halo, and ignores duplicate SUNK applications', () => {
    const tb = new TrackingBoard(10, new Map([[2, 1]]));
    assert.equal(tb.canShootAt({ x: 0, y: 0 }), true);
    assert.equal(tb.canShootAt({ x: -1, y: 0 }), false);
    assert.equal(tb.getCellState({ x: 0, y: 0 }), CellState.EMPTY);
    assert.equal(tb.getCellState({ x: 99, y: 0 }), null);

    tb.applyShotResult(new ShotResult({ coord: { x: 5, y: 5 }, outcome: ShotOutcome.MISS }));
    assert.equal(tb.canShootAt({ x: 5, y: 5 }), false);
    assert.equal(tb.getCellState({ x: 5, y: 5 }), CellState.MISS);

    tb.applyShotResult(new ShotResult({ coord: { x: 0, y: 0 }, outcome: ShotOutcome.HIT }));
    assert.equal(tb.getCellState({ x: 0, y: 0 }), CellState.HIT);

    const sunkRes = new ShotResult({
      coord: { x: 1, y: 0 },
      outcome: ShotOutcome.SUNK,
      sunkShipCells: [{ x: 0, y: 0 }, { x: 1, y: 0 }],
      haloCells: [{ x: 2, y: 0 }, { x: 0, y: 1 }],
    });
    tb.applyShotResult(sunkRes);
    assert.equal(tb.sunkShipsCount, 1);
    assert.equal(tb.isAllOpponentFleetSunk(), true);
    assert.equal(tb.getCellState({ x: 2, y: 0 }), CellState.BLOCKED);

    // Applying the same SUNK result again must not double-count
    tb.applyShotResult(sunkRes);
    assert.equal(tb.sunkShipsCount, 1);

    tb.clear();
    assert.equal(tb.sunkShipsCount, 0);
    assert.equal(tb.isAllOpponentFleetSunk(), false);
  });
});

describe('FleetRules', () => {
  it('validates fleets, rejects malformed or duplicate-ID fleets, and generates random placement', () => {
    const rules = new FleetRules();
    assert.equal(rules.getTotalShips(), 10);
    assert.equal(rules.getTotalDecks(), 20);

    const validFleet = makeValidFleet();
    assert.equal(rules.validateFleet(validFleet), true);
    assert.equal(rules.validateFleet(validFleet.slice(0, 9)), false);
    assert.equal(rules.validateFleet(null), false);
    assert.equal(rules.validateFleet([null, ...validFleet.slice(1)]), false);

    // Duplicate ID
    const dupIdFleet = validFleet.map((s) => s.toJSON());
    dupIdFleet[1].id = dupIdFleet[0].id;
    assert.equal(rules.validateFleet(dupIdFleet), false);

    // Invalid orientation
    const badDirFleet = validFleet.map((s) => s.toJSON());
    badDirFleet[0].orientation = 'DIAGONAL';
    assert.equal(rules.validateFleet(badDirFleet), false);

    // Random placement
    const board = new Board(10);
    const placed = rules.generateRandomPlacement(board);
    assert.equal(placed.length, 10);
    assert.equal(rules.validateFleet(placed), true);
  });
});

describe('MatchStats', () => {
  it('records valid shot outcomes and ignores INVALID or unknown outcomes', () => {
    const stats = new MatchStats();
    stats.recordShot(ShotOutcome.INVALID);
    stats.recordShot('UNKNOWN_OUTCOME');
    assert.equal(stats.totalShots, 0);

    stats.recordShot(ShotOutcome.MISS);
    stats.recordShot(ShotOutcome.HIT);
    stats.recordShot(ShotOutcome.SUNK);
    assert.equal(stats.totalShots, 3);
    assert.equal(stats.hits, 2);
    assert.equal(stats.misses, 1);
    assert.equal(stats.shipsSunk, 1);
    assert.equal(stats.accuracyPercent, 66.7);

    stats.reset();
    assert.equal(stats.totalShots, 0);
    assert.equal(stats.accuracyPercent, 0);
  });
});

describe('Player', () => {
  it('sanitizes whitespace nicknames and resets ready when board is edited', () => {
    const p = new Player('p1', '   ', PlayerRole.HOST);
    assert.equal(p.nickname, 'Игрок');

    const rules = new FleetRules();
    p.autoPlaceFleet(rules);
    assert.equal(p.hasCompleteFleet(rules), true);
    p.isReady = true;

    const firstId = p.ownBoard.ships[0].id;
    assert.equal(p.removeShip(firstId), true);
    assert.equal(p.isReady, false);

    p.isReady = true;
    p.reset();
    assert.equal(p.isReady, false);
    assert.equal(p.ownBoard.ships.length, 0);
  });
});

describe('GameEngine', () => {
  it('runs a full match lifecycle and guards against pre-damaged fleets and rematch state leaks', () => {
    const engine = new GameEngine();
    const host = engine.registerPlayer('host', 'Host', PlayerRole.HOST);
    const guest = engine.registerPlayer('guest', 'Guest', PlayerRole.GUEST);
    assert.equal(engine.getOpponent('host'), guest);
    assert.equal(engine.getPlayer('missing'), null);

    engine.startPlacement();
    assert.equal(engine.phase, GamePhase.PLACEMENT);

    // Poisoned fleet with pre-filled hits must NOT remain damaged after submitFleet
    const poisonedFleet = makeValidFleet().map((s) => ({
      ...s.toJSON(),
      hits: s.getOccupiedCells().map((c) => c.toKey()),
    }));
    assert.equal(engine.submitFleet('host', poisonedFleet), true);
    assert.equal(host.hasLost(), false);
    assert.equal(host.ownBoard.ships.every((s) => s.hits.size === 0), true);

    assert.equal(engine.setPlayerReady('host', true), true);
    assert.equal(host.isReady, true);
    // Re-submitting fleet resets readiness
    assert.equal(engine.submitFleet('host', makeValidFleet()), true);
    assert.equal(host.isReady, false);

    assert.equal(engine.setPlayerReady('host', true), true);
    assert.equal(engine.submitFleet('guest', makeValidFleet()), true);
    assert.equal(engine.setPlayerReady('guest', true), true);

    assert.equal(engine.phase, GamePhase.BATTLE);
    assert.equal(engine.currentTurnPlayerId, 'host');

    // Guest cannot shoot out of turn
    assert.equal(engine.canShoot('guest', { x: 0, y: 0 }), false);
    const invalidOutOfTurn = engine.processShot('guest', { x: 0, y: 0 });
    assert.equal(invalidOutOfTurn.outcome, ShotOutcome.INVALID);

    // Host misses -> turn passes to guest
    const miss = engine.processShot('host', { x: 9, y: 9 });
    assert.equal(miss.outcome, ShotOutcome.MISS);
    assert.equal(engine.currentTurnPlayerId, 'guest');

    // Guest hits -> keeps turn
    const hit = engine.processShot('guest', { x: 0, y: 0 });
    assert.equal(hit.outcome, ShotOutcome.HIT);
    assert.equal(engine.currentTurnPlayerId, 'guest');

    // Sink all host ships
    for (const ship of host.ownBoard.ships) {
      for (const c of ship.getOccupiedCells()) {
        if (guest.trackingBoard.canShootAt(c) && engine.phase === GamePhase.BATTLE) {
          engine.processShot('guest', c);
        }
      }
    }
    assert.equal(engine.phase, GamePhase.FINISHED);
    assert.equal(engine.winnerId, 'guest');
    assert.ok(engine.finishedAt instanceof Date);

    // Rematch clears currentTurnPlayerId and resets players
    engine.resetForRematch();
    assert.equal(engine.phase, GamePhase.PLACEMENT);
    assert.equal(engine.currentTurnPlayerId, '');
    assert.equal(engine.winnerId, null);
    assert.equal(host.isReady, false);
    assert.equal(guest.isReady, false);
  });

  it('rejects third player, incomplete fleet readiness, vertical out-of-bounds ships, and shots at blocked halo cells', () => {
    const engine = new GameEngine();
    assert.ok(engine.registerPlayer('host', 'Host', PlayerRole.HOST));
    assert.ok(engine.registerPlayer('guest', 'Guest', PlayerRole.GUEST));
    assert.equal(engine.registerPlayer('extra', 'Extra', PlayerRole.GUEST), null);

    const board = new Board(10);
    assert.equal(board.canPlaceShip(4, { x: 0, y: 7 }, Orientation.VERTICAL), false);
    assert.equal(board.canPlaceShip(4, { x: 0, y: 6 }, Orientation.VERTICAL), true);

    engine.startPlacement();
    // Ready without complete fleet must fail
    assert.equal(engine.setPlayerReady('host', true), false);

    assert.equal(engine.submitFleet('host', makeValidFleet()), true);
    assert.equal(engine.submitFleet('guest', makeValidFleet()), true);
    assert.equal(engine.setPlayerReady('host', true), true);
    assert.equal(engine.setPlayerReady('guest', true), true);

    // Host sinks guest's 1-deck ship at (3,4) -> halo cell (3,3) becomes BLOCKED
    const sunk = engine.processShot('host', { x: 3, y: 4 });
    assert.equal(sunk.outcome, ShotOutcome.SUNK);
    assert.equal(engine.currentTurnPlayerId, 'host');

    // Shooting at BLOCKED halo cell (3,3) is INVALID and must NOT pass turn to guest
    const blockedShot = engine.processShot('host', { x: 3, y: 3 });
    assert.equal(blockedShot.outcome, ShotOutcome.INVALID);
    assert.equal(engine.currentTurnPlayerId, 'host');
  });
});
