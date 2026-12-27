#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from '../src/server.js';
import { validSubdomain } from '../src/common.js';
import { KEY_HELP, KEY_OPTIONS, keyCommand } from '../src/keycommands.js';
import { Keys } from '../src/keys.js';
import { Names } from '../src/names.js';
import { Requests } from '../src/requests.js';
import { readReserved } from '../src/reserved.js';

const HELP = `hop-server   run the server

${KEY_HELP.replace(/^(?=key)/gm, 'hop-server ')}

The first start creates an admin key and prints it once.

Settings, as environment variables:
  HOP_DOMAIN     your domain, like example.com (required)
  HOP_PORT       port to listen on (8080)
  HOP_HOST       address to listen on (all). Use 127.0.0.1 when the proxy runs on this machine
  HOP_KEYS       key file (/data/keys.json); names.json and approval.json are kept next to it
  HOP_RESERVED   file with subdomains nobody may use, one per line
  HOP_TRUST_LAN  1 lets --private work with internal addresses, for servers used only inside a LAN

Never expose the port to the internet directly: it needs a proxy in front for HTTPS.`;

const keyFile = process.env.HOP_KEYS ?? '/data/keys.json';
const keys = new Keys(keyFile);
const reservedFile = process.env.HOP_RESERVED ?? fileURLToPath(new URL('../HOP_RESERVED', import.meta.url));

function serve() {
  const domain = (process.env.HOP_DOMAIN ?? '').toLowerCase();
  if (!domain.split('.').every(validSubdomain)) throw new Error('set HOP_DOMAIN to your domain, like example.com');
  const port = Number(process.env.HOP_PORT ?? 8080);
  const log = line => console.log(new Date().toISOString(), line);
  keys.list(); // fail now if a file is unreadable
  const names = new Names(path.join(path.dirname(keyFile), 'names.json'));
  const requests = new Requests({ file: path.join(path.dirname(keyFile), 'approval.json') });
  const reserved = readReserved(reservedFile, domain);
  const server = createServer({ domain, keys, names, requests, reserved, trustLan: process.env.HOP_TRUST_LAN === '1', log });
  server.on('error', err => { console.error(`✗ ${err.message}`); process.exit(1); });
  server.listen(port, process.env.HOP_HOST || undefined, () => {
    log(`hop-server for *.${domain} on port ${server.address().port}, ${reserved.length} reserved names`);
    try {
      const first = keys.bootstrap();
      if (first) {
        console.log(`
First start: this is your admin key. It is shown only once and is not stored in readable form.
Connect from your own computer with:

  hop connect https://hop.${domain} ${first}

It works only on the first device that uses it. Everyone else runs
  hop connect https://hop.${domain}
and waits for you to approve them with: hop approve <code>
`);
      }
    } catch (err) {
      console.error(`✗ cannot create the first key: ${err.message}`);
      process.exit(1);
    }
  });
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
