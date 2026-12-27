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

export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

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

  /** On the very first start: an admin key to begin with. Null once a key file exists, even an empty one. */
  bootstrap() { return fs.existsSync(this.file) ? null : this.add('admin', { admin: true }); }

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

  /** For showing to people: no hashes, but a short id to point at one device. */
  describe() { return this.list().map(({ hash, device, ...k }) => ({ ...k, id: hash.slice(0, 8), label: k.label ?? null })); }

  has(name) { return this.list().some(k => k.name === name); }

  /** A key that an approved device made for itself. A person can have several. */
  addDevice({ name, hash, device, label }, { admin = false, expire } = {}) {
    this.#save([...this.list(), { name, hash, admin: admin === true, created: new Date().toISOString(),
      expires: expire === undefined ? null : parseExpire(expire), device, label }]);
  }

  removeDevice(id) { this.#save(this.list().filter(k => k.hash.slice(0, 8) !== id)); }

  /**
   * The entry of a valid key, or null. The first device to use a key keeps it: on any other one
   * it is refused, so a copied or logged key is worth nothing once it has been used.
   */
  use(key, device, label, now = Date.now()) {
    const entry = this.lookup(key, now);
    if (!entry) return null;
    if (!/^[\w-]{43}$/.test(device ?? '')) throw Object.assign(new Error('this server needs a newer hop. Update it with: npm install -g hop-tunnel'), { status: 426 });
    const hash = sha256(device);
    if (!entry.device) {
      Object.assign(entry, { device: hash, label: /^[\w.-]{1,40}$/.test(label ?? '') ? label : 'unknown' });
      this.#save(this.list().map(k => (k.hash === entry.hash ? entry : k)));
    } else if (entry.device !== hash) {
      throw Object.assign(new Error('this key belongs to another device. Ask for access for this one with: hop connect <server>'), { status: 403 });
    }
    return entry;
  }

  validHashes(now = Date.now()) { return new Set(this.list().filter(k => !expired(k, now)).map(k => k.hash)); }

  /** The entry of a valid key, or null if unknown or expired. */
  lookup(key, now = Date.now()) {
    const hash = sha256(key);
    return this.list().find(k => k.hash === hash && !expired(k, now)) ?? null;
  }
}
