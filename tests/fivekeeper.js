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
  // The night's first pass has finished for every agent (Dec 14 2026: the keeper waits for it).
  const NIGHT = '2026-12-09';
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date, filled, spent_usd, finished_at) VALUES ('man',$1,0,0,NOW()), ('pay',$1,0,0,NOW()), ('nomail',$1,0,0,NOW())`, [NIGHT]);
  ok('an agent whose first pass has not finished is not topped up yet', !(await K.shortList(P, { runDate: NIGHT })).some((x) => x.agentId === 'free'));
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date, filled, spent_usd, finished_at) VALUES ('free',$1,0,0,NOW())`, [NIGHT]);
  const list = await K.shortList(P, { runDate: NIGHT });
  ok('short athletes only, managed first, then paying, then the rest', list.map((x) => x.athleteId).join(',') === 'a-man,a-pay,a-free', list);
  ok('  on hold, a test athlete, a full athlete and an account with no mailbox are left out', !list.some((x) => ['a-hold', 'a-test', 'a-full', 'a-nomail'].includes(x.athleteId)));
  // Wednesday 3am Central (Dec 9 2026, 09:00 UTC).
  const wed10 = Date.parse('2026-12-09T09:00:00Z');
  ok('overnight only: 2:15 to 5:00am Central, never in the day', K.windowOpen(wed10) && K.windowOpen(Date.parse('2026-12-09T08:15:00Z')) && !K.windowOpen(Date.parse('2026-12-09T08:14:00Z'))
    && !K.windowOpen(Date.parse('2026-12-09T11:00:00Z')) && !K.windowOpen(Date.parse('2026-12-09T16:00:00Z')));
  const calls = [];
  const fill = async (p, ag, at) => { calls.push(at); return { filled: at === 'a-man' ? 2 : 0 }; };
  K._reset();
  const t1 = await K.tick(P, { now: wed10, fill, force: true, conc: 2, maxRounds: 1 });
  ok('a round fills short athletes side by side, in order', calls.join(',') === 'a-man,a-pay' && t1.ran.find((r) => r.athlete === 'Managed One').added === 2, t1);
  calls.length = 0;
  const t2 = await K.tick(P, { now: wed10 + 15 * 60000, fill, force: true, conc: 3 });
  ok('  round after round: an athlete still finding goes again, one that found nothing is done for the night', !calls.includes('a-pay') && calls.filter((c) => c === 'a-man').length >= 2 && calls.includes('a-free'), calls);
  ok('  at most four fills per athlete a night', calls.filter((c) => c === 'a-man').length + 1 <= K.MAX_PER_DAY, calls);
  ok('in the day nothing runs', (await K.tick(P, { now: Date.parse('2026-12-09T16:00:00Z'), fill })).skipped === 'outside the night window');
  // Dec 11 2026: on by default, under a daily budget.
  delete process.env.FIVE_KEEPER_ON;
  ok('on unless FIVE_KEEPER_ON=off', K.ON() && (process.env.FIVE_KEEPER_ON = 'off', !K.ON()));
  delete process.env.FIVE_KEEPER_ON;
  K._reset(); calls.length = 0;
  const over = await K.tick(P, { now: wed10 + 1 * 3600000, fill, force: true, spent: async () => K.DAILY_USD + 0.01 });
  ok('the night\'s budget spent: nothing runs', calls.length === 0 && /budget is spent/.test(over.skipped || ''), over);
  K._reset(); calls.length = 0;
  let spend = 0;
  const mid = await K.tick(P, { now: wed10 + 1 * 3600000, conc: 1, force: true, spent: async () => spend,
    fill: async (p, ag, at) => { calls.push(at); spend = K.DAILY_USD; return { filled: 1 }; } });
  ok('  and a tick stops when one fill spends it', calls.length === 1 && mid.budget, { calls, mid });
  await P.query(`INSERT INTO ai_call_ledger (site, model, est_usd, at) VALUES ('x','deepseek',1.25, NOW())`).catch((e) => console.log('ledger insert', e.message));
  const s1 = await K.spentSinceWindow(P, Date.now());
  ok('  spend is read from the AI ledger since the window opened', typeof s1 === 'number' && (s1 >= 1.25 || (() => { const c = require(REPO + 'server/services/fiveKeeper').central(Date.now()); return c.hour * 60 + c.minute < K.NIGHT_FROM_MIN; })()), s1);
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
