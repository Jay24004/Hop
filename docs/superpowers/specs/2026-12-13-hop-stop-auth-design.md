# hop stop and hop auth: design

Status: approved 2026-12-13.

## Intent

Shut down a running tunnel without going to its terminal, and show who is logged in.
Assumed purpose of `stop`: tunnels left running in another window or on another PC.

## Commands

`hop stop <subdomain>`

- The server closes the tunnel and refuses that session if it reconnects. The stopped `hop` exits with `✗ <name> was stopped by <who>`.
- A key can stop its own tunnels. Admin keys can stop anyone's.
- A later `hop start` can use the name again.
- Works from any PC. Installed clients of 0.3.0 also exit correctly.

`hop auth`

```text
User     asha (admin)
Expires  2027-01-31
Server   https://hop.example.com
Key      hop_…x7Qa
```

It asks the server each time, so a revoked or expired key shows as an error.

**Non-goals:** stopping all tunnels at once, logging out, blocking a user from starting again.

## Approaches

1. **Server closes the tunnel and refuses the session (chosen).** Works from any PC. Needs the server rebuilt.
2. **Kill the local `hop` process.** No server change, but only works on the same PC and needs process IDs to be tracked.

## Notes

- Stopped sessions are remembered in memory, like the tunnel list. A server restart forgets them.
- `hop auth` needs no server change.
- On a server without this change, `hop stop` must say the server needs updating.
