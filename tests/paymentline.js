'use strict';
// Runs against the local test Postgres. No network.
//
//   node tests/run.js            every suite, against the committed baseline
//   node tests/paymentline.js    just this one
//
// ── THE PAYMENT FAILURE LINE SAYS WHAT FAILED ──────────────────────────────
// 2026-11-25 morning alert: "387x deepseek: MODEL: served model deepseek-flash
// (asked for deepseek-v4-flash)" under PAYMENT FAILURE, while the real cause,
// "HTTP 402: Insufficient Balance", was hidden. An unclassified fault has
// kind NULL, (kind = 'billing') is NULL for it, and Postgres sorts NULL first
// under DESC, so the newest unclassified note won.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const { Pool } = require('pg');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 400) : '')); } };

async function main() {
  const MA = require(REPO + 'server/services/morningAlert.js');
  const pool = new Pool({
    host: process.env.PGHOST || '/tmp', port: parseInt(process.env.PGPORT || '55432', 10),
    user: process.env.PGUSER || 'postgres', database: process.env.PGDATABASE || 'postgres', max: 1,
  });
  const c = await pool.connect();
  try {
    // A temp table shadows any real service_faults for this connection only.
    await c.query(`CREATE TEMP TABLE service_faults (id SERIAL PRIMARY KEY, service TEXT NOT NULL, reason TEXT,
      context TEXT, suppressed INT DEFAULT 0, at TIMESTAMPTZ NOT NULL DEFAULT NOW(), kind TEXT)`);
    await c.query(`INSERT INTO service_faults (service, reason, kind, suppressed, at) VALUES
      ('deepseek', 'HTTP 402: DeepSeek HTTP 402: Insufficient Balance', 'billing', 2, NOW() - INTERVAL '9 hours'),
      ('deepseek', 'MODEL: served model deepseek-flash (asked for deepseek-v4-flash)', NULL, 380, NOW() - INTERVAL '1 hour'),
      ('hunter', 'HTTP_ERR: email finder: not a valid domain', NULL, 0, NOW() - INTERVAL '2 hours'),
      ('serper', 'HTTP 401: key refused', 'auth', 0, NOW() - INTERVAL '3 hours')`);
    const rows = (await c.query(MA.FAULTS_24H_SQL)).rows;
    const ds = rows.find((r) => r.service === 'deepseek');
    ok('the billing service comes first', rows[0].service === 'deepseek', rows.map((r) => r.service));
    ok('  a classified fault outranks an unclassified one', rows[1].service === 'serper', rows.map((r) => r.service));
    ok('the reason is the 402, not the newer model note', /Insufficient Balance/.test(ds.reason), ds.reason);
    ok('billing_n counts only billing rows', ds.billing_n === 3, ds.billing_n);
    ok('  n still counts every fault for the service', ds.n === 384, ds.n);
    ok('billing is a real false, never NULL', rows.find((r) => r.service === 'hunter').billing === false);

    const paymentFailures = rows.filter((r) => r.billing);
    const r = {
      runDate: '2026-11-25', problemCount: 1, paymentFailures, faults24h: rows, problems: [], builds: { failed: 0 },
    };
    let text = '', err = null;
    try { const out = MA.render(r); text = typeof out === 'string' ? out : (out.text || ''); } catch (e) { err = e; }
    ok('render() runs on the payment-only report', !err, err && err.message);
    const line = text.split('\n').find((l) => /x\s+deepseek:/.test(l)) || '';
    ok('the PAYMENT FAILURE line reads 3x and the 402', /^\s+3x\s+deepseek: HTTP 402/.test(line), line);

    // 2026-12-15: DeepSeek was topped up, its check passed, and the alert still
    // said "every call to these fails until billing is fixed".
    await c.query(`CREATE TEMP TABLE service_checks (id SERIAL PRIMARY KEY, run_id TEXT, service TEXT NOT NULL, ok BOOLEAN NOT NULL,
      ms INT, error TEXT, detail JSONB, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    const paid = async () => (await c.query(MA.PAID_SINCE_SQL)).rows.map((x) => x.service);
    const check = (svc, good, h) => c.query(`INSERT INTO service_checks (service, ok, checked_at) VALUES ($1,$2,NOW() - $3 * INTERVAL '1 hour')`, [svc, good, h]);
    ok('no check since the 402: not paid', (await paid()).length === 0);
    await check('deepseek', true, 12);
    ok('a pass BEFORE the 402 does not clear it', (await paid()).length === 0);
    await check('deepseek', true, 5);
    ok('a pass AFTER the last 402 clears it', (await paid()).join() === 'deepseek');
    await c.query(`INSERT INTO service_faults (service, reason, kind, at) VALUES ('serper', 'HTTP 402', 'billing', NOW() - INTERVAL '6 hours')`);
    await check('web-search', true, 2);
    ok('a web-search pass never clears serper', !(await paid()).includes('serper'), await paid());
    await check('deepseek', false, 1);
    ok('a newer failed check keeps it loud', !(await paid()).includes('deepseek'));
    const t2 = MA.render({ ...r, paymentFailures: [], paymentRecovered: [ds] });
    ok('a paid one: no PAYMENT FAILURE in the subject, PAID SINCE in the body',
      !/PAYMENT FAILURE/.test(t2.subject) && !/\*\*\* PAYMENT FAILURE/.test(t2.text) && /PAID SINCE: deepseek .*3 failed call/.test(t2.text), t2.subject);

    const SP = require(REPO + 'server/services/statusPage.js');
    const st = async () => ((await SP.collect(c)).payment || []).map((x) => x.service);
    const loud = await st();
    ok('status page: the failed check keeps the banner', loud.includes('deepseek'), loud);
    await check('deepseek', true, 0);
    const quiet = await st();
    ok('status page: a pass since the 402 drops the banner', !quiet.includes('deepseek') && quiet.includes('serper'), quiet);
  } finally {
    c.release();
    await pool.end();
  }
  console.log(OUT.join('\n'));
  console.log(`${OUT.filter((l) => l.startsWith('PASS')).length}/${OUT.length} passed`);
  process.exit(F ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
