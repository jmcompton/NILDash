'use strict';
// Dec 10 2026: every plan bills past its count; done-for-you is an add-on.
const P = require('../server/services/pricing');
const PH = require('../server/services/publicHome');
let pass = 0, fail = 0;
const ok = (n, c) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n); } };

// A stand-in Stripe that records what it is asked.
function fakeStripe() {
  const made = {}; const calls = [];
  let n = 0;
  return { calls, made,
    prices: {
      list: async ({ lookup_keys }) => ({ data: made[lookup_keys[0]] ? [{ id: made[lookup_keys[0]] }] : [] }),
      create: async (o) => { const id = 'price_' + (++n); made[o.lookup_key] = id; calls.push(['price', o.lookup_key, o.unit_amount]); return { id }; },
      retrieve: async (id) => ({ unit_amount: 0 }),
    },
    products: { search: async () => ({ data: [] }), create: async (o) => ({ id: 'prod_' + o.metadata.nildash_plan }) },
    subscriptions: {
      retrieve: async () => ({ items: { data: [] }, metadata: {} }),
      update: async (id, o) => { calls.push(['sub', o]); return {}; },
    },
  };
}
const rows = {};
const pool = { query: async (q, v) => {
  if (/INSERT INTO pricing_stripe/.test(q)) { rows[v[0]] = v[1] === undefined ? v[0] : v[1]; if (v.length === 1) rows.on = v[0]; return { rows: [] }; }
  if (/SELECT key, value FROM pricing_stripe/.test(q)) return { rows: Object.entries(rows).map(([key, value]) => ({ key, value })) };
  if (/COUNT\(\*\)/.test(q)) return { rows: [{ n: pool.count }] };
  return { rows: [] };
}, count: 0 };

(async () => {
  const s = fakeStripe();
  const r = await P.setupStripe(pool, { turnOn: true }, { stripe: s });
  const keys = s.calls.filter((c) => c[0] === 'price').map((c) => c[1]);
  ok('setup makes 18 prices: 8 plans, 8 extra-athlete, 2 done-for-you', keys.length === 18);
  ok('Starter extra is $15 a month', keys.includes('nildash_starter_extra_monthly_15'));
  ok('Agency extra stays $12 a month', keys.includes('nildash_agency_extra_monthly_12'));
  ok('done-for-you is $500 a month and $5,000 a year', keys.includes('nildash_dfy_monthly_500') && keys.includes('nildash_dfy_yearly_5000'));
  const s2 = fakeStripe(); Object.assign(s2.made, s.made);
  const r2 = await P.setupStripe(pool, {}, { stripe: s2 });
  ok('running setup again makes nothing new', r2.created.length === 0);
  ok('pricing is on', P.ON());

  const li = P.lineItems('growth', 'monthly', 28);
  ok('Growth with 28 athletes: the plan plus 3 extra', li.length === 2 && li[1].quantity === 3);
  ok('Growth with 25 athletes: the plan only', P.lineItems('growth', 'monthly', 25).length === 1);
  const dl = P.lineItems('starter', 'yearly', 4, { dfy: true });
  ok('done-for-you adds one line', dl.length === 2 && dl[1].quantity === 1 && dl[1].price === P.dfyPriceId('yearly'));

  const user = { id: 'u1', plan_tier: 'starter', plan_period: 'monthly', stripe_subscription_id: 'sub_1', subscription_status: 'active' };
  ok('no plan is a wall any more', P.tierLimit(user) === null);
  pool.count = 13;
  const s3 = fakeStripe(); Object.assign(s3.made, s.made);
  const sx = await P.syncExtra(pool, user, { stripe: s3 });
  ok('Starter at 13 athletes: 3 extra on the subscription', sx.updated && sx.quantity === 3);
  pool.count = 2;
  const sk = await P.syncExtra(pool, user, { stripe: fakeStripe() });
  ok('far under the count: Stripe is not read', sk.skipped === true);
  const d = await P.setDoneForYou(pool, user, true, { stripe: s3 });
  ok('done-for-you on a live plan adds its line', d.ok && s3.calls.some((c) => c[0] === 'sub' && c[1].items[0].price === P.dfyPriceId('monthly')));
  const legacy = await P.setDoneForYou(pool, { id: 'x' }, true, { stripe: s3 });
  ok('a legacy subscriber is told to email', !legacy.ok && /contact@mynildash\.com/.test(legacy.error));

  const html = PH.renderPricing ? PH.renderPricing(true, P.publicTiers(), P.publicDfy()) : null;
  if (html) {
    ok('the page shows the extra-athlete price on every plan', (html.match(/for each athlete after/g) || []).length === 4);
    ok('the page shows the done-for-you add-on', /Done-for-you/.test(html) && /\+\$500/.test(html) && /dfy=1/.test(html));
    ok('each plan says what one athlete costs', /\$20<\/span> per athlete/.test(html));
    ok('no em dashes in the new copy', !/—|–/.test(html));
  }
  console.log(`\n${pass}/${pass + fail} passed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
