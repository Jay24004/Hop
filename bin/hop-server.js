#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from '../src/server.js';
import { validSubdomain } from '../src/common.js';
import { KEY_HELP, KEY_OPTIONS, keyCommand } from '../src/keycommands.js';
import { Keys } from '../src/keys.js';
import { Names } from '../src/names.js';
import { readReserved } from '../src/reserved.js';

const HELP = `hop-server   run the server

${KEY_HELP.replace(/^(?=key)/gm, 'hop-server ')}

Settings: HOP_DOMAIN (required), HOP_PORT (8080), HOP_KEYS (/data/keys.json),
HOP_TRUST_LAN (1 lets --private work with internal addresses, for servers used only inside a LAN).
The HOP_RESERVED file lists subdomains nobody may use, one per line.`;

const keyFile = process.env.HOP_KEYS ?? '/data/keys.json';
const keys = new Keys(keyFile);
const reservedFile = fileURLToPath(new URL('../HOP_RESERVED', import.meta.url));

function serve() {
  const domain = (process.env.HOP_DOMAIN ?? '').toLowerCase();
  if (!domain.split('.').every(validSubdomain)) throw new Error('set HOP_DOMAIN to your domain, like example.com');
  const port = Number(process.env.HOP_PORT ?? 8080);
  const log = line => console.log(new Date().toISOString(), line);
  keys.list(); // fail now if a file is unreadable
  const names = new Names(path.join(path.dirname(keyFile), 'names.json'));
  const reserved = readReserved(reservedFile, domain);
  const server = createServer({ domain, keys, names, reserved, trustLan: process.env.HOP_TRUST_LAN === '1', log });
  server.on('error', err => { console.error(`✗ ${err.message}`); process.exit(1); });
  server.listen(port, () => log(`hop-server for *.${domain} on port ${port}, ${reserved.length} reserved names`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.shutdown(); process.exit(0); });
}

try {
  const { values: flags, positionals: [command, ...rest] } = parseArgs({ allowPositionals: true, options: {
    ...KEY_OPTIONS, help: { type: 'boolean', short: 'h' } } });
  if (flags.help) console.log(HELP);
  else if (!command) serve();
  else if (command === 'key') await keyCommand(keys, rest, flags);
  else throw new Error(`unknown command "${command}". Run: hop-server --help`);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
