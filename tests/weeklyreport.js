'use strict';
// Runs against the local test Postgres.   node tests/weeklyreport.js
//
// THE MONDAY REPORT (Dec 15 2026). Each agent's week: pitched, follow-ups,
// who wrote back and what they said, interested, deals; a link per athlete to
// forward that shows only that athlete; sent once per agent per Monday.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
process.env.FOUNDER_EMAILS = 'founder@wr.example';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store.js');
const WR = require(REPO + 'server/services/weeklyReport.js');
const JOB = require(REPO + 'server/jobs/weeklyReport.js');
const AE = require(REPO + 'server/services/agentEmail.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const P = () => store.pool;
const AG = 'wr-agent', OTHER = 'wr-other';
// Monday Dec 21 2026, 8am Central: covers Dec 14 00:00 to Dec 21 00:00 Central.
const MON = Date.parse('2026-12-21T14:00:00Z');
const IN = (d) => new Date(Date.parse('2026-12-15T18:00:00Z') + d * 3600000).toISOString();

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  await require(REPO + 'server/services/sendRules.js').check(P(), { email: 'x@wr.example' }).catch(() => {});
  const clean = async () => {
    await P().query(`DELETE FROM weekly_report_sends WHERE agent_id LIKE 'wr-%'`).catch(() => {});
    await P().query(`DELETE FROM email_sends WHERE agent_id LIKE 'wr-%'`).catch(() => {});
    await P().query(`DELETE FROM athlete_self_deals WHERE agent_id LIKE 'wr-%'`).catch(() => {});
    await P().query(`DELETE FROM outreach_logs WHERE id LIKE 'wr-%'`).catch(() => {});
    await P().query(`DELETE FROM athletes WHERE id LIKE 'wr-%'`).catch(() => {});
    await P().query(`DELETE FROM users WHERE id LIKE 'wr-%'`).catch(() => {});
  };
  await clean();
  await P().query(`INSERT INTO users (id,name,email,password,role,agency_name) VALUES ($1,'Zed Agent','zed@wr.example','x','agent','Zed Sports'),($2,'Quiet Agent','quiet@wr.example','x','agent',NULL)`, [AG, OTHER]);
  await P().query(`INSERT INTO athletes (id,agent_id,data) VALUES ('wr-a1',$1,'{"name":"Evan Nanez"}'),('wr-a2',$1,'{"name":"Kalvin Dinkins"}'),('wr-a3',$1,'{"name":"Held Player","outreachHold":true}')`, [AG]);
  const L = (id, ath, brand, touch, sentAt, extra = {}) => P().query(
    `INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, sent_to_email, sent_at, touch_no, parent_id, replied_at, reply_text, reply_html, reply_intent)
     VALUES ($1,$2,$3,$4,'s','<p>x</p>','sent',$5,$6,$7,$8,$9,$10,$11,$12)`,
    [id, AG, ath, brand, 'o@' + brand.replace(/\W/g, '').toLowerCase() + '.example', sentAt, touch, extra.parent || null, extra.repliedAt || null, extra.text || null, extra.html || null, extra.intent || null]);
  await require(REPO + 'server/services/replyAutopilot.js').ensureColumns(P());
  await L('wr-1', 'wr-a1', 'Cheba Hut', 1, IN(0), { repliedAt: IN(20), text: 'Yes! Love to talk about Evan.\n\nOn Mon, Dec 14 Zane wrote:\n> Hi', intent: 'interested' });
  await L('wr-2', 'wr-a1', 'Inicio Coffee', 1, IN(1), { repliedAt: IN(30), html: '<div>How would that work? We are in California.</div>', intent: 'question' });
  await L('wr-3', 'wr-a2', 'Clarity Coffee', 1, IN(2));
  await L('wr-4', 'wr-a2', 'Clarity Coffee', 2, IN(50), { parent: 'wr-3' });
  await L('wr-5', 'wr-a2', 'Festivities', 2, IN(60), { repliedAt: IN(61), text: 'Please stop', intent: 'not_interested' });
  await L('wr-6', 'wr-gone', 'Old Brand', 1, IN(3));                 // an athlete since removed
  await L('wr-7', 'wr-a1', 'Last Week Co', 1, '2026-12-10T18:00:00Z'); // before the window
  await P().query(`INSERT INTO email_sends (email, subject, system, agent_id, ref_id, sent_at) SELECT sent_to_email, 's', 'closer', agent_id, id, sent_at FROM outreach_logs WHERE id IN ('wr-1','wr-2','wr-3','wr-4','wr-5','wr-6')`);
  await P().query(`INSERT INTO athlete_self_deals (athlete_id, agent_id, brand_name, crm_stage) VALUES ('wr-a1',$1,'Cheba Hut','proposal')`, [AG]).catch((e) => OUT.push('note: deal insert ' + e.message));

  const wk = WR.windowForWeek('2026-12-21');
  const r = await WR.gather(P(), AG, { from: wk.from, to: wk.to });
  OUT.push('-- the agent\'s week --');
  ok('pitched counts first emails in the week only', r.totals.pitched === 3, r.totals);
  ok('follow-ups counted apart', r.totals.followUps === 2, r.totals);
  ok('replies: one per conversation', r.totals.replies === 3, r.totals);
  ok('interested counts interested and questions', r.totals.interested === 2, r.totals);
  ok('a removed athlete is not listed', !r.athletes.some((a) => /Removed/.test(a.name)) && r.check.removedAthleteEmails === 1, r.check);
  ok('an athlete on hold with nothing this week is left off', !r.athletes.some((a) => a.name === 'Held Player'));
  ok('the counts agree with the send records', r.check.agree === true, r.check);
  ok('a deal in progress is counted', r.athletes.find((a) => a.id === 'wr-a1').deals === 1, r.athletes);
  const cheba = r.replies.find((p) => p.brand === 'Cheba Hut');
  ok('what they said, without the quoted pitch', cheba.said === 'Yes! Love to talk about Evan.', cheba.said);
  ok('an HTML-only reply still shows its words', /California/.test(r.replies.find((p) => p.brand === 'Inicio Coffee').said || ''));
  const h = WR.html(r, { weekKey: '2026-12-21' });
  ok('the email shows the words', h.includes('Love to talk about Evan'));
  ok('interested replies come first', h.indexOf('Cheba Hut') < h.indexOf('Festivities'));
  ok('the email carries a forward link per athlete', (h.match(/\/week\/wr-agent\//g) || []).length === 2);
  ok('the email says the dates it covers', h.includes('Dec 14 to Dec 20'), h.match(/Dec \d+ to Dec \d+/));
  ok('subject leads with interest', WR.subject(r) === 'Your week: 2 interested, 3 businesses pitched', WR.subject(r));

  OUT.push('', '-- one athlete\'s link --');
  const link = WR.athleteLink(AG, 'wr-a1', '2026-12-21');
  const s = new URL(link).searchParams.get('s');
  ok('a signed link checks', WR.checkLink(AG, 'wr-a1', '2026-12-21', s));
  ok('  another athlete with the same signature does not', !WR.checkLink(AG, 'wr-a2', '2026-12-21', s));
  ok('  another week does not', !WR.checkLink(AG, 'wr-a1', '2026-12-28', s));
  const ah = WR.athleteHtml(r, 'wr-a1');
  ok('the athlete page shows that athlete', ah.includes('Evan Nanez') && ah.includes('Cheba Hut'));
  ok('  and never another athlete', !ah.includes('Kalvin') && !ah.includes('Clarity'));
  ok('  and never what a business wrote', !ah.includes('Love to talk') && !ah.includes('California'));

  OUT.push('', '-- the Monday send --');
  ok('the window opens Monday 7am Central', JOB.windowOpen(MON) && !JOB.windowOpen(Date.parse('2026-12-21T12:00:00Z')));
  ok('  and never on a Tuesday', !JOB.windowOpen(Date.parse('2026-12-22T16:00:00Z')));
  const real0 = AE.enabled; AE.enabled = (k) => k === 'weeklyReport' ? false : real0(k);
  const off = await JOB.run({ nowMs: MON, pool: P() });
  AE.enabled = real0;
  ok('off when agentEmail says weeklyReport is off', off.off === true, off);
  const sent = [];
  const send = async (m) => { sent.push(m); return 'pid-' + sent.length; };
  const real = AE.enabled; AE.enabled = (k) => k === 'weeklyReport' ? true : real(k);
  const tue = await JOB.run({ nowMs: Date.parse('2026-12-22T16:00:00Z'), pool: P(), deps: { send } });
  ok('nothing goes out on a Tuesday', tue.notYet === true && !sent.length, tue);
  const res = await JOB.run({ nowMs: MON, pool: P(), deps: { send } });
  const mine = sent.filter((m) => m.to === 'zed@wr.example');
  ok('the agent who sent gets their week', mine.length === 1 && /2 interested/.test(mine[0].subject), sent.map((m) => m.to));
  ok('an agent who sent nothing gets nothing', !sent.some((m) => m.to === 'quiet@wr.example'));
  ok('the founder gets one summary', sent.filter((m) => Array.isArray(m.to) && m.to.includes('founder@wr.example')).length === 1);
  const before = sent.length;
  await JOB.run({ nowMs: MON + 3600000, pool: P(), deps: { send } });
  ok('a second tick the same Monday sends nothing again', sent.slice(before).filter((m) => m.to === 'zed@wr.example').length === 0);
  const row = (await P().query(`SELECT status, provider_id FROM weekly_report_sends WHERE agent_id = $1`, [AG])).rows[0];
  ok('the send is recorded', row && row.status === 'sent' && row.provider_id, row);
  AE.enabled = real;

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch(async (e) => { console.error('THREW', e); process.exit(1); });
