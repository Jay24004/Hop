#!/usr/bin/env node
import { createServer } from '../src/server.js';
import { validSubdomain } from '../src/common.js';
import { Keys } from '../src/keys.js';

const HELP = `hop-server                     run the server
hop-server key add <name>      create an API key (shown once)
hop-server key ls              list keys
hop-server key revoke <name>   revoke a key and close its tunnels

Settings: HOP_DOMAIN (required), HOP_PORT (8080), HOP_KEYS (/data/keys.json),
HOP_RESERVED (comma-separated subdomains nobody may use)`;

const keys = new Keys(process.env.HOP_KEYS ?? '/data/keys.json');
const list = s => (s ?? '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);

function serve() {
  const domain = (process.env.HOP_DOMAIN ?? '').toLowerCase();
  if (!domain.split('.').every(validSubdomain)) throw new Error('set HOP_DOMAIN to your domain, like example.com');
  const port = Number(process.env.HOP_PORT ?? 8080);
  const log = line => console.log(new Date().toISOString(), line);
  keys.list(); // fail now if the file is unreadable
  const server = createServer({ domain, keys, reserved: list(process.env.HOP_RESERVED), log });
  server.on('error', err => { console.error(`✗ ${err.message}`); process.exit(1); });
  server.listen(port, () => log(`hop-server for *.${domain} on port ${port}`));
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.shutdown(); process.exit(0); });
}

try {
  const [a, b, name] = process.argv.slice(2);
  if (!a) serve();
  else if (a === 'key' && b === 'add' && name) console.log(`Key for ${name}, shown only once:\n\n  ${keys.add(name)}\n`);
  else if (a === 'key' && b === 'ls') for (const k of keys.list()) console.log(`${k.name.padEnd(32)} ${k.created}`);
  else if (a === 'key' && b === 'revoke' && name) { keys.revoke(name); console.log(`Revoked ${name}`); } else console.log(HELP);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
