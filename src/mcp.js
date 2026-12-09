#!/usr/bin/env node
'use strict';
/** Minimal MCP stdio server for NQ-7 (newline-delimited JSON-RPC 2.0). */
const readline = require('node:readline');
const { parseIdeas, planQueue, buildBrief, estimateTokens } = require('./nq7');

const TOOLS = [
  {
    name: 'nq7_scan',
    description: 'Parse ideas from notes text (Markdown headings, checkboxes, "Idea:" lines) and score each one 0-100.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  {
    name: 'nq7_plan',
    description: 'Plan an overnight queue from notes text inside a token budget and time window; returns selected jobs in run order plus deferred ideas with reasons.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        budgetTokens: { type: 'number' },
        windowMinutes: { type: 'number' },
      },
      required: ['text'],
    },
  },
  {
    name: 'nq7_brief',
    description: 'Build a concrete project brief (why, scope, tasks, acceptance criteria) for the top-scoring idea, or the idea at a 1-based pick.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' }, pick: { type: 'number' } },
      required: ['text'],
    },
  },
  {
    name: 'nq7_estimate_tokens',
    description: 'Estimate the token count of a piece of text (transparent ~4 chars/token heuristic).',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];

function callTool(name, args = {}) {
  const text = String(args.text || '');
  if (name === 'nq7_scan') return parseIdeas(text);
  if (name === 'nq7_plan') {
    return planQueue(parseIdeas(text), {
      budgetTokens: args.budgetTokens,
      windowMinutes: args.windowMinutes,
    });
  }
  if (name === 'nq7_brief') {
    const ideas = parseIdeas(text).sort((a, b) => b.score - a.score);
    if (!ideas.length) throw new Error('No ideas found in that text.');
    const pick = Math.min(Math.max(1, Number(args.pick) || 1), ideas.length);
    return { title: ideas[pick - 1].title, brief: buildBrief(ideas[pick - 1]) };
  }
  if (name === 'nq7_estimate_tokens') return { tokens: estimateTokens(text) };
  throw new Error(`Unknown tool: ${name}`);
}

function handle(message) {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'nq-7', version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized') return null;
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    try {
      const value = callTool(params?.name, params?.arguments || {});
      return {
        jsonrpc: '2.0', id,
        result: { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0', id,
        result: { isError: true, content: [{ type: 'text', text: String(err && err.message || err) }] },
      };
    }
  }
  if (id === undefined) return null;
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

if (require.main === module) {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const reply = handle(message);
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}

module.exports = { TOOLS, callTool, handle };
