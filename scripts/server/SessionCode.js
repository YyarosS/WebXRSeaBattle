const PEER_PREFIX = 'webar-seabattle-';

export class SessionCode {
  constructor(value) {
    this.value = String(value || '').trim().toUpperCase();
  }

  toPeerId() {
    return `${PEER_PREFIX}${this.value}`;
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
    for (let i = 0; i < this.length; i += 1) {
      code += this.alphabet[Math.floor(Math.random() * this.alphabet.length)];
    }
    return new SessionCode(code);
  }

  validate(raw) {
    const normalized = String(raw || '').trim().toUpperCase();
    if (normalized.length !== this.length) return false;
    return [...normalized].every((ch) => this.alphabet.includes(ch));
  }
}
