import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { list, stopTunnel } from '../src/client.js';
import { loadConfig, startTunnel } from '../src/index.js';
import { Keys } from '../src/keys.js';
import { portInUse, runScript } from '../src/runscript.js';
import { createServer } from '../src/server.js';
import { randomCode, subdomainOf, tunnelOptions } from '../src/settings.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));
const bin = name => fileURLToPath(new URL(`../bin/${name}.js`, import.meta.url));
const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };
const write = (dir, name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));

async function freePort() {
  const s = http.createServer();
  const port = await listen(s);
  s.close();
  return port;
}

async function setup(t) {
  const keys = new Keys(path.join(tmp(), 'keys.json'));
  const key = keys.add('asha');
  const server = createServer({ domain: 'example.com', keys });
  const url = `http://127.0.0.1:${await listen(server)}`;
  t.after(() => server.shutdown());
  const home = tmp();
  const env = { ...process.env, HOP_CONFIG_DIR: home };
  delete env.HOP_SERVER;
  delete env.HOP_CODE;
  const saved = () => JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  const hop = (args, options = {}) => new Promise(resolve => {
    const child = execFile(process.execPath, [bin('hop'), ...args], { env, timeout: 15_000, ...options },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
    child.stdin.end();
  });
  /** A project whose "dev" script serves its environment and arguments, through a child process of its own. */
  const project = async config => {
    const dir = tmp();
    const port = await freePort();
    write(dir, 'package.json', { scripts: { dev: 'node parent.js', quick: 'node -e "process.exit(7)"' } });
    write(dir, 'parent.js', 'require("child_process").spawn(process.execPath, ["app.js", ...process.argv.slice(2)], { stdio: "inherit" });');
    write(dir, 'app.js', `require('http').createServer((q, r) => r.end(JSON.stringify([process.env.HOP_URL, process.argv.slice(2)]))).listen(${port}, '127.0.0.1');`);
    write(dir, 'hop.config', { port, domain: 'app', ...config });
    return { dir, port };
  };
  return { keys, key, url, env, home, hop, saved, project };
}

const visit = (url, sub, headers = {}) => new Promise((resolve, reject) => {
  http.get(url, { agent: false, headers: { host: `${sub}.example.com`, ...headers } }, async res => {
    let body = ''; for await (const c of res.setEncoding('utf8')) body += c;
    resolve({ status: res.statusCode, body });
  }).on('error', reject);
});

async function until(f, what) {
  for (const end = Date.now() + 10_000; Date.now() < end; await sleep(25)) { const r = await f(); if (r) return r; }
  assert.fail(`timed out waiting for ${what}`);
}

test('hop.config: good, missing, byte order mark, and clear refusals', () => {
  const dir = tmp();
  assert.deepEqual(loadConfig(dir), {});
  write(dir, 'hop.config', '\uFEFF{ "port": 5173, "domain": "myapp", "access": "ip", "allow": ["1.2.3.4"] }');
  assert.deepEqual(loadConfig(dir), { port: 5173, domain: 'myapp', access: 'ip', allow: ['1.2.3.4'] });
  for (const [content, want] of [['{ port: 1 }', /cannot read/], ['[]', /must contain/], ['null', /must contain/], ['{"prot":1}', /unknown setting "prot"/],
    ['{"port":"3000"}', /"port" must be/], ['{"port":0}', /"port" must be/], ['{"access":"open"}', /must be one of/], ['{"allow":"1.2.3.4"}', /must be a list/],
    ['{"https":1}', /true or false/], ['{"server":"https://evil.example"}', /does not belong here/], ['{"key":"x"}', /does not belong/], ['{"code":"x"}', /HOP_CODE/],
    ['{"__proto__":{"port":1}}', /unknown setting/]]) {
    write(dir, 'hop.config', content);
    assert.throws(() => loadConfig(dir), want, content);
  }
});

test('settings are locked unless they say otherwise', () => {
  const base = { server: 'https://hop.example.com', key: 'k', port: 3000, domain: 'app' };
  const o = tunnelOptions(base);
  assert.match(o.code, /^[2-9A-HJ-NP-Z]{4}(-[2-9A-HJ-NP-Z]{4}){2}$/);
  assert.equal(o.allow, undefined);
  assert.notEqual(randomCode(), randomCode());
  assert.deepEqual(tunnelOptions({ ...base, access: 'ip', allow: ['1.2.3.4'] }).allow, ['1.2.3.4']);
  assert.equal(tunnelOptions({ ...base, access: 'ip' }).code, undefined);
  const both = tunnelOptions({ ...base, access: 'ip+code', code: 'my-own-code' });
  assert.deepEqual([both.allow, both.code, both.showCode], [[], 'my-own-code', false]);
  const open = tunnelOptions({ ...base, access: 'public' });
  assert.deepEqual([open.allow, open.code], [undefined, undefined]);
  // Settings that would be ignored are mistakes, not something to guess about.
  assert.throws(() => tunnelOptions({ ...base, allow: ['1.2.3.4'] }), /only works with/);
  assert.throws(() => tunnelOptions({ ...base, access: 'public', code: 'secret-code' }), /only works with/);
  assert.throws(() => tunnelOptions({ ...base, port: undefined }), /which port/);
  assert.throws(() => tunnelOptions({ ...base, domain: undefined }), /which name/);

  assert.equal(subdomainOf('MyApp', base.server), 'myapp');
  assert.equal(subdomainOf('myapp.example.com', base.server), 'myapp');
  for (const bad of ['myapp.other.com', 'a.b.example.com', '.example.com', 'my_app', 'example.com']) assert.throws(() => subdomainOf(bad, base.server), /not a/, bad);
});

test('API: open, use, close', async t => {
  const e = await setup(t);
  const app = http.createServer((q, r) => r.end('hello'));
  const port = await listen(app);
  t.after(() => { app.closeAllConnections(); app.close(); });
  const lines = [];
  const options = { server: e.url, key: e.key, port, domain: 'app' };
  const tunnel = await startTunnel({ ...options, log: l => lines.push(l) });
  assert.equal(tunnel.url, 'https://app.example.com');
  assert.ok(lines.some(l => l.includes(tunnel.code)));
  assert.equal((await visit(e.url, 'app')).status, 401);
  await assert.rejects(startTunnel(options), /already in use/);
  let closed = 0;
  tunnel.on('close', err => { assert.equal(err, undefined); closed++; });
  await tunnel.close();
  await tunnel.close();
  assert.equal(closed, 1);
  assert.equal((await visit(e.url, 'app')).status, 404);

  const open = await startTunnel({ ...options, access: 'public' });
  assert.equal(open.code, null);
  assert.equal((await visit(e.url, 'app')).body, 'hello');
  await stopTunnel(e.url, e.key, 'app');
  assert.match((await open.closed).message, /stopped by asha/);

  const ac = new AbortController();
  const third = await startTunnel({ ...options, signal: ac.signal });
  ac.abort();
  assert.equal(await third.closed, undefined);
  await assert.rejects(startTunnel({ ...options, signal: AbortSignal.abort() }), /stopped before/);
});

test('API: the saved key is never sent to another server', async t => {
  const e = await setup(t);
  write(e.home, 'config.json', { server: e.url, key: e.key });
  const old = { dir: process.env.HOP_CONFIG_DIR, server: process.env.HOP_SERVER };
  process.env.HOP_CONFIG_DIR = e.home;
  process.env.HOP_SERVER = 'http://127.0.0.1:1'; // as a project's .env could set
  t.after(() => {
    for (const [k, v] of [['HOP_CONFIG_DIR', old.dir], ['HOP_SERVER', old.server]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  await assert.rejects(startTunnel({ server: 'http://127.0.0.1:2', port: 1, domain: 'app' }), /needs "key"/);
  await assert.rejects(startTunnel({ key: 'x', port: 1, domain: 'app' }), /needs "server"/);
  await (await startTunnel({ port: 1, domain: 'app' })).close();
});

test('hop connect: nothing works before it, and a key stays with its server', async t => {
  const e = await setup(t);
  for (const args of [['ls'], ['auth'], ['start', '3000', 'app'], ['login', 'hop_x'], ['names']]) {
    const r = await e.hop(args);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /not connected to a server\. Run: hop connect/, args.join(' '));
  }
  assert.match((await e.hop(['connect', e.url, e.key])).stdout, /Logged in as asha/);
  assert.deepEqual(e.saved(), { server: e.url, key: e.key });
  assert.match((await e.hop(['connect', e.url])).stdout, /User     asha/, 'connecting again keeps the key');

  const site = http.createServer((q, r) => { assert.equal(q.headers.authorization, undefined); r.end('<html>'); });
  const wrong = `http://127.0.0.1:${await listen(site)}`;
  t.after(() => { site.closeAllConnections(); site.close(); });
  assert.match((await e.hop(['connect', wrong])).stderr, /no hop server/);
  assert.match((await e.hop(['connect', 'http://example.com'])).stderr, /https/);
  assert.equal(e.saved().key, e.key, 'a failed connect changes nothing');

  const other = await setup(t);
  await e.hop(['connect', other.url, other.key]);
  assert.deepEqual(e.saved(), { server: other.url, key: other.key }, 'the old key is not kept for a new server');
});

test('the first server start prints a working admin key, later ones do not', async t => {
  const dir = tmp();
  const boot = async () => {
    const child = spawn(process.execPath, [bin('hop-server')], { env: { ...process.env, HOP_DOMAIN: 'example.com', HOP_PORT: '0', HOP_HOST: '127.0.0.1', HOP_KEYS: path.join(dir, 'keys.json') } });
    t.after(() => child.kill());
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    await until(() => /on port \d+/.test(out), 'the server');
    await sleep(200);
    return { out, port: /on port (\d+)/.exec(out)[1], stop: async () => { const end = once(child, 'exit'); child.kill(); await end; } };
  };
  const first = await boot();
  const [, key] = /hop connect https:\/\/hop\.example\.com (hop_[\w-]{43})/.exec(first.out);
  const e = await setup(t);
  assert.match((await e.hop(['connect', `http://127.0.0.1:${first.port}`, key])).stdout, /Logged in as admin \(admin\)/);
  await first.stop();
  assert.ok(!fs.readFileSync(path.join(dir, 'keys.json'), 'utf8').includes(key));
  const again = await boot();
  assert.doesNotMatch(again.out, /hop_/);
  await again.stop();
});

test('hop run: starts both, passes the address and arguments, ends both', async t => {
  const e = await setup(t);
  const { dir, port } = await e.project({ access: 'public' });
  const stops = new EventEmitter();
  const done = runScript({ dir, script: 'dev', args: ['--x', 'a & b "c"'], stops, log: () => {},
    options: { ...loadConfig(dir), server: e.url, key: e.key } });
  const r = await until(async () => { const v = await visit(e.url, 'app'); return v.status === 200 && v; }, 'the app');
  assert.deepEqual(JSON.parse(r.body), ['https://app.example.com', ['--x', 'a & b "c"']]);
  await assert.rejects(runScript({ dir, script: 'dev', stops: new EventEmitter(), options: { ...loadConfig(dir), server: e.url, key: e.key } }), /already in use, so hop could share the wrong app/);
  stops.emit('SIGTERM');
  assert.equal(await done, 130);
  await until(async () => !await portInUse(port), 'the dev server to end');
  assert.deepEqual(await list(e.url, e.key), []);
});

test('hop run: stopping the tunnel elsewhere ends the script and its children', async t => {
  const e = await setup(t);
  const { dir, port } = await e.project();
  const done = runScript({ dir, script: 'dev', stops: new EventEmitter(), log: () => {}, options: { ...loadConfig(dir), server: e.url, key: e.key } });
  done.catch(() => {});
  await until(() => portInUse(port), 'the dev server');
  await stopTunnel(e.url, e.key, 'app');
  await assert.rejects(done, /stopped by asha/);
  await until(async () => !await portInUse(port), 'the dev server to end');
});

test('hop run on the command line', async t => {
  const e = await setup(t);
  write(e.home, 'config.json', { server: e.url, key: e.key });
  const { dir } = await e.project();
  const sub = path.join(dir, 'src');
  fs.mkdirSync(sub);
  const quick = await e.hop(['run', 'quick'], { cwd: sub });
  assert.equal(quick.code, 7, 'the exit code of the script');
  assert.match(quick.stdout, /https:\/\/app\.example\.com/);
  assert.match(quick.stdout, /Visitors must enter this code: [\w-]{14}/);
  assert.deepEqual(await list(e.url, e.key), [], 'the tunnel ends with the script');

  const own = await e.hop(['run', 'quick', '--domain', 'other'], { cwd: dir, env: { ...e.env, HOP_CODE: 'my-own-code' } });
  assert.match(own.stdout, /other\.example\.com/);
  assert.ok(!own.stdout.includes('my-own-code'));
  assert.doesNotMatch((await e.hop(['run', 'quick', '--access', 'public'], { cwd: dir, env: { ...e.env, HOP_CODE: 'my-own-code' } })).stdout, /code/);

  assert.match((await e.hop(['run', 'nope'], { cwd: dir })).stderr, /no script "nope"\. It has: dev, quick/);
  assert.match((await e.hop(['run', 'quick', '--port', 'x'], { cwd: dir })).stderr, /"port" must be/);
  assert.match((await e.hop(['run', 'quick', '--access', 'public', '--private'], { cwd: dir })).stderr, /not both/);
  write(dir, 'hop.config', { port: 1, domain: 'app', server: 'https://evil.example' });
  assert.match((await e.hop(['run', 'quick'], { cwd: dir })).stderr, /does not belong here/);
});
