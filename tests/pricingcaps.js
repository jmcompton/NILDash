'use strict';
// Dec 10 2026: Starter, Growth and Pro stop at their count (move up a plan);
// only Agency bills past 75. No done-for-you add-on: it is every plan.
const P = require('../server/services/pricing');
const PH = require('../server/services/publicHome');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };
function fakeStripe() {
  const made = {}; const calls = []; let n = 0;
  return { calls, made,
    prices: { list: async ({ lookup_keys }) => ({ data: made[lookup_keys[0]] ? [{ id: made[lookup_keys[0]] }] : [] }),
      create: async (o) => { const id = 'price_' + (++n); made[o.lookup_key] = id; calls.push(o.lookup_key); return { id }; } },
    products: { search: async () => ({ data: [] }), create: async (o) => ({ id: 'prod_' + o.metadata.nildash_plan }) },
    subscriptions: { retrieve: async () => ({ items: { data: [] }, metadata: {} }), update: async () => ({}) } };
}
const rows = {};
const pool = { query: async (q, v) => {
  if (/INSERT INTO pricing_stripe \(key, value\) VALUES \('on'/.test(q)) { rows.on = v[0]; return { rows: [] }; }
  if (/INSERT INTO pricing_stripe/.test(q)) { rows[v[0]] = v[1]; return { rows: [] }; }
  if (/SELECT key, value FROM pricing_stripe/.test(q)) return { rows: Object.entries(rows).map(([key, value]) => ({ key, value })) };
  return { rows: [] };
} };
(async () => {
  const s = fakeStripe();
  await P.setupStripe(pool, { turnOn: true }, { stripe: s });
  ok('Stripe needs the same 10 prices as before, nothing new', s.calls.length === 10 && s.calls.every((k) => !/dfy|starter_extra|growth_extra|pro_extra/.test(k)));
  ok('pricing is on', P.ON());
  const starter = { id: 'u', plan_tier: 'starter', plan_period: 'monthly' };
  ok('Starter stops at 10', P.tierLimit(starter) === 10);
  ok('Pro stops at 50', P.tierLimit({ ...starter, plan_tier: 'pro' }) === 50);
  ok('Agency has no ceiling (bills past 75)', P.tierLimit({ ...starter, plan_tier: 'agency' }) === null);
  ok('Agency with 80: the plan plus 5 extra', P.lineItems('agency', 'monthly', 80)[1].quantity === 5);
  ok('Starter checkout never adds an extra line', P.lineItems('starter', 'monthly', 12).length === 1);
  ok('at the limit the agent is told to move up', /Move to Growth/.test(P.limitMessage('starter')));
  const html = PH.renderPricing(true, P.publicTiers());
  ok('every plan card says done-for-you outreach', (html.match(/Done-for-you outreach/g) || []).length === 4);
  ok('no add-on on the page', !/dfy|\+\$500/.test(html));
  ok('only Agency shows a per-athlete charge', (html.match(/\/month<\/span> each/g) || []).length === 1);
  ok('no em dashes', !/—|–/.test(html));
  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
