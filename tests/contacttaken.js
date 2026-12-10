'use strict';
// ── ONE PERSON, ONE PITCH A MONTH (Dec 9 2026) ──
//   node tests/contacttaken.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('contacttakentest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const J = require(REPO + 'server/jobs/outreachQueue');
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('ag','Zane','z@x.test','x','agent'), ('ag2','Jamond','j@x.test','x','agent')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('mont','ag','{"name":"Montorie Foster Jr."}'), ('cam','ag','{"name":"Cameron Schmidt"}'), ('bran','ag2','{"name":"Brandon Codrington"}')`);
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status,sent_to_email,touch_no,sent_at,created_at) VALUES
    ('r1','ag','mont','Raycon','Montorie Foster Jr. and Raycon','<p>x</p>','sent','kb@raycon.test',1,NOW() - INTERVAL '4 days',NOW() - INTERVAL '4 days'),
    ('t1','ag2','bran','Therabody','Brandon and Therabody','<p>x</p>','draft','js@therabody.test',1,NULL,NOW() - INTERVAL '1 day'),
    ('o1','ag','mont','Old Co','Old','<p>x</p>','sent','pat@oldco.test',1,NOW() - INTERVAL '45 days',NOW() - INTERVAL '45 days')`);
  const t = (email, ath, brand, agentId = 'ag') => J.contactTaken(P, { email, athleteId: ath, brandName: brand, agentId });
  ok('the same agent pitching the same person for another athlete this month is taken', /already pitched Raycon for Montorie Foster Jr\. on/.test(await t('KB@raycon.test', 'cam', 'Raycon') || ''));
  ok('the same agent, same brand, a different person at it: taken too', /already pitched Raycon/.test(await t('someone.else@raycon.test', 'cam', 'Raycon') || ''));
  ok('ANOTHER agent\'s pitch to that person does not block (Dec 10 2026)', (await t('js@therabody.test', 'cam', 'Therabody')) === null);
  ok('  and another agent may pitch a brand this agent pitched', (await t('kb@raycon.test', 'bran', 'Raycon', 'ag2')) === null);
  ok('the card\'s own draft (same athlete, same brand) does not block it', (await t('kb@raycon.test', 'mont', 'Raycon')) === null);
  ok('a pitch more than a month ago does not block', (await t('pat@oldco.test', 'cam', 'Old Co')) === null);
  ok('a new person is free', (await t('new@x.test', 'cam', 'New')) === null);
  ok('cannabis and vape brands are never pitched, by name or by what they sell', J.NEVER_BRANDS.test('MFUSED') && J.NEVER_PITCH.test('premium cannabis vapes') && J.NEVER_PITCH.test('a CBD gummy brand'));
  ok('  and ordinary brands are not caught', !J.NEVER_PITCH.test('Vans skate shoes') && !J.NEVER_PITCH.test('Hempel paints') && !J.NEVER_BRANDS.test('Cookies by Mary'));
  const BC = require(REPO + 'server/services/brandContact');
  ok('the company named in a contact\'s title is looked up too', JSON.stringify(BC.companiesInTitle("Senior Brand Manager - Rockin' Protein, Shamrock Foods Company", "Rockin' Protein")) === '["Shamrock Foods Company"]');
  const SF = require(REPO + 'server/services/sendFaults');
  const fn = SF.explain || SF.why || SF.classify;
  if (typeof fn === 'function') {
    const w = fn({ send_hold_reason: 'kb@raycon.test already got "Montorie Foster Jr. and Raycon" from the Closer batch (approved pitch) on 2026-12-05; nothing else for 4 days' });
    ok('the panel says NILDash held it, not the agent\'s email', w.kind === 'same-person' && /Held by NILDash/.test(w.why) && !/reconnect/i.test(w.fix), w);
  }
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
