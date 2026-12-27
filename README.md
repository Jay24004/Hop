# hop

Puts a local port on a public HTTPS address, through your own server.

> **Note:** We do not offer a server to connect to, and hop has none set by default. You host your own.

| | |
|---|---|
| [Using hop](packages/hop-tunnel/README.md) | Commands, `hop.config`, API. npm package `hop-tunnel` |
| [Hosting a server](packages/hop-tunnel-server/README.md) | DNS, certificate, proxy, keys. npm package `hop-tunnel-server` |
| [Our server](docs/our-server.md) | Settings of our own installation. Not published |

## Install from this folder

```sh
npm install
npm run install:hop
```

`npm run build` makes `dist/hop.tgz` and `dist/hop-server.tgz`, which install with `npm install -g ./hop.tgz`.
The code in them is bundled and minified.

## Publish

Raise `version` in `package.json`, then:

```sh
npm test
npm run test:min
npm run build
npm publish ./dist/hop-tunnel
npm publish ./dist/hop-tunnel-server
```

The repository itself is marked private, so only the two built folders can be published.

## Develop

`npm test` needs `openssl` on the PATH. `npm run test:min` runs the same tests on minified code.

| File | Contains |
|---|---|
| `src/server.js` | Routes visitors to tunnels, accepts `hop` clients |
| `src/registry.js` | Live tunnel list and duplicate protection |
| `src/names.js` | Who owns which name |
| `src/visitors.js` | Development tunnel warning and new owner notice |
| `src/requests.js` | Devices waiting for approval |
| `src/secure.js` | Encrypts tunnel traffic with new keys per connection |
| `src/device.js` | Identifies this computer |
| `src/access.js` | Allowed addresses and the code page |
| `src/keys.js` | Stores keys as hashes, with role and expiry |
| `src/client.js` | Connects, reconnects, calls the local app |
| `src/index.js` | The API |
| `src/settings.js` | Saved login and `hop.config` |
| `src/runscript.js` | `hop run` |
| `src/compress.js` | Decides what is safe to compress |
| `src/common.js` | Wire format, described at the top |
| `packages/` | What each npm package contains, and its README |

## License

[Hop Noncommercial License 1.0](LICENSE). Free for noncommercial use. Commercial use, and any use by or for a
government institution, needs prior written permission from [Jay24004](https://github.com/Jay24004).
