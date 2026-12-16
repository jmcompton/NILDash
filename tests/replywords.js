'use strict';
// Runs against the local test Postgres.   node tests/replywords.js
//
// A REPLY ALWAYS SHOWS ITS WORDS (Dec 15 2026). Festivities Event Center's
// "please stop" showed up blank. HTML-only replies lost their words, and a
// failed fetch from Resend was never tried again.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store.js');
const R = require(REPO + 'server/services/replyWords.js');
const S = require(REPO + 'server/services/suppression.js');
const FU = require(REPO + 'server/services/followUpAutomation.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const P = () => store.pool;
const noWait = async () => {};

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const clean = async () => {
    await P().query(`DELETE FROM email_suppression WHERE email LIKE '%rw-biz.example'`).catch(() => {});
    await P().query(`DELETE FROM inbound_messages WHERE email_id LIKE 'rw-%'`).catch(() => {});
    await P().query(`DELETE FROM outreach_logs WHERE id LIKE 'rw-%'`).catch(() => {});
  };
  await clean();

  OUT.push('-- the words of an email --');
  ok('the text part when there is one', R.wordsOf({ text: ' Sounds good ', html: '<p>x</p>' }) === 'Sounds good');
  ok('the HTML read as text when there is no text part', R.wordsOf({ text: '', html: '<div>Please stop</div><div><br></div><blockquote>On Mon Zane wrote</blockquote>' }).startsWith('Please stop'),
    R.wordsOf({ html: '<div>Please stop</div>' }));
  ok('entities are read', R.wordsOf({ html: '<p>We&#39;re not interested &amp; thanks</p>' }) === "We're not interested & thanks");
  ok('nothing gives empty', R.wordsOf({}) === '');

  OUT.push('', '-- fetching from Resend --');
  let calls = 0;
  const lagging = { emails: { receiving: { get: async () => { calls++; return calls < 3 ? { data: { text: '', html: '' } } : { data: { text: '', html: '<p>Please stop</p>' } }; } } } };
  const got = await R.fetchInbound(lagging, 'rw-x', { wait: noWait });
  ok('an empty fetch is tried again until the email is there', calls === 3 && R.wordsOf(got) === 'Please stop', { calls, got });
  calls = 0;
  const failing = { emails: { receiving: { get: async () => { calls++; throw new Error('404'); } } } };
  const g2 = await R.fetchInbound(failing, 'rw-y', { wait: noWait });
  ok('a fetch that keeps failing gives up after 3 tries, without throwing', calls === 3 && R.wordsOf(g2) === '');

  OUT.push('', '-- markReplied keeps the words it is given --');
  await P().query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, sent_to_email, sent_at, touch_no, reply_text)
    VALUES ('rw-1','rw-agent','rw-ath','RW Test','A note','<p>Hi</p>','sent','owner@rw-biz.example',NOW() - INTERVAL '2 days',1,'')`);
  await FU.markReplied('rw-1', new Date(), { text: 'Sounds great, call me' });
  ok('a blank stored reply is filled with the words given', (await P().query(`SELECT reply_text FROM outreach_logs WHERE id='rw-1'`)).rows[0].reply_text === 'Sounds great, call me');

  OUT.push('', '-- replies already blank are filled in --');
  await P().query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, sent_to_email, sent_at, touch_no, replied_at, reply_text, reply_html, reply_from)
    VALUES ('rw-2','rw-agent','rw-ath','RW Html','A note','<p>Hi</p>','replied','a@rw-biz.example',NOW() - INTERVAL '3 days',1,NOW() - INTERVAL '1 day','','<div>Tell me more about him</div>','a@rw-biz.example'),
           ('rw-3','rw-agent','rw-ath','RW Fetch','A note','<p>Hi</p>','replied','stop@rw-biz.example',NOW() - INTERVAL '3 days',1,NOW() - INTERVAL '1 day',NULL,NULL,'Owner <stop@rw-biz.example>')`);
  await P().query(`INSERT INTO inbound_messages (email_id, from_addr, matched_outreach_id, match_method, classification) VALUES ('rw-e3','stop@rw-biz.example','rw-3','in-reply-to','reply')`);
  const rs = { emails: { receiving: { get: async (id) => ({ data: id === 'rw-e3' ? { text: 'Please stop emailing us', html: '' } : {} }) } } };
  const n = await R.refillBlank(P(), { resend: rs, fetchOpts: { wait: noWait } });
  const rows = Object.fromEntries((await P().query(`SELECT id, reply_text FROM outreach_logs WHERE id IN ('rw-2','rw-3')`)).rows.map((r) => [r.id, r.reply_text]));
  ok('an HTML-only reply gets its words from the stored HTML', rows['rw-2'] === 'Tell me more about him', rows);
  ok('a reply never fetched is fetched again by its inbound id', rows['rw-3'] === 'Please stop emailing us', rows);
  ok('both counted', n === 2, n);
  ok('a "please stop" filled in later still blocks the business', (await S.isSuppressed(P(), 'someone@rw-biz.example')).suppressed);

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch(async (e) => { console.error('THREW', e); process.exit(1); });
