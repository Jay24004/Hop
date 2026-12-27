import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from '../src/server.js';
import { Keys } from '../src/keys.js';
import { parseTarget, run } from '../src/client.js';

process.env.HOP_DEVICE = 'tests'; // keep the real device id of this computer out of it

const js = Buffer.from(Array.from({ length: 60_000 }, (_, i) => `const naïve${i} = "${crypto.createHash('md5').update(`${i}`).digest('hex')} ✓";\n`).join(''));
const JS = { 'content-type': 'text/javascript', 'content-length': js.length };
const unpack = { br: zlib.brotliDecompressSync, gzip: zlib.gunzipSync };
const listen = async s => { s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s.address().port; };

async function tunnel(t, handler, more) {
  const app = http.createServer(handler);
  const appPort = await listen(app);
  const keys = new Keys(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hop-')), 'keys.json'));
  const key = keys.add('asha');
  const server = createServer({ domain: 'example.com', keys });
  const port = await listen(server);
  const ac = new AbortController();
  const up = Promise.withResolvers();
  const done = run({ server: `http://127.0.0.1:${port}`, key, target: parseTarget(`${appPort}`), subdomain: 'app', signal: ac.signal,
    log: l => l.includes('→') && up.resolve(), ...more });
  await up.promise;
  t.after(async () => { ac.abort(); await done; server.shutdown(); app.closeAllConnections(); app.close(); });
  return (url, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    http.request({ port, host: '127.0.0.1', path: url, method, agent: false, headers: { host: 'app.example.com', ...headers } }, resolve)
      .on('error', reject).end();
  });
}
const read = async res => { const c = []; for await (const x of res) c.push(x); return Buffer.concat(c); };

test('compressed text decodes to exactly the original bytes', async t => {
  const get = await tunnel(t, (q, r) => r.writeHead(200, { ...JS, etag: 'W/"v1"', vary: 'Origin', 'accept-ranges': 'bytes' }).end(js));
  for (const [accept, want] of [['gzip, deflate, br, zstd', 'br'], ['gzip', 'gzip'], ['br;q=0, gzip;q=0.5', 'gzip']]) {
    const res = await get('/', { 'accept-encoding': accept });
    const body = await read(res);
    assert.equal(res.headers['content-encoding'], want);
    assert.ok(body.length < js.length * 0.7, `${want}: ${body.length} of ${js.length}`);
    assert.ok(unpack[want](body).equals(js));
    assert.equal(res.headers.etag, 'W/"v1"', 'caching still works');
    assert.equal(res.headers.vary, 'Origin, Accept-Encoding');
    assert.equal(res.headers['content-length'], undefined);
    assert.equal(res.headers['accept-ranges'], undefined, 'cannot be resumed in another encoding');
  }
  const many = await Promise.all(Array.from({ length: 30 }, () => get('/', { 'accept-encoding': 'br' }).then(read)));
  assert.ok(many.every(b => unpack.br(b).equals(js)));
});

test('everything risky passes through byte for byte, headers included', async t => {
  const cases = {
    png: { ...JS, 'content-type': 'image/png' },
    packed: { ...JS, 'content-encoding': 'gzip' },
    strong: { ...JS, etag: '"v1"' },
    digest: { ...JS, 'repr-digest': 'sha-256=:x:' },
    notransform: { ...JS, 'cache-control': 'no-transform' },
    sse: { 'content-type': 'text/event-stream', 'content-length': js.length },
    untyped: { 'content-length': js.length },
  };
  const get = await tunnel(t, (q, r) => {
    const name = q.url.slice(1);
    if (name === 'part') return r.writeHead(206, { ...JS, 'content-range': `bytes 0-${js.length - 1}/${js.length}` }).end(js);
    if (name === 'small') return r.writeHead(200, { 'content-type': 'text/plain', 'content-length': 2 }).end('ok');
    if (name === 'same') return r.writeHead(304, { etag: 'W/"v1"' }).end();
    r.writeHead(200, cases[name] ?? JS).end(q.method === 'HEAD' ? undefined : js);
  });
  const all = { 'accept-encoding': 'gzip, br' };
  for (const name of [...Object.keys(cases), 'part']) {
    const res = await get(`/${name}`, all);
    assert.ok((await read(res)).equals(js), name);
    assert.equal(res.headers['content-length'], `${js.length}`, name);
    assert.equal(res.headers['content-encoding'], cases[name]?.['content-encoding'], name);
  }
  for (const [url, headers, method] of [['/x', {}], ['/x', { 'accept-encoding': 'identity' }], ['/x', { ...all, range: 'bytes=0-' }], ['/x', all, 'HEAD']]) {
    const res = await get(url, headers, method);
    await read(res);
    assert.equal(res.headers['content-encoding'], undefined);
    assert.equal(res.headers['content-length'], `${js.length}`);
  }
  assert.equal((await read(await get('/small', all))).toString(), 'ok');
  assert.equal((await get('/same', all)).statusCode, 304);
});

test('a live stream arrives piece by piece, not held back by compression', async t => {
  for (const encoding of ['br', 'gzip']) {
    let local;
    const get = await tunnel(t, (q, r) => { local = r.writeHead(200, { 'content-type': 'text/html' }); r.write('first'); });
    const res = await get('/', { 'accept-encoding': encoding });
    assert.equal(res.headers['content-encoding'], encoding);
    const out = res.pipe(encoding === 'br' ? zlib.createBrotliDecompress() : zlib.createGunzip());
    assert.equal(`${await Promise.race([once(out, 'data'), sleep(3000)])}`, 'first');
    local.write('second');
    assert.equal(`${await Promise.race([once(out, 'data'), sleep(3000)])}`, 'second');
    local.end();
    await once(out, 'end');
  }
});

test('a cut-off response stays visibly cut off when compressed', async t => {
  const get = await tunnel(t, (q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.write(js); setTimeout(() => r.destroy(), 50); });
  await assert.rejects(get('/', { 'accept-encoding': 'br' }).then(read), /aborted/);
});

test('--no-compress', async t => {
  const get = await tunnel(t, (q, r) => r.writeHead(200, JS).end(js), { compress: false });
  const res = await get('/', { 'accept-encoding': 'br' });
  assert.equal(res.headers['content-encoding'], undefined);
  assert.ok((await read(res)).equals(js));
});
