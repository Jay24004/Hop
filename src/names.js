import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_NAMES = 20;

const refuse = (status, message) => Object.assign(new Error(message), { status });

/**
 * Who owns which subdomain, in a JSON file next to the keys. A name belongs to the
 * first person who uses it, so nobody else can receive its webhooks and visitors later.
 * Without a file the list lives in memory only.
 */
export class Names {
  #owners = new Map(); // subdomain -> { owner, since }
  #ids = new Map(); // person -> random id, kept so the same person is recognised later

  constructor(file) {
    this.file = file;
    if (!file || !fs.existsSync(file)) return;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    this.#owners = new Map(Object.entries(saved.names));
    this.#ids = new Map(Object.entries(saved.people));
  }

  #save(owners, ids) {
    if (this.file) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ names: Object.fromEntries(owners), people: Object.fromEntries(ids) }, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    }
    this.#owners = owners; // only after the file is safe
    this.#ids = ids;
  }

  /** Throws if the name is someone else's or this person has too many. */
  claim(sub, person) {
    const held = this.#owners.get(sub);
    if (held?.owner === person) return;
    if (held) throw refuse(409, `${sub} belongs to ${held.owner}. They or an admin can free it with: hop release ${sub}`);
    if (this.list({ name: person }).length >= MAX_NAMES) {
      throw refuse(409, `you already have ${MAX_NAMES} names. See them with: hop names, free one with: hop release <name>`);
    }
    const ids = new Map(this.#ids);
    if (!ids.has(person)) ids.set(person, crypto.randomBytes(24).toString('base64url'));
    this.#save(new Map(this.#owners).set(sub, { owner: person, since: new Date().toISOString() }), ids);
  }

  release(sub, owner) {
    const held = this.#owners.get(sub);
    if (!held) throw refuse(404, `nobody has the name ${sub}`);
    if (held.owner !== owner.name && !owner.admin) throw refuse(403, `${sub} belongs to ${held.owner}; only they or an admin can release it`);
    const owners = new Map(this.#owners);
    owners.delete(sub);
    this.#save(owners, this.#ids);
  }

  /** Tells owners of a name apart in visitors' browsers without saying who they are. */
  marker(sub) {
    const id = this.#ids.get(this.#owners.get(sub)?.owner) ?? '';
    return crypto.createHmac('sha256', id).update(sub).digest('base64url').slice(0, 22);
  }

  /** Your own names, or everyone's for an admin. */
  list(owner) {
    return [...this.#owners].filter(([, h]) => owner.admin || h.owner === owner.name)
      .map(([name, h]) => ({ name, ...h })).sort((a, b) => (a.name < b.name ? -1 : 1));
  }
}
