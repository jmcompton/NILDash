'use strict';
// ── THE WIDER BRAND POOL (Dec 21 2026) ──────────────────────────────────────
//
// JohnMark: "we need a wider pool and we need to eliminate that rule." And:
// "5 a day is what we need that is our goal. It doesn't always have to be
// local businesses ... prioritize getting the social media brands and other
// types of businesses."
//
// The brand library (services/brandLibraryBuilder) only tried brands with
// public proof they had already paid an athlete. That list is about 460
// brands and it was tried out in a week: nothing was left to try, so the
// library stopped growing whatever was fixed around it.
//
// This is the wider list: consumer brands a college athlete can credibly
// promote, found in Hunter's company database (Discover). Searching it is
// FREE and uses no AI: a credit is spent only later, when the builder asks for
// a brand's marketing lead. Only a company Hunter already holds a named
// person for is kept, so the builder is not sent to brands with nobody to
// reach.
//
// WHAT A ROW SAYS: the brand, its site, and what it sells IN PLAIN WORDS (the
// segment we searched, never a guess). That line is the only thing a pitch
// may say about a brand we hold no athlete deal for (services/fitReasons). It
// never claims the brand works with athletes.
//
// NEVER: a household incumbent (services/signingEvidence), a restricted trade
// (alcohol, betting, cannabis, tobacco, firearms, adult), a school or a
// collective. The fill's own compliance and fit screens still rule on every
// card (jobs/outreachQueue).

const DISCOVER_URL = 'https://api.hunter.io/v2/discover';
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.BRAND_POOL_ON || '').trim());
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const PAGE = 100;                // Hunter's page size, and its maximum
const MAX_OFFSET = 10000;        // Hunter's own ceiling

// Never searched for, whatever the segment. Hunter matches these against what
// a company says about itself.
const NEVER_WORDS = ['beer', 'brewery', 'brewing', 'wine', 'winery', 'spirits', 'distillery', 'vodka', 'whiskey', 'bourbon', 'tequila',
  'liquor', 'hard seltzer', 'cannabis', 'cbd', 'thc', 'hemp', 'dispensary', 'vape', 'vaping', 'tobacco', 'nicotine', 'cigar',
  'casino', 'betting', 'sportsbook', 'gambling', 'firearms', 'ammunition', 'adult entertainment'];

// ── THE SEGMENTS ────────────────────────────────────────────────────────────
// industries: Hunter's own names (hunter.io/files/industries.json).
// sells:      what a pitch may say the brand sells. Plain, and no wider than
//             the industry it came from.
// category:   the short label the fit screen reads (services/poorFit): a
//             cosmetics brand is not offered to a football player.
// Sized 11 to 500 people: big enough to have a marketing person, small enough
// that a college athlete is a real partner for them.
const HEADCOUNT = ['11-50', '51-200', '201-500'];
const SEGMENTS = Object.freeze([
  { key: 'sporting-goods', industries: ['Sporting Goods', 'Sporting Goods Manufacturing'], sells: 'sporting goods and athletic gear', category: 'sporting goods' },
  { key: 'apparel', industries: ['Apparel and Fashion', 'Retail Apparel and Fashion'], sells: 'apparel', category: 'apparel brand' },
  { key: 'footwear', industries: ['Footwear Manufacturing'], sells: 'footwear', category: 'footwear brand' },
  { key: 'accessories', industries: ['Fashion Accessories Manufacturing', 'Luxury Goods and Jewelry', 'Retail Luxury Goods and Jewelry'], sells: 'accessories and jewelry', category: 'accessories brand' },
  { key: 'fitness', industries: ['Health, Wellness and Fitness', 'Wellness and Fitness Services'], sells: 'health, wellness and fitness products or services', category: 'wellness and fitness',
    words: ['fitness', 'supplements', 'nutrition', 'protein', 'recovery', 'hydration', 'workout', 'training', 'athletes', 'wellness'] },
  { key: 'food-drink', industries: ['Food & Beverages', 'Food and Beverage Manufacturing', 'Beverage Manufacturing'], sells: 'food and drinks', category: 'food and beverage brand',
    words: ['snack', 'snacks', 'protein', 'energy', 'drink', 'drinks', 'hydration', 'coffee', 'bars', 'nutrition'] },
  { key: 'personal-care', industries: ['Personal Care Product Manufacturing', 'Retail Health and Personal Care Products'], sells: 'personal care products', category: 'personal care brand' },
  { key: 'cosmetics', industries: ['Cosmetics'], sells: 'cosmetics and beauty products', category: 'cosmetics and beauty' },
  { key: 'consumer-goods', industries: ['Consumer Goods', 'Online and Mail Order Retail'], sells: 'consumer products sold online', category: 'consumer brand',
    words: ['direct-to-consumer', 'dtc', 'lifestyle brand', 'shop online', 'ecommerce', 'e-commerce'] },
  { key: 'electronics', industries: ['Consumer Electronics'], sells: 'consumer electronics', category: 'consumer electronics' },
  { key: 'gaming', industries: ['Computer Games', 'Mobile Gaming Apps'], sells: 'video games', category: 'gaming brand' },
]);
const segmentOf = (k) => SEGMENTS.find((s) => s.key === k) || null;

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS brand_pool (
        brand_key TEXT PRIMARY KEY, brand_name TEXT NOT NULL, website TEXT NOT NULL, segment TEXT NOT NULL,
        category TEXT, sells TEXT, people INT NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'hunter-discover',
        found_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS brand_pool_segments (
        segment TEXT PRIMARY KEY, next_offset INT NOT NULL DEFAULT 0, total INT, done BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  })().catch((e) => { _table = null; throw e; });
  return _table;
}

// The Discover request for one page of one segment. Pure.
function bodyFor(seg, offset) {
  const b = {
    industry: { include: seg.industries },
    headquarters_location: { include: [{ country: 'US' }] },
    headcount: HEADCOUNT,
    company_type: { exclude: ['educational', 'educational institution', 'government agency', 'non profit'] },
    keywords: { exclude: NEVER_WORDS },
    limit: PAGE,
  };
  if (seg.words && seg.words.length) { b.keywords.include = seg.words; b.keywords.match = 'any'; }
  if (offset > 0) b.offset = offset;
  return b;
}

// Which of a page's companies are kept. Pure. -> { keep: [...], dropped: { why: n } }
function sift(seg, companies, deps = {}) {
  const SE = deps.SE || require('./signingEvidence');
  const RESTRICTED = deps.RESTRICTED || require('./brandLibraryBuilder').RESTRICTED;
  const NOT_A_BRAND = /\b(university|college|school district|academy of|foundation|association|collective|ministries|church|county|city of|department of)\b/i;
  // By its own name, a company that sells to other companies, not to the
  // people who follow an athlete.
  const SELLS_TO_BUSINESS = /\b(wholesale|distribut\w*|suppl(y|ies|ier)|packaging|consult\w*|agency|staffing|logistics|manufactur\w*|industr\w*|solutions|holdings|capital|ventures|partners|sourcing|private label|co-?packing|ingredients|equipment|machinery|textiles?|software|technolog\w*|services)\b/i;
  const keep = [], dropped = {};
  const drop = (why) => { dropped[why] = (dropped[why] || 0) + 1; };
  const seen = new Set();
  for (const c of companies || []) {
    const name = String((c && c.organization) || '').trim();
    const site = String((c && c.domain) || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const k = key(name);
    if (!name || !k || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(site)) { drop('no name or site'); continue; }
    if (seen.has(k)) { drop('listed twice'); continue; }
    seen.add(k);
    const people = Number(c && c.emails_count && c.emails_count.personal) || 0;
    if (people < 1) { drop('no named person on record'); continue; }
    if (SE.incumbent(name)) { drop('a household incumbent'); continue; }
    if (RESTRICTED.test(name)) { drop('a restricted trade'); continue; }
    if (NOT_A_BRAND.test(name)) { drop('a school or an association'); continue; }
    if (SELLS_TO_BUSINESS.test(name)) { drop('sells to other businesses'); continue; }
    keep.push({ brand_key: k, brand_name: name.slice(0, 120), website: site, segment: seg.key, category: seg.category, sells: seg.sells, people });
  }
  return { keep, dropped };
}

async function _post(body, { fetchImpl, timeoutMs = 15000 } = {}) {
  const apiKey = process.env.HUNTER_API_KEY;
  if (!apiKey) return { ok: false, error: 'the Hunter key is not set' };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await (fetchImpl || fetch)(DISCOVER_URL + '?api_key=' + encodeURIComponent(apiKey), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const j = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, status: r.status, error: (j && j.errors && j.errors[0] && (j.errors[0].details || j.errors[0].id)) || ('HTTP ' + r.status) };
    return { ok: true, companies: (j && Array.isArray(j.data)) ? j.data : [], total: Number(j && j.meta && j.meta.results) || null };
  } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'Hunter did not answer in time' : e.message }; }
  finally { clearTimeout(t); }
}

// One page of one segment, read and (unless dry) stored. Free at Hunter.
// -> { segment, offset, read, kept, added, total, dropped, sample, error }
async function page(pool, seg, { dry = false, offset = null, fetchImpl } = {}) {
  await ensureTable(pool);
  const st = (await pool.query(`SELECT next_offset, done FROM brand_pool_segments WHERE segment = $1`, [seg.key])).rows[0] || { next_offset: 0, done: false };
  const at = offset == null ? st.next_offset : offset;
  const r = await _post(bodyFor(seg, at), { fetchImpl });
  if (!r.ok) return { segment: seg.key, offset: at, error: r.error };
  const { keep, dropped } = sift(seg, r.companies);
  const out = { segment: seg.key, offset: at, read: r.companies.length, kept: keep.length, added: 0, total: r.total, dropped,
    sample: keep.slice(0, 15).map((x) => `${x.brand_name} (${x.website})`) };
  if (dry) return out;
  for (const x of keep) {
    const ins = await pool.query(
      `INSERT INTO brand_pool (brand_key, brand_name, website, segment, category, sells, people) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (brand_key) DO NOTHING`, [x.brand_key, x.brand_name, x.website, x.segment, x.category, x.sells, x.people]);
    out.added += ins.rowCount || 0;
  }
  const next = at + PAGE;
  const done = r.companies.length < PAGE || next > MAX_OFFSET || (r.total != null && next >= r.total);
  await pool.query(
    `INSERT INTO brand_pool_segments (segment, next_offset, total, done, updated_at) VALUES ($1,$2,$3,$4,NOW())
     ON CONFLICT (segment) DO UPDATE SET next_offset = EXCLUDED.next_offset, total = EXCLUDED.total, done = EXCLUDED.done, updated_at = NOW()`,
    [seg.key, next, r.total, done]);
  return out;
}

// Brands in the pool the builder has not tried yet.
async function waiting(pool) {
  await ensureTable(pool);
  await require('./brandLibraryBuilder').ensureTable(pool);
  const r = (await pool.query(
    `SELECT COUNT(*)::int AS n FROM brand_pool p WHERE NOT EXISTS (SELECT 1 FROM brand_library l WHERE l.brand_key = p.brand_key)`)
    .catch(() => ({ rows: [{ n: 0 }] }))).rows[0];
  return (r && r.n) || 0;
}

// Keep `target` brands waiting for the builder, taking the next page from each
// segment in turn so no one kind of brand crowds out the rest.
// -> { waiting, pages: [...], added }
async function refill(pool, { target = 600, maxPages = 12, fetchImpl } = {}) {
  const out = { pages: [], added: 0 };
  if (!ON()) { out.skipped = 'off'; return out; }
  await ensureTable(pool);
  let have = await waiting(pool);
  const done = new Set((await pool.query(`SELECT segment FROM brand_pool_segments WHERE done = TRUE`)).rows.map((r) => r.segment));
  let turn = 0;
  while (have < target && out.pages.length < maxPages) {
    const open = SEGMENTS.filter((s) => !done.has(s.key));
    if (!open.length) { out.exhausted = true; break; }
    const seg = open[turn++ % open.length];
    const p = await page(pool, seg, { fetchImpl });
    out.pages.push({ segment: p.segment, offset: p.offset, read: p.read || 0, added: p.added || 0, error: p.error || null });
    if (p.error) { done.add(seg.key); continue; }      // not asked again this run; the offset is kept
    out.added += p.added;
    have += p.added;
    if ((p.read || 0) < PAGE) done.add(seg.key);
  }
  out.waiting = have;
  return out;
}

// The builder's next brands from the pool, the segments taken in turn.
// -> [{ brand, website, category, sells, segment, source: 'wider-pool' }]
async function due(pool, limit) {
  await ensureTable(pool);
  await require('./brandLibraryBuilder').ensureTable(pool);
  const rows = (await pool.query(
    `SELECT brand_name, website, category, sells, segment FROM (
        SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.segment ORDER BY p.people DESC, p.found_at) AS rn
          FROM brand_pool p WHERE NOT EXISTS (SELECT 1 FROM brand_library l WHERE l.brand_key = p.brand_key)) x
      ORDER BY rn, segment LIMIT $1`, [Math.max(1, limit)]).catch(() => ({ rows: [] }))).rows;
  return rows.map((r) => ({ brand: r.brand_name, website: r.website, category: r.category, sells: r.sells, segment: r.segment, source: 'wider-pool' }));
}

async function summary(pool) {
  await ensureTable(pool);
  const total = (await pool.query(`SELECT segment, COUNT(*)::int AS n FROM brand_pool GROUP BY segment ORDER BY segment`)).rows;
  const segs = (await pool.query(`SELECT segment, next_offset, total, done FROM brand_pool_segments ORDER BY segment`)).rows;
  return { brands: total.reduce((a, r) => a + r.n, 0), waiting: await waiting(pool), bySegment: Object.fromEntries(total.map((r) => [r.segment, r.n])), segments: segs };
}

function _reset() { _table = null; }

module.exports = { ON, SEGMENTS, segmentOf, HEADCOUNT, NEVER_WORDS, bodyFor, sift, page, refill, waiting, due, summary, ensureTable, _reset };
