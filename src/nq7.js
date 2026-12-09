'use strict';
/**
 * NQ-7 core: turn a notes file full of ideas into a planned overnight queue.
 *
 * Everything here is deterministic and offline by default. The optional LLM
 * step only runs when the caller supplies an OpenAI-compatible endpoint
 * (for example a local Ollama server, which needs no key).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function slugify(text) {
  const slug = String(text || 'idea')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'idea';
}

function shortHash(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex').slice(0, 6);
}

/** Rough, transparent token estimate: ~4 chars/token, at least 1 per word-ish. */
function estimateTokens(text) {
  const s = String(text || '');
  if (!s.trim()) return 0;
  const byChars = Math.ceil(s.length / 4);
  const byWords = Math.ceil(s.trim().split(/\s+/).length * 1.33);
  return Math.max(byChars, byWords);
}

const IMPACT_WORDS = ['revenue', 'users', 'customer', 'save', 'automate', 'daily', 'viral', 'launch', 'sell', 'team'];
const EFFORT_WORDS = ['platform', 'rewrite', 'migration', 'distributed', 'compiler', 'operating system', 'marketplace'];

function inferImpact(title, body) {
  const text = `${title} ${body}`.toLowerCase();
  let score = 3;
  for (const w of IMPACT_WORDS) if (text.includes(w)) score += 0.5;
  if (/!{1,}/.test(title)) score += 0.5;
  return clamp(Math.round(score), 1, 5);
}

function inferEffortHours(title, body) {
  const text = `${title} ${body}`.toLowerCase();
  let hours = 2;
  for (const w of EFFORT_WORDS) if (text.includes(w)) hours += 6;
  if (/\b(api|dashboard|cli|bot|extension|app)\b/.test(text)) hours += 2;
  if (/\b(script|snippet|template|checklist|page)\b/.test(text)) hours -= 1;
  return clamp(hours, 0.5, 40);
}

const META_KEYS = ['impact', 'effort', 'effort_hours', 'priority', 'audience', 'deadline', 'budget_tokens'];

function parseMetaLine(line, meta) {
  const m = line.match(/^\s*[-*]?\s*([a-z_ ]{3,16})\s*:\s*(.+?)\s*$/i);
  if (!m) return false;
  const key = m[1].trim().toLowerCase().replace(/\s+/g, '_');
  if (!META_KEYS.includes(key)) return false;
  meta[key] = m[2].trim();
  return true;
}

function finishIdea(raw, source, index) {
  const title = raw.title.replace(/\s+/g, ' ').trim() || `Idea ${index + 1}`;
  const meta = raw.meta || {};
  const bodyLines = raw.body.filter((l) => l.trim() !== '');
  const body = bodyLines.join('\n').trim();
  const tags = [...new Set([...(raw.tags || []), ...[...`${title} ${body}`.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((m) => m[1].toLowerCase())])];
  const impact = meta.impact ? clamp(Number(meta.impact) || inferImpact(title, body), 1, 5) : inferImpact(title, body);
  let effortHours = inferEffortHours(title, body);
  if (meta.effort_hours) effortHours = clamp(Number(meta.effort_hours) || effortHours, 0.5, 200);
  else if (meta.effort) {
    const e = meta.effort.toLowerCase();
    effortHours = e.includes('small') || e === 's' ? 1 : e.includes('large') || e === 'l' ? 16 : e.includes('medium') || e === 'm' ? 4 : effortHours;
  }
  const priorityRaw = (meta.priority || '').toLowerCase();
  const priority = priorityRaw.startsWith('high') || title.includes('!!') ? 'high'
    : priorityRaw.startsWith('low') ? 'low' : 'normal';
  const idea = {
    id: `${slugify(title)}-${shortHash(`${source}:${title}:${index}`)}`,
    title: title.replace(/!+$/, '').trim(),
    body,
    tags,
    impact,
    effortHours,
    priority,
    audience: meta.audience || '',
    deadline: meta.deadline || '',
    source,
  };
  idea.score = scoreIdea(idea).total;
  idea.scoreBreakdown = scoreIdea(idea).breakdown;
  return idea;
}

/**
 * Parse ideas out of Markdown / plain text.
 * Recognised shapes:
 *   ## Heading            -> one idea, following lines are its body
 *   - [ ] Some idea       -> one idea
 *   Idea: Some idea       -> one idea
 *   key: value lines      -> metadata (impact, effort, priority, audience, deadline)
 *   #tag anywhere         -> tag
 * With none of those present, each paragraph becomes an idea.
 */
function parseIdeas(text, source = 'notes.md') {
  const lines = String(text || '').split(/\r?\n/);
  const raw = [];
  let current = null;
  const push = () => { if (current) raw.push(current); current = null; };

  for (const line of lines) {
    const heading = line.match(/^#{2,6}\s+(.+?)\s*#*\s*$/);
    const checkbox = line.match(/^\s*[-*]\s*\[[ xX]\]\s+(.+)$/);
    const ideaLine = line.match(/^\s*(?:[-*]\s*)?idea\s*:\s*(.+)$/i);
    if (heading || checkbox || ideaLine) {
      push();
      let title = (heading || checkbox || ideaLine)[1].trim();
      title = title.replace(/^idea\s*:\s*/i, '');
      const titleTags = [...title.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map((m) => m[1].toLowerCase());
      title = title.replace(/#[\p{L}\p{N}_-]+/gu, '').replace(/\s+/g, ' ').trim();
      current = { title, body: [], meta: {}, tags: titleTags };
      continue;
    }
    if (/^#\s+/.test(line)) { push(); continue; } // document title
    if (!current) {
      if (!line.trim()) continue;
      current = { title: line.trim().slice(0, 90), body: [], meta: {}, tags: [] };
      continue;
    }
    if (parseMetaLine(line, current.meta)) continue;
    current.body.push(line.replace(/^\s*[-*]\s+/, ''));
  }
  push();
  return raw
    .filter((r) => r.title.trim().length > 1)
    .map((r, i) => finishIdea(r, source, i));
}

function scoreIdea(idea) {
  const clarity = clamp(
    (idea.body && idea.body.length > 40 ? 2 : idea.body && idea.body.length > 0 ? 1 : 0)
    + (idea.audience ? 1 : 0) + (idea.deadline ? 1 : 0) + (idea.tags && idea.tags.length ? 1 : 0),
    0, 5,
  );
  const priorityBonus = idea.priority === 'high' ? 15 : idea.priority === 'low' ? -10 : 0;
  const breakdown = {
    impact: idea.impact * 12,            // 12..60
    clarity: clarity * 4,                // 0..20
    effortPenalty: -Math.round(Math.min(idea.effortHours, 24) * 0.8),
    priorityBonus,
  };
  const total = clamp(Math.round(breakdown.impact + breakdown.clarity + breakdown.effortPenalty + priorityBonus), 0, 100);
  return { total, breakdown, clarity };
}

/** Estimated token cost of turning one idea into a brief + scaffold. */
function jobCost(idea) {
  const promptTokens = 350 + estimateTokens(`${idea.title}\n${idea.body}`);
  const outputTokens = Math.round(900 + idea.effortHours * 220);
  return { promptTokens, outputTokens, totalTokens: promptTokens + outputTokens };
}

/**
 * Plan the night: pick the best set of ideas that fits the token budget and
 * the time window, ordered so the most valuable work runs first (if the
 * machine sleeps early, the best jobs are already done).
 */
function planQueue(ideas, options = {}) {
  const budgetTokens = Math.max(0, options.budgetTokens ?? 60000);
  const windowMinutes = Math.max(0, options.windowMinutes ?? 480);
  const minutesPerJob = options.minutesPerJob ?? null; // else derived from effort

  const enriched = ideas.map((idea) => {
    const cost = jobCost(idea);
    const minutes = minutesPerJob ?? clamp(Math.round(6 + idea.effortHours * 4), 5, 180);
    return { idea, cost, minutes, density: idea.score / Math.max(1, cost.totalTokens / 1000) };
  });

  const byDensity = [...enriched].sort((a, b) => b.density - a.density || b.idea.score - a.idea.score);
  const selected = [];
  const deferred = [];
  let usedTokens = 0;
  let usedMinutes = 0;
  for (const job of byDensity) {
    if (usedTokens + job.cost.totalTokens > budgetTokens) {
      deferred.push({ ...job, reason: 'token budget' });
    } else if (usedMinutes + job.minutes > windowMinutes) {
      deferred.push({ ...job, reason: 'time window' });
    } else {
      selected.push(job);
      usedTokens += job.cost.totalTokens;
      usedMinutes += job.minutes;
    }
  }
  selected.sort((a, b) => b.idea.score - a.idea.score);
  let cursor = 0;
  const jobs = selected.map((job, i) => {
    const slot = { ...job, order: i + 1, startMinute: cursor, endMinute: cursor + job.minutes };
    cursor += job.minutes;
    return slot;
  });
  return {
    budgetTokens,
    windowMinutes,
    usedTokens,
    usedMinutes,
    remainingTokens: budgetTokens - usedTokens,
    jobs,
    deferred: deferred.map((d) => ({ idea: d.idea, cost: d.cost, minutes: d.minutes, reason: d.reason })),
  };
}

function sentences(text) {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
}

/** A concrete, buildable project brief generated from one idea. */
function buildBrief(idea) {
  const facts = sentences(idea.body).slice(0, 6);
  const tasks = [
    `Write the smallest end-to-end version of "${idea.title}" and run it once.`,
    'Add automated tests for the core behaviour and make them pass.',
    'Write a README with install, usage, and honest limits.',
    ...(idea.tags.includes('api') ? ['Document every endpoint with one real example request and response.'] : []),
    ...(idea.tags.includes('ui') || idea.tags.includes('web') ? ['Check the page on a narrow mobile viewport as well as desktop.'] : []),
    ...(idea.audience ? [`Show it to one person from the target audience (${idea.audience}) and record their first reaction.`] : []),
    'Ship a v0.1.0 and note what to build next based on real use.',
  ];
  const lines = [
    `# ${idea.title}`,
    '',
    `> Overnight brief generated by NQ-7 from \`${idea.source}\`. Score ${idea.score}/100 · impact ${idea.impact}/5 · estimated effort ${idea.effortHours}h · priority ${idea.priority}.`,
    '',
    '## Why',
    facts.length ? facts.map((f) => `- ${f}`).join('\n') : '- Captured in notes; clarify the problem before building beyond v0.1.0.',
    '',
    '## Audience',
    idea.audience || 'Not specified yet — name the first user before adding features.',
    '',
    '## Scope for v0.1.0',
    '- One complete path that works end to end, however small.',
    '- No placeholder features: everything shown must really work.',
    '- Offline / no-key path first; paid services only as an optional extra.',
    '',
    '## Tasks',
    ...tasks.map((t) => `- [ ] ${t}`),
    '',
    '## Acceptance criteria',
    '- The main flow works from a clean checkout using only the README.',
    '- Tests pass and cover the core behaviour, not just imports.',
    '- Known limits are written down honestly.',
    ...(idea.deadline ? ['', '## Deadline', idea.deadline] : []),
    ...(idea.tags.length ? ['', '## Tags', idea.tags.map((t) => `#${t}`).join(' ')] : []),
    '',
  ];
  return lines.join('\n');
}

function briefPrompt(idea) {
  return [
    'You are turning one raw idea from a notes file into a buildable project brief.',
    'Reply with Markdown only: Why, Audience, Scope for v0.1.0, Tasks (checkboxes),',
    'Acceptance criteria, Risks. Be concrete; do not invent users, revenue, or data.',
    '',
    `Title: ${idea.title}`,
    idea.body ? `Notes:\n${idea.body}` : 'Notes: (none)',
    idea.audience ? `Audience: ${idea.audience}` : '',
    idea.tags.length ? `Tags: ${idea.tags.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

async function callModel({ endpoint, model, apiKey, prompt, fetchImpl }) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (!doFetch) throw new Error('No fetch available; use Node.js 18+.');
  const base = String(endpoint).replace(/\/+$/, '');
  const res = await doFetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: model || 'llama3.1',
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.4,
    }),
  });
  if (!res.ok) throw new Error(`Model endpoint returned HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error('Model endpoint returned no message content');
  return { text, usage: data.usage || null };
}

function readState(statePath) {
  try { return JSON.parse(fs.readFileSync(statePath, 'utf8')); }
  catch { return { done: {}, startedAt: null }; }
}

/**
 * Run the planned queue: scaffold one folder per job with BRIEF.md,
 * TASKS.md and README.md, keep resumable state, stop before the budget is
 * exceeded, and write a morning report. Offline briefs are the default;
 * pass `endpoint` to have a model write each brief instead.
 */
async function runQueue(plan, options = {}) {
  const outDir = options.outDir || path.join(process.cwd(), 'nq7-out');
  const dryRun = Boolean(options.dryRun);
  const statePath = path.join(outDir, '.nq7-state.json');
  const state = dryRun ? { done: {} } : readState(statePath);
  if (!state.done) state.done = {};
  const results = [];
  let spentTokens = 0;

  for (const job of plan.jobs) {
    const { idea } = job;
    if (state.done[idea.id]) {
      results.push({ idea, status: 'skipped-done', tokens: 0 });
      continue;
    }
    if (spentTokens + job.cost.totalTokens > plan.budgetTokens) {
      results.push({ idea, status: 'skipped-budget', tokens: 0 });
      continue;
    }
    if (dryRun) {
      results.push({ idea, status: 'planned', tokens: job.cost.totalTokens });
      spentTokens += job.cost.totalTokens;
      continue;
    }
    const dir = path.join(outDir, slugify(idea.title));
    try {
      let brief;
      let tokens = job.cost.totalTokens;
      let mode = 'offline';
      if (options.endpoint) {
        const reply = await callModel({
          endpoint: options.endpoint,
          model: options.model,
          apiKey: options.apiKey,
          prompt: briefPrompt(idea),
          fetchImpl: options.fetchImpl,
        });
        brief = `# ${idea.title}\n\n${reply.text.trim()}\n`;
        if (reply.usage && Number.isFinite(reply.usage.total_tokens)) tokens = reply.usage.total_tokens;
        mode = 'model';
      } else {
        brief = buildBrief(idea);
      }
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'BRIEF.md'), brief);
      const taskLines = brief.split('\n').filter((l) => /^- \[ \]/.test(l));
      fs.writeFileSync(path.join(dir, 'TASKS.md'), `# Tasks — ${idea.title}\n\n${taskLines.length ? taskLines.join('\n') : '- [ ] Read BRIEF.md and break it into tasks.'}\n`);
      fs.writeFileSync(path.join(dir, 'README.md'), `# ${idea.title}\n\nScaffolded by NQ-7 from an overnight idea queue. Start with [BRIEF.md](BRIEF.md), then work through [TASKS.md](TASKS.md).\n`);
      spentTokens += tokens;
      state.done[idea.id] = { title: idea.title, dir, mode, tokens, finishedAt: new Date().toISOString() };
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
      results.push({ idea, status: 'done', mode, tokens, dir });
    } catch (err) {
      results.push({ idea, status: 'failed', tokens: 0, error: String(err && err.message || err) });
    }
  }

  const report = morningReport(plan, results, spentTokens);
  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'MORNING-REPORT.md'), report);
  }
  return { results, spentTokens, report, outDir };
}

function morningReport(plan, results, spentTokens) {
  const done = results.filter((r) => r.status === 'done');
  const lines = [
    '# NQ-7 morning report',
    '',
    `Planned ${plan.jobs.length} job(s) inside a ${plan.budgetTokens.toLocaleString('en-GB')}-token budget and a ${plan.windowMinutes}-minute window.`,
    `Finished ${done.length}; estimated/actual tokens used: ${spentTokens.toLocaleString('en-GB')}.`,
    '',
    '## Done',
    ...(done.length ? done.map((r) => `- **${r.idea.title}** (score ${r.idea.score}, ${r.mode} brief) → \`${r.dir}\``) : ['- Nothing finished.']),
    '',
    '## Not run',
    ...results.filter((r) => r.status !== 'done').map((r) => `- ${r.idea.title}: ${r.status}${r.error ? ` (${r.error})` : ''}`),
    ...plan.deferred.map((d) => `- ${d.idea.title}: deferred (${d.reason})`),
    '',
    'Token figures are estimates unless a model endpoint reported real usage.',
    '',
  ];
  return lines.join('\n');
}

function analyse(text, options = {}) {
  const ideas = parseIdeas(text, options.source || 'notes.md');
  const plan = planQueue(ideas, options);
  return { ideas, plan };
}

module.exports = {
  slugify, estimateTokens, parseIdeas, scoreIdea, jobCost, planQueue,
  buildBrief, briefPrompt, callModel, runQueue, morningReport, analyse,
};
