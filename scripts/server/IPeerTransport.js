/**
 * Интерфейс сетевого транспорта P2P (IPeerTransport).
 */
export class IPeerTransport {
  async host(_peerId) { throw new Error('Not implemented'); }
  async connect(_peerId) { throw new Error('Not implemented'); }
  send(_peerId, _msg) { throw new Error('Not implemented'); }
  onMessage(_cb) { throw new Error('Not implemented'); }
  onDisconnect(_cb) { throw new Error('Not implemented'); }
  close() { throw new Error('Not implemented'); }
}

const DEFAULT_PEER_OPTIONS = {
  debug: 1,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
    ],
  },
};

function formatPeerError(err, action) {
  const type = err?.type || '';
  if (type === 'peer-unavailable') {
    return 'Комната с таким кодом не найдена. Проверьте код или убедитесь, что хост в сети.';
  }
  if (type === 'unavailable-id') {
    return 'Код комнаты уже занят. Попробуйте создать комнату ещё раз.';
  }
  if (type === 'network' || type === 'server-error' || type === 'socket-error') {
    return 'Не удалось подключиться к сигнальному серверу PeerJS. Проверьте сеть или включите «Локальный режим» для игры в двух вкладках.';
  }
  const base = err?.message || 'Неизвестная ошибка сети';
  return action === 'host'
    ? `Не удалось создать комнату: ${base}`
    : `Не удалось подключиться к комнате: ${base}`;
}

/**
 * Транспорт поверх PeerJS (WebRTC DataChannel).
 */
export class PeerJsTransport extends IPeerTransport {
  constructor(peerOptions = {}) {
    super();
    this.peerOptions = {
      ...DEFAULT_PEER_OPTIONS,
      ...peerOptions,
      config: {
        ...DEFAULT_PEER_OPTIONS.config,
        ...(peerOptions.config || {}),
      },
    };
    this.peer = null;
    this.connections = new Map();
    this._pendingQueues = new Map();
    this._messageHandlers = [];
    this._disconnectHandlers = [];
  }

  _requirePeerCtor() {
    const PeerCtor = typeof window !== 'undefined' ? window.Peer : null;
    if (!PeerCtor) {
      throw new Error('PeerJS не загружен. Проверьте доступ к интернету или включите «Локальный режим».');
    }
    return PeerCtor;
  }

  _bindConnection(conn) {
    if (!conn || conn.__bound) return;
    conn.__bound = true;
    this.connections.set(conn.peer, conn);

    const flushQueue = () => {
      const queue = this._pendingQueues.get(conn.peer);
      if (!queue || queue.length === 0) return;
      while (queue.length > 0 && conn.open) {
        conn.send(queue.shift());
      }
    };

    if (conn.open) {
      flushQueue();
    } else {
      conn.on('open', flushQueue);
    }

    conn.on('data', (data) => {
      this._messageHandlers.forEach((cb) => cb(conn.peer, data));
    });
    conn.on('close', () => {
      this.connections.delete(conn.peer);
      this._pendingQueues.delete(conn.peer);
      this._disconnectHandlers.forEach((cb) => cb(conn.peer));
    });
    conn.on('error', () => {
      this.connections.delete(conn.peer);
    });
  }

  host(peerId, timeoutMs = 12000) {
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };

      const timer = setTimeout(() => {
        this.close();
        done(reject, new Error('Таймаут подключения к серверу PeerJS. Проверьте интернет или используйте «Локальный режим».'));
      }, timeoutMs);

      this.peer = new PeerCtor(peerId, this.peerOptions);
      this.peer.on('open', () => done(resolve));
      this.peer.on('error', (err) => {
        if (!settled) {
          this.close();
          done(reject, new Error(formatPeerError(err, 'host')));
        }
      });
      // Подписываемся на data СРАЗУ при входящем соединении, чтобы не потерять первый JOIN_REQUEST
      this.peer.on('connection', (conn) => {
        this._bindConnection(conn);
      });
    });
  }

  connect(peerId, timeoutMs = 12000) {
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };

      const timer = setTimeout(() => {
        this.close();
        done(reject, new Error('Таймаут подключения к комнате. Проверьте код сессии или включите «Локальный режим».'));
      }, timeoutMs);

      this.peer = new PeerCtor(undefined, this.peerOptions);
      this.peer.on('error', (err) => {
        if (!settled) {
          this.close();
          done(reject, new Error(formatPeerError(err, 'connect')));
        }
      });
      this.peer.on('open', () => {
        const conn = this.peer.connect(peerId, { reliable: true });
        this._bindConnection(conn);
        if (conn.open) {
          done(resolve);
        } else {
          conn.on('open', () => done(resolve));
        }
        conn.on('error', (err) => {
          if (!settled) {
            this.close();
            done(reject, new Error(formatPeerError(err, 'connect')));
          }
        });
      });
    });
  }

  send(peerId, msg) {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      conn.send(msg);
      return;
    }
    if (conn) {
      const queue = this._pendingQueues.get(peerId) || [];
      queue.push(msg);
      this._pendingQueues.set(peerId, queue);
    }
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  close() {
    const conns = [...this.connections.values()];
    const peer = this.peer;
    this.connections.clear();
    this._pendingQueues.clear();
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    this.peer = null;

    const finalize = () => {
      for (const conn of conns) {
        try { conn.close(); } catch { /* ignore */ }
      }
      if (peer) {
        try { peer.destroy(); } catch { /* ignore */ }
      }
    };

    if (conns.length > 0) {
      setTimeout(finalize, 150);
    } else {
      finalize();
    }
  }
}

/**
 * Локальный транспорт между вкладками браузера (BroadcastChannel) для отладки без сети.
 */
export class BroadcastChannelTransport extends IPeerTransport {
  constructor(channelName = 'webxr-seabattle-p2p') {
    super();
    this.channelName = channelName;
    this.channel = null;
    this._localPeerId = '';
    this._messageHandlers = [];
    this._disconnectHandlers = [];
  }

  _open(localPeerId) {
    this._localPeerId = localPeerId;
    if (typeof BroadcastChannel === 'undefined') {
      throw new Error('BroadcastChannel не поддерживается в этой среде');
    }
    this.channel = new BroadcastChannel(this.channelName);
    this.channel.addEventListener('message', (event) => {
      const envelope = event.data;
      if (!envelope || envelope.from === this._localPeerId) return;
      if (envelope.to && envelope.to !== this._localPeerId) return;
      this._messageHandlers.forEach((cb) => cb(envelope.from, envelope.msg));
    });
  }

  async host(peerId) {
    this._open(peerId);
  }

  async connect(peerId) {
    const guestId = `guest-${Math.random().toString(36).slice(2, 8)}`;
    this._open(guestId);
    this._remotePeerId = peerId;
  }

  send(peerId, msg) {
    if (!this.channel) return;
    this.channel.postMessage({ from: this._localPeerId, to: peerId, msg });
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  close() {
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
  }
}

const DEFAULT_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

const MQTT_TOPIC_PREFIX = 'webxr-seabattle/v1/inbox/';

/**
 * Сетевой транспорт поверх MQTT over WebSockets (WSS) — работает на ПК и смартфонах
 * без проблем с NAT и при недоступности публичного сервера 0.peerjs.com.
 */
export class MqttRelayTransport extends IPeerTransport {
  constructor(brokers = DEFAULT_MQTT_BROKERS) {
    super();
    this.brokers = brokers;
    this.client = null;
    this._localPeerId = '';
    this._activeBrokerIndex = -1;
    this._outbox = [];
    this._pendingPublishes = 0;
    this._onDrain = null;
    this._closed = false;
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    this._reconnectHandlers = [];
    this._wakeHandler = null;
  }

  _requireMqtt() {
    const mqttLib = typeof window !== 'undefined' ? window.mqtt : null;
    if (!mqttLib || typeof mqttLib.connect !== 'function') {
      throw new Error('MQTT-клиент не загружен. Проверьте интернет или включите «Локальный режим».');
    }
    return mqttLib;
  }

  _flushOutbox() {
    if (!this.client || !this.client.connected || this._outbox.length === 0) return;
    const pending = this._outbox.splice(0, this._outbox.length);
    for (const { topic, payload } of pending) {
      this.client.publish(topic, payload, { qos: 1 });
    }
  }

  _bindWakeListeners() {
    if (this._wakeHandler || typeof window === 'undefined') return;
    this._wakeHandler = () => {
      if (this._closed || !this.client) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (!this.client.connected && typeof this.client.reconnect === 'function') {
        try { this.client.reconnect(); } catch { /* ignore */ }
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._wakeHandler);
    }
    window.addEventListener('online', this._wakeHandler);
  }

  _unbindWakeListeners() {
    if (!this._wakeHandler || typeof window === 'undefined') return;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._wakeHandler);
    }
    window.removeEventListener('online', this._wakeHandler);
    this._wakeHandler = null;
  }

  _connectToBroker(brokerUrl, localPeerId, timeoutMs = 5000) {
    const mqttLib = this._requireMqtt();
    return new Promise((resolve, reject) => {
      let settled = false;
      const clientId = `sb_${localPeerId}_${Math.random().toString(36).slice(2, 7)}`;
      const inboxTopic = `${MQTT_TOPIC_PREFIX}${localPeerId}`;
      const client = mqttLib.connect(brokerUrl, {
        clientId,
        clean: true,
        keepalive: 20,
        connectTimeout: timeoutMs,
        reconnectPeriod: 0,
      });

      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };

      const timer = setTimeout(() => {
        try { client.end(true); } catch { /* ignore */ }
        done(reject, new Error(`Таймаут брокера ${brokerUrl}`));
      }, timeoutMs);

      // Подписываемся на входящие сообщения ДО subscribe, чтобы не потерять первый пакет
      client.on('message', (_topic, payloadBuf) => {
        if (this.client !== client) return;
        try {
          const text = typeof payloadBuf === 'string' ? payloadBuf : payloadBuf.toString();
          const envelope = JSON.parse(text);
          if (!envelope || envelope.from === this._localPeerId) return;
          this._messageHandlers.forEach((cb) => cb(envelope.from, envelope.msg));
        } catch {
          // Игнорируем некорректные пакеты
        }
      });

      client.on('connect', () => {
        const isReconnect = settled;
        client.subscribe(inboxTopic, { qos: 1 }, (err) => {
          if (err) {
            if (!settled) {
              try { client.end(true); } catch { /* ignore */ }
              done(reject, err);
            }
            return;
          }
          if (!settled) {
            // После успешного первичного подключения включаем автопереподключение при обрывах
            if (client.options) {
              client.options.reconnectPeriod = 2000;
            }
            done(resolve, client);
          } else if (this.client === client && !this._closed) {
            this._flushOutbox();
            if (isReconnect) {
              this._reconnectHandlers.forEach((cb) => cb());
            }
          }
        });
      });

      client.on('error', (err) => {
        if (!settled) {
          try { client.end(true); } catch { /* ignore */ }
          done(reject, err);
        }
      });
    });
  }

  _disconnectCurrentClient() {
    if (!this.client) return;
    const prev = this.client;
    this.client = null;
    try { prev.end(true); } catch { /* ignore */ }
  }

  async _open(localPeerId, startBrokerIndex = 0) {
    this._closed = false;
    this._localPeerId = localPeerId;
    this._disconnectCurrentClient();

    let lastErr = null;
    for (let i = startBrokerIndex; i < this.brokers.length; i += 1) {
      const brokerUrl = this.brokers[i];
      try {
        this.client = await this._connectToBroker(brokerUrl, localPeerId);
        this._activeBrokerIndex = i;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (!this.client) {
      throw new Error(
        `Не удалось подключиться к сетевому серверу (${lastErr?.message || 'нет ответа'}). Проверьте интернет или включите «Локальный режим».`,
      );
    }

    this._bindWakeListeners();
    this._flushOutbox();
  }

  async switchToNextBroker() {
    if (this._closed || !this._localPeerId) return false;
    const nextIndex = this._activeBrokerIndex + 1;
    if (nextIndex >= this.brokers.length) return false;
    try {
      await this._open(this._localPeerId, nextIndex);
      return true;
    } catch {
      return false;
    }
  }

  async host(peerId) {
    await this._open(peerId, 0);
  }

  async connect(peerId) {
    const guestId = `guest-${Math.random().toString(36).slice(2, 9)}`;
    await this._open(guestId, 0);
    this._remotePeerId = peerId;
  }

  send(peerId, msg) {
    if (this._closed) return;
    const topic = `${MQTT_TOPIC_PREFIX}${peerId}`;
    const payload = JSON.stringify({ from: this._localPeerId, msg });
    if (this.client && this.client.connected) {
      this._pendingPublishes += 1;
      this.client.publish(topic, payload, { qos: 1 }, () => {
        this._pendingPublishes = Math.max(0, this._pendingPublishes - 1);
        if (this._pendingPublishes === 0 && this._onDrain) {
          const cb = this._onDrain;
          this._onDrain = null;
          cb();
        }
      });
      return;
    }
    if (this._outbox.length < 50) {
      this._outbox.push({ topic, payload });
    }
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  onReconnect(cb) {
    this._reconnectHandlers.push(cb);
  }

  close() {
    this._closed = true;
    this._unbindWakeListeners();
    this._outbox = [];
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    this._reconnectHandlers = [];
    if (!this.client) return;

    const client = this.client;
    this.client = null;
    if (client.options) {
      client.options.reconnectPeriod = 0;
    }

    let ended = false;
    const doEnd = () => {
      if (ended) return;
      ended = true;
      this._onDrain = null;
      this._pendingPublishes = 0;
      try {
        client.end(false);
        setTimeout(() => {
          try { client.end(true); } catch { /* ignore */ }
        }, 300);
      } catch {
        try { client.end(true); } catch { /* ignore */ }
      }
    };

    // Ждём подтверждения (PUBACK) от брокера для отправленного PLAYER_LEFT перед закрытием сокета
    if (this._pendingPublishes > 0) {
      this._onDrain = () => setTimeout(doEnd, 80);
      setTimeout(doEnd, 800);
    } else {
      setTimeout(doEnd, 150);
    }
  }
}
