# hop

[![Test](https://github.com/Jay24004/Hop/actions/workflows/test.yml/badge.svg)](https://github.com/Jay24004/Hop/actions/workflows/test.yml)
[![npm: hop-tunnel](https://img.shields.io/npm/v/hop-tunnel?label=hop-tunnel)](https://www.npmjs.com/package/hop-tunnel)
[![npm: hop-tunnel-server](https://img.shields.io/npm/v/hop-tunnel-server?label=hop-tunnel-server)](https://www.npmjs.com/package/hop-tunnel-server)

**Share an app running on your computer at a public HTTPS address, through your own server.**

```text
> hop run dev
✓ https://myapp.example.com → http://localhost:5173
  Visitors must enter this code: 7KQM-4TXP-9RWD
```

- **One command** runs your dev script and its tunnel together
- **HTTP, HTTPS and WebSocket**, with streaming and large uploads
- **You decide who gets in:** devices need approval, tunnels can need a code or a known address
- **Names stay yours**, so nobody can take over your address and its visitors
- **Encrypted** between hop and the server with new keys for every connection
- **Small:** one dependency, no database

> **Note:** We do not offer a server to connect to, and hop has none set by default. You host your own.

## Get started

**Someone gave you a server address?** Needs Node.js 24.9 or newer.

```sh
npm install -g hop-tunnel
hop connect https://hop.example.com    # an admin approves you
hop start 3000 myapp
```

**Want your own server?** You need a domain, a wildcard certificate and a machine with a public address. Follow the
[server guide](packages/hop-tunnel-server/README.md).

## Documentation

| Guide | Covers |
|---|---|
| [Using hop](packages/hop-tunnel/README.md) | Commands, `hop.config`, webhooks, Node.js API, CI, common problems |
| [Hosting a server](packages/hop-tunnel-server/README.md) | DNS, certificate, Docker or systemd, proxy, approving people, backups |

## How it works

```text
visitor ──https──> your proxy ──> hop-server <══encrypted══ hop on your computer ──> localhost:3000
```

1. `hop` opens one outgoing connection to your server, so you need no open port or router setup at home.
2. The server sees which name a visitor asks for and passes the request through that connection.
3. `hop` calls your local app and sends the answer back. Many requests share the connection without waiting for each other.

Whoever runs the server can see the traffic, because it has to read requests to pass them on. More under
[security for users](packages/hop-tunnel/README.md#security) and
[for hosts](packages/hop-tunnel-server/README.md#security).

## Develop

```sh
npm install
npm test             # needs openssl on the PATH
npm run install:hop  # installs hop from this folder
```

| File | Contains |
|---|---|
| `src/client.js` | Connects, reconnects, calls the local app |
| `src/runscript.js`, `src/settings.js` | `hop run`, the saved login and `hop.config` |
| `src/index.js` | The Node.js API |
| `src/server.js` | Routes visitors to tunnels, accepts `hop` clients |
| `src/registry.js`, `src/names.js` | Live tunnels, and who owns which name |
| `src/keys.js`, `src/requests.js`, `src/device.js` | Keys, devices waiting for approval, identifying a computer |
| `src/access.js`, `src/visitors.js` | Code page, allowed addresses, warning and new owner notice |
| `src/secure.js` | Encrypts tunnel traffic |
| `src/compress.js` | Decides what is safe to compress |
| `src/common.js` | Wire format, described at the top |
| `packages/` | What each npm package contains, and its README |

To run the server from this folder with Docker, put `HOP_DOMAIN=example.com` in a file named `.env` and run
`docker compose up -d --build`.

To publish, raise `version` in `package.json`, then:

```sh
npm test
npm run build
npm publish ./dist/hop-tunnel-server
npm publish ./dist/hop-tunnel
```

## Help

Report bugs and ask questions in the [issues](https://github.com/Jay24004/Hop/issues). Never post keys or codes.

## License

[Hop Noncommercial License 1.0](LICENSE). Free for noncommercial use. **Commercial use, and any use by or for a
government institution, needs prior written permission** from [Jay24004](https://github.com/Jay24004). To ask,
[open an issue](https://github.com/Jay24004/Hop/issues).
