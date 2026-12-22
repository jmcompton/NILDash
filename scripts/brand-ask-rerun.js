#!/usr/bin/env node
'use strict';
// ── PITCH A BRAND: RUN THE ASKS THAT FAILED ON OUR SIDE AGAIN ───────────────
//   /api/admin/scripts/brand-ask-rerun?text=1            list only, changes nothing
//   /api/admin/scripts/brand-ask-rerun?apply=1&text=1    run them again
// Dec 21 2026: 19 of 24 asks in December ended with no pitch, most on a
// catch-all brand domain (fixed in services/emailFinder) or our AI ceiling
// (fixed Dec 20). Each brand the agent asked for, for each athlete, is run
// again once (Zane asked for Rockin' Protein four times: one run). Skipped:
// a brand the agent has since pitched, or one already waiting for approval
// (brandRequest.precheck says so), and asks that ended for a reason a rerun
// cannot change (a category NILDash does not pitch, a brand they already
// work with, no athlete picked). A new pitch waits as a draft for the agent's
// approval; nothing is sent, and no email goes to the agent (JohnMark tells
// them himself).
const store = require('../server/store');
const INIT_WAIT_MS = parseInt(process.env.INIT_WAIT_MS, 10) || 3000;
const APPLY = process.argv.includes('--apply');
// --agent <name part>: only this agent's asks (e.g. --agent Seldon).
const AGENT = (() => { const i = process.argv.indexOf('--agent'); return i > 0 ? String(process.argv[i + 1] || '').toLowerCase() : ''; })();
const RETRYABLE = /catch-all|ceiling|could not be verified|no verified address|failed on our side|on our side|budget|allowance|no partnerships or marketing contact|no named contact|no marketing or partnerships contact|sells to other businesses|not a fit for an athlete|not a sponsor/i;
(async () => {
  await new Promise((r) => setTimeout(r, INIT_WAIT_MS));
  const pool = store.pool;
  const BR = require('../server/services/brandRequest');
  await BR.ensureTable(pool);
  const rows = (await pool.query(
    `SELECT b.*, u.name AS agent FROM agent_brand_asks b LEFT JOIN users u ON u.id = b.agent_id
      WHERE b.created_at > NOW() - INTERVAL '30 days' AND b.status IN ('not_possible', 'failed') AND b.athlete_id IS NOT NULL
        AND COALESCE(b.asked_by, '') <> 'rerun'
      ORDER BY b.created_at DESC`)).rows;
  const seen = new Set(); const todo = []; const skip = [];
  for (const r of rows) {
    const why = [r.message, r.detail && r.detail.note, ...((r.detail && Array.isArray(r.detail.tried)) ? r.detail.tried.map((t) => t && t.reason) : [])].filter(Boolean).join(' | ');
    const key = `${r.agent_id}|${String(r.brand).toLowerCase()}|${r.athlete_id}`;
    if (seen.has(key)) continue;
    if (AGENT && !String(r.agent || '').toLowerCase().includes(AGENT)) continue;
    seen.add(key);
    if (r.status !== 'failed' && !RETRYABLE.test(why)) { skip.push(`${r.agent || '?'}  "${r.brand}" for ${r.athlete_name}: not a reason a rerun changes (${String(why).slice(0, 90)})`); continue; }
    todo.push(r);
  }
  console.log(`${APPLY ? 'RUNNING' : 'WOULD RUN'} ${todo.length} ask(s) again; ${skip.length} left as they are.`);
  for (const s of skip) console.log('  left: ' + s);
  let ready = 0, none = 0;
  for (const r of todo) {
    if (!APPLY) { console.log(`  would run: ${r.agent || '?'}  "${r.brand}" for ${r.athlete_name}`); continue; }
    const out = await BR.start(pool, r.agent_id, { brand: r.brand, athleteIds: [r.athlete_id] }, { sync: true, rerun: true, noEmail: true })
      .catch((e) => ({ ok: false, error: e.message }));
    if (!out.ok) { console.log(`  not started: ${r.agent || '?'}  "${r.brand}" for ${r.athlete_name}: ${out.error}`); continue; }
    const v = await BR.get(pool, r.agent_id, out.id);
    if (v && v.status === 'ready') ready++; else none++;
    console.log(`  ${v ? v.status : '?'}: ${r.agent || '?'}  "${v ? v.brand : r.brand}" for ${r.athlete_name}: ${String((v && v.message) || '').slice(0, 200)}`);
  }
  if (APPLY) console.log(`\nDone: ${ready} pitch(es) now waiting for approval, ${none} still without one.`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
