import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { listNames, parseTarget, releaseName, run } from '../src/client.js';
import { Keys } from '../src/keys.js';
import { MAX_NAMES, Names } from '../src/names.js';
import { createServer } from '../src/server.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));

test('names: first come, kept across restarts, limited per person', () => {
  const file = path.join(tmp(), 'names.json');
  const names = new Names(file);
  names.claim('app', 'asha');
  names.claim('app', 'asha');
  assert.throws(() => names.claim('app', 'ravi'), /app belongs to asha.*hop release app/);
  const again = new Names(file);
  assert.throws(() => again.claim('app', 'ravi'), /belongs to asha/);
  assert.equal(again.marker('app'), names.marker('app'), 'a restart is not a new owner');

  const before = again.marker('app');
  assert.throws(() => again.release('app', { name: 'ravi' }), /belongs to asha/);
  again.release('app', { name: 'asha' });
  assert.throws(() => again.release('app', { name: 'asha' }), /nobody/);
  again.claim('app', 'ravi');
  assert.notEqual(again.marker('app'), before);
  again.release('app', { name: 'boss', admin: true });
  again.claim('app', 'asha');
  assert.equal(again.marker('app'), before, 'the same person coming back is not a new owner');
  again.claim('other', 'asha');
  assert.notEqual(again.marker('other'), before, 'markers do not link two names of one person');

  for (let i = 2; i < MAX_NAMES; i++) again.claim(`n${i}`, 'asha');
  assert.throws(() => again.claim('one-more', 'asha'), /20 names/);
  again.claim('app', 'asha');
  assert.equal(again.list({ name: 'asha' }).length, MAX_NAMES);
  assert.equal(again.list({ name: 'ravi' }).length, 0);
  again.claim('ravis', 'ravi');
  assert.equal(again.list({ name: 'boss', admin: true }).length, MAX_NAMES + 1);
});

test('names: odd names are safe and a damaged file is not silently replaced', () => {
  const file = path.join(tmp(), 'names.json');
  const names = new Names(file);
  names.claim('constructor', 'toString');
  assert.throws(() => names.claim('constructor', 'x'), /belongs to toString/);
  fs.writeFileSync(file, '{oops');
  assert.throws(() => new Names(file));
});

test('a stopped tunnel keeps its name for its owner until it is released', async t => {
  const dir = tmp();
  const keys = new Keys(path.join(dir, 'keys.json'));
  const [asha, ravi, boss] = [keys.add('asha'), keys.add('ravi'), keys.add('boss', { admin: true })];
  const server = createServer({ domain: 'example.com', keys, names: new Names(path.join(dir, 'names.json')) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => server.shutdown());
  const start = async key => {
    const ac = new AbortController();
    const lines = [];
    const done = run({ server: url, key, target: parseTarget('1'), subdomain: 'app', signal: ac.signal, log: l => lines.push(l) });
    let over = false;
    done.catch(() => { over = true; });
    await Promise.race([done, (async () => { while (!lines.length && !over) await sleep(5); })()]);
    return async () => { ac.abort(); await done; };
  };
  const stop = await start(asha);
  await assert.rejects(releaseName(url, asha, 'app'), /stop it first/);
  await stop();
  await assert.rejects(start(ravi), /belongs to asha/);
  await assert.rejects(releaseName(url, ravi, 'app'), /belongs to asha/);
  await assert.rejects(releaseName(url, asha, 'nothing'), /nobody/);
  assert.deepEqual((await listNames(url, ravi)).map(n => n.name), []);
  assert.deepEqual((await listNames(url, boss)).map(n => [n.name, n.owner]), [['app', 'asha']]);
  await releaseName(url, asha, 'app');
  await (await start(ravi))();
});

test('hop release on an old server says to update it', async t => {
  const old = http.createServer((req, res) => res.writeHead(404).end('{}'));
  old.listen(0, '127.0.0.1');
  await once(old, 'listening');
  t.after(() => old.close());
  await assert.rejects(releaseName(`http://127.0.0.1:${old.address().port}`, 'k', 'app'), /too old/);
});
