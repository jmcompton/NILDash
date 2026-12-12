'use strict';
// ── THE BRAND LIBRARY (Dec 11 2026) ─────────────────────────────────────────
//
// JohnMark: "not everyone had 5 pitches. I don't like that at all." And on
// Dec 10: "when the local businesses can't find anything, we fall back on this
// giant list of brands that have done deals with athletes ... national, big,
// and small brands."
//
// The night pitches local businesses first, then (for most tiers) brands the
// picker suggests. Both stop at the same wall in a small or worked-out market:
// a business with no named person whose address verifies. Autumn's athletes
// ended at 0 of 5 with 186 businesses tried; Cayden's Tempe and Cameron's
// Oklahoma City were worked out.
//
// The library is every brand that has ALREADY given us a named marketing or
// partnerships person whose address verified, for any athlete of any agent:
// a card with a verified email in the brand lanes, or a brand the reach table
// (services/brandReach) records as verified. Those brands are reachable by
// construction, so they are the last place a short athlete's open seats go.
//
// THE RULES THAT STILL HOLD (the fill applies them to every candidate here):
//   - one brand per agent: a brand this agent has pitched for another of
//     their athletes is skipped (jobs/outreachQueue takenByAnotherAthlete);
//   - the compliance screen (age, restricted trades), never-contact lists,
//     and the athlete's own skips and tried-tonight claims;
//   - the address is verified again at the time of the pitch, never reused
//     unchecked, and the person must still hold a marketing or partnerships
//     title.
// AND ONE OF ITS OWN: a person any NILDash agent emailed in the last
// COOLDOWN_DAYS is not offered again, so a brand manager does not get a run of
// pitches from different agencies in the same fortnight.
//
// Only brands, never a local business: a Starkville restaurant is not a fit for
// a Pittsburgh athlete, so only the brand lanes (social, national) and brands
// sized national or regional are in the library.

const COOLDOWN_DAYS = parseInt(process.env.BRAND_LIBRARY_COOLDOWN_DAYS, 10) || 14;
const LOOKBACK_DAYS = parseInt(process.env.BRAND_LIBRARY_LOOKBACK_DAYS, 10) || 180;
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.BRAND_LIBRARY_ON || '').trim());
const key = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function domainOf(email) {
  const m = String(email || '').toLowerCase().match(/@([a-z0-9.-]+\.[a-z]{2,})$/);
  return m ? m[1] : null;
}

// -> [{ brand_key, brand_name, lane, pool, brandSize, website, category, why, knownPerson }]
// opts: { agentId, athleteId, exclude: [brand names or keys], limit }
async function candidates(pool, opts = {}) {
  if (!ON() || !pool) return [];
  const limit = Math.max(1, Math.min(40, parseInt(opts.limit, 10) || 12));
  const skip = new Set((opts.exclude || []).map(key).filter(Boolean));
  const rows = (await pool.query(
    `SELECT DISTINCT ON (regexp_replace(lower(q.brand_name), '[^a-z0-9]', '', 'g'))
            q.brand_name, q.contact_name, q.contact_title, q.email, q.business_category, q.brand_size, q.lane, q.created_at,
            q.signing_evidence
       FROM outreach_queue q
      WHERE q.channel = 'email' AND q.email_verified IS TRUE
        AND COALESCE(q.contact_name, '') <> '' AND COALESCE(q.email, '') <> ''
        AND (q.lane IN ('national', 'social') OR q.brand_size IN ('national', 'regional'))
        AND q.created_at > NOW() - ($1 || ' days')::interval
        AND q.athlete_id <> $2
        -- this agent has not pitched or held this brand for any athlete
        AND NOT EXISTS (SELECT 1 FROM outreach_queue m WHERE m.agent_id = $3
              AND regexp_replace(lower(m.brand_name), '[^a-z0-9]', '', 'g') = regexp_replace(lower(q.brand_name), '[^a-z0-9]', '', 'g'))
        -- nobody at NILDash emailed this person in the last COOLDOWN_DAYS
        AND NOT EXISTS (SELECT 1 FROM outreach_logs l WHERE lower(l.sent_to_email) = lower(q.email)
              AND l.sent_at > NOW() - ($4 || ' days')::interval)
      ORDER BY regexp_replace(lower(q.brand_name), '[^a-z0-9]', '', 'g'), q.created_at DESC
      LIMIT 400`,
    [String(LOOKBACK_DAYS), String(opts.athleteId || ''), String(opts.agentId || ''), String(COOLDOWN_DAYS)]).catch((e) => {
      console.error('[brand-library] read failed: ' + e.message); return { rows: [] };
    })).rows;
  // THE BUILT LIBRARY (services/brandLibraryBuilder): brands with public proof
  // they work with athletes, whose marketing or partnerships lead verified.
  let built = [];
  try { built = await require('./brandLibraryBuilder').verified(pool, { days: LOOKBACK_DAYS }); } catch (_) { built = []; }
  const taken = new Set();
  if (built.length) {
    const mine = (await pool.query(`SELECT DISTINCT regexp_replace(lower(brand_name), '[^a-z0-9]', '', 'g') AS k FROM outreach_queue WHERE agent_id = $1`,
      [String(opts.agentId || '')]).catch(() => ({ rows: [] }))).rows.map((r) => r.k);
    for (const k of mine) taken.add(k);
    const cooled = new Set((await pool.query(`SELECT DISTINCT lower(sent_to_email) AS e FROM outreach_logs WHERE sent_at > NOW() - ($1 || ' days')::interval AND sent_to_email = ANY($2::text[])`,
      [String(COOLDOWN_DAYS), built.map((r) => String(r.email || '').toLowerCase())]).catch(() => ({ rows: [] }))).rows.map((r) => r.e));
    for (const r of built) {
      if (taken.has(key(r.brand_name)) || cooled.has(String(r.email || '').toLowerCase())) continue;
      rows.push({ brand_name: r.brand_name, contact_name: r.contact_name, contact_title: r.contact_title, email: r.email,
        business_category: r.category, brand_size: 'national', lane: 'national', created_at: r.verified_at, signing_evidence: null, built: true,
        website: r.website });
    }
  }
  const out = [];
  // The fill only places a brand card that states WHY this athlete fits, from
  // researched facts (services/fitReasons): the evidence that put the brand in
  // front of the first athlete (athletes it signed, its program) goes with it,
  // and the brand's own public proof is read for THIS athlete (services/
  // signingEvidence, database reads only). Brands carrying evidence first,
  // then newest first.
  const evOf = (r) => { const e = r.signing_evidence; return Array.isArray(e) ? e : (e && Array.isArray(e.items) ? e.items : []); };
  if (opts.athlete) {
    const SE = require('./signingEvidence');
    rows.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    let looked = 0;
    for (const r of rows) {
      if (evOf(r).length || skip.has(key(r.brand_name))) continue;
      if (++looked > 80) break;      // database reads only, but bounded
      try { const ev = await SE.forBrand(pool, r.brand_name, opts.athlete); if (ev && ev.ok) r.signing_evidence = ev.evidence; } catch (_) { /* no evidence */ }
    }
  }
  rows.sort((a, b) => (evOf(b).length > 0) - (evOf(a).length > 0) || new Date(b.created_at) - new Date(a.created_at));
  const seen = new Set();
  for (const r of rows) {
    const k = key(r.brand_name);
    if (!k || skip.has(k) || seen.has(k)) continue;
    seen.add(k);
    const dom = r.website ? String(r.website).replace(/^https?:\/\//, '').replace(/\/.*$/, '') : domainOf(r.email);
    out.push({
      brand_key: k, brand_name: r.brand_name, lane: 'national', pool: 'library',
      brandSize: r.brand_size === 'regional' ? 'regional' : 'national',
      website: dom ? 'https://' + dom : null, category: r.business_category || null,
      why: 'A brand that has worked with athletes, with a marketing contact we reached before',
      signingEvidence: evOf(r).length ? evOf(r) : undefined,
      knownPerson: { name: r.contact_name, title: r.contact_title || '', query: 'library', sourceUrl: null, confidence: 'high' },
    });
    if (out.length >= limit) break;
  }
  return out;
}

// For the morning report and the admin page: how big the library is today.
async function size(pool) {
  const r = (await pool.query(
    `SELECT COUNT(DISTINCT regexp_replace(lower(brand_name), '[^a-z0-9]', '', 'g'))::int AS n
       FROM outreach_queue WHERE channel = 'email' AND email_verified IS TRUE
        AND COALESCE(contact_name, '') <> '' AND (lane IN ('national', 'social') OR brand_size IN ('national', 'regional'))
        AND created_at > NOW() - ($1 || ' days')::interval`, [String(LOOKBACK_DAYS)]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0];
  let built = 0;
  try { built = (await require('./brandLibraryBuilder').verified(pool, { days: LOOKBACK_DAYS })).length; } catch (_) { built = 0; }
  return ((r && r.n) || 0) + built;
}

module.exports = { ON, candidates, size, domainOf, COOLDOWN_DAYS, LOOKBACK_DAYS };
