# hop: design

Status: approved by the go-ahead to build the first version, with Node.js instead of Go as asked. "Requested" marks what was asked for; everything else is a proposal.

## Intent

A fast, simple CLI that puts a local port on a public `https://<subdomain>.<domain>`.
Assumed purpose (not confirmed): showing and testing locally running apps, including webhooks, without deploying them.

**Requested**

- Carries HTTP, HTTPS, WS and WSS.
- Two main commands: log in with an API key, and start a tunnel from a local port to a subdomain.
- A short, memorable command name.
- Works with the existing Nginx Proxy Manager (NPM) and `*.<domain>` Cloudflare certificate.
- The server tracks live tunnels and prevents duplicate connections.

**Not in v1:** raw TCP/UDP, web dashboard, custom domains, saved request history.

**It has failed if** a dropped network forces someone to restart `hop`, if two people can end up sharing one subdomain, or if a new tunnel needs any change in NPM.

## Commands

| Command | What it does |
|---|---|
| `hop login <api_key>` | Checks the key with the server, then saves it. Without a key it prompts, which keeps the key out of shell history. |
| `hop start <port> <subdomain>` | Starts the tunnel and prints each request. Ctrl+C stops it. |
| `hop start https://localhost:3000 <subdomain>` | Same, for a local app that itself uses HTTPS/WSS. Self-signed certificates are accepted for loopback addresses only. |
| `hop ls` | Lists live tunnels. |

`key add --name <name> [--admin] [--expire <when>]`, `key ls` and `key revoke --name <name>` work as `hop key ...` for admin keys, and as `hop-server key ...` on the server.

## Approaches considered

1. **Own client and server over one WSS connection (proposed).** Goes through NPM on port 443, so there are no extra ports or certificates. We own the code.
2. **Wrap `frp`.** Mature and supports TCP/UDP, but its commands and config files would have to be hidden, and per-person keys and the live list added around it.
3. **SSH reverse tunnels.** Little code, but needs another open port, handles reconnects poorly, and gives no request log.

## How it works

```text
browser --https/wss--> NPM (TLS, *.domain) --http/ws--> hop-server
                                                            |
                          one outbound WSS connection, many streams
                                                            |
                                               hop on the laptop --> localhost:3000
```

- `hop` connects to `wss://hop.<domain>/_hop/connect` with its key in the `Authorization` header.
- The connection is multiplexed with HTTP/2. Each visitor request gets its own stream, so a slow download does not hold up other requests.
- The server picks the tunnel from the `Host` header. Bodies are streamed, never buffered whole.
- The local app receives `Host: localhost:<port>`, because dev servers such as Vite reject unknown hosts. The public name is sent as `X-Forwarded-Host`, with `X-Forwarded-Proto` and `X-Forwarded-For`. `--keep-host` passes the public host instead.

## Live tunnels and duplicates

The server keeps an in-memory list with one entry per subdomain: owner, start time, state (`live` or `reconnecting`), requests open now, and total requests.

```text
> hop ls
SUBDOMAIN  OWNER   STATE         UP      OPEN  REQUESTS
myapp      vikram  live          2h 14m  3     1,208
ems-test   asha    reconnecting  11m     0     96
```

Each running `hop start` creates a random session ID. Claiming a name is one atomic step, so two simultaneous starts cannot both win.

| Situation | Result |
|---|---|
| Name is free | Claimed. |
| Name is live, different session (even the same person) | Refused: `myapp is already in use by vikram (up 2h 14m)`. The existing tunnel is untouched. |
| Same session reconnects after a network drop | Takes its name back and the old connection is closed. This is never treated as a duplicate. |
| Connection drops | Name is held for that session for 30 seconds, then freed. |
| Ctrl+C | Name is freed immediately. |
| Laptop sleeps or crashes | Missed heartbeats are noticed within 45 seconds, then the 30-second hold applies. |
| Server restarts | The list starts empty and clients reclaim their names when they reconnect. If someone else got there first, the client exits with the "in use" error. |

One person may run several tunnels as long as the subdomains differ.

## Rules and errors

- Subdomain: one DNS label, lowercase letters, digits and inner hyphens, at most 63 characters.
- Reserved names: `hop`, `www`, plus a configurable list. Existing NPM hostnames go there, because their exact entries take the traffic before the wildcard does.
- Reconnect: retry after 1 second, doubling up to 15 seconds, with jitter. A revoked key or taken name stops retrying and exits non-zero.
- No tunnel for that name: a plain "tunnel offline" page, status 503.
- Tunnel up but local app down: "nothing is answering on localhost:3000", status 502. The tunnel stays up.
- Open requests and WebSockets end when the tunnel connection drops; new ones work after it reconnects.

## Keys

- One per person: 32 random bytes, shown once. Only a SHA-256 hash is stored, in a JSON file on a Docker volume.
- A key may be an admin key, which can manage keys over the API, and may have an expiry. Requested after the first version.
- The client package contains no server or key-making code.
- Revoking a key, or its expiry, closes that person's tunnels within 5 seconds.
- The client saves its key in the user's config folder, readable only by that user where the OS supports file modes.
- Keys never appear in logs or URLs. Any key holder can see every tunnel in `hop ls`.
- Tunnel URLs are public to anyone who has them, unless the tunnel is private.

## Private tunnels (requested after the first version)

- `--private [addresses]`: the server admits only the client's own address plus those listed. `--private-code`: a code page first. Together, both are required.
- Enforced on the server. The server confirms what it enforces; without that confirmation the client shares nothing.
- The visitor's address is the last `X-Forwarded-For` entry, the one NPM adds. If the client itself appears as an internal address, `--private` is refused: on 2026-12-13 the live server saw every visitor as 172.20.0.1.

## Compression

- Text responses are compressed losslessly by the client when the browser accepts it. Anything where that could be noticed passes through untouched.

## Server setup

- One Docker container on NPM's Docker network. Its port is not published to the internet, because the server trusts NPM's forwarded headers.
- One NPM proxy host for `*.<domain>` using the existing certificate, WebSockets on, buffering off, read/send timeouts of one hour. NPM's default would cut quiet WebSockets after about a minute.
- A wildcard DNS record for `*.<domain>` pointing at the server. A wildcard certificate does not create this record.
- If that record is proxied by Cloudflare, Cloudflare's upload-size and timeout limits also apply.
- Settings: domain, listen port, key file path, reserved names.

## Build and test

- Node.js (24.9 or newer), one package, two programs: `hop` and `hop-server`. The only dependency is `ws`. The client is installed with npm.
- The server address is given once with `hop login --server`; `HOP_SERVER` overrides it.
- Tests run a real server, client and local app together and cover HTTP, streaming, large uploads, WS echo, local HTTPS/WSS, simultaneous claims, reconnect takeover, the 30-second hold, key revocation, and local app down.
- A final check runs through a real NPM container with a throwaway certificate before touching the live server.

## Deployment

- Domain `example.com`; `*.example.com` already points at the server.
- Docker network `internal` (172.20.0.0/24). hop uses `172.20.0.39`, outside the automatic range (.128 and up).
- The NPM proxy host is added by hand. Existing subdomains go in the `HOP_RESERVED` file, mounted into the container.
