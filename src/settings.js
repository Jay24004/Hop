// The saved login, and the project's hop.config.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checkServer, parseTarget } from './client.js';
import { parseAddresses, validSubdomain } from './common.js';
import { configDir } from './device.js';

// --- saved login ------------------------------------------------------------

const loginFile = () => path.join(configDir(), 'config.json');

export function readLogin() {
  const file = loginFile();
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
}

export function saveLogin(login) {
  const file = loginFile();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(login, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600); // the mode above only counts for a new file
}

export const NOT_CONNECTED = 'not connected to a server. Run: hop connect <your server>, like hop connect https://hop.example.com';

/** Which server and key to use. `server` overrides the saved one. */
export function credentials(server) {
  const saved = readLogin();
  server ||= saved.server;
  if (!server) throw new Error(NOT_CONNECTED);
  if (!saved.key) throw new Error('no access yet. Run: hop connect <server>');
  return { server, key: saved.key };
}

// --- project settings -------------------------------------------------------

export const CONFIG_NAME = 'hop.config';
const ACCESS = ['code', 'ip', 'ip+code', 'public'];
const isBoolean = v => typeof v === 'boolean' || 'must be true or false';
const SETTINGS = {
  port: v => (Number.isInteger(v) && v > 0 && v < 65536) || 'must be a port number like 3000',
  domain: v => (typeof v === 'string' && v !== '') || 'must be a name like "myapp"',
  access: v => ACCESS.includes(v) || `must be one of: ${ACCESS.join(', ')}`,
  allow: v => (Array.isArray(v) && v.every(a => typeof a === 'string')) || 'must be a list like ["203.0.113.7"]',
  https: isBoolean, keepHost: isBoolean, compress: isBoolean,
};
// The file is shared with the project, so it must not hold secrets or decide where the key is sent.
const PERSONAL = { server: 'hop connect <server>', key: 'hop login', code: 'the HOP_CODE environment variable' };

/** Throws on anything that is not a known, well-formed setting. */
export function checkSettings(settings, where) {
  for (const [name, value] of Object.entries(settings)) {
    if (value === undefined) continue;
    if (Object.hasOwn(PERSONAL, name)) throw new Error(`${where}: "${name}" does not belong here. Use ${PERSONAL[name]} instead`);
    if (!Object.hasOwn(SETTINGS, name)) throw new Error(`${where}: unknown setting "${name}". Known: ${Object.keys(SETTINGS).join(', ')}`);
    const ok = SETTINGS[name](value);
    if (ok !== true) throw new Error(`${where}: "${name}" ${ok}`);
  }
  return settings;
}

/** Settings from hop.config in this folder. Plain JSON: reading it never runs code. No file means no settings. */
export function loadConfig(dir = process.cwd()) {
  const file = path.join(dir, CONFIG_NAME);
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`cannot read ${file}: ${err.message}`);
  }
  if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) throw new Error(`${file} must contain { ... }`);
  return checkSettings(settings, CONFIG_NAME);
}

/** "myapp" or "myapp.example.com" -> "myapp" */
export function subdomainOf(domain, server) {
  const name = domain.toLowerCase();
  if (!name.includes('.')) {
    if (!validSubdomain(name)) throw new Error(`"${domain}" is not a name like myapp: use a-z, 0-9 and inner dashes`);
    return name;
  }
  const base = /^hop\.(.+)$/.exec(new URL(server).hostname)?.[1];
  const sub = base && name.endsWith(`.${base}`) ? name.slice(0, -base.length - 1) : '';
  if (!validSubdomain(sub)) throw new Error(`"${domain}" is not an address on your server. Use a name like myapp${base ? ` or myapp.${base}` : ''}`);
  return sub;
}

/** 60 random bits, without letters that look alike. */
export function randomCode() {
  const letters = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 32, so every byte maps evenly
  return [...crypto.randomBytes(12)].map(b => letters[b % 32]).join('').replace(/(.{4})(?=.)/g, '$1-');
}

/** Turn settings into options for run(). Locked with a code unless they say otherwise. */
export function tunnelOptions({ server, key, code, ...settings }) {
  checkSettings(settings, 'settings');
  const { port, domain, access = 'code', allow, https = false, keepHost = false, compress = true } = settings;
  if (port === undefined) throw new Error(`which port? Set "port" in ${CONFIG_NAME}`);
  if (domain === undefined) throw new Error(`which name? Set "domain" in ${CONFIG_NAME}`);
  const byAddress = access.startsWith('ip');
  const byCode = access.endsWith('code');
  if (allow && !byAddress) throw new Error('"allow" only works with "access": "ip" or "ip+code"');
  if (code !== undefined && !byCode) throw new Error(`a code only works with "access": "code" or "ip+code", not "${access}"`);
  server = checkServer(server);
  return { server, key, subdomain: subdomainOf(domain, server), target: parseTarget(`http${https ? 's' : ''}://localhost:${port}`), keepHost, compress,
    allow: byAddress ? parseAddresses((allow ?? []).join(' ')) : undefined,
    code: byCode ? code ?? randomCode() : undefined, showCode: byCode && code === undefined };
}
