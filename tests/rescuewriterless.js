'use strict';
// node tests/rescuewriterless.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp'; process.env.PGPORT = process.env.PGPORT || '55432'; process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('rescuewtest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const RW = require(REPO + 'server/services/rescueWriterless');
  for (const c of ['skip_source TEXT', 'skip_reason TEXT', 'business_category TEXT', 'lane TEXT', 'outreach_log_id TEXT']) await P.query('ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  for (const c of ['approved_at TIMESTAMPTZ', 'cadence_stopped_at TIMESTAMPTZ', 'cadence_stop_reason TEXT', 'angle TEXT']) await P.query('ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS ' + c).catch(() => {});
  const W = "it was written without the pitch writer, so it needs your eyes";
  const mk = async (id, slot, state, reason, logStatus = 'draft') => {
    await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,cadence_stopped_at)
      VALUES ($1,'z','a1','B'||$1,'NIL opportunity','<p>template</p>',$2,$1||'@x.test',1,NOW())`, ['L' + id, logStatus]);
    await P.query(`INSERT INTO outreach_queue (agent_id,athlete_id,slot,brand_key,brand_name,contact_name,channel,state,skip_reason,skip_source,outreach_log_id)
      VALUES ('z','a1',$1,'b'||$2,'B'||$2,'Jo Lee','email',$3,$4,'auto-send','L'||$2)`, [slot, id, state, reason]);
  };
  await mk('1', 1, 'skipped', W);
  await mk('2', 2, 'skipped', W);
  await mk('3', 3, 'skipped', 'it is not Jo\'s address');
  await mk('4', 4, 'skipped', W);
  await P.query(`INSERT INTO outreach_queue (agent_id,athlete_id,slot,brand_key,brand_name,channel,state) VALUES ('z','a1',4,'other','Other','email','queued')`);
  // A hand-approve account's draft: queued, the backup template, no angle.
  await P.query(`ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS source TEXT`).catch(() => {});
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,source)
    VALUES ('L5','z','a1','B5','NIL opportunity','<p>Hi Gene, I work with Cam on the NIL side and had an idea. Worth a quick conversation?</p>','draft','g@x.test',1,'nightly-queue')`);
  await P.query(`INSERT INTO outreach_queue (agent_id,athlete_id,slot,brand_key,brand_name,contact_name,channel,state,outreach_log_id)
    VALUES ('z','a1',5,'b5','B5','Gene Smith','email','queued','L5')`);
  // A queued draft the writer did write: left alone.
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,source,angle)
    VALUES ('L6','z','a1','B6','s','<p>written</p>','draft','h@x.test',1,'nightly-queue','local-pride')`);
  await P.query(`INSERT INTO outreach_queue (agent_id,athlete_id,slot,brand_key,brand_name,contact_name,channel,state,outreach_log_id)
    VALUES ('z','a2',1,'b6','B6','Hal Smith','email','queued','L6')`);
  const deps = {
    athlete: async () => ({ name: 'Cam Kid', profile: { name: 'Cam Kid' }, data: {}, agent_name: 'Zane Hampton', agent_email: 'z@x.test' }),
    writePitch: async (ctx) => ({ message: `Hi ${ctx.business.greetFirstName},\n\nReal pitch for ${ctx.athlete.name}.`, angle: 'local-pride' }),
  };
  const dry = await RW.run(P, {}, deps);
  ok('dry run counts 4 writer-less cards (3 skipped, 1 queued on a hand-approve account), changes nothing', dry.cards === 4 && (await P.query(`SELECT COUNT(*)::int n FROM outreach_queue WHERE state='queued'`)).rows[0].n === 3, dry);
  const r = await RW.run(P, { apply: true }, deps);
  ok('three cards written again (two put back on the queue, one already there)', r.restored === 3, r);
  const l5 = (await P.query(`SELECT body_html, angle FROM outreach_logs WHERE id='L5'`)).rows[0];
  ok('the hand-approve draft now has the writer\'s pitch', /Real pitch/.test(l5.body_html) && l5.angle === 'local-pride', l5);
  const l6 = (await P.query(`SELECT body_html FROM outreach_logs WHERE id='L6'`)).rows[0];
  ok('a draft the writer already wrote is not touched', l6.body_html === '<p>written</p>', l6);
  ok('the one whose slot was filled is left', r.kept.some((k) => /slot was filled/.test(k.why)), r.kept);
  const l1 = (await P.query(`SELECT body_html, angle, cadence_stopped_at FROM outreach_logs WHERE id='L1'`)).rows[0];
  ok('the draft has the writer\'s pitch and angle, and is no longer stopped', /Real pitch/.test(l1.body_html) && l1.angle === 'local-pride' && !l1.cadence_stopped_at, l1);
  const q3 = (await P.query(`SELECT state FROM outreach_queue WHERE outreach_log_id='L3'`)).rows[0];
  ok('a card skipped for another reason is not touched', q3.state === 'skipped');
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
