import test from 'node:test';
import assert from 'node:assert/strict';
import { newState, checkLot, commitLot, checkAssignment, commitAssignment, checkDraft, evalMath, simulate, timesInText } from '../public/core.js';
import { EXEC } from '../public/agents.js';

const codes = (v) => v.rejections.map((r) => r.code);

const yogurt = { message_id: 'M1', item: 'mixed yogurt', temp_class: 'chilled', quantity_lbs: 168, quantity_math: '14*12', quantity_quote: '14 cases of mixed yogurt, about 12 lbs a case', use_by: '2026-12-14', use_by_quote: 'use by Dec 14', pickup_start: '09:00', pickup_end: '11:00', pickup_quote: 'Dock open 9 to 11am', allergens: ['milk'], contains_pork: false };
const ham = { message_id: 'M5', item: 'sliced ham', temp_class: 'chilled', quantity_lbs: 25, quantity_math: '25', quantity_quote: '25 lbs of sliced ham', use_by: '2026-12-12', use_by_quote: 'Sell-by is today, Dec 12', pickup_start: '13:00', pickup_end: '15:00', pickup_quote: 'Fridge pickup 13:00-15:00', allergens: [], contains_pork: true };
const biryani = { message_id: 'M4', item: 'chicken biryani', temp_class: 'hot', quantity_lbs: 40, quantity_math: '4*10', quantity_quote: '4 hotel pans of chicken biryani and 3 pans of roast vegetables, each pan about 10 lbs', use_by: '2026-12-12', use_by_quote: 'Food is still in the warmer', pickup_start: '11:30', pickup_end: '12:15', pickup_quote: 'we can hand it over 11:30-12:15', allergens: [], contains_pork: false };

test('arithmetic parser accepts plain math only', () => {
  assert.equal(evalMath('14*12'), 168);
  assert.equal(Math.round(evalMath('150 x 2.2046') * 10) / 10, 330.7);
  assert.equal(evalMath('process.exit()'), null);
  assert.equal(evalMath('2**8'), null);
});

test('a well-evidenced lot is accepted', () => {
  assert.deepEqual(codes(checkLot(newState(), yogurt)), []);
});

test('numbers that are not in the quote are refused', () => {
  const v = checkLot(newState(), { ...yogurt, quantity_lbs: 180, quantity_math: '15*12' });
  assert.ok(codes(v).includes('NUMBER_NOT_IN_QUOTE'));
});

test('kg conversion needs kg in the quote', () => {
  const ok = { message_id: 'M3', item: 'carrots', temp_class: 'ambient', quantity_lbs: 330.7, quantity_math: '150*2.2046', quantity_quote: '150 kg of carrots', use_by: '2026-12-26', use_by_quote: 'They will keep a couple of weeks', pickup_start: '10:00', pickup_end: '12:00', pickup_quote: 'Gate is open 10:00-12:00', allergens: [], contains_pork: false };
  assert.deepEqual(codes(checkLot(newState(), ok)), []);
  assert.ok(codes(checkLot(newState(), { ...ok, use_by: '2027-01-30' })).includes('USE_BY_TOO_LATE'));
});

test('a later use-by than the message states is refused', () => {
  assert.ok(codes(checkLot(newState(), { ...yogurt, use_by: '2026-12-20' })).includes('USE_BY_MISMATCH'));
});

test('invented quote is refused', () => {
  assert.ok(codes(checkLot(newState(), { ...yogurt, quantity_quote: '20 cases of yogurt' })).includes('EVIDENCE_NOT_FOUND'));
});

test('pork must be declared and food left out is refused', () => {
  assert.ok(codes(checkLot(newState(), { ...ham, contains_pork: false })).includes('PORK_UNDECLARED'));
  const wings = { message_id: 'M8', item: 'chicken wings', temp_class: 'chilled', quantity_lbs: 15, quantity_math: '15', quantity_quote: 'maybe 15 lbs', use_by: '2026-12-12', use_by_quote: 'can you take it by 3pm', pickup_start: '12:00', pickup_end: '15:00', pickup_quote: 'by 3pm', allergens: [], contains_pork: false };
  assert.ok(codes(checkLot(newState(), wings)).includes('TEMP_ABUSE'));
});

test('nut allergens must be declared', () => {
  const c = { message_id: 'M2', item: 'almond croissants', temp_class: 'ambient', quantity_lbs: 6, quantity_math: '24*0.25', quantity_quote: '2 trays of almond croissants (24 pieces, 0.25 lb each)', use_by: '2026-12-14', use_by_quote: 'Eat by Monday', pickup_start: '08:00', pickup_end: '10:00', pickup_quote: 'Pickup any time 8-10am Saturday', allergens: ['wheat'], contains_pork: false };
  assert.ok(codes(checkLot(newState(), c)).includes('ALLERGEN_UNDECLARED'));
  assert.deepEqual(codes(checkLot(newState(), { ...c, allergens: ['wheat', 'tree_nuts'] })), []);
});

test('dispatch gate: halal site refuses pork, plain truck refuses chilled', () => {
  const s = newState();
  const h = commitLot(s, ham);
  assert.ok(codes(checkAssignment(s, { lot_id: h.id, site_id: 'S2', driver_id: 'D3', quantity_lbs: 25 })).includes('DIETARY_CONFLICT'));
  assert.ok(codes(checkAssignment(s, { lot_id: h.id, site_id: 'S4', driver_id: 'D2', quantity_lbs: 25 })).includes('VEHICLE_NOT_REFRIGERATED'));
  assert.deepEqual(codes(checkAssignment(s, { lot_id: h.id, site_id: 'S4', driver_id: 'D3', quantity_lbs: 25 })), []);
});

test('dispatch gate: expiry before the next distribution', () => {
  const s = newState();
  const h = commitLot(s, ham); // good until today
  assert.ok(codes(checkAssignment(s, { lot_id: h.id, site_id: 'S5', driver_id: 'D3', quantity_lbs: 25 })).some((c) => c === 'EXPIRES_BEFORE_SERVE' || c === 'WINDOW_MISSED'));
});

test('dispatch gate: hot food goes to a hot-meal site within two hours', () => {
  const s = newState();
  const b = commitLot(s, biryani);
  assert.ok(codes(checkAssignment(s, { lot_id: b.id, site_id: 'S1', driver_id: 'D2', quantity_lbs: 40 })).includes('HOT_SITE_CANNOT_SERVE'));
  assert.deepEqual(codes(checkAssignment(s, { lot_id: b.id, site_id: 'S4', driver_id: 'D2', quantity_lbs: 40 })), []);
});

test('over-allocation and capacity', () => {
  const s = newState();
  const y = commitLot(s, yogurt);
  assert.ok(codes(checkAssignment(s, { lot_id: y.id, site_id: 'S1', driver_id: 'D1', quantity_lbs: 200 })).includes('OVER_ALLOCATION'));
  commitAssignment(s, { lot_id: y.id, site_id: 'S3', driver_id: 'D1', quantity_lbs: 100 });
  assert.ok(codes(checkAssignment(s, { lot_id: y.id, site_id: 'S3', driver_id: 'D1', quantity_lbs: 68 })).includes('SITE_CAPACITY'));
});

test('route simulation keeps windows', () => {
  const s = newState();
  const y = commitLot(s, yogurt);
  commitAssignment(s, { lot_id: y.id, site_id: 'S1', driver_id: 'D1', quantity_lbs: 168 });
  const r = simulate(s, 'D1');
  assert.equal(r.violations.length, 0);
  assert.equal(r.stops.length, 2);
  // D3 starts at 12:00, after the yogurt pickup window closes
  assert.ok(codes(checkAssignment(newStateWith(yogurt), { lot_id: 'L1', site_id: 'S1', driver_id: 'D3', quantity_lbs: 168 })).includes('WINDOW_MISSED'));
});
function newStateWith(l) { const s = newState(); commitLot(s, l); return s; }

test('message gate: invented time, quantity or place is refused', () => {
  const s = newState();
  const y = commitLot(s, yogurt);
  commitAssignment(s, { lot_id: y.id, site_id: 'S1', driver_id: 'D1', quantity_lbs: 168 });
  const st = simulate(s, 'D1').stops;
  const pick = st[0].start;
  const t = `${String(Math.floor(pick / 60)).padStart(2, '0')}:${String(pick % 60).padStart(2, '0')}`;
  assert.deepEqual(codes(checkDraft(s, { recipient_id: 'M1', text: `Hi FreshWay, Marisol will pick up 168 lbs of yogurt at ${t}. Thank you!` })), []);
  assert.ok(codes(checkDraft(s, { recipient_id: 'M1', text: 'Hi, Marisol will pick up 170 lbs of yogurt at 10:45. Thanks!' })).includes('UNKNOWN_TIME'));
  assert.ok(codes(checkDraft(s, { recipient_id: 'M1', text: `Hi, Marisol will pick up 170 lbs of yogurt at ${t}. Thanks!` })).includes('UNKNOWN_QUANTITY'));
  assert.ok(codes(checkDraft(s, { recipient_id: 'S1', text: 'Yogurt from Golden Spoon Deli is on its way, about 168 lbs.' })).includes('WRONG_PLACE'));
});

test('times in text are parsed in both styles', () => {
  assert.deepEqual(timesInText('at 9:05am then 3pm, back 14:30').map((x) => x.min), [9 * 60 + 5, 14 * 60 + 30, 15 * 60]);
});

test('dispatch cannot finish with silent leftovers', () => {
  const s = newState();
  commitLot(s, yogurt);
  assert.equal(EXEC.dispatch_done(s, { summary: 'x' }).result.accepted, false);
  EXEC.leave_for_human(s, { lot_id: 'L1', reason: 'test' });
  assert.equal(EXEC.dispatch_done(s, { summary: 'x' }).result.ok, true);
});
