export const KEY_OPTIONS = { name: { type: 'string' }, admin: { type: 'boolean' }, expire: { type: 'string' } };

export const KEY_HELP = `key add --name <name> [--admin] [--expire <when>]
key ls
key revoke --name <name>

  --admin    this key may also create, list and revoke keys
  --expire   12h, 30d, 2w or a date like 2027-01-31; without it the key never expires`;

/** Print a table with padded columns. */
export function table(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  for (const r of rows) console.log(r.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd());
}

/** "key ..." for both hop (over the API) and hop-server (on the file). */
export async function keyCommand(keys, [action, positional], flags) {
  const name = flags.name ?? positional;
  if (action === 'ls') {
    const rows = await keys.describe();
    if (!rows.length) return console.log('No keys yet');
    const day = t => t.slice(0, 16).replace('T', ' ');
    return table([['NAME', 'ROLE', 'CREATED (UTC)', 'EXPIRES (UTC)'], ...rows.map(k => [k.name, k.admin ? 'admin' : 'user', day(k.created),
      k.expires ? day(k.expires) + (Date.parse(k.expires) <= Date.now() ? ' expired' : '') : 'never'])]);
  }
  if (!name || !['add', 'revoke'].includes(action)) throw new Error(`usage:\n${KEY_HELP}`);
  if (action === 'revoke') {
    await keys.revoke(name);
    return console.log(`Revoked ${name}`);
  }
  const key = await keys.add(name, { admin: flags.admin, expire: flags.expire });
  console.log(`${flags.admin ? 'Admin key' : 'Key'} for ${name}, shown only once:\n\n  ${key}\n`);
}
