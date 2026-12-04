'use strict';
// node tests/stripesetup.js : the app creates its own Stripe prices (services/pricing setupStripe).
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('stripesetuptest', { schema: true });
for (const k of Object.keys(process.env)) if (/^STRIPE_PRICE_|^PRICING_V2_ON$/.test(k)) delete process.env[k];
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 600) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000));
  const store = require(REPO + 'server/store');
  const P = require(REPO + 'server/services/pricing');
  const made = { products: [], prices: [] };
  const fake = { prices: {
      list: async ({ lookup_keys }) => ({ data: made.prices.filter((p) => p.lookup_key === lookup_keys[0]) }),
      create: async (o) => { const p = { id: 'price_' + (made.prices.length + 1), ...o }; made.prices.push(p); return p; } },
    products: { search: async ({ query }) => ({ data: made.products.filter((p) => query.includes("'" + p.metadata.nildash_plan + "'")) }),
      create: async (o) => { const p = { id: 'prod_' + (made.products.length + 1), ...o }; made.products.push(p); return p; } } };
  await P.ensureColumns(store.pool);
  ok('off before anything is set up', P.ON() === false);
  const a = await P.setupStripe(store.pool, {}, { stripe: fake });
  ok('ten prices are created: four plans monthly and yearly, plus the Agency extra', a.created.length === 10 && made.prices.length === 10, a.created);
  ok('five products, one per plan and one for the extra athlete', made.products.length === 5, made.products.map((p) => p.name));
  const g = made.prices.find((p) => p.lookup_key === 'nildash_growth_monthly_499');
  ok('Growth monthly is $499 a month', g && g.unit_amount === 49900 && g.recurring.interval === 'month', g);
  const y = made.prices.find((p) => p.lookup_key === 'nildash_starter_yearly_2990');
  ok('Starter yearly is $2,990 a year', y && y.unit_amount === 299000 && y.recurring.interval === 'year', y);
  ok('the Agency extra is $12 a month', made.prices.some((p) => p.lookup_key === 'nildash_agency_extra_monthly_12' && p.unit_amount === 1200));
  ok('creating prices does not switch checkout over', P.ON() === false && a.on === false);
  ok('the ids are used without any env', P.priceId('growth', 'monthly') === g.id && P.extraPriceId('monthly').startsWith('price_'));
  const b = await P.setupStripe(store.pool, { turnOn: true }, { stripe: fake });
  ok('running it again creates nothing', b.created.length === 0 && b.found.length === 10 && made.prices.length === 10, b);
  ok('turnOn switches checkout to the tiers', P.ON() === true && b.on === true);
  ok('checkout line items use the stored price', P.lineItems('growth', 'monthly', 12)[0].price === g.id);
  // Dec 4 2026: an old $149 Starter id left in the env sent a new agent to a $149 checkout.
  process.env.STRIPE_PRICE_STARTER_MONTHLY = 'price_old_149';
  const st = made.prices.find((p) => p.lookup_key === 'nildash_starter_monthly_299');
  ok('an old price id left in the env does not beat the price the app created', P.priceId('starter', 'monthly') === st.id && P.lineItems('starter', 'monthly', 3)[0].price === st.id, P.priceId('starter', 'monthly'));
  { const fk = { prices: { retrieve: async (id) => (id === 'price_old_149' ? { unit_amount: 14900 } : made.prices.find((p) => p.id === id)) } };
    const c = await P.checkPrices({ stripe: fk });
    const r = c.rows.find((x) => x.plan === 'starter_monthly');
    ok('the price check reads what checkout will charge and shows the stale env price', c.allOk === true && r.charges === 299 && r.source === 'app' && r.envDiffers === true && r.envAmount === 149 && !JSON.stringify(c).includes('price_'), r); }
  delete process.env.STRIPE_PRICE_STARTER_MONTHLY;
  process.env.PRICING_V2_ON = 'off';
  ok('PRICING_V2_ON=off in the env still turns it off', P.ON() === false);
  delete process.env.PRICING_V2_ON;
  await P.setupStripe(store.pool, { turnOn: false }, { stripe: fake });
  ok('and it can be switched back off', P.ON() === false);
  console.log(`\n${N - F}/${N} passed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
