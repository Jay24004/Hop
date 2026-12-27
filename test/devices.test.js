import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { accessState, answerRequest, listDevices, listRequests, parseTarget, Rejected, removeDevice, requestAccess, run, setApproval, whoami } from '../src/client.js';
import { Keys } from '../src/keys.js';
import { Names } from '../src/names.js';
import { Requests } from '../src/requests.js';
import { newSeed, startingSecret, validSeed } from '../src/secure.js';
import { createServer } from '../src/server.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));
const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };
const on = device => { process.env.HOP_DEVICE = device; };

async function setup(t) {
  on('boss-pc');
  const dir = tmp();
  const keys = new Keys(path.join(dir, 'keys.json'));
  const boss = keys.bootstrap();
  const logs = [];
  const server = createServer({ domain: 'example.com', keys, names: new Names(path.join(dir, 'names.json')),
    requests: new Requests({ file: path.join(dir, 'approval.json') }), revokeCheck: 50, log: l => logs.push(l) });
  const port = await listen(server);
  t.after(() => server.shutdown());
  const url = `http://127.0.0.1:${port}`;
  await whoami(url, boss);
  return { dir, keys, boss, url, port, logs, server };
}

test('a key works only on the first device that uses it', async t => {
  const e = await setup(t);
  on('thief');
  await assert.rejects(whoami(e.url, e.boss), /belongs to another device/);
  await assert.rejects(run({ server: e.url, key: e.boss, target: parseTarget('1'), subdomain: 'app', log: () => {} }), /belongs to another device/);
  on('boss-pc');
  assert.equal((await whoami(e.url, e.boss)).admin, true);
  assert.equal(e.keys.bootstrap(), null, 'only one first key');
  // Keys from before this change have no device yet; they get the first one that shows up.
  const old = e.keys.add('ravi');
  on('ravi-pc');
  await whoami(e.url, old);
  on('other');
  await assert.rejects(whoami(e.url, old), Rejected);
  const bare = await fetch(`${e.url}/_hop/me`, { headers: { authorization: `Bearer ${old}` } });
  assert.equal(bare.status, 426, 'old clients are told to update');
});

test('a new device waits for an admin', async t => {
  const e = await setup(t);
  on('ravi-pc');
  const ask = await requestAccess(e.url, 'ravi');
  assert.equal(ask.state, 'pending');
  assert.match(ask.code, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.equal(await accessState(e.url, ask.key), 'pending');
  await assert.rejects(whoami(e.url, ask.key), Rejected, 'no access while waiting');
  assert.ok(!JSON.stringify(e.logs).includes(ask.key));

  on('boss-pc');
  const [row] = await listRequests(e.url, e.boss);
  assert.deepEqual([row.code, row.name, row.known], [ask.code, 'ravi', false]);
  assert.ok(!/hash/.test(JSON.stringify(row)));
  await answerRequest(e.url, e.boss, ask.code.toLowerCase(), 'approve', { expire: '30d' });
  assert.deepEqual(await listRequests(e.url, e.boss), []);
  await assert.rejects(answerRequest(e.url, e.boss, ask.code, 'approve'), /no device is waiting/);

  on('ravi-pc');
  assert.equal(await accessState(e.url, ask.key), 'approved');
  const me = await whoami(e.url, ask.key);
  assert.deepEqual([me.name, me.admin, !!me.expires], ['ravi', false, true]);
  for (const f of [listRequests(e.url, ask.key), setApproval(e.url, ask.key, true), answerRequest(e.url, ask.key, 'X', 'approve')]) await assert.rejects(f, /only admins/);
  on('other');
  await assert.rejects(whoami(e.url, ask.key), /another device/);
});

test('denied and expired requests stay out', async t => {
  const e = await setup(t);
  const ask = await requestAccess(e.url, 'eve');
  await answerRequest(e.url, e.boss, ask.code, 'deny');
  assert.equal(await accessState(e.url, ask.key), 'denied');
  await assert.rejects(answerRequest(e.url, e.boss, ask.code, 'approve'), /no device/);
  assert.equal(await accessState(e.url, 'hop_unknown'), 'expired');

  const r = new Requests({ ttl: 20 });
  const h = c => c.repeat(64);
  const code = r.add({ name: 'x', label: 'pc', hash: h('a'), device: h('b') }, '1.1.1.1');
  await sleep(40);
  assert.throws(() => r.get(code), /no device/);
  for (const bad of [{ name: 'a b' }, { name: '\u001b[31m' }, { label: 'x\ny' }, { hash: 'zz' }, { device: undefined }]) {
    assert.throws(() => r.add({ name: 'x', label: 'pc', hash: h('a'), device: h('b'), ...bad }, '1.1.1.1'), JSON.stringify(bad));
  }
  const many = new Requests({ perAddress: 2, total: 3 });
  const add = (n, ip) => many.add({ name: 'x', label: 'pc', hash: h(n), device: h('b') }, ip);
  add('1', 'A'); add('2', 'A');
  assert.throws(() => add('3', 'A'), /too many/);
  add('3', 'B');
  assert.throws(() => add('4', 'C'), /too many/);
});

test('pretending to be someone who already has access needs a deliberate approval', async t => {
  const e = await setup(t);
  on('second-pc');
  const ask = await requestAccess(e.url, 'admin');
  on('boss-pc');
  assert.equal((await listRequests(e.url, e.boss))[0].known, true);
  await assert.rejects(answerRequest(e.url, e.boss, ask.code, 'approve'), /already in use here/);
  await answerRequest(e.url, e.boss, ask.code, 'approve', { name: 'admin' });
  on('second-pc');
  assert.equal((await whoami(e.url, ask.key)).admin, false, 'admin rights are given separately');
});

test('automatic approval lets in new people only, never as admin, and is remembered', async t => {
  const e = await setup(t);
  await setApproval(e.url, e.boss, true);
  assert.equal(new Requests({ file: path.join(e.dir, 'approval.json') }).auto, true);
  on('ravi-pc');
  const ravi = await requestAccess(e.url, 'ravi');
  assert.equal(ravi.state, 'approved');
  assert.equal((await whoami(e.url, ravi.key)).admin, false);
  on('eve-pc');
  for (const name of ['admin', 'ravi']) assert.equal((await requestAccess(e.url, name)).state, 'pending', name);
  on('boss-pc');
  await setApproval(e.url, e.boss, false);
  on('new-pc');
  assert.equal((await requestAccess(e.url, 'meera')).state, 'pending');
});

test('removing a device cuts it off at once, others of the same person stay', async t => {
  const e = await setup(t);
  const devices = {};
  for (const pc of ['one', 'two']) {
    on(pc);
    devices[pc] = await requestAccess(e.url, 'ravi');
    on('boss-pc');
    await answerRequest(e.url, e.boss, devices[pc].code, 'approve', { name: 'ravi' });
  }
  on('one');
  const lines = [];
  const done = run({ server: e.url, key: devices.one.key, target: parseTarget('1'), subdomain: 'app', minBackoff: 20, log: l => lines.push(l) });
  done.catch(() => {});
  while (!lines.length) await sleep(5);
  on('two');
  const rows = await listDevices(e.url, devices.two.key);
  assert.equal(rows.length, 2, 'only your own devices');
  assert.ok(!/hash|"device"/.test(JSON.stringify(rows)));
  const mine = rows.find(r => r.current).id;
  await assert.rejects(removeDevice(e.url, devices.two.key, mine), /device you are using/);
  on('boss-pc');
  const admin = (await listDevices(e.url, e.boss)).find(r => r.current).id;
  on('two');
  await assert.rejects(removeDevice(e.url, devices.two.key, admin), /no device/);
  await removeDevice(e.url, devices.two.key, rows.find(r => !r.current).id);
  on('one');
  await assert.rejects(Promise.race([done, sleep(5000)]), Rejected);
  on('two');
  assert.equal((await whoami(e.url, devices.two.key)).name, 'ravi');
});

test('command line: connect waits, an admin approves, and the device id is kept', async t => {
  const e = await setup(t);
  const hop = (home, args) => {
    const env = { ...process.env, HOP_CONFIG_DIR: home };
    for (const k of ['HOP_DEVICE', 'HOP_SERVER']) delete env[k];
    let child;
    const done = new Promise(resolve => {
      child = execFile(process.execPath, [fileURLToPath(new URL('../bin/hop.js', import.meta.url)), ...args], { env, timeout: 15_000 },
        (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    });
    return Object.assign(done, { child });
  };
  const key = e.keys.add('asha', { admin: true });
  const [boss, ravi] = [tmp(), tmp()];
  assert.match((await hop(boss, ['connect', e.url, key])).stdout, /Logged in as asha \(admin\)/);
  assert.match((await hop(ravi, ['connect', e.url, key])).stderr, /another device/);
  const waiting = hop(ravi, ['connect', e.url, '--name', 'ravi']);
  let out = '';
  waiting.child.stdout.on('data', d => { out += d; });
  while (!/Code: (\S+)/.test(out)) await sleep(20);
  const [, code] = /Code: (\S+)/.exec(out);
  assert.match((await hop(boss, ['requests'])).stdout, new RegExp(`${code} +ravi .* new`));
  assert.match((await hop(boss, ['approve', code])).stdout, /Approved ravi on/);
  assert.match((await waiting).stdout, /Logged in as ravi/);
  assert.match((await hop(ravi, ['auth'])).stdout, /User     ravi/);
  assert.match((await hop(boss, ['devices'])).stdout, /asha .*admin .*\(this one\)/);
  assert.match((await hop(boss, ['approve', 'auto'])).stdout, /Anyone who knows/);
  assert.match((await hop(boss, ['requests'])).stdout, /approved automatically/);
});

test('tunnel traffic is unreadable between hop and the server, with new keys every time', async t => {
  const e = await setup(t);
  const app = http.createServer((q, r) => { q.resume(); r.end('SECRET-ANSWER'.repeat(50)); });
  const target = parseTarget(`${await listen(app)}`);
  const seen = [];
  const relay = net.createServer(a => {
    const b = net.connect(e.port, '127.0.0.1');
    a.on('error', () => {}); b.on('error', () => {});
    a.on('data', d => { seen.push(d); b.write(d); });
    b.on('data', d => { seen.push(d); a.write(d); });
    a.on('close', () => b.destroy()); b.on('close', () => a.destroy());
  });
  const server = `http://127.0.0.1:${await listen(relay)}`;
  const ac = new AbortController();
  const lines = [];
  const done = run({ server, key: e.boss, target, subdomain: 'app', signal: ac.signal, log: l => lines.push(l) });
  t.after(async () => { ac.abort(); await done.catch(() => {}); app.closeAllConnections(); app.close(); relay.close(); });
  while (!lines.length) await sleep(5);
  const body = await new Promise((resolve, reject) => {
    http.request({ port: e.port, host: '127.0.0.1', method: 'POST', path: '/x', agent: false, headers: { host: 'app.example.com' } }, async res => {
      let s = ''; for await (const c of res) s += c; resolve(s);
    }).on('error', reject).end('SECRET-QUESTION'.repeat(50));
  });
  assert.match(body, /SECRET-ANSWER/);
  const wire = Buffer.concat(seen).toString('latin1');
  assert.ok(wire.length > 1500);
  // Server to client is not masked by WebSocket, so plain traffic would show up here.
  for (const s of ['SECRET-QUESTION', 'SECRET-ANSWER', 'PRI * HTTP/2']) assert.ok(!wire.includes(s), s);

  const [a, b] = [newSeed(), newSeed()];
  assert.ok(validSeed(a) && a !== b && !validSeed('x') && !validSeed(undefined));
  const secrets = [['k', a, b, 's', 'app'], ['k', b, a, 's', 'app'], ['j', a, b, 's', 'app'], ['k', a, b, 't', 'app'], ['k', a, b, 's', 'other']].map(x => startingSecret(...x).toString('hex'));
  assert.equal(new Set(secrets).size, 5);
});
