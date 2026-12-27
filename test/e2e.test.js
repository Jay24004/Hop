// Runs the real server, client and a local app together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import http2 from 'node:http2';
import { WebSocket, WebSocketServer, createWebSocketStream } from 'ws';
import { META, encodeMeta } from '../src/common.js';
import { createServer } from '../src/server.js';
import { deviceHeaders } from '../src/device.js';
import { Keys, sha256 } from '../src/keys.js';
import { newSeed, secureClient, startingSecret } from '../src/secure.js';
import { run, list, whoami, remoteKeys, stopTunnel, parseTarget, Rejected } from '../src/client.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));

async function waitFor(f, what = 'condition') {
  for (const end = Date.now() + 5000; Date.now() < end; await sleep(10)) if (f()) return;
  assert.fail(`timed out waiting for ${what}`);
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function setup(t, opts = {}) {
  const keys = new Keys(path.join(tmp(), 'keys.json'));
  const key = keys.add('asha');
  const server = createServer({ domain: 'example.com', keys, reserved: ['npm'], hold: 400, revokeCheck: 50, ...opts });
  const port = await listen(server);
  const stops = [];
  t.after(async () => {
    for (const s of stops) await s();
    server.shutdown();
  });
  const e = { keys, key, port, url: `http://127.0.0.1:${port}`, stops };

  e.options = (target, subdomain, more) => {
    const lines = [];
    return { server: e.url, key, target: parseTarget(String(target)), subdomain, minBackoff: 20,
      log: l => lines.push(l), lines, signal: undefined, ...more };
  };
  e.start = async (target, subdomain, more) => {
    const ac = new AbortController();
    const o = e.options(target, subdomain, { signal: ac.signal, ...more });
    const done = run(o);
    done.catch(() => {});
    o.stop = () => { ac.abort(); return done; };
    o.done = done;
    stops.push(() => o.stop().catch(() => {}));
    await Promise.race([done, waitFor(() => o.lines.some(l => l.includes('→')), 'tunnel start')]);
    return o;
  };
  e.request = (method, sub, p, body, headers = {}) => new Promise((resolve, reject) => {
    const r = http.request({ port, host: '127.0.0.1', method, path: p, agent: false, headers: {
      host: `${sub}.example.com`, 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.9', ...headers } }, resolve);
    r.on('error', reject);
    r.end(body);
  });
  e.fetch = async (...a) => {
    const res = await e.request(...a);
    const chunks = [];
    for await (const c of res) chunks.push(c);
    return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() };
  };
  e.ws = async (sub, p = '/ws') => {
    const ws = new WebSocket(`${e.url}${p}`, ['chat'], { headers: { host: `${sub}.example.com` }, origin: `https://${sub}.example.com` });
    await once(ws, 'open');
    return ws;
  };
  return e;
}

async function localApp(t, tls) {
  const seen = { aborted: 0, uploads: 0, cutUploads: 0, wholeUploads: 0 };
  const handler = async (req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/info') {
      const h = req.headers;
      res.setHeader('set-cookie', ['a=1', 'b=2']);
      res.end([h.host, h['x-forwarded-host'], h['x-forwarded-proto'], h['x-forwarded-for'], req.url].join('|'));
    } else if (p === '/hash') {
      const h = crypto.createHash('sha256');
      req.once('data', () => seen.uploads++);
      try {
        for await (const c of req) h.update(c);
      } catch {
        return seen.cutUploads++;
      }
      seen.wholeUploads++;
      res.end(h.digest('hex'));
    } else if (p === '/big') {
      res.end(Buffer.alloc(20 << 20, 'x'));
    } else if (p === '/stream') {
      res.write('first\n');
      res.on('close', () => seen.aborted++);
    } else if (p === '/cut') {
      res.write('partial');
      setTimeout(() => res.destroy(), 30);
    } else if (p === '/redirect') {
      res.writeHead(302, { location: `http${tls ? 's' : ''}://${req.headers.host}/next` }).end();
    } else if (p === '/framing') {
      res.end(JSON.stringify([req.method, req.headers['content-length'], req.headers['transfer-encoding']]));
    } else res.writeHead(404).end('nope');
  };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  // Like many frameworks, refuse sockets whose Origin does not match Host.
  const wss = new WebSocketServer({ server, path: '/ws',
    verifyClient: ({ origin, req }) => new URL(origin).host === req.headers.host });
  wss.on('connection', ws => ws.on('message', (m, bin) => ws.send(m, { binary: bin })));
  const port = await listen(server);
  t.after(() => { wss.clients.forEach(c => c.terminate()); server.closeAllConnections(); server.close(); });
  return Object.assign(seen, { port, url: `http${tls ? 's' : ''}://localhost:${port}` });
}

async function echo(ws, msg = 'hi') {
  ws.send(msg);
  const [m] = await once(ws, 'message');
  assert.equal(m.toString(), msg.toString());
}

function selfSigned() {
  const d = tmp();
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost',
    '-keyout', 'k.pem', '-out', 'c.pem'], { cwd: d, stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  return { key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) };
}

for (const scheme of ['http', 'https']) {
  test(`${scheme} and ${scheme === 'http' ? 'ws' : 'wss'} local app`, async t => {
    const e = await setup(t);
    const app = await localApp(t, scheme === 'https' && selfSigned());
    const hop = await e.start(app.url, 'app');

    const info = await e.fetch('GET', 'app', '/info?secret=1;b=2');
    assert.equal(info.status, 200);
    assert.equal(info.body, `localhost:${app.port}|app.example.com|https|203.0.113.9|/info?secret=1;b=2`);
    assert.deepEqual(info.headers['set-cookie'], ['a=1', 'b=2']);

    const data = crypto.randomBytes(20 << 20);
    const up = await e.fetch('POST', 'app', '/hash', data);
    assert.equal(up.body, crypto.createHash('sha256').update(data).digest('hex'));
    assert.equal((await e.fetch('GET', 'app', '/big')).body.length, 20 << 20);
    assert.equal((await e.fetch('GET', 'app', '/redirect')).headers.location, 'https://app.example.com/next');

    const ws = await e.ws('app');
    assert.equal(ws.protocol, 'chat');
    await echo(ws);
    await echo(ws, crypto.randomBytes(1 << 20));
    ws.close(4001, 'bye');
    const [code] = await once(ws, 'close');
    assert.equal(code, 4001);

    await waitFor(() => hop.lines.some(l => /GET .*\/info .*200/.test(l)), 'request log');
    assert.ok(hop.lines.some(l => /WS .*\/ws .*101/.test(l)));
    assert.ok(!hop.lines.join().includes('secret'), 'query strings must not be logged');
  });
}

test('responses stream, and a visitor leaving stops the local request', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app');
  const res = await e.request('GET', 'app', '/stream');
  const [chunk] = await once(res, 'data');
  assert.equal(chunk.toString(), 'first\n');
  res.destroy();
  await waitFor(() => app.aborted === 1, 'local request to be aborted');
});

test('a cut-off response is not passed on as complete', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const hop = await e.start(app.port, 'app');
  await assert.rejects(e.fetch('GET', 'app', '/cut'), /aborted/);
  const res = await e.request('GET', 'app', '/stream');
  await once(res, 'data');
  const cut = assert.rejects(once(res, 'end'), /aborted/);
  await hop.stop();
  await cut;
});

test('an abandoned upload is not passed on as complete', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app');
  const r = http.request({ port: e.port, host: '127.0.0.1', method: 'POST', path: '/hash', headers: { host: 'app.example.com' } });
  r.on('error', () => {});
  r.write('half');
  await waitFor(() => app.uploads === 1, 'upload to start');
  r.destroy();
  await waitFor(() => app.cutUploads === 1, 'local upload to be cut');
  assert.equal(app.wholeUploads, 0);
});

test('a malformed answer from a client cannot crash the server', async t => {
  const e = await setup(t);
  const answers = [{}, { [META]: '!' }, { [META]: encodeMeta({ status: 9999, headers: [] }) }, { [META]: encodeMeta({ status: 200, headers: ['a b', 'c'] }) }];
  const seed = newSeed();
  const ws = new WebSocket(`${e.url}/_hop/connect`, { headers: { host: 'hop.example.com', authorization: `Bearer ${e.key}`, 'hop-subdomain': 'app', 'hop-session': 's',
    'hop-secure': seed, ...deviceHeaders() } });
  let theirs;
  ws.on('upgrade', res => { theirs = res.headers['hop-secure']; });
  ws.on('error', () => {});
  ws.on('open', () => {
  const h2 = http2.performServerHandshake(secureClient(createWebSocketStream(ws),
    startingSecret(sha256(e.key), seed, theirs, 's', 'app'), () => {}), {});
  h2.on('error', () => {});
  h2.on('stream', s => { s.on('error', () => {}); s.respond({ ':status': 200, ...answers.shift() }); s.end(); });
  });
  await once(ws, 'open');
  for (let i = 0; i < 4; i++) assert.equal((await e.fetch('GET', 'app', '/')).status, 502);
  ws.terminate();
});

test('request bodies keep correct framing', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app');
  const framing = async (...a) => JSON.parse((await e.fetch(...a)).body);
  assert.deepEqual(await framing('GET', 'app', '/framing'), ['GET', null, null]);
  assert.deepEqual(await framing('POST', 'app', '/framing', 'abc', { 'content-length': 3 }), ['POST', '3', null]);
  assert.deepEqual(await framing('DELETE', 'app', '/framing', 'abc', { 'transfer-encoding': 'chunked' }), ['DELETE', null, 'chunked']);
});

test('many requests at once, one slow visitor does not block others', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app');
  const slow = await e.request('GET', 'app', '/big'); // never read
  const all = await Promise.all(Array.from({ length: 200 }, () => e.fetch('GET', 'app', '/info')));
  assert.ok(all.every(r => r.status === 200));
  slow.destroy();
});

test('--keep-host passes the public host', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app', { keepHost: true });
  assert.match((await e.fetch('GET', 'app', '/info')).body, /^app\.example\.com\|/);
  const ws = await e.ws('app');
  await echo(ws);
  ws.terminate();
});

test('duplicates are refused; stopping frees the name at once', async t => {
  const e = await setup(t, { hold: 60_000 });
  const app = await localApp(t);
  const first = await e.start(app.port, 'app');
  await assert.rejects(run(e.options(app.port, 'app')), /app is already in use by asha/);
  assert.equal((await e.fetch('GET', 'app', '/info')).status, 200, 'the first tunnel is untouched');

  const ws = await e.ws('app');
  const [row] = await list(e.url, e.key);
  assert.deepEqual([row.subdomain, row.owner, row.state, row.open, row.total], ['app', 'asha', 'live', 1, 2]);
  ws.terminate();
  await waitFor(() => first.lines.some(l => l.includes('closed')), 'ws close');

  await first.stop();
  await e.start(app.port, 'app');
});

test('simultaneous starts have one winner', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const ac = new AbortController();
  const runs = Array.from({ length: 10 }, () => run(e.options(app.port, 'app', { signal: ac.signal })));
  let refused = 0;
  runs.forEach(r => r.catch(err => /already in use/.test(err.message) && refused++));
  await waitFor(() => refused === 9, 'nine refusals');
  ac.abort();
  await Promise.allSettled(runs);
});

test('reconnects after a drop and keeps its name', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const socks = new Set();
  const relay = net.createServer(a => {
    const b = net.connect(e.port, '127.0.0.1');
    for (const [x, y] of [[a, b], [b, a]]) { socks.add(x); x.pipe(y); x.on('error', () => {}); x.on('close', () => y.destroy()); }
  });
  const port = await listen(relay);
  t.after(() => { socks.forEach(s => s.destroy()); relay.close(); });
  const hop = await e.start(app.port, 'app', { server: `http://127.0.0.1:${port}` });
  for (let i = 1; i <= 3; i++) {
    socks.forEach(s => s.destroy());
    await waitFor(() => hop.lines.filter(l => l.includes('Reconnected')).length === i, 'reconnect');
    assert.equal((await e.fetch('GET', 'app', '/info')).status, 200);
  }
});

test('a silent connection is detected by heartbeat', async t => {
  const e = await setup(t, { heartbeat: 50, hold: 100 });
  const app = await localApp(t);
  const pairs = [];
  const relay = net.createServer(a => {
    const b = net.connect(e.port, '127.0.0.1');
    pairs.push(a, b);
    a.pipe(b); b.pipe(a);
    a.on('error', () => {}); b.on('error', () => {});
  });
  const port = await listen(relay);
  t.after(() => { pairs.forEach(s => s.destroy()); relay.close(); });
  await e.start(app.port, 'app', { server: `http://127.0.0.1:${port}`, heartbeat: 60_000 });
  pairs.forEach(s => { s.unpipe(); s.pause(); }); // like a sleeping laptop: no FIN, no data
  for (const end = Date.now() + 3000; ;) {
    if ((await list(e.url, e.key)).length === 0) break;
    assert.ok(Date.now() < end, 'name was never freed');
    await sleep(20);
  }
});

test('revoking a key closes its tunnels and stops the client', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const hop = await e.start(app.port, 'app');
  e.keys.revoke('asha');
  await assert.rejects(Promise.race([hop.done, sleep(5000)]), Rejected);
  assert.equal((await e.fetch('GET', 'app', '/info')).status, 404);
});

test('only admin keys can manage keys', async t => {
  const e = await setup(t);
  const user = remoteKeys(e.url, e.key);
  for (const attempt of [() => user.add('x', {}), () => user.describe(), () => user.revoke('asha')]) {
    await assert.rejects(attempt(), err => err instanceof Rejected && /admin/.test(err.message));
  }
  assert.equal(e.keys.list().length, 1);

  const admin = remoteKeys(e.url, e.keys.add('boss', { admin: true }));
  const ravi = await admin.add('ravi', { expire: '30d' });
  const me = await whoami(e.url, ravi);
  assert.deepEqual([me.name, me.admin], ['ravi', false]);
  assert.ok(Date.parse(me.expires) > Date.now());
  const rows = await admin.describe();
  assert.deepEqual(rows.map(k => [k.name, k.admin]), [['asha', false], ['boss', true], ['ravi', false]]);
  assert.ok(!JSON.stringify(rows).includes('hash'));

  await assert.rejects(admin.add('ravi', {}), /already/);
  await assert.rejects(admin.add('new', { expire: 'soon' }), /expire/);
  await assert.rejects(admin.add('x'.repeat(9000), {}), Rejected);
  await assert.rejects(admin.revoke('boss'), /own key/);
  await assert.rejects(admin.revoke('nobody'), /no key/);
  await admin.revoke('ravi');
  await assert.rejects(whoami(e.url, ravi), Rejected);
});

test('an expiring key closes its tunnel', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const hop = await e.start(app.port, 'app');
  const rows = e.keys.list();
  rows[0].expires = new Date(Date.now() + 100).toISOString();
  fs.writeFileSync(e.keys.file, JSON.stringify(rows));
  await assert.rejects(Promise.race([hop.done, sleep(5000)]), /expired/);
  assert.equal((await e.fetch('GET', 'app', '/info')).status, 404);
});

test('clear pages when the tunnel or the local app is down', async t => {
  const e = await setup(t);
  const off = await e.fetch('GET', 'nobody', '/');
  assert.equal(off.status, 404);
  assert.match(off.body, /Not found/);
  assert.doesNotMatch(off.body, /tunnel|offline/i);
  const none = new WebSocket(`${e.url}/ws`, { headers: { host: 'nobody.example.com' } });
  assert.match((await once(none, 'error'))[0].message, /404/);

  const s = net.createServer();
  const dead = await listen(s);
  s.close();
  await e.start(dead, 'app');
  const down = await e.fetch('GET', 'app', '/');
  assert.equal(down.status, 502);
  assert.match(down.body, new RegExp(`Nothing is answering on localhost:${dead}`));
  const ws = new WebSocket(`${e.url}/ws`, { headers: { host: 'app.example.com' } });
  const [err] = await once(ws, 'error');
  assert.match(err.message, /502/);
});

test('a refused local WebSocket reports the real status', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  await e.start(app.port, 'app');
  const ws = new WebSocket(`${e.url}/ws`, { headers: { host: 'app.example.com' }, origin: 'https://evil.example' });
  const [err] = await once(ws, 'error');
  assert.match(err.message, /401/);
});

test('bad keys, reserved and invalid names are rejected', async t => {
  const e = await setup(t);
  assert.equal((await whoami(e.url, e.key)).name, 'asha');
  await assert.rejects(whoami(e.url, 'hop_wrong'), Rejected);
  await assert.rejects(run(e.options(1, 'app', { key: 'hop_wrong' })), Rejected);
  for (const n of ['npm', 'hop']) await assert.rejects(run(e.options(1, n)), /reserved/);
  await assert.rejects(run(e.options(1, 'Bad_Name')), /subdomain/i);
});

test('the server survives malformed traffic', async t => {
  const e = await setup(t);
  for (const raw of ['garbage\r\n\r\n', 'GET / HTTP/1.1\r\nHost: %%%\r\n\r\n',
    'GET /_hop/connect HTTP/1.1\r\nHost: hop.example.com\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n',
    'GET / HTTP/1.1\r\nHost: no.example.com\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n',
    `GET /_hop/connect HTTP/1.1\r\nHost: hop.example.com\r\nAuthorization: Bearer ${e.key}\r\nHop-Subdomain: x\r\nHop-Session: s\r\nConnection: upgrade\r\nUpgrade: websocket\r\n\r\n`]) {
    const s = net.connect(e.port, '127.0.0.1');
    s.on('error', () => {});
    s.write(raw);
    const [d] = await once(s, 'data');
    assert.match(d.toString(), /^HTTP\/1\.1 [45]/);
    s.destroy();
  }
  assert.deepEqual(await list(e.url, e.key), [], 'a failed upgrade must not hold a name');
});

test('hop stop ends a tunnel for good, and the name can be used again', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const hop = await e.start(app.port, 'app');
  await assert.rejects(stopTunnel(e.url, e.keys.add('ravi'), 'app'), /belongs to asha/);
  await assert.rejects(stopTunnel(e.url, e.key, 'nothing'), /no live tunnel called nothing/);
  await stopTunnel(e.url, e.key, 'app');
  await assert.rejects(Promise.race([hop.done, sleep(5000)]), err => err instanceof Rejected && err.message === 'app was stopped by asha');
  assert.equal((await e.fetch('GET', 'app', '/info')).status, 404);
  await e.start(app.port, 'app');
});

test('an admin stops a tunnel that is reconnecting, and it stays stopped', async t => {
  const e = await setup(t);
  const app = await localApp(t);
  const socks = [];
  const relay = net.createServer(a => {
    const b = net.connect(e.port, '127.0.0.1');
    socks.push(a, b);
    a.pipe(b); b.pipe(a);
    a.on('error', () => {}); b.on('error', () => {});
  });
  const port = await listen(relay);
  t.after(() => { socks.forEach(s => s.destroy()); relay.close(); });
  const hop = await e.start(app.port, 'app', { server: `http://127.0.0.1:${port}`, minBackoff: 300 });
  const ended = assert.rejects(Promise.race([hop.done, sleep(5000)]), /app was stopped by boss/);
  socks.forEach(s => s.destroy());
  for (const end = Date.now() + 2000; (await list(e.url, e.key))[0]?.state !== 'reconnecting';) assert.ok(Date.now() < end);
  await stopTunnel(e.url, e.keys.add('boss', { admin: true }), 'app');
  await ended;
});

test('hop stop on a server without it says to update the server', async t => {
  const old = http.createServer((req, res) => res.writeHead(404).end('{"error":"Not found"}'));
  const port = await listen(old);
  t.after(() => old.close());
  await assert.rejects(stopTunnel(`http://127.0.0.1:${port}`, 'k', 'app'), /too old for hop stop/);
});

test('hop auth shows who is logged in, without printing the key', async t => {
  const e = await setup(t);
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ server: e.url, key: e.key }));
  const env = { ...process.env, HOP_CONFIG_DIR: dir, HOP_SERVER: '' };
  delete env.HOP_SERVER;
  const hop = (...args) => promisify(execFile)(process.execPath, [fileURLToPath(new URL('../bin/hop.js', import.meta.url)), ...args], { env });
  const { stdout } = await hop('auth');
  assert.equal(stdout, `User     asha\nExpires  never\nServer   ${e.url}\nKey      hop_…${e.key.slice(-4)}\n`);

  const app = await localApp(t);
  const tunnel = await e.start(app.port, 'app');
  assert.match((await hop('stop', 'app')).stdout, /Stopped app/);
  await assert.rejects(tunnel.done, /stopped by asha/);

  e.keys.revoke('asha');
  await assert.rejects(hop('auth'), err => err.stdout === '' && /not valid/.test(err.stderr));
});
