import crypto from 'node:crypto';
import net from 'node:net';
import { pageShell, parseAddresses } from './common.js';

export const COOKIE_PREFIX = '__Host-hop'; // __Host- stops other subdomains from planting one
const COOKIE = COOKIE_PREFIX;
const MAX_WRONG = 20; // per tunnel and minute; addresses are not always reliable enough to count by
export const LOGIN_PATH = '/_hop/login';

const LAN = new net.BlockList();
for (const [a, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.168.0.0', 16]]) LAN.addSubnet(a, bits, 'ipv4');
for (const [a, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) LAN.addSubnet(a, bits, 'ipv6');

const family = ip => (net.isIPv6(ip) ? 'ipv6' : 'ipv4');
const sha256 = s => crypto.createHash('sha256').update(s).digest();

/** The address the proxy saw. It appends that one last; anything before it is the visitor's own claim. */
export function visitorAddress(req) {
  const ip = (req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress || '';
  return ip.replace(/^::ffff:(?=\d+\.)/i, '');
}

/** Who may open a tunnel. Built from the headers of the hop client that starts it. */
export class Access {
  #allowed;
  #code;
  #token;
  #wrong = 0;
  #since = 0;

  constructor(req, { trustLan = false } = {}) {
    const list = req.headers['hop-private'];
    if (list !== undefined) {
      const you = visitorAddress(req);
      if (!net.isIP(you) || (!trustLan && LAN.check(you, family(you)))) {
        throw new Error(`--private cannot work here: the server sees you as ${you || 'unknown'}, an internal address, so it `
          + 'cannot tell visitors apart. Use --private-code, or see "Private tunnels" in the README');
      }
      // IPv6 devices change the last half of their address often.
      this.addresses = [...new Set([family(you) === 'ipv6' ? `${you}/64` : you, ...parseAddresses(list.replace(/^me\b/, ''))])];
      this.#allowed = new net.BlockList();
      for (const a of this.addresses) {
        const [ip, bits] = a.split('/');
        if (bits) this.#allowed.addSubnet(ip, Number(bits), family(ip));
        else this.#allowed.addAddress(ip, family(ip));
      }
    }
    if (req.headers['hop-code'] !== undefined) {
      const code = Buffer.from(req.headers['hop-code'], 'base64url').toString();
      if (code.length < 6 || code.length > 128) throw new Error('--private-code must be 6 to 128 characters');
      this.#code = sha256(code);
      // Tied to the running client's secret session: survives reconnects, ends with the tunnel.
      this.#token = crypto.createHmac('sha256', req.headers['hop-session']).update(code).digest('base64url');
    }
  }

  get label() { return [this.#allowed && 'ip', this.#code && 'code'].filter(Boolean).join('+') || 'public'; }

  /** Tells the client what is enforced, so it never relies on a server that ignored it. */
  get headers() {
    return [...(this.#allowed ? [`Hop-Private: ${this.addresses.join(', ')}`] : []), ...(this.#code ? ['Hop-Code: 1'] : [])];
  }

  allowsAddress(ip) { return !this.#allowed || (net.isIP(ip) !== 0 && this.#allowed.check(ip, family(ip))); }

  get needsCode() { return !!this.#code; }

  hasCookie(req) {
    const sent = cookies(req.headers.cookie).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? '';
    return crypto.timingSafeEqual(sha256(sent), sha256(this.#token));
  }

  /** The Set-Cookie value for a right code, false for a wrong one, null when there were too many. */
  login(code) {
    if (Date.now() - this.#since > 60_000) { this.#wrong = 0; this.#since = Date.now(); }
    if (this.#wrong >= MAX_WRONG) return null;
    if (!crypto.timingSafeEqual(sha256(code), this.#code)) { this.#wrong++; return false; }
    return `${COOKIE}=${this.#token}; Path=/; Secure; HttpOnly; SameSite=Lax`;
  }
}

export const cookies = header => (header ?? '').split(';').map(c => c.trim()).filter(Boolean);

/** The Cookie header for the app, without ours. */
export const appCookies = header => cookies(header).filter(c => !c.startsWith(COOKIE_PREFIX)).join('; ');

/** Only ever a path on the same host. */
export function safeNext(next) {
  if (!next.startsWith('/') || !URL.canParse(next, 'https://hop.invalid')) return '/';
  const u = new URL(next, 'https://hop.invalid');
  const path = u.pathname + u.search;
  return u.host !== 'hop.invalid' || path.startsWith('//') || path.startsWith('/_hop/') ? '/' : path;
}

export const attribute = s => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

export const loginPage = (next, problem = '') => pageShell('Private page', `<p>Enter the code to continue.</p>
<form method="post" action="${LOGIN_PATH}"><input type="hidden" name="next" value="${attribute(next)}">
<label for="code">Code</label><br><input id="code" name="code" type="password" required autofocus autocomplete="current-password">
<button>Continue</button></form>${problem && `<p role="alert">${attribute(problem)}</p>`}`);
