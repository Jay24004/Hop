// Builds the two npm packages into dist/<name>, bundled and minified, and packs them as
// dist/hop.tgz and dist/hop-server.tgz. packages/<name>/package.json says what goes in.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { version, author, license, type, engines, dependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

for (const [name, tarball] of [['hop-tunnel', 'hop.tgz'], ['hop-tunnel-server', 'hop-server.tgz']]) {
  const from = path.join(root, 'packages', name);
  const to = path.join(out, name);
  const { build: { entries, sources }, ...own } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  fs.rmSync(to, { recursive: true, force: true });
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: entries, outbase: '.', outdir: to, metafile: true, logLevel: 'warning',
    bundle: true, minify: true, splitting: true, chunkNames: 'bin/[hash]', packages: 'external', platform: 'node', format: 'esm', target: 'node24',
    banner: { js: `/*! ${name} ${version} (c) ${author}. Commercial and government use need written permission, see LICENSE */` },
  });
  // Nothing may slip in unnoticed, above all no server code into the client.
  const used = Object.keys(metafile.inputs).sort();
  if (used.join() !== [...sources].sort().join()) throw new Error(`${name} is built from ${used.join(', ')}; packages/${name}/package.json expects ${sources.join(', ')}`);
  if (own.exports) fs.cpSync(path.join(root, 'src/index.d.ts'), path.join(to, 'src/index.d.ts'));
  fs.cpSync(path.join(from, 'README.md'), path.join(to, 'README.md'));
  fs.cpSync(path.join(root, 'LICENSE'), path.join(to, 'LICENSE'));
  fs.writeFileSync(path.join(to, 'package.json'), `${JSON.stringify({ ...own, version, author: `${author} (https://github.com/${author})`, license, type, engines, dependencies }, null, 2)}\n`);
  // npm 12 returns an object by package name, older versions a list.
  const [{ filename }] = Object.values(JSON.parse(execSync(`npm pack --json --pack-destination "${out}"`, { cwd: to, stdio: ['ignore', 'pipe', 'ignore'] })));
  fs.renameSync(path.join(out, filename), path.join(out, tarball));
  console.log(`Built ${name} ${version}: ${path.join(out, tarball)}`);
}
