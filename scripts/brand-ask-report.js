#!/usr/bin/env node
'use strict';
// ── PITCH A BRAND: WHAT HAPPENED TO EACH ASK (read only) ────────────────────
//   /api/admin/scripts/brand-ask-report?text=1[&days=30]
// Every "Pitch a brand" ask in the window: who asked, the brand, how it ended,
// how long it took, and the message the agent saw. Then the totals: how many
// ended with a pitch, how many did not and why, and the time to an answer.
// Changes nothing.
const store = require('../server/store');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 3000;
const days = Math.max(1, Math.min(120, parseInt(process.argv[2], 10) || 30));
(async () => {
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const pool = store.pool;
  await require('../server/services/brandRequest').ensureTable(pool);
  const rows = (await pool.query(
    `SELECT b.id, b.brand, b.status, b.message, b.athlete_name, b.created_at, b.done_at, b.detail,
            u.name AS agent, EXTRACT(EPOCH FROM (COALESCE(b.done_at, NOW()) - b.created_at))::int AS secs
       FROM agent_brand_asks b LEFT JOIN users u ON u.id = b.agent_id
      WHERE b.created_at > NOW() - ($1 || ' days')::interval
      ORDER BY b.created_at DESC`, [String(days)])).rows;
  const by = {};
  for (const r of rows) by[r.status] = (by[r.status] || 0) + 1;
  const done = rows.filter((r) => r.done_at).map((r) => r.secs).sort((a, b) => a - b);
  const med = done.length ? done[Math.floor(done.length / 2)] : null;
  const stuck = rows.filter((r) => !r.done_at && r.secs > 600);
  console.log(`Pitch a brand, last ${days} days: ${rows.length} asks`);
  console.log('By outcome: ' + Object.entries(by).map(([k, v]) => `${k} ${v}`).join(', '));
  console.log(`Time to an answer: median ${med == null ? '-' : med + 's'}, slowest ${done.length ? done[done.length - 1] + 's' : '-'}; still "working" after 10 minutes: ${stuck.length}`);
  const byAgent = {};
  for (const r of rows) { const k = r.agent || '?'; byAgent[k] = byAgent[k] || { n: 0, ready: 0 }; byAgent[k].n++; if (r.status === 'ready') byAgent[k].ready++; }
  console.log('By agent: ' + Object.entries(byAgent).map(([k, v]) => `${k} ${v.ready}/${v.n} pitched`).join('; '));
  console.log('');
  for (const r of rows) {
    const d = r.detail && typeof r.detail === 'object' ? r.detail : {};
    const tried = Array.isArray(d.tried) ? d.tried.map((t) => (t && (t.reason || t.why)) || '').filter(Boolean).slice(0, 2).join(' | ') : '';
    console.log(`${new Date(r.created_at).toISOString().slice(0, 16)}  ${r.agent || '?'}  "${r.brand}"${r.athlete_name ? ' for ' + r.athlete_name : ''}  -> ${r.status} in ${r.secs}s`);
    console.log(`    seen: ${String(r.message || '(none)').replace(/\s+/g, ' ').slice(0, 220)}`);
    if (tried || d.note || d.reason) console.log(`    why: ${String(tried || d.note || d.reason).replace(/\s+/g, ' ').slice(0, 220)}`);
  }
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
