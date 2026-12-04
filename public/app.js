import { DONORS, SITES, DRIVERS, HUB, LBS_PER_MEAL } from './data.js';
import { newState, plan, fmt, hm, remaining, metrics } from './core.js';
import { runPipeline } from './agents.js';
import { ROLES } from './spec.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) n.append(k);
  return n;
};
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => { const n = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
const DRIVER_VAR = { D1: 'var(--d1)', D2: 'var(--d2)', D3: 'var(--d3)' };

let state = newState();
let running = null;
let checks = 0, stopped = 0;

// ---------- rendering ----------
function renderInbox() {
  const box = $('#inbox');
  box.replaceChildren(...DONORS.map((d) => {
    const lots = state.lots.filter((l) => l.message_id === d.id);
    const flags = state.flags.filter((f) => f.message_id === d.id);
    const chips = [
      ...lots.map((l) => el('span', { class: 'chip ok', text: `${l.id} ${l.item} ${l.qty} lbs` })),
      ...flags.map((f) => el('span', { class: `chip ${f.reason_code === 'suspicious_instruction' || f.reason_code === 'food_safety' ? 'bad' : 'warn'}`, text: f.reason_code.replace('_', ' ') })),
    ];
    return el('li', { id: `in-${d.id}` },
      el('div', { class: 'who' }, el('b', { text: `${d.id} ${d.from}` }), el('small', { text: `${d.channel}, ${d.sent}` })),
      el('p', { class: 'txt', text: d.text }),
      chips.length ? el('div', { class: 'chips' }, ...chips) : null);
  }));
}

const W = 560, H = 420, X0 = -9.5, X1 = 12.5, Y0 = -7, Y1 = 9;
const px = (x) => 20 + ((x - X0) / (X1 - X0)) * (W - 40);
const py = (y) => H - 20 - ((y - Y0) / (Y1 - Y0)) * (H - 40);

function renderMap() {
  const m = $('#map');
  m.replaceChildren();
  for (let x = -8; x <= 8; x += 4) m.append(svg('line', { class: 'gridline', x1: px(x), x2: px(x), y1: 10, y2: H - 10 }));
  for (let y = -6; y <= 8; y += 4) m.append(svg('line', { class: 'gridline', y1: py(y), y2: py(y), x1: 10, x2: W - 10 }));
  const routes = plan(state);
  for (const r of routes) {
    if (!r.stops.length) continue;
    const pts = [HUB, ...r.stops.map((s) => (s.kind === 'pickup' ? DONORS.find((d) => d.id === s.at) : SITES.find((x) => x.id === s.at))), HUB];
    const off = { D1: -3, D2: 0, D3: 3 }[r.driver.id];
    m.append(svg('polyline', { class: 'route', stroke: DRIVER_VAR[r.driver.id], points: pts.map((p) => `${px(p.x) + off},${py(p.y) + off}`).join(' ') }));
  }
  const hub = svg('g', { class: 'hub' });
  hub.append(svg('rect', { x: px(0) - 6, y: py(0) - 6, width: 12, height: 12, rx: 2 }));
  const ht = svg('text', { x: px(0) + 9, y: py(0) + 4 }); ht.textContent = 'Hub';
  hub.append(ht); m.append(hub);
  const used = new Set(state.assignments.map((a) => state.lots.find((l) => l.id === a.lot_id)?.message_id));
  for (const d of DONORS) {
    const flagged = state.flags.some((f) => f.message_id === d.id) && !state.lots.some((l) => l.message_id === d.id);
    const g = svg('g', { class: `donor${used.has(d.id) ? ' used' : ''}${flagged ? ' flagged' : ''}` });
    g.append(svg('circle', { cx: px(d.x), cy: py(d.y), r: 5 }));
    const t = svg('text', { x: px(d.x) + 8, y: py(d.y) + 4 }); t.textContent = d.id;
    g.append(t); m.append(g);
  }
  for (const s of SITES) {
    const g = svg('g', { class: 'site' });
    g.append(svg('rect', { x: px(s.x) - 7, y: py(s.y) - 7, width: 14, height: 14, rx: 2 }));
    const t = svg('text', { x: px(s.x) + 10, y: py(s.y) + 4 }); t.textContent = `${s.id} ${s.name.split(' ').slice(0, 2).join(' ')}`;
    g.append(t); m.append(g);
  }
  $('#legend').replaceChildren(
    ...DRIVERS.map((d) => el('span', {}, el('i', { style: `background:${DRIVER_VAR[d.id]}` }), `${d.name.split(' ')[0]}, ${d.vehicle}, ${d.capacity_lbs} lbs`)),
    el('span', { text: 'Square: partner site. Circle: donor (filled once picked up).' }));
  renderTimeline(routes);
}

const T0 = 7 * 60, T1 = 20 * 60;
const tx = (min) => `${((Math.min(Math.max(min, T0), T1) - T0) / (T1 - T0)) * 100}%`;
function renderTimeline(routes) {
  const rows = routes.map((r) => {
    const track = el('div', { class: 'tl-track' });
    const [s0, s1] = r.driver.shift.map(hm);
    track.append(el('div', { class: 'tl-shift', style: `left:${tx(s0)};width:calc(${tx(s1)} - ${tx(s0)})` }));
    for (const s of r.stops) {
      const lot = state.lots.find((l) => l.id === s.lot_id);
      const stop = el('div', { class: `tl-stop ${s.kind}`, style: `left:${tx(s.start)};background:${DRIVER_VAR[r.driver.id]}`, title: `${fmt(s.start)} ${s.kind} ${s.qty} lbs ${lot?.item} at ${s.at}`, text: s.at });
      track.append(stop);
    }
    return el('div', { class: 'tl-row' }, el('span', { text: `${r.driver.name.split(' ')[0]} ${r.driver.shift.join('-')}` }), track);
  });
  const axis = el('div');
  for (let h = 8; h <= 20; h += 2) axis.append(el('span', { class: h % 4 ? 'minor' : '', style: `left:${tx(h * 60)}`, text: `${h}:00` }));
  $('#timeline').replaceChildren(...rows, el('div', { class: 'tl-axis' }, el('i'), axis));
}

function renderLots() {
  const body = $('#lots tbody');
  if (!state.lots.length) { body.replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'empty', text: 'No lots yet.' }))); return; }
  body.replaceChildren(...state.lots.map((l) => {
    const asg = state.assignments.filter((a) => a.lot_id === l.id);
    const left = remaining(state, l.id);
    const human = state.human.find((h) => h.lot_id === l.id);
    const dest = el('td', {},
      ...asg.map((a) => el('span', { class: 'sub', text: `${a.qty} lbs to ${a.site_id} ${SITES.find((s) => s.id === a.site_id).name} by ${DRIVERS.find((d) => d.id === a.driver_id).name.split(' ')[0]}` })),
      human ? el('span', { class: 'chip warn', text: `${human.lbs} lbs to human review` }) : null,
      !asg.length && !human ? el('span', { class: 'sub', text: left > 0 ? 'not placed yet' : '' }) : null);
    return el('tr', {},
      el('td', { text: l.id }),
      el('td', {}, l.item, el('span', { class: 'sub', text: l.donor })),
      el('td', { text: l.temp_class }),
      el('td', { class: 'n', text: String(l.qty) }),
      el('td', { text: l.use_by }),
      dest);
  }));
}

function renderHuman() {
  const items = [
    ...state.flags.map((f) => el('li', {}, el('b', { text: `${f.message_id} ${DONORS.find((d) => d.id === f.message_id).from}: ${f.reason_code.replace('_', ' ')}` }), f.note, el('small', { text: ` Quote: "${f.quote}"` }))),
    ...state.human.map((h) => { const l = state.lots.find((x) => x.id === h.lot_id); return el('li', {}, el('b', { text: `${h.lot_id} ${l.item}, ${h.lbs} lbs not placed` }), h.reason); }),
  ];
  $('#human').replaceChildren(...(items.length ? items : [el('li', { class: 'empty', text: 'Nothing yet.' })]));
}

function renderDrafts() {
  const name = (id) => DRIVERS.find((d) => d.id === id)?.name || SITES.find((s) => s.id === id)?.name || DONORS.find((d) => d.id === id)?.from || id;
  const kind = (id) => (id.startsWith('D') ? 'driver' : id.startsWith('S') ? 'site' : 'donor');
  $('#drafts').replaceChildren(...(state.drafts.length ? state.drafts.map((d) => el('article', {},
    el('header', {}, el('b', { text: name(d.recipient_id) }), el('span', { class: 'chip ok', text: `${kind(d.recipient_id)}, checked` })),
    el('p', { text: d.text }))) : [el('p', { class: 'empty', text: 'No messages yet.' })]));
}

function renderMetrics() {
  const m = metrics(state);
  $('#m-rec').textContent = m.recorded_lbs.toLocaleString('en-US');
  $('#m-routed').textContent = m.routed_lbs.toLocaleString('en-US');
  $('#m-meals').textContent = Math.floor(m.routed_lbs / LBS_PER_MEAL).toLocaleString('en-US');
  $('#m-rej').textContent = String(stopped);
  $('#m-human').textContent = String(state.flags.length + state.human.length);
  $('#v-count').textContent = `${checks} checks`;
}

function renderAll() { renderInbox(); renderMap(); renderLots(); renderHuman(); renderDrafts(); renderMetrics(); }

// ---------- trace ----------
const VERIFIED = new Set(['record_lot', 'flag_message', 'check_assignment', 'assign', 'leave_for_human', 'dispatch_done', 'draft_message', 'messages_done', 'unassign']);
function trace(e) {
  const list = $('#trace');
  list.querySelector('.empty')?.remove();
  const short = { intake: 'Intake', dispatch: 'Dispatch', messenger: 'Messenger' }[e.role];
  let li;
  if (e.type === 'thinking') {
    list.querySelector('li.think')?.remove();
    li = el('li', { class: 'think' }, el('span', { class: 'role', text: short }), `thinking (turn ${e.turn + 1})`);
  } else if (e.type === 'say') {
    li = el('li', { class: 'info' }, el('span', { class: 'role', text: short }), e.text);
  } else if (e.type === 'limit') {
    li = el('li', { class: 'bad' }, el('span', { class: 'role', text: short }), 'turn limit reached; unresolved items stay open for a human');
  } else if (e.type === 'tool') {
    list.querySelector('li.think')?.remove();
    if (VERIFIED.has(e.name)) checks++;
    const bad = e.verdict === 'rejected' || e.verdict === 'would fail';
    if (e.verdict === 'rejected') stopped++;
    const arg = e.args?.message_id || e.args?.lot_id || e.args?.recipient_id || e.args?.assignment_id || '';
    li = el('li', { class: bad ? 'bad' : e.verdict === 'read' ? 'info' : 'ok' },
      el('span', { class: 'role', text: short }),
      el('span', { class: 'tool', text: `${e.name}(${arg}) ` }),
      el('b', { text: e.verdict }), e.text ? ` ${e.text}` : '',
      ...(e.codes || []).map((c) => el('span', { class: 'code' }, `${c.code} `, el('span', { class: 'detail', text: c.detail || '' }))));
    if (e.args?.message_id) document.getElementById(`in-${e.args.message_id}`)?.classList.add('active');
  }
  if (li) { list.append(li); list.scrollTop = list.scrollHeight; }
  if (e.type === 'tool') renderAll();
}

function setStage(role, phase) {
  const node = document.querySelector(`.stage[data-role="${role}"]`);
  node.classList.toggle('running', phase === 'start');
  node.classList.toggle('done', phase === 'end');
  node.querySelector('.st').textContent = phase === 'start' ? 'running' : phase === 'end' ? 'done' : 'waiting';
}

function status(text, err = false) { const s = $('#status'); s.textContent = text; s.classList.toggle('err', err); }

// ---------- model access ----------
const sleep = (ms, signal) => new Promise((res, rej) => { const t = setTimeout(res, ms); signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('stopped')); }, { once: true }); });

function liveModel(signal) {
  return async (role, contents) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const key = $('#key').value.trim();
      const r = await fetch('/api/step', { method: 'POST', signal, headers: { 'content-type': 'application/json', ...(key ? { 'x-gemini-key': key } : {}) }, body: JSON.stringify({ role, contents }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      if (j.retry_after && attempt < 4) { status(`${j.message} Waiting ${j.retry_after}s.`); await sleep(j.retry_after * 1000, signal); continue; }
      throw new Error(j.message || `HTTP ${r.status}`);
    }
    throw new Error('The model did not answer after several tries.');
  };
}

async function replayModel() {
  const r = await fetch('runs/recorded.json');
  if (!r.ok) throw new Error('No recorded run in this build.');
  const rec = await r.json();
  const idx = { intake: 0, dispatch: 0, messenger: 0 };
  status(`Replaying a real Gemini session (${[...new Set(Object.values(rec.models).flat())].join(', ')}) recorded ${rec.recorded_at.slice(0, 16).replace('T', ' ')} UTC. Tools and verifier run live.`);
  return async (role) => {
    await sleep(Number(new URLSearchParams(location.search).get('pace')) || 450);
    const content = rec.replies[role][idx[role]++];
    if (!content) throw new Error('The recording ended early.');
    return { content };
  };
}

async function start(mode) {
  if (running) return;
  reset();
  const ctrl = new AbortController();
  running = ctrl;
  for (const b of ['#btn-live', '#btn-replay']) $(b).disabled = true;
  try {
    const callModel = mode === 'live' ? liveModel(ctrl.signal) : await replayModel();
    if (mode === 'live') status('Running Gemini live. Each agent step is verified before it changes anything.');
    const res = await runPipeline({ state, callModel, onEvent: trace, onStage: setStage, signal: ctrl.signal });
    const m = metrics(state);
    const open = Object.entries(res).filter(([, v]) => !v.finished).map(([k]) => ROLES[k].title);
    status(`${m.routed_lbs} of ${m.recorded_lbs} recorded lbs routed, about ${Math.floor(m.routed_lbs / LBS_PER_MEAL)} meals. ${stopped} proposals stopped by the verifier.${open.length ? ` Unfinished: ${open.join(', ')}.` : ''}`);
  } catch (e) {
    if (e.message !== 'stopped') status(`${e.message} Nothing unverified was committed. Try the recorded run.`, true);
  } finally {
    running = null;
    for (const b of ['#btn-live', '#btn-replay']) $(b).disabled = false;
    renderAll();
  }
}

function reset() {
  running?.abort();
  running = null;
  state = newState();
  checks = 0; stopped = 0;
  $('#trace').replaceChildren(el('li', { class: 'empty', text: "Every tool call the agents make shows up here with the verifier's verdict." }));
  for (const r of ['intake', 'dispatch', 'messenger']) setStage(r, 'idle');
  document.querySelectorAll('.stage').forEach((s) => s.classList.remove('running', 'done'));
  for (const b of ['#btn-live', '#btn-replay']) $(b).disabled = false;
  renderAll();
}

$('#btn-live').addEventListener('click', () => start('live'));
$('#btn-replay').addEventListener('click', () => start('replay'));
$('#btn-reset').addEventListener('click', () => { reset(); status('Reset.'); });
renderAll();
if (new URLSearchParams(location.search).get('autoplay') === 'replay') start('replay');
