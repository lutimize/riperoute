// Runs the three agents live against Gemini from node and saves every model reply,
// so the web app can replay the exact run (tools and verifier still run live during replay).
//   node --env-file=.env scripts/record-run.mjs [out.json]
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { step, StepError } from '../server/model.js';
import { newState, metrics } from '../public/core.js';
import { runPipeline } from '../public/agents.js';

const out = process.argv[2] || 'public/runs/recorded.json';
const state = newState();
const replies = { intake: [], dispatch: [], messenger: [] };
const usage = [];
const models = {};
// RESUME=<partial recording>: replay its replies first (tools re-run live), then continue live.
// Used when the free daily quota of one model runs out mid-run; the next model picks up the same conversation.
const prev = process.env.RESUME ? JSON.parse(await readFile(process.env.RESUME, 'utf8')) : null;
const prevIdx = { intake: 0, dispatch: 0, messenger: 0 };
if (prev) for (const [role, m] of Object.entries(prev.models)) models[role] = [].concat(m);
const addModel = (role, m) => { models[role] = [...new Set([...(models[role] || []), m])]; };
async function save(done, extra = {}) {
  await mkdir('public/runs', { recursive: true });
  await writeFile(out, JSON.stringify({ models, recorded_at: new Date().toISOString(), complete: done, replies, ...extra }));
}
let calls = 0;

async function callModel(role, contents) {
  if (prev && prevIdx[role] < (prev.replies[role] || []).length) {
    const content = prev.replies[role][prevIdx[role]++];
    replies[role].push(content);
    return { content };
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      calls++;
      const r = await step({ role, contents, apiKey: process.env.GEMINI_API_KEY });
      replies[role].push(r.content);
      usage.push(r.usage);
      addModel(role, r.model);
      await save(false);
      return r;
    } catch (e) {
      if (e instanceof StepError && e.retryAfter && attempt < 9) { console.log(`  retry ${e.code} in ${e.retryAfter}s ${e.detail || ''}`); await new Promise((s) => setTimeout(s, e.retryAfter * 1000)); continue; }
      throw e;
    }
  }
}

const log = [];
function onEvent(e) {
  log.push(e);
  if (e.type === 'tool') {
    const codes = (e.codes || []).map((c) => c.code).join(',');
    console.log(`[${e.role}] ${e.name} ${JSON.stringify(e.args).slice(0, 160)} -> ${e.verdict} ${codes} ${e.text || ''}`);
    for (const c of e.codes || []) if (c.detail) console.log('      ', c.code, c.detail);
  } else if (e.type === 'say') console.log(`[${e.role}] says: ${e.text}`);
  else if (e.type === 'limit') console.log(`[${e.role}] TURN LIMIT`);
}

const t0 = Date.now();
const res = await runPipeline({ state, callModel, onEvent });
const m = metrics(state);
console.log(JSON.stringify({ res, m, human: state.human, flags: state.flags.map((f) => `${f.message_id}:${f.reason_code}`), drafts: state.drafts.length, calls, secs: Math.round((Date.now() - t0) / 1000) }, null, 1));
await save(true, { outcome: { ...m, finished: res } });
await writeFile(out.replace(/\.json$/, '.log.json'), JSON.stringify(log, null, 1));
