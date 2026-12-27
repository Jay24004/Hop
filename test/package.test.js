import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const files = dir => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(f => f.isFile())
  .map(f => path.relative(dir, path.join(f.parentPath, f.name)).replaceAll('\\', '/')).sort();

test('the packages are complete, separate, minified and free of private details', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hop-'));
  execFileSync(process.execPath, ['scripts/build.js', out], { stdio: 'ignore' }); // fails if other sources get in
  const list = name => files(path.join(out, name)).map(f => f.replace(/^bin\/[A-Z0-9]{8}\.js$/, 'bin/<shared>.js'));
  assert.deepEqual(list('hop-tunnel'), ['LICENSE', 'README.md', 'bin/<shared>.js', 'bin/hop.js', 'package.json', 'src/index.d.ts', 'src/index.js']);
  assert.deepEqual(list('hop-tunnel-server'), ['LICENSE', 'README.md', 'bin/hop-server.js', 'package.json']);
  const { sources } = JSON.parse(fs.readFileSync('packages/hop-tunnel/package.json', 'utf8')).build;
  for (const f of ['server', 'keys', 'names', 'registry', 'requests', 'visitors', 'access']) assert.ok(!sources.includes(`src/${f}.js`), `${f} is server code`);

  for (const name of ['hop-tunnel', 'hop-tunnel-server']) {
    for (const f of files(path.join(out, name))) {
      const text = fs.readFileSync(path.join(out, name, f), 'utf8');
      assert.doesNotMatch(text, /@[\w-]+\.com|sourceMappingURL/, `${name}/${f}`);
      if (f.endsWith('.js')) assert.match(text, /\/\*! .* see LICENSE \*\//, `${name}/${f}`);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(out, name, 'package.json'), 'utf8'));
    assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');
    assert.equal(pkg.private, undefined);
    assert.equal(pkg.build, undefined);
    assert.deepEqual(Object.keys(pkg.dependencies), ['ws']);
  }
  assert.equal(JSON.parse(fs.readFileSync('package.json', 'utf8')).private, true, 'the repository itself cannot be published');
});
