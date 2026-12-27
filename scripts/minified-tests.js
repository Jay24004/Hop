// Runs the tests on minified code: the test files are bundled with the sources they import, and
// the programs they start are the built ones.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = path.join(root, 'dist', 'test-min'); // inside the project, so that "ws" is found
fs.rmSync(dir, { recursive: true, force: true });
execFileSync(process.execPath, [path.join(root, 'scripts/build.js'), dir], { stdio: 'inherit' });
for (const name of ['hop-tunnel-server', 'hop-tunnel']) fs.cpSync(path.join(dir, name), dir, { recursive: true });
const tests = fs.readdirSync(path.join(root, 'test')).filter(f => f !== 'package.test.js'); // that one checks the build itself
await build({ absWorkingDir: root, entryPoints: tests.map(f => `test/${f}`), outdir: path.join(dir, 'test'),
  bundle: true, minify: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24' });
process.exitCode = spawnSync(process.execPath, ['--test', '--test-timeout=30000', ...tests.map(f => `test/${f}`)], { cwd: dir, stdio: 'inherit' }).status ?? 1;
