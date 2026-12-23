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
// a business with no named person whose address verifies. One agent's athletes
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
            q.signing_evidence, q.instagram
       FROM outreach_queue q
      WHERE q.channel = 'email' AND q.email_verified IS TRUE
        AND COALESCE(q.contact_name, '') <> '' AND COALESCE(q.email, '') <> ''
        AND (q.lane IN ('national', 'social') OR q.brand_size IN ('national', 'regional'))
        AND COALESCE(q.brand_size, '') <> 'local'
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
  // THE BUILT LIBRARY (services/brandLibraryBuilder): brands whose marketing or
  // partnerships lead verified. Those with public proof they work with
  // athletes, and (Dec 21 2026) consumer brands from the wider pool
  // (services/brandPool), which carry what they sell and no claim about
  // athletes. Read per agent: never a brand this agent holds, never a person
  // emailed inside the cooldown.
  let built = [];
  try { built = await require('./brandLibraryBuilder').available(pool, { agentId: opts.agentId, athleteId: opts.athleteId, days: LOOKBACK_DAYS, cooldownDays: COOLDOWN_DAYS }); } catch (_) { built = []; }
  for (const r of built) {
    rows.push({ brand_name: r.brand_name, contact_name: r.contact_name, contact_title: r.contact_title, email: r.email,
      business_category: r.category, brand_size: 'national', lane: 'national', created_at: r.verified_at, signing_evidence: null, built: true,
      website: r.website, sells: r.sells || null, segment: r.segment || null, wide: r.source === 'wider-pool' });
  }
  // A LOCAL SPONSOR STAYS LOCAL (Dec 14 2026). A brand whose only proof of
  // paying athletes is in one state (services/payingBrands) goes only to an
  // athlete in that state: Inicio Coffee, a small California shop, was pitched
  // for a New Mexico player and asked how that would even work.
  try {
    const local = await require('./payingBrands').singleStateBrands(pool, rows.flatMap((r) => [r.brand_name, r.instagram]).filter(Boolean));
    if (local.size) {
      let st = null;
      try { st = opts.athlete ? ((await require('./compliance').stateCodeFor(pool, opts.athlete)) || {}).stateCode || null : null; } catch (_) { st = null; }
      const n = (x) => String(x || '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '');
      for (let i = rows.length - 1; i >= 0; i--) {
        const r = rows[i];
        const home = local.get(n(r.brand_name)) || local.get(n(r.instagram));
        if (home && (!st || String(st).toUpperCase() !== home)) rows.splice(i, 1);
      }
    }
  } catch (e) { console.warn('[brand-library] local sponsors:', e.message); }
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
      // A wider-pool brand holds no athlete deal by construction: not asked.
      if (evOf(r).length || skip.has(key(r.brand_name)) || r.wide) continue;
      if (++looked > 80) break;      // database reads only, but bounded
      try { const ev = await SE.forBrand(pool, r.brand_name, opts.athlete); if (ev && ev.ok) r.signing_evidence = ev.evidence; } catch (_) { /* no evidence */ }
      // Dec 11 2026 (JohnMark: "whatever works best ... 5 quality deals all
      // the way across the board"): for a library brand, a sourced deal with
      // ANY college athlete in the last year is reason enough. The comparable-
      // reach bar above turned away brands that pay athletes, only not ones
      // this athlete's size. What the pitch says stays true: they signed an
      // athlete, named, with the source.
      if (!evOf(r).length) { try { const any = await anyProof(pool, r.brand_name, opts.athlete); if (any.length) r.signing_evidence = any; } catch (_) { /* none */ } }
    }
  }
  // ── JUDGEMENT: DOES THIS BRAND SUIT THIS ATHLETE (services/athleteMarkets) ─
  // JohnMark, Dec 21 2026: "we can't have beauty brands for male athletes ...
  // The database needs to study the athlete and understand what markets."
  // A brand that does not make sense for this athlete is never offered; the
  // rest are ranked by how well they fit, from the athlete's own record.
  const AM = require('./athleteMarkets');
  if (opts.athlete) {
    for (let i = rows.length - 1; i >= 0; i--) if (AM.refuse(opts.athlete, rows[i])) rows.splice(i, 1);
  }
  const _fit = (r) => (opts.athlete ? AM.score(opts.athlete, r) : 0);
  // Brands with proof first. The rest in an order of this athlete's own, so
  // the athletes of one roster, filled side by side, do not all reach for the
  // same twelve brands and leave each other short (Dec 21 2026).
  const _h = (r) => require('crypto').createHash('md5').update(key(r.brand_name) + '|' + String(opts.athleteId || '')).digest('hex');
  rows.sort((a, b) => (evOf(b).length > 0) - (evOf(a).length > 0)
    || (evOf(a).length ? new Date(b.created_at) - new Date(a.created_at) : (_fit(b) - _fit(a)) || (_h(a) < _h(b) ? -1 : 1)));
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
      // Said only of a brand we hold proof for. A wider-pool brand says what it sells.
      why: (r.wide && !evOf(r).length) ? `A brand that sells ${r.sells || 'consumer products'}, with a marketing contact we verified`
        : 'A brand that has worked with athletes, with a marketing contact we reached before',
      signingEvidence: evOf(r).length ? evOf(r) : undefined,
      // What it sells, in plain words: the one thing a pitch may say about a
      // brand with no athlete deal on record (services/fitReasons).
      sells: r.sells || undefined, segment: r.segment || undefined, wide: (r.wide && !evOf(r).length) || undefined,
      knownPerson: { name: r.contact_name, title: r.contact_title || '', query: 'library', sourceUrl: null, confidence: 'high' },
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Sourced proof the brand worked with a college athlete in the last year, at
// any following: logged NIL deals (never a drafted pro) and public proof it
// paid an athlete. Same sport first. In the shape services/fitReasons reads.
async function anyProof(pool, brand, athlete) {
  const sport = String((athlete && athlete.sport) || '').toLowerCase().trim();
  const out = [];
  const deals = (await pool.query(
    `SELECT athlete_name, followers, sport, school, source, created_at FROM deal_comps
      WHERE LOWER(btrim(brand)) = LOWER(btrim($1)) AND COALESCE(btrim(source), '') <> ''
        AND COALESCE(btrim(draft_status), '') = '' AND created_at > NOW() - interval '12 months'
      ORDER BY (LOWER(sport) = $2) DESC NULLS LAST, created_at DESC LIMIT 2`, [brand, sport]).catch(() => ({ rows: [] }))).rows;
  for (const d of deals) {
    out.push({ kind: 'deal', athlete: d.athlete_name || null, followers: d.followers || null, sport: d.sport || null,
      school: d.school || null, source: d.source, date: d.created_at, sameSport: !!(sport && String(d.sport || '').toLowerCase() === sport), any: true });
  }
  if (out.length < 2) {
    let PB = null; try { PB = require('./payingBrands'); } catch (_) { PB = null; }
    if (PB) {
      const paid = (await pool.query(
        `SELECT athlete, sport, school, source_url, found_at FROM paying_brand_proof
          WHERE brand_key = $1 AND found_at > NOW() - interval '12 months' ORDER BY found_at DESC LIMIT 2`, [PB.keyOf(brand)])
        .catch(() => ({ rows: [] }))).rows;
      for (const d of paid) {
        out.push({ kind: 'deal', athlete: d.athlete || null, sport: d.sport || null, school: d.school || null,
          source: d.source_url, date: d.found_at, sameSport: !!(sport && String(d.sport || '').toLowerCase() === sport), any: true });
      }
    }
  }
  return out.slice(0, 2);
}

// For the morning report and the admin page: how big the library is today.
async function size(pool) {
  const r = (await pool.query(
    `SELECT COUNT(DISTINCT regexp_replace(lower(brand_name), '[^a-z0-9]', '', 'g'))::int AS n
       FROM outreach_queue WHERE channel = 'email' AND email_verified IS TRUE
        AND COALESCE(contact_name, '') <> '' AND (lane IN ('national', 'social') OR brand_size IN ('national', 'regional'))
        AND created_at > NOW() - ($1 || ' days')::interval`, [String(LOOKBACK_DAYS)]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0];
  let built = 0;
  try { built = (await require('./brandLibraryBuilder').verified(pool, { days: LOOKBACK_DAYS, limit: 100000 })).length; } catch (_) { built = 0; }
  return ((r && r.n) || 0) + built;
}

module.exports = { ON, candidates, size, anyProof, domainOf, COOLDOWN_DAYS, LOOKBACK_DAYS };
