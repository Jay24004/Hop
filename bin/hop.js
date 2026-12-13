#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { checkServer, list, parseTarget, remoteKeys, run, stopTunnel, whoami } from '../src/client.js';
import { duration, isAddress, parseAddresses } from '../src/common.js';
import { KEY_HELP, KEY_OPTIONS, keyCommand, table } from '../src/keycommands.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `hop ${pkg.version} - put a local port on a public HTTPS address

  hop login [api_key] [--server <url>]   save your key (asks for it if left out)
  hop start <port> <subdomain>           start a tunnel, Ctrl+C to stop
  hop stop <subdomain>                   stop a running tunnel (yours; admins: any)
  hop ls                                 list live tunnels
  hop auth                               show who you are logged in as

  hop start 3000 myapp
  hop start https://localhost:3000 myapp   for a local app that uses HTTPS

  --keep-host            send the public host name to the local app instead of localhost
  --private [ips]        only your own address may open it, plus any you list:
                         --private "203.0.113.7 198.51.100.0/24"
  --private-code <code>  visitors must enter this code first (6+ characters)
                         with both, a visitor needs a listed address and the code

  --no-compress          send text files as they are instead of compressing them on the way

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

async function start([target, subdomain, extra], flags) {
  if (!target || !subdomain) throw new Error('usage: hop start <port> <subdomain>');
  if (extra !== undefined) throw new Error(`unexpected "${extra}". Usage: hop start <port> <subdomain> [--private "<ips>"]`);
  const options = { ...credentials(), target: parseTarget(target), subdomain, keepHost: flags['keep-host'], compress: !flags['no-compress'],
    allow: flags.private === undefined ? undefined : parseAddresses(flags.private), code: flags['private-code'] };
  const stop = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => (stop.signal.aborted ? process.exit(130) : stop.abort()));
  await run({ ...options, signal: stop.signal });
  console.log('Stopped');
}

async function stop([subdomain, extra]) {
  if (!subdomain || extra !== undefined) throw new Error('usage: hop stop <subdomain>');
  const { server, key } = credentials();
  await stopTunnel(server, key, subdomain);
  console.log(`✓ Stopped ${subdomain}`);
}

async function auth() {
  const { server, key } = credentials();
  const me = await whoami(server, key);
  console.log([`User     ${me.name}${me.admin ? ' (admin)' : ''}`,
    `Expires  ${me.expires?.slice(0, 10) ?? 'never'}`,
    `Server   ${checkServer(server)}`,
    `Key      hop_…${key.slice(-4)}`].join('\n'));
}

async function ls() {
  const { server, key } = credentials();
  const tunnels = await list(server, key);
  if (!tunnels.length) return console.log('No live tunnels');
  table([['SUBDOMAIN', 'OWNER', 'STATE', 'ACCESS', 'UP', 'OPEN', 'REQUESTS'],
    ...tunnels.map(t => [t.subdomain, t.owner, t.state, t.access ?? 'public', duration(Date.now() - t.started), `${t.open}`, t.total.toLocaleString('en-US')])]);
}

function key(args, flags) {
  const c = credentials();
  return keyCommand(remoteKeys(c.server, c.key), args, flags);
}

/** Let --private stand alone or take addresses: --private, --private "a b", --private a b */
function joinAddresses(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--private') { out.push(argv[i]); continue; }
    const list = [];
    while (i + 1 < argv.length && argv[i + 1].split(/[\s,]+/).filter(Boolean).some(isAddress)) list.push(argv[++i]);
    out.push(`--private=${list.join(' ')}`);
  }
  return out;
}

try {
  const { values: flags, positionals } = parseArgs({ args: joinAddresses(process.argv.slice(2)), allowPositionals: true, options: {
    private: { type: 'string' }, 'private-code': { type: 'string' },
    ...KEY_OPTIONS, server: { type: 'string' }, 'keep-host': { type: 'boolean' }, 'no-compress': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  const [command = 'help', ...rest] = flags.help ? ['help'] : flags.version ? ['version'] : positionals;
  const commands = { login, auth, start, stop, ls, key, help: () => console.log(HELP), version: () => console.log(pkg.version) };
  if (!Object.hasOwn(commands, command)) throw new Error(`unknown command "${command}". Run: hop help`);
  await commands[command](rest, flags);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
