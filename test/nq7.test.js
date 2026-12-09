'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  slugify, estimateTokens, parseIdeas, scoreIdea, jobCost, planQueue,
  buildBrief, runQueue, analyse,
} = require('../src/nq7');
const { callTool, handle, TOOLS } = require('../src/mcp');
const { createServer } = require('../src/cli');

const NOTES = `# Ideas

## Invoice reminder bot!!
impact: 5
effort: medium
audience: solo freelancers
priority: high
Freelancers forget to chase late invoices every month. #api #bot

## Photo recipe page
effort: small
Upload a fridge photo, get recipes. #web

- [ ] Launch checklist template
- [ ] Idea: standup summariser #api
`;

test('slugify makes safe folder names', () => {
  assert.equal(slugify('Hello, World! 2026'), 'hello-world-2026');
  assert.equal(slugify('!!!'), 'idea');
});

test('estimateTokens is zero for empty and grows with text', () => {
  assert.equal(estimateTokens(''), 0);
  assert.ok(estimateTokens('word '.repeat(100)) > estimateTokens('word '.repeat(10)));
});

test('parseIdeas reads headings, checkboxes, idea lines and metadata', () => {
  const ideas = parseIdeas(NOTES, 'ideas.md');
  assert.equal(ideas.length, 4);
  const bot = ideas[0];
  assert.equal(bot.title, 'Invoice reminder bot');
  assert.equal(bot.impact, 5);
  assert.equal(bot.effortHours, 4);
  assert.equal(bot.priority, 'high');
  assert.equal(bot.audience, 'solo freelancers');
  assert.deepEqual(bot.tags.sort(), ['api', 'bot']);
  assert.equal(ideas[2].title, 'Launch checklist template');
  assert.equal(ideas[3].title, 'standup summariser');
});

test('parseIdeas falls back to paragraphs and ignores the document title', () => {
  const ideas = parseIdeas('# My notes\n\nBuild a tiny habit tracker for daily use.\n');
  assert.equal(ideas.length, 1);
  assert.match(ideas[0].title, /habit tracker/);
});

test('ids are stable and unique per idea', () => {
  const a = parseIdeas(NOTES);
  const b = parseIdeas(NOTES);
  assert.deepEqual(a.map((i) => i.id), b.map((i) => i.id));
  assert.equal(new Set(a.map((i) => i.id)).size, a.length);
});

test('scoreIdea rewards impact and clarity, penalises effort', () => {
  const strong = scoreIdea({ impact: 5, effortHours: 1, priority: 'high', body: 'x'.repeat(80), audience: 'devs', deadline: 'Friday', tags: ['api'] });
  const weak = scoreIdea({ impact: 1, effortHours: 24, priority: 'low', body: '', audience: '', deadline: '', tags: [] });
  assert.ok(strong.total > weak.total);
  assert.ok(strong.total <= 100 && weak.total >= 0);
});

test('jobCost scales with effort', () => {
  const small = jobCost({ title: 'A', body: '', effortHours: 1 });
  const big = jobCost({ title: 'A', body: '', effortHours: 20 });
  assert.ok(big.totalTokens > small.totalTokens);
  assert.equal(small.totalTokens, small.promptTokens + small.outputTokens);
});

test('planQueue fits the token budget and defers the rest with a reason', () => {
  const ideas = parseIdeas(NOTES);
  const plan = planQueue(ideas, { budgetTokens: 2500, windowMinutes: 480 });
  assert.ok(plan.usedTokens <= 2500);
  assert.ok(plan.jobs.length >= 1);
  assert.ok(plan.deferred.length >= 1);
  assert.ok(plan.deferred.every((d) => d.reason === 'token budget'));
});

test('planQueue respects the time window and orders by score', () => {
  const ideas = parseIdeas(NOTES);
  const plan = planQueue(ideas, { budgetTokens: 1_000_000, windowMinutes: 30 });
  assert.ok(plan.usedMinutes <= 30);
  const scores = plan.jobs.map((j) => j.idea.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.equal(plan.jobs[0].startMinute, 0);
  if (plan.jobs[1]) assert.equal(plan.jobs[1].startMinute, plan.jobs[0].endMinute);
});

test('a zero budget plans nothing but still explains deferrals', () => {
  const plan = planQueue(parseIdeas(NOTES), { budgetTokens: 0, windowMinutes: 480 });
  assert.equal(plan.jobs.length, 0);
  assert.equal(plan.deferred.length, 4);
});

test('buildBrief contains tasks, criteria and the audience', () => {
  const [bot] = parseIdeas(NOTES);
  const brief = buildBrief(bot);
  assert.match(brief, /# Invoice reminder bot/);
  assert.match(brief, /solo freelancers/);
  assert.match(brief, /- \[ \] Write the smallest end-to-end version/);
  assert.match(brief, /Acceptance criteria/);
  assert.match(brief, /#api/);
});

test('runQueue scaffolds projects, writes a report, and resumes without redoing work', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nq7-'));
  const { plan } = analyse(NOTES, { budgetTokens: 100000, windowMinutes: 480 });
  const first = await runQueue(plan, { outDir });
  assert.ok(first.results.every((r) => r.status === 'done'));
  const firstDir = first.results[0].dir;
  for (const f of ['BRIEF.md', 'TASKS.md', 'README.md']) assert.ok(fs.existsSync(path.join(firstDir, f)), f);
  assert.match(fs.readFileSync(path.join(outDir, 'MORNING-REPORT.md'), 'utf8'), /morning report/);
  const second = await runQueue(plan, { outDir });
  assert.ok(second.results.every((r) => r.status === 'skipped-done'));
  assert.equal(second.spentTokens, 0);
});

test('runQueue dry-run writes nothing', async () => {
  const outDir = path.join(os.tmpdir(), `nq7-dry-${Date.now()}`);
  const { plan } = analyse(NOTES, {});
  const result = await runQueue(plan, { outDir, dryRun: true });
  assert.ok(result.results.every((r) => r.status === 'planned'));
  assert.equal(fs.existsSync(outDir), false);
});

test('runQueue uses a model endpoint when given and records real usage', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nq7-model-'));
  const { plan } = analyse('## Tiny tool\neffort: small\nA tiny daily tool.', {});
  const fetchImpl = async (url, init) => {
    assert.match(url, /\/chat\/completions$/);
    const body = JSON.parse(init.body);
    assert.match(body.messages[0].content, /Tiny tool/);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '## Why\nBecause.' } }], usage: { total_tokens: 432 } }),
    };
  };
  const result = await runQueue(plan, { outDir, endpoint: 'http://localhost:11434/v1', model: 'test', fetchImpl });
  assert.equal(result.results[0].status, 'done');
  assert.equal(result.results[0].mode, 'model');
  assert.equal(result.spentTokens, 432);
  assert.match(fs.readFileSync(path.join(result.results[0].dir, 'BRIEF.md'), 'utf8'), /Because/);
});

test('runQueue records a model failure and keeps going', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nq7-fail-'));
  const { plan } = analyse(NOTES, { budgetTokens: 100000, windowMinutes: 480 });
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 500, json: async () => ({}) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: '## Why\nOk.' } }] }) };
  };
  const result = await runQueue(plan, { outDir, endpoint: 'http://x/v1', fetchImpl });
  assert.equal(result.results.filter((r) => r.status === 'failed').length, 1);
  assert.ok(result.results.some((r) => r.status === 'done'));
});

test('MCP tools list and call work', () => {
  assert.equal(TOOLS.length, 4);
  const listed = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(listed.result.tools.length, 4);
  const scanned = callTool('nq7_scan', { text: NOTES });
  assert.equal(scanned.length, 4);
  const brief = callTool('nq7_brief', { text: NOTES, pick: 1 });
  assert.match(brief.brief, /Acceptance criteria/);
  assert.ok(callTool('nq7_estimate_tokens', { text: 'hello world' }).tokens > 0);
  const bad = handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(bad.result.isError, true);
});

test('web planner serves the page and the plan API', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const page = await (await fetch(`${base}/`)).text();
    assert.match(page, /NQ-7/);
    const res = await fetch(`${base}/api/plan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: NOTES, budgetTokens: 60000, windowMinutes: 480 }),
    });
    const data = await res.json();
    assert.equal(data.ideas.length, 4);
    assert.ok(data.plan.jobs.length >= 1);
    assert.match(data.plan.jobs[0].brief, /Tasks/);
  } finally {
    server.close();
  }
});

test('example notes parse into a sensible plan', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'examples', 'ideas.md'), 'utf8');
  const { ideas, plan } = analyse(text, {});
  assert.equal(ideas.length, 5);
  assert.ok(plan.jobs.length >= 3);
  assert.equal(plan.jobs[0].idea.title, 'Invoice reminder bot for freelancers');
});
