#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline/promises';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { accessState, answerRequest, checkServer, getApproval, list, listDevices, listNames, listRequests, parseTarget, probe, releaseName, Rejected, remoteKeys,
  removeDevice, requestAccess, run, setApproval, stopTunnel, whoami } from '../src/client.js';
import { deviceLabel, userName } from '../src/device.js';
import { duration, isAddress, parseAddresses } from '../src/common.js';
import { KEY_HELP, KEY_OPTIONS, keyCommand, table } from '../src/keycommands.js';
import { projectDir, runScript } from '../src/runscript.js';
import { NOT_CONNECTED, credentials as saved, loadConfig, readLogin, saveLogin } from '../src/settings.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `hop ${pkg.version} - put a local port on a public HTTPS address, through your own server
(no server is included: host one with the npm package hop-tunnel-server)

  hop connect <server> [--name <you>]    ask for access to this hop server; an admin approves it
  hop connect <server> <api_key>         the same with a key, on the first device that uses it
  hop login [api_key]                    change your key
  hop run <script> [-- args]             npm run <script> with a tunnel, set up in hop.config
  hop start <port> <subdomain>           start a tunnel, Ctrl+C to stop
  hop stop <subdomain>                   stop a running tunnel (yours; admins: any)
  hop ls                                 list live tunnels
  hop names                              list the names you own (admins: everyone's)
  hop release <name>                     give a name up so others can use it
  hop auth                               show who you are logged in as
  hop devices                            list your devices (admins: everyone's)
  hop devices remove <id>                cut a device off

  hop connect https://hop.example.com
  hop run dev
  hop start 3000 myapp
  hop start https://localhost:3000 myapp   for a local app that uses HTTPS

  --keep-host            send the public host name to the local app instead of localhost
  --private [ips]        only your own address may open it, plus any you list:
                         --private "203.0.113.7 198.51.100.0/24"
  --private-code <code>  visitors must enter this code first (6+ characters)
                         with both, a visitor needs a listed address and the code

  --no-compress          send text files as they are instead of compressing them on the way

For hop run, instead of or on top of hop.config:

  --port <port>  --domain <name>  --https
  --access <who>         code (default), ip, ip+code or public
                         --private and --private-code work too

Admins only:

  hop requests                           list devices waiting for access
  hop approve <code> [--name <name>] [--admin] [--expire <when>]
  hop deny <code>
  hop approve auto | manual              let new people in without asking, or not

${KEY_HELP.replace(/^(?=key)/gm, '  hop ')}
`;

const credentials = () => saved(process.env.HOP_SERVER);

async function askKey() {
  if (!process.stdin.isTTY) throw new Error('the API key is missing. Add it at the end of the command');
  process.stdout.write('API key: ');
  const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write: (c, e, done) => done() }), terminal: true });
  rl.on('SIGINT', () => process.exit(130));
  const key = await rl.question('');
  rl.close();
  process.stdout.write('\n');
  return key;
}

async function connect([address, key, extra], flags) {
  if (!address || extra !== undefined) throw new Error('usage: hop connect <server> [api_key], like hop connect https://hop.example.com');
  const server = checkServer(address.includes('://') ? address : `https://${address}`);
  await probe(server);
  if (key !== undefined) return login([key], { server });
  const saved = readLogin();
  if (saved.server === server && saved.key) {
    try {
      await whoami(server, saved.key);
      return await auth();
    } catch (err) {
      if (!(err instanceof Rejected)) throw err; // the key no longer works: ask again
    }
  }
  const name = flags.name ?? userName();
  const request = await requestAccess(server, name);
  if (request.state === 'pending') {
    console.log(`Asking for access as ${name} on ${deviceLabel()}

  Code: ${request.code}
  An admin approves it with: hop approve ${request.code}

Waiting… (Ctrl+C to cancel)`);
  }
  for (let { state } = request; state !== 'approved';) {
    if (state === 'denied') throw new Error('an admin denied this device');
    if (state === 'expired') throw new Error('nobody approved this device in time. Run hop connect again');
    await sleep(2000);
    // A short network problem must not lose the request.
    state = await accessState(server, request.key).catch(err => { if (err instanceof Rejected) throw err; return state; });
  }
  await login([request.key], { server });
}

async function requests() {
  const { server, key } = credentials();
  const [rows, { auto }] = await Promise.all([listRequests(server, key), getApproval(server, key)]);
  if (auto) console.log('New people are approved automatically. Turn it off with: hop approve manual');
  if (!rows.length) return console.log('No devices are waiting');
  table([['CODE', 'NAME', 'DEVICE', 'ADDRESS', 'WAITING', 'NAME IS'], ...rows.map(r => [r.code, r.name, r.device, r.address,
    duration(Date.now() - r.at), r.known ? 'in use already' : 'new'])]);
}

async function approve([code, extra], flags) {
  if (!code || extra !== undefined) throw new Error('usage: hop approve <code>, hop approve auto or hop approve manual');
  const { server, key } = credentials();
  if (code === 'auto' || code === 'manual') {
    await setApproval(server, key, code === 'auto');
    return console.log(code === 'manual' ? '✓ You approve every new device yourself'
      : `✓ New people are let in without asking\n  Anyone who knows ${server} can now publish under your domain. Turn it off with: hop approve manual`);
  }
  const done = await answerRequest(server, key, code, 'approve', { name: flags.name, admin: flags.admin, expire: flags.expire });
  console.log(`✓ Approved ${done.name}${flags.admin ? ' (admin)' : ''} on ${done.device}`);
}

async function deny([code, extra]) {
  if (!code || extra !== undefined) throw new Error('usage: hop deny <code>');
  const { server, key } = credentials();
  const done = await answerRequest(server, key, code, 'deny');
  console.log(`✓ Denied ${done.name} on ${done.device}`);
}

async function devices([action, id, extra]) {
  const { server, key } = credentials();
  if (action === undefined) {
    const day = (t, none) => t?.slice(0, 10) ?? none;
    return table([['ID', 'NAME', 'ROLE', 'DEVICE', 'ADDED', 'EXPIRES'], ...(await listDevices(server, key)).map(d => [d.id, d.name, d.admin ? 'admin' : 'user',
      `${d.label ?? 'not used yet'}${d.current ? ' (this one)' : ''}`, day(d.created), day(d.expires, 'never')])]);
  }
  if (action !== 'remove' || !id || extra !== undefined) throw new Error('usage: hop devices, or hop devices remove <id>');
  const gone = await removeDevice(server, key, id);
  console.log(`✓ Removed ${gone.device ?? 'the unused key'} of ${gone.name}`);
}

async function login([key], flags) {
  const server = flags.server ?? process.env.HOP_SERVER ?? readLogin().server;
  if (!server) throw new Error(NOT_CONNECTED);
  const origin = checkServer(server);
  key = (key ?? await askKey()).trim();
  const me = await whoami(origin, key);
  saveLogin({ server: origin, key });
  console.log(`✓ Logged in as ${me.name}${me.admin ? ' (admin)' : ''}${me.expires ? `, key expires ${me.expires.slice(0, 10)}` : ''}`);
}

async function runProject([script, ...args], flags) {
  if (!script) throw new Error('usage: hop run <script>, like hop run dev');
  const dir = projectDir();
  const settings = { ...loadConfig(dir), ...flagSettings(flags) };
  // Options that lift the address rule also lift the list that came with it.
  if (settings.access && !settings.access.startsWith('ip') && flagSettings(flags).access) delete settings.allow;
  const code = flags['private-code'] ?? ((settings.access ?? 'code').endsWith('code') ? process.env.HOP_CODE || undefined : undefined);
  process.exitCode = await runScript({ dir, script, args, options: { ...settings, ...credentials(), code } });
}

/** hop.config settings given on the command line. */
function flagSettings(flags) {
  const out = {};
  if (flags.port !== undefined) out.port = /^\d+$/.test(flags.port) ? Number(flags.port) : flags.port;
  if (flags.domain !== undefined) out.domain = flags.domain;
  if (flags.https) out.https = true;
  if (flags['keep-host']) out.keepHost = true;
  if (flags['no-compress']) out.compress = false;
  const rules = [flags.private !== undefined && 'ip', flags['private-code'] !== undefined && 'code'].filter(Boolean).join('+');
  if (flags.access !== undefined && rules) throw new Error('use either --access or --private/--private-code, not both');
  if (flags.access !== undefined || rules) out.access = flags.access ?? rules;
  if (flags.private) out.allow = parseAddresses(flags.private);
  return out;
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

async function names() {
  const { server, key } = credentials();
  const rows = await listNames(server, key);
  if (!rows.length) return console.log('No names yet. A name is yours once you start a tunnel on it');
  table([['NAME', 'OWNER', 'SINCE (UTC)'], ...rows.map(n => [n.name, n.owner, n.since.slice(0, 10)])]);
}

async function release([name, extra]) {
  if (!name || extra !== undefined) throw new Error('usage: hop release <name>');
  const { server, key } = credentials();
  await releaseName(server, key, name);
  console.log(`✓ Released ${name}. Anyone on this server can take it now`);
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
    if (argv[i] === '--') return [...out, ...argv.slice(i)]; // the rest is for the script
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
    ...KEY_OPTIONS, server: { type: 'string' }, port: { type: 'string' }, domain: { type: 'string' }, access: { type: 'string' }, https: { type: 'boolean' },
    'keep-host': { type: 'boolean' }, 'no-compress': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } } });
  const [command = 'help', ...rest] = flags.help ? ['help'] : flags.version ? ['version'] : positionals;
  const commands = { connect, login, auth, run: runProject, start, stop, ls, names, release, requests, approve, deny, devices, key, help: () => console.log(HELP), version: () => console.log(pkg.version) };
  if (!Object.hasOwn(commands, command)) throw new Error(`unknown command "${command}". Run: hop help`);
  await commands[command](rest, flags);
} catch (err) {
  console.error(`✗ ${err.message}`);
  process.exitCode = 1;
}
