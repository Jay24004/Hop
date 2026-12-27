import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const configDir = () => process.env.HOP_CONFIG_DIR
  ?? path.join(process.env.APPDATA ?? process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'hop');

/** A random secret that identifies this computer. HOP_DEVICE replaces it where no disk survives, like in CI. */
export function deviceId() {
  if (process.env.HOP_DEVICE) return crypto.createHash('sha256').update(process.env.HOP_DEVICE).digest('base64url');
  const file = path.join(configDir(), 'device');
  const read = () => {
    const id = fs.readFileSync(file, 'utf8').trim();
    if (!/^[\w-]{43}$/.test(id)) throw new Error(`${file} is damaged. Delete it and run: hop connect <server>`);
    return id;
  };
  try {
    return read();
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64url'), { mode: 0o600, flag: 'wx' });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err; // another hop was faster
  }
  return read();
}

const plain = (s, max) => s.replace(/[^\w.-]+/g, '-').slice(0, max);
export const deviceLabel = () => plain(os.hostname(), 40) || 'unknown';
export function userName() {
  try {
    return plain(os.userInfo().username, 32) || 'user';
  } catch {
    return 'user';
  }
}
export const deviceHeaders = () => ({ 'hop-device': deviceId(), 'hop-device-name': deviceLabel() });
