#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { parseIdeas, planQueue, buildBrief, runQueue, analyse } = require('./nq7');

const HELP = `NQ-7 — turn the ideas in your notes into a planned overnight queue.

Usage:
  nq7 scan <notes.md> [--json]                 List and score every idea found
  nq7 plan <notes.md> [--budget 60000] [--window 480] [--json]
                                               Pick what fits tonight's budget/window
  nq7 brief <notes.md> [--pick 1]              Print one project brief
  nq7 run <notes.md> [--out nq7-out] [--budget 60000] [--window 480]
                     [--endpoint http://localhost:11434/v1] [--model llama3.1]
                     [--dry-run]               Scaffold the planned projects + morning report
  nq7 init [ideas.md]                          Write a starter notes file
  nq7 serve [--port 4177]                      Local web planner

Offline by default: briefs are generated locally, no key needed.
With --endpoint, any OpenAI-compatible server writes the briefs instead
(a local Ollama server needs no key; for hosted APIs set NQ7_API_KEY).
Token figures are estimates unless the endpoint reports real usage.
`;

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (['json', 'dry-run', 'help'].includes(key)) args[key] = true;
      else args[key] = argv[++i];
    } else args._.push(a);
  }
  return args;
}

function readNotes(file) {
  if (!file) throw new Error('Give me a notes file, e.g. nq7 plan ideas.md');
  return fs.readFileSync(file, 'utf8');
}

function planOptions(args) {
  return {
    budgetTokens: args.budget ? Number(args.budget) : undefined,
    windowMinutes: args.window ? Number(args.window) : undefined,
  };
}

function printPlan(plan) {
  console.log(`Budget ${plan.budgetTokens.toLocaleString('en-GB')} tokens · window ${plan.windowMinutes} min`);
  console.log(`Tonight: ${plan.jobs.length} job(s), ~${plan.usedTokens.toLocaleString('en-GB')} tokens, ~${plan.usedMinutes} min (${plan.remainingTokens.toLocaleString('en-GB')} tokens spare)\n`);
  for (const job of plan.jobs) {
    console.log(`${job.order}. [${job.idea.score}/100] ${job.idea.title}`);
    console.log(`   ~${job.cost.totalTokens.toLocaleString('en-GB')} tokens · ~${job.minutes} min · starts +${job.startMinute} min · impact ${job.idea.impact}/5 · effort ${job.idea.effortHours}h${job.idea.tags.length ? ` · ${job.idea.tags.map((t) => `#${t}`).join(' ')}` : ''}`);
  }
  if (plan.deferred.length) {
    console.log('\nDeferred:');
    for (const d of plan.deferred) console.log(`- ${d.idea.title} (${d.reason})`);
  }
}

const STARTER = `# Ideas

## Invoice reminder bot for freelancers
impact: 5
effort: medium
audience: solo freelancers
priority: high
Freelancers forget to chase late invoices. A small bot that sends polite
reminders on a schedule would save hours every month. #api #bot

## Photo-to-recipe page
effort: small
Upload a fridge photo, get three recipes from what is visible. #web #ui

- [ ] A checklist template for launching a small tool
- [ ] Idea: daily standup notes summariser #api
`;

function createServer() {
  const pagePath = path.join(__dirname, '..', 'public', 'index.html');
  return http.createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(pagePath, 'utf8'));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/plan') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; if (body.length > 1_000_000) req.destroy(); });
      req.on('end', () => {
        try {
          const input = JSON.parse(body || '{}');
          const { ideas, plan } = analyse(String(input.text || ''), {
            budgetTokens: Number(input.budgetTokens) || undefined,
            windowMinutes: Number(input.windowMinutes) || undefined,
          });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            ideas: ideas.map(({ id, title, score, impact, effortHours, priority, tags }) => ({ id, title, score, impact, effortHours, priority, tags })),
            plan: {
              budgetTokens: plan.budgetTokens, windowMinutes: plan.windowMinutes,
              usedTokens: plan.usedTokens, usedMinutes: plan.usedMinutes, remainingTokens: plan.remainingTokens,
              jobs: plan.jobs.map((j) => ({ order: j.order, title: j.idea.title, score: j.idea.score, tokens: j.cost.totalTokens, minutes: j.minutes, startMinute: j.startMinute, brief: buildBrief(j.idea) })),
              deferred: plan.deferred.map((d) => ({ title: d.idea.title, reason: d.reason })),
            },
          }));
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(err && err.message || err) }));
        }
      });
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });
}

async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const [command, file] = args._;
  if (!command || command === 'help' || args.help) { console.log(HELP); return; }

  if (command === 'init') {
    const target = file || 'ideas.md';
    if (fs.existsSync(target)) throw new Error(`${target} already exists; not overwriting it.`);
    fs.writeFileSync(target, STARTER);
    console.log(`Wrote ${target}. Next: nq7 plan ${target}`);
    return;
  }
  if (command === 'serve') {
    const port = Number(args.port) || 4177;
    createServer().listen(port, '127.0.0.1', () => {
      console.log(`NQ-7 planner at http://127.0.0.1:${port} (Ctrl+C to stop)`);
    });
    return;
  }

  const text = readNotes(file);
  if (command === 'scan') {
    const ideas = parseIdeas(text, path.basename(file));
    if (args.json) { console.log(JSON.stringify(ideas, null, 2)); return; }
    if (!ideas.length) { console.log('No ideas found. Use ## headings, - [ ] checkboxes, or "Idea:" lines.'); return; }
    for (const idea of [...ideas].sort((a, b) => b.score - a.score)) {
      console.log(`[${idea.score}/100] ${idea.title} — impact ${idea.impact}/5, effort ${idea.effortHours}h, ${idea.priority}${idea.tags.length ? `, ${idea.tags.map((t) => `#${t}`).join(' ')}` : ''}`);
    }
    return;
  }
  if (command === 'plan') {
    const { plan } = analyse(text, { ...planOptions(args), source: path.basename(file) });
    if (args.json) { console.log(JSON.stringify(plan, null, 2)); return; }
    printPlan(plan);
    return;
  }
  if (command === 'brief') {
    const ideas = parseIdeas(text, path.basename(file)).sort((a, b) => b.score - a.score);
    const pick = clampPick(args.pick, ideas.length);
    if (!ideas.length) throw new Error('No ideas found in that file.');
    console.log(buildBrief(ideas[pick - 1]));
    return;
  }
  if (command === 'run') {
    const { plan } = analyse(text, { ...planOptions(args), source: path.basename(file) });
    printPlan(plan);
    const result = await runQueue(plan, {
      outDir: args.out ? path.resolve(args.out) : undefined,
      dryRun: Boolean(args['dry-run']),
      endpoint: args.endpoint || process.env.NQ7_ENDPOINT || '',
      model: args.model || process.env.NQ7_MODEL || '',
      apiKey: process.env.NQ7_API_KEY || '',
    });
    console.log(`\n${args['dry-run'] ? 'Dry run — nothing written.' : `Morning report: ${path.join(result.outDir, 'MORNING-REPORT.md')}`}`);
    for (const r of result.results) console.log(`- ${r.idea.title}: ${r.status}${r.error ? ` (${r.error})` : ''}`);
    return;
  }
  throw new Error(`Unknown command "${command}".\n\n${HELP}`);
}

function clampPick(value, count) {
  const n = Number(value) || 1;
  return Math.min(Math.max(1, n), Math.max(1, count));
}

if (require.main === module) {
  main().catch((err) => { console.error(`nq7: ${err.message}`); process.exitCode = 1; });
}

module.exports = { main, createServer, parseArgs, STARTER };
