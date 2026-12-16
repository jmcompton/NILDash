'use strict';
// ── ONE INBOX, ONE AGENCY AT A TIME (Dec 16 2026) ──
//   node tests/otheragency.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('otheragencytest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const J = require(REPO + 'server/jobs/outreachQueue');
  const SR = require(REPO + 'server/services/sendRules');
  await SR.ensureTable(P).catch(() => {});
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('zane','Zane','z@x.test','x','agent'), ('jam','Jamond','j@x.test','x','agent')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('cam','zane','{"name":"Cameron"}'), ('cat','jam','{"name":"Catherine"}'), ('coop','zane','{"name":"Cooper"}')`);
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,sent_at,created_at) VALUES
    ('j1','jam','cat','JiMMYBAR!','Catherine and JiMMYBAR!','<p>x</p>','sent','isabella@jimmybar.test',1,NOW() - INTERVAL '2 hours',NOW() - INTERVAL '1 day'),
    ('j2','jam','cat','Waiting Co','Catherine and Waiting Co','<p>x</p>','draft','pat@waiting.test',1,NULL,NOW() - INTERVAL '3 hours'),
    ('j3','jam','cat','Old Co','Catherine and Old Co','<p>x</p>','sent','sam@old.test',1,NOW() - INTERVAL '20 days',NOW() - INTERVAL '20 days'),
    ('j4','jam','cat','Dead Co','Catherine and Dead Co','<p>x</p>','draft','dee@dead.test',1,NULL,NOW() - INTERVAL '3 hours')`);
  await P.query(`UPDATE outreach_logs SET cadence_stopped_at = NOW() WHERE id = 'j4'`);

  const t = (email, agentId = 'zane') => J.otherAgencyTaken(P, { email, agentId });
  ok('a person another agency pitched today is taken for this agency', /another agency pitched this person/.test(await t('Isabella@JiMMYBAR.test') || ''));
  ok('a person another agency has a pitch waiting for is taken', /pitch waiting/.test(await t('pat@waiting.test') || ''));
  ok('the agency that pitched them is not blocked by its own pitch', (await t('isabella@jimmybar.test', 'jam')) === null);
  ok('a pitch more than 14 days ago does not block', (await t('sam@old.test')) === null);
  ok('a stopped draft does not block', (await t('dee@dead.test')) === null);
  ok('a new person is free', (await t('new@x.test')) === null);
  ok('another person at the same brand is free (agencies may share a brand)', (await t('ceo@jimmybar.test')) === null);

  // At send time: the race where both were written the same night.
  const r1 = await SR.check(P, { email: 'isabella@jimmybar.test', subject: 'Cameron and JiMMYBAR!', system: 'closer', agentId: 'zane', refId: 'z1' });
  ok('at send time a second agency\'s first pitch to the same person is stopped', !r1.ok && r1.kind === 'other-agency' && /another agency pitched/.test(r1.reason), r1);
  const r2 = await SR.check(P, { email: 'isabella@jimmybar.test', subject: 'Re: Catherine and JiMMYBAR!', system: 'follow-up', agentId: 'jam', refId: 'j1b' });
  ok('the agency that pitched them is not stopped by the other-agency rule', r2.kind !== 'other-agency', r2);
  await SR.record(P, { email: 'mo@new.test', subject: 'Catherine and New', system: 'closer', agentId: 'jam', refId: 'x9' });
  const r3 = await SR.check(P, { email: 'mo@new.test', subject: 'Cameron and New', system: 'closer', agentId: 'zane', refId: 'z9' });
  ok('a send recorded minutes ago by another agency stops the next one (same-morning race)', !r3.ok && r3.kind === 'other-agency', r3);
  const r4 = await SR.check(P, { email: 'sam@old.test', subject: 'Cameron and Old Co', system: 'closer', agentId: 'zane', refId: 'z8' });
  ok('20 days later the person can hear from another agency', r4.ok, r4);

  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
