import fs from 'node:fs';
import { validSubdomain } from './common.js';

/** One subdomain or full host name per line; # starts a comment. A missing file means none. */
export function readReserved(file, domain) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const names = text.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim().toLowerCase()).filter(Boolean)
    .map(n => (n.endsWith(`.${domain}`) ? n.slice(0, -domain.length - 1) : n));
  const bad = names.find(n => !validSubdomain(n));
  if (bad) throw new Error(`${file}: "${bad}" is not a subdomain`);
  return names;
}
