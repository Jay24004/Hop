import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { WebSocket, WebSocketServer } from 'ws';
import { safeNext } from '../src/access.js';
import { parseAddresses } from '../src/common.js';
import { createServer } from '../src/server.js';
import { Keys } from '../src/keys.js';
import { list, parseTarget, run } from '../src/client.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const ME = '203.0.113.7';
const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };

/** Like the proxy in production: tells the server which address the hop client has. */
async function relay(t, port, address) {
  const socks = new Set();
  const s = net.createServer(a => {
    const b = net.connect(port, '127.0.0.1');
    for (const [x, y] of [[a, b], [b, a]]) { socks.add(x); x.on('error', () => {}); x.on('close', () => y.destroy()); }
    a.once('data', d => {
      b.write(d.toString('latin1').replace('\r\n', `\r\nX-Forwarded-For: ${address.value}\r\n`), 'latin1');
      a.pipe(b);
    });
    b.pipe(a);
  });
  const p = await listen(s);
  t.after(() => { socks.forEach(x => x.destroy()); s.close(); });
  return { url: `http://127.0.0.1:${p}`, cut: () => socks.forEach(x => x.destroy()) };
}

async function setup(t, options, { address = { value: ME }, server: so } = {}) {
  const seen = [];
  const app = http.createServer((q, r) => { seen.push({ url: q.url, cookie: q.headers.cookie }); r.end('secret data'); });
  const wss = new WebSocketServer({ server: app });
  wss.on('connection', w => w.send('secret socket'));
  const appPort = await listen(app);
  const keys = new Keys(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'keys.json'));
  const key = keys.add('asha');
  const server = createServer({ domain: 'example.com', keys, ...so });
  const port = await listen(server);
  const link = await relay(t, port, address);
  const lines = [];
  const ac = new AbortController();
  const o = { server: link.url, key, target: parseTarget(`${appPort}`), subdomain: 'app', signal: ac.signal, minBackoff: 20, log: l => lines.push(l), ...options };
  t.after(() => { wss.clients.forEach(c => c.terminate()); app.closeAllConnections(); app.close(); server.shutdown(); });
  const get = (url, ip, headers = {}, method = 'GET', body) => new Promise((resolve, reject) => {
    http.request({ port, host: '127.0.0.1', path: url, method, agent: false, headers: {
      host: 'app.example.com', 'x-forwarded-for': ip, accept: 'text/html', ...headers } }, async res => {
      const c = []; for await (const x of res) c.push(x);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() });
    }).on('error', reject).end(body);
  });
  const ws = (ip, headers = {}) => new Promise(resolve => {
    const w = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { host: 'app.example.com', 'x-forwarded-for': ip, ...headers } });
    w.on('message', m => { resolve(`${m}`); w.terminate(); });
    w.on('error', e => resolve(e.message));
  });
  const start = async () => {
    const done = run(o);
    done.catch(() => {});
    t.after(async () => { ac.abort(); await done.catch(() => {}); });
    await Promise.race([done, (async () => { while (!lines.length) await sleep(5); })()]);
  };
  const login = (code, next = '/', ip = ME, headers = {}) => get('/_hop/login', ip,
    { 'content-type': 'application/x-www-form-urlencoded', ...headers }, 'POST', new URLSearchParams({ code, next }).toString());
  return { o, get, ws, start, login, seen, lines, link, address, port, key, keys };
}

test('--private admits only your address and the listed ones', async t => {
  const e = await setup(t, { allow: ['198.51.100.0/24', '2001:db8::5'] });
  await e.start();
  assert.match(e.lines[1], /Only for: 203\.0\.113\.7 \(you\), 198\.51\.100\.0\/24, 2001:db8::5/);
  for (const ip of [ME, '198.51.100.200', '2001:db8::5', `::ffff:${ME}`, `10.9.9.9, ${ME}`]) {
    assert.equal((await e.get('/', ip)).body, 'secret data', ip);
    assert.equal(await e.ws(ip), 'secret socket', ip);
  }
  const before = e.seen.length;
  // The last entry is what the proxy saw; the visitor can write anything before it.
  for (const ip of ['203.0.113.8', '198.51.101.1', '2001:db8::6', `${ME}, 203.0.113.8`, 'garbage', `${ME}, `]) {
    const r = await e.get('/', ip);
    assert.equal(r.status, 403, ip);
    assert.ok(!r.body.includes('secret'));
    assert.match(await e.ws(ip), /403/, ip);
  }
  assert.equal((await e.get('/_hop/login', '203.0.113.8', {}, 'POST', 'code=x')).status, 403);
  assert.equal(e.seen.length, before, 'refused visitors never reach the local app');
  assert.equal((await list(e.o.server, e.key))[0].access, 'ip');
});

test('--private follows you to a new address after a reconnect', async t => {
  const e = await setup(t, { allow: [] });
  await e.start();
  e.address.value = '192.0.2.50';
  e.link.cut();
  while (!e.lines.some(l => l.includes('Reconnected'))) await sleep(10);
  assert.equal((await e.get('/', '192.0.2.50')).status, 200);
  assert.equal((await e.get('/', ME)).status, 403);
});

test('--private refuses to start when the server cannot see real addresses', async t => {
  for (const value of ['172.20.0.1', '10.8.0.4', '127.0.0.1', '::ffff:192.168.1.1', 'fd00::1']) {
    const e = await setup(t, { allow: ['198.51.100.1'] }, { address: { value } });
    await assert.rejects(run(e.o), /cannot tell visitors apart/, value);
    assert.equal((await e.get('/', value)).status, 404);
  }
  const lan = await setup(t, { allow: [] }, { address: { value: '10.8.0.4' }, server: { trustLan: true } });
  await lan.start();
  assert.equal((await lan.get('/', '10.8.0.4')).status, 200);
  assert.equal((await lan.get('/', '10.8.0.5')).status, 403);
});

test('--private-code asks first, then lets the visitor in', async t => {
  const e = await setup(t, { code: 'pässwort 1' });
  await e.start();
  const asked = await e.get('/orders?id=1', '10.0.0.1');
  assert.equal(asked.status, 401);
  assert.equal(asked.headers['cache-control'], 'no-store');
  assert.match(asked.body, /type="password"/);
  assert.match(asked.body, /value="\/orders\?id=1"/);
  assert.match(await e.ws('10.0.0.1'), /401/);
  assert.equal((await e.get('/api', '1.1.1.1', { accept: 'application/json' })).headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal((await e.login('wrong-code')).status, 401);
  for (const cookie of ['__Host-hop=', '__Host-hop=x', '__Host-hop']) assert.equal((await e.get('/', ME, { cookie })).status, 401);
  assert.equal(e.seen.length, 0, 'nothing reaches the app without the code');

  const ok = await e.login('pässwort 1', '/orders?id=1');
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, '/orders?id=1');
  const [set] = ok.headers['set-cookie'];
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/']) assert.ok(set.includes(flag));
  const cookie = set.split(';')[0];
  assert.equal((await e.get('/a', ME, { cookie: `x=1; ${cookie}; y=2` })).body, 'secret data');
  assert.deepEqual(e.seen.at(-1), { url: '/a', cookie: 'x=1; y=2' }, 'the app does not see the tunnel cookie');
  await e.get('/b', ME, { cookie });
  assert.equal(e.seen.at(-1).cookie, undefined);
  assert.equal(await e.ws(ME, { cookie }), 'secret socket');

  e.link.cut();
  while (!e.lines.some(l => l.includes('Reconnected'))) await sleep(10);
  assert.equal((await e.get('/', ME, { cookie })).status, 200, 'a reconnect does not log visitors out');
  assert.ok(!e.lines.join().includes('pässwort'));
});

test('guessing the code is limited', async t => {
  const e = await setup(t, { code: 'correct-code' });
  await e.start();
  for (let i = 0; i < 20; i++) assert.equal((await e.login(`guess-${i}`)).status, 401);
  assert.equal((await e.login('guess-21', '/', '9.9.9.9')).status, 429, 'changing address does not help');
  assert.equal((await e.login('correct-code')).status, 429);
});

test('both options together require both', async t => {
  const e = await setup(t, { allow: [], code: 'correct-code' });
  await e.start();
  assert.equal((await e.login('correct-code', '/', '9.9.9.9')).status, 403);
  assert.equal((await e.get('/', ME)).status, 401);
  const cookie = (await e.login('correct-code')).headers['set-cookie'][0].split(';')[0];
  assert.equal((await e.get('/', ME, { cookie })).status, 200);
  assert.equal((await e.get('/', '9.9.9.9', { cookie })).status, 403);
  assert.equal((await list(e.o.server, e.key))[0].access, 'ip+code');
});

test('a server that ignores the restrictions gets no tunnel', async t => {
  for (const options of [{ allow: [] }, { code: 'correct-code' }]) {
    const e = await setup(t, options);
    // An older server: the headers never arrive.
    const old = net.createServer(a => {
      const b = net.connect(e.port, '127.0.0.1');
      a.on('error', () => {}); b.on('error', () => {});
      a.once('data', d => { b.write(d.toString('latin1').replace(/hop-(private|code): .*\r\n/gi, ''), 'latin1'); a.pipe(b); });
      b.pipe(a);
    });
    const url = `http://127.0.0.1:${await listen(old)}`;
    t.after(() => old.close());
    await assert.rejects(run({ ...e.o, server: url }), /too old.*Nothing was shared/);
    assert.equal((await e.get('/', ME)).status, 404);
    assert.deepEqual(await list(url, e.key), []);
    assert.equal(e.seen.length, 0);
  }
});

test('the login page cannot redirect elsewhere or inject markup', async t => {
  for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', '/.//evil.com', '/%2e//evil.com', 'javascript:alert(1)', '', '/_hop/login', '/\t/evil.com']) {
    assert.equal(safeNext(bad), '/', bad);
  }
  assert.equal(safeNext('/a/b?c=//d'), '/a/b?c=//d');
  const e = await setup(t, { code: 'correct-code' });
  await e.start();
  assert.ok(!(await e.login('wrong-code', '/"><script>alert(1)</script>')).body.includes('<script'));
});

test('command line: lists are read flexibly and mistakes never open the tunnel', async () => {
  assert.deepEqual(parseAddresses(' 1.2.3.4,5.6.7.0/24  2001:db8::/32 '), ['1.2.3.4', '5.6.7.0/24', '2001:db8::/32']);
  for (const bad of ['1.2.3', '1.2.3.4/33', '1.2.3.4/0', '::/0', '1.2.3.4/', 'host', '1.2.3.4/8/8']) assert.throws(() => parseAddresses(bad), /not an IP/, bad);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));
  const keys = new Keys(path.join(dir, 'keys.json'));
  const server = createServer({ domain: 'example.com', keys }); // sees 127.0.0.1, so --private is refused if it got that far
  const url = `http://127.0.0.1:${await listen(server)}`;
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ server: url, key: keys.add('asha') }));
  const hop = (...args) => promisify(execFile)(process.execPath, ['bin/hop.js', 'start', ...args],
    { env: { ...process.env, HOP_CONFIG_DIR: dir }, timeout: 5000 }).then(() => assert.fail('started'), err => err.stderr);
  const reached = /tell visitors apart/;
  for (const ok of [['3000', 'app', '--private'], ['--private', '3000', 'app'], ['3000', 'app', '--private', '1.2.3.4 5.6.7.8'],
    ['3000', 'app', '--private', '1.2.3.4', '5.6.7.0/24'], ['3000', 'app', '--private=1.2.3.4']]) assert.match(await hop(...ok), reached, ok.join(' '));
  for (const [args, want] of [[['3000', 'app', '--private', '1.2.3'], /unexpected "1\.2\.3"/], [['3000', 'app', '--private', '1.2.3.4 oops'], /"oops"/],
    [['3000', 'app', '--private-code', ''], /6 to 128/], [['3000', 'app', '--private-code', 'short'], /6 to 128/], [['3000', 'app', '--private-code'], /argument/],
    [['3000', 'app', '--privat'], /Unknown option/]]) assert.match(await hop(...args), want, args.join(' '));
  server.shutdown();
});
