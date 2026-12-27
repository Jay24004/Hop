import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { WebSocket, WebSocketServer } from 'ws';
import { parseTarget, releaseName, run } from '../src/client.js';
import { Keys } from '../src/keys.js';
import { Names } from '../src/names.js';
import { createServer } from '../src/server.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };
const PAGE = { accept: 'text/html,*/*', 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate' };

async function setup(t) {
  const seen = [];
  const app = http.createServer((q, r) => {
    seen.push({ method: q.method, url: q.url, cookie: q.headers.cookie });
    r.setHeader('set-cookie', ['app=1', '__Host-hop-seen=fake.9999999999; Secure; Path=/', '__Host-hop=fake; Secure; Path=/']);
    r.end('the app');
  });
  const wss = new WebSocketServer({ server: app });
  wss.on('connection', w => w.send('socket'));
  const target = parseTarget(`${await listen(app)}`);
  const keys = new Keys(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'keys.json'));
  const [asha, ravi] = [keys.add('asha'), keys.add('ravi')];
  const server = createServer({ domain: 'example.com', keys, names: new Names() });
  const port = await listen(server);
  const url = `http://127.0.0.1:${port}`;
  t.after(() => { wss.clients.forEach(c => c.terminate()); app.closeAllConnections(); app.close(); server.shutdown(); });
  const start = async (key, options) => {
    const ac = new AbortController();
    const lines = [];
    const done = run({ server: url, key, target, subdomain: 'app', signal: ac.signal, log: l => lines.push(l), ...options });
    done.catch(() => {});
    t.after(async () => { ac.abort(); await done.catch(() => {}); });
    await Promise.race([done, (async () => { while (!lines.length) await sleep(5); })()]);
    return async () => { ac.abort(); await done; };
  };
  const jar = new Map();
  const send = (method, p, headers = PAGE, body) => new Promise((resolve, reject) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    http.request({ port, host: '127.0.0.1', path: p, method, agent: false,
      headers: { host: 'app.example.com', ...(cookie && { cookie }), ...headers } }, async res => {
      const c = []; for await (const x of res) c.push(x);
      for (const s of res.headers['set-cookie'] ?? []) {
        const [, k, v] = /^([^=]+)=([^;]*)/.exec(s);
        if (/max-age=0/i.test(s)) jar.delete(k); else jar.set(k, v);
      }
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() });
    }).on('error', reject).end(body);
  });
  const go = (page, headers = {}) => {
    const field = n => new RegExp(`name="${n}" value="([^"]*)"`).exec(page.body)[1];
    return send('POST', '/_hop/continue', { ...PAGE, 'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://app.example.com', 'sec-fetch-site': 'same-origin', ...headers },
    new URLSearchParams({ next: field('next'), owner: field('owner') }).toString());
  };
  const ws = () => new Promise(resolve => {
    const w = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { host: 'app.example.com', cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    w.on('message', m => { resolve(`${m}`); w.terminate(); });
    w.on('error', e => resolve(e.message));
  });
  return { seen, start, send, go, ws, jar, asha, ravi, url };
}

test('a public tunnel warns once when a page is opened, and only then', async t => {
  const e = await setup(t);
  await e.start(e.asha);
  const warned = await e.send('GET', '/orders?id=1');
  assert.equal(warned.status, 403);
  assert.match(warned.body, /development tunnel/);
  assert.match(warned.body, /passwords/);
  assert.equal(warned.headers['cache-control'], 'no-store');
  assert.equal(warned.headers['x-frame-options'], 'DENY');
  assert.equal(e.seen.length, 0);

  // Webhooks, API calls, images, frames, form posts and WebSockets are not page visits.
  for (const [method, headers] of [['POST', { accept: '*/*' }], ['GET', { accept: 'application/json' }], ['GET', {}], ['POST', PAGE],
    ['GET', { accept: 'text/html', 'sec-fetch-dest': 'iframe' }], ['GET', { accept: '*/*', 'sec-fetch-dest': 'empty' }]]) {
    e.jar.clear();
    assert.equal((await e.send(method, '/hook', headers)).body, 'the app', JSON.stringify([method, headers]));
  }
  e.jar.clear();
  assert.equal(await e.ws(), 'socket');

  const ok = await e.go(warned);
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.location, '/orders?id=1');
  for (const flag of ['Secure', 'HttpOnly', 'Path=/']) assert.ok(ok.headers['set-cookie'][0].includes(flag));
  assert.equal(ok.headers['clear-site-data'], undefined);
  assert.equal((await e.send('GET', '/')).body, 'the app');

  const [marker, time] = e.jar.get('__Host-hop-seen').split('.');
  e.jar.set('__Host-hop-seen', `${marker}.${time - 8 * 86400}`);
  assert.match((await e.send('GET', '/')).body, /development tunnel/, 'asked again after a week');
  e.jar.set('__Host-hop-seen', `${marker}.99999999999`);
  assert.match((await e.send('GET', '/')).body, /development tunnel/, 'a date in the future does not count');
});

test('another site cannot skip the warning for a visitor', async t => {
  const e = await setup(t);
  await e.start(e.asha);
  const page = await e.send('GET', '/');
  for (const h of [{ origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'https://b.example.com', 'sec-fetch-site': 'same-site' },
    { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await e.go(page, h)).headers['set-cookie'], undefined, JSON.stringify(h));
  }
  assert.match((await e.send('GET', '/')).body, /development tunnel/);
});

test('the app neither sees nor sets the cookies of hop', async t => {
  const e = await setup(t);
  await e.start(e.asha);
  await e.go(await e.send('GET', '/'));
  const res = await e.send('GET', '/');
  assert.deepEqual(res.headers['set-cookie'], ['app=1']);
  await e.send('GET', '/again');
  assert.equal(e.seen.at(-1).cookie, 'app=1');
});

test('a new owner is announced, and gets nothing from the browser before that', async t => {
  const e = await setup(t);
  const stop = await e.start(e.asha);
  await e.go(await e.send('GET', '/'));
  await e.send('GET', '/');
  e.jar.set('session', 'old-login');
  await stop();
  await releaseName(e.url, e.asha, 'app');
  await e.start(e.ravi);

  const before = e.seen.length;
  const notice = await e.send('GET', '/account');
  assert.equal(notice.status, 409);
  assert.match(notice.body, /new owner/);
  assert.match(notice.body, /development tunnel/, 'one page covers both');
  assert.ok(!/asha|ravi/.test(notice.body));
  assert.equal((await e.send('POST', '/api', { accept: 'application/json' }, 'x')).status, 409);
  assert.match(await e.ws(), /409/);
  assert.equal(e.seen.length, before, 'nothing reached the new owner');

  const ok = await e.go(notice);
  assert.equal(ok.headers['clear-site-data'], '"cache", "storage"');
  assert.ok(!e.jar.has('session') && !e.jar.has('app'));
  assert.equal((await e.send('GET', '/account')).body, 'the app');
  assert.equal(e.seen.at(-1).cookie, undefined);
});

test('visitors of a locked tunnel are also told about a new owner', async t => {
  const e = await setup(t);
  const stop = await e.start(e.asha, { code: 'correct-code' });
  const asked = await e.send('GET', '/');
  assert.equal(asked.status, 401);
  await e.send('POST', '/_hop/login', { ...PAGE, 'content-type': 'application/x-www-form-urlencoded' }, 'code=correct-code&next=/');
  assert.equal((await e.send('GET', '/')).body, 'the app', 'no warning when locked');
  await stop();
  // The same person returning is not news, but now the tunnel is public.
  const again = await e.start(e.asha);
  assert.match((await e.send('GET', '/')).body, /development tunnel/);
  await again();
  await releaseName(e.url, e.asha, 'app');
  await e.start(e.ravi, { code: 'other-code' });
  const notice = await e.send('GET', '/');
  assert.match(notice.body, /new owner/);
  assert.doesNotMatch(notice.body, /development tunnel/);
  await e.go(notice);
  assert.equal((await e.send('GET', '/')).status, 401);
});

test('a stale Continue does not accept an owner the visitor was not shown', async t => {
  const e = await setup(t);
  const stop = await e.start(e.asha);
  const page = await e.send('GET', '/');
  await stop();
  await releaseName(e.url, e.asha, 'app');
  await e.start(e.ravi);
  assert.equal((await e.go(page)).headers['set-cookie'], undefined);
});
