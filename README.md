# hop

Puts a local port on a public HTTPS address. Carries HTTP, HTTPS, WS and WSS.

```text
> hop login <api_key>
✓ Logged in as asha

> hop start 3000 myapp
✓ https://myapp.example.com → http://localhost:3000
GET    / 200 12ms
WS     /live 101 open
```

Anyone who has the URL can open the tunnel.

## Commands

| Command | What it does |
|---|---|
| `hop login [api_key]` | Checks and saves your key. Leave the key out to be asked for it, which keeps it out of shell history. `--server <url>` points it at a different server. |
| `hop start <port> <subdomain>` | Starts a tunnel. Ctrl+C stops it and frees the name. |
| `hop start https://localhost:3000 <subdomain>` | For a local app that uses HTTPS/WSS. Self-signed certificates are fine on localhost. |
| `hop ls` | Lists live tunnels. |

Only one tunnel can use a subdomain at a time; a second one is refused. After a
network drop `hop` reconnects and keeps its name, which the server holds for 30 seconds.

Your app sees requests for `localhost:<port>`, because dev servers such as Vite
reject unknown hosts. The public name is in `X-Forwarded-Host`. Use `--keep-host`
to pass the public name instead.

## Install the client

Needs Node.js 24.9 or newer. From this folder:

```powershell
npm pack
npm install -g ./hop-tunnel-0.1.0.tgz
```

Give the `.tgz` to anyone who needs `hop`. The package is private: npm refuses to
publish it. The server address comes from `hopServer` in `package.json`.

## Set up the server

1. **DNS:** `*.example.com` already points at the server.
2. **Start it:** the compose file joins the existing `internal` Docker network at
   `172.20.0.39`. Copy this folder to the server, set `HOP_RESERVED`, then in it:

   ```sh
   docker compose up -d --build
   docker compose exec hop hop-server key add asha
   ```

3. **Nginx Proxy Manager:** add one proxy host.

   | Field | Value |
   |---|---|
   | Domain names | `*.example.com` |
   | Scheme / host / port | `http` / `172.20.0.39` / `8080` |
   | Websockets support | on |
   | Block common exploits | off (it would filter requests to your apps) |
   | SSL | your `*.example.com` certificate, Force SSL on |
   | Advanced | the lines below |

   ```nginx
   proxy_buffering off;
   proxy_request_buffering off;
   proxy_read_timeout 1h;
   proxy_send_timeout 1h;
   client_max_body_size 0;
   ```

Your other NPM hosts keep working, because exact names win over the wildcard. List
them in `HOP_RESERVED` so nobody starts a tunnel that could never get traffic.

If Cloudflare proxies the DNS record, its upload-size and timeout limits apply too.

Manage keys with `hop-server key add|ls|revoke <name>`. Revoking closes that
person's tunnels within a few seconds.

## Develop

`npm install`, then `npm test` (needs `openssl` on the PATH).

| File | Contains |
|---|---|
| `src/server.js` | Routes visitors to tunnels, accepts `hop` clients |
| `src/registry.js` | Live tunnel list and duplicate protection |
| `src/client.js` | Connects, reconnects, calls the local app |
| `src/common.js` | Wire format, described at the top |
