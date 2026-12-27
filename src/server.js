import http from 'node:http';
import http2 from 'node:http2';
import { WebSocketServer, createWebSocketStream } from 'ws';
import { Access, LOGIN_PATH, appCookies, loginPage, safeNext, visitorAddress } from './access.js';
import { CONTROL, H2_OPTIONS, HEARTBEAT, META, PATHS, decodeMeta, encodeMeta, endToEnd, heartbeat,
  openWindow, page, receiveBody, sendBody, validSubdomain } from './common.js';
import { sha256 } from './keys.js';
import { Names } from './names.js';
import { Registry } from './registry.js';
import { Requests } from './requests.js';
import { newSeed, secureServer, startingSecret, validSeed } from './secure.js';
import { CONTINUE_PATH, accept, changedPage, noticeFor, ownerChanged, sendNotice, visitorHeaders } from './visitors.js';

const { NGHTTP2_CANCEL, NGHTTP2_NO_ERROR } = http2.constants;
const NOTHING = [404, 'Not found', 'This page does not exist.']; // says nothing about tunnels
const OFFLINE = [503, 'Not available right now', 'Try again in a moment.']; // the tunnel is reconnecting
const LOST = [502, 'Tunnel interrupted', 'The tunnel connection dropped before the app answered. Try again.'];

/** The public server. Runs plain HTTP behind a proxy that terminates TLS. */
export function createServer({ domain, keys, names = new Names(), requests = new Requests(), reserved = [], hold, revokeCheck = 2000, heartbeat: beat = HEARTBEAT, trustLan = false, log = () => {} }) {
  const registry = new Registry({ hold });
  const taken = new Set([CONTROL, 'www', ...reserved]);
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const server = http.createServer({
    requestTimeout: 0, // long uploads are fine
    headersTimeout: 15_000,
    keepAliveTimeout: 65_000,
    shouldUpgradeCallback: req => req.headers.upgrade?.toLowerCase() === 'websocket',
  });

  wss.on('headers', (headers, req) => headers.push(`Hop-Url: https://${req.headers['hop-subdomain']}.${domain}`, `Hop-Secure: ${req.hopSeed}`, ...req.hopAccess.headers));

  /** The tunnel subdomain of a request, or null for requests to the server itself. */
  function subdomain(req) {
    const host = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (!host.endsWith(`.${domain}`)) return null;
    const sub = host.slice(0, -domain.length - 1);
    return sub === CONTROL ? null : sub;
  }

  const bearer = req => /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];

  /** { owner } or { refused: [status, why] } */
  function authenticate(req) {
    const key = bearer(req);
    try {
      const owner = key && keys.use(key, req.headers['hop-device'], req.headers['hop-device-name']);
      return owner ? { owner } : { refused: [401, BAD_KEY] };
    } catch (err) {
      if (err.status) return { refused: [err.status, err.message] };
      log(`cannot use the key file: ${err.message}`);
      return { refused: [500, 'the server cannot read its keys'] };
    }
  }

  // --- visitors -----------------------------------------------------------

  /** Start a stream to the tunnel's client, or return null if it is offline. */
  function openStream(req, upgrade) {
    const t = registry.get(subdomain(req));
    if (!t?.conn) return null;
    const h = req.headers;
    const headers = endToEnd(req.rawHeaders, n => n.startsWith('x-forwarded-') || n === 'forwarded' || n === 'cookie');
    const cookie = appCookies(h.cookie); // the app never sees the tunnel's own cookie
    if (cookie) headers.push('Cookie', cookie);
    headers.push(
      'X-Forwarded-Host', h.host,
      'X-Forwarded-Proto', h['x-forwarded-proto'] ?? 'https',
      'X-Forwarded-For', h['x-forwarded-for'] ?? req.socket.remoteAddress ?? '');
    const chunked = 'transfer-encoding' in h;
    const body = !upgrade && (chunked || Number(h['content-length']) > 0);
    const meta = encodeMeta({ method: req.method, url: req.url, headers, upgrade, body, chunked });
    let stream;
    try {
      stream = t.conn.h2.request({ ':method': 'POST', ':path': '/', [META]: meta }, { endStream: !upgrade && !body, waitForTrailers: body });
    } catch {
      return null; // the connection is going down
    }
    t.open++;
    t.total++;
    stream.on('close', () => t.open--);
    stream.on('error', () => {}); // 'close' does the cleanup
    if (body) sendBody(stream, req);
    return stream;
  }

  /** The client's answer. A malformed one must only cost that request. */
  function onAnswer(stream, use) {
    stream.on('response', h => {
      try {
        use(decodeMeta(h[META]));
      } catch (err) {
        log(`bad answer from a client: ${err.message}`);
        stream.close(NGHTTP2_CANCEL);
      }
    });
  }

  function sendPage(res, [status, title, text]) {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(page(title, text));
  }

  const forbidden = req => [403, 'Private tunnel', `Your address, ${visitorAddress(req)}, is not on this tunnel's list.`];

  function sendLogin(req, res, status, next, problem) {
    const html = req.headers.accept?.includes('text/html') || req.url === LOGIN_PATH;
    res.writeHead(status, { 'content-type': `text/${html ? 'html' : 'plain'}; charset=utf-8`, 'cache-control': 'no-store',
      'x-frame-options': 'DENY', 'referrer-policy': 'same-origin' });
    res.end(html ? loginPage(next, problem) : 'This tunnel needs a code. Open it in a browser first.\n');
  }

  /** A small submitted form, or null after refusing a large one. */
  async function readForm(req, res) {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 8192) return sendPage(res, [413, 'Request too large', '']) ?? null;
    }
    return new URLSearchParams(body);
  }

  async function login(access, req, res) {
    const form = await readForm(req, res);
    if (!form) return;
    const next = safeNext(form.get('next') ?? '/');
    const cookie = access.login(form.get('code') ?? '');
    if (cookie === null) return sendLogin(req, res, 429, next, 'Too many wrong codes. Try again in a minute.');
    if (!cookie) return sendLogin(req, res, 401, next, 'That code is not right.');
    res.writeHead(303, { location: next, 'set-cookie': cookie, 'cache-control': 'no-store' }).end();
  }

  server.on('request', (req, res) => {
    if (subdomain(req) === null) return control(req, res);
    const t = registry.get(subdomain(req));
    if (!t?.conn) return sendPage(res, t ? OFFLINE : NOTHING);
    if (!t.access.allowsAddress(visitorAddress(req))) return sendPage(res, forbidden(req));
    const marker = names.marker(subdomain(req));
    if (req.method === 'POST' && req.url === CONTINUE_PATH) {
      return readForm(req, res).then(form => form && accept(req, res, form, marker, t.access)).catch(() => res.destroy());
    }
    const notice = noticeFor(req, marker, t.access);
    if (notice) return sendNotice(req, res, notice, marker, t.access);
    if (t.access.needsCode) {
      if (req.method === 'POST' && req.url === LOGIN_PATH) return login(t.access, req, res).catch(() => res.destroy());
      if (!t.access.hasCookie(req)) return sendLogin(req, res, 401, ['GET', 'HEAD'].includes(req.method) ? safeNext(req.url) : '/');
    }
    const stream = openStream(req, false);
    if (!stream) return sendPage(res, OFFLINE);
    onAnswer(stream, m => {
      res.sendDate = false;
      res.writeHead(m.status, m.message, visitorHeaders(req, m.headers, marker));
      res.flushHeaders();
      receiveBody(stream, res);
    });
    stream.on('close', () => {
      if (!res.headersSent) sendPage(res, LOST);
      else if (!res.writableEnded) res.destroy(); // cut off: never pass it on as complete
    });
    res.on('close', () => {
      if (!stream.closed) stream.close(res.writableFinished ? NGHTTP2_NO_ERROR : NGHTTP2_CANCEL);
    });
  });

  function rawResponse(socket, status, headers, body) {
    const lines = [`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}`];
    for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
    if (body !== undefined) socket.end(body);
  }

  function rawPage(socket, [status, title, text]) {
    rawResponse(socket, status, ['Content-Type', 'text/html; charset=utf-8', 'Connection', 'close'], page(title, text));
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (subdomain(req) === null) return connect(req, socket, head);
    const access = registry.get(subdomain(req))?.access;
    if (!access) return rawPage(socket, NOTHING);
    if (access && !access.allowsAddress(visitorAddress(req))) return rawPage(socket, forbidden(req));
    if (access && ownerChanged(req, names.marker(subdomain(req)))) {
      return rawResponse(socket, 409, ['Content-Type', 'text/html; charset=utf-8', 'Connection', 'close'], changedPage);
    }
    if (access?.needsCode && !access.hasCookie(req)) return rawPage(socket, [401, 'Private page', 'This tunnel needs a code.']);
    const stream = openStream(req, true);
    if (!stream) return rawPage(socket, OFFLINE);
    let answered = false;
    if (head.length) stream.write(head);
    onAnswer(stream, m => {
      const switched = m.status === 101;
      rawResponse(socket, m.status, [...m.headers, ...(switched ? ['Connection', 'Upgrade', 'Upgrade', 'websocket'] : ['Connection', 'close'])]);
      answered = true;
      stream.pipe(socket);
      if (switched) socket.pipe(stream);
    });
    stream.on('close', () => (answered ? socket.destroySoon() : rawPage(socket, LOST)));
    socket.on('close', () => stream.close(NGHTTP2_CANCEL));
  });

  // --- hop clients --------------------------------------------------------

  const BAD_KEY = 'this key is not valid or has expired. Ask for access with: hop connect <server>';
  const UPDATE = 'update hop: npm install -g hop-tunnel';

  function connect(req, socket, head) {
    const refuse = (status, error) => rawResponse(socket, status,
      ['Content-Type', 'application/json', 'Hop-Error', '1', 'Connection', 'close'], JSON.stringify({ error }));
    if (req.url !== PATHS.connect) return refuse(404, 'Not found');
    const { owner, refused } = authenticate(req);
    if (refused) return refuse(...refused);
    if (!validSeed(req.headers['hop-secure'])) return refuse(426, UPDATE);
    const sub = req.headers['hop-subdomain'] ?? '';
    const session = req.headers['hop-session'] ?? '';
    if (!validSubdomain(sub)) return refuse(400, 'Subdomain may only use a-z, 0-9 and inner dashes, up to 63 characters');
    if (taken.has(sub)) return refuse(409, `${sub} is reserved, pick another subdomain`);
    if (!session || session.length > 64) return refuse(400, 'Missing session');
    const conflict = registry.conflict(sub, owner, session);
    if (conflict) return refuse(409, conflict);

    let access;
    try {
      access = new Access(req, { trustLan });
    } catch (err) {
      return refuse(400, err.message);
    }
    req.hopAccess = access;
    try {
      names.claim(sub, owner.name);
    } catch (err) {
      if (!err.status) log(`cannot save names: ${err.message}`);
      return refuse(err.status ?? 500, err.status ? err.message : 'the server could not save the name');
    }

    req.hopSeed = newSeed();
    const secret = startingSecret(owner.hash, req.headers['hop-secure'], req.hopSeed, session, sub);
    // Runs synchronously, so nothing can take the name between the check and the claim.
    wss.handleUpgrade(req, socket, head, ws => {
      const duplex = createWebSocketStream(ws);
      duplex.on('error', () => {});
      const h2 = http2.connect('http://hop', { ...H2_OPTIONS, createConnection: () => secureServer(duplex, secret) });
      h2.on('error', () => {});
      h2.on('connect', () => openWindow(h2));
      h2.on('close', () => ws.terminate());
      const conn = { h2, close() { h2.destroy(); ws.terminate(); } };
      heartbeat(ws, beat);
      ws.on('error', () => {});
      ws.on('close', () => {
        h2.destroy();
        registry.release(sub, conn);
        log(`- ${sub} (${owner.name})`);
      });
      registry.claim(sub, owner, session, conn, access);
      log(`+ ${sub} (${owner.name}, ${access.label})`);
    });
  }

  async function manageKeys(req, owner, json) {
    const refuse = (status, error) => json(status, { error }, { 'hop-error': '1' });
    if (!owner.admin) return refuse(403, 'Only admin keys can manage keys');
    try {
      if (req.method === 'GET') return json(200, keys.describe());
      if (req.method === 'DELETE') {
        const name = decodeURIComponent(req.url.slice(PATHS.keys.length + 1));
        if (name === owner.name) return refuse(409, 'You cannot revoke your own key; use hop-server on the server');
        keys.revoke(name);
        log(`key ${name} revoked by ${owner.name}`);
        return json(200, {});
      }
      if (req.method !== 'POST') return refuse(405, 'Not allowed');
      let body = '';
      for await (const chunk of req.setEncoding('utf8')) {
        body += chunk;
        if (body.length > 4096) return refuse(413, 'Request too large');
      }
      const { name, admin, expire } = JSON.parse(body);
      const key = keys.add(name, { admin, expire });
      log(`key ${name}${admin === true ? ' (admin)' : ''} created by ${owner.name}`);
      return json(201, { key }, { 'cache-control': 'no-store' });
    } catch (err) {
      return refuse(400, err.message);
    }
  }

  async function readJson(req) {
    let body = '';
    for await (const chunk of req.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 4096) throw Object.assign(new Error('Request too large'), { status: 413 });
    }
    try {
      return Object(JSON.parse(body || '{}'));
    } catch {
      throw Object.assign(new Error('not valid JSON'), { status: 400 });
    }
  }

  /** A name nobody has or had. Only those can be approved without a person looking. */
  const isNew = name => !keys.has(name) && !names.list({ name }).length;

  /** Without a key: a device asks for access, or looks whether it got it. */
  async function askForAccess(req, json) {
    if (req.method === 'GET') {
      const key = bearer(req) ?? '';
      return json(200, { state: keys.lookup(key) ? 'approved' : requests.state(sha256(key)) });
    }
    const request = await readJson(req);
    const code = requests.add(request, visitorAddress(req));
    if (requests.auto && isNew(request.name)) {
      keys.addDevice(requests.get(code));
      requests.done(code);
      log(`device ${request.label} of ${request.name} approved automatically`);
      return json(201, { code, state: 'approved' });
    }
    log(`device ${request.label} of ${request.name} asks for access: hop approve ${code}`);
    return json(201, { code, state: 'pending' });
  }

  async function manageRequests(req, owner, json) {
    if (!owner.admin) throw Object.assign(new Error('only admins can approve devices'), { status: 403 });
    if (req.url === PATHS.approval) {
      if (req.method === 'PUT') {
        const { auto } = await readJson(req);
        if (typeof auto !== 'boolean') throw Object.assign(new Error('auto must be true or false'), { status: 400 });
        requests.auto = auto;
        log(`approval set to ${auto ? 'automatic' : 'manual'} by ${owner.name}`);
      }
      return json(200, { auto: requests.auto });
    }
    if (req.method === 'GET' && req.url === PATHS.requests) return json(200, requests.list().map(r => ({ ...r, known: !isNew(r.name) })));
    const [, code, action] = /^\/_hop\/requests\/([\w-]{1,20})\/(approve|deny)$/.exec(req.url) ?? [];
    if (!code || req.method !== 'POST') return json(404, { error: 'Not found' });
    const body = await readJson(req);
    const request = requests.get(code);
    if (action === 'deny') {
      requests.deny(code);
      log(`device ${request.label} of ${request.name} denied by ${owner.name}`);
      return json(200, { name: request.name, device: request.label });
    }
    const name = body.name ?? request.name;
    if (!/^[\w.-]{1,32}$/.test(name)) throw Object.assign(new Error('the name must be 1-32 letters, digits, dots, dashes or underscores'), { status: 400 });
    // Anyone can claim to be someone. Giving a device that person's names must be a deliberate step.
    if (body.name === undefined && !isNew(name)) {
      throw Object.assign(new Error(`${name} is already in use here. If this really is another device of theirs: hop approve ${request.code} --name ${name}. `
        + 'If it is someone else, give another name'), { status: 409 });
    }
    try {
      keys.addDevice({ ...request, name }, { admin: body.admin, expire: body.expire });
    } catch (err) {
      throw Object.assign(err, { status: err.code ? 500 : 400 });
    }
    requests.done(request.code);
    log(`device ${request.label} of ${name}${body.admin === true ? ' (admin)' : ''} approved by ${owner.name}`);
    return json(200, { name, device: request.label });
  }

  function manageDevices(req, owner, json) {
    const seen = keys.describe().filter(k => owner.admin || k.name === owner.name);
    const own = owner.hash.slice(0, 8);
    if (req.method === 'GET' && req.url === PATHS.devices) return json(200, seen.map(k => ({ ...k, current: k.id === own })));
    const id = req.url.slice(PATHS.devices.length + 1);
    const device = seen.find(k => k.id === id);
    if (req.method !== 'DELETE') return json(404, { error: 'Not found' });
    if (!device) throw Object.assign(new Error(`no device ${id.slice(0, 20)}. See: hop devices`), { status: 404 });
    if (id === own) throw Object.assign(new Error('this is the device you are using. Remove it from another one'), { status: 409 });
    keys.removeDevice(id);
    log(`device ${device.label} of ${device.name} removed by ${owner.name}`);
    return json(200, { name: device.name, device: device.label });
  }

  function releaseName(req, owner, json) {
    const name = req.url.slice(PATHS.names.length + 1);
    try {
      if (registry.get(name)) throw Object.assign(new Error(`${name} has a running tunnel; stop it first`), { status: 409 });
      names.release(name, owner);
      log(`name ${name} released by ${owner.name}`);
      return json(200, {});
    } catch (err) {
      if (!err.status) log(`cannot save names: ${err.message}`);
      return json(err.status ?? 500, { error: err.status ? err.message : 'the server could not save the change' }, { 'hop-error': '1' });
    }
  }

  function control(req, res) {
    const json = (status, body, headers) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/healthz') return json(200, { ok: true });
    if (!req.url.startsWith('/_hop/')) return json(404, { error: 'Not found' });
    const failed = err => {
      if (!err.status) log(`request failed: ${err.message}`);
      json(err.status ?? 500, { error: err.status ? err.message : 'the server could not do that; see its log' }, { 'hop-error': '1' });
    };
    if ((req.method === 'POST' && req.url === PATHS.requests) || (req.method === 'GET' && req.url === `${PATHS.requests}/mine`)) {
      return askForAccess(req, json).catch(failed);
    }
    const { owner, refused } = authenticate(req);
    if (refused) return json(refused[0], { error: refused[1] }, { 'hop-error': '1' });
    if (req.url === PATHS.approval || req.url === PATHS.requests || req.url.startsWith(`${PATHS.requests}/`)) {
      return manageRequests(req, owner, json).catch(failed);
    }
    if (req.url === PATHS.devices || req.url.startsWith(`${PATHS.devices}/`)) {
      try {
        return manageDevices(req, owner, json);
      } catch (err) {
        return failed(err);
      }
    }
    if (req.method === 'GET' && req.url === PATHS.me) {
      return json(200, { name: owner.name, admin: !!owner.admin, expires: owner.expires ?? null });
    }
    if (req.url === PATHS.keys || req.url.startsWith(`${PATHS.keys}/`)) return manageKeys(req, owner, json);
    if (req.method === 'GET' && req.url === PATHS.names) return json(200, names.list(owner));
    if (req.method === 'DELETE' && req.url.startsWith(`${PATHS.names}/`)) return releaseName(req, owner, json);
    if (req.method === 'GET' && req.url === PATHS.tunnels) return json(200, registry.list());
    if (req.method === 'POST' && req.url.startsWith(`${PATHS.tunnels}/`) && req.url.endsWith('/stop')) {
      const name = req.url.slice(PATHS.tunnels.length + 1, -'/stop'.length);
      const refused = registry.stop(name, owner);
      if (refused) return json(refused[0], { error: refused[1] }, { 'hop-error': '1' });
      log(`${name} stopped by ${owner.name}`);
      return json(200, {});
    }
    if (req.method === 'DELETE' && req.url.startsWith(`${PATHS.tunnels}/`)) {
      const closed = registry.close(req.url.slice(PATHS.tunnels.length + 1), owner, req.headers['hop-session']);
      return json(closed ? 200 : 404, { closed });
    }
    json(404, { error: 'Not found' });
  }

  const revoker = setInterval(() => {
    try {
      const valid = keys.validHashes();
      registry.dropWhere(t => !valid.has(t.hash));
    } catch (err) {
      log(`cannot read keys: ${err.message}`); // keep tunnels up on a bad read
    }
  }, revokeCheck);
  revoker.unref();

  server.shutdown = () => {
    clearInterval(revoker);
    registry.dropWhere(() => true);
    server.close();
    server.closeAllConnections();
  };
  return server;
}
