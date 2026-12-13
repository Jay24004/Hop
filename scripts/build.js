// Packs the hop client to dist/hop.tgz, the same name for every version.
import { execSync } from 'node:child_process';
import fs from 'node:fs';

process.chdir(new URL('..', import.meta.url).pathname.replace(/^\/(?=\w:)/, ''));
fs.mkdirSync('dist', { recursive: true });
const [{ filename, version }] = JSON.parse(execSync('npm pack --json --pack-destination dist', { stdio: ['ignore', 'pipe', 'inherit'] }));
fs.renameSync(`dist/${filename}`, 'dist/hop.tgz');
console.log(`Built dist/hop.tgz (${version})`);
