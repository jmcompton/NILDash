'use strict';
// ── TIERED AGENT PRICING (PRICING_V2_ON) ─────────────────────────────────────
//
// Four plans, priced by how many athletes the agent runs. Every plan has every
// feature; only the athlete count differs. Yearly is ten months of the monthly
// price (two months free).
//
//   Starter  up to 10 athletes   $299/month   $2,990/year
//   Growth   up to 25 athletes   $499/month   $4,990/year   (most popular)
//   Pro      up to 50 athletes   $799/month   $7,990/year
//   Agency   up to 75 athletes   $999/month   $9,990/year
//
// OVER THE CAP (Dec 10 2026, approved by JohnMark): no plan is a wall. Each
// athlete past a plan's count is billed on its own: $15 a month ($150 a year)
// on Starter, Growth and Pro, $12 ($120) on Agency. Revenue grows with every
// athlete, so cost per athlete can never outrun it.
//
// DONE-FOR-YOU (Dec 10 2026): an add-on to any plan, $500 a month ($5,000 a
// year). The NILDash team reviews and sends every pitch, runs follow-ups and
// sorts the replies. One more line on the same subscription.
// (Dec 2026: tier prices approved by JohnMark. Was 149/249/349/499.)
//
// OFF UNTIL THE FOUNDER TURNS IT ON. ON() needs PRICING_V2_ON truthy AND every
// tier's monthly and yearly Stripe price id in the env. Until then checkout
// sells the one $99 plan (STRIPE_AGENT_PRICE_ID) exactly as before.
//
// LEGACY SUBSCRIBERS ARE GRANDFATHERED. users.plan_tier existed before this
// file with older values ('basic', 'pro', 'unlimited', ...) and a default of
// 'basic' on every row, so plan_tier alone cannot say "on a v2 plan". A user is
// on a v2 plan only when plan_period is set too, and plan_period is written
// only by a v2 checkout, a v2 plan change or the webhook reading v2 metadata.
// Anyone else (Chris Sarver at $99, for one) is never limited by a tier.
//
// No price id ever leaves this module through publicTiers(): the page gets
// names, counts and dollars, nothing else.

const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());

const TIERS = [
  { key: 'starter', name: 'Starter', athletes: 10, monthly: 299, yearly: 2990, extra: { monthly: 15, yearly: 150 } },
  { key: 'growth', name: 'Growth', athletes: 25, monthly: 499, yearly: 4990, popular: true, extra: { monthly: 15, yearly: 150 } },
  { key: 'pro', name: 'Pro', athletes: 50, monthly: 799, yearly: 7990, extra: { monthly: 15, yearly: 150 } },
  { key: 'agency', name: 'Agency', athletes: 75, monthly: 999, yearly: 9990, extra: { monthly: 12, yearly: 120 } },
];
const DFY = { name: 'Done-for-you', monthly: 500, yearly: 5000 };
const TIER_KEYS = TIERS.map((t) => t.key);
const PERIODS = ['monthly', 'yearly'];
const AGENCY_INCLUDED = 75;

const tier = (key) => TIERS.find((t) => t.key === String(key || '').toLowerCase()) || null;
const validTier = (key) => (tier(key) ? tier(key).key : null);
const validPeriod = (p) => (PERIODS.includes(String(p || '').toLowerCase()) ? String(p).toLowerCase() : null);

// STRIPE_PRICE_<TIER>_<PERIOD>, read fresh each time so a test (or a redeploy
// with new env) is seen without a restart of this module.
// THE PRICES THE APP CREATED WIN (Dec 4 2026). setupStripe() makes each price
// at today's amount and finds it again by a lookup key that carries the
// amount, so a stored id can only be the right price. The env ids were pasted
// by hand when Starter was $149; one left behind kept winning, and a new
// agent was asked for $149 at checkout while the site said $299. The env is
// now only the fallback for a host where setupStripe() has never run.
const _stored = { prices: {}, on: false };
function priceId(tierKey, period) {
  const t = validTier(tierKey), p = validPeriod(period);
  if (!t || !p) return '';
  return String(_stored.prices[`${t}_${p}`] || process.env[`STRIPE_PRICE_${t.toUpperCase()}_${p.toUpperCase()}`] || '').trim();
}
// The per-athlete price past a plan's count. tierKey defaults to Agency, the
// only plan that had one before Dec 10 (callers written then pass only period).
function extraPriceId(period, tierKey) {
  const p = validPeriod(period), t = validTier(tierKey || 'agency');
  if (!p || !t) return '';
  const env = t === 'agency' ? process.env[`STRIPE_PRICE_AGENCY_EXTRA_${p.toUpperCase()}`] : '';
  return String(_stored.prices[`${t}_extra_${p}`] || env || '').trim();
}
function dfyPriceId(period) {
  const p = validPeriod(period);
  if (!p) return '';
  return String(_stored.prices[`dfy_${p}`] || '').trim();
}

// PRICING_V2_ON=off in the env always turns it off, whatever is stored.
function ON() {
  const env = String(process.env.PRICING_V2_ON == null ? '' : process.env.PRICING_V2_ON).trim();
  if (env ? !truthy(env) : !_stored.on) return false;
  return TIERS.every((t) => PERIODS.every((p) => !!priceId(t.key, p)));
}

// The smallest plan that fits this many athletes. Over 50 is Agency.
function tierFor(count) {
  const n = Math.max(0, parseInt(count, 10) || 0);
  return (TIERS.find((t) => n <= t.athletes) || TIERS[TIERS.length - 1]).key;
}

// The next plan up, or null from Agency.
function nextTier(tierKey) {
  const i = TIER_KEYS.indexOf(validTier(tierKey));
  return i >= 0 && i < TIERS.length - 1 ? TIERS[i + 1] : null;
}

// Stripe line items for a plan. Agency adds the per-athlete price with the
// number of athletes over 50; nothing is added when that number is 0. A
// missing price id throws: a checkout that silently drops the extra charge
// would undercharge, and one with an empty price would fail at Stripe anyway.
// Any plan: the athletes past its count ride on the extra-athlete price.
// opts.dfy adds the done-for-you line.
function lineItems(tierKey, period, athleteCount, opts = {}) {
  const t = validTier(tierKey), p = validPeriod(period);
  if (!t || !p) throw new Error('Unknown plan: ' + tierKey + ' / ' + period);
  const base = priceId(t, p);
  if (!base) throw new Error(`The ${tier(t).name} ${p} price is not set.`);
  const items = [{ price: base, quantity: 1 }];
  const over = Math.max(0, (parseInt(athleteCount, 10) || 0) - tier(t).athletes);
  if (over > 0) {
    const ex = extraPriceId(p, t);
    if (!ex) throw new Error(`The ${tier(t).name} extra athlete ${p} price is not set.`);
    items.push({ price: ex, quantity: over });
  }
  if (opts.dfy) {
    const d = dfyPriceId(p);
    if (!d) throw new Error(`The done-for-you ${p} price is not set.`);
    items.push({ price: d, quantity: 1 });
  }
  return items;
}
// Whether a plan can bill past its count right now (its extra price exists).
function canGoOver(tierKey, period) { return !!extraPriceId(period, tierKey); }

// On a v2 plan: plan_period set and plan_tier one of the four keys.
function isV2(user) {
  return !!(user && validPeriod(user.plan_period) && validTier(user.plan_tier));
}

function isAdmin(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const admin = String(process.env.ADMIN_EMAIL || 'johnmarkcompton@gmail.com').trim().toLowerCase();
  return String(user.email || '').trim().toLowerCase() === admin;
}

// The athlete ceiling a v2 plan sets, whatever the switch says (services/seats
// reads it too). null: no ceiling. Agency has none while its extra price for
// the agent's period is set (each athlete over 50 is billed); without it,
// Agency stops at 50 rather than adding athletes nobody is charged for.
function tierLimit(user) {
  if (!isV2(user)) return null;
  const t = tier(user.plan_tier);
  return extraPriceId(user.plan_period, t.key) ? null : t.athletes;
}

// What the Add Athlete gate enforces: null for legacy subscribers, admins and
// whenever pricing is off.
function limitFor(user) {
  if (!ON() || !isV2(user) || isAdmin(user)) return null;
  return tierLimit(user);
}

// The sentence an agent sees at the limit.
function limitMessage(tierKey) {
  const t = tier(tierKey);
  if (!t) return 'You have reached the athlete limit on your plan.';
  const up = nextTier(t.key);
  if (!up) return `Your ${t.name} plan covers ${t.athletes} athletes. Email contact@mynildash.com to add more.`;
  const upTo = `up to ${up.athletes}`;
  return `Your ${t.name} plan covers ${t.athletes} athletes. Move to ${up.name} for ${upTo}.`;
}

// For GET /api/pricing and the assistant. No price ids.
function publicTiers() {
  return TIERS.map((t) => ({
    key: t.key, name: t.name, athletes: t.athletes, monthly: t.monthly, yearly: t.yearly,
    extra: t.extra ? { monthly: t.extra.monthly, yearly: t.extra.yearly, over: t.athletes } : null,
    popular: !!t.popular,
  }));
}
function publicDfy() { return { name: DFY.name, monthly: DFY.monthly, yearly: DFY.yearly, available: !!(dfyPriceId('monthly') && dfyPriceId('yearly')) }; }

// ── THE STRIPE CLIENT ───────────────────────────────────────────────────────
// One place the agent billing routes get Stripe from, so a test can hand in a
// stand-in and never touch the network.
let _stripeFactory = null;
function stripe() {
  if (_stripeFactory) return _stripeFactory();
  return require('stripe')(String(process.env.STRIPE_SECRET_KEY || '').trim());
}
function _setStripeForTests(fn) { _stripeFactory = typeof fn === 'function' ? fn : null; }

// ── THE COLUMNS ─────────────────────────────────────────────────────────────
// plan_tier already exists (store.js); the ALTER is a no-op there and kept so
// this file says everything it needs.
async function ensureColumns(pool) {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_tier TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_period TEXT`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS plan_dfy BOOLEAN DEFAULT FALSE`);
  await pool.query(`CREATE TABLE IF NOT EXISTS pricing_stripe (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`);
  await loadStored(pool);
}

// ── THE PRICES IN STRIPE, MADE BY THE APP (Dec 2 2026) ──────────────────────
// JohnMark: "can you get the stripe done for me". The ten prices are created
// in Stripe by the server itself, with its own key, and their ids are kept in
// pricing_stripe: nobody copies an id or opens the host's variables. Each price
// carries a lookup key with its amount in it, so running this twice creates
// nothing twice, and a changed amount makes a new price and leaves the old one
// for whoever is already paying it.
async function loadStored(pool) {
  const r = await pool.query(`SELECT key, value FROM pricing_stripe`).catch(() => ({ rows: [] }));
  const prices = {}; let on = false;
  for (const row of r.rows) { if (row.key === 'on') on = row.value === '1'; else prices[row.key] = row.value; }
  _stored.prices = prices; _stored.on = on;
  return { prices: Object.keys(prices).length, on };
}
function wantedPrices() {
  const out = [];
  for (const t of TIERS) {
    for (const p of PERIODS) out.push({ key: `${t.key}_${p}`, tier: t.key, name: `NILDash ${t.name}`, period: p, dollars: t[p],
      blurb: t.key === 'agency' ? `50+ athletes (covers ${AGENCY_INCLUDED})` : `Up to ${t.athletes} athletes` });
    if (t.extra) for (const p of PERIODS) out.push({ key: `${t.key}_extra_${p}`, tier: `${t.key}_extra`, name: `NILDash ${t.name} extra athlete`, period: p, dollars: t.extra[p],
      blurb: `Each athlete over ${t.athletes} on ${t.name}` });
  }
  for (const p of PERIODS) out.push({ key: `dfy_${p}`, tier: 'dfy', name: 'NILDash Done-for-you', period: p, dollars: DFY[p],
    blurb: 'The NILDash team reviews and sends every pitch, runs follow-ups and sorts replies' });
  return out;
}
const lookupKey = (w) => `nildash_${w.key}_${w.dollars}`;
// -> { ok, created: [...], found: [...], on }. opts.turnOn switches checkout to the tiers.
async function setupStripe(pool, opts = {}, deps = {}) {
  await pool.query(`CREATE TABLE IF NOT EXISTS pricing_stripe (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT NOW())`);
  const s = deps.stripe || stripe();
  const created = [], found = [], products = {};
  for (const w of wantedPrices()) {
    const lk = lookupKey(w);
    const have = await s.prices.list({ lookup_keys: [lk], active: true, limit: 1 });
    let id = have && have.data && have.data[0] ? have.data[0].id : null;
    if (id) found.push(w.key);
    else {
      if (!products[w.tier]) {
        const ps = await s.products.search({ query: `metadata['nildash_plan']:'${w.tier}'` }).catch(() => null);
        products[w.tier] = ps && ps.data && ps.data[0] ? ps.data[0].id
          : (await s.products.create({ name: w.name, description: w.blurb, metadata: { product: 'nildash', nildash_plan: w.tier } })).id;
      }
      const price = await s.prices.create({ product: products[w.tier], currency: 'usd', unit_amount: w.dollars * 100,
        recurring: { interval: w.period === 'yearly' ? 'year' : 'month' }, lookup_key: lk,
        metadata: { product: 'nildash', nildash_plan: w.tier, period: w.period } });
      id = price.id; created.push(w.key);
    }
    await pool.query(`INSERT INTO pricing_stripe (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [w.key, id]);
  }
  if (opts.turnOn === true || opts.turnOn === false) {
    await pool.query(`INSERT INTO pricing_stripe (key, value) VALUES ('on', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [opts.turnOn ? '1' : '0']);
  }
  await loadStored(pool);
  return { ok: true, created, found, on: ON(), prices: wantedPrices().map((w) => ({ plan: w.key, dollars: w.dollars, per: w.period })) };
}

// WHAT CHECKOUT WILL ACTUALLY CHARGE, read back from Stripe (admin check).
// One row per price: where its id comes from, the amount Stripe holds for it,
// and whether that is today's price. No id leaves here.
async function checkPrices(deps = {}) {
  const s = deps.stripe || stripe();
  const rows = [];
  for (const w of wantedPrices()) {
    const isExtra = /_extra_/.test(w.key), isDfy = w.tier === 'dfy';
    const xTier = isExtra ? w.key.split('_extra_')[0] : null;
    const envName = isDfy ? '' : isExtra ? (xTier === 'agency' ? `STRIPE_PRICE_AGENCY_EXTRA_${w.period.toUpperCase()}` : '') : `STRIPE_PRICE_${w.tier.toUpperCase()}_${w.period.toUpperCase()}`;
    const envId = envName ? String(process.env[envName] || '').trim() : '';
    const stored = String(_stored.prices[w.key] || '').trim();
    const used = isDfy ? dfyPriceId(w.period) : isExtra ? extraPriceId(w.period, xTier) : priceId(w.tier, w.period);
    const row = { plan: w.key, expected: w.dollars, source: used ? (used === stored ? 'app' : 'env') : 'none', envSet: !!envId, envDiffers: !!(envId && stored && envId !== stored) };
    const amt = async (id) => { try { const p = await s.prices.retrieve(id); return p && p.unit_amount != null ? p.unit_amount / 100 : null; } catch (e) { return 'error: ' + String(e.message || '').slice(0, 80); } };
    if (used) row.charges = await amt(used);
    if (row.envDiffers) row.envAmount = await amt(envId);
    row.ok = row.charges === w.dollars;
    rows.push(row);
  }
  return { on: ON(), allOk: rows.every((r) => r.ok), rows };
}

async function athleteCount(pool, userId) {
  const r = await pool.query(`SELECT COUNT(*)::int AS n FROM athletes WHERE agent_id = $1`, [userId]);
  return r.rows[0] ? r.rows[0].n : 0;
}

// ── AGENCY: KEEP THE EXTRA-ATHLETE QUANTITY RIGHT ───────────────────────────
// After an athlete is added past 50 on Agency, the per-athlete item on the
// subscription is set to the number over 50 (added when missing). Best effort:
// the caller never waits on it and a failure is only logged.
// Dec 10: every plan, not only Agency. The caller runs it after an add or a
// remove; it reads Stripe only when the roster is at or past the plan's count,
// or when it must take an extra line back off.
async function syncExtra(pool, user, deps = {}) {
  if (!ON() || !isV2(user) || !user.stripe_subscription_id) return { skipped: true };
  const t = tier(user.plan_tier);
  const extra = extraPriceId(user.plan_period, t.key);
  if (!extra) return { skipped: true };
  const s = deps.stripe || stripe();
  const count = await athleteCount(pool, user.id);
  const want = Math.max(0, count - t.athletes);
  if (want === 0 && !deps.force && count < t.athletes - 1) return { skipped: true };
  const sub = await s.subscriptions.retrieve(user.stripe_subscription_id);
  const items = (sub && sub.items && sub.items.data) || [];
  const cur = items.find((i) => i && i.price && i.price.id === extra);
  const have = cur ? (cur.quantity || 0) : 0;
  if (have === want) return { unchanged: true, quantity: want };
  let item;
  if (cur && want === 0) item = { id: cur.id, deleted: true };
  else if (cur) item = { id: cur.id, quantity: want };
  else item = { price: extra, quantity: want };
  await s.subscriptions.update(user.stripe_subscription_id, { items: [item], proration_behavior: 'create_prorations' });
  return { updated: true, quantity: want };
}
const syncAgencyExtra = syncExtra;

// ── DONE-FOR-YOU ON OR OFF, ON A LIVE SUBSCRIPTION ──────────────────────────
// { ok, status, error } in plain words, or { ok: true, dfy }.
async function setDoneForYou(pool, user, on, deps = {}) {
  if (!ON()) return { ok: false, status: 400, error: 'Plans are not available right now.' };
  if (!user) return { ok: false, status: 404, error: 'User not found' };
  if (!isV2(user)) return { ok: false, status: 400, error: 'Email contact@mynildash.com to add done-for-you to your plan.' };
  if (!user.stripe_subscription_id || !['active', 'trialing'].includes(user.subscription_status)) {
    return { ok: false, status: 400, error: 'Subscribe to a plan first, then add done-for-you.' };
  }
  const price = dfyPriceId(user.plan_period);
  if (!price) return { ok: false, status: 400, error: 'Done-for-you is not available right now.' };
  const s = deps.stripe || stripe();
  const sub = await s.subscriptions.retrieve(user.stripe_subscription_id);
  const cur = ((sub && sub.items && sub.items.data) || []).find((i) => i && i.price && i.price.id === price);
  if (on && !cur) {
    await s.subscriptions.update(user.stripe_subscription_id, { items: [{ price, quantity: 1 }], proration_behavior: 'create_prorations',
      metadata: { ...((sub && sub.metadata) || {}), dfy: '1' } });
  } else if (!on && cur) {
    await s.subscriptions.update(user.stripe_subscription_id, { items: [{ id: cur.id, deleted: true }], proration_behavior: 'create_prorations',
      metadata: { ...((sub && sub.metadata) || {}), dfy: '0' } });
  }
  await pool.query(`UPDATE users SET plan_dfy = $1 WHERE id = $2`, [!!on, user.id]);
  return { ok: true, dfy: !!on };
}

// ── CHANGE PLAN ─────────────────────────────────────────────────────────────
// { ok, status, error } in plain words, or { ok: true, tier, period }.
async function changePlan(pool, user, body, deps = {}) {
  const b = body || {};
  if (!ON()) return { ok: false, status: 400, error: 'Plan changes are not available right now.' };
  if (!user) return { ok: false, status: 404, error: 'User not found' };
  const t = validTier(b.tier), p = validPeriod(b.period || user.plan_period || 'monthly');
  if (!t || !p) return { ok: false, status: 400, error: 'Pick Starter, Growth, Pro or Agency, monthly or yearly.' };
  if (!isV2(user)) {
    return { ok: false, status: 400, error: 'You are on the founding plan, which stays at the price you signed up at. Email contact@mynildash.com to change it.' };
  }
  if (!user.stripe_subscription_id || !['active', 'trialing'].includes(user.subscription_status)) {
    return { ok: false, status: 400, error: 'There is no active subscription to change. Subscribe first.' };
  }
  if (t === user.plan_tier && p === user.plan_period) return { ok: false, status: 400, error: 'You are already on that plan.' };
  const count = await athleteCount(pool, user.id);
  const target = tier(t);
  if (count > target.athletes && !canGoOver(t, p)) {
    const fits = tier(tierFor(count));
    return { ok: false, status: 400,
      error: `You have ${count} athletes and ${target.name} covers ${target.athletes}. Pick ${fits.name} or larger, or remove athletes first.` };
  }
  let items;
  try { items = lineItems(t, p, count, { dfy: !!user.plan_dfy }); } catch (e) { return { ok: false, status: 400, error: e.message }; }
  const s = deps.stripe || stripe();
  const sub = await s.subscriptions.retrieve(user.stripe_subscription_id);
  const old = ((sub && sub.items && sub.items.data) || []).map((i) => ({ id: i.id, deleted: true }));
  await s.subscriptions.update(user.stripe_subscription_id, {
    items: [...old, ...items],
    proration_behavior: 'create_prorations',
    metadata: { ...((sub && sub.metadata) || {}), user_id: user.id, tier: t, period: p, dfy: user.plan_dfy ? '1' : '0' },
  });
  await pool.query(`UPDATE users SET plan_tier = $1, plan_period = $2 WHERE id = $3`, [t, p, user.id]);
  return { ok: true, tier: t, period: p };
}

module.exports = {
  checkPrices,
  TIERS, TIER_KEYS, PERIODS, AGENCY_INCLUDED,
  DFY,
  ON, tier, validTier, validPeriod, priceId, extraPriceId, dfyPriceId, canGoOver, tierFor, nextTier, lineItems,
  isV2, isAdmin, tierLimit, limitFor, limitMessage, publicTiers, publicDfy,
  stripe, _setStripeForTests, ensureColumns, loadStored, setupStripe, wantedPrices, athleteCount, syncAgencyExtra, syncExtra, changePlan, setDoneForYou,
};
