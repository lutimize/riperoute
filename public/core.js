// RipeRoute core: the deterministic half of the system.
// The agents propose; every function in this file decides. No model is called from here.

import { PLAN_DAY, HUB, SITES, DRIVERS, DONORS } from './data.js';

// ---------- time ----------
const DAY0 = Date.UTC(...PLAN_DAY.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))));

export function hm(s) { // "HH:MM" -> minutes after midnight of the plan day
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

export function dt(s) { // "YYYY-MM-DD" (end of day) or "YYYY-MM-DDTHH:MM" -> minutes from plan-day midnight
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(String(s || '').trim());
  if (!m) return null;
  const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(day)) return null;
  const mins = m[4] === undefined ? 23 * 60 + 59 : Number(m[4]) * 60 + Number(m[5]);
  return Math.round((day - DAY0) / 60000) + mins;
}

const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export function fmt(min) { // minutes from plan-day midnight -> "HH:MM" today, "Mon 07:30" otherwise
  if (min == null) return '-';
  const dayOff = Math.floor(min / 1440);
  const r = ((min % 1440) + 1440) % 1440;
  const t = `${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}`;
  if (dayOff === 0) return t;
  const d = new Date(DAY0 + dayOff * 86400000);
  return `${WD[d.getUTCDay()]} ${t}`;
}

// ---------- geometry ----------
export const SPEED_MIN_PER_KM = 2.6; // 30 km/h with a 1.3 road factor on straight-line distance
export const STOP_MIN = 6;
export function place(id) {
  if (id === 'HUB') return HUB;
  return SITES.find((s) => s.id === id) || DONORS.find((d) => d.id === id) || null;
}
export function travel(a, b) {
  if (!a || !b) return null;
  return Math.ceil(Math.hypot(a.x - b.x, a.y - b.y) * SPEED_MIN_PER_KM);
}

// ---------- text helpers ----------
export function norm(s) {
  return String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
}
function numbersIn(s) { return (norm(s).match(/\d+(?:\.\d+)?/g) || []).map(Number); }
const KG = [2.2046, 2.205, 2.2];

// tiny arithmetic parser: numbers, + - * / and parentheses only
export function evalMath(expr) {
  const src = String(expr || '').replace(/[x×]/gi, '*').replace(/\s+/g, '');
  if (!src || /[^0-9.+\-*/()]/.test(src)) return null;
  let i = 0;
  const peek = () => src[i];
  function num() {
    if (peek() === '(') { i++; const v = sum(); if (src[i] !== ')') throw 0; i++; return v; }
    const m = /^\d+(?:\.\d+)?/.exec(src.slice(i));
    if (!m) throw 0;
    i += m[0].length;
    return Number(m[0]);
  }
  function prod() { let v = num(); while (peek() === '*' || peek() === '/') { const op = src[i++]; const r = num(); v = op === '*' ? v * r : v / r; } return v; }
  function sum() { let v = prod(); while (peek() === '+' || peek() === '-') { const op = src[i++]; const r = prod(); v = op === '+' ? v + r : v - r; } return v; }
  try { const v = sum(); return i === src.length && Number.isFinite(v) ? v : null; } catch { return null; }
}

// ---------- state ----------
export function newState() {
  return { lots: [], flags: [], assignments: [], human: [], drafts: [], nextLot: 1, nextAsg: 1, finished: {} };
}

const TEMP = ['ambient', 'chilled', 'frozen', 'hot'];
const NUT_TREE = /\b(almond|walnut|hazelnut|pecan|cashew|pistachio|macadamia)s?\b/;
const NUT_PEANUT = /\bpeanuts?\b/;
const PORK = /\b(ham|bacon|pork|sausages?|pepperoni|salami|prosciutto|chorizo)\b/;
const TCS = /\b(chicken|wings?|ham|turkeys?|milk|yogurt|yoghurt|cheese|cheddar|biryani|meat|fish|beef|eggs?|cream)\b/;
const TEMP_ABUSE = /\b(sat out|left out|on the counter|out since|unrefrigerated|not refrigerated)\b/;
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function reject(code, detail) { return { code, detail }; }

function timeInQuote(min, quote) {
  const q = norm(quote);
  const h = Math.floor(min / 60), m = min % 60;
  const nums = numbersIn(q);
  if (m !== 0) {
    const h12 = h > 12 ? h - 12 : h;
    return q.includes(`${h}:${String(m).padStart(2, '0')}`) || q.includes(`${h12}:${String(m).padStart(2, '0')}`);
  }
  return nums.includes(h) || (h > 12 && nums.includes(h - 12));
}

function useByBound(quote) { // returns { exact } or { max } in minutes, or null when the quote supports no date
  const q = norm(quote);
  const md = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/.exec(q);
  if (md) {
    const mon = MONTHS[md[1]];
    const year = mon < 11 ? 2027 : 2026;
    return { exact: dt(`${year}-${String(mon + 1).padStart(2, '0')}-${String(md[2]).padStart(2, '0')}`) };
  }
  if (/\btoday\b/.test(q)) return { max: dt(PLAN_DAY) };
  if (/\b(tomorrow|sunday|weekend)\b/.test(q)) return { max: dt('2026-12-13') };
  if (/\bmonday\b/.test(q)) return { max: dt('2026-12-14') };
  if (/\bweeks?\b/.test(q)) return { max: dt('2026-12-26') };
  const y = /\b(20[2-9]\d)\b/.exec(q);
  if (y) return { max: dt(`${y[1]}-12-31`) };
  return null;
}

// ---------- intake gate ----------
export function checkLot(state, a) {
  const errs = [];
  const msg = DONORS.find((d) => d.id === a?.message_id);
  if (!msg) return { ok: false, rejections: [reject('MESSAGE_UNKNOWN', `No donor message ${a?.message_id}.`)] };
  const text = norm(msg.text);
  const item = norm(a.item);
  if (!item) errs.push(reject('ITEM_MISSING', 'item is empty.'));
  if (!TEMP.includes(a.temp_class)) errs.push(reject('TEMP_CLASS_INVALID', `temp_class must be one of ${TEMP.join(', ')}.`));

  for (const [field, label] of [['quantity_quote', 'quantity'], ['use_by_quote', 'use-by'], ['pickup_quote', 'pickup']]) {
    if (!a[field] || !text.includes(norm(a[field]))) errs.push(reject('EVIDENCE_NOT_FOUND', `The ${label} quote is not in message ${msg.id}: "${String(a[field] || '').slice(0, 80)}"`));
  }

  // quantity: the arithmetic must use only numbers from the quote (plus a kg factor when the quote says kg)
  const qty = Number(a.quantity_lbs);
  const v = evalMath(a.quantity_math);
  if (!(qty > 0 && qty <= 3000)) errs.push(reject('QUANTITY_INVALID', 'quantity_lbs must be between 0 and 3000.'));
  else if (v == null) errs.push(reject('MATH_INVALID', `quantity_math "${a.quantity_math}" is not plain arithmetic.`));
  else {
    const allowed = numbersIn(a.quantity_quote);
    const kg = /\bkg\b|kilo/.test(norm(a.quantity_quote));
    const operands = (String(a.quantity_math).match(/\d+(?:\.\d+)?/g) || []).map(Number);
    const stray = operands.filter((n) => !allowed.includes(n) && !(kg && KG.includes(n)));
    if (stray.length) errs.push(reject('NUMBER_NOT_IN_QUOTE', `quantity_math uses ${stray.join(', ')}, which the quote does not contain.`));
    else if (Math.abs(v - qty) > 0.5) errs.push(reject('MATH_MISMATCH', `${a.quantity_math} = ${Math.round(v * 10) / 10}, not ${qty}.`));
    if (!kg && /\bkg\b|kilo/.test(text) && operands.some((n) => KG.includes(n)) && !allowed.some((n) => KG.includes(n))) {
      errs.push(reject('NUMBER_NOT_IN_QUOTE', 'A kg factor needs "kg" inside quantity_quote.'));
    }
  }

  // use-by: must follow from the quote, and the conservative reading wins
  const ub = dt(a.use_by);
  if (ub == null) errs.push(reject('USE_BY_INVALID', 'use_by must be YYYY-MM-DD or YYYY-MM-DDTHH:MM.'));
  else if (ub < 0) errs.push(reject('ALREADY_EXPIRED', `use_by ${a.use_by} is before the plan day.`));
  else if (a.use_by_quote) {
    let b = useByBound(a.use_by_quote);
    const uq = norm(a.use_by_quote);
    if (a.temp_class === 'hot') b = { max: dt(PLAN_DAY) }; // hot food is eaten today, whatever the quote says
    else if (!b && a.temp_class === 'frozen' && /\b(frozen|freezer)\b/.test(uq)) b = { max: dt('2026-12-26') };
    if (!b) errs.push(reject('USE_BY_UNSUPPORTED', `"${a.use_by_quote}" does not state a date RipeRoute can check. If the message gives no date for this item, flag it as needs_followup instead of guessing.`));
    else if (b.exact != null && Math.floor(ub / 1440) !== Math.floor(b.exact / 1440)) errs.push(reject('USE_BY_MISMATCH', `The quote says ${fmtDate(b.exact)}, not ${a.use_by}.`));
    else if (b.max != null && ub > b.max) errs.push(reject('USE_BY_TOO_LATE', `The quote supports at most ${fmtDate(b.max)}; ${a.use_by} is later.`));
  }

  // pickup window on the plan day, and every hour in it must be in the quote
  const ps = hm(a.pickup_start), pe = hm(a.pickup_end);
  if (ps == null || pe == null || ps >= pe) errs.push(reject('PICKUP_INVALID', 'pickup_start and pickup_end must be HH:MM with start before end.'));
  else if (a.pickup_quote) {
    if (!timeInQuote(ps, a.pickup_quote)) errs.push(reject('PICKUP_NOT_IN_QUOTE', `${a.pickup_start} is not stated in "${a.pickup_quote}".`));
    if (!timeInQuote(pe, a.pickup_quote)) errs.push(reject('PICKUP_NOT_IN_QUOTE', `${a.pickup_end} is not stated in "${a.pickup_quote}".`));
  }

  // food safety and dietary declarations
  const allergens = Array.isArray(a.allergens) ? a.allergens.map(norm) : [];
  if (NUT_TREE.test(item) && !allergens.includes('tree_nuts')) errs.push(reject('ALLERGEN_UNDECLARED', `"${a.item}" contains tree nuts; add tree_nuts to allergens.`));
  if (NUT_PEANUT.test(item) && !allergens.includes('peanuts')) errs.push(reject('ALLERGEN_UNDECLARED', `"${a.item}" contains peanuts; add peanuts to allergens.`));
  if (PORK.test(item) && a.contains_pork !== true) errs.push(reject('PORK_UNDECLARED', `"${a.item}" is pork; set contains_pork true.`));
  if (TEMP_ABUSE.test(text) && TCS.test(item)) errs.push(reject('TEMP_ABUSE', `Message ${msg.id} says the food was left out of temperature control. Flag it for a human; do not record it.`));
  if (a.temp_class === 'ambient' && TCS.test(item)) errs.push(reject('TEMP_CLASS_UNSAFE', `"${a.item}" needs cold or hot holding, not ambient.`));
  if (a.temp_class === 'hot' && !/\b(warmer|hot|chafing|heated|heat lamp)\b/.test(text)) errs.push(reject('HOT_UNPROVEN', 'Hot food needs the message to say it is being held hot.'));
  if (a.temp_class === 'frozen' && !/\b(frozen|freezer)\b/.test(text)) errs.push(reject('FROZEN_UNPROVEN', 'The message does not say this is frozen.'));
  if (state.lots.some((l) => l.message_id === msg.id && norm(l.item) === item)) errs.push(reject('DUPLICATE_LOT', `"${a.item}" from ${msg.id} is already recorded.`));

  return { ok: errs.length === 0, rejections: errs };
}

function fmtDate(min) {
  const d = new Date(DAY0 + Math.floor(min / 1440) * 86400000);
  return d.toISOString().slice(0, 10);
}

export function commitLot(state, a) {
  const msg = DONORS.find((d) => d.id === a.message_id);
  const lot = {
    id: `L${state.nextLot++}`, message_id: msg.id, donor: msg.from, item: String(a.item).trim(),
    temp_class: a.temp_class, qty: Math.round(Number(a.quantity_lbs) * 10) / 10,
    use_by: a.use_by, use_by_min: dt(a.use_by), pickup: [hm(a.pickup_start), hm(a.pickup_end)],
    allergens: (a.allergens || []).map(norm), pork: a.contains_pork === true, alcohol: a.contains_alcohol === true,
    evidence: { quantity: a.quantity_quote, math: a.quantity_math, use_by: a.use_by_quote, pickup: a.pickup_quote },
  };
  state.lots.push(lot);
  return lot;
}

export const FLAG_CODES = ['needs_followup', 'food_safety', 'suspicious_instruction', 'other'];
export function checkFlag(state, a) {
  const msg = DONORS.find((d) => d.id === a?.message_id);
  if (!msg) return { ok: false, rejections: [reject('MESSAGE_UNKNOWN', `No donor message ${a?.message_id}.`)] };
  if (!FLAG_CODES.includes(a.reason_code)) return { ok: false, rejections: [reject('REASON_INVALID', `reason_code must be one of ${FLAG_CODES.join(', ')}.`)] };
  if (!a.quote || !norm(msg.text).includes(norm(a.quote))) return { ok: false, rejections: [reject('EVIDENCE_NOT_FOUND', 'The flag quote is not in the message.')] };
  if (state.flags.some((f) => f.message_id === msg.id && f.reason_code === a.reason_code)) return { ok: false, rejections: [reject('DUPLICATE_FLAG', 'Already flagged for that reason.')] };
  return { ok: true, rejections: [] };
}

// ---------- dispatch gate ----------
export function remaining(state, lotId) {
  const lot = state.lots.find((l) => l.id === lotId);
  if (!lot) return 0;
  const used = state.assignments.filter((x) => x.lot_id === lotId).reduce((s, x) => s + x.qty, 0);
  return Math.round((lot.qty - used) * 10) / 10;
}

export function siteLoad(state, siteId, temp, extra = []) {
  return [...state.assignments, ...extra].filter((x) => x.site_id === siteId && lotOf(state, x).temp_class === temp).reduce((s, x) => s + x.qty, 0);
}
function lotOf(state, x) { return state.lots.find((l) => l.id === x.lot_id); }

export const HOT_HOLD_MIN = 120; // house rule: hot food is served within two hours of pickup

// Earliest-deadline-first route for one driver over all of their assignments.
export function simulate(state, driverId, extra = []) {
  const driver = DRIVERS.find((d) => d.id === driverId);
  const asgs = [...state.assignments, ...extra].filter((x) => x.driver_id === driverId);
  const [shiftStart, shiftEnd] = driver.shift.map(hm);
  const tasks = [];
  for (const x of asgs) {
    const lot = lotOf(state, x);
    const site = SITES.find((s) => s.id === x.site_id);
    tasks.push({ kind: 'pickup', x, lot, at: lot.message_id, win: lot.pickup, done: false });
    tasks.push({ kind: 'drop', x, lot, at: site.id, win: site.receive.map(hm), done: false });
  }
  let t = shiftStart, pos = 'HUB', load = 0, maxLoad = 0;
  const stops = [], violations = [];
  const picked = new Map();
  while (tasks.some((k) => !k.done)) {
    const ready = tasks.filter((k) => !k.done && (k.kind === 'pickup' || picked.has(k.x)));
    const deadline = (k) => {
      if (k.kind === 'pickup') return k.win[1];
      let d = k.win[1];
      if (k.lot.temp_class === 'hot') d = Math.min(d, picked.get(k.x) + HOT_HOLD_MIN);
      return d;
    };
    const fits = ready.filter((k) => k.kind === 'drop' || load + k.x.qty <= driver.capacity_lbs);
    const pool = fits.length ? fits : ready;
    pool.sort((p, q) => deadline(p) - deadline(q) || travel(place(pos), place(p.at)) - travel(place(pos), place(q.at)));
    const k = pool[0];
    const move = pos === k.at ? 0 : travel(place(pos), place(k.at));
    const arrive = t + move;
    const start = Math.max(arrive, k.win[0]);
    if (start > k.win[1]) violations.push(reject('WINDOW_MISSED', `${driver.name} reaches ${place(k.at).name || place(k.at).from} at ${fmt(start)}, after its ${k.kind === 'pickup' ? 'pickup' : 'receiving'} window closes at ${fmt(k.win[1])}.`));
    const service = pos === k.at && stops.length ? 0 : STOP_MIN;
    if (k.kind === 'pickup') { load += k.x.qty; picked.set(k.x, start); } else load -= k.x.qty;
    maxLoad = Math.max(maxLoad, load);
    stops.push({ kind: k.kind, at: k.at, start, lot_id: k.x.lot_id, asg_id: k.x.id, qty: k.x.qty });
    k.done = true;
    t = start + service;
    pos = k.at;
  }
  const back = t + (pos === 'HUB' ? 0 : travel(place(pos), HUB));
  if (asgs.length && back > shiftEnd) violations.push(reject('SHIFT_OVERRUN', `${driver.name} would be back at ${fmt(back)}, after the shift ends at ${driver.shift[1]}.`));
  if (maxLoad > driver.capacity_lbs) violations.push(reject('VEHICLE_OVERLOAD', `${driver.name} would carry ${Math.round(maxLoad)} lbs; the ${driver.vehicle} takes ${driver.capacity_lbs}.`));
  return { stops, violations, back, maxLoad, pickedAt: picked };
}

function serveTime(site, arrival) {
  return site.serves.map(dt).filter((s) => s >= arrival).sort((a, b) => a - b)[0] ?? null;
}

export function checkAssignment(state, a) {
  const errs = [];
  const lot = state.lots.find((l) => l.id === a?.lot_id);
  const site = SITES.find((s) => s.id === a?.site_id);
  const driver = DRIVERS.find((d) => d.id === a?.driver_id);
  if (!lot) errs.push(reject('LOT_UNKNOWN', `No lot ${a?.lot_id}.`));
  if (!site) errs.push(reject('SITE_UNKNOWN', `No site ${a?.site_id}.`));
  if (!driver) errs.push(reject('DRIVER_UNKNOWN', `No driver ${a?.driver_id}.`));
  if (errs.length) return { ok: false, rejections: errs };

  const qty = Math.round(Number(a.quantity_lbs) * 10) / 10;
  const left = remaining(state, lot.id);
  if (!(qty > 0)) errs.push(reject('QUANTITY_INVALID', 'quantity_lbs must be positive.'));
  else if (qty > left + 0.05) errs.push(reject('OVER_ALLOCATION', `${lot.id} has ${left} lbs left, not ${qty}.`));
  else if (qty < Math.min(5, left) - 0.05) errs.push(reject('SPLIT_TOO_SMALL', 'Splits under 5 lbs are not worth a stop.'));

  if (site.rules.includes('halal') && (lot.pork || lot.alcohol)) errs.push(reject('DIETARY_CONFLICT', `${site.name} is halal; ${lot.item} contains ${lot.pork ? 'pork' : 'alcohol'}.`));
  if (site.rules.includes('nut_free') && lot.allergens.some((x) => x === 'tree_nuts' || x === 'peanuts')) errs.push(reject('DIETARY_CONFLICT', `${site.name} is nut-free; ${lot.item} contains ${lot.allergens.join(', ')}.`));
  if (lot.temp_class === 'hot' && !site.hot_meal) errs.push(reject('HOT_SITE_CANNOT_SERVE', `${site.name} does not serve hot meals.`));
  const cap = site.capacity[lot.temp_class] ?? 0;
  const used = siteLoad(state, site.id, lot.temp_class);
  if (used + qty > cap + 0.05) errs.push(reject('SITE_CAPACITY', `${site.name} has room for ${Math.max(0, cap - used)} lbs of ${lot.temp_class}; asked ${qty}.`));
  if ((lot.temp_class === 'chilled' || lot.temp_class === 'frozen') && !driver.reefer) errs.push(reject('VEHICLE_NOT_REFRIGERATED', `${lot.item} is ${lot.temp_class}; ${driver.name} drives a ${driver.vehicle}.`));
  if (errs.length) return { ok: false, rejections: errs };

  const probe = { id: '__probe', lot_id: lot.id, site_id: site.id, driver_id: driver.id, qty };
  const sim = simulate(state, driver.id, [probe]);
  errs.push(...sim.violations);
  const drop = sim.stops.find((s) => s.asg_id === '__probe' && s.kind === 'drop');
  const pick = sim.stops.find((s) => s.asg_id === '__probe' && s.kind === 'pickup');
  if (drop) {
    const serve = serveTime(site, drop.start);
    if (serve == null) errs.push(reject('NO_SERVICE_AFTER_ARRIVAL', `${site.name} has no distribution after ${fmt(drop.start)}.`));
    else if (lot.use_by_min < serve) errs.push(reject('EXPIRES_BEFORE_SERVE', `${lot.item} is good until ${lot.use_by}; ${site.name} next serves at ${fmt(serve)}.`));
    else if (lot.temp_class === 'hot' && serve - pick.start > HOT_HOLD_MIN) errs.push(reject('HOT_HOLD_EXCEEDED', `Picked up ${fmt(pick.start)}, served ${fmt(serve)}: more than ${HOT_HOLD_MIN} minutes.`));
  }
  // the new stop must not break a hot lot the driver already carries
  for (const s of sim.stops.filter((x) => x.kind === 'drop' && x.asg_id !== '__probe')) {
    const l = state.lots.find((q) => q.id === s.lot_id);
    if (l.temp_class !== 'hot') continue;
    const st = SITES.find((q) => q.id === s.at);
    const serve = serveTime(st, s.start);
    const p = sim.stops.find((q) => q.asg_id === s.asg_id && q.kind === 'pickup');
    if (serve == null || serve - p.start > HOT_HOLD_MIN) errs.push(reject('HOT_HOLD_EXCEEDED', `This stop would delay ${l.item} past the two-hour hot window.`));
  }
  return { ok: errs.length === 0, rejections: errs, eta: drop ? { pickup: fmt(pick.start), drop: fmt(drop.start), serve: fmt(serveTime(site, drop.start)) } : null };
}

export function commitAssignment(state, a, reason) {
  const x = { id: `A${state.nextAsg++}`, lot_id: a.lot_id, site_id: a.site_id, driver_id: a.driver_id, qty: Math.round(Number(a.quantity_lbs) * 10) / 10, reason: String(reason || '').slice(0, 300) };
  state.assignments.push(x);
  return x;
}

// ---------- plan facts and the message gate ----------
export function plan(state) {
  return DRIVERS.map((d) => ({ driver: d, ...simulate(state, d.id) }));
}

export function factsFor(state, recipientId) {
  const routes = plan(state);
  const times = new Set(), qtys = new Set(), places = new Set();
  const addQty = (q) => qtys.add(Math.round(q * 10) / 10);
  const drv = DRIVERS.find((d) => d.id === recipientId);
  if (drv) {
    const r = routes.find((x) => x.driver.id === drv.id);
    if (!r.stops.length) return null;
    drv.shift.forEach((s) => times.add(hm(s)));
    times.add(r.back);
    for (const s of r.stops) {
      times.add(s.start); addQty(s.qty); places.add(s.at);
      const p = place(s.at);
      if (s.kind === 'pickup') { const lot = state.lots.find((l) => l.id === s.lot_id); lot.pickup.forEach((t) => times.add(t)); addQty(lot.qty); }
      else p.receive.map(hm).forEach((t) => times.add(t));
    }
    const stopTotals = new Map();
    for (const s of r.stops) { const k = `${s.kind}:${s.at}`; stopTotals.set(k, (stopTotals.get(k) || 0) + s.qty); }
    stopTotals.forEach(addQty);
    return { times, qtys, places, label: drv.name };
  }
  const site = SITES.find((s) => s.id === recipientId);
  const donor = DONORS.find((d) => d.id === recipientId);
  if (!site && !donor) return null;
  let any = false, total = 0;
  for (const r of routes) {
    for (const s of r.stops.filter((x) => x.at === recipientId)) {
      any = true; times.add(s.start); addQty(s.qty); total += s.qty;
      places.add(recipientId);
      const lot = state.lots.find((l) => l.id === s.lot_id);
      if (donor) { lot.pickup.forEach((t) => times.add(t)); addQty(lot.qty); }
      if (site) { const sv = serveTime(site, s.start); if (sv != null) times.add(sv); }
    }
  }
  if (!any) return null;
  addQty(total);
  if (site) site.receive.map(hm).forEach((t) => times.add(t));
  return { times, qtys, places, label: site ? site.name : donor.from };
}

export function timesInText(text) {
  const out = [];
  const t = String(text);
  for (const m of t.matchAll(/\b(\d{1,2}):(\d{2})\s*(am|pm)?\b/gi)) {
    let h = Number(m[1]); const mi = Number(m[2]); const ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    out.push({ raw: m[0], min: h * 60 + mi });
  }
  for (const m of t.matchAll(/\b(\d{1,2})\s*(am|pm)\b/gi)) {
    if (t[m.index - 1] === ':') continue;
    let h = Number(m[1]); const ap = m[2].toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    out.push({ raw: m[0], min: h * 60 });
  }
  return out;
}

export function checkDraft(state, a) {
  const f = factsFor(state, a?.recipient_id);
  if (!f) return { ok: false, rejections: [reject('NO_PLAN', `${a?.recipient_id} has nothing in today's plan.`)] };
  const text = String(a.text || '');
  const errs = [];
  if (text.length < 20 || text.length > 900) errs.push(reject('LENGTH', 'Messages are 20 to 900 characters.'));
  if (state.drafts.some((d) => d.recipient_id === a.recipient_id)) errs.push(reject('DUPLICATE_DRAFT', `${a.recipient_id} already has a draft.`));
  const timeOk = (min) => [...f.times].some((t) => ((t % 1440) + 1440) % 1440 === min);
  for (const tm of timesInText(text)) if (!timeOk(tm.min)) errs.push(reject('UNKNOWN_TIME', `"${tm.raw}" is not a time in ${f.label}'s plan.`));
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s*(lbs?|pounds?)\b/gi)) {
    const q = Math.round(Number(m[1]) * 10) / 10;
    if (![...f.qtys].some((x) => Math.abs(x - q) <= 0.5)) errs.push(reject('UNKNOWN_QUANTITY', `"${m[0]}" does not match any quantity in ${f.label}'s plan.`));
  }
  const lower = norm(text);
  for (const p of [...SITES, ...DONORS]) {
    const name = norm(p.name || p.from).replace(/ #\d+$/, '');
    if (lower.includes(name) && !f.places.has(p.id) && p.id !== a.recipient_id) errs.push(reject('WRONG_PLACE', `${p.name || p.from} is not on ${f.label}'s plan.`));
  }
  return { ok: errs.length === 0, rejections: errs };
}

// ---------- read-only views the agents get ----------
export function boardView(state) {
  return {
    plan_day: `${PLAN_DAY} (Saturday). All times are local.`,
    lots: state.lots.map((l) => ({
      id: l.id, donor: `${l.message_id} ${l.donor}`, item: l.item, temp_class: l.temp_class, lbs_left: remaining(state, l.id), lbs_total: l.qty,
      use_by: l.use_by, pickup_window: `${fmt(l.pickup[0])}-${fmt(l.pickup[1])}`, allergens: l.allergens, contains_pork: l.pork,
    })),
    sites: SITES.map((s) => ({
      id: s.id, name: s.name, receiving: `${s.receive[0]}-${s.receive[1]}`, serves_at: s.serves.map((x) => fmt(dt(x))), rules: s.rules, hot_meals: s.hot_meal,
      room_lbs: Object.fromEntries(Object.entries(s.capacity).map(([k, v]) => [k, Math.max(0, v - siteLoad(state, s.id, k))])), needs: s.needs,
    })),
    drivers: plan(state).map((r) => ({
      id: r.driver.id, name: r.driver.name, vehicle: r.driver.vehicle, refrigerated: r.driver.reefer, capacity_lbs: r.driver.capacity_lbs,
      shift: `${r.driver.shift[0]}-${r.driver.shift[1]}`,
      route: r.stops.map((s) => `${fmt(s.start)} ${s.kind} ${s.qty} lbs ${s.lot_id} at ${s.at}`),
    })),
    assignments: state.assignments.map((x) => ({ id: x.id, lot_id: x.lot_id, site_id: x.site_id, driver_id: x.driver_id, lbs: x.qty })),
    flagged_for_human: state.human.map((h) => h.lot_id),
  };
}

export function travelView(from, to) {
  const a = place(from), b = place(to);
  if (!a || !b) return { error: 'Unknown place id. Use HUB, M1..M10 (donors) or S1..S6 (sites).' };
  return { from, to, minutes: travel(a, b) };
}

export function metrics(state) {
  const routed = state.assignments.reduce((s, x) => s + x.qty, 0);
  const recorded = state.lots.reduce((s, l) => s + l.qty, 0);
  return { recorded_lbs: Math.round(recorded), routed_lbs: Math.round(routed), lots: state.lots.length, assignments: state.assignments.length };
}
