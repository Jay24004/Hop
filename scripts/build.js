// Builds the two npm packages into dist/<name> and packs them as dist/hop.tgz and dist/hop-server.tgz.
// They share the source files here; packages/<name> says which ones each gets.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { version, author, license, type, engines, dependencies } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

for (const [name, tarball] of [['hop-tunnel', 'hop.tgz'], ['hop-tunnel-server', 'hop-server.tgz']]) {
  const from = path.join(root, 'packages', name);
  const to = path.join(out, name);
  const own = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  fs.rmSync(to, { recursive: true, force: true });
  for (const f of own.files) fs.cpSync(path.join(root, f), path.join(to, f));
  fs.cpSync(path.join(from, 'README.md'), path.join(to, 'README.md'));
  fs.cpSync(path.join(root, 'LICENSE'), path.join(to, 'LICENSE'));
  fs.writeFileSync(path.join(to, 'package.json'), `${JSON.stringify({ ...own, version, author: `${author} (https://github.com/${author})`, license, type, engines, dependencies }, null, 2)}\n`);
  // npm 12 returns an object by package name, older versions a list.
  const [{ filename }] = Object.values(JSON.parse(execSync(`npm pack --json --pack-destination "${out}"`, { cwd: to, stdio: ['ignore', 'pipe', 'ignore'] })));
  fs.renameSync(path.join(out, filename), path.join(out, tarball));
  console.log(`Built ${name} ${version}: ${path.join(out, tarball)}`);
}
