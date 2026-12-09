# NQ-7 — your notes, queued for the night

You have a notes file full of ideas and a limited number of AI tokens (or
just limited hours). NQ-7 reads the ideas, scores them, fits the best set
inside tonight's **token budget** and **time window**, and scaffolds a
buildable project brief for each one — so the morning starts with a plan,
not a blank page.

Zero dependencies. Node.js 18+. Works fully offline; a model is optional.

```bash
node src/cli.js plan examples/ideas.md
```

```
Budget 60,000 tokens · window 480 min
Tonight: 5 job(s), ~11,643 tokens, ~126 min (48,357 tokens spare)

1. [88/100] Invoice reminder bot for freelancers
   ~2,174 tokens · ~22 min · starts +0 min · impact 5/5 · effort 4h · #api #bot
2. [61/100] Photo-to-recipe page
   ...
```

## Why

Ideas rot in notes apps. The scarce resource is rarely ideas — it is the
tokens and hours to turn them into something real. NQ-7 makes that trade-off
explicit: every idea gets a transparent score, every job an estimated cost,
and anything that does not fit tonight is **deferred with a stated reason**
instead of silently dropped. Best work runs first, so if the machine sleeps
early, the most valuable briefs already exist.

## Quick start

```bash
git clone https://github.com/tunnabri-ops/NQ-7.git
cd NQ-7

node src/cli.js init ideas.md        # starter notes file (never overwrites)
node src/cli.js scan ideas.md        # list + score every idea
node src/cli.js plan ideas.md --budget 60000 --window 480
node src/cli.js brief ideas.md --pick 1
node src/cli.js run ideas.md --out nq7-out
node src/cli.js serve                # local web planner on 127.0.0.1:4177
```

`run` creates one folder per planned job with `BRIEF.md`, `TASKS.md`, and
`README.md`, keeps resumable state in `.nq7-state.json` (re-running never
redoes finished work), stops before the budget is exceeded, and writes
`MORNING-REPORT.md`. Add `--dry-run` to preview without writing anything.

## Notes format

Any of these shapes work, mixed freely:

```markdown
## Invoice reminder bot for freelancers
impact: 5
effort: medium
audience: solo freelancers
priority: high
Freelancers forget to chase late invoices. #api #bot

- [ ] A checklist template for launching a small tool
- [ ] Idea: daily standup notes summariser #api
```

Metadata is optional: `impact: 1–5`, `effort: small|medium|large` (or
`effort_hours: n`), `priority: high|normal|low`, `audience:`, `deadline:`.
Missing values are inferred from the text, and the score breakdown shows
exactly how each number was reached.

## Optional: let a model write the briefs

Offline briefs are the default and need no key. To have a model write them,
point NQ-7 at any OpenAI-compatible endpoint — a local
[Ollama](https://ollama.com) server needs no key at all:

```bash
node src/cli.js run ideas.md --endpoint http://localhost:11434/v1 --model llama3.1
```

For a hosted API, set the key in the environment (never in a file in the
repo): `NQ7_API_KEY=... node src/cli.js run ideas.md --endpoint <url> --model <name>`.
When the endpoint reports real token usage, the morning report uses it;
otherwise figures are labelled estimates. A failed job is recorded and the
queue keeps going.

## Web planner

`node src/cli.js serve` opens a local page where you paste notes, set the
budget and window, and read the plan with expandable briefs. It binds to
`127.0.0.1` only.

## MCP server

For coding agents, `node src/mcp.js` is a stdio MCP server with four tools:

| Tool | What it does |
|---|---|
| `nq7_scan` | Parse + score ideas from notes text |
| `nq7_plan` | Plan a queue inside a token budget / time window |
| `nq7_brief` | Build a project brief for one idea |
| `nq7_estimate_tokens` | Estimate a text's token count |

`SKILL.md` describes when an agent should reach for NQ-7.

## How scoring works

Score = impact (×12) + clarity (×4, from body/audience/deadline/tags)
− effort penalty + priority bonus, clamped to 0–100. The planner then picks
by score-per-token density until the budget or window fills, and orders the
winners by score. Job cost = prompt estimate (~4 chars/token) + an output
reserve that grows with estimated effort.

## Honest limits

- Token and time figures are **estimates**, not measurements — unless a
  model endpoint reports real usage.
- Scoring is a transparent heuristic, not judgement. It ranks what you
  wrote; a vague note scores low even if the idea is secretly brilliant.
- NQ-7 plans and briefs; it does not build the projects for you, and it
  does not run on a schedule by itself — pair `run` with cron / Task
  Scheduler if you want it nightly.
- Brief quality from a model depends entirely on that model.

## Tests

```bash
npm test   # node --test, no dependencies to install
```

## Inspired by

[erkamyaman/sleepytoken](https://github.com/erkamyaman/sleepytoken) —
spending leftover AI tokens overnight turning notes into projects. NQ-7 is
an original implementation of that idea with its own code, name, and design.

## License

MIT — see [LICENSE](LICENSE).
