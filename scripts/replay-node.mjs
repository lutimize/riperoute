// Replays public/runs/recorded.json in node (tools and verifier live) and prints the outcome as JSON.
import { readFile } from 'node:fs/promises';
import { newState, metrics, plan, fmt } from '../public/core.js';
import { runPipeline } from '../public/agents.js';

const rec = JSON.parse(await readFile(process.argv[2] || 'public/runs/recorded.json', 'utf8'));
const idx = { intake: 0, dispatch: 0, messenger: 0 };
const state = newState();
const events = [];
const res = await runPipeline({ state, callModel: async (role) => ({ content: rec.replies[role][idx[role]++] }), onEvent: (e) => events.push(e) });
const tools = events.filter((e) => e.type === 'tool');
const rejected = tools.filter((e) => e.verdict === 'rejected' || e.verdict === 'would fail');
const byCode = {};
for (const e of rejected) for (const c of e.codes || []) byCode[c.code] = (byCode[c.code] || 0) + 1;
console.log(JSON.stringify({
  res, metrics: metrics(state), turns: idx, tool_calls: tools.length, verified_calls: tools.filter((e) => e.verdict !== 'read').length,
  rejected: rejected.length, by_code: byCode,
  examples: rejected.slice(0, 40).map((e) => ({ role: e.role, name: e.name, args: e.args, codes: e.codes })),
  flags: state.flags, human: state.human, drafts: state.drafts,
  routes: plan(state).map((r) => ({ driver: r.driver.name, back: fmt(r.back), stops: r.stops.map((s) => `${fmt(s.start)} ${s.kind} ${s.qty} ${s.lot_id} ${s.at}`) })),
  lots: state.lots.map((l) => ({ id: l.id, item: l.item, qty: l.qty, temp: l.temp_class })),
  assignments: state.assignments,
}, null, 1));
