import zlib from 'node:zlib';

const TEXT = /^(text\/(?!event-stream)|application\/(javascript|x-javascript|json|xml|wasm|manifest\+json|x-ndjson)\b|image\/svg\+xml|font\/(ttf|otf)\b|application\/[\w.-]+\+(json|xml)\b)/i;
const MIN_SIZE = 1024;
const { constants: z } = zlib;

/** Does this Accept-Encoding header allow the encoding by name? */
function accepts(header, encoding) {
  for (const part of header.toLowerCase().split(',')) {
    const [name, ...params] = part.split(';').map(s => s.trim());
    if (name === encoding) return !params.some(p => /^q=0(\.0*)?$/.test(p));
  }
  return false;
}

/**
 * Pick a lossless encoding for a local response, or null to pass it on untouched.
 * Untouched: anything where a different encoding could be noticed, such as partial
 * content, strong ETags (used for safe updates and resuming), checksums and no-transform.
 * Returns { headers, stream } with headers as a flat [name, value, ...] list.
 */
export function compression(meta, res, headers) {
  const h = res.headers;
  const requested = name => {
    for (let i = 0; i < meta.headers.length; i += 2) if (meta.headers[i].toLowerCase() === name) return meta.headers[i + 1];
    return '';
  };
  if (meta.method === 'HEAD' || res.statusCode !== 200 || requested('range')) return null;
  if (!TEXT.test(h['content-type'] ?? '')) return null;
  if (h['content-encoding'] || h['content-range'] || h['content-md5'] || h.digest || h['content-digest'] || h['repr-digest']) return null;
  if (/no-transform/i.test(h['cache-control'] ?? '')) return null;
  if (h.etag && !h.etag.startsWith('W/')) return null;
  if (h['content-length'] && Number(h['content-length']) < MIN_SIZE) return null;

  const accept = requested('accept-encoding');
  const encoding = ['br', 'gzip'].find(e => accepts(accept, e));
  if (!encoding) return null;

  const out = [];
  for (let i = 0; i < headers.length; i += 2) {
    if (!['content-length', 'accept-ranges'].includes(headers[i].toLowerCase())) out.push(headers[i], headers[i + 1]);
  }
  out.push('Content-Encoding', encoding, 'Vary', 'Accept-Encoding');

  // A response of unknown length may be a live stream: send every piece on at once.
  const live = !h['content-length'];
  const stream = encoding === 'br'
    ? zlib.createBrotliCompress({
      flush: live ? z.BROTLI_OPERATION_FLUSH : z.BROTLI_OPERATION_PROCESS,
      params: { [z.BROTLI_PARAM_QUALITY]: 5, [z.BROTLI_PARAM_SIZE_HINT]: Number(h['content-length'] ?? 0) },
    })
    : zlib.createGzip({ flush: live ? z.Z_SYNC_FLUSH : z.Z_NO_FLUSH });
  return { headers: out, stream };
}
