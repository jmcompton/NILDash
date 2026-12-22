process.env.HOLIDAY_BREAK = 'off';   // the Dec 2026 break is covered by tests/holidaybreak.js
'use strict';
// Needs the test Postgres. Sends nothing.
//
//   node tests/nosenddays.js
//
// ── NO OUTREACH ON HOLIDAYS (services/noSendDays, Dec 18 2026) ─────────────
// Automatic accounts send nothing on Christmas Eve, Christmas Day, New Year's
// Eve and Day, Memorial Day, July 4, Labor Day, Thanksgiving and the Friday
// after. The morning run does not start; anything approved goes back to draft
// for the next business morning. An agent's own approval still sends.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;

const store = require(REPO + 'server/store.js');
const ND = require(REPO + 'server/services/noSendDays.js');
const AS = require(REPO + 'server/services/autoSend.js');
const C = require(REPO + 'server/services/closer.js');

let F = 0;
const ok = (c, m, d) => { console.log((c ? 'PASS ' : 'FAIL ') + m + (c || d === undefined ? '' : '   ' + JSON.stringify(d).slice(0, 500))); if (!c) F++; };
const AUTO = 'nsd-auto', MAN = 'nsd-man';
// 10:00am Central on Christmas Day 2026 (CST = UTC-6).
const XMAS = Date.parse('2026-12-25T16:00:00Z');

(async () => {
  console.log('\nthe days');
  ok(ND.holiday('2026-12-24') === 'Christmas Eve', 'Christmas Eve 2026');
  ok(ND.holiday('2026-12-25') === 'Christmas Day', 'Christmas Day 2026');
  ok(ND.holiday('2026-12-31') === "New Year's Eve", "New Year's Eve 2026");
  ok(ND.holiday('2027-01-01') === "New Year's Day", "New Year's Day 2027");
  ok(ND.holiday('2027-05-31') === 'Memorial Day', 'Memorial Day 2027 is May 31');
  ok(ND.holiday('2027-09-06') === 'Labor Day', 'Labor Day 2027 is Sept 6');
  ok(ND.holiday('2027-11-25') === 'Thanksgiving' && ND.holiday('2027-11-26') === 'the day after Thanksgiving', 'Thanksgiving 2027 is Nov 25, and the Friday after');
  ok(ND.holiday('2026-11-26') === 'Thanksgiving', 'Thanksgiving 2026 is Nov 26');
  ok(ND.holiday('2026-12-21') === null && ND.holiday('2026-12-22') === null && ND.holiday('2027-01-04') === null, 'ordinary days are not (Dec 23 to Jan 3 is the holiday break, tests/holidaybreak.js)');
  ok(ND.holiday(XMAS) === 'Christmas Day', 'a moment is read as its Central date');
  ok(ND.holiday(Date.parse('2026-12-25T05:30:00Z')) === 'Christmas Eve', '  11:30pm Christmas Eve Central is still Christmas Eve');
  process.env.NO_SEND_DAYS = '2027-03-01';
  ok(ND.holiday('2027-03-01') === 'a day set as no-send', 'NO_SEND_DAYS adds a date');
  delete process.env.NO_SEND_DAYS;
  process.env.NO_SEND_DAYS_ON = 'off';
  ok(ND.holiday('2026-12-25') === null, 'NO_SEND_DAYS_ON=off turns it off');
  delete process.env.NO_SEND_DAYS_ON;

  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  await AS.ensureTables(P);
  const clean = async () => {
    await P.query(`DELETE FROM outreach_logs WHERE agent_id = ANY($1)`, [[AUTO, MAN]]).catch(() => {});
    await P.query(`DELETE FROM auto_send_runs WHERE agent_id = ANY($1)`, [[AUTO, MAN]]).catch(() => {});
    await P.query(`DELETE FROM athletes WHERE agent_id = ANY($1)`, [[AUTO, MAN]]).catch(() => {});
    await P.query(`DELETE FROM users WHERE id = ANY($1)`, [[AUTO, MAN]]).catch(() => {});
  };
  await clean();
  await P.query(`INSERT INTO users (id, name, email, role, password, auto_send_pilot) VALUES ($1, 'Auto Agent', 'auto@nsd.example', 'agent', 'x', TRUE),
                 ($2, 'Manual Agent', 'man@nsd.example', 'agent', 'x', FALSE)`, [AUTO, MAN]);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('nsd-a1', $1, '{"name":"Ann"}'), ('nsd-a2', $2, '{"name":"Bo"}')`, [AUTO, MAN]);

  console.log('\nthe morning run');
  const t = await AS.tick(P, { now: XMAS, deps: {} });
  ok(/no sending on Christmas Day/.test(t.skipped || ''), 'the run does not start on Christmas Day', t);
  const runs = (await P.query(`SELECT COUNT(*)::int n FROM auto_send_runs WHERE agent_id = $1`, [AUTO])).rows[0].n;
  ok(runs === 0, '  and claims no run, so the next business morning runs as usual');

  console.log('\nthe send loop');
  const due = new Date(XMAS - 60000);
  await P.query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, sent_to_email, touch_no, approved_at, scheduled_send_at)
                 VALUES ('nsd-l1', $1, 'nsd-a1', 'Biz One', 'Hi', '<p>x</p>', 'approved', 'a@biz1.example', 2, NOW(), $3),
                        ('nsd-l2', $2, 'nsd-a2', 'Biz Two', 'Hi', '<p>x</p>', 'approved', 'b@biz2.example', 1, NOW(), $3)`, [AUTO, MAN, due]);
  const sent = [];
  const r = await C.releaseDue(P, { now: XMAS, sleep: async () => {}, send: async (log) => { sent.push(log.id); return { providerMessageId: 'm-' + log.id }; } });
  const l1 = (await P.query(`SELECT status, approved_at, scheduled_send_at, sent_at, send_hold_reason FROM outreach_logs WHERE id = 'nsd-l1'`)).rows[0];
  ok(!sent.includes('nsd-l1') && !l1.sent_at, "the automatic account's email does not go out", { sent, l1 });
  ok(l1.status === 'draft' && !l1.approved_at && !l1.scheduled_send_at, '  it is back to draft for the next business morning', l1);
  ok(/no sending on holidays.*Christmas Day/.test(l1.send_hold_reason || ''), '  saying why', l1.send_hold_reason);
  const d2 = (r.detail || []).find((x) => x.id === 'nsd-l2');
  ok(!d2 || !/holiday/.test(String(d2.why || '')), "an agent's own approval is not held for the holiday", d2);

  console.log('\na normal day sends');
  await P.query(`UPDATE outreach_logs SET status = 'approved', approved_at = NOW(), scheduled_send_at = $1 WHERE id = 'nsd-l1'`, [new Date(Date.parse('2026-12-28T15:59:00Z'))]);
  const r2 = await C.releaseDue(P, { now: Date.parse('2026-12-28T16:00:00Z'), sleep: async () => {}, send: async (log) => { sent.push(log.id); return { providerMessageId: 'm-' + log.id }; } });
  const d1 = (r2.detail || []).find((x) => x.id === 'nsd-l1');
  ok(!d1 || !/holiday/.test(String(d1.why || '')), 'Monday Dec 28: not held for a holiday', d1);

  await clean();
  console.log(F ? `\n${F} FAILED` : '\nALL PASS');
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
