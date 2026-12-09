'use strict';
// ── THE AGENT'S WEEK ON ONE PAGE ─────────────────────────────────────────────
//   node tests/weeklyreport.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('weeklyreporttest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const store = require(REPO + 'server/store'); const P = store.pool;
  const WR = require(REPO + 'server/services/weeklyReport');
  await require(REPO + 'server/services/sendRules').ensureTable(P).catch(() => {});
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('ag','Zane Hampton','z@x.com','x','agent'), ('other','O','o@x.com','x','agent')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('a1','ag',$1), ('a2','ag',$2), ('b1','other',$3)`, [JSON.stringify({ name: 'Elijah Thomas' }), JSON.stringify({ name: 'Cooper McDonald' }), JSON.stringify({ name: 'Not Mine' })]);
  const log = (id, agent, ath, brand, touch, sentAgo, repliedAgo, kind) => P.query(
    `INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no,sent_at,replied_at,last_inbound_kind,contact_name)
     VALUES ($1,$2,$3,$4,lower($4),'s','<p>x</p>','sent','p@x.com',$5, CASE WHEN $6::int IS NULL THEN NULL ELSE NOW() - ($6 || ' days')::interval END,
             CASE WHEN $7::int IS NULL THEN NULL ELSE NOW() - ($7 || ' days')::interval END, $8, 'Pat Lee')`, [id, agent, ath, brand, touch, sentAgo, repliedAgo, kind]);
  await log('l1', 'ag', 'a1', 'Cheba Hut', 1, 3, 1, null);
  await log('l2', 'ag', 'a1', 'Joe\'s BBQ', 1, 2, null, null);
  await log('l3', 'ag', 'a1', 'Joe\'s BBQ', 2, 1, null, null);
  await log('l4', 'ag', 'a2', 'Danner Boots', 1, 2, 1, 'bounce');
  await log('l5', 'ag', 'a2', 'Old One', 1, 20, null, null);
  await log('l6', 'ag', 'a2', 'Draft Only', 1, null, null, null);
  await log('l7', 'other', 'b1', 'Not Mine Co', 1, 1, 1, null);
  for (const id of ['l1', 'l2', 'l3', 'l4']) await P.query(`INSERT INTO email_sends (email, subject, system, agent_id, ref_id) VALUES ('p@x.com','s','closer','ag',$1)`, [id]);
  const r = await WR.gather(P, 'ag');
  ok('no such account is nothing', (await WR.gather(P, 'nope')) === null);
  ok('first emails and follow-ups are counted apart', r.totals.pitched === 3 && r.totals.followUps === 1, r.totals);
  ok('only this week, only what was sent, only this account', r.totals.emails === 4 && !JSON.stringify(r).includes('Old One') && !JSON.stringify(r).includes('Draft Only') && !JSON.stringify(r).includes('Not Mine'), r.totals);
  ok('a bounce is not a reply', r.totals.replies === 1 && r.replies[0].brand === 'Cheba Hut' && r.replies[0].athlete === 'Elijah Thomas', r.replies);
  const e = r.athletes.find((a) => a.name === 'Elijah Thomas'), c = r.athletes.find((a) => a.name === 'Cooper McDonald');
  ok('per athlete', e.pitched === 2 && e.followUps === 1 && e.replies === 1 && c.pitched === 1 && c.replies === 0, [e, c]);
  ok('the two counts agree', r.check.fromLogs === 4 && r.check.fromSendRecords === 4 && r.check.agree === true, r.check);
  await P.query(`DELETE FROM email_sends WHERE ref_id = 'l4'`);
  const r2 = await WR.gather(P, 'ag');
  ok('and a mismatch is said, not hidden', r2.check.agree === false && /THESE DO NOT MATCH/.test(WR.html(r2, { admin: true })), r2.check);
  const h = WR.html(r, { admin: false });
  ok('the page names who wrote back and shows no count check to the agent', /Cheba Hut<\/b> wrote back about Elijah Thomas/.test(h) && !/Count check/.test(h) && /Zane, here is your week/.test(h));
  ok('one line for the subject', WR.headline(r) === '3 businesses pitched, 1 follow-up, 1 reply', WR.headline(r));
  ok('the admin can open it', /app\.get\('\/admin\/weekly\/:agentId'/.test(require('fs').readFileSync(REPO + 'server/index.js', 'utf8')));
  // One reply per conversation, and a no is said as a no (Dec 9 2026).
  {
    const root = (await P.query(`SELECT id, athlete_id FROM outreach_logs WHERE agent_id = 'ag' AND replied_at IS NOT NULL AND COALESCE(touch_no,1) = 1 AND COALESCE(last_inbound_kind,'') <> 'bounce' LIMIT 1`)).rows[0];
    await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no,sent_at,replied_at,parent_id) SELECT 'wr-fu', agent_id, athlete_id, brand_name, brand_key, 'Re: '||subject, body_html, 'replied', sent_to_email, 2, NOW(), NOW(), id FROM outreach_logs WHERE id = $1`, [root.id]);
    await P.query(`UPDATE outreach_logs SET reply_intent = 'not_interested' WHERE id = $1`, [root.id]);
    const r2 = await WR.gather(P, 'ag');
    ok('a reply stamped on the first email and its follow-up counts once', r2.totals.replies === r.totals.replies, [r.totals.replies, r2.totals.replies]);
    ok('  and a no is shown as a no', /said no thanks about/.test(WR.html(r2, {})), r2.replies);
  }
  console.log(`\n${N - F} of ${N} passed`);
  await P.end().catch(() => {}); process.exit(F ? 1 : 0);
})();
