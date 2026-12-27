import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MINUTE = 60_000;
const LETTERS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const refuse = (status, message) => Object.assign(new Error(message), { status });

/**
 * Devices asking for access. Kept in memory: a request is gone after ten minutes or a restart.
 * Only the choice between manual and automatic approval is saved.
 */
export class Requests {
  #waiting = new Map(); // code -> request
  #auto = false;

  constructor({ file, ttl = 10 * MINUTE, perAddress = 5, total = 200 } = {}) {
    Object.assign(this, { file, ttl, perAddress, total });
    if (file && fs.existsSync(file)) this.#auto = JSON.parse(fs.readFileSync(file, 'utf8')).approve === 'auto';
  }

  get auto() { return this.#auto; }

  set auto(on) {
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ approve: on ? 'auto' : 'manual' }), { mode: 0o600 });
    }
    this.#auto = on;
  }

  #expire() {
    for (const [code, r] of this.#waiting) if (Date.now() - r.at > this.ttl) this.#waiting.delete(code);
  }

  /** The device made its key itself and sends only hashes, so there is no key to intercept or hand over. */
  add({ name, label, hash, device }, address) {
    if (!/^[\w.-]{1,32}$/.test(name ?? '')) throw refuse(400, 'the name must be 1-32 letters, digits, dots, dashes or underscores');
    if (!/^[\w.-]{1,40}$/.test(label ?? '') || ![hash, device].every(h => /^[0-9a-f]{64}$/.test(h ?? ''))) throw refuse(400, 'not a valid request');
    this.#expire();
    const all = [...this.#waiting.values()];
    if (all.length >= this.total || all.filter(r => r.address === address).length >= this.perAddress) {
      throw refuse(429, 'too many devices are waiting for approval. Try again in ten minutes');
    }
    if (all.some(r => r.hash === hash)) throw refuse(409, 'this request already exists');
    let code;
    do code = [...crypto.randomBytes(8)].map(b => LETTERS[b % 32]).join('').replace(/^.{4}/, '$&-'); while (this.#waiting.has(code));
    this.#waiting.set(code, { code, name, label, hash, device, address, at: Date.now(), denied: false });
    return code;
  }

  get(code) {
    this.#expire();
    const r = this.#waiting.get(code.toUpperCase());
    if (!r || r.denied) throw refuse(404, `no device is waiting with code ${code.slice(0, 20)}. See: hop requests`);
    return r;
  }

  done(code) { this.#waiting.delete(code); }
  deny(code) { this.get(code).denied = true; }

  /** 'pending', 'denied' or 'expired' */
  state(hash) {
    this.#expire();
    const r = [...this.#waiting.values()].find(w => w.hash === hash);
    return r ? (r.denied ? 'denied' : 'pending') : 'expired';
  }

  list() {
    this.#expire();
    return [...this.#waiting.values()].filter(r => !r.denied).map(({ code, name, label, address, at }) => ({ code, name, device: label, address, at }));
  }
}
