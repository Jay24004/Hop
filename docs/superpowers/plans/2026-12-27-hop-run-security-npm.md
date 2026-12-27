# hop run, security and npm Implementation Plan

**Goal:** `hop run`, `hop.config`, a Node API, owned names, visitor notices and two publishable packages.

**Architecture:** Ownership and notices live in the server. `hop run` is a thin layer over the API, which wraps `run()`.

**Tech Stack:** Node.js >= 24.9, `ws`, `node --test`.

**Spec:** docs/superpowers/specs/2026-12-27-hop-run-security-npm-design.md

## Global Constraints

- `ws` stays the only dependency.
- The client package has no server or key-making code; published files contain no `example` or `172.20.`.
- 20 names per person; warning lasts 7 days; codes 6 to 128 characters.

## Review Focus

- `hop.config` saved with a byte order mark (Windows editors): must load.
- App answers with its own `__Host-hop-seen` cookie: must be dropped.
- Another site posts to `/_hop/continue`: warning must still appear.
- The script exits at once: tunnel closes and hop returns its exit code.
- `hop stop` on a `hop run` tunnel: the dev server's child processes must end too.

### Task 1: Owned names
Files: `src/names.js`, `src/server.js`, `src/client.js`, `bin/hop.js`, `bin/hop-server.js`; test `test/names.test.js`.
Produces: `class Names(file?)` with `refusal(sub, person)`, `claim(sub, person)`, `release(sub, owner)`, `marker(sub)`, `list(owner)`; `listNames`, `releaseName`.
- [ ] Tests: other person refused while offline and after reload; release by owner/admin only and not while live; 21st name refused.
- [ ] Implement, run `node --test test/names.test.js`: all pass.

### Task 2: Visitor notices
Files: `src/visitors.js`, `src/access.js`, `src/server.js`; test `test/visitors.test.js`.
Consumes: `Names.marker(sub)`. Produces: `VisitorCheck`-style helpers used only by the server.
- [ ] Tests: warning once per 7 days; non-page requests pass; changed owner holds all requests incl. WebSocket; Continue clears; cross-site Continue ignored; app cannot see or set the cookie.
- [ ] Implement, run: all pass.

### Task 3: Settings, API and hop run
Files: `src/settings.js`, `src/index.js`, `src/index.d.ts`, `src/runscript.js`, `src/client.js`, `bin/hop.js`; test `test/run.test.js`.
Produces: `loadConfig(dir)`, `startTunnel(options)`, `runScript(options)`.
- [ ] Tests: config validation, key never sent elsewhere, API lifecycle, `hop run` end to end.
- [ ] Implement, run: all pass.

### Task 3b: hop connect
Files: `src/settings.js`, `bin/hop.js`, `package.json` (drop `hopServer`); test `test/run.test.js`.
- [ ] Tests: no server means a clear error; connect saves; another server forgets the key; a non-hop server is refused.
- [ ] Implement, run: all pass.

### Task 4: Packages, licence, docs
Files: `scripts/build.js`, `package.json`, `LICENSE`, `README.md`, `packages/*/README.md`, `docs/our-server.md`, `test/package.test.js`.
- [ ] Test: exact file lists, no private details, both tarballs install and run.
- [ ] Implement, run full `npm test`, then try both packages from a clean folder.
