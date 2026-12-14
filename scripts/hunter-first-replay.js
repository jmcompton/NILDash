#!/usr/bin/env node
'use strict';
// ── REPLAY A NIGHT THROUGH "ASK HUNTER FIRST" (services/hunterFirst) ────────
//
//   node scripts/hunter-first-replay.js --date 2026-12-14 [--limit 400] [--cache-only]
//
// Takes every business the night paid to research (the contact ladder ran),
// what it cost (ai_call_ledger, site 'contacts'), and how it ended, then asks
// Hunter's people search about the same business's own domain and says what
// the new order would have done:
//
//   hit       a named owner/manager/marketing person with an address: a pitch
//             with no AI search at all
//   pattern   no useful person, but Hunter knows the address format: the
//             ladder still runs (as tonight)
//   empty     Hunter knows nothing about the domain
//   no-domain no website of the business's own
//
// Report only. Writes nothing but Hunter's own cache rows (a people search is
// a Hunter credit on the flat plan; --cache-only spends none).

const store = require('../server/store');
const HF = require('../server/services/hunterFirst');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 4000;

process.exitCode = 1;
let settled = false;
process.on('beforeExit', () => { if (!settled) { console.log('hunter-first-replay: main() never settled. Exiting 1.'); process.exit(1); } });
function fail(where, e) { const m = `hunter-first-replay: FAILED (${where}): ${e && e.message ? e.message : e}`; console.log(m); settled = true; process.exit(1); }
function arg(name, dflt) { const i = process.argv.indexOf('--' + name); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; }
const usd = (n) => '$' + (Number(n) || 0).toFixed(2);
const pct = (a, b) => (b ? Math.round((100 * a) / b) + '%' : '-');

// What the night did with a business after paying for it.
function outcomeOf(t) {
  const r = String(t.result || ''), st = String(t.stage || ''), why = String(t.reason || '');
  if (r === 'queued' || r === 'placed' || r === 'ok') return 'pitched';
  if (r === 'no_name') return 'no-name';
  if (r === 'rejected' && st === 'email') return 'no-email';
  if (r === 'rejected' && /verified email|catch-all|no website/i.test(why)) return 'no-email';
  return null;     // never reached the paid ladder, or ended for another rule
}

async function main() {
  const date = arg('date', new Date().toISOString().slice(0, 10));
  const limit = Math.max(1, Math.min(2000, parseInt(arg('limit', '400'), 10) || 400));
  const cacheOnly = process.argv.includes('--cache-only');
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const P = store.pool;

  let runs;
  try { runs = (await P.query(`SELECT r.agent_id, u.name, r.details FROM outreach_queue_runs r JOIN users u ON u.id = r.agent_id WHERE r.run_date = $1`, [date])).rows; }
  catch (e) { return fail('runs', e); }

  // One row per (athlete, business) the ladder ran for.
  const items = [];
  const seen = new Set();
  for (const run of runs) {
    for (const d of (run.details || [])) {
      for (const t of (d.tried || [])) {
        const oc = outcomeOf(t);
        if (!oc || !t.brand) continue;
        const k = d.athleteId + '|' + String(t.brand).toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        items.push({ agent: run.name, agentId: run.agent_id, athleteId: d.athleteId, athlete: d.athleteName || null, brand: t.brand, outcome: oc });
      }
    }
  }
  console.log(`hunter-first-replay: run date ${date}, ${runs.length} agent run(s), ${items.length} business(es) the paid ladder ran for${items.length > limit ? `, replaying the first ${limit}` : ''}${cacheOnly ? ' (cache only, no Hunter credits)' : ''}`);
  const sample = items.slice(0, limit);

  // What the ladder actually cost, per (athlete, business), from the ledger.
  const from = new Date(new Date(date + 'T12:00:00Z').getTime() - 18 * 3600000);
  const to = new Date(date + 'T12:00:00Z');
  const cost = new Map();
  try {
    const r = await P.query(`SELECT athlete_id, LOWER(brand) AS b, SUM(est_usd)::float AS usd, COUNT(*)::int AS calls, SUM(web_searches)::int AS s
                               FROM ai_call_ledger WHERE at >= $1 AND at < $2 AND site LIKE 'contacts%' GROUP BY 1, 2`, [from, to]);
    for (const x of r.rows) cost.set(x.athlete_id + '|' + x.b, x);
  } catch (e) { console.log('(ledger unreadable: ' + e.message + '; costs below are 0)'); }
  const nightTotal = [...cost.values()].reduce((n, x) => n + (Number(x.usd) || 0), 0);

  // The business's own website: the newest Places or contacts row for the name.
  async function websiteOf(brand) {
    const r = await P.query(`SELECT COALESCE(NULLIF(website, ''), evidence->>'website') AS w FROM brand_evidence_cache
                              WHERE LOWER(brand) = LOWER($1) AND lane IN ('places', 'contacts') AND COALESCE(NULLIF(website, ''), evidence->>'website') IS NOT NULL
                              ORDER BY refreshed_at DESC LIMIT 1`, [brand]).catch(() => ({ rows: [] }));
    return (r.rows[0] && r.rows[0].w) || null;
  }

  const H = require('../server/services/hunterLookup');
  const deps = {
    peopleSearch: async (domain) => {
      if (cacheOnly) {
        const c = await store.getBrandEvidence(domain + '|people', H.LANE, H.CACHE_DAYS).catch(() => null);
        return c && c.evidence ? { ...c.evidence, cached: true } : { fault: { reason: 'not cached' } };
      }
      return H.findDomainEmails(domain, { people: true, withPattern: true });
    },
  };

  const B = {};               // new result -> old outcome -> count
  const C = {};               // new result -> old ladder cost
  let credits = 0;
  const hitsOnFailures = [];
  for (const it of sample) {
    const w = await websiteOf(it.brand);
    const live = HF.liveDeps();
    const c = await HF.classify({ brand: it.brand, website: w }, {
      peopleSearch: async (d) => { const h = await deps.peopleSearch(d); if (h && !h.cached && !h.fault) credits++; return h; },
      corporate: live.corporate, titleOk: live.titleOk,
    });
    it.result = c.result;
    const k = it.athleteId + '|' + String(it.brand).toLowerCase();
    const spent = cost.get(k);
    it.usd = spent ? Number(spent.usd) || 0 : 0;
    B[c.result] = B[c.result] || {};
    B[c.result][it.outcome] = (B[c.result][it.outcome] || 0) + 1;
    C[c.result] = (C[c.result] || 0) + it.usd;
    if (c.result === 'hit' && it.outcome !== 'pitched') hitsOnFailures.push(`${it.brand} (${it.athlete || it.athleteId}): ${c.person.name}, ${c.person.title || 'no title'}, confidence ${c.person.emailScore}`);
  }

  const total = sample.length;
  const oldPitched = sample.filter((x) => x.outcome === 'pitched').length;
  const oldCost = sample.reduce((n, x) => n + x.usd, 0);
  const n = (r, o) => (B[r] && (o ? B[r][o] : Object.values(B[r]).reduce((a, b) => a + b, 0))) || 0;

  console.log('\nWHAT HUNTER SAYS ABOUT EACH BUSINESS, AGAINST HOW THE NIGHT ENDED');
  console.log('                pitched  no-name  no-email  total   ladder cost the night paid');
  for (const r of ['hit', 'pattern', 'empty', 'corporate', 'no-domain', 'error']) {
    if (!B[r]) continue;
    console.log(`  ${r.padEnd(12)}  ${String(n(r, 'pitched')).padStart(7)}  ${String(n(r, 'no-name')).padStart(7)}  ${String(n(r, 'no-email')).padStart(8)}  ${String(n(r)).padStart(5)}   ${usd(C[r])}`);
  }

  // THE NEW ORDER, two ways: ladder still runs on 'empty' (A), or skips it (B).
  const newPitchFromHits = n('hit');                         // a named, addressed person, no AI
  const keptPattern = n('pattern', 'pitched') + n('no-domain', 'pitched') + n('error', 'pitched') + n('corporate', 'pitched');
  const keptEmpty = n('empty', 'pitched');
  const ladderA = (C.pattern || 0) + (C['no-domain'] || 0) + (C.error || 0) + (C.empty || 0) + (C.corporate || 0);
  const ladderB = ladderA - (C.empty || 0);
  console.log('\nBEFORE (what the night did, for these businesses)');
  console.log(`  ladder runs ${total}, pitches ${oldPitched}, AI cost ${usd(oldCost)}, cost per pitch ${oldPitched ? usd(oldCost / oldPitched) : '-'}`);
  console.log('\nAFTER, ASK HUNTER FIRST (estimate: a hit still has to pass the address check before it sends)');
  const pa = newPitchFromHits + keptPattern + keptEmpty;
  console.log(`  A. ladder still runs when Hunter is empty: ladder runs ${total - n('hit')}, pitches up to ${pa}, AI cost ${usd(ladderA)}, cost per pitch ${pa ? usd(ladderA / pa) : '-'}`);
  const pb = newPitchFromHits + keptPattern;
  console.log(`  B. empty businesses skipped too:            ladder runs ${total - n('hit') - n('empty')}, pitches up to ${pb}, AI cost ${usd(ladderB)}, cost per pitch ${pb ? usd(ladderB / pb) : '-'}`);
  console.log(`  Hunter people searches spent on this replay: ${credits}`);
  console.log(`  (the night's whole contact-ladder AI spend in the window: ${usd(nightTotal)}; replayed share ${pct(oldCost, nightTotal)})`);
  if (hitsOnFailures.length) {
    console.log('\nBUSINESSES THE NIGHT GAVE UP ON THAT HUNTER HAS A PERSON FOR (first 40)');
    for (const l of hitsOnFailures.slice(0, 40)) console.log('  ' + l);
  }
  settled = true;
  process.exitCode = 0;
  process.exit(0);
}
main().catch((e) => fail('main', e));
