# hop-tunnel

**Share an app running on your computer at a public HTTPS address, through a server you control.**

```text
> hop run dev
✓ https://myapp.example.com → http://localhost:5173
  Visitors must enter this code: 7KQM-4TXP-9RWD
```

Use it to show work in progress, receive webhooks, or test on a phone without deploying anything.

- **One command** starts your dev script and its tunnel, and ends both together
- **Locked by default** with `hop run`: visitors need a code
- **HTTP, HTTPS, WebSocket**, streaming and large uploads
- **Reconnects by itself** and keeps its address
- **Encrypted** between hop and the server with new keys for every connection
- **Command line and Node.js API**, with TypeScript types

> **Note:** We do not offer a server to connect to, and hop has none set by default. You need your own, or
> access to one that someone you know runs. To set one up, see
> [hop-tunnel-server](https://www.npmjs.com/package/hop-tunnel-server).

**Free for noncommercial use. Commercial and government use need written permission**; see [License](#license).

## Contents

[Quick start](#quick-start) · [hop run](#hop-run) · [hop.config](#hopconfig) · [Who can open a tunnel](#who-can-open-a-tunnel) ·
[Webhooks](#webhooks) · [Commands](#commands) · [Node.js API](#nodejs-api) · [CI](#ci) · [Security](#security) ·
[Problems](#problems) · [License](#license)

## Quick start

Needs [Node.js](https://nodejs.org) 24.9 or newer, on Windows, macOS or Linux.

**1. Install**

```sh
npm install -g hop-tunnel
```

**2. Connect to a hop server**, once per computer

```sh
hop connect https://hop.example.com
```

hop shows a code and waits. An admin of that server lets you in with `hop approve <code>`.
Did you just set up the server yourself? Then use the command from its log, which includes a key.

**3. Share something**

```sh
hop start 3000 myapp
```

Whatever runs on port 3000 is now at `https://myapp.example.com`. Ctrl+C stops it. With `hop start` anyone
who has the link can open it, unless you [lock it](#who-can-open-a-tunnel).

## hop run

Put a file named `hop.config` next to your `package.json`:

```json
{
  "port": 5173,
  "domain": "myapp"
}
```

Then:

```sh
hop run dev
```

This opens the tunnel and runs `npm run dev`. Anything after `--` goes to your script: `hop run dev -- --debug`.

- Your script gets its public address in the `HOP_URL` environment variable.
- If the script ends or the tunnel is stopped, the other one ends too. hop passes on the script's exit code.
- If the port is already in use, hop does not start, so it cannot share the wrong app.

Use the port your app really listens on. Common defaults: Vite 5173, Next.js 3000, Angular 4200, Astro 4321. Some
tools move to another port when theirs is taken; Vite's `--strictPort` prevents that.

## hop.config

| Setting | Meaning | Default |
|---|---|---|
| `port` | Port your app listens on | required |
| `domain` | `myapp`, or in full `myapp.example.com`. Must be on the server you are connected to. | required |
| `access` | Who may open it: `code`, `ip`, `ip+code` or `public` | `code` |
| `allow` | Extra addresses for `ip`, like `["203.0.113.7", "198.51.100.0/24"]` | none |
| `https` | Your app itself uses HTTPS. Self-signed certificates are fine. | `false` |
| `keepHost` | Send your app the public host name instead of `localhost` | `false` |
| `compress` | Compress text such as HTML, JavaScript and JSON on the way | `true` |

Command-line options override the file: `--port`, `--domain`, `--access`, `--https`, `--keep-host`, `--no-compress`.

The file is plain JSON, never runs code and is safe to commit. It cannot contain a server, key or code.

## Who can open a tunnel

| | `hop run` | `hop start` |
|---|---|---|
| Visitors enter a code | default | `--private-code <code>` |
| Only your address, and any you list | `"access": "ip"` | `--private "203.0.113.7"` |
| Both | `"access": "ip+code"` | both options |
| Anyone with the link | `"access": "public"` | default |

- `hop run` makes a new code each time. Set the `HOP_CODE` environment variable to choose your own, 6 to 128 characters.
- Everyone on your internet connection or VPN shares your address, so they get in with `ip` too.
- The server does the checking. Refused visitors never reach your computer.

**What visitors may see before your app**

- *A development tunnel warning*, on public tunnels, once a week per browser. Webhooks, API calls, form posts,
  embedded pages and WebSockets skip it.
- *A new owner notice*, if the name belonged to someone else when they last visited.

**Names.** A name is yours from the first time you use it, also while your tunnel is off. You can have 20. Give one up
with `hop release <name>`.

## Webhooks

Other services cannot enter a code, so make the tunnel public:

```json
{ "port": 3000, "domain": "myapp", "access": "public" }
```

Enter `https://myapp.example.com/your/path` at the service. The address stays the same every time you run hop. Check the
signature of incoming webhooks in your app, as you would in production.

## Commands

| Command | What it does |
|---|---|
| `hop connect <server>` | Asks for access. `--name <you>` sets your name; the default is your computer's user name. |
| `hop connect <server> <api_key>` | Connects with a key. A key works only on the first device that uses it. |
| `hop login [api_key]` | Changes your key. |
| `hop run <script> [-- args]` | Opens a tunnel and runs an npm script. |
| `hop start <port> <name>` | Opens a tunnel to something already running. Also takes `https://localhost:3000`. |
| `hop stop <name>` | Stops a running tunnel, from any of your devices. |
| `hop ls` | Lists live tunnels of everyone on the server. |
| `hop names` | Lists the names you own. |
| `hop release <name>` | Gives a name up so others can use it. |
| `hop auth` | Shows your name, role, key expiry and server. |
| `hop devices` | Lists your devices. `hop devices remove <id>` cuts one off. |
| `hop help` | Shows all commands and options. |

For admins of a server:

| Command | What it does |
|---|---|
| `hop requests` | Lists devices waiting for access. |
| `hop approve <code>` | Lets a device in. Options: `--name <name>`, `--admin`, `--expire 30d`. |
| `hop deny <code>` | Refuses it. |
| `hop approve auto` / `manual` | Lets new people in without asking, or not (default). |
| `hop key add --name <name>` | Makes a key in advance. Options: `--admin`, `--expire 30d`. |
| `hop key ls`, `hop key revoke --name <name>` | Lists or revokes keys. |

Admins can also stop anyone's tunnel, release anyone's name and remove anyone's device.

## Node.js API

```sh
npm install --save-dev hop-tunnel
```

```js
import http from 'node:http';
import { startTunnel } from 'hop-tunnel';

const app = http.createServer((req, res) => res.end('Hello from my computer'));

app.listen(3000, async () => {
  const tunnel = await startTunnel({ port: 3000, domain: 'myapp' });
  console.log(`${tunnel.url} code: ${tunnel.code}`);

  process.once('SIGINT', async () => {
    await tunnel.close();
    process.exit();
  });
});
```

`startTunnel(options)` resolves once the tunnel is live and rejects if it cannot be opened. It takes every
[hop.config](#hopconfig) setting, plus:

| Option | Meaning |
|---|---|
| `code` | The code visitors enter. Random if left out. |
| `server`, `key` | Give both, or neither to use your `hop connect` login. |
| `signal` | An `AbortSignal` that stops the tunnel. |
| `log` | Function that receives each log line. |

The tunnel it returns:

| Member | Meaning |
|---|---|
| `url` | Public address |
| `code` | What visitors must enter, or `null` |
| `subdomain`, `target` | The name, and the local address |
| `close()` | Stops it. Resolves when it is down. |
| `closed` | Promise that resolves when the tunnel is over, with an error unless it was closed on purpose |
| Events | `connected` (url), `reconnecting`, `log` (line), `close` (error or undefined) |

`loadConfig(folder)` reads a `hop.config`, so `startTunnel(loadConfig())` uses the project's settings.

The package is an ES module.

## CI

Have an admin make a key with `hop key add --name ci --expire 90d`. A key belongs to the first computer that uses it, and
CI machines are new every time, so also set `HOP_DEVICE` to a fixed secret text of your own. Store both as secrets:

```sh
hop connect https://hop.example.com "$HOP_KEY"    # with HOP_DEVICE set
hop run dev
```

## Environment variables

| Name | Meaning |
|---|---|
| `HOP_CODE` | Code for `hop run`, instead of a random one |
| `HOP_DEVICE` | Fixed secret that stands in for this computer, for CI |
| `HOP_CONFIG_DIR` | Where the login is kept. Default: `%APPDATA%\hop` on Windows, `~/.config/hop` elsewhere |
| `HOP_SERVER` | Uses this server instead of the saved one, for commands only |
| `HOP_URL` | Set by `hop run` for your script |

## Security

- Visitors reach the server over HTTPS. From there to hop, traffic is encrypted again: both sides make new
  random keys for every connection, keep them in memory only and never use them again.
- **Whoever runs the server can see the traffic**, because it has to read requests to pass them on.
- The last step, from hop to your app, stays inside your computer.
- **A tunnel shares everything on that port.** Dev servers can expose source code, so prefer a code or address rule.
- Your key is saved on your computer in a file only you can read, where the system supports that. Lost a computer? Run
  `hop devices remove <id>` from another one.
- Request logs leave out everything after `?`, which often holds secrets.

## Good to know

- Your app sees `Host: localhost:<port>`, because many dev servers reject unknown hosts. The public name is in
  `X-Forwarded-Host`, the visitor's address in `X-Forwarded-For`.
- Only HTTP and WebSocket work. Databases, SSH, games and other raw TCP or UDP do not.
- One tunnel per name at a time.

## Problems

| Message | What to do |
|---|---|
| `not connected to a server` | Run `hop connect <server>`. |
| `there is no hop server at ...` | Check the address. It usually starts with `https://hop.` |
| `this key belongs to another device` | Run `hop connect <server>` without a key to ask for access. |
| `nobody approved this device in time` | Requests last ten minutes. Run `hop connect` again when an admin is around. |
| `port 5173 is already in use` | Stop the other program, or change `port`. For an app that already runs, use `hop start`. |
| `myapp belongs to ...` | Someone else owns the name. Pick another, or ask them to release it. |
| Page says "Local app not answering" | The tunnel works, but nothing answers on that port. Is your app running, on this port? |
| `--private cannot work here` | The server cannot see real visitor addresses. Use a code, or ask its admin. |
| `is WebSockets support on in the proxy?` | A setting on the server's proxy. Ask its admin. |

## Source and help

The code is on [GitHub](https://github.com/Jay24004/Hop). Report bugs and ask questions in the [issues](https://github.com/Jay24004/Hop/issues), with your version
(`hop version`) and the steps that lead to the problem. Never post keys or codes.

## License

Hop Noncommercial License 1.0: free to use, change and share for noncommercial purposes. **Any commercial use, and
any use by or for a government institution, needs prior written permission** from
[Jay24004](https://github.com/Jay24004). To ask, [open an issue](https://github.com/Jay24004/Hop/issues). The full terms are in the `LICENSE` file.
