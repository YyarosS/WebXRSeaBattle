export class ProtocolMessage {
  constructor({ type, sessionCode = '', senderId = '', stateVersion = 0, payload = {}, timestamp = Date.now() } = {}) {
    this.type = type;
    this.sessionCode = sessionCode;
    this.senderId = senderId;
    this.stateVersion = stateVersion;
    this.payload = payload;
    this.timestamp = timestamp;
  }
}
