# Changelog

## 1.0.0 — 2026-12-09

- Parse ideas from Markdown notes (headings, checkboxes, `Idea:` lines,
  `impact:` / `effort:` / `priority:` / `audience:` / `deadline:` metadata, `#tags`).
- Transparent 0–100 scoring with a visible breakdown.
- Overnight planner: fits the best set of ideas inside a token budget and a
  time window, best work first, deferrals explained.
- `run` scaffolds one folder per job (`BRIEF.md`, `TASKS.md`, `README.md`),
  keeps resumable state, enforces the budget, writes a morning report.
- Optional OpenAI-compatible endpoint writes the briefs (local Ollama needs
  no key); offline briefs are the default.
- Local web planner (`nq7 serve`) and an MCP stdio server with 4 tools.
- Zero dependencies; Node.js 18+.
