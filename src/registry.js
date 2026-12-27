import { duration } from './common.js';

/**
 * The live tunnel list: at most one entry per subdomain, in memory only.
 * A name belongs to a session (one running `hop start`) of one API key.
 */
export class Registry {
  #tunnels = new Map();
  #hold;
  #stopped = new Map(); // sessions ended by "hop stop", so a reconnect is refused

  constructor({ hold = 30_000 } = {}) { this.#hold = hold; }

  get(sub) { return this.#tunnels.get(sub); }

  /** Why this session cannot have the name, or null if it can. */
  conflict(sub, owner, session) {
    const by = this.#stopped.get(`${sub} ${owner.hash} ${session}`);
    if (by) return `${sub} was stopped by ${by}`;
    const t = this.#tunnels.get(sub);
    if (!t || (t.session === session && t.hash === owner.hash)) return null;
    return `${sub} is already in use by ${t.owner} (up ${duration(Date.now() - t.started)})`;
  }

  /** Take the name, replacing this session's own earlier connection if there is one. */
  claim(sub, owner, session, conn, access) {
    const conflict = this.conflict(sub, owner, session);
    if (conflict) throw new Error(conflict);
    let t = this.#tunnels.get(sub);
    if (!t) {
      t = { owner: owner.name, hash: owner.hash, session, started: Date.now(), open: 0, total: 0 };
      this.#tunnels.set(sub, t);
    }
    clearTimeout(t.timer);
    t.access = access;
    const stale = t.conn;
    t.conn = conn;
    stale?.close();
    return t;
  }

  /** The connection dropped: hold the name for a while so its session can come back. */
  release(sub, conn) {
    const t = this.#tunnels.get(sub);
    if (!t || t.conn !== conn) return; // already replaced or closed
    t.conn = null;
    t.timer = setTimeout(() => this.#tunnels.delete(sub), this.#hold);
    t.timer.unref();
  }

  /** Free the name now, on request of its own session. */
  close(sub, owner, session) {
    if (!this.#tunnels.has(sub) || this.conflict(sub, owner, session)) return false;
    this.#drop(sub);
    return true;
  }

  /** End a tunnel for good, for its owner or an admin. Returns [status, why not] or null. */
  stop(sub, owner) {
    const t = this.#tunnels.get(sub);
    if (!t) return [404, `no live tunnel called ${sub}`];
    if (t.owner !== owner.name && !owner.admin) return [403, `${sub} belongs to ${t.owner}; only they or an admin can stop it`];
    this.#stopped.set(`${sub} ${t.hash} ${t.session}`, owner.name);
    this.#drop(sub);
    return null;
  }

  dropWhere(test) {
    for (const [sub, t] of [...this.#tunnels]) if (test(t)) this.#drop(sub);
  }

  #drop(sub) {
    const t = this.#tunnels.get(sub);
    this.#tunnels.delete(sub);
    clearTimeout(t.timer);
    const conn = t.conn;
    t.conn = null;
    conn?.close();
  }

  list() {
    return [...this.#tunnels].map(([subdomain, t]) => ({
      subdomain, owner: t.owner, state: t.conn ? 'live' : 'reconnecting',
      started: t.started, access: t.access?.label ?? 'public', open: t.open, total: t.total,
    })).sort((a, b) => (a.subdomain < b.subdomain ? -1 : 1));
  }
}
