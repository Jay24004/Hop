// Encrypts everything between the hop client and the server, on top of whatever HTTPS the
// proxy provides, so also on the stretch behind the proxy.
//
// It is TLS with a new key pair on both sides for every connection (X25519), so a recording
// cannot be decrypted later. Nothing is written to disk or used again: a reconnect or a server
// restart starts over. Both sides prove that they know the API key through the starting secret,
// which also mixes in random numbers from both sides, the time, the session and the name.
import crypto from 'node:crypto';
import { Duplex } from 'node:stream';
import tls from 'node:tls';

const OPTIONS = {
  ciphers: 'ECDHE-PSK-CHACHA20-POLY1305', ecdhCurve: 'X25519', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2',
  secureOptions: crypto.constants.SSL_OP_NO_TICKET, // tickets would let a later connection reuse keys
};
const SEED = /^[\w-]{43}\.\d{13}$/;

export const newSeed = () => `${crypto.randomBytes(32).toString('base64url')}.${Date.now()}`;
export const validSeed = s => SEED.test(s ?? '');

/** keyHash is the SHA-256 of the API key in hex: the server stores nothing else. */
export const startingSecret = (keyHash, clientSeed, serverSeed, session, subdomain) =>
  crypto.createHmac('sha256', keyHash).update(['hop tunnel', clientSeed, serverSeed, session, subdomain].join('\n')).digest();

// HTTP/2 in Node stalls when it runs on such a TLS socket directly, so give it an ordinary stream.
function wrap(socket) {
  const stream = Duplex.from({ readable: socket, writable: socket });
  stream.on('error', () => {});
  return stream;
}

/** The server's end. */
export function secureServer(duplex, secret) {
  const socket = tls.connect({ ...OPTIONS, socket: duplex, pskCallback: () => ({ psk: secret, identity: 'hop' }),
    checkServerIdentity: () => undefined }); // the secret identifies the other side, there are no certificates
  socket.on('error', () => duplex.destroy());
  return wrap(socket);
}

/** The client's end. onReady runs once the other side has proven itself. */
export function secureClient(duplex, secret, onReady) {
  const socket = new tls.TLSSocket(duplex, { isServer: true, secureContext: tls.createSecureContext(OPTIONS), pskCallback: () => secret });
  socket.on('error', () => duplex.destroy());
  socket.on('secure', onReady);
  return wrap(socket);
}
