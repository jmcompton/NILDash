'use strict';
// ── IS IT SAFE TO DEPLOY, AND DID THE DEPLOY WORK (Dec 8 2026) ──────────────
//
// Three deploys in one morning restarted re-runs that were still going, and
// two changes went out that broke a customer's night. Two questions are now
// answered by the server itself, read-only, at /api/admin/smoke:
//
//   BEFORE a deploy: is anything running that a restart would kill?
//     (a fill started from the admin button, or the nightly run)
//   AFTER a deploy: do the parts a customer touches answer?
//     the database, the tables the night and the approval screen read, a
//     pitch waiting for approval can be loaded, the email finder's account,
//     and the keys the writer and the sender need are present (never shown).
//
// It also reports the database's size, because a full disk took the site down
// on Dec 7 and nothing had been watching it.

const DB_WARN_GB = parseFloat(process.env.DB_WARN_GB) || 0;   // 0 = report only

async function check(name, fn) {
  const t0 = Date.now();
  try { const detail = await fn(); return { name, ok: true, ms: Date.now() - t0, detail: detail == null ? null : detail }; }
  catch (e) { return { name, ok: false, ms: Date.now() - t0, error: String(e && e.message || e).slice(0, 200) }; }
}

async function run(pool, { fillRuns } = {}) {
  const checks = [];
  checks.push(await check('database answers', async () => { await pool.query('SELECT 1'); }));
  checks.push(await check('accounts and athletes can be read', async () => {
    const r = (await pool.query(`SELECT (SELECT COUNT(*) FROM users)::int AS users, (SELECT COUNT(*) FROM athletes)::int AS athletes`)).rows[0];
    if (!r.users) throw new Error('no users'); return r; }));
  checks.push(await check('the approval queue can be read', async () => {
    const r = (await pool.query(`SELECT COUNT(*)::int AS waiting FROM outreach_queue WHERE state = 'queued' AND sent_at IS NULL`)).rows[0]; return r; }));
  checks.push(await check('a waiting pitch has a body and a named contact', async () => {
    const r = (await pool.query(`SELECT l.id, (l.body_html IS NOT NULL AND length(l.body_html) > 40) AS body, q.contact_name FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
                                  WHERE q.state = 'queued' AND q.sent_at IS NULL AND q.channel = 'email' ORDER BY q.created_at DESC LIMIT 1`)).rows[0];
    if (!r) return 'none waiting right now';
    if (!r.body) throw new Error('newest waiting pitch has no body'); if (!r.contact_name) throw new Error('newest waiting pitch has no named contact'); return 'ok'; }));
  checks.push(await check('last night ran', async () => {
    const r = (await pool.query(`SELECT MAX(finished_at) AS at, COUNT(*)::int AS runs FROM outreach_queue_runs WHERE run_date >= CURRENT_DATE - 1`)).rows[0];
    if (!r.runs) throw new Error('no nightly run recorded since yesterday'); return { runs: r.runs, lastFinished: r.at }; }));
  checks.push(await check('replies can be recorded', async () => { await pool.query(`SELECT replied_at, reply_text FROM outreach_logs LIMIT 1`); }));
  checks.push(await check('keys present: writer, sender, email finder', async () => {
    const missing = ['ANTHROPIC_API_KEY', 'RESEND_API_KEY', 'HUNTER_API_KEY'].filter((k) => !String(process.env[k] || '').trim());
    if (missing.length) throw new Error('missing: ' + missing.join(', ')); }));
  checks.push(await check('email finder account', async () => {
    const HP = require('./hunterPace');
    const a = await HP.readAccount();
    if (!a || !a.ok) throw new Error((a && a.error) || 'the account did not answer');
    const c = a.credits || a.searches || {};
    return { left: c.left != null ? c.left : null, used: c.used != null ? c.used : null, resets: a.resetDate || null }; }));
  const size = await check('database size', async () => {
    const r = (await pool.query(`SELECT pg_database_size(current_database()) AS b`)).rows[0];
    const gb = Number(r.b) / (1024 ** 3);
    const top = (await pool.query(`SELECT relname, pg_total_relation_size(relid) AS b FROM pg_catalog.pg_statio_user_tables ORDER BY 2 DESC LIMIT 5`)).rows
      .map((x) => x.relname + ' ' + (Number(x.b) / (1024 ** 2)).toFixed(0) + ' MB');
    if (DB_WARN_GB && gb > DB_WARN_GB) throw new Error(`database is ${gb.toFixed(2)} GB, over the ${DB_WARN_GB} GB warning line; largest: ${top.join(', ')}`);
    return { gb: Number(gb.toFixed(2)), largest: top }; });
  checks.push(size);

  // What a restart would kill.
  const running = [];
  try {
    for (const [id, r] of (fillRuns && fillRuns.entries ? fillRuns.entries() : [])) if (r && !r.done && Date.now() - (r.startedAt || 0) < 90 * 60 * 1000) running.push({ kind: 'fill', id, minutes: Math.round((Date.now() - r.startedAt) / 60000) });
  } catch (_) {}
  try {
    const n = (await pool.query(`SELECT COUNT(*)::int AS n FROM outreach_queue_runs WHERE run_date >= CURRENT_DATE - 1 AND finished_at IS NULL`).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n;
    if (n) running.push({ kind: 'nightly', accounts: n });
  } catch (_) {}
  const failed = checks.filter((c) => !c.ok);
  return { ok: failed.length === 0, safeToDeploy: running.length === 0, running, failed: failed.map((c) => c.name + ': ' + c.error), checks,
    commit: String(process.env.RAILWAY_GIT_COMMIT_SHA || '').slice(0, 7) || null, at: new Date().toISOString() };
}

module.exports = { run, check };
