import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { GamePhase, Orientation, PlayerRole, ShotOutcome, CellState } from '../scripts/game/enums.js';
import { Ship } from '../scripts/game/Ship.js';
import { GameEngine } from '../scripts/game/GameEngine.js';
import { MessageType, BattleOutcome } from '../scripts/server/enums.js';
import { SessionCode, SessionCodeGenerator } from '../scripts/server/SessionCode.js';
import { ProtocolMessage } from '../scripts/server/ProtocolMessage.js';
import {
  IPeerTransport,
  PeerJsTransport,
  BroadcastChannelTransport,
  MqttRelayTransport,
} from '../scripts/server/IPeerTransport.js';
import { FleetAccessPolicy } from '../scripts/server/FleetAccessPolicy.js';
import { PlayerStateView } from '../scripts/server/PlayerStateView.js';
import { StateSynchronizer } from '../scripts/server/StateSynchronizer.js';
import { MatchSummary, BattleHistoryRecord } from '../scripts/server/MatchSummary.js';
import { MatchResultCalculator } from '../scripts/server/MatchResultCalculator.js';
import { IBattleHistoryRepository, LocalFileHistoryRepository } from '../scripts/server/BattleHistoryRepository.js';
import { HostGameSession } from '../scripts/server/HostGameSession.js';
import { LocalHostClientAdapter, PeerSessionClient } from '../scripts/client/IGameSessionClient.js';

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

class MockTransport extends IPeerTransport {
  constructor() {
    super();
    this.sent = [];
    this.hostedId = null;
    this.closed = false;
    this._msgHandlers = [];
    this._discHandlers = [];
  }
  async host(peerId) { this.hostedId = peerId; }
  async connect(peerId) { this.connectedId = peerId; }
  send(peerId, msg) { this.sent.push({ peerId, msg }); }
  onMessage(cb) { this._msgHandlers.push(cb); }
  onDisconnect(cb) { this._discHandlers.push(cb); }
  close() { this.closed = true; }
  emitMessage(peerId, msg) { this._msgHandlers.forEach((cb) => cb(peerId, msg)); }
  emitDisconnect(peerId) { this._discHandlers.forEach((cb) => cb(peerId)); }
}

describe('server/enums & ProtocolMessage', () => {
  it('exposes frozen enums and builds ProtocolMessage', () => {
    assert.ok(Object.isFrozen(MessageType));
    assert.ok(Object.isFrozen(BattleOutcome));
    const msg = new ProtocolMessage({
      type: MessageType.SHOT_COMMAND,
      sessionCode: 'ABC234',
      senderId: 'guest',
      stateVersion: 5,
      payload: { coord: { x: 1, y: 2 } },
    });
    assert.equal(msg.type, MessageType.SHOT_COMMAND);
    assert.equal(msg.stateVersion, 5);
    assert.equal(typeof msg.timestamp, 'number');
  });
});

describe('SessionCode & SessionCodeGenerator', () => {
  it('normalizes, compares with trimmed strings, builds peerId and joinUrl', () => {
    const code = new SessionCode(' ab23cd ');
    assert.equal(code.value, 'AB23CD');
    assert.equal(code.toPeerId(), 'webar-seabattle-AB23CD');
    assert.equal(code.toJoinUrl('https://example.com/game'), 'https://example.com/game?code=AB23CD');
    assert.equal(code.equals(new SessionCode('ab23cd')), true);
    assert.equal(code.equals(' ab23cd '), true);
    assert.equal(code.equals(null), false);

    const gen = new SessionCodeGenerator(6);
    const generated = gen.generate();
    assert.equal(gen.validate(generated.value), true);
    assert.equal(gen.validate('O0I1L2'), false);
    assert.equal(gen.validate('AB2'), false);

    // Non-ASCII / empty codes must not produce a bare prefix peerId
    assert.equal(new SessionCode('   ').toPeerId(), '');
    assert.equal(new SessionCode('АБВГДЕ').toPeerId(), '');
  });
});

describe('IPeerTransport implementations', () => {
  it('throws Not implemented on base IPeerTransport', async () => {
    const base = new IPeerTransport();
    await assert.rejects(() => base.host('a'), /Not implemented/);
    await assert.rejects(() => base.connect('a'), /Not implemented/);
    assert.throws(() => base.send('a', {}), /Not implemented/);
    assert.throws(() => base.onMessage(() => {}), /Not implemented/);
    assert.throws(() => base.onDisconnect(() => {}), /Not implemented/);
    assert.throws(() => base.close(), /Not implemented/);
  });

  it('PeerJsTransport queues messages before open and does not drop replacement conn on old conn close', () => {
    const t = new PeerJsTransport();
    const received = [];
    const disconnected = [];
    t.onMessage((peerId, data) => received.push({ peerId, data }));
    t.onDisconnect((peerId) => disconnected.push(peerId));

    const makeMockConn = (peer, open = false) => {
      const listeners = new Map();
      return {
        peer,
        open,
        sent: [],
        on(ev, fn) {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        emit(ev, ...args) { (listeners.get(ev) || []).forEach((fn) => fn(...args)); },
        send(d) { this.sent.push(d); },
        close() {},
      };
    };

    const conn1 = makeMockConn('p1', false);
    t._bindConnection(conn1);
    t.send('p1', { type: 'QUEUED' });
    assert.equal(conn1.sent.length, 0);
    conn1.open = true;
    conn1.emit('open');
    assert.equal(conn1.sent.length, 1);

    conn1.emit('data', { hello: 1 });
    assert.equal(received.length, 1);

    // Replace with newer connection for same peer whose prev.close() synchronously emits close
    conn1.close = function () { this.emit('close'); };
    const conn2 = makeMockConn('p1', true);
    t._bindConnection(conn2);
    // Sync close on conn1 during replacement must NOT remove conn2 or emit disconnect
    assert.equal(t.connections.get('p1'), conn2);
    assert.equal(disconnected.length, 0);

    // Error on active conn2 cleans up and notifies disconnect
    conn2.emit('error', new Error('boom'));
    assert.equal(t.connections.has('p1'), false);
    assert.equal(disconnected.length, 1);
  });

  it('BroadcastChannelTransport clears handlers on close', () => {
    const t = new BroadcastChannelTransport('test-ch');
    t.onMessage(() => {});
    t.onDisconnect(() => {});
    t.close();
    assert.equal(t._messageHandlers.length, 0);
    assert.equal(t._disconnectHandlers.length, 0);
  });

  it('MqttRelayTransport attaches message handler before subscribe resolves so early messages are not lost', async () => {
    const t = new MqttRelayTransport(['wss://mock']);
    const received = [];
    t.onMessage((from, msg) => received.push({ from, msg }));

    const listeners = new Map();
    const mockClient = {
      connected: true,
      published: [],
      on(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      emit(ev, ...args) { (listeners.get(ev) || []).forEach((fn) => fn(...args)); },
      subscribe(_topic, _opts, cb) {
        cb(null);
        // Immediately deliver an early message right as subscribe completes
        this.emit('message', _topic, JSON.stringify({ from: 'other', msg: { type: 'EARLY' } }));
      },
      publish(topic, payload) { this.published.push({ topic, payload }); },
      end() {},
    };

    const prevWin = globalThis.window;
    let capturedClientId = '';
    globalThis.window = {
      mqtt: {
        connect(_url, opts) {
          capturedClientId = opts?.clientId || '';
          queueMicrotask(() => mockClient.emit('connect'));
          return mockClient;
        },
      },
    };
    try {
      await t.host('host-peer');
      assert.ok(capturedClientId.length > 0 && capturedClientId.length <= 23);
      t.send('guest-peer', { type: 'PING' });
      assert.equal(mockClient.published.length, 1);
      assert.equal(received.length, 1);
      assert.equal(received[0].msg.type, 'EARLY');

      // Disconnect & send -> queued in outbox, then flushed on reconnect
      let reconnected = 0;
      t.onReconnect(() => { reconnected += 1; });
      mockClient.connected = false;
      t.send('guest-peer', { type: 'QUEUED_READY' });
      assert.equal(mockClient.published.length, 1);

      mockClient.connected = true;
      mockClient.emit('connect');
      assert.equal(mockClient.published.length, 2);
      assert.equal(reconnected, 1);
    } finally {
      t.close();
      globalThis.window = prevWin;
    }
  });
});

describe('FleetAccessPolicy & PlayerStateView & StateSynchronizer', () => {
  it('hides opponent un-sunk ships and broadcasts versioned views', () => {
    const engine = new GameEngine();
    engine.registerPlayer('host', 'Host', PlayerRole.HOST);
    engine.registerPlayer('guest', 'Guest', PlayerRole.GUEST);
    engine.startPlacement();
    engine.submitFleet('host', makeValidFleet());
    engine.submitFleet('guest', makeValidFleet());

    const policy = new FleetAccessPolicy();
    assert.equal(policy.canViewOwnShips('host', 'host'), true);
    assert.equal(policy.canViewOwnShips('host', 'guest'), false);

    const filtered = policy.filterOpponentGrid(engine.getPlayer('guest').ownBoard);
    assert.equal(filtered.flat().includes(CellState.SHIP), false);

    const view = policy.buildPlayerView(engine, 'host', 1);
    assert.ok(view instanceof PlayerStateView);
    assert.equal(view.ownShips.length, 10);
    assert.equal(view.sunkOpponentShips.length, 0);
    assert.equal(policy.buildPlayerView(engine, 'missing', 1), null);

    const transport = new MockTransport();
    const sync = new StateSynchronizer(transport, 'ABC234');
    const hostViews = [];
    sync.registerLocalListener('host', { onState: (v) => hostViews.push(v) });
    sync.broadcastState(engine, policy, new Map([['guest', 'peer-g']]));
    assert.equal(hostViews.length, 1);
    assert.equal(hostViews[0].stateVersion, 1);
    assert.equal(transport.sent.length, 1);
    assert.equal(transport.sent[0].peerId, 'peer-g');
  });
});

describe('MatchSummary, MatchResultCalculator & BattleHistoryRepository', () => {
  it('calculates summaries/history records and handles string/timestamp dates', async () => {
    const calc = new MatchResultCalculator();
    assert.equal(calc.formatDuration(null, null), 0);
    assert.equal(calc.formatDuration(new Date(1000), new Date(6000)), 5);
    assert.equal(calc.formatDuration(1000, 6000), 5);
    assert.equal(calc.formatDuration('2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z'), 60);

    const engine = new GameEngine();
    engine.registerPlayer('host', 'Host', PlayerRole.HOST);
    engine.registerPlayer('guest', 'Guest', PlayerRole.GUEST);
    engine.winnerId = 'host';
    engine.startedAt = new Date('2026-05-01T10:00:00');
    engine.finishedAt = new Date('2026-05-01T10:02:00');

    const summary = calc.buildSummary(engine, 'host');
    assert.ok(summary instanceof MatchSummary);
    assert.equal(summary.outcome, BattleOutcome.WIN);
    assert.equal(summary.durationSec, 120);

    const rec = calc.buildHistoryRecord(engine, 'guest');
    assert.ok(rec instanceof BattleHistoryRecord);
    assert.equal(rec.result, BattleOutcome.LOSS);

    // Repository base class
    const baseRepo = new IBattleHistoryRepository();
    await assert.rejects(() => baseRepo.appendRecord(rec), /Not implemented/);
    await assert.rejects(() => baseRepo.loadAll(), /Not implemented/);
    await assert.rejects(() => baseRepo.exportJsonFile(), /Not implemented/);
    await assert.rejects(() => baseRepo.importJsonFile('[]'), /Not implemented/);

    // LocalFileHistoryRepository
    const repo = new LocalFileHistoryRepository('test.json', 'test_key');
    await repo.appendRecord(rec);
    const loaded = await repo.loadAll();
    assert.equal(loaded.length, 1);

    // Import valid & malformed JSON
    const imported = await repo.importJsonFile(JSON.stringify([{ opponentNickname: 'A', result: 'WIN' }]));
    assert.equal(imported.length, 1);
    await assert.rejects(() => repo.importJsonFile(JSON.stringify([null])), /Некорректный формат/);
    await assert.rejects(() => repo.importJsonFile(JSON.stringify({ notArray: true })), /Некорректный формат/);
  });
});

describe('HostGameSession', () => {
  it('handles guest reconnect without stale peerId deleting active guest, guards rematch, and delivers summaries even if historyRepo fails', async () => {
    const transport = new MockTransport();
    const failingRepo = {
      async appendRecord() { throw new Error('disk full'); },
      async loadAll() { return []; },
    };
    const session = new HostGameSession({ transport, historyRepo: failingRepo });
    const summaries = [];
    const leftEvents = [];
    session.synchronizer.registerLocalListener('host', {
      onState: () => {},
      onSummary: (s) => summaries.push(s),
      onOpponentLeft: (info) => leftEvents.push(info),
    });

    const code = await session.createSession('HostNick');
    assert.ok(code.value.length === 6);

    // Guest joins on peer-1, then reconnects on peer-2
    session.handleGuestJoin('peer-1', '  Guest1  ');
    assert.equal(session.engine.getPlayer('guest').nickname, 'Guest1');
    session.handleGuestJoin('peer-2', '   ');
    assert.equal(session.engine.getPlayer('guest').nickname, 'Соперник');

    // Old peer-1 disconnects -> must NOT remove active guest on peer-2!
    transport.emitDisconnect('peer-1');
    assert.equal(leftEvents.length, 0);
    assert.ok(session.engine.getPlayer('guest'));

    // Rematch request during PLACEMENT must be ignored
    session.handleRematchRequest('host');
    session.handleRematchRequest('guest');
    assert.equal(session._rematchVotes.size, 0);

    // Place fleets and start battle
    assert.equal(session.handleFleetSubmit('host', makeValidFleet()), true);
    assert.equal(session.handleFleetSubmit('guest', makeValidFleet()), true);
    assert.equal(session.handleReadyToggle('host', true), true);
    assert.equal(session.handleReadyToggle('guest', true), true);
    assert.equal(session.engine.phase, GamePhase.BATTLE);

    // Host sinks all guest ships
    const guestShips = session.engine.getPlayer('guest').ownBoard.ships;
    for (const s of guestShips) {
      for (const c of s.getOccupiedCells()) {
        if (session.engine.phase === GamePhase.BATTLE) {
          await session.handleShotCommand('host', c);
        }
      }
    }
    assert.equal(session.engine.phase, GamePhase.FINISHED);
    // Even though failingRepo threw, match summary MUST still be delivered to host and guest
    assert.equal(summaries.length, 1);
    assert.equal(
      transport.sent.some((m) => m.msg.type === MessageType.MATCH_FINISHED),
      true,
    );

    // Guest votes rematch then leaves -> vote must be cleared so host alone does not trigger rematch
    session.handleRematchRequest('guest');
    assert.equal(session._rematchVotes.has('guest'), true);
    transport.emitDisconnect('peer-2');
    assert.equal(leftEvents.length, 1);
    assert.equal(session._rematchVotes.has('guest'), false);

    session.handleRematchRequest('host');
    assert.equal(session.engine.phase, GamePhase.FINISHED);

    session.closeSession({ notifyPeer: false });
    assert.equal(transport.closed, true);
  });

  it('rejects third-party peer during BATTLE with JOIN_REJECTED while allowing same peer reconnect, and cleans up on failed createSession', async () => {
    const transport = new MockTransport();
    const session = new HostGameSession({ transport });
    await session.createSession('HostNick');

    assert.equal(session.handleGuestJoin('peer-1', 'Guest1'), true);
    assert.equal(session.handleFleetSubmit('host', makeValidFleet()), true);
    assert.equal(session.handleFleetSubmit('guest', makeValidFleet()), true);
    assert.equal(session.handleReadyToggle('host', true), true);
    assert.equal(session.handleReadyToggle('guest', true), true);
    assert.equal(session.engine.phase, GamePhase.BATTLE);

    // Same peer reconnecting during BATTLE succeeds and receives fresh snapshot
    assert.equal(session.handleGuestJoin('peer-1', 'Guest1'), true);

    // Different peer trying to join during BATTLE is rejected with JOIN_REJECTED
    const sentBefore = transport.sent.length;
    assert.equal(session.handleGuestJoin('intruder-peer', 'Intruder'), false);
    const rejected = transport.sent.slice(sentBefore).find((m) => m.peerId === 'intruder-peer');
    assert.ok(rejected);
    assert.equal(rejected.msg.type, MessageType.JOIN_REJECTED);

    // Failed transport.host() cleans up session state
    const failingTransport = new MockTransport();
    failingTransport.host = async () => { throw new Error('network down'); };
    const failedSession = new HostGameSession({ transport: failingTransport });
    await assert.rejects(() => failedSession.createSession('Host'), /network down/);
    assert.equal(failedSession.sessionCode, null);
    assert.equal(failedSession.engine.getPlayer('host'), null);
  });

  it('re-broadcasts state on transport reconnect, ignores foreign sessionCode, and resets host on guest leave during BATTLE', async () => {
    const transport = new MockTransport();
    const reconnectHandlers = [];
    transport.onReconnect = (cb) => reconnectHandlers.push(cb);

    const session = new HostGameSession({ transport });
    const leftNotices = [];
    session.synchronizer.registerLocalListener('host', {
      onState: () => {},
      onOpponentLeft: (info) => leftNotices.push(info),
    });

    const code = await session.createSession('Host');
    // Foreign sessionCode message must be ignored
    transport.emitMessage('stranger', {
      type: MessageType.JOIN_REQUEST,
      sessionCode: 'WRONG1',
      payload: { nickname: 'Stranger' },
    });
    assert.equal(session.engine.getPlayer('guest'), null);

    // Auto-registration on FLEET_SUBMIT from senderId='guest'
    transport.emitMessage('guest-peer', {
      type: MessageType.FLEET_SUBMIT,
      sessionCode: code.value,
      senderId: 'guest',
      payload: { nickname: 'GuestAuto', ships: makeValidFleet().map((s) => s.toJSON()) },
    });
    assert.equal(session.engine.getPlayer('guest')?.nickname, 'GuestAuto');

    assert.equal(session.handleFleetSubmit('host', makeValidFleet()), true);
    assert.equal(session.handleReadyToggle('host', true), true);
    assert.equal(session.handleReadyToggle('guest', true), true);
    assert.equal(session.engine.phase, GamePhase.BATTLE);

    // Transport reconnect triggers fresh STATE_SNAPSHOT broadcast
    const sentBefore = transport.sent.length;
    reconnectHandlers.forEach((cb) => cb());
    assert.equal(transport.sent.length, sentBefore + 1);
    assert.equal(transport.sent[transport.sent.length - 1].msg.type, MessageType.STATE_SNAPSHOT);

    // notifyPeersHostLeft sends PLAYER_LEFT to connected guest
    session.notifyPeersHostLeft();
    assert.equal(transport.sent[transport.sent.length - 1].msg.type, MessageType.PLAYER_LEFT);

    // Guest disconnect during BATTLE resets host to PLACEMENT and notifies host
    transport.emitDisconnect('guest-peer');
    assert.equal(session.engine.phase, GamePhase.PLACEMENT);
    assert.equal(session.engine.getPlayer('host').ownBoard.ships.length, 0);
    assert.equal(leftNotices.length, 1);
    assert.equal(leftNotices[0].nickname, 'GuestAuto');
  });
});

describe('StateSynchronizer edge cases & MqttRelayTransport failover', () => {
  it('isolates failing local listeners, increments stateVersion monotonically, and delivers control packets', () => {
    const engine = new GameEngine();
    engine.registerPlayer('host', 'Host', PlayerRole.HOST);
    engine.registerPlayer('guest', 'Guest', PlayerRole.GUEST);
    engine.startPlacement();

    const policy = new FleetAccessPolicy();
    const transport = new MockTransport();
    const sync = new StateSynchronizer(transport, 'ABC234');
    const peers = new Map([['guest', 'peer-g']]);

    sync.registerLocalListener('host', {
      onState: () => { throw new Error('UI error'); },
      onSummary: () => { throw new Error('summary UI error'); },
      onOpponentLeft: () => { throw new Error('left UI error'); },
    });

    // Even if local listener throws, remote peer must still receive STATE_SNAPSHOT
    sync.broadcastState(engine, policy, peers);
    sync.broadcastState(engine, policy, peers);
    assert.equal(sync.stateVersion, 2);
    assert.equal(transport.sent.length, 2);
    assert.equal(transport.sent[0].msg.stateVersion, 1);
    assert.equal(transport.sent[1].msg.stateVersion, 2);

    // sendMatchSummary, sendPlayerLeft, sendJoinRejected, notifyLocalOpponentLeft
    sync.sendMatchSummary('peer-g', { outcome: BattleOutcome.LOSS }, 'host');
    sync.sendPlayerLeft('peer-g', { nickname: 'Host' });
    sync.sendJoinRejected('peer-x', 'Busy');
    sync.notifyLocalOpponentLeft('host', { nickname: 'Guest' });

    const types = transport.sent.map((m) => m.msg.type);
    assert.ok(types.includes(MessageType.MATCH_FINISHED));
    assert.ok(types.includes(MessageType.PLAYER_LEFT));
    assert.ok(types.includes(MessageType.JOIN_REJECTED));

    sync.unregisterLocalListener('host');
    assert.equal(sync._localListeners.size, 0);
    sync.registerLocalListener('host', { onState: () => {} });
    sync.clearLocalListeners();
    assert.equal(sync._localListeners.size, 0);
  });

  it('MqttRelayTransport fails over to second broker, supports switchToNextBroker, and ignores malformed/self packets', async () => {
    const t = new MqttRelayTransport(['wss://bad-broker', 'wss://good-broker-1', 'wss://good-broker-2']);
    const received = [];
    t.onMessage((from, msg) => received.push({ from, msg }));

    // Invalid peerId rejected immediately
    await assert.rejects(() => t.host('bad peer!'), /Некорректный идентификатор/);
    await assert.rejects(() => t.connect('bad peer!'), /Некорректный код/);

    const makeMockClient = (shouldFail) => {
      const listeners = new Map();
      return {
        connected: !shouldFail,
        options: { reconnectPeriod: 0 },
        on(ev, fn) {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        emit(ev, ...args) { (listeners.get(ev) || []).forEach((fn) => fn(...args)); },
        subscribe(_topic, _opts, cb) { cb(null); },
        publish() {},
        end() {},
      };
    };

    const clientsByUrl = new Map();
    const prevWin = globalThis.window;
    globalThis.window = {
      mqtt: {
        connect(url) {
          const fail = url.includes('bad-broker');
          const c = makeMockClient(fail);
          clientsByUrl.set(url, c);
          queueMicrotask(() => {
            if (fail) c.emit('error', new Error('broker down'));
            else c.emit('connect');
          });
          return c;
        },
      },
    };

    try {
      await t.host('host-1');
      assert.equal(t._activeBrokerIndex, 1);

      // Malformed JSON and self-echo must be ignored
      const c1 = clientsByUrl.get('wss://good-broker-1');
      c1.emit('message', 'topic', '{not-json');
      c1.emit('message', 'topic', JSON.stringify({ from: 'host-1', msg: { type: 'ECHO' } }));
      c1.emit('message', 'topic', JSON.stringify({ from: 'guest-1', msg: { type: 'OK' } }));
      assert.equal(received.length, 1);
      assert.equal(received[0].msg.type, 'OK');

      // switchToNextBroker advances to broker 2, then returns false when exhausted
      assert.equal(await t.switchToNextBroker(), true);
      assert.equal(t._activeBrokerIndex, 2);
      assert.equal(await t.switchToNextBroker(), false);
    } finally {
      t.close();
      globalThis.window = prevWin;
    }
  });
});

describe('End-to-end two-player synchronization (Host + Guest)', () => {
  it('synchronizes lobby, fleet isolation, turns, match finish, and mutual rematch over paired transport', async () => {
    // Paired in-memory transport simulating real bidirectional network
    const bus = new Map();
    class PairedTransport extends IPeerTransport {
      constructor() {
        super();
        this.localId = '';
        this._msg = [];
        this._disc = [];
      }
      async host(peerId) {
        this.localId = peerId;
        bus.set(peerId, this);
      }
      async connect(peerId) {
        this.localId = 'guest-peer-e2e';
        this.remoteId = peerId;
        bus.set(this.localId, this);
      }
      send(peerId, msg) {
        const target = bus.get(peerId);
        if (target) {
          const cloned = JSON.parse(JSON.stringify(msg));
          target._msg.forEach((cb) => cb(this.localId, cloned));
        }
      }
      onMessage(cb) { this._msg.push(cb); }
      onDisconnect(cb) { this._disc.push(cb); }
      close() { bus.delete(this.localId); }
    }

    const hostTransport = new PairedTransport();
    const guestTransport = new PairedTransport();
    const hostSession = new HostGameSession({ transport: hostTransport });
    const hostClient = new LocalHostClientAdapter(hostSession);
    const guestClient = new PeerSessionClient(guestTransport);

    const hostViews = [];
    const guestViews = [];
    const hostSummaries = [];
    const guestSummaries = [];
    hostClient.onStateUpdate((v) => hostViews.push(v));
    guestClient.onStateUpdate((v) => guestViews.push(v));
    hostClient.onMatchFinished((s) => hostSummaries.push(s));
    guestClient.onMatchFinished((s) => guestSummaries.push(s));

    // 1. Host creates room & guest connects
    const code = await hostClient.connect('', 'HostPlayer');
    await guestClient.connect(code.value, 'GuestPlayer');
    assert.equal(guestViews.length >= 1, true);
    assert.equal(hostViews[hostViews.length - 1].opponentJoined, true);
    assert.equal(guestViews[guestViews.length - 1].opponentNickname, 'HostPlayer');

    // 2. Both submit fleets and confirm readiness
    hostClient.submitFleet(makeValidFleet());
    guestClient.submitFleet(makeValidFleet());
    hostClient.setReady(true);
    guestClient.setReady(true);

    const lastHost = hostViews[hostViews.length - 1];
    const lastGuest = guestViews[guestViews.length - 1];
    assert.equal(lastHost.phase, GamePhase.BATTLE);
    assert.equal(lastGuest.phase, GamePhase.BATTLE);
    assert.equal(lastHost.stateVersion, lastGuest.stateVersion);

    // 3. Fleet isolation: neither side sees enemy un-sunk ships
    assert.equal(lastHost.sunkOpponentShips.length, 0);
    assert.equal(lastGuest.sunkOpponentShips.length, 0);
    assert.equal(lastHost.trackingGrid.flat().includes(CellState.SHIP), false);
    assert.equal(lastGuest.trackingGrid.flat().includes(CellState.SHIP), false);

    // 4. Turn alternation on miss, repeat turn on hit/sunk
    await hostClient.fireShot({ x: 9, y: 9 }); // miss -> guest's turn
    assert.equal(guestViews[guestViews.length - 1].currentTurnPlayerId, 'guest');

    // Guest sinks all host ships
    for (const s of makeValidFleet()) {
      for (const c of s.getOccupiedCells()) {
        if (guestViews[guestViews.length - 1].phase === GamePhase.BATTLE) {
          guestClient.fireShot(c);
          await new Promise((r) => setImmediate(r));
        }
      }
    }

    assert.equal(hostViews[hostViews.length - 1].phase, GamePhase.FINISHED);
    assert.equal(guestViews[guestViews.length - 1].phase, GamePhase.FINISHED);
    assert.equal(hostSummaries.length, 1);
    assert.equal(guestSummaries.length, 1);
    assert.equal(hostSummaries[0].outcome, BattleOutcome.LOSS);
    assert.equal(guestSummaries[0].outcome, BattleOutcome.WIN);

    // 5. Mutual rematch resets both players to PLACEMENT with fresh stateVersion
    hostClient.requestRematch();
    assert.equal(hostViews[hostViews.length - 1].phase, GamePhase.FINISHED);
    guestClient.requestRematch();
    assert.equal(hostViews[hostViews.length - 1].phase, GamePhase.PLACEMENT);
    assert.equal(guestViews[guestViews.length - 1].phase, GamePhase.PLACEMENT);

    hostClient.disconnect({ notifyPeer: false });
    guestClient.disconnect({ notifyPeer: false });
  });
});
