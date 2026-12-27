import crypto from 'node:crypto';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket, createWebSocketStream } from 'ws';
import { compression } from './compress.js';
import { deviceHeaders, deviceId, deviceLabel } from './device.js';
import { newSeed, secureClient, startingSecret, validSeed } from './secure.js';
import { H2_OPTIONS, HEARTBEAT, META, PATHS, decodeMeta, duration, encodeMeta, endToEnd, heartbeat,
  openWindow, page, receiveBody, sendBody } from './common.js';

const { NGHTTP2_INTERNAL_ERROR } = http2.constants;

/** The server said no and trying again will not help. */
export class Rejected extends Error {}

const isLoopback = host => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);

/** "3000" or "https://localhost:3000" -> URL */
export function parseTarget(s) {
  const bad = new Error(`"${s}" is not a port or a local address like https://localhost:3000`);
  if (/^\d+$/.test(s)) {
    if (+s < 1 || +s > 65535) throw bad;
    return new URL(`http://localhost:${s}`);
  }
  const u = URL.canParse(s) && new URL(s);
  if (!u || !['http:', 'https:'].includes(u.protocol) || u.pathname !== '/' || u.search || u.username) throw bad;
  return u;
}

/** Normalized server origin. Refuses plain HTTP to other machines, which would expose the key. */
export function checkServer(s) {
  if (!URL.canParse(s)) throw new Error(`"${s}" is not a server address like https://hop.example.com`);
  const u = new URL(s);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) {
    throw new Error('the server address must start with https://');
  }
  return u.origin;
}

async function api(server, key, path, options = {}) {
  let res;
  try {
    res = await fetch(checkServer(server) + path, { redirect: 'error', signal: AbortSignal.timeout(10_000), ...options,
      headers: { ...(key && { authorization: `Bearer ${key}`, ...deviceHeaders() }), ...options.headers } });
  } catch (err) {
    if (err.name !== 'TypeError' && err.name !== 'TimeoutError') throw err;
    throw new Error(`cannot reach ${server} (${err.cause?.code ?? err.cause?.message ?? err.message})`);
  }
  if (res.headers.has('hop-error')) throw Object.assign(new Rejected((await res.json()).error), { status: res.status });
  if (!res.ok) throw Object.assign(new Error(`${server} answered ${res.status}; is this a hop server?`), { status: res.status });
  try {
    return await res.json();
  } catch {
    throw new Error(`${server} did not answer like a hop server`);
  }
}

/** Is there a hop server at this address? Sends no key. */
export async function probe(server) {
  let body;
  try {
    body = await (await fetch(`${server}/healthz`, { redirect: 'error', signal: AbortSignal.timeout(10_000) })).json();
  } catch (err) {
    if (err.name === 'TypeError' || err.name === 'TimeoutError') throw new Error(`cannot reach ${server} (${err.cause?.code ?? err.cause?.message ?? err.message})`);
  }
  if (body?.ok !== true) throw new Error(`there is no hop server at ${server}. The address usually looks like https://hop.example.com`);
}

export const whoami = (server, key) => api(server, key, PATHS.me);

/** Key management over the API, for admin keys. Same shape as the server's Keys. */
export const remoteKeys = (server, key) => ({
  describe: () => api(server, key, PATHS.keys),
  add: async (name, options) => (await api(server, key, PATHS.keys, { method: 'POST', body: JSON.stringify({ name, ...options }) })).key,
  revoke: name => api(server, key, `${PATHS.keys}/${encodeURIComponent(name)}`, { method: 'DELETE' }),
});

const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

/** Ask for access for this device with a key made here. Only hashes leave this computer. */
export async function requestAccess(server, name) {
  const key = `hop_${crypto.randomBytes(32).toString('base64url')}`;
  const { code, state } = await newer('device approval', api(server, null, PATHS.requests, { method: 'POST',
    body: JSON.stringify({ name, label: deviceLabel(), hash: sha256(key), device: sha256(deviceId()) }) })).catch(err => {
    // Older servers want a key for everything.
    throw err.status === 401 ? new Error('this server is too old for device approval; update it first, or add your key: hop connect <server> <api_key>') : err;
  });
  return { key, code, state };
}
/** 'pending', 'approved', 'denied' or 'expired' */
export const accessState = async (server, key) => (await api(server, key, `${PATHS.requests}/mine`)).state;

export const listRequests = (server, key) => newer('hop requests', api(server, key, PATHS.requests));
export const answerRequest = (server, key, code, action, body = {}) => newer(`hop ${action}`,
  api(server, key, `${PATHS.requests}/${encodeURIComponent(code)}/${action}`, { method: 'POST', body: JSON.stringify(body) }));
export const setApproval = (server, key, auto) => newer('hop approve', api(server, key, PATHS.approval, { method: 'PUT', body: JSON.stringify({ auto }) }));
export const getApproval = (server, key) => newer('hop approve', api(server, key, PATHS.approval));
export const listDevices = (server, key) => newer('hop devices', api(server, key, PATHS.devices));
export const removeDevice = (server, key, id) => newer('hop devices', api(server, key, `${PATHS.devices}/${encodeURIComponent(id)}`, { method: 'DELETE' }));

export const list = (server, key) => api(server, key, PATHS.tunnels);

/** For routes that older servers do not have. */
async function newer(what, call) {
  try {
    return await call;
  } catch (err) {
    if (err.status === 404 && !(err instanceof Rejected)) throw new Error(`this server is too old for ${what}; update it first`);
    throw err;
  }
}

/** End a running tunnel from anywhere. Its "hop start" exits. */
export const stopTunnel = (server, key, subdomain) =>
  newer('hop stop', api(server, key, `${PATHS.tunnels}/${encodeURIComponent(subdomain)}/stop`, { method: 'POST' }));

/** The names you own; everyone's for an admin. */
export const listNames = (server, key) => newer('hop names', api(server, key, PATHS.names));

/** Give a name up, so anyone can take it. */
export const releaseName = (server, key, name) =>
  newer('hop release', api(server, key, `${PATHS.names}/${encodeURIComponent(name)}`, { method: 'DELETE' }));

/** Answers tunnel streams by calling the local app. */
function localApp({ target, keepHost, compress = true, log }) {
  const secure = target.protocol === 'https:';
  const lib = secure ? https : http;
  const hostname = target.hostname.replace(/^\[|\]$/g, '');
  const keepAlive = new lib.Agent({ keepAlive: true });
  let address = null; // "localhost" may be ::1 or 127.0.0.1; remember which one works

  function headersFor(meta) {
    const out = [];
    let publicHost;
    for (let i = 0; i < meta.headers.length; i += 2) if (meta.headers[i] === 'X-Forwarded-Host') publicHost = meta.headers[i + 1];
    for (let i = 0; i < meta.headers.length; i += 2) {
      const n = meta.headers[i].toLowerCase();
      let v = meta.headers[i + 1];
      if (!keepHost && n === 'host') v = target.host;
      // WebSocket servers commonly require Origin to match Host.
      if (!keepHost && n === 'origin' && meta.upgrade && URL.canParse(v) && new URL(v).host === publicHost) v = target.origin;
      out.push(meta.headers[i], v);
    }
    if (meta.upgrade) out.push('Connection', 'Upgrade', 'Upgrade', 'websocket');
    else if (meta.chunked) out.push('Transfer-Encoding', 'chunked');
    else if (!meta.body && !['GET', 'HEAD', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT'].includes(meta.method)
      && !out.some((h, i) => i % 2 === 0 && h.toLowerCase() === 'content-length')) out.push('Content-Length', '0');
    return { headers: out, publicHost };
  }

  /** Absolute redirects to the local address must lead back through the tunnel. */
  function publicHeaders(res, publicHost) {
    const h = endToEnd(res.rawHeaders);
    for (let i = 0; i < h.length; i += 2) {
      if (h[i].toLowerCase() !== 'location' || !URL.canParse(h[i + 1])) continue;
      const u = new URL(h[i + 1]);
      if (u.host === target.host) h[i + 1] = `https://${publicHost}${u.pathname}${u.search}${u.hash}`;
    }
    return h;
  }

  return function handle(stream, h2headers) {
    const meta = decodeMeta(h2headers[META]);
    const { headers, publicHost } = headersFor(meta);
    const began = Date.now();
    // No query string: it often carries secrets.
    const path = meta.url.split('?')[0].replace(/[^\x21-\x7e]/g, '?');
    const note = (verb, rest) => log(`${verb.padEnd(6)} ${path} ${rest}`);
    let request;
    let answered = false;

    const respond = m => {
      answered = true;
      if (stream.destroyed || stream.closed) return false;
      stream.respond({ ':status': 200, [META]: encodeMeta(m) }, { waitForTrailers: m.status !== 101 });
      return true;
    };

    const fail = err => {
      if (answered || stream.destroyed) return;
      const text = err.code === 'ECONNREFUSED' || err.name === 'AggregateError'
        ? `Nothing is answering on ${target.host}. Is the app running?`
        : `The app on ${target.host} did not answer properly (${err.code ?? err.message}).`;
      if (respond({ status: 502, message: 'Bad Gateway', headers: ['Content-Type', 'text/html; charset=utf-8', 'Cache-Control', 'no-store'] })) {
        sendBody(stream, page('Local app not answering', text));
      }
      note(meta.upgrade ? 'WS' : meta.method, `502 ${text}`);
    };

    const send = retry => {
      const used = address;
      let req;
      try {
        req = lib.request({
          host: used ?? hostname, port: target.port || (secure ? 443 : 80),
          method: meta.method, path: meta.url, headers,
          agent: meta.body || meta.upgrade || retry ? false : keepAlive,
          ...(secure && { rejectUnauthorized: !isLoopback(target.hostname), servername: net.isIP(hostname) ? '' : hostname }),
        });
      } catch (err) {
        return fail(err);
      }
      request = req;
      req.on('socket', s => {
        if (s.connecting && isLoopback(target.hostname)) s.once('connect', () => { address = s.remoteAddress; });
      });
      req.on('error', err => {
        if (req !== request || answered) return;
        const moved = used && err.code === 'ECONNREFUSED';
        if (moved) address = null;
        // An idle connection the app just closed, or an app that moved between ::1 and 127.0.0.1.
        if (!retry && !meta.body && !stream.destroyed && (moved || (req.reusedSocket && err.code === 'ECONNRESET'))) return send(true);
        fail(err);
      });
      req.on('response', res => {
        const plain = publicHeaders(res, publicHost);
        const packed = compress ? compression(meta, res, plain) : null;
        if (!respond({ status: res.statusCode, message: res.statusMessage, headers: packed?.headers ?? plain })) {
          packed?.stream.destroy();
          return req.destroy();
        }
        const cut = () => stream.close(NGHTTP2_INTERNAL_ERROR); // never let a partial body look complete
        res.on('error', cut);
        if (packed) {
          packed.stream.on('error', cut);
          stream.on('close', () => packed.stream.destroy());
          res.pipe(packed.stream); // ends it only if the app's response ended properly
        }
        sendBody(stream, packed?.stream ?? res);
        stream.on('close', () => note(meta.upgrade ? 'WS' : meta.method, `${res.statusCode} ${Date.now() - began}ms`));
      });
      req.on('upgrade', (res, socket, head) => {
        socket.on('error', () => {});
        if (!respond({ status: 101, message: res.statusMessage, headers: publicHeaders(res, publicHost) })) return socket.destroy();
        note('WS', '101 open');
        if (head.length) stream.write(head);
        socket.pipe(stream);
        stream.pipe(socket);
        socket.on('close', () => stream.end());
        stream.on('close', () => {
          socket.destroySoon();
          note('WS', `closed after ${duration(Date.now() - began)}`);
        });
      });
      if (meta.body) receiveBody(stream, req);
      else req.end();
    };

    stream.on('error', () => {});
    stream.on('close', () => { if (!meta.upgrade || !answered) request?.destroy(); });
    send(false);
  };
}

/** One connection. Resolves when it is lost; rejects if it never opened. */
function connectOnce(o, session, handle, onOpen) {
  return new Promise((resolve, reject) => {
    const seed = newSeed();
    const ws = new WebSocket(o.server.replace(/^http/, 'ws') + PATHS.connect, {
      perMessageDeflate: false, handshakeTimeout: 10_000,
      headers: { authorization: `Bearer ${o.key}`, 'hop-subdomain': o.subdomain, 'hop-session': session, 'hop-secure': seed, ...deviceHeaders(),
        ...(o.allow && { 'hop-private': ['me', ...o.allow].join(',') }),
        ...(o.code !== undefined && { 'hop-code': Buffer.from(o.code).toString('base64url') }) },
    });
    const abort = () => ws.terminate();
    o.signal?.addEventListener('abort', abort);
    let publicUrl;
    let ready = false;
    let enforced;
    let failure;
    ws.on('upgrade', res => { publicUrl = res.headers['hop-url']; enforced = res.headers; });
    ws.on('unexpected-response', async (req, res) => {
      const { socket } = res; // a proxy may keep it open, which would keep hop from exiting
      const text = (await res.setEncoding('utf8').take(64).toArray().catch(() => [])).join('');
      if (res.headers['hop-error']) reject(new Rejected(JSON.parse(text).error));
      else reject(new Error(`${o.server} answered ${res.statusCode}; is WebSockets support on in the proxy?`));
      req.destroy();
      socket.destroy();
    });
    ws.on('open', () => {
      // Never share anything through a server that did not confirm the restrictions.
      if ((o.allow && !enforced['hop-private']) || (o.code !== undefined && !enforced['hop-code'])) {
        ws.terminate();
        return reject(Object.assign(new Rejected('this server is too old for private tunnels; update it first. Nothing was shared'), { opened: true }));
      }
      if (!validSeed(enforced['hop-secure'])) {
        ws.terminate();
        return reject(Object.assign(new Rejected('this server is too old for encrypted tunnels; update it first. Nothing was shared'), { opened: true }));
      }
      const duplex = createWebSocketStream(ws);
      duplex.on('error', () => {});
      const slow = setTimeout(abort, 10_000);
      ws.on('close', () => clearTimeout(slow));
      const secret = startingSecret(sha256(o.key), seed, enforced['hop-secure'], session, o.subdomain);
      const h2 = http2.performServerHandshake(secureClient(duplex, secret, () => {
        clearTimeout(slow);
        ready = true;
        onOpen(publicUrl, enforced['hop-private']);
      }), H2_OPTIONS);
      h2.on('error', () => {});
      h2.on('stream', handle);
      h2.on('close', abort);
      openWindow(h2);
      ws.on('close', () => h2.destroy());
      heartbeat(ws, o.heartbeat ?? HEARTBEAT);
    });
    ws.on('error', err => { failure = err; });
    ws.on('close', () => {
      o.signal?.removeEventListener('abort', abort);
      if (ready) resolve();
      else if (publicUrl) reject(Object.assign(new Error(`could not set up an encrypted connection with ${o.server}`), { opened: true }));
      else reject(new Error(`cannot reach ${o.server} (${failure?.code ?? failure?.message ?? 'closed'})`));
    });
  });
}

/**
 * Run a tunnel until o.signal aborts, reconnecting as needed.
 * Rejects if the first connection fails or the server refuses it.
 */
export async function run(o) {
  o = { log: console.log, minBackoff: 1000, maxBackoff: 15_000, ...o, server: checkServer(o.server) };
  if (o.code !== undefined && (o.code.length < 6 || o.code.length > 128)) throw new Error('--private-code must be 6 to 128 characters');
  const session = crypto.randomUUID();
  const handle = localApp(o);
  let connected = false;
  let delay = o.minBackoff;
  const onOpen = (url, addresses) => {
    o.onOpen?.(url);
    o.log(connected ? `✓ Reconnected ${url}` : `✓ ${url} → ${o.target.origin}`);
    if (addresses) o.log(`  Only for: ${addresses.replace(/,|$/, ' (you)$&')}`);
    if (o.code !== undefined && !connected) o.log(o.showCode ? `  Visitors must enter this code: ${o.code}` : '  Visitors must enter your code');
    connected = true;
    delay = o.minBackoff;
  };
  // Free the name now rather than after the hold. Best effort.
  const release = () => api(o.server, o.key, `${PATHS.tunnels}/${o.subdomain}`, {
    method: 'DELETE', headers: { 'hop-session': session }, signal: AbortSignal.timeout(2000) }).catch(() => {});
  while (!o.signal?.aborted) {
    try {
      await connectOnce(o, session, handle, onOpen);
      if (!o.signal?.aborted) {
        o.log('Connection lost, reconnecting…');
        o.onLost?.();
      }
    } catch (err) {
      if (o.signal?.aborted) break;
      if (err.opened) await release();
      if (!connected || err instanceof Rejected) throw err;
    }
    await sleep(delay * (0.75 + Math.random() / 2), null, { signal: o.signal }).catch(() => {});
    delay = Math.min(delay * 2, o.maxBackoff);
  }
  await release();
}
