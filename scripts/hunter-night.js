'use strict';
// ── WHERE DID THE NIGHT'S HUNTER CREDITS GO? (Dec 18 2026) ──────────────────
// Read-only. For one window (default: the last nightly run, 6pm-9am Central):
//   searches Hunter billed (domain searches that returned emails, finder hits),
//   searches it did not (nothing found), verifications by result, and how many
//   email cards the night placed, so credits per card is a count, not a guess.
//   /api/admin/scripts/hunter-night?text=1[&hours=N]
const path = require('path');
const ROOT = path.join(__dirname, '..') + path.sep;
const store = require(ROOT + 'server/store.js');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 8000;
const argH = process.argv.indexOf('--hours');
const HOURS = argH > 0 ? Math.max(1, Math.min(72, parseInt(process.argv[argH + 1], 10) || 15)) : 15;

async function main() {
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const P = store.pool;
  const L = [];
  const q = async (sql, p) => { try { return (await P.query(sql, p || [])).rows; } catch (e) { L.push('  (read failed: ' + e.message + ')'); return []; } };
  const W = `NOW() - INTERVAL '${HOURS} hours'`;
  L.push(`HUNTER, LAST ${HOURS} HOURS`);
  L.push('SEARCHES (rows written by the lookup; NONE = nothing found, not billed)');
  for (const r of await q(`SELECT lane, outcome, COUNT(*)::int n FROM brand_evidence_cache WHERE lane IN ('hunter','hunterfinder') AND refreshed_at > ${W} GROUP BY 1,2 ORDER BY 1,3 DESC`))
    L.push(`  ${r.lane.padEnd(13)} ${String(r.outcome).padEnd(10)} ${r.n}`);
  L.push('VERIFICATIONS PAID FOR (credit log), by source');
  for (const r of await q(`SELECT COALESCE(source,'?') s, COUNT(*)::int n FROM email_verify_credit_log WHERE checked_at > ${W} GROUP BY 1 ORDER BY 2 DESC`))
    L.push(`  ${r.s.padEnd(20)} ${r.n}`);
  L.push('VERIFICATIONS, by verdict');
  for (const r of await q(`SELECT v.result, COALESCE(v.status,'') st, COUNT(*)::int n FROM email_verify_credit_log c JOIN email_verification v ON v.email = lower(c.email)
      WHERE c.checked_at > ${W} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 12`))
    L.push(`  ${String(r.result).padEnd(8)} ${String(r.st).padEnd(12)} ${r.n}`);
  L.push('VERIFICATIONS PER BUSINESS (how many paid checks one business took)');
  for (const r of await q(`SELECT k, COUNT(*)::int businesses FROM (SELECT business, LEAST(COUNT(*),6) k FROM email_verify_credit_log WHERE checked_at > ${W} GROUP BY business) x GROUP BY k ORDER BY k`))
    L.push(`  ${r.k === 6 ? '6+' : r.k} check(s): ${r.businesses} business(es)`);
  L.push('CARDS PLACED');
  for (const r of await q(`SELECT channel, COUNT(*)::int n FROM outreach_queue WHERE created_at > ${W} GROUP BY 1 ORDER BY 2 DESC`))
    L.push(`  ${String(r.channel).padEnd(10)} ${r.n}`);
  L.push('TONIGHT\'S ALLOWANCE (hunter_nights)');
  for (const r of await q(`SELECT run_date::text d, plan->'pools'->0->>'allowance' allowance, spent::text spent, cache_only, cache_at FROM hunter_nights ORDER BY run_date DESC LIMIT 3`))
    L.push(`  ${r.d}  allowance ${r.allowance}  counted ${r.spent}  cache mode ${r.cache_only ? 'from ' + (r.cache_at ? new Date(r.cache_at).toISOString().slice(11, 16) + ' UTC' : '?') : 'no'}`);
  console.log(L.join('\n'));
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
