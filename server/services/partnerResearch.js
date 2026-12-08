'use strict';
// ── WHO DOES THIS ACCOUNT ALREADY WORK WITH? FOUND, NOT WAITED FOR ──────────
//
// Zane Hampton, Dec 7 2026: "it sent a message to dude wipes I'm already
// working with them on another campaign so the double outreach is not the best
// look." JohnMark: "we need to know beforehand all the brands that Zane has
// already partnered with and the AI needs to do deep research to find these
// things immediately."
//
// For each athlete on an account, and for the agency itself, the web is
// searched for partnerships that are already public: NIL deal announcements,
// sponsored posts, brand ambassador pages, the agency's own site and press.
// Every brand found is kept with the page it was found on and is never written
// to for that account (services/agentFacts.neverContactHit), until the account
// holder says it is fine in Settings.
//
// WHAT IT CANNOT FIND. A campaign that was never announced. That is why
// Settings also asks, and why both lists are checked.
//
// NOTHING FOUND HERE IS EVER SAID IN A PITCH. It is a do-not-contact list, not
// the athlete's record: the writer never sees it.
//
// Runs when an account is researched by hand (admin), when athletes are added,
// and on a weekly sweep. One web-search call per athlete, one per agency.

const AF = require('./agentFacts');
// Dec 8 2026: a search costs about 18 cents an athlete. Monthly, not weekly.
const RECHECK_DAYS = parseInt(process.env.PARTNER_RECHECK_DAYS, 10) || 30;
const MAX_FOUND = 400;

const SYSTEM = `You research which brands and businesses a specific athlete, creator or sports agency ALREADY has a paid partnership, sponsorship, NIL deal, ambassador role or campaign with. Search the web thoroughly: news of NIL deals, the person's own social posts and bios, brand ambassador pages, the school's or team's announcements, the agency's website, client and press pages.

Rules:
- Only list a brand when a page you found says THIS person or THIS agency works with it. Make sure it is the same person: same sport and school or team. A different person with the same name does not count.
- A team's or school's sponsor is not the athlete's partner unless the page says the athlete personally has the deal.
- Past and current deals both count.
- No guesses. If you find nothing, return an empty list.

Return ONLY JSON: [{"brand": "Brand name", "category": "what the brand sells, in two or three words", "evidence": "one short sentence saying what the page says, including what kind of deal it is", "source": "the page address"}]`;

function athletePrompt(a) {
  const pro = String(a.athleteType || '').toLowerCase() === 'pro';
  const where = pro ? a.team : a.school;
  const L = [`Find every brand ${a.name} already has a partnership, sponsorship or NIL deal with.`,
    'Who they are: ' + [a.creator ? 'content creator' : null, a.position, a.sport, where ? (pro ? 'for the ' : 'at ') + where : null].filter(Boolean).join(', ')];
  if (a.hometown) L.push('From: ' + a.hometown);
  if (a.instagramHandle || a.instagram) { const h = String(a.instagramHandle || '').replace(/^@/, ''); if (h) L.push('Instagram: @' + h); }
  if (a.tiktokHandle) L.push('TikTok: @' + String(a.tiktokHandle).replace(/^@/, ''));
  return L.join('\n');
}
function agencyPrompt(agency, holder) {
  return `Find every brand the sports agency "${agency}"${holder ? ' (run by ' + holder + ')' : ''} has announced a partnership, campaign or deal with, for the agency itself or for any of its clients. Check the agency's website, social accounts and press.`;
}

function parseList(raw) {
  const s = String(raw || '');
  const i = s.indexOf('['), j = s.lastIndexOf(']');
  if (i < 0 || j <= i) return [];
  let arr = null;
  try { arr = JSON.parse(s.slice(i, j + 1)); } catch (_) { return []; }
  if (!Array.isArray(arr)) return [];
  const out = []; const seen = new Set();
  for (const x of arr) {
    const brand = String((x && x.brand) || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    const source = String((x && x.source) || '').trim().slice(0, 400);
    const k = AF.key(brand);
    // A find with no page behind it is a guess, and a guess is not kept.
    if (!k || seen.has(k) || !/^https?:\/\//i.test(source)) continue;
    seen.add(k);
    out.push({ brand, category: String((x && x.category) || '').replace(/\s+/g, ' ').trim().slice(0, 60), evidence: String((x && x.evidence) || '').replace(/\s+/g, ' ').trim().slice(0, 240), source });
  }
  return out;
}

const ensureColumns = (pool) => AF.ensureTable(pool);

async function state(pool, agentId) {
  await ensureColumns(pool);
  const r = (await pool.query(`SELECT found_partners, allowed, researched, researched_at FROM agent_facts WHERE agent_id = $1`, [String(agentId)])).rows[0];
  return { found: (r && Array.isArray(r.found_partners)) ? r.found_partners : [], allowed: (r && Array.isArray(r.allowed)) ? r.allowed : [],
    researched: (r && r.researched) || {}, researchedAt: r ? r.researched_at : null };
}

// Researches the account. opts.only = [athleteId] limits it; opts.force
// re-checks athletes checked recently. -> { ok, checked, found: [new finds], total }
async function run(pool, agentId, opts = {}, deps = {}) {
  await ensureColumns(pool);
  const search = deps.search || ((p) => { const ai = require('../ai'); return ai.oneShotWebSearch(p, SYSTEM, 3000, 6, ai.MODEL_BALANCED); });
  const store = deps.store || require('../store');
  const athletes = deps.athletes || (await store.getAthletesByAgent(agentId));
  const st = await state(pool, agentId);
  const have = new Map(st.found.map((f) => [AF.key(f.brand), f]));
  const researched = { ...st.researched };
  const fresh = (t) => t && (Date.now() - new Date(t).getTime()) < RECHECK_DAYS * 86400000;
  const added = []; let checked = 0; const errors = [];
  const keep = (list, about, athleteId) => {
    for (const f of list) {
      const k = AF.key(f.brand);
      if (have.has(k)) continue;
      const row = { ...f, about, athleteId: athleteId || null, at: new Date().toISOString() };
      have.set(k, row); added.push(row);
    }
  };
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only.map(String)) : null;
  for (const a of (athletes || [])) {
    if (!a || !a.name) continue;
    if (only && !only.has(String(a.id))) continue;
    if (!opts.force && fresh(researched[a.id])) continue;
    try { keep(parseList(await search(athletePrompt(a))), a.name, a.id); researched[a.id] = new Date().toISOString(); checked++; }
    catch (e) { errors.push(a.name + ': ' + e.message); }
  }
  if (!only && opts.agency && (opts.force || !fresh(researched._agency))) {
    try { keep(parseList(await search(agencyPrompt(opts.agency, opts.holder))), opts.agency, null); researched._agency = new Date().toISOString(); checked++; }
    catch (e) { errors.push('agency: ' + e.message); }
  }
  const all = [...have.values()].slice(0, MAX_FOUND);
  await pool.query(
    `INSERT INTO agent_facts (agent_id, found_partners, researched, researched_at) VALUES ($1, $2::jsonb, $3::jsonb, NOW())
     ON CONFLICT (agent_id) DO UPDATE SET found_partners = EXCLUDED.found_partners, researched = EXCLUDED.researched, researched_at = NOW(), updated_at = NOW()`,
    [String(agentId), JSON.stringify(all), JSON.stringify(researched)]);
  return { ok: true, checked, found: added, total: all.length, errors };
}

const ON = () => {
  const v = String(process.env.PARTNER_RESEARCH_ON || '').trim();
  if (v === '1') return true;
  if (v === '0') return false;
  return !!(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);
};
const FIRST_WAIT_MS = parseInt(process.env.PARTNER_FIRST_WAIT_MS, 10) || 150000;

// KNOWN BEFORE THE FIRST PITCH. Called by the fill before it reads the
// account's facts: an athlete who has never been researched is researched
// now, so the first slate already knows who they work with. Bounded: research
// that runs long finishes in the background and the fill goes on.
async function ensureFor(pool, agentId, athlete, deps = {}) {
  if (!(deps.on != null ? deps.on : ON()) || !pool || !agentId || !athlete || !athlete.id || !athlete.name) return { ran: false };
  try {
    const st = await state(pool, agentId);
    if (st.researched[athlete.id]) return { ran: false, known: true };
    const job = run(pool, agentId, { only: [athlete.id] }, { ...deps, athletes: [athlete] });
    job.catch((e) => console.error('[partner-research] ' + athlete.name + ': ' + e.message));
    const done = await Promise.race([job.then((r) => r, () => null), new Promise((r) => setTimeout(() => r('late'), deps.waitMs || FIRST_WAIT_MS))]);
    if (done === 'late') return { ran: true, late: true };
    return { ran: true, found: done ? done.found : [] };
  } catch (e) { console.error('[partner-research] ensureFor: ' + e.message); return { ran: false }; }
}

// The account holder says a found brand is fine to write to (or not).
async function allow(pool, agentId, brand, yes = true) {
  const st = await state(pool, agentId);
  const k = AF.key(brand);
  const set = new Map(st.allowed.map((b) => [AF.key(b), b]));
  if (yes) set.set(k, String(brand).trim().slice(0, 100)); else set.delete(k);
  await pool.query(`UPDATE agent_facts SET allowed = $2::jsonb, updated_at = NOW() WHERE agent_id = $1`, [String(agentId), JSON.stringify([...set.values()])]);
  return { ok: true, allowed: [...set.values()] };
}

// Every agent account that has athletes, oldest check first. Weekly.
async function sweep(pool, deps = {}) {
  await ensureColumns(pool);
  const rows = (await pool.query(
    `SELECT u.id, u.name, u.agency_name FROM users u
      WHERE COALESCE(u.role, 'agent') = 'agent' AND EXISTS (SELECT 1 FROM athletes a WHERE a.agent_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM agent_facts f WHERE f.agent_id = u.id AND f.researched_at > NOW() - ($1 || ' days')::interval)
      ORDER BY u.id LIMIT $2`, [String(RECHECK_DAYS), deps.max || 3])).rows;
  const out = [];
  for (const u of rows) {
    try { const r = await run(pool, u.id, { agency: u.agency_name || null, holder: u.name }, deps); out.push({ agent: u.id, checked: r.checked, found: r.found.length }); }
    catch (e) { console.error('[partner-research] ' + u.id + ': ' + e.message); }
  }
  return out;
}
let _timer = null;
function startSweep(pool) {
  if (_timer) return;
  _timer = setInterval(() => { sweep(pool).catch((e) => console.error('[partner-research] sweep:', e.message)); }, 6 * 3600 * 1000);
  if (_timer.unref) _timer.unref();
}

module.exports = { ON, ensureFor, run, state, allow, sweep, startSweep, parseList, athletePrompt, agencyPrompt, ensureColumns, SYSTEM, RECHECK_DAYS };
