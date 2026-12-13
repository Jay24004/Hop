# hop stop and hop auth Implementation Plan

**Goal:** Add `hop stop <subdomain>` and `hop auth`.

**Architecture:** The server drops a stopped tunnel and remembers its session, so the reconnect is refused with the reason. `auth` reuses `whoami`.

**Tech Stack:** Node.js 24.9+, `node:test`, `ws`.

**Spec:** docs/superpowers/specs/2026-12-13-hop-stop-auth-design.md

## Global Constraints

- No new dependencies. The client package file list does not change.
- A key stops its own tunnels; admin keys stop anyone's.
- Stopped `hop` exits with `✗ <name> was stopped by <who>`.

## Review Focus

- Stopping a tunnel that is reconnecting: it stays stopped.
- Stopping a name with no tunnel: a clear error.
- A server without this change: says to update the server.
- A new `hop start` after a stop: works.
- `auth` with a revoked key: an error, no user details.

### Task 1: stop

**Files:** `src/registry.js`, `src/server.js`, `src/client.js`, `bin/hop.js`, `test/e2e.test.js`, `test/unit.test.js`

**Interfaces:**
- `Registry.stop(sub, owner): [status, error] | null`
- `POST /_hop/tunnels/<sub>/stop` -> 200 `{}`, or 403/404 with `hop-error`
- `stopTunnel(server, key, sub): Promise` in `src/client.js`

- [ ] Write failing tests, run `npm test`, see them fail
- [ ] Implement, run `npm test`, all pass

### Task 2: auth, help and README

**Files:** `bin/hop.js`, `README.md`, `test/e2e.test.js`

- [ ] Write a failing CLI test for the `auth` output, run it, see it fail
- [ ] Implement, add both commands to `HELP` and the README, run `npm test`
