// The API: import { startTunnel, loadConfig } from 'hop-tunnel'
import { EventEmitter } from 'node:events';
import { checkServer, run } from './client.js';
import { credentials, loadConfig, readLogin, tunnelOptions } from './settings.js';

export { loadConfig };

/** A running tunnel. Events: 'connected' (url), 'reconnecting', 'log' (line), 'close' (error or undefined). */
class Tunnel extends EventEmitter {
  #stop;
  constructor(o, stop) {
    super();
    this.#stop = stop;
    this.subdomain = o.subdomain;
    this.target = o.target.origin;
    this.code = o.code ?? null;
    this.url = null;
  }

  /** Stops the tunnel. Resolves when it is down. */
  async close() {
    this.#stop();
    await this.closed;
  }
}

/** The saved key only ever goes to the server it was saved for. */
function login({ server, key }) {
  if (key) {
    if (!server) throw new Error('"key" needs "server" as well');
    return { server, key };
  }
  if (server && checkServer(server) !== readLogin().server) throw new Error('"server" needs "key" as well: the saved login is for another server');
  return credentials();
}

/** Open a tunnel. Resolves once it is live; rejects if it cannot be opened. */
export async function startTunnel({ server, key, signal, log, ...settings } = {}) {
  const o = tunnelOptions({ ...settings, ...login({ server, key }) });
  const stop = new AbortController();
  const tunnel = new Tunnel(o, () => stop.abort());
  await new Promise((resolve, reject) => {
    let live = false;
    const done = run({ ...o,
      signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
      log: line => { log?.(line); tunnel.emit('log', line); },
      onOpen: url => {
        live = true;
        tunnel.url = url;
        tunnel.emit('connected', url);
        resolve();
      },
      onLost: () => tunnel.emit('reconnecting'),
    });
    const ended = err => {
      if (!live) return reject(err ?? new Error('the tunnel was stopped before it opened'));
      tunnel.emit('close', err);
      return err;
    };
    /** Resolves when the tunnel is over, with the reason if it was not close(). Never rejects. */
    tunnel.closed = done.then(() => ended(), ended);
  });
  return tunnel;
}
