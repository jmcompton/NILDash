'use strict';
// ── THE DAY'S ROOM, MAILBOX BY MAILBOX (Dec 16 2026) ──
//   node tests/teamroom.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('teamroomtest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const SG = require(REPO + 'server/services/sendGuard');
  const TR = require(REPO + 'server/services/teamRoom');
  const AS = require(REPO + 'server/services/autoSend');
  const TS = require(REPO + 'server/services/teamSender');
  await TS.ensureColumns(P);
  for (const c of ['daily_email_cap INT', 'team_owner_id TEXT', 'report_tz TEXT', 'team_removed_at TIMESTAMPTZ']) await P.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  for (const c of ['send_hold_reason TEXT', 'scheduled_send_at TIMESTAMPTZ', 'approved_at TIMESTAMPTZ', 'cadence_stopped_at TIMESTAMPTZ', 'send_spread BOOLEAN NOT NULL DEFAULT FALSE']) await P.query('ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  await P.query(`INSERT INTO users (id,name,email,password,role,daily_email_cap) VALUES ('own','Zane Hampton','z@kmm.test','x','agent',60)`);
  await P.query(`INSERT INTO users (id,name,email,password,role,team_owner_id) VALUES
    ('m1','Ann Old','ann@kmm.test','x','team_member','own'), ('m2','Bo New','bo@kmm.test','x','team_member','own'), ('m3','Cy None','cy@kmm.test','x','team_member','own')`);
  await P.query(`INSERT INTO email_accounts (id,user_id,provider,email_address,status,member_id,created_at) VALUES
    ('e0','own','imap','z@kmm.test','active',NULL,NOW() - INTERVAL '90 days'),
    ('e1','own','gmail','ann@kmm.test','active','m1',NOW() - INTERVAL '30 days'),
    ('e2','own','gmail','bo@kmm.test','active','m2',NOW() - INTERVAL '2 days')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data, point_member_id) VALUES
    ('a1','own','{"name":"Owner Kid"}',NULL), ('a2','own','{"name":"Ann Kid"}','m1'), ('a3','own','{"name":"Bo Kid"}','m2'), ('a4','own','{"name":"Cy Kid"}','m3')`);

  ok('warm-up: 20 a day the first week', SG.warmCap(new Date(Date.now() - 2 * 86400000)) === 20);
  ok('warm-up: 35 the second week', SG.warmCap(new Date(Date.now() - 10 * 86400000)) === 35);
  ok('warm-up: full limit after two weeks', SG.warmCap(new Date(Date.now() - 30 * 86400000)) === Infinity);
  const s1 = await SG.status(P, 'm1'), s2 = await SG.status(P, 'm2');
  ok('a teammate connected a month ago takes the owner\'s 60', s1.cap === 60, s1);
  ok('a teammate connected two days ago starts at 20', s2.cap === 20, s2);

  const R = await TR.room(P, 'own');
  const total = await R.total();
  ok('the account\'s room is every mailbox\'s: 60 + 60 + 20', total === 140, total);
  ok('a teammate athlete sends from the teammate', (await R.keyOf('a2')) === 'm1' && (await R.keyOf('a3')) === 'm2');
  ok('a teammate with no mailbox: the owner sends', (await R.keyOf('a4')) === 'own' && (await R.keyOf('a1')) === 'own');

  // Follow-ups: 40 due for each athlete.
  const due = [];
  for (const a of ['a1', 'a2', 'a3', 'a4']) for (let i = 0; i < 40; i++) due.push({ id: `${a}-${i}`, athlete_id: a, athlete_name: a, brand_name: 'B' + i, touch_no: 2 });
  let asked = [];
  const Closer = { approveBatch: async (pool, agentId, { ids }) => { asked = ids; return { approved: ids.length, when: ids.map((id) => ({ id })) }; } };
  const out = await AS.followUpPass(P, 'own', Closer, Date.now(), { dueFollowUps: async () => due, followUpStop: async () => null, pendingToday: async () => ['a2', 'a2'] });
  const by = (p) => asked.filter((id) => id.startsWith(p)).length;
  ok('the owner\'s mailbox: 60, shared by the owner\'s own and the unconnected teammate\'s athletes', by('a1-') + by('a4-') === 60, { a1: by('a1-'), a4: by('a4-') });
  ok('Ann\'s mailbox: all 40 of hers fit (60, less 2 already approved)', by('a2-') === 40, by('a2-'));
  ok('Bo\'s new mailbox: 20', by('a3-') === 20, by('a3-'));
  ok('nothing past any mailbox\'s limit: 120 approved of 160', out.approved === 120, out.approved);

  // One spread per mailbox.
  const ids = ['x1', 'x2', 'x3', 'y1', 'y2'];
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,approved_at)
    SELECT id, 'own', CASE WHEN id LIKE 'x%' THEN 'a1' ELSE 'a2' END, 'B'||id, 's'||id, '<p>x</p>', 'approved', id||'@x.test', 1, NOW() FROM unnest($1::text[]) id`, [ids]);
  const now = Date.now();
  await AS.staggerByMailbox(P, 'own', ids, now);
  const t = new Map((await P.query(`SELECT id, scheduled_send_at FROM outreach_logs WHERE id = ANY($1::text[])`, [ids])).rows.map((r) => [r.id, new Date(r.scheduled_send_at).getTime()]));
  ok('each mailbox starts its own spread now', t.get('x1') === now && t.get('y1') === now, [t.get('x1') - now, t.get('y1') - now]);
  ok('inside one mailbox they are minutes apart', t.get('x2') - t.get('x1') >= 2 * 60000 && t.get('y2') - t.get('y1') >= 2 * 60000);

  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
