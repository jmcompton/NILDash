'use strict';
// ── FOLLOW-UP ROOM: parked approved rows do not eat today's room (Dec 16 2026) ──
//   node tests/followuproom.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('followuproomtest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const AS = require(REPO + 'server/services/autoSend');
  const SG = require(REPO + 'server/services/sendGuard');
  for (const c of ['daily_email_cap INT', 'team_owner_id TEXT', 'report_tz TEXT']) await P.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  for (const c of ['send_hold_reason TEXT', 'scheduled_send_at TIMESTAMPTZ', 'approved_at TIMESTAMPTZ', 'cadence_stopped_at TIMESTAMPTZ']) await P.query('ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  await P.query(`INSERT INTO users (id,name,email,password,role,daily_email_cap) VALUES ('z','Zane','z@x.test','x','agent',60)`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('a1','z','{"name":"Cooper"}')`);
  // 41 sent today.
  for (let i = 0; i < 41; i++) await SG.reserve(P, 'z');
  const st = await SG.status(P, 'z');
  ok('41 of 60 used, 19 left', st.remaining === 19, st);
  // 9 approved and going out today, 7 approved but parked by a hold.
  for (let i = 0; i < 9; i++) await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,approved_at,scheduled_send_at)
    VALUES ($1,'z','a1','B'||$1,'s'||$1,'<p>x</p>','approved','p'||$1||'@x.test',2,NOW(),NOW() + INTERVAL '1 hour')`, ['go' + i]);
  for (let i = 0; i < 7; i++) await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,approved_at,send_hold_reason,scheduled_send_at)
    VALUES ($1,'z','a1','H'||$1,'s'||$1,'<p>x</p>','approved','h'||$1||'@x.test',1,NOW() - INTERVAL '3 days','hold: outreach is on hold for this athlete',NOW() + INTERVAL '5 days')`, ['held' + i]);
  // 3 pulled back: approved, never scheduled or stopped.
  for (let i = 0; i < 3; i++) await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,approved_at,scheduled_send_at,cadence_stopped_at)
    VALUES ($1,'z','a1','PB'||$1,'s'||$1,'<p>x</p>','approved','pb'||$1||'@x.test',1,NOW() - INTERVAL '2 days',NULL,CASE WHEN $2 THEN NOW() ELSE NULL END)`, ['pb' + i, i === 0]);
  const due = Array.from({ length: 30 }, (_, i) => ({ id: 'fu' + i, athlete_name: 'Cooper', brand_name: 'F' + i, touch_no: 2 }));
  let asked = null;
  const Closer = { approveBatch: async (pool, agentId, { ids }) => { asked = ids; return { approved: ids.length, when: ids.map((id) => ({ id })) }; } };
  const out = await AS.followUpPass(P, 'z', Closer, Date.now(), { dueFollowUps: async () => due, followUpStop: async () => null });
  ok('follow-ups get the 10 the day really has left (19 left, 9 already going)', out.approved === 10 && asked && asked.length === 10, { approved: out.approved, n: asked && asked.length });
  ok('the parked, stopped and pulled-back rows did not take the room', out.left === 20, out.left);
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
