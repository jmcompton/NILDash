'use strict';
// Runs against the local test Postgres.   node tests/optout.js
//
// "PLEASE STOP" (Dec 15 2026). Festivities Event Center answered one of Zane's
// follow-ups "please stop". A reply stopped that one thread only. Now a request
// to stop suppresses the address and the business's own domain for every
// agent, before every send, and every unsent email to them stops.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store.js');
const S = require(REPO + 'server/services/suppression.js');
const FU = require(REPO + 'server/services/followUpAutomation.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const P = () => store.pool;

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const clean = async () => {
    await P().query(`DELETE FROM email_suppression WHERE email LIKE '%optout-biz.example' OR email LIKE '%optout-other.example' OR email = 'stopper@gmail.com' OR email = '@gmail.com'`).catch(() => {});
    await P().query(`DELETE FROM outreach_logs WHERE id LIKE 'oo-%'`).catch(() => {});
  };
  await clean();

  OUT.push('-- what counts as asking us to stop --');
  for (const t of ['Please stop', 'STOP', 'Stop emailing me', 'Remove me from your list', 'unsubscribe', 'Do not contact us again']) ok(`"${t}" is a stop`, S.isStopRequest(t));
  for (const t of ['Not interested, thanks', 'Thanks! Stop by anytime this week', 'Sure, call me', 'Hi, not right now.\n\nOn Mon, Dec 14 Zane wrote:\n> just let me know and I\'ll stop'])
    ok(`"${t.split('\n')[0]}" is NOT a stop`, !S.isStopRequest(t));

  OUT.push('', '-- a stop reply --');
  await P().query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, sent_to_email, sent_at, touch_no, parent_id)
    VALUES ('oo-0','oo-agent-a','oo-ath','Festivities Test','A note','<p>Hi</p>','sent','owner@optout-biz.example',NOW() - INTERVAL '5 days',1,NULL),
           ('oo-1','oo-agent-a','oo-ath','Festivities Test','Re: a note','<p>Hi</p>','sent','owner@optout-biz.example',NOW() - INTERVAL '1 day',2,'oo-0'),
           ('oo-2','oo-agent-a','oo-ath','Festivities Test','Re: a note','<p>Hi</p>','draft','owner@optout-biz.example',NULL,3,'oo-0')`);
  await FU.markReplied('oo-1', new Date(), { text: 'Please stop', from: 'owner@optout-biz.example' });
  ok('the address is suppressed for every agent', (await S.isSuppressed(P(), 'owner@optout-biz.example')).suppressed);
  ok('  and so is anyone else at that business', (await S.isSuppressed(P(), 'manager@optout-biz.example')).suppressed);
  ok('  a different business is not', !(await S.isSuppressed(P(), 'owner@optout-other.example')).suppressed);
  const set = await S.suppressedSet(P(), ['events@optout-biz.example', 'owner@optout-other.example']);
  ok('the batch check sees the domain too', set.has('events@optout-biz.example') && !set.has('owner@optout-other.example'), [...set]);
  const nxt = (await P().query(`SELECT cadence_stopped_at FROM outreach_logs WHERE id = 'oo-2'`)).rows[0];
  ok('the next follow-up on that thread is stopped', !!nxt.cadence_stopped_at);

  OUT.push('', '-- free mail --');
  await S.optOut(P(), 'stopper@gmail.com', { reason: 'test' });
  ok('a gmail address that asks to stop is suppressed', (await S.isSuppressed(P(), 'stopper@gmail.com')).suppressed);
  ok('  but not all of gmail', !(await S.isSuppressed(P(), 'someone.else@gmail.com')).suppressed);

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
