import { COOKIE_PREFIX, appCookies, attribute, cookies, safeNext } from './access.js';
import { page, pageShell } from './common.js';

// Remembers in each browser which owner of a name it last met: "<owner marker>.<when the warning was accepted>".
const SEEN = `${COOKIE_PREFIX}-seen`;
const WARN_EVERY = 7 * 86_400;
const KEEP = 400 * 86_400; // the longest browsers allow
const MAX_CLEARED = 3000; // proxies limit the size of response headers
export const CONTINUE_PATH = '/_hop/continue';

const now = () => Math.floor(Date.now() / 1000);

function readSeen(req) {
  const m = new RegExp(`^${SEEN}=([\\w-]{22})\\.(\\d{1,12})$`);
  const found = cookies(req.headers.cookie).map(c => m.exec(c)).find(Boolean);
  return found && { marker: found[1], accepted: Number(found[2]) };
}

// SameSite=None so it is also there when another site links or posts here. It grants nothing.
const seenCookie = (marker, accepted) => `${SEEN}=${marker}.${accepted}; Path=/; Max-Age=${KEEP}; Secure; HttpOnly; SameSite=None`;

/** Someone opening a page in a tab, as opposed to a webhook, an API call, an image or a frame. */
function opensPage(req) {
  if (!['GET', 'HEAD'].includes(req.method)) return false;
  const dest = req.headers['sec-fetch-dest'];
  return dest ? dest === 'document' : !!req.headers.accept?.includes('text/html');
}

const isPublic = access => access.label === 'public';

/** This browser knew the name under another owner and has not accepted the new one. */
export function ownerChanged(req, marker) {
  const seen = readSeen(req);
  return !!seen && seen.marker !== marker;
}

/** 'owner', 'warning' or null: what the visitor must be shown before the app. */
export function noticeFor(req, marker, access) {
  if (ownerChanged(req, marker)) return 'owner';
  if (!isPublic(access) || !opensPage(req)) return null;
  const age = now() - (readSeen(req)?.accepted ?? 0);
  return age >= 0 && age < WARN_EVERY ? null : 'warning';
}

export function sendNotice(req, res, kind, marker, access) {
  const owner = kind === 'owner';
  const html = req.headers.accept?.includes('text/html');
  res.writeHead(owner ? 409 : 403, { 'content-type': `text/${html ? 'html' : 'plain'}; charset=utf-8`, 'cache-control': 'no-store',
    'x-frame-options': 'DENY', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex' });
  if (!html) return res.end('This address has a new owner. Open it in a browser first.\n');
  const host = attribute(req.headers.host);
  const warning = `<p>This is a development tunnel: someone is sharing an app from their own computer.</p>
<p><strong>Don't enter passwords, card numbers or other sensitive information.</strong></p>`;
  const text = owner
    ? `<p>A different person runs <strong>${host}</strong> now than when you last visited.
Don't sign in or enter anything unless you know them.</p>${isPublic(access) ? warning : ''}
<p>Continuing removes what the old app saved in this browser.</p>` : warning;
  const next = ['GET', 'HEAD'].includes(req.method) ? safeNext(req.url) : '/';
  res.end(pageShell(owner ? 'This address has a new owner' : 'This is a development tunnel', `${text}
<form method="post" action="${CONTINUE_PATH}"><input type="hidden" name="next" value="${attribute(next)}">
<input type="hidden" name="owner" value="${marker}"><button>Continue to ${host}</button></form>`));
}

/** Only a click on our own page counts, or any site could skip the notice for its victims. */
function fromOurPage(req) {
  const { origin, host, 'sec-fetch-site': site } = req.headers;
  return URL.canParse(origin) && new URL(origin).host === host.toLowerCase() && (site ?? 'same-origin') === 'same-origin';
}

/** The visitor pressed Continue. form is the submitted URLSearchParams. */
export function accept(req, res, form, marker, access) {
  const headers = { location: safeNext(form.get('next') ?? '/'), 'cache-control': 'no-store' };
  if (fromOurPage(req) && form.get('owner') === marker) {
    headers['set-cookie'] = [seenCookie(marker, isPublic(access) ? now() : 0)];
    if (ownerChanged(req, marker)) {
      // Not "cookies": that would also clear every other site under the same domain.
      headers['clear-site-data'] = '"cache", "storage"';
      let size = 0;
      for (const c of cookies(appCookies(req.headers.cookie))) {
        const old = `${c.split('=')[0]}=; Path=/; Max-Age=0; Secure`;
        if ((size += old.length + 14) > MAX_CLEARED) break;
        headers['set-cookie'].push(old);
      }
    }
  }
  res.writeHead(303, headers).end();
}

/** The app's response headers, without cookies that pose as ours, plus the marker for a browser that has none yet. */
export function visitorHeaders(req, headers, marker) {
  const out = [];
  for (let i = 0; i < headers.length; i += 2) {
    const ours = headers[i].toLowerCase() === 'set-cookie' && String(headers[i + 1]).trimStart().startsWith(COOKIE_PREFIX);
    if (!ours) out.push(headers[i], headers[i + 1]);
  }
  if (opensPage(req) && !readSeen(req)) out.push('Set-Cookie', seenCookie(marker, 0));
  return out;
}

export const changedPage = page('This address has a new owner', 'Open it in a browser tab first.');
