# hop

Puts an app running on your computer on a public HTTPS address, through a server you control.
Carries HTTP, HTTPS, WS and WSS.

```text
> hop run dev
✓ https://myapp.example.com → http://localhost:5173
  Visitors must enter this code: 7KQM-4TXP-9RWD
```

> **Note:** We do not offer a server to connect to, and hop has none set by default. You need your own, or
> access to one that someone you know runs. To set one up, see [hop-tunnel-server](https://www.npmjs.com/package/hop-tunnel-server).

**Free for noncommercial use. Commercial and government use need written permission**; see [License](#license).

## Start

Needs Node.js 24.9 or newer.

```sh
npm install -g hop-tunnel
hop connect https://hop.example.com
hop start 3000 myapp
```

`hop connect` shows a code and waits until an admin of that server approves your computer with
`hop approve <code>`. Did you just set up the server? Use the command with the key from its log instead:
`hop connect https://hop.example.com <api_key>`.

## Commands

| Command | What it does |
|---|---|
| `hop connect <server>` | Asks for access. `--name <you>` sets your name; without it hop uses your computer's user name. |
| `hop connect <server> <api_key>` | Connects with a key. A key works only on the first device that uses it. |
| `hop login [api_key]` | Changes your key. |
| `hop run <script> [-- args]` | Opens a tunnel and runs `npm run <script>`. They stop together. |
| `hop start <port> <subdomain>` | Opens a tunnel to something already running. Ctrl+C stops it. |
| `hop stop <subdomain>` | Stops a running tunnel from any computer. |
| `hop ls` | Lists live tunnels. |
| `hop names` | Lists the names you own. |
| `hop release <name>` | Gives a name up so others can use it. |
| `hop auth` | Shows your name, role, key expiry and server. |
| `hop devices` | Lists your devices. `hop devices remove <id>` cuts one off. |

For admins:

| Command | What it does |
|---|---|
| `hop requests` | Lists devices waiting for access. |
| `hop approve <code>` | Lets a device in. Options: `--name`, `--admin`, `--expire 30d`. |
| `hop deny <code>` | Refuses it. |
| `hop approve auto` / `manual` | Lets new people in without asking, or not (default). |
| `hop key add\|ls\|revoke` | Makes a key in advance, lists or revokes them. |

`hop help` lists all options.

## hop run and hop.config

Put a `hop.config` next to your `package.json`:

```json
{
  "port": 5173,
  "domain": "myapp"
}
```

Then `hop run dev` is all you need. Your script finds its public address in the `HOP_URL` variable.

| Setting | Meaning | Default |
|---|---|---|
| `port` | Port your app listens on | required |
| `domain` | `myapp`, or in full `myapp.example.com`. Must be on the server you are connected to. | required |
| `access` | Who may open it: `code`, `ip`, `ip+code` or `public` | `code` |
| `allow` | Extra addresses for `ip`, like `["203.0.113.7", "198.51.100.0/24"]` | none |
| `https` | Your app itself uses HTTPS. Self-signed certificates are fine. | `false` |
| `keepHost` | Send your app the public host name instead of `localhost` | `false` |
| `compress` | Compress text on the way | `true` |

- Options such as `--port`, `--domain` and `--access` override the file.
- The file is plain JSON and is safe to commit. It cannot hold a server, key or code.
- `code` makes a new random code each run. Set the `HOP_CODE` environment variable to choose your own.
- **Webhooks need `"access": "public"`**, because they cannot enter a code.
- hop refuses to start if the port is already in use, so it cannot share the wrong app.

## Who can open a tunnel

| | `hop run` | `hop start` |
|---|---|---|
| Visitors enter a code | default | `--private-code <code>` |
| Only your address, and any you list | `"access": "ip"` | `--private "203.0.113.7"` |
| Anyone with the link | `"access": "public"` | default |

Everyone on your internet connection or VPN shares your address, so they get in with `ip` too.

Visitors may see two pages before your app:

- **A development tunnel warning**, on public tunnels, once a week per browser. Webhooks, API calls,
  form posts, embedded pages and WebSockets skip it.
- **A new owner notice**, if the name belonged to someone else when they last visited.

A name is yours from the first time you use it, up to 20 names. Nobody else can take it until you
or an admin releases it.

## API

```js
import { startTunnel, loadConfig } from 'hop-tunnel';

const tunnel = await startTunnel({ port: 3000, domain: 'myapp', access: 'public' });
console.log(tunnel.url); // https://myapp.example.com

tunnel.on('reconnecting', () => console.log('connection lost'));
await tunnel.close();
```

It takes the settings of `hop.config`, so `startTunnel(loadConfig())` works, plus:

| Option | Meaning |
|---|---|
| `code` | The code visitors enter. Random if left out; read it from `tunnel.code`. |
| `server`, `key` | Give both, or neither to use your `hop connect` login. |
| `signal` | An `AbortSignal` that stops the tunnel. |
| `log` | Function that receives each log line. |

A tunnel has `url`, `subdomain`, `target`, `code`, `close()` and `closed`, a promise that resolves when it
is over, with an error unless you closed it. Events: `connected`, `reconnecting`, `log`, `close`.

In CI, or anywhere the disk is not kept, set the `HOP_DEVICE` environment variable to a fixed secret text.
It stands in for the computer the key belongs to.

## Encryption

- Visitors reach the server over HTTPS.
- Between the server and hop, tunnel traffic is encrypted a second time. Both sides make new random
  keys for every connection, keep them in memory only and never use them again. A reconnect or server restart makes new ones.
- The last step, from hop to your app, stays inside your computer.
- The server has to read requests to pass them on, so whoever runs it can see the traffic.

## Good to know

- After a network drop hop reconnects and keeps its name.
- Your app sees `Host: localhost:<port>`, because dev servers reject unknown hosts. The public name is
  in `X-Forwarded-Host`.
- A tunnel shares everything on that port. Dev servers can expose source code.
- Your key is saved in your user config folder.

## License

Hop Noncommercial License 1.0: free to use, change and share for noncommercial purposes. **Any commercial use, and
any use by or for a government institution, needs prior written permission** from
[Jay24004](https://github.com/Jay24004). The full terms are in the `LICENSE` file.
