import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  .map(f => path.relative(dir, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();

test('the packages are complete, separate and free of private details', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));
  execFileSync(process.execPath, ['scripts/build.js', out], { stdio: 'ignore' });
  const client = files(path.join(out, 'hop-tunnel'));
  const server = files(path.join(out, 'hop-tunnel-server'));
  assert.deepEqual(client, ['LICENSE', 'README.md', 'bin/hop.js', 'package.json', 'src/client.js', 'src/common.js', 'src/compress.js',
    'src/device.js',
    'src/index.d.ts', 'src/index.js', 'src/keycommands.js', 'src/runscript.js', 'src/secure.js', 'src/settings.js'], 'no server or key-making code');
  assert.deepEqual(server, ['LICENSE', 'README.md', 'bin/hop-server.js', 'package.json', 'src/access.js', 'src/common.js', 'src/keycommands.js',
    'src/keys.js', 'src/names.js', 'src/registry.js', 'src/requests.js', 'src/reserved.js', 'src/secure.js', 'src/server.js', 'src/visitors.js']);
  for (const [name, list] of [['hop-tunnel', client], ['hop-tunnel-server', server]]) {
    for (const f of list) {
      const text = fs.readFileSync(path.join(out, name, f), 'utf8');
      assert.doesNotMatch(text, /@[\w-]+\.com/, `${name}/${f}`);
      // Everything a file imports must be in the same package.
      for (const [, target] of text.matchAll(/from '(\.[^']+)'/g)) {
        assert.ok(list.includes(path.posix.join(path.posix.dirname(f), target)), `${name}/${f} needs ${target}`);
      }
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(out, name, 'package.json'), 'utf8'));
    assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
    assert.equal(pkg.private, undefined);
  }
  assert.equal(JSON.parse(fs.readFileSync('package.json', 'utf8')).private, true, 'the repository itself cannot be published');
});
