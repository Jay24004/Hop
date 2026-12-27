# hop run, name ownership, visitor notices and npm: design

Status: approved 2026-12-27. Parts marked (call) are the builder's own decisions.

## Intent

Share a project with one command, expose less by accident, and let other people run hop on
their own server. Assumed purpose: everyday development and webhook testing.

## hop run

`hop run <script> [-- args]` opens the tunnel, then runs `npm run <script>`.

- Settings come from `hop.config` next to the nearest `package.json`; options override it.
- Refuses to start if the port is already in use. If the tunnel cannot open, the script does not start.
- The script gets `HOP_URL`. Ctrl+C stops both; when either ends for good, so does the other. The script's exit code is passed on.
- Locked with a new random code each run, unless told otherwise. `HOP_CODE` sets a fixed one.
- `hop start` keeps its public default.

## hop.config

Plain JSON, never executed: `port`, `domain`, `access` (`code`, `ip`, `ip+code`, `public`), `allow`, `https`, `keepHost`, `compress`.
`domain` is `myapp` or `myapp.<server domain>`. Unknown settings are errors. Server, key and code are
refused: the file arrives with cloned repositories and must not be able to redirect the API key.

## API

`import { startTunnel, loadConfig } from 'hop-tunnel'`. Same settings as `hop.config`, locked by default.
Gives `url`, `code`, events and `close()`. Uses the saved login, but never sends the saved key to a
different server, and ignores `HOP_SERVER` (call: a project's own .env could set it).

## hop connect

- No server is built in, in any build. `hop connect <server>` checks that a hop server answers and asks for access.
- The first server start prints an admin key once, for `hop connect <server> <key>`.
- Connecting to a different server replaces the saved key, so a key never goes to a server it was not made for.
- Until then every command says to run `hop connect`. Existing saved logins keep working.

## Devices (requested during the build)

- A key works only on the first device that uses it. Other devices run `hop connect <server>` and wait for `hop approve <code>`.
- The device makes its own key and sends only hashes. Requests live in memory for ten minutes.
- `hop approve auto` skips the wait for new names only, never as admin (call: otherwise anyone could take over a person's names).
- A name already in use needs `--name` when approving (call).
- `hop devices` lists, `hop devices remove <id>` cuts off.

## Encryption (requested during the build)

- Tunnel traffic runs in TLS with new X25519 keys on both sides per connection, memory only, no resumption, inside the WebSocket.
- The starting secret mixes the API key's hash, random numbers from both sides, time, session and name. No weather: the
  operating system's random numbers are unpredictable, weather is public (call).
- Clients without it are refused, so nothing falls back to unencrypted.
- The server can read visitor traffic: browsers cannot hold a tunnel key.

## Addresses without a tunnel

A plain 404 that does not mention tunnels. While a tunnel reconnects: 503, try again.

## Name ownership

- A name belongs to the first person (key name) who uses it, across restarts. 20 per person.
- `hop release <name>` frees it, for its owner or an admin, when no tunnel is running on it.
- `hop names` lists your names; admins see all (call: needed to know what to release).
- A revoked key's names stay taken until an admin releases them (call).

## Visitor notices

- Cookie `__Host-hop-seen`, HttpOnly, holds a per-name random-looking owner marker and when the warning was accepted.
  The app never receives it and cannot set it.
- Marker of another owner: every request from that browser is held until Continue. Continue clears the
  site's storage and cache and the cookies sent with it. `Clear-Site-Data: "cookies"` is not used: it would clear every sibling subdomain.
- Public tunnel, page opened directly: a warning, once per 7 days, browser and name. Webhooks, API calls,
  WebSockets, embedded pages and form posts go through. No setting turns it off.
- Continue only counts when it comes from the page itself, so another site cannot skip the warning.

## npm and licence

- Two packages: `hop-tunnel` (client and API) and `hop-tunnel-server`. The client contains no server or key-making code.
- Neither contains this deployment's domain, addresses or reserved names.
- The repository root stays `private`, so only the built folders can be published.
- Hop Noncommercial License 1.0, based on PolyForm Noncommercial 1.0.0; commercial and government use need written permission.
- READMEs cover self-hosting: DNS, certificate, proxy, Docker or systemd, first key.

## Approaches

1. **Notices and ownership on the server (chosen).** Runs before the app's code; works with old clients.
2. **A script or stored value inserted in the app's pages.** Changes the app's output, and the new owner's code could remove it.

For npm: one package with both programs was simpler, but breaks the rule on server code in the client.
