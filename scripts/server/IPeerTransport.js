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

const VALID_PEER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PENDING_QUEUE = 50;

function isValidPeerId(id) {
  return typeof id === 'string' && VALID_PEER_ID_RE.test(id);
}

function randomIdToken(length = 8) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(length);
    globalThis.crypto.getRandomValues(bytes);
    for (let i = 0; i < length; i += 1) {
      out += alphabet[bytes[i] % alphabet.length];
    }
    return out;
  }
  for (let i = 0; i < length; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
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
    this._abortPending = null;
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
    const prev = this.connections.get(conn.peer);
    // Сначала регистрируем новое соединение, и только затем закрываем старое,
    // чтобы синхронное событие close на старом соединении не удалило новое
    this.connections.set(conn.peer, conn);
    if (prev && prev !== conn) {
      try { prev.close(); } catch { /* ignore */ }
    }

    const flushQueue = () => {
      const queue = this._pendingQueues.get(conn.peer);
      if (!queue || queue.length === 0) return;
      while (queue.length > 0 && conn.open) {
        try {
          conn.send(queue[0]);
          queue.shift();
        } catch {
          break;
        }
      }
      if (queue.length === 0) {
        this._pendingQueues.delete(conn.peer);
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
      if (this.connections.get(conn.peer) !== conn) return;
      this.connections.delete(conn.peer);
      this._pendingQueues.delete(conn.peer);
      this._disconnectHandlers.forEach((cb) => cb(conn.peer));
    });
    conn.on('error', () => {
      if (this.connections.get(conn.peer) !== conn) return;
      this.connections.delete(conn.peer);
      this._pendingQueues.delete(conn.peer);
      this._disconnectHandlers.forEach((cb) => cb(conn.peer));
    });
  }

  host(peerId, timeoutMs = 12000) {
    if (!isValidPeerId(peerId)) {
      return Promise.reject(new Error('Некорректный идентификатор комнаты.'));
    }
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._abortPending === abort) {
          this._abortPending = null;
        }
        fn(arg);
      };

      const abort = () => {
        done(reject, new Error('Создание комнаты отменено.'));
      };

      const timer = setTimeout(() => {
        this._teardownPeer();
        done(reject, new Error('Таймаут подключения к серверу PeerJS. Проверьте интернет или используйте «Локальный режим».'));
      }, timeoutMs);

      this._teardownPeer();
      this._abortPending = abort;
      const peer = new PeerCtor(peerId, this.peerOptions);
      this.peer = peer;
      peer.on('open', () => {
        if (settled || this.peer !== peer) return;
        done(resolve);
      });
      peer.on('error', (err) => {
        if (!settled && this.peer === peer) {
          this._teardownPeer();
          done(reject, new Error(formatPeerError(err, 'host')));
        }
      });
      // Подписываемся на data СРАЗУ при входящем соединении, чтобы не потерять первый JOIN_REQUEST
      peer.on('connection', (conn) => {
        if (this.peer !== peer) return;
        this._bindConnection(conn);
      });
    });
  }

  connect(peerId, timeoutMs = 12000) {
    if (!isValidPeerId(peerId)) {
      return Promise.reject(new Error('Некорректный код комнаты.'));
    }
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this._abortPending === abort) {
          this._abortPending = null;
        }
        fn(arg);
      };

      const abort = () => {
        done(reject, new Error('Подключение к комнате отменено.'));
      };

      const timer = setTimeout(() => {
        this._teardownPeer();
        done(reject, new Error('Таймаут подключения к комнате. Проверьте код сессии или включите «Локальный режим».'));
      }, timeoutMs);

      this._teardownPeer();
      this._abortPending = abort;
      const peer = new PeerCtor(undefined, this.peerOptions);
      this.peer = peer;
      peer.on('error', (err) => {
        if (!settled && this.peer === peer) {
          this._teardownPeer();
          done(reject, new Error(formatPeerError(err, 'connect')));
        }
      });
      peer.on('open', () => {
        if (settled || this.peer !== peer) return;
        const conn = peer.connect(peerId, { reliable: true });
        this._bindConnection(conn);
        if (conn.open) {
          done(resolve);
        } else {
          conn.on('open', () => done(resolve));
        }
        conn.on('close', () => {
          if (!settled) {
            this._teardownPeer();
            done(reject, new Error('Соединение с комнатой было закрыто.'));
          }
        });
        conn.on('error', (err) => {
          if (!settled) {
            this._teardownPeer();
            done(reject, new Error(formatPeerError(err, 'connect')));
          }
        });
      });
    });
  }

  send(peerId, msg) {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      try {
        conn.send(msg);
      } catch {
        // Игнорируем ошибку отправки в закрывающийся канал
      }
      return;
    }
    if (conn) {
      const queue = this._pendingQueues.get(peerId) || [];
      if (queue.length < MAX_PENDING_QUEUE) {
        queue.push(msg);
      }
      this._pendingQueues.set(peerId, queue);
    }
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  _teardownPeer({ delayMs = 0 } = {}) {
    const conns = [...this.connections.values()];
    const peer = this.peer;
    this.connections.clear();
    this._pendingQueues.clear();
    this.peer = null;

    const finalize = () => {
      for (const conn of conns) {
        try { conn.close(); } catch { /* ignore */ }
      }
      if (peer) {
        try { peer.destroy(); } catch { /* ignore */ }
      }
    };

    if (delayMs > 0 && conns.length > 0) {
      setTimeout(finalize, delayMs);
    } else {
      finalize();
    }
  }

  close() {
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    const abort = this._abortPending;
    this._abortPending = null;
    this._teardownPeer({ delayMs: 150 });
    if (abort) abort();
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
    if (this.channel) {
      try { this.channel.close(); } catch { /* ignore */ }
      this.channel = null;
    }
    this._localPeerId = localPeerId;
    if (typeof BroadcastChannel === 'undefined') {
      throw new Error('BroadcastChannel не поддерживается в этой среде');
    }
    this.channel = new BroadcastChannel(this.channelName);
    this.channel.addEventListener('message', (event) => {
      const envelope = event.data;
      if (!envelope || typeof envelope !== 'object') return;
      if (typeof envelope.from !== 'string' || !envelope.from || envelope.from === this._localPeerId) return;
      if (envelope.to !== this._localPeerId) return;
      this._messageHandlers.forEach((cb) => cb(envelope.from, envelope.msg));
    });
  }

  async host(peerId) {
    if (!isValidPeerId(peerId)) {
      throw new Error('Некорректный идентификатор комнаты');
    }
    this._open(peerId);
  }

  async connect(peerId) {
    if (!isValidPeerId(peerId)) {
      throw new Error('Некорректный код комнаты');
    }
    const guestId = `guest-${randomIdToken(8)}`;
    this._open(guestId);
    this._remotePeerId = peerId;
  }

  send(peerId, msg) {
    if (!this.channel || !isValidPeerId(peerId)) return;
    try {
      this.channel.postMessage({ from: this._localPeerId, to: peerId, msg });
    } catch {
      // Игнорируем отправку в закрытый канал
    }
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  close() {
    this._messageHandlers = [];
    this._disconnectHandlers = [];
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
    this._closed = false;
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    this._reconnectHandlers = [];
    this._wakeHandler = null;
    this._abortConnect = null;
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
      if (!this.client.connected && !this.client.reconnecting && typeof this.client.reconnect === 'function') {
        try { this.client.reconnect(); } catch { /* ignore */ }
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this._wakeHandler);
    }
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('online', this._wakeHandler);
    }
  }

  _unbindWakeListeners() {
    if (!this._wakeHandler || typeof window === 'undefined') return;
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._wakeHandler);
    }
    if (typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this._wakeHandler);
    }
    this._wakeHandler = null;
  }

  _connectToBroker(brokerUrl, localPeerId, timeoutMs = 5000) {
    const mqttLib = this._requireMqtt();
    return new Promise((resolve, reject) => {
      let settled = false;
      // Компактный clientId <= 23 символов совместим со всеми версиями MQTT-брокеров (3.1 / 3.1.1 / 5.0)
      const clientId = `sb_${randomIdToken(16)}`;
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
        if (this._abortConnect === abort) {
          this._abortConnect = null;
        }
        fn(arg);
      };

      const abort = () => {
        client.__closed = true;
        try { client.end(true); } catch { /* ignore */ }
        done(reject, new Error('Подключение отменено'));
      };
      this._abortConnect = abort;

      const timer = setTimeout(() => {
        client.__closed = true;
        try { client.end(true); } catch { /* ignore */ }
        done(reject, new Error(`Таймаут брокера ${brokerUrl}`));
      }, timeoutMs);

      client.on('message', (_topic, payloadBuf) => {
        if (this._closed || client.__closed || (this.client && this.client !== client)) return;
        try {
          const text = typeof payloadBuf === 'string' ? payloadBuf : payloadBuf.toString();
          const envelope = JSON.parse(text);
          if (!envelope || typeof envelope !== 'object') return;
          if (!isValidPeerId(envelope.from) || envelope.from === this._localPeerId) return;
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
              client.__closed = true;
              try { client.end(true); } catch { /* ignore */ }
              done(reject, err);
            }
            return;
          }
          if (!settled) {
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
          client.__closed = true;
          try { client.end(true); } catch { /* ignore */ }
          done(reject, err);
        }
      });
    });
  }

  _disconnectCurrentClient() {
    if (!this.client) return;
    const prev = this.client;
    prev.__closed = true;
    this.client = null;
    try {
      prev.end(false);
      setTimeout(() => {
        try { prev.end(true); } catch { /* ignore */ }
      }, 300);
    } catch {
      try { prev.end(true); } catch { /* ignore */ }
    }
  }

  async _open(localPeerId, startBrokerIndex = 0) {
    if (!isValidPeerId(localPeerId)) {
      throw new Error('Некорректный идентификатор пира для MQTT');
    }
    this._closed = false;
    this._localPeerId = localPeerId;
    this._outbox = [];
    this._disconnectCurrentClient();

    let lastErr = null;
    for (let i = startBrokerIndex; i < this.brokers.length; i += 1) {
      if (this._closed) return;
      const brokerUrl = this.brokers[i];
      try {
        const client = await this._connectToBroker(brokerUrl, localPeerId);
        if (this._closed) {
          client.__closed = true;
          try { client.end(true); } catch { /* ignore */ }
          return;
        }
        this.client = client;
        this._activeBrokerIndex = i;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (this._closed) return;

    if (!this.client) {
      this._activeBrokerIndex = -1;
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
      return !this._closed && Boolean(this.client);
    } catch {
      return false;
    }
  }

  async host(peerId) {
    await this._open(peerId, 0);
  }

  async connect(peerId) {
    if (!isValidPeerId(peerId)) {
      throw new Error('Некорректный код комнаты');
    }
    const guestId = `guest-${randomIdToken(9)}`;
    await this._open(guestId, 0);
    this._remotePeerId = peerId;
  }

  send(peerId, msg) {
    if (this._closed || !isValidPeerId(peerId)) return;
    const topic = `${MQTT_TOPIC_PREFIX}${peerId}`;
    const payload = JSON.stringify({ from: this._localPeerId, msg });
    if (this.client && this.client.connected) {
      try {
        this.client.publish(topic, payload, { qos: 1 });
        return;
      } catch {
        // Если канал разорвался прямо в момент отправки — буферизуем
      }
    }
    if (this._outbox.length < MAX_PENDING_QUEUE) {
      this._outbox.push({ topic, payload });
    }
    if (this.client && !this.client.reconnecting && typeof this.client.reconnect === 'function') {
      try { this.client.reconnect(); } catch { /* ignore */ }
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
    this._activeBrokerIndex = -1;
    this._unbindWakeListeners();
    this._outbox = [];
    this._messageHandlers = [];
    this._disconnectHandlers = [];
    this._reconnectHandlers = [];
    const abort = this._abortConnect;
    this._abortConnect = null;
    if (abort) abort();
    if (this.client) {
      const client = this.client;
      client.__closed = true;
      this.client = null;
      try {
        // Плавное закрытие позволяет отправить буферизованный пакет PLAYER_LEFT перед разрывом соединения
        client.end(false);
        setTimeout(() => {
          try { client.end(true); } catch { /* ignore */ }
        }, 500);
      } catch {
        try { client.end(true); } catch { /* ignore */ }
      }
    }
  }
}
