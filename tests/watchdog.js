'use strict';
// ── THE WATCHDOG AND THE STOCK GAUGE (Dec 21 2026) ──   node tests/watchdog.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('watchdogtest', { schema: true });
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-session-secret';
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 600) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const W = require(REPO + 'server/services/watchdog');
  const BS = require(REPO + 'server/services/brandStock');
  const CE = require(REPO + 'server/services/customerErrors');
  const B = require(REPO + 'server/services/brandLibraryBuilder');
  const page = (body, status = 200) => async () => ({ ok: status < 400, status, text: async () => body });
  const good = page('<html>' + 'x'.repeat(2000) + '</html>');
  const base = { fetchImpl: good, smoke: async () => ({ failed: [] }), emailStore: { sendingMailbox: async () => ({ connected: true }) }, now: Date.parse('2026-12-22T20:00:00Z') };

  ok('a quiet app has no problems', (await W.checks(P, base)).length === 0, await W.checks(P, base));

  // A customer's screen fails; an internal message is scrubbed.
  const fake = (path, status, ms) => { const res = { statusCode: status, on: (ev, fn) => { res._fn = fn; } }; const realNow = Date.now; let t = realNow() - ms; Date.now = () => t; W.middleware({ path, method: 'POST', session: { userId: 'u1' } }, res, () => {}); t += ms; if (res._fn) res._fn(); Date.now = realNow; };
  fake('/api/outreach/draft', 500, 200);
  fake('/api/athletes', 200, 20000);
  fake('/api/admin/users', 500, 100);            // ours, not a customer's
  fake('/api/deal-scan/generate', 200, 40000);   // a long job is not a slow screen
  const scrubbed = CE.scrub({ error: "Tonight's AI ceiling is reached ($2.82 of $2.50)" }, { path: '/api/brand-request', method: 'POST', userId: 'u1' });
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('wd-admin','The Founder','founder@x.test','x','admin') ON CONFLICT DO NOTHING`);
  W.note('error', { path: '/api/founder-test', method: 'POST', status: 500, userId: 'wd-admin' });
  ok('the founder\'s own requests are never reported as a customer\'s', !(await W.checks(P, { ...base, now: Date.now() + 1000 })).some((p) => /founder-test/.test(p.key)));
  ok('a customer never sees our own limits', !/ceiling|2\.82/.test(JSON.stringify(scrubbed)), scrubbed);
  ok('nor the database\'s or the code\'s own words; a plain message still shows',
    ['invalid input syntax for type integer: "x"', 'duplicate key value violates unique constraint "q"', 'column "message" does not exist', 'foo is not defined'].every((m) => CE.looksVendor(m))
    && !CE.looksVendor('Card not found') && !CE.looksVendor('That email is already in use'));
  const live = { ...base, now: Date.now() + 1000 };
  const c1 = await W.checks(P, live);
  ok('a customer\'s server error is a problem, by screen', c1.some((p) => p.key === 'error:POST /api/outreach/draft'), c1.map((p) => p.key));
  ok('  an internal message that was scrubbed is a problem too, with what was held back', c1.some((p) => p.key === 'scrubbed:POST /api/brand-request' && /AI ceiling/.test(p.lines.join(' '))), c1.map((p) => p.key));
  ok('  an admin page failing is not a customer problem, and one slow answer is not yet one', !c1.some((p) => /admin/.test(p.key)) && !c1.some((p) => /^slow:/.test(p.key)), c1.map((p) => p.key));
  fake('/api/athletes', 200, 20000); fake('/api/athletes', 200, 20000);
  ok('  three slow answers on one screen in an hour is', (await W.checks(P, { ...base, now: Date.now() + 1000 })).some((p) => p.key === 'slow:POST /api/athletes'));

  // Pages and parts.
  const c2 = await W.checks(P, { ...base, fetchImpl: page('Application failed to respond', 502), smoke: async () => ({ failed: ['the approval queue can be read: relation missing', 'last night ran: no run'] }) });
  ok('a public page that is down is a problem', c2.some((p) => p.key === 'page:/' && /HTTP 502/.test(p.lines[0])) && c2.some((p) => p.key === 'page:/try'), c2.map((p) => p.key));
  ok('  a failing part of the app is, and the night is left to the morning alert', c2.some((p) => /^smoke:the approval queue/.test(p.key)) && !c2.some((p) => /last night ran/.test(p.key)), c2.map((p) => p.key));
  ok('  a page that loads with error text on it is caught', (await W.checks(P, { ...base, fetchImpl: page('<html>ReferenceError: isProAth is not defined' + 'x'.repeat(900)) })).some((p) => p.key === 'page:/'));

  // Mailbox and stock.
  await B.ensureTable(P);
  await P.query(`INSERT INTO users (id,name,email,password,role,managed_since) VALUES ('wd-a','Big Roster','wda@x.test','x','agent',NOW()), ('wd-b','Small Roster','wdb@x.test','x','agent',NOW())`);
  for (const id of ['wd-a', 'wd-b']) await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address, status) VALUES ($1,$1,'gmail',$2,'active')`, [id, id + '@m.test']);
  for (let i = 0; i < 12; i++) await P.query(`INSERT INTO athletes (id,agent_id,data) VALUES ($1,'wd-a',$2::jsonb)`, ['wd-a' + i, JSON.stringify({ name: 'A' + i })]);
  await P.query(`INSERT INTO athletes (id,agent_id,data) VALUES ('wd-b0','wd-b',$1::jsonb), ('wd-b1','wd-b',$2::jsonb)`, [JSON.stringify({ name: 'B0' }), JSON.stringify({ name: 'B1', outreachHold: true })]);
  for (let i = 0; i < 100; i++) await P.query(`INSERT INTO brand_library (brand_key, brand_name, website, contact_name, email, status, source, verified_at) VALUES ($1,$2,'x.com','Jo Smith',$3,'verified','wider-pool',NOW())`, ['wdbrand' + i, 'Wd Brand ' + i, 'jo@wd' + i + '.com']);
  for (let i = 0; i < 40; i++) await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, state) VALUES ('wd-a','wd-a0',$1,$2,$3,'email','sent')`, [i + 1, 'Wd Brand ' + i, 'wdbrand' + i]);
  const g = await BS.gauge(P);
  const a = g.agents.find((x) => x.agentId === 'wd-a'), b = g.agents.find((x) => x.agentId === 'wd-b');
  ok('stock gauge: a big roster that used 40 of 100 brands has 2 days left and is low', a && a.athletes === 12 && a.unused === 60 && a.perDay === 24 && a.days === 2 && a.low === true, a);
  ok('  a small roster on the same list has plenty, and an athlete on hold is not counted', b && b.athletes === 1 && b.unused === 100 && b.days === 50 && b.low === false, b);
  ok('  the lines say it plainly', /LOW Big Roster: 2 day\(s\) left/.test(BS.lines(g).join('\n')), BS.lines(g));
  const c3 = await W.checks(P, { ...base, emailStore: { sendingMailbox: async (id) => (id === 'wd-b' ? { connected: false, why: 'the mailbox is disconnected; reconnect it to send' } : { connected: true }) } });
  ok('the watchdog reports the agent running low', c3.some((p) => p.key === 'stock:wd-a' && /2 day/.test(p.title)), c3.map((p) => p.key));
  ok('  and the agent whose mailbox dropped', c3.some((p) => p.key === 'mailbox:wd-b' && /cannot send/.test(p.title)), c3.map((p) => p.key));

  // One email per problem per day.
  W._reset();
  const sent = [];
  const t1 = await W.tick(P, { ...base, force: true, send: async (m) => sent.push(m) });
  ok('a new problem is emailed', t1.emailed && sent.length === 1 && /Big Roster is running low/.test(sent[0].subject) && t1.fresh.join() === 'stock:wd-a', { t1: t1.fresh, s: sent.map((m) => m.subject) });
  const t2 = await W.tick(P, { ...base, force: true, send: async (m) => sent.push(m) });
  ok('  the same problem ten minutes later is not emailed again', !t2.emailed && sent.length === 1 && t2.problems.length === 1, t2.fresh);
  const t3 = await W.tick(P, { ...base, force: true, send: async (m) => sent.push(m), fetchImpl: page('down', 503) });
  ok('  a second, different problem is, and the email lists the one still open', t3.emailed && sent.length === 2 && /3 problems found/.test(sent[1].subject) && /Still open from earlier today:\n  Big Roster/.test(sent[1].text), sent[1] && sent[1].text.slice(0, 400));
  const t4 = await W.tick(P, { ...base, force: true, now: Date.parse('2026-12-23T20:00:00Z'), send: async (m) => sent.push(m) });
  ok('  the next day, a problem still there is emailed once more', t4.emailed && sent.length === 3);
  const t5 = await W.tick(P, { ...base, force: true, now: Date.parse('2026-12-24T20:00:00Z'), send: async () => { throw new Error('mail is down'); } });
  const t6 = await W.tick(P, { ...base, force: true, now: Date.parse('2026-12-24T20:10:00Z'), send: async (m) => sent.push(m) });
  ok('  an email that failed to send is tried again on the next pass', !t5.emailed && /mail is down/.test(t5.sendError) && t6.emailed && sent.length === 4, { t5: t5.sendError, n: sent.length });
  const keep = process.env.SESSION_SECRET; delete process.env.SESSION_SECRET;
  ok('a missing session secret is reported, by whether it is set, never its value', (await W.checks(P, base)).some((p) => p.key === 'config:session-secret' && !/test-session-secret/.test(JSON.stringify(p))));
  process.env.SESSION_SECRET = keep;
  process.env.WATCHDOG_ON = 'off';
  ok('WATCHDOG_ON=off stops it', (await W.tick(P, base)).skipped === 'off');
  delete process.env.WATCHDOG_ON;

  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
