'use strict';
// ── THE MORNING REVIEW, AS A DRY RUN (Dec 18 2026) ──────────────────────────
// Read-only. What services/nightReview would decide for one night's run:
// every athlete under five, the cause, and the fix. Changes nothing, writes
// nothing. Also lists the review's kept verdicts for the last 7 nights.
//   /api/admin/scripts/night-review?text=1[&date=YYYY-MM-DD]
const path = require('path');
const ROOT = path.join(__dirname, '..') + path.sep;
const store = require(ROOT + 'server/store.js');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 8000;
const argD = process.argv.indexOf('--date');
const DATE = argD > 0 && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[argD + 1] || '') ? process.argv[argD + 1] : null;

async function main() {
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const P = store.pool;
  const NR = require(ROOT + 'server/services/nightReview.js');
  const S5 = require(ROOT + 'server/services/shortOfFive.js');
  const OQ = require(ROOT + 'server/jobs/outreachQueue.js');
  const runDate = DATE || OQ.today();
  const rep = await S5.collect(P, { runDate });
  const r = await NR.review(P, { runDate: rep.runDate || runDate, short: rep.short, apply: false, record: false });
  const L = [`DRY RUN for ${r.runDate} (nothing changed)`];
  L.push(...(r.lines.length ? r.lines : ['  nobody under 5']));
  for (const x of r.rows) L.push(`  ${x.cause.padEnd(12)} ${x.athlete} (${x.agent}) ${x.held} of 5${x.detail ? ' : ' + String(x.detail).slice(0, 120) : ''}`);
  L.push('', 'KEPT VERDICTS, LAST 7 NIGHTS');
  const k = (await P.query(`SELECT run_date::text d, cause, COUNT(*)::int n, COUNT(*) FILTER (WHERE applied)::int fixed
      FROM night_review WHERE run_date > CURRENT_DATE - 7 GROUP BY 1, 2 ORDER BY 1 DESC, 3 DESC`).catch(() => ({ rows: [] }))).rows;
  for (const x of k) L.push(`  ${x.d}  ${x.cause.padEnd(12)} ${x.n} (fixed ${x.fixed})`);
  if (!k.length) L.push('  none yet');
  console.log(L.join('\n'));
  process.exit(0);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
