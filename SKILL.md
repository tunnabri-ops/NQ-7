---
name: nq-7
description: Turn a notes file full of ideas into a planned overnight queue inside a token budget and time window, with a buildable brief per project. Use when a user has many ideas and limited AI tokens/time and asks what to build first, or wants briefs scaffolded while they sleep.
---

# NQ-7 — overnight idea queue

## When to use

- The user has a notes file / brain-dump of ideas and asks which to build first.
- The user wants leftover tokens or overnight hours spent on their ideas,
  inside a stated budget.
- The user wants project briefs or task lists generated from raw ideas.

## How

```bash
node src/cli.js scan ideas.md                 # score every idea
node src/cli.js plan ideas.md --budget 60000 --window 480
node src/cli.js run ideas.md --out nq7-out    # scaffold + morning report
node src/cli.js serve                         # local web planner
```

Or via MCP (`node src/mcp.js`): `nq7_scan`, `nq7_plan`, `nq7_brief`,
`nq7_estimate_tokens`.

## Notes format

`## Heading` per idea, `- [ ]` checkboxes, or `Idea:` lines. Optional
metadata lines: `impact: 1-5`, `effort: small|medium|large`,
`priority: high|normal|low`, `audience:`, `deadline:`. `#tags` anywhere.

## Rules

- Token figures are estimates unless a model endpoint reports real usage;
  say so when reporting a plan.
- Offline briefs are the default. Only pass `--endpoint` when the user
  provides one; never invent or reuse an API key.
- A deferred idea is deferred for a stated reason (budget or window);
  report it instead of silently dropping it.
