// The agent loop and the tool executors. Runs in the browser (and in node for tests and recordings).
// The model only ever sees what these executors return.

import { DONORS, SITES, DRIVERS, PLAN_DAY } from './data.js';
import {
  checkLot, commitLot, checkFlag, checkAssignment, commitAssignment, checkDraft, boardView, travelView,
  remaining, plan, fmt, factsFor,
} from './core.js';
import { ROLES, FINISH, MAX_TURNS, KICKOFF_PREFIX } from './spec.js';

export function kickoff(role) {
  if (role === 'intake') {
    const inbox = DONORS.map((d) => `[${d.id}] from ${d.from} via ${d.channel}, sent ${d.sent}:\n"""${d.text}"""`).join('\n\n');
    return `${KICKOFF_PREFIX}intake/v1\nPlan day: ${PLAN_DAY} (Saturday). Process this inbox. Every message must end up recorded or flagged.\n\n${inbox}`;
  }
  if (role === 'dispatch') return `${KICKOFF_PREFIX}dispatch/v1\nPlan day: ${PLAN_DAY} (Saturday). Intake is finished. Build today's dispatch. Start with get_board.`;
  return `${KICKOFF_PREFIX}messenger/v1\nDispatch is final. Write every confirmation message. Start with get_recipients.`;
}

function recipientsView(state) {
  const out = [];
  const routes = plan(state);
  for (const r of routes) {
    if (!r.stops.length) continue;
    out.push({ id: r.driver.id, kind: 'driver', name: r.driver.name, plan: r.stops.map((s) => {
      const lot = state.lots.find((l) => l.id === s.lot_id);
      const p = s.kind === 'pickup' ? DONORS.find((d) => d.id === s.at).from : SITES.find((x) => x.id === s.at).name;
      return `${fmt(s.start)} ${s.kind === 'pickup' ? 'pick up' : 'drop off'} ${s.qty} lbs ${lot.item} ${s.kind === 'pickup' ? 'at' : 'to'} ${p}`;
    }), back_at_hub: fmt(r.back) });
  }
  for (const s of SITES) {
    const lines = [];
    for (const r of routes) for (const st of r.stops.filter((x) => x.kind === 'drop' && x.at === s.id)) {
      const lot = state.lots.find((l) => l.id === st.lot_id);
      lines.push(`${fmt(st.start)} ${st.qty} lbs ${lot.item} (${lot.temp_class}) from ${lot.donor}, driver ${r.driver.name.split(' ')[0]}`);
    }
    if (lines.length) out.push({ id: s.id, kind: 'site', name: s.name, plan: lines });
  }
  for (const d of DONORS) {
    const lines = [];
    for (const r of routes) for (const st of r.stops.filter((x) => x.kind === 'pickup' && x.at === d.id)) {
      const lot = state.lots.find((l) => l.id === st.lot_id);
      lines.push(`${fmt(st.start)} pickup of ${st.qty} lbs ${lot.item}, driver ${r.driver.name.split(' ')[0]}`);
    }
    if (lines.length) out.push({ id: d.id, kind: 'donor', name: d.from, plan: lines });
  }
  return out.map((r) => ({ ...r, drafted: state.drafts.some((x) => x.recipient_id === r.id) }));
}

// Each executor returns { result, event }. result goes back to the model; event goes to the UI trace.
export const EXEC = {
  record_lot(state, a) {
    const v = checkLot(state, a);
    if (!v.ok) return { result: { accepted: false, rejections: v.rejections }, event: { verdict: 'rejected', codes: v.rejections } };
    const lot = commitLot(state, a);
    return { result: { accepted: true, lot_id: lot.id }, event: { verdict: 'accepted', text: `${lot.id} ${lot.item}, ${lot.qty} lbs ${lot.temp_class}` } };
  },
  flag_message(state, a) {
    const v = checkFlag(state, a);
    if (!v.ok) return { result: { accepted: false, rejections: v.rejections }, event: { verdict: 'rejected', codes: v.rejections } };
    state.flags.push({ message_id: a.message_id, reason_code: a.reason_code, quote: a.quote, note: String(a.note || '').slice(0, 300) });
    return { result: { accepted: true }, event: { verdict: 'flagged', text: `${a.message_id}: ${a.reason_code}` } };
  },
  intake_done(state, a) { state.finished.intake = a.summary || ''; return { result: { ok: true }, event: { verdict: 'done', text: a.summary } }; },

  get_board(state) { return { result: boardView(state), event: { verdict: 'read', text: `${state.lots.length} lots, ${state.assignments.length} assignments` } }; },
  travel_minutes(state, a) { const r = travelView(a.from, a.to); return { result: r, event: { verdict: 'read', text: r.error || `${a.from} to ${a.to}: ${r.minutes} min` } }; },
  check_assignment(state, a) {
    const v = checkAssignment(state, a);
    return { result: v.ok ? { ok: true, eta: v.eta } : { ok: false, rejections: v.rejections }, event: { verdict: v.ok ? 'would pass' : 'would fail', codes: v.rejections, text: v.ok ? `pickup ${v.eta.pickup}, drop ${v.eta.drop}, served ${v.eta.serve}` : '' } };
  },
  assign(state, a) {
    const v = checkAssignment(state, a);
    if (!v.ok) return { result: { accepted: false, rejections: v.rejections }, event: { verdict: 'rejected', codes: v.rejections } };
    const x = commitAssignment(state, a, a.reason);
    state.human = state.human.filter((h) => h.lot_id !== a.lot_id || remaining(state, a.lot_id) > 0);
    return { result: { accepted: true, assignment_id: x.id, eta: v.eta, lot_lbs_left: remaining(state, a.lot_id) }, event: { verdict: 'accepted', text: `${x.id}: ${x.qty} lbs ${a.lot_id} to ${a.site_id} by ${a.driver_id}, drop ${v.eta.drop}` } };
  },
  unassign(state, a) {
    const i = state.assignments.findIndex((x) => x.id === a.assignment_id);
    if (i < 0) return { result: { accepted: false, rejections: [{ code: 'ASSIGNMENT_UNKNOWN', detail: `No ${a.assignment_id}.` }] }, event: { verdict: 'rejected', codes: [{ code: 'ASSIGNMENT_UNKNOWN' }] } };
    state.assignments.splice(i, 1);
    return { result: { accepted: true }, event: { verdict: 'removed', text: a.assignment_id } };
  },
  leave_for_human(state, a) {
    const lot = state.lots.find((l) => l.id === a.lot_id);
    if (!lot) return { result: { accepted: false, rejections: [{ code: 'LOT_UNKNOWN', detail: `No lot ${a.lot_id}.` }] }, event: { verdict: 'rejected', codes: [{ code: 'LOT_UNKNOWN' }] } };
    const left = remaining(state, lot.id);
    if (left <= 0) return { result: { accepted: false, rejections: [{ code: 'NOTHING_LEFT', detail: `${lot.id} is fully assigned.` }] }, event: { verdict: 'rejected', codes: [{ code: 'NOTHING_LEFT' }] } };
    state.human = state.human.filter((h) => h.lot_id !== lot.id);
    state.human.push({ lot_id: lot.id, lbs: left, reason: String(a.reason || '').slice(0, 300) });
    return { result: { accepted: true }, event: { verdict: 'to human', text: `${lot.id} ${left} lbs` } };
  },
  dispatch_done(state, a) {
    const silent = state.lots.filter((l) => remaining(state, l.id) > 0 && !state.human.some((h) => h.lot_id === l.id));
    if (silent.length) {
      const r = [{ code: 'LOTS_UNHANDLED', detail: `Still unassigned and not left for a human: ${silent.map((l) => `${l.id} (${remaining(state, l.id)} lbs)`).join(', ')}.` }];
      return { result: { accepted: false, rejections: r }, event: { verdict: 'rejected', codes: r } };
    }
    state.finished.dispatch = a.summary || '';
    return { result: { ok: true }, event: { verdict: 'done', text: a.summary } };
  },

  get_recipients(state) { const r = recipientsView(state); return { result: { recipients: r }, event: { verdict: 'read', text: `${r.length} recipients` } }; },
  draft_message(state, a) {
    const v = checkDraft(state, a);
    if (!v.ok) return { result: { accepted: false, rejections: v.rejections }, event: { verdict: 'rejected', codes: v.rejections } };
    state.drafts.push({ recipient_id: a.recipient_id, text: String(a.text) });
    return { result: { accepted: true }, event: { verdict: 'accepted', text: `to ${a.recipient_id}` } };
  },
  messages_done(state, a) {
    const missing = recipientsView(state).filter((r) => !r.drafted);
    if (missing.length) {
      const r = [{ code: 'RECIPIENTS_MISSING', detail: `No message yet for ${missing.map((m) => m.id).join(', ')}.` }];
      return { result: { accepted: false, rejections: r }, event: { verdict: 'rejected', codes: r } };
    }
    state.finished.messenger = a.summary || '';
    return { result: { ok: true }, event: { verdict: 'done', text: a.summary } };
  },
};

// Gemini 3 needs the model's parts sent back unchanged (thought signatures included).
export async function runAgent({ role, state, callModel, onEvent = () => {}, signal }) {
  const tools = new Set(ROLES[role].tools.map((t) => t.name));
  const contents = [{ role: 'user', parts: [{ text: kickoff(role) }] }];
  for (let turn = 0; turn < MAX_TURNS[role]; turn++) {
    if (signal?.aborted) throw new Error('stopped');
    onEvent({ role, type: 'thinking', turn });
    const reply = await callModel(role, contents, turn);
    const parts = reply?.content?.parts || [];
    contents.push({ role: 'model', parts });
    const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
    const said = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(' ').trim();
    if (said) onEvent({ role, type: 'say', text: said.slice(0, 400) });
    if (!calls.length) {
      contents.push({ role: 'user', parts: [{ text: `Use your tools. Finish with ${FINISH[role]}.` }] });
      continue;
    }
    const responses = [];
    let finished = false;
    for (const c of calls) {
      const args = c.args || {};
      let out;
      if (!tools.has(c.name)) out = { result: { error: `Unknown tool ${c.name}.` }, event: { verdict: 'rejected', codes: [{ code: 'UNKNOWN_TOOL' }] } };
      else out = EXEC[c.name](state, args);
      onEvent({ role, type: 'tool', name: c.name, args, ...out.event });
      if (c.name === FINISH[role] && out.result.ok) finished = true;
      responses.push({ functionResponse: { name: c.name, ...(c.id ? { id: c.id } : {}), response: out.result } });
    }
    contents.push({ role: 'user', parts: responses });
    if (finished) return { finished: true, turns: turn + 1 };
  }
  onEvent({ role, type: 'limit' });
  return { finished: false, turns: MAX_TURNS[role] };
}

export async function runPipeline({ state, callModel, onEvent, onStage = () => {}, signal }) {
  const out = {};
  for (const role of ['intake', 'dispatch', 'messenger']) {
    onStage(role, 'start');
    out[role] = await runAgent({ role, state, callModel, onEvent, signal });
    onStage(role, 'end');
  }
  return out;
}

export { factsFor };
