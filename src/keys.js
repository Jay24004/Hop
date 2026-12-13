import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const UNITS = { h: 3_600_000, d: 86_400_000, w: 604_800_000 };

/** "12h", "30d", "2w" or "2027-01-31" (through the end of that day, UTC) -> ISO time */
export function parseExpire(s, now = Date.now()) {
  const span = /^(\d{1,6})([hdw])$/.exec(s);
  const time = span ? now + span[1] * UNITS[span[2]]
    : /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T23:59:59.999Z`) : NaN;
  const iso = Number.isFinite(time) && time > now ? new Date(time).toISOString() : '';
  if (!iso || (!span && !iso.startsWith(s))) throw new Error('expire must be in the future, like 12h, 30d, 2w or 2027-01-31');
  return iso;
}

const expired = (k, now) => k.expires && Date.parse(k.expires) <= now;

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

/**
 * API keys in a JSON file, stored as hashes. The file is read on every use so
 * `hop-server key add/revoke` takes effect in the running server.
 */
export class Keys {
  constructor(file) { this.file = file; }

  list() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }

  #save(keys) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(keys, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** Returns the new key. It cannot be recovered later. */
  add(name, { admin = false, expire } = {}) {
    if (typeof name !== 'string' || !/^[\w.-]{1,32}$/.test(name) || name.includes('\n')) {
      throw new Error('name must be 1-32 letters, digits, dots, dashes or underscores');
    }
    const keys = this.list();
    if (keys.some(k => k.name === name)) throw new Error(`${name} already has a key; revoke it first`);
    const key = `hop_${crypto.randomBytes(32).toString('base64url')}`;
    this.#save([...keys, { name, hash: sha256(key), admin: admin === true,
      created: new Date().toISOString(), expires: expire === undefined ? null : parseExpire(expire) }]);
    return key;
  }

  revoke(name) {
    const keys = this.list();
    const left = keys.filter(k => k.name !== name);
    if (left.length === keys.length) throw new Error(`no key for ${name}`);
    this.#save(left);
  }

  /** For showing to people: everything but the hash. */
  describe() { return this.list().map(({ hash, ...k }) => k); }

  validHashes(now = Date.now()) { return new Set(this.list().filter(k => !expired(k, now)).map(k => k.hash)); }

  /** The entry of a valid key, or null if unknown or expired. */
  lookup(key, now = Date.now()) {
    const hash = sha256(key);
    return this.list().find(k => k.hash === hash && !expired(k, now)) ?? null;
  }
}
