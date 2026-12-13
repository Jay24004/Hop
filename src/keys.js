import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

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
  add(name) {
    if (!/^[\w.-]{1,32}$/.test(name) || name.includes('\n')) {
      throw new Error('name must be 1-32 letters, digits, dots, dashes or underscores');
    }
    const keys = this.list();
    if (keys.some(k => k.name === name)) throw new Error(`${name} already has a key; revoke it first`);
    const key = `hop_${crypto.randomBytes(32).toString('base64url')}`;
    this.#save([...keys, { name, hash: sha256(key), created: new Date().toISOString() }]);
    return key;
  }

  revoke(name) {
    const keys = this.list();
    const left = keys.filter(k => k.name !== name);
    if (left.length === keys.length) throw new Error(`no key for ${name}`);
    this.#save(left);
  }

  /** The { name, hash } owning this key, or null. */
  lookup(key) {
    const hash = sha256(key);
    return this.list().find(k => k.hash === hash) ?? null;
  }
}
