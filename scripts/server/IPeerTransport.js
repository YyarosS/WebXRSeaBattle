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

/**
 * Транспорт поверх PeerJS (WebRTC DataChannel).
 */
export class PeerJsTransport extends IPeerTransport {
  constructor(peerOptions = {}) {
    super();
    this.peerOptions = peerOptions;
    this.peer = null;
    this.connections = new Map();
    this._messageHandlers = [];
    this._disconnectHandlers = [];
  }

  _requirePeerCtor() {
    const PeerCtor = typeof window !== 'undefined' ? window.Peer : null;
    if (!PeerCtor) {
      throw new Error('PeerJS не загружен. Проверьте подключение peerjs.min.js');
    }
    return PeerCtor;
  }

  _bindConnection(conn) {
    this.connections.set(conn.peer, conn);
    conn.on('data', (data) => {
      this._messageHandlers.forEach((cb) => cb(conn.peer, data));
    });
    conn.on('close', () => {
      this.connections.delete(conn.peer);
      this._disconnectHandlers.forEach((cb) => cb(conn.peer));
    });
  }

  host(peerId) {
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      this.peer = new PeerCtor(peerId, this.peerOptions);
      this.peer.on('open', () => resolve());
      this.peer.on('error', (err) => reject(err));
      this.peer.on('connection', (conn) => {
        conn.on('open', () => this._bindConnection(conn));
      });
    });
  }

  connect(peerId) {
    const PeerCtor = this._requirePeerCtor();
    return new Promise((resolve, reject) => {
      this.peer = new PeerCtor(undefined, this.peerOptions);
      this.peer.on('error', (err) => reject(err));
      this.peer.on('open', () => {
        const conn = this.peer.connect(peerId, { reliable: true });
        conn.on('open', () => {
          this._bindConnection(conn);
          resolve();
        });
        conn.on('error', (err) => reject(err));
      });
    });
  }

  send(peerId, msg) {
    const conn = this.connections.get(peerId);
    if (conn && conn.open) {
      conn.send(msg);
    }
  }

  onMessage(cb) {
    this._messageHandlers.push(cb);
  }

  onDisconnect(cb) {
    this._disconnectHandlers.push(cb);
  }

  close() {
    for (const conn of this.connections.values()) {
      try { conn.close(); } catch { /* ignore */ }
    }
    this.connections.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch { /* ignore */ }
      this.peer = null;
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
