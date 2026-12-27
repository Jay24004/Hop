# hop-tunnel-server

**The self-hosted server for [hop-tunnel](https://www.npmjs.com/package/hop-tunnel).** Run it on your own machine and
domain, and apps on your computer get public addresses like `https://myapp.example.com`.

- **One wildcard domain**, no setup per tunnel
- **You decide who gets in:** new devices wait for your approval
- **Names stay with their owner**, so nobody can take over an address and its visitors
- **Tunnel traffic is encrypted** with new keys for every connection
- **No database:** three small JSON files
- Runs with Docker or plain Node.js, behind nginx, Nginx Proxy Manager or Caddy

> **Note:** We do not offer a ready-made server. You host this one yourself, and `hop` connects only to the server
> you give it.

**Free for noncommercial use. Commercial and government use need written permission**; see [License](#license).

## Contents

[What you need](#what-you-need) · Setup: [DNS](#1-dns), [certificate](#2-certificate), [server](#3-run-the-server),
[proxy](#4-proxy), [connect](#5-connect), [let others in](#6-let-others-in) · [Settings](#settings) ·
[Keys and names](#keys-and-names) · [Update and back up](#update-and-back-up) · [Security](#security) ·
[Problems](#problems) · [License](#license)

## What you need

- A server with a public address, and Node.js 24.9 or newer or Docker.
- A domain, here `example.com`. A subdomain such as `dev.example.com` works too, and is the better
  choice if your main domain has a website with logins: tunnelled apps can set cookies for the whole domain.
- A proxy in front that handles HTTPS, such as nginx or Caddy, with a **wildcard certificate**.

```text
visitor ──https──> nginx ──http──> hop-server <──wss── hop on your computer ──> localhost:3000
```

## 1. DNS

Add a wildcard record that points at your server: `*.example.com  A  <server address>`.
Clients connect to `hop.example.com`, which the wildcard covers.

## 2. Certificate

It must cover `*.example.com`. Let's Encrypt issues wildcard certificates only through a DNS check, for example:

```sh
sudo certbot certonly --manual --preferred-challenges dns -d '*.example.com'
```

Use the certbot plugin of your DNS provider instead of `--manual` to have it renew by itself.

## 3. Run the server

### With Docker

`Dockerfile`:

```dockerfile
FROM node:24-alpine
RUN npm install -g hop-tunnel-server && mkdir /data && chown node:node /data
USER node
VOLUME /data
CMD ["hop-server"]
```

`docker-compose.yml`:

```yaml
services:
  hop:
    build: .
    init: true
    restart: unless-stopped
    environment:
      HOP_DOMAIN: example.com
    volumes:
      - hop-data:/data
    ports:
      - "127.0.0.1:8080:8080"   # only the proxy on this machine may reach it

volumes:
  hop-data:
```

```sh
docker compose up -d --build
docker compose logs hop
```

### With systemd

```sh
sudo npm install -g hop-tunnel-server
sudo useradd --system hop
```

`/etc/systemd/system/hop-server.service`:

```ini
[Unit]
After=network-online.target
Wants=network-online.target

[Service]
User=hop
StateDirectory=hop
Environment=HOP_DOMAIN=example.com HOP_HOST=127.0.0.1 HOP_KEYS=/var/lib/hop/keys.json
ExecStart=/usr/bin/env hop-server
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl enable --now hop-server
sudo journalctl -u hop-server
```

## 4. Proxy

### nginx

```nginx
map $http_upgrade $hop_connection {
  default upgrade;
  ''      '';
}

server {
  listen 443 ssl;
  server_name *.example.com;
  ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

  client_max_body_size 0;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $hop_connection;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
  }
}
```

### Nginx Proxy Manager

Add a proxy host for `*.example.com`, WebSockets support on, "Block common exploits"
off, and the last five settings above (`client_max_body_size` and the `proxy_buffering` to
`proxy_send_timeout` lines) under Advanced.

### Caddy

With the certificate from step 2:

```caddyfile
*.example.com {
	tls /etc/letsencrypt/live/example.com/fullchain.pem /etc/letsencrypt/live/example.com/privkey.pem
	reverse_proxy 127.0.0.1:8080
}
```

Caddy's own user must be able to read both files.

### Other sites on the same domain

Sites with their own exact name in the proxy keep working. List those names in the `HOP_RESERVED` file, see
[Settings](#settings), so nobody starts a tunnel that could never get traffic.

## 5. Connect

The first start prints an admin key, **once**, as a command to copy:

```text
hop connect https://hop.example.com hop_...
```

Run it on your own computer after `npm install -g hop-tunnel`, then try `hop start 3000 myapp`.

The key works only on the first device that uses it, so use it soon; after that the copy in the log is worthless.

## 6. Let others in

They run `hop connect https://hop.example.com` and get a code. You see and answer it from your computer:

```text
> hop requests
CODE       NAME  DEVICE   ADDRESS       WAITING  NAME IS
K7QM-4TXP  ravi  RAVI-PC  203.0.113.20  12s      new

> hop approve K7QM-4TXP
```

- Compare the code with the one they see. A request disappears after ten minutes.
- If the name is in use already, hop asks you to add `--name`: approving gives that device the person's names.
- `--admin` makes them an admin, `--expire 30d` limits their access.
- `hop devices` lists everyone's devices, `hop devices remove <id>` cuts one off.
- `hop approve auto` lets new people in without asking. **Anyone who finds your server can then publish under
  your domain**, so use it only on a private network or for a short time. `hop approve manual` turns it off.

Lost your only admin device? Make a new key on the server with `hop-server key add --name yourname2 --admin`.

## Settings

Environment variables:

| Name | Meaning | Default |
|---|---|---|
| `HOP_DOMAIN` | Your domain | required |
| `HOP_PORT` | Port to listen on | `8080` |
| `HOP_HOST` | Address to listen on | all |
| `HOP_KEYS` | Key file. `names.json` and `approval.json` are kept next to it. Back them up. | `/data/keys.json` |
| `HOP_RESERVED` | File with subdomains nobody may use, one per line. Restart after editing. | none |
| `HOP_TRUST_LAN` | `1` allows address rules with internal addresses, for servers used only inside a LAN | off |

Example of a `HOP_RESERVED` file (`hop` and `www` are always reserved):

```text
# already used by other sites
mail
blog
```

## Keys and names

Approving devices is usually all you need. Admins can also make a key in advance, for example for CI:

```sh
hop key add --name ci --expire 30d
hop key ls
hop key revoke --name ci     # removes all devices with that name
```

On the server the same commands start with `hop-server key`: `docker compose exec hop hop-server key ls`, or
`sudo -u hop HOP_KEYS=/var/lib/hop/keys.json hop-server key ls`.

A subdomain belongs to the first person who uses it. A revoked key's names stay taken until an admin runs
`hop release <name>`; `hop names` shows an admin everyone's. Names go by the key's name, so give a
new person a new name.

## Update and back up

Tunnels reconnect by themselves after a restart. **Update the clients too** when a new version says so.

```sh
# Docker
docker compose build --no-cache && docker compose up -d

# systemd
sudo npm install -g hop-tunnel-server@latest && sudo systemctl restart hop-server
```

Everything worth keeping is in the folder of `HOP_KEYS`:

| File | Contains |
|---|---|
| `keys.json` | Who has access. Keys are stored only as hashes. |
| `names.json` | Who owns which name |
| `approval.json` | Whether approval is automatic |

With Docker, `docker compose cp hop:/data ./hop-backup` copies them out.

## Security

- **Never open port 8080 to the internet.** The server has no HTTPS of its own and trusts the
  proxy's `X-Forwarded-For`.
- That header must hold real visitor addresses, or `ip` access is refused. Some Docker setups replace them
  with an internal one; running the proxy with host networking is one way around that.
- Only approve people you trust: they can publish content under your domain.
- Keys are stored as hashes. Removing a device closes its tunnels within seconds.
- Tunnel traffic between hop and the server is encrypted with new keys for every connection, also between the
  proxy and the server. Visitors' requests and commands such as `hop ls` rely on the proxy's HTTPS, so keep the proxy on
  the same machine or private network.
- You, as the operator, can see the traffic that passes through.
- Limits of a CDN in front, such as Cloudflare's upload size, apply too.

## Problems

First check `https://hop.example.com/healthz`. It answers `{"ok":true}` when DNS, certificate, proxy and server all work.

| What you see | What to do |
|---|---|
| Browser warns about the certificate | It must cover `*.example.com`; one for `example.com` alone is not enough. |
| `502` or `504` from the proxy | The server is not running, or the proxy points at the wrong address. Look at the server's log. |
| `is WebSockets support on in the proxy?` | Forward the `Upgrade` and `Connection` headers as in the nginx example. |
| `the server sees you as 172...` with `--private` | The proxy passes an internal address in `X-Forwarded-For`. See [Security](#security). |
| WebSockets drop after about a minute | Raise `proxy_read_timeout` and `proxy_send_timeout`. |
| Large uploads fail | Set `client_max_body_size 0`, and check the limits of any CDN in front. |
| `set HOP_DOMAIN to your domain` | The setting is missing or has a typing mistake. |
| No admin key in the log | It is printed only on the very first start. Make one with `hop-server key add --name <you> --admin`. |

## Source and help

The code is on [GitHub](https://github.com/Jay24004/Hop). Report bugs and ask questions in the [issues](https://github.com/Jay24004/Hop/issues), with your version
(`npm ls -g hop-tunnel-server`) and the steps that lead to the problem. Never post keys or codes.

## License

Hop Noncommercial License 1.0: free to use, change and share for noncommercial purposes. **Any commercial use, and
any use by or for a government institution, needs prior written permission** from
[Jay24004](https://github.com/Jay24004). To ask, [open an issue](https://github.com/Jay24004/Hop/issues). The full terms are in the `LICENSE` file.
