import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Keys, parseExpire } from '../src/keys.js';
import { readReserved } from '../src/reserved.js';
import { Registry } from '../src/registry.js';
import { parseTarget, checkServer } from '../src/client.js';
import { validSubdomain } from '../src/common.js';

const conn = () => ({ closed: false, close() { this.closed = true; } });
const asha = { name: 'asha', hash: 'h1' };
const ravi = { name: 'ravi', hash: 'h2' };

test('a live name is refused to any other session', () => {
  const r = new Registry();
  const first = conn();
  r.claim('app', asha, 's1', first);
  assert.match(r.conflict('app', ravi, 's2'), /app is already in use by asha \(up \d+s\)/);
  assert.match(r.conflict('app', asha, 's2'), /already in use/);
  assert.match(r.conflict('app', ravi, 's1'), /already in use/, 'a session ID alone must not steal a name');
  assert.throws(() => r.claim('app', ravi, 's2', conn()), /already in use/);
  assert.equal(first.closed, false);
  assert.equal(r.conflict('other', asha, 's1'), null);
});

test('the same session takes its name back, and the stale connection cannot release it', async () => {
  const r = new Registry({ hold: 20 });
  const old = conn(), fresh = conn();
  r.claim('app', asha, 's1', old);
  r.claim('app', asha, 's1', fresh);
  assert.equal(old.closed, true);
  r.release('app', old);
  await sleep(50);
  assert.equal(r.list()[0].state, 'live');
  assert.equal(r.get('app').conn, fresh);
});

test('a dropped name is held, then freed', async () => {
  const r = new Registry({ hold: 60 });
  const c = conn();
  r.claim('app', asha, 's1', c);
  r.release('app', c);
  assert.equal(r.list()[0].state, 'reconnecting');
  assert.match(r.conflict('app', ravi, 's2'), /already in use/);
  await sleep(120);
  assert.equal(r.conflict('app', ravi, 's2'), null);
});

test('only the owning session can close a tunnel', () => {
  const r = new Registry();
  const c = conn();
  r.claim('app', asha, 's1', c);
  assert.equal(r.close('app', ravi, 's1'), false);
  assert.equal(r.close('app', asha, 's2'), false);
  assert.equal(r.close('app', asha, 's1'), true);
  assert.equal(c.closed, true);
  assert.deepEqual(r.list(), []);
});

test('keys: add, look up, revoke, never stored in plain text', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'sub', 'keys.json');
  const k = new Keys(file);
  assert.equal(k.lookup('anything'), null);
  const key = k.add('asha');
  assert.throws(() => k.add('asha'), /already/);
  assert.throws(() => k.add('bad\nname'), /name/);
  assert.ok(!fs.readFileSync(file, 'utf8').includes(key));
  assert.equal(k.lookup(key).name, 'asha');
  k.revoke('asha');
  assert.equal(k.lookup(key), null);
  assert.throws(() => k.revoke('asha'), /no key/);
});

test('subdomain, target and server validation', () => {
  for (const s of ['app', 'a-1', 'a', 'a'.repeat(63)]) assert.ok(validSubdomain(s), s);
  for (const s of ['', '-a', 'a-', 'A', 'a.b', 'a_b', 'a\n', 'a'.repeat(64)]) assert.ok(!validSubdomain(s), s);
  assert.equal(parseTarget('3000').origin, 'http://localhost:3000');
  assert.equal(parseTarget('https://localhost:3443').origin, 'https://localhost:3443');
  for (const t of ['0', '70000', 'abc', 'ftp://x', 'http://localhost:1/path']) assert.throws(() => parseTarget(t), undefined, t);
  assert.equal(checkServer('https://hop.example.com/'), 'https://hop.example.com');
  assert.equal(checkServer('http://127.0.0.1:80'), 'http://127.0.0.1');
  assert.throws(() => checkServer('http://hop.example.com'), /https/, 'keys must not travel in plain text');
});

test('expiry: durations, dates, and refusal of anything else', () => {
  const now = Date.parse('2026-12-13T10:00:00Z');
  assert.equal(parseExpire('12h', now), '2026-12-13T22:00:00.000Z');
  assert.equal(parseExpire('30d', now), '2027-01-12T10:00:00.000Z');
  assert.equal(parseExpire('2w', now), '2026-12-27T10:00:00.000Z');
  assert.equal(parseExpire('2027-01-31', now), '2027-01-31T23:59:59.999Z', 'valid through the end of that day');
  for (const s of ['', '0d', '30', '-1d', 'never', '2026-12-01', '2027-02-31', '99999999999999d', 5, {}]) {
    assert.throws(() => parseExpire(s, now), /expire/, String(s));
  }
});

test('keys: an expired key stops working but is still listed', () => {
  const k = new Keys(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'keys.json'));
  const key = k.add('asha', { admin: true, expire: '1h' });
  assert.equal(k.lookup(key).admin, true);
  assert.equal(k.lookup(k.add('ravi')).admin, false);
  const later = Date.now() + 3_600_001;
  assert.equal(k.lookup(key, later), null);
  assert.deepEqual([...k.validHashes(later)].length, 1);
  assert.ok(k.describe().every(x => !('hash' in x)));
  assert.equal(k.describe()[0].name, 'asha');
});

test('reserved names file: blank, comments, full host names, mistakes', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'HOP_RESERVED');
  assert.deepEqual(readReserved(f, 'example.com'), [], 'missing file');
  fs.writeFileSync(f, '');
  assert.deepEqual(readReserved(f, 'example.com'), []);
  fs.writeFileSync(f, '# used in NPM\r\nGit\r\n\r\nvault.example.com  # vaultwarden\n');
  assert.deepEqual(readReserved(f, 'example.com'), ['git', 'vault']);
  fs.writeFileSync(f, 'bad_name');
  assert.throws(() => readReserved(f, 'example.com'), /bad_name/);
});

test('a tunnel is stopped by its owner or an admin, and its session stays out', () => {
  const r = new Registry();
  const c = conn();
  r.claim('app', asha, 's1', c);
  assert.deepEqual(r.stop('app', ravi), [403, 'app belongs to asha; only they or an admin can stop it']);
  assert.equal(c.closed, false);
  assert.equal(r.stop('app', { ...ravi, admin: true }), null);
  assert.equal(c.closed, true);
  assert.deepEqual(r.list(), []);
  assert.equal(r.conflict('app', asha, 's1'), 'app was stopped by ravi');
  assert.equal(r.conflict('app', asha, 's2'), null, 'a new start may use the name');
  assert.deepEqual(r.stop('app', asha), [404, 'no live tunnel called app']);
});
