'use strict';
// ── GROWING THE BRAND LIBRARY, EVERY WEEKDAY (Dec 11 2026) ───────────────────
//
// JohnMark: "we need to make sure that we don't have any issues getting
// business for these athletes. This is our bread and butter. We need to be
// excellent at this every day."
//
// The library (services/brandLibrary) is where a short athlete's open seats go
// when everything else is spent. Waiting for the night to stumble on reachable
// brands left it at about fourteen. This job fills it on purpose.
//
// WHICH BRANDS: only brands with PUBLIC PROOF they work with athletes, the same
// proof the fit check accepts (services/signingEvidence):
//   - NIL deals we logged with a source (deal_comps, the weekly deal job)
//   - brands with public proof they paid a college athlete (paying_brand_proof)
//   - brands whose athlete or ambassador program we verified (social_brands)
// Never a household incumbent (Nike and the like), never a school, collective,
// platform, or a restricted trade (alcohol, betting, cannabis, tobacco,
// firearms, adult).
//
// FOR EACH: the brand's site, its marketing or partnerships lead (the same
// search the night uses for a brand), and that person's address, verified by
// the same finder and the same test. A brand whose lead verifies goes into the
// library with the person; one that fails is recorded with why (and in the
// brand reach table) and not tried again for RETRY_DAYS.
//
// KEPT CHEAP: PER_DAY brands a weekday, stopped early when the AI and search
// spend since the job started passes DAILY_USD. BRAND_LIBRARY_BUILD_ON=off
// stops it.

const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.BRAND_LIBRARY_BUILD_ON || '').trim());
const PER_DAY = Math.max(1, Math.min(150, parseInt(process.env.BRAND_LIBRARY_PER_DAY, 10) || 80));   // Dec 18 2026: 30 -> 80; leads come from Hunter now
const DAILY_USD = parseFloat(process.env.BRAND_LIBRARY_DAILY_USD) || 2;
const RETRY_DAYS = parseInt(process.env.BRAND_LIBRARY_RETRY_DAYS, 10) || 45;
const RUN_HOUR = parseInt(process.env.BRAND_LIBRARY_HOUR, 10) || 11;   // Central
const TZ = 'America/Chicago';
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// A trade no athlete is pitched to, read from a name or a category. The fill's
// compliance screen still rules on every card; this keeps them out of the
// library in the first place.
const RESTRICTED = /\b(alcohol|beer|brew(ery|ing)?|wine|winery|spirits?|vodka|whisk(e)?y|bourbon|tequila|rum|gin|liquor|seltzer co|cannabis|cbd|thc|delta[- ]?8|hemp|dispensary|vape|vaping|vapou?r|e-?cig|tobacco|nicotine|cigar|casino|betting|sportsbook|gambling|lottery|firearms?|guns?|ammo|ammunition|adult|strip club)\b/i;

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`CREATE TABLE IF NOT EXISTS brand_library (
      brand_key TEXT PRIMARY KEY, brand_name TEXT NOT NULL, website TEXT, category TEXT,
      contact_name TEXT, contact_title TEXT, email TEXT, status TEXT NOT NULL, why TEXT,
      source TEXT, verified_at TIMESTAMPTZ, tried_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    .catch((e) => { _table = null; throw e; });
  return _table;
}

// Brands with public proof, not yet tried (or due a retry). -> [{ brand, source }]
async function due(pool, limit) {
  await ensureTable(pool);
  const rows = [];
  const add = async (sql, params, source) => {
    const r = await pool.query(sql, params).catch(() => ({ rows: [] }));
    for (const x of r.rows) if (x.brand) rows.push({ brand: String(x.brand).trim(), source });
  };
  // Logged NIL deals with a source in the last year, most-dealt first.
  await add(`SELECT btrim(brand) AS brand, COUNT(*) AS n FROM deal_comps
              WHERE COALESCE(btrim(brand), '') <> '' AND COALESCE(btrim(source), '') <> ''
                AND created_at > NOW() - interval '12 months'
              GROUP BY btrim(brand) ORDER BY COUNT(*) DESC LIMIT 400`, [], 'nil-deal');
  // Public proof they paid a college athlete.
  await add(`SELECT b.brand AS brand FROM paying_brands b
              WHERE EXISTS (SELECT 1 FROM paying_brand_proof p WHERE p.brand_key = b.brand_key AND p.found_at > NOW() - interval '12 months')
              ORDER BY b.last_seen DESC LIMIT 400`, [], 'paid-athlete');
  // A verified athlete or ambassador program.
  await add(`SELECT brand FROM social_brands WHERE active = true ORDER BY updated_at DESC NULLS LAST LIMIT 400`, [], 'athlete-program');
  const done = new Set((await pool.query(
    `SELECT brand_key FROM brand_library WHERE status = 'verified' OR tried_at > NOW() - ($1 || ' days')::interval`, [String(RETRY_DAYS)])
    .catch(() => ({ rows: [] }))).rows.map((r) => r.brand_key));
  let unreachable = [];
  try { unreachable = (await require('./brandReach').unreachable(pool)).map(key); } catch (_) { unreachable = []; }
  const bad = new Set(unreachable);
  const SE = require('./signingEvidence');
  const PB = require('./payingBrands');
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const k = key(r.brand);
    if (!k || seen.has(k) || done.has(k) || bad.has(k)) continue;
    seen.add(k);
    if (SE.incumbent(r.brand) || PB.refused(r.brand, null) || RESTRICTED.test(r.brand)) continue;
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}

async function save(pool, row) {
  await pool.query(
    `INSERT INTO brand_library (brand_key, brand_name, website, category, contact_name, contact_title, email, status, why, source, verified_at, tried_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW())
     ON CONFLICT (brand_key) DO UPDATE SET brand_name = EXCLUDED.brand_name, website = COALESCE(EXCLUDED.website, brand_library.website),
       category = COALESCE(EXCLUDED.category, brand_library.category), contact_name = EXCLUDED.contact_name, contact_title = EXCLUDED.contact_title,
       email = EXCLUDED.email, status = EXCLUDED.status, why = EXCLUDED.why, source = EXCLUDED.source,
       verified_at = COALESCE(EXCLUDED.verified_at, brand_library.verified_at), tried_at = NOW()`,
    [key(row.brand), row.brand, row.website || null, row.category || null, row.name || null, row.title || null, row.email || null,
      row.status, row.why || null, row.source || null, row.status === 'verified' ? new Date() : null]);
}

// One brand: its site, its lead, that lead's verified address. deps for tests.
// The person to pitch at a brand, from Hunter's list: a marketing, brand,
// partnerships, sponsorship, influencer or community lead first; a founder or
// owner (a small brand's decision maker) second. Never finance, legal, IT, HR.
const LEAD_RE = /\b(marketing|brand|partnerships?|sponsorships?|influencer|creator|ambassadors?|athlete|community|social media|communications?|public relations|pr)\b/i;
const FOUNDER_RE = /\b(founder|co-?founder|owner|ceo|chief executive|president)\b/i;
const NOT_LEAD = /\b(finance|financial|accounting|payroll|legal|counsel|compliance|human resources|hr|recruit\w*|talent acquisition|it|engineer\w*|software|developer|data|security|supply chain|logistics|operations analyst)\b/i;
function brandLead(emails) {
  const people = (emails || []).filter((e) => e && e.email && e.type !== 'generic' && e.firstName && e.lastName && e.position && !NOT_LEAD.test(e.position));
  const score = (e) => (LEAD_RE.test(e.position) ? 2 : FOUNDER_RE.test(e.position) ? 1 : 0);
  const best = people.filter((e) => score(e) > 0).sort((a, b) => score(b) - score(a) || (b.confidence || 0) - (a.confidence || 0))[0];
  return best ? { name: `${best.firstName} ${best.lastName}`, title: best.position, email: best.email, sourceUrl: best.sourceUrl || null } : null;
}

async function research(pool, item, deps = {}) {
  const BRQ = require('./brandRequest');
  const ident = deps.identify ? await deps.identify(item.brand) : await BRQ.identify(item.brand);
  const brand = (ident && ident.found && ident.name) || item.brand;
  const website = (ident && ident.website) || null;
  if (RESTRICTED.test(String((ident && ident.category) || '')) || RESTRICTED.test(brand)) {
    return { brand, website, category: ident && ident.category, status: 'refused', why: `a restricted trade (${ident && ident.category ? ident.category : brand})`, source: item.source };
  }
  if (!website) return { brand, status: 'no_contact', why: 'no website found for the brand', source: item.source };
  // ── HUNTER FIRST FOR A BRAND'S MARKETING LEAD (Dec 18 2026) ─────────────
  // The library grew about five brands a day because each lead came from the
  // AI name search (DeepSeek and web searches), which is off by default since
  // Dec 17 to cut cost. A consumer brand's marketing and partnerships people
  // are usually in Hunter, and a Domain Search for senior people bills one
  // credit only when it returns someone. That person is asked first.
  let person = null;
  if (deps.hunterPeople !== null) {
    const look = deps.hunterPeople || ((d) => require('./hunterLookup').findDomainEmails(d, { people: true }));
    let hs = null;
    try { hs = await look(String(website).replace(/^www\./, '')); } catch (_) { hs = null; }
    const lead = brandLead(hs && hs.emails);
    if (lead) person = { name: lead.name, title: lead.title, query: 'hunter', sourceUrl: lead.sourceUrl || null, confidence: 'high' };
  }
  const aiSearch = /^(1|true|on|yes)$/i.test(String(process.env.AI_CONTACT_SEARCH_ON || 'off').trim());
  if (!person && (deps.finalName || aiSearch)) {
    const finalName = deps.finalName || ((b) => require('../jobs/outreachQueue').finalNameFor(b, '', { large: true }));
    try { person = await finalName(brand); } catch (e) { return { brand, website, status: 'error', why: 'name search failed: ' + e.message, source: item.source }; }
  }
  if (!person || !person.name) return { brand, website, category: ident.category, status: 'no_contact', why: 'no marketing or partnerships lead found', source: item.source };
  const cand = { brand_name: brand, website: 'https://' + website, lane: 'national', brandSize: 'national',
    altDomains: ident.parentWebsite ? [ident.parentWebsite] : undefined };
  const verify = deps.verify || ((args) => require('./brandContact').verifiedAddress(args));
  const r = await verify({ pool, person, cand, agentId: null, athleteId: null, more: false });
  if (!r || !r.ok) {
    const st = r && r.fault ? 'error' : ((require('./brandReach').statusFromWhy(r && r.why)) || 'unverifiable');
    return { brand, website, category: ident.category, name: person.name, title: person.title, status: st, why: (r && r.why) || 'no verified address', source: item.source };
  }
  const Q = require('./outreachQueue');
  const g = Q.greetRowOf(r.ladder) || {};
  const who = (r.alternate && r.person) ? r.person : person;
  return { brand, website, category: ident.category, name: g.name || who.name, title: g.title || who.title, email: g.email || null,
    status: g.email ? 'verified' : 'unverifiable', why: g.email ? null : 'verified, but no address came back', source: item.source };
}

let _busy = false;
// -> { tried, verified, spent, results: [{ brand, status, why }] }
async function build(pool, opts = {}) {
  if (_busy) return { skipped: 'a build is already running' };
  _busy = true;
  const startedAt = new Date();
  const out = { tried: 0, verified: 0, results: [] };
  try {
    const list = await due(pool, opts.limit || PER_DAY);
    for (const item of list) {
      if (!opts.deps && (await spentSince(pool, startedAt)) >= (opts.budget || DAILY_USD)) { out.stoppedFor = 'budget'; break; }
      let res;
      try { res = await research(pool, item, opts.deps || {}); }
      catch (e) { res = { brand: item.brand, status: 'error', why: e.message, source: item.source }; }
      out.tried++;
      if (res.status !== 'error') await save(pool, res).catch((e) => console.error('[brand-library-build] save: ' + e.message));
      if (res.status === 'verified') {
        out.verified++;
        require('./brandReach').record(pool, { brand: res.brand, domain: res.website, status: 'verified', why: null, title: res.title }).catch(() => {});
      } else if (['catch_all', 'unverifiable', 'no_contact'].includes(res.status)) {
        require('./brandReach').record(pool, { brand: res.brand, domain: res.website, status: res.status, why: res.why }).catch(() => {});
      }
      out.results.push({ brand: res.brand, status: res.status, why: res.why || null });
      console.log(`[brand-library-build] ${res.brand}: ${res.status}${res.why ? ' (' + String(res.why).slice(0, 120) + ')' : ''}`);
    }
    out.spent = opts.deps ? 0 : await spentSince(pool, startedAt);
    return out;
  } finally { _busy = false; }
}

async function spentSince(pool, since) {
  try {
    const r = (await pool.query(`SELECT COALESCE(SUM(est_usd), 0)::float AS usd FROM ai_call_ledger WHERE at >= $1`, [since])).rows[0];
    return Number(r && r.usd) || 0;
  } catch (_) { return Infinity; }
}

// The verified rows, for the library's read side.
async function verified(pool, { days = 120, limit = 400 } = {}) {
  await ensureTable(pool);
  return (await pool.query(
    `SELECT brand_name, website, category, contact_name, contact_title, email, source, verified_at FROM brand_library
      WHERE status = 'verified' AND COALESCE(email, '') <> '' AND COALESCE(contact_name, '') <> ''
        AND verified_at > NOW() - ($1 || ' days')::interval ORDER BY verified_at DESC LIMIT $2`, [String(days), limit])
    .catch(() => ({ rows: [] }))).rows;
}

async function summary(pool) {
  await ensureTable(pool);
  const r = (await pool.query(`SELECT status, COUNT(*)::int AS n FROM brand_library GROUP BY status`).catch(() => ({ rows: [] }))).rows;
  return Object.fromEntries(r.map((x) => [x.status, x.n]));
}

// Once a weekday, at RUN_HOUR Central.
let _lastDay = null;
function _central(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { hour: Number(g('hour')) % 24, weekday: g('weekday'), day: `${g('year')}-${g('month')}-${g('day')}` };
}
function start(pool) {
  const t = setInterval(() => {
    if (!ON()) return;
    const c = _central(Date.now());
    if (c.weekday === 'Sat' || c.weekday === 'Sun' || c.hour < RUN_HOUR || c.day === _lastDay) return;
    _lastDay = c.day;
    build(pool).then((r) => console.log(`[brand-library-build] ${c.day}: tried ${r.tried}, verified ${r.verified}`))
      .catch((e) => console.error('[brand-library-build] failed: ' + e.message));
  }, 10 * 60 * 1000);
  if (t.unref) t.unref();
  return t;
}

function _reset() { _busy = false; _lastDay = null; _table = null; }

module.exports = { brandLead, RESTRICTED, ON, PER_DAY, DAILY_USD, RETRY_DAYS, ensureTable, due, research, build, verified, summary, start, _reset };
