import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';

test('the client package contains no server or key-making code', () => {
  const [pack] = JSON.parse(execSync('npm pack --dry-run --json', { stdio: ['ignore', 'pipe', 'ignore'] }));
  assert.deepEqual(pack.files.map(f => f.path).sort(), ['README.md', 'bin/hop.js', 'package.json',
    'src/client.js', 'src/common.js', 'src/compress.js', 'src/keycommands.js']);
});
