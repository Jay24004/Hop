// Pieces shared by the client and the server.
//
// Transport: the client opens one WebSocket to the server and HTTP/2 runs inside
// it. The server is the HTTP/2 client: each visitor request is one stream. The
// original HTTP/1.1 head travels in a `hop-meta` header, the body as stream data.

import net from 'node:net';

export const META = 'hop-meta';
export const CONTROL = 'hop'; // subdomain the clients connect to
export const PATHS = { connect: '/_hop/connect', me: '/_hop/me', tunnels: '/_hop/tunnels', keys: '/_hop/keys', names: '/_hop/names',
  requests: '/_hop/requests', devices: '/_hop/devices', approval: '/_hop/approval' };
export const HEARTBEAT = 15_000;

const STREAM_WINDOW = 1 << 20;
const CONNECTION_WINDOW = 2 ** 31 - 1;

export const H2_OPTIONS = {
  maxSessionMemory: 1024,
  peerMaxConcurrentStreams: 100_000,
  // Visitors closing tabs reset streams; that is normal here, not an attack.
  streamResetBurst: 100_000,
  streamResetRate: 100_000,
  settings: { enablePush: false, initialWindowSize: STREAM_WINDOW, maxConcurrentStreams: 100_000 },
};

/** Memory is bounded per stream, so stalled visitors cannot block the shared connection. */
export const openWindow = session => session.setLocalWindowSize(CONNECTION_WINDOW);

export const encodeMeta = m => Buffer.from(JSON.stringify(m)).toString('base64url');
export const decodeMeta = s => JSON.parse(Buffer.from(s, 'base64url').toString());

export const validSubdomain = s => s.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(s) && !s.includes('\n');

// Resetting an HTTP/2 stream in Node can look like a normal end to the other side,
// so a complete body is confirmed with a trailer. Both streams need waitForTrailers.
const COMPLETE = 'hop-complete';

/** Send a message or a string as the stream's body. */
export function sendBody(stream, body) {
  const text = typeof body === 'string';
  stream.on('wantTrailers', () => {
    if (text || body.readableEnded) stream.sendTrailers({ [COMPLETE]: '1' });
    else stream.close(8); // CANCEL
  });
  if (text) stream.end(body);
  else body.pipe(stream);
}

/** Pipe the stream's body to dest, ending dest only if the body arrived whole. */
export function receiveBody(stream, dest) {
  let confirmed = false;
  let ended = false;
  const finish = () => { if (confirmed && ended) dest.end(); };
  stream.on('trailers', h => { confirmed = h[COMPLETE] === '1'; finish(); });
  stream.on('end', () => { ended = true; finish(); });
  stream.pipe(dest, { end: false });
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'expect']);

/** Copy a flat [name, value, ...] list without connection-level headers. */
export function endToEnd(raw, drop = () => false) {
  const listed = new Set();
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i].toLowerCase() === 'connection') raw[i + 1].split(',').forEach(n => listed.add(n.trim().toLowerCase()));
  }
  const out = [];
  for (let i = 0; i < raw.length; i += 2) {
    const n = raw[i].toLowerCase();
    if (!HOP_BY_HOP.has(n) && !listed.has(n) && !drop(n)) out.push(raw[i], raw[i + 1]);
  }
  return out;
}

/** Terminate a WebSocket after three silent intervals. Any traffic counts as alive. */
export function heartbeat(ws, interval = HEARTBEAT) {
  let silent = 0;
  const alive = () => { silent = 0; };
  ws.on('pong', alive).on('ping', alive).on('message', alive);
  const timer = setInterval(() => {
    if (ws.isPaused) return;
    if (silent >= 2) return ws.terminate();
    silent++;
    if (ws.readyState === ws.OPEN) ws.ping();
  }, interval);
  ws.on('close', () => clearInterval(timer));
}

const escape = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

export const pageShell = (title, html) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escape(title)}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui;overflow-wrap:anywhere;max-width:32rem;margin:20vh auto;padding:0 1rem}input,button{font:inherit;padding:.4rem .6rem;margin:.3rem 0;max-width:100%}</style>
<h1>${escape(title)}</h1>${html}
`;

export const page = (title, text) => pageShell(title, `<p>${escape(text)}</p>`);

export const isAddress = s => {
  const [ip, bits, extra] = s.split('/');
  const max = { 4: 32, 6: 128 }[net.isIP(ip)];
  return !!max && extra === undefined && (bits === undefined || (/^\d{1,3}$/.test(bits) && +bits >= 1 && +bits <= max));
};

/** "1.2.3.4, 10.0.0.0/8" -> ['1.2.3.4', '10.0.0.0/8'] */
export function parseAddresses(text) {
  const list = text.split(/[\s,]+/).filter(Boolean);
  const bad = list.find(a => !isAddress(a));
  if (bad) throw new Error(`"${bad}" is not an IP address like 203.0.113.7 or a range like 203.0.113.0/24`);
  return list;
}

export function duration(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
