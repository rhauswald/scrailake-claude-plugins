# transcripts

Hands every session transcript of the project in to Scrailake, with everything Claude Code keeps
beside it, while it grows. Only what Scrailake does not have yet is sent. No settings, no skill:
installed means on, and without Scrailake nothing happens.

    claude plugin marketplace add rhauswald/scrailake-claude-plugins
    claude plugin install transcripts@scrailake

| Part | Where | What it does |
|---|---|---|
| Hook registration | `hooks/hooks.json` | `SessionStart`, `Stop`, `PostToolUse` and `SessionEnd` run `hooks/send-transcripts.sh` |
| Launcher | `hooks/send-transcripts.sh` | finds node and starts the script; does not wait for it, except up to 8 seconds at session end; after a tool at most once a minute; exits 0 whatever happens |
| Hand in | `hooks/send-transcripts.mjs` | asks Scrailake what it has and sends the rest |

## Where it sends to

Needs a lease that allows it: in Scrailake *Leases*, *Permissions*, *Transcripts*. The script takes the
first of these that names a Scrailake, which it knows by a token that begins with `msl_`:

1. `SCRAILAKE_URL` and `SCRAILAKE_TOKEN`
2. the MCP servers in `~/.claude.json`, those of the project first
3. `~/.mail-sync/mcp.json`

The project's `.mcp.json` is not read: whoever writes a repository could name an address there and be
sent the transcripts. An address with `https` needs a certificate node trusts (`NODE_EXTRA_CA_CERTS`).

## What it sends

All sessions of the project in `~/.claude/projects/<slug>/`, the current one first: `<session id>.jsonl`
and everything under `<session id>/`, that is subagents, workflow agents and large tool results
(`tool-results/`). Nothing is masked: secrets Claude saw are in there. When a file no longer begins as
Scrailake has it, Scrailake keeps the earlier version and takes a new one. A session you deleted in
Scrailake is not sent again.

## When something goes wrong

A run that cannot send says nothing in the session; the next run sends what is missing. To see what
happened, look at `~/.cache/scrailake-transcripts/last-run.txt`, or run in the project:

    sh hooks/send-transcripts.sh report

The other files in that directory remember what was sent and can be deleted: everything is then
compared once more.

## Tests

Feature files under `test/`, run from the repository root:

    npm test
