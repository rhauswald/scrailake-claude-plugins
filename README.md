# Claude Code plugins for Scrailake

| Plugin | What it does |
|---|---|
| [`transcripts`](plugins/transcripts) | hands every session transcript, subagents included, in to your Scrailake while it grows |

    claude plugin marketplace add rhauswald/scrailake-claude-plugins
    claude plugin install transcripts@scrailake

For the agents that Scrailake runs in sandboxes, tick *Hand in the transcripts of its sessions* in
their definition instead.

## Tests

    npm ci
    npm test
