#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { checkServer, list, parseTarget, remoteKeys, run, whoami } from '../src/client.js';
import { duration } from '../src/common.js';
import { KEY_HELP, KEY_OPTIONS, keyCommand, table } from '../src/keycommands.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `hop ${pkg.version} - put a local port on a public HTTPS address

  hop login [api_key] [--server <url>]   save your key (asks for it if left out)
  hop start <port> <subdomain>           start a tunnel, Ctrl+C to stop
  hop ls                                 list live tunnels

  hop start 3000 myapp
  hop start https://localhost:3000 myapp   for a local app that uses HTTPS

  --keep-host   send the public host name to the local app instead of localhost

Admins only:

${KEY_HELP.replace(/^(?=key)/gm, '  hop ')}
`;

const configFile = path.join(process.env.HOP_CONFIG_DIR
  ?? path.join(process.env.APPDATA ?? process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'hop'), 'config.json');

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`cannot read ${configFile}: ${err.message}`);
  }
}

function credentials() {
  const c = readConfig();
  if (!c.key) throw new Error('not logged in. Run: hop login <api_key>');
  return { server: process.env.HOP_SERVER ?? c.server, key: c.key };
}

async function askKey() {
  if (!process.stdin.isTTY) throw new Error('usage: hop login <api_key>');
  process.stdout.write('API key: ');
  const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write: (c, e, done) => done() }), terminal: true });
  rl.on('SIGINT', () => process.exit(130));
  const key = await rl.question('');
  rl.close();
  process.stdout.write('\n');
  return key;
}

async function login([key], flags) {
  const server = flags.server ?? process.env.HOP_SERVER ?? readConfig().server ?? pkg.hopServer;
  if (!server) throw new Error('which server? Add: --server https://hop.<your domain>');
  const origin = checkServer(server);
  key = (key ?? await askKey()).trim();
  const me = await whoami(origin, key);
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify({ server: origin, key }, null, 2), { mode: 0o600 });
  console.log(`✓ Logged in as ${me.name}${me.admin ? ' (admin)' : ''}${me.expires ? `, key expires ${me.expires.slice(0, 10)}` : ''}`);
}

async function start([target, subdomain], flags) {
  if (!target || !subdomain) throw new Error('usage: hop start <port> <subdomain>');
  const options = { ...credentials(), target: parseTarget(target), subdomain, keepHost: flags['keep-host'] };
  const stop = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => (stop.signal.aborted ? process.exit(130) : stop.abort()));
  await run({ ...options, signal: stop.signal });
  console.log('Stopped');
}

async function ls() {
  const { server, key } = credentials();
  const tunnels = await list(server, key);
  if (!tunnels.length) return console.log('No live tunnels');
  table([['SUBDOMAIN', 'OWNER', 'STATE', 'UP', 'OPEN', 'REQUESTS'],
    ...tunnels.map(t => [t.subdomain, t.owner, t.state, duration(Date.now() - t.started), `${t.open}`, t.total.toLocaleString('en-US')])]);
}

function key(args, flags) {
  const c = credentials();
  return keyCommand(remoteKeys(c.server, c.key), args, flags);
}

try {
  const { values: flags, positionals } = parseArgs({ allowPositionals: true, options: {
    ...KEY_OPTIONS, server: { type: 'string' }, 'keep-host': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  const [command = 'help', ...rest] = flags.help ? ['help'] : flags.version ? ['version'] : positionals;
  const commands = { login, start, ls, key, help: () => console.log(HELP), version: () => console.log(pkg.version) };
  if (!Object.hasOwn(commands, command)) throw new Error(`unknown command "${command}". Run: hop help`);
  await commands[command](rest, flags);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
