'use strict';
// ── FIVE READY, ALL DAY (Dec 9 2026) ──   node tests/fivekeeper.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('fivekeepertest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const K = require(REPO + 'server/services/fiveKeeper');
  await P.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS managed_since TIMESTAMPTZ`).catch(() => {});
  await P.query(`INSERT INTO users (id,name,email,password,role,managed_since,subscription_status) VALUES
    ('free','Free Agent','f@x.test','x','agent',NULL,'inactive'), ('man','Managed','m@x.test','x','agent',NOW(),'inactive'), ('pay','Payer','p@x.test','x','agent',NULL,'active'), ('nomail','No Mail','n@x.test','x','agent',NOW(),'active')`);
  for (const u of ['free', 'man', 'pay']) await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address) VALUES ($1, $2, 'gmail', $3)`, ['acc-' + u, u, u + '@agency.test']);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES
    ('a-free','free','{"name":"Free One"}'), ('a-man','man','{"name":"Managed One"}'), ('a-pay','pay','{"name":"Paid One"}'),
    ('a-hold','man','{"name":"Held One","outreachHold":true}'), ('a-test','man','{"name":"Test Athlete"}'), ('a-full','man','{"name":"Full One"}'), ('a-nomail','nomail','{"name":"No Mailbox"}')`);
  for (let i = 1; i <= 5; i++) await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, email_verified, state) VALUES ('man','a-full',$1,$2,$2,'email',true,'queued')`, [i, 'B' + i]);
  await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, email_verified, state) VALUES ('pay','a-pay',1,'X','x','email',true,'queued')`);
  const list = await K.shortList(P);
  ok('short athletes only, managed first, then paying, then the rest', list.map((x) => x.athleteId).join(',') === 'a-man,a-pay,a-free', list);
  ok('  on hold, a test athlete, a full athlete and an account with no mailbox are left out', !list.some((x) => ['a-hold', 'a-test', 'a-full', 'a-nomail'].includes(x.athleteId)));
  // A Wednesday 10am Central.
  const wed10 = Date.parse('2026-12-09T16:00:00Z');
  ok('the day window: weekday daytime only', K.windowOpen(wed10) && !K.windowOpen(Date.parse('2026-12-09T08:00:00Z')) && !K.windowOpen(Date.parse('2026-12-12T16:00:00Z')));
  const calls = [];
  const fill = async (p, ag, at) => { calls.push(at); return { filled: at === 'a-man' ? 2 : 0 }; };
  K._reset();
  const t1 = await K.tick(P, { now: wed10, fill, force: true, perTick: 2 });
  ok('a tick fills a few short athletes, in order', calls.join(',') === 'a-man,a-pay' && t1.ran[0].added === 2, t1);
  calls.length = 0;
  const t2 = await K.tick(P, { now: wed10 + 30 * 60000, fill, force: true, perTick: 4 });
  ok('  an athlete whose top-up found nothing rests a few hours; the others go round', !calls.includes('a-pay') && calls.includes('a-man') && calls.includes('a-free'), calls);
  ok('outside the window nothing runs', (await K.tick(P, { now: Date.parse('2026-12-12T16:00:00Z'), fill })).skipped === 'outside the day window');
  // Dec 11 2026: on by default, under a daily budget.
  delete process.env.FIVE_KEEPER_ON;
  ok('on unless FIVE_KEEPER_ON=off', K.ON() && (process.env.FIVE_KEEPER_ON = 'off', !K.ON()));
  delete process.env.FIVE_KEEPER_ON;
  K._reset(); calls.length = 0;
  const over = await K.tick(P, { now: wed10 + 4 * 3600000, fill, force: true, spent: async () => K.DAILY_USD + 0.01 });
  ok('the day\'s budget spent: nothing runs', calls.length === 0 && /budget is spent/.test(over.skipped || ''), over);
  K._reset(); calls.length = 0;
  let spend = 0;
  const mid = await K.tick(P, { now: wed10 + 4 * 3600000, perTick: 4, force: true, spent: async () => spend,
    fill: async (p, ag, at) => { calls.push(at); spend = K.DAILY_USD; return { filled: 1 }; } });
  ok('  and a tick stops when one fill spends it', calls.length === 1 && mid.budget, { calls, mid });
  await P.query(`INSERT INTO ai_call_ledger (site, model, est_usd, at) VALUES ('x','deepseek',1.25, NOW())`).catch((e) => console.log('ledger insert', e.message));
  const s1 = await K.spentSinceWindow(P, Date.now());
  ok('  spend is read from the AI ledger since the window opened', typeof s1 === 'number' && (s1 >= 1.25 || require(REPO + 'server/services/fiveKeeper').central(Date.now()).hour < 7), s1);
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
