const PEER_PREFIX = 'webar-seabattle-';

export class SessionCode {
  constructor(value) {
    this.value = String(value || '').trim().toUpperCase();
  }

  toPeerId() {
    const safe = this.value.replace(/[^A-Z0-9_-]/g, '');
    if (!safe) return '';
    return `${PEER_PREFIX}${safe}`;
  }

  toJoinUrl(baseUrl) {
    const url = new URL(baseUrl);
    url.searchParams.set('code', this.value);
    return url.toString();
  }

  equals(other) {
    return Boolean(other) && this.value === (other instanceof SessionCode ? other.value : String(other).trim().toUpperCase());
  }
}

export class SessionCodeGenerator {
  constructor(length = 6) {
    this.alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    this.length = length;
  }

  generate() {
    let code = '';
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(this.length);
      globalThis.crypto.getRandomValues(bytes);
      for (let i = 0; i < this.length; i += 1) {
        code += this.alphabet[bytes[i] % this.alphabet.length];
      }
    } else {
      for (let i = 0; i < this.length; i += 1) {
        code += this.alphabet[Math.floor(Math.random() * this.alphabet.length)];
      }
    }
    return new SessionCode(code);
  }

  validate(raw) {
    const str = raw instanceof SessionCode ? raw.value : String(raw || '');
    const normalized = str.trim().toUpperCase();
    if (normalized.length !== this.length) return false;
    return [...normalized].every((ch) => this.alphabet.includes(ch));
  }
}
