'use strict';
// Needs the test Postgres. Sends nothing; Places and the brand library are stubbed.
//
//   node tests/nightreview.js
//
// ── THE MORNING REVIEW (services/nightReview, Dec 18 2026) ──────────────────
// Every athlete under five gets a cause from the night's own record, and the
// causes the system can fix are fixed for tonight: a worked-out town is
// rebuilt one ring wider, open brand seats grow the brand library, a school
// that cannot be placed asks the agent for a hometown.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;

const store = require(REPO + 'server/store.js');
const NR = require(REPO + 'server/services/nightReview.js');
const MP = require(REPO + 'server/services/marketPools.js');

let F = 0;
const ok = (c, m, d) => { console.log((c ? 'PASS ' : 'FAIL ') + m + (c || d === undefined ? '' : '   ' + JSON.stringify(d).slice(0, 600))); if (!c) F++; };

const AG = 'nr-agent';
const DAY = '2026-12-18';
const IDS = ['nr-a1', 'nr-a2', 'nr-a3', 'nr-a4', 'nr-a5', 'nr-a6'];

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  await NR.ensureTable(P);
  const clean = async () => {
    await P.query(`DELETE FROM outreach_queue WHERE agent_id = $1`, [AG]);
    await P.query(`DELETE FROM outreach_queue_runs WHERE agent_id = $1`, [AG]);
    await P.query(`DELETE FROM athletes WHERE agent_id = $1`, [AG]);
    await P.query(`DELETE FROM users WHERE id = $1`, [AG]);
    await P.query(`DELETE FROM night_review WHERE athlete_id = ANY($1::text[])`, [IDS]);
    await P.query(`DELETE FROM market_pool_schedule WHERE market_key LIKE 'nr-%'`);
  };
  await clean();

  console.log('\nthe cause, from the record');
  ok(NR.causeOf(null).cause === 'no-run', 'no entry: no-run');
  ok(NR.causeOf({ error: 'boom' }).cause === 'crash', 'an error: crash (ours)');
  ok(NR.causeOf({ paused: true }).cause === 'paused', 'paused');
  ok(NR.causeOf({ schoolProblem: 'Home School' }, {}).cause === 'school', 'school not placed');
  ok(NR.causeOf({ schoolProblem: 'x' }, { hometown: 'Tulsa, OK' }).hometown === true, '  and knows a hometown is on file');
  ok(NR.causeOf({ loop: { stop: 'cache' } }).cause === 'hunter', 'cache mode: hunter');
  ok(NR.causeOf({ loop: { stop: 'time' } }).cause === 'time', 'time');
  ok(NR.causeOf({ loop: { stop: 'ladder', mix: { backfillUnfilled: 2 } } }).cause === 'market', 'ladder: market');
  ok(NR.causeOf({ loop: { stop: 'ladder', mix: { backfillUnfilled: 2 } } }).brandOpen === 2, '  and counts open brand seats');
  ok(NR.causeOf({ loop: { mix: { backfillUnfilled: 3 } } }).cause === 'brand-seats', 'only brand seats open: brand-seats');
  ok(NR.causeOf({ loop: { stop: 'agent-cap' } }).cause === 'budget', "the agent's money cap: budget");
  ok(NR.causeOf({ emptyReason: 'our-fault', loop: {} }).cause === 'crash', 'all lookups failed: ours');
  ok(NR.causeOf({ emptyReason: 'market-exhausted', loop: {} }).cause === 'market', 'market exhausted: market');
  ok(NR.causeOf({ emptyReason: 'no-pool-for-key', loop: {} }).cause === 'market', 'no pool under the key: market (rebuilt)');
  ok(NR.causeOf({ emptyReason: 'below-bar', loop: {}, tried: [1, 2] }).cause === 'below-bar', 'nothing passed the bar: below-bar');
  ok(NR.causeOf({ tried: [] }).cause === 'not-reached', 'no loop and nothing tried: not reached');
  ok(NR.causeOf({ loop: { stop: 'floor' }, filled: 3, tried: [1] }).cause === 'filled', 'every open seat filled: not a miss');
  ok(NR.causeOf({ loop: {}, filled: 1, tried: [1, 2, 3] }).cause === 'below-bar', 'candidates ran out with seats open: below-bar');
  ok(/stop floor/.test(NR.causeOf({ loop: { stop: 'floor' }, filled: 0, tried: [1] }).detail || ''), 'anything else says what the record holds');
  ok(/NOT SHORT: 1/.test(NR.render([{ cause: 'filled', athlete: 'x', agent: 'y', held: 2 }])[0] || ''), 'filled athletes are said as not short');

  console.log('\nthe review, end to end');
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ($1,'NR Agent','nr@x.test','x','agent')`, [AG]);
  const ath = [
    ['nr-a1', { name: 'Ann Market', mk: 'nr-town1', region: 'Town One', school: 'Town One U' }],
    ['nr-a2', { name: 'Ben School', school: 'Home School' }],
    ['nr-a3', { name: 'Cal Brand', mk: 'nr-town3' }],
    ['nr-a4', { name: 'Dee Full', mk: 'nr-town4' }],
    ['nr-a5', { name: 'Eve Crash', mk: 'nr-town5' }],
    ['nr-a6', { name: 'Fay Hold', mk: 'nr-town6', outreachHold: true }],
  ];
  for (const [id, data] of ath) await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ($1,$2,$3)`, [id, AG, JSON.stringify(data)]);
  // Dee holds five verified cards; nobody else holds any.
  for (let i = 0; i < 5; i++) {
    await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_key, brand_name, channel, email_verified)
      VALUES ($1,'nr-a4',$2,$3,$3,'email',TRUE)`, [AG, i + 1, 'NR Biz ' + i]).catch((e) => ok(false, 'seed card', e.message));
  }
  await P.query(`INSERT INTO market_pool_schedule (market_key, query, region, radius_m, last_ok, usable) VALUES ('nr-town1','Town One U','Town One',8000,TRUE,40)`);
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date, filled, details, finished_at) VALUES ($1,$2,1,$3,NOW())`, [AG, DAY, JSON.stringify([
    { athleteId: 'nr-a1', athleteName: 'Ann Market', filled: 1, loop: { stop: 'ladder', mix: { backfillUnfilled: 2 } } },
    { athleteId: 'nr-a2', athleteName: 'Ben School', filled: 0, schoolProblem: 'Home School' },
    { athleteId: 'nr-a3', athleteName: 'Cal Brand', filled: 3, loop: { mix: { backfillUnfilled: 2 } } },
    { athleteId: 'nr-a4', athleteName: 'Dee Full', filled: 5, loop: {} },
    { athleteId: 'nr-a5', athleteName: 'Eve Crash', filled: 0, error: 'boom' },
    { athleteId: 'nr-a6', athleteName: 'Fay Hold', filled: 0, loop: { stop: 'ladder' } },
  ])]);

  const resolve = async (r) => ({ profile: { marketKey: r.data.mk || null, market: r.data.region || null, school: r.data.school || null } });
  const builds = [];
  const library = { build: async (pool, o) => { builds.push(o); return { verified: 0, tried: 0 }; } };
  const r = await NR.review(P, { runDate: DAY, resolve, library });
  const by = Object.fromEntries(r.rows.map((x) => [x.athleteId, x]));
  ok(!by['nr-a4'], 'an athlete holding five is not reviewed');
  ok(!by['nr-a6'], 'an athlete on hold is not reviewed');
  ok(by['nr-a1'] && by['nr-a1'].cause === 'market' && by['nr-a1'].applied, 'worked-out town: fixed', by['nr-a1']);
  ok(by['nr-a1'] && /add a hometown/.test(by['nr-a1'].ask || ''), '  and asks for a hometown as a second town');
  const s1 = (await P.query(`SELECT force_build, force_why FROM market_pool_schedule WHERE market_key = 'nr-town1'`)).rows[0];
  ok(s1 && s1.force_build === true && /Ann Market/.test(s1.force_why), '  the town is flagged for tonight', s1);
  ok(by['nr-a2'] && by['nr-a2'].cause === 'school' && !by['nr-a2'].applied && /hometown or city/.test(by['nr-a2'].ask), 'home school, no hometown: asks the agent', by['nr-a2']);
  ok(by['nr-a3'] && by['nr-a3'].cause === 'brand-seats' && by['nr-a3'].applied, 'open brand seats: fixed');
  await new Promise((res) => setTimeout(res, 50));
  ok(builds.length === 1 && builds[0].limit === 16, 'one library build for (2+2) open seats x 4 = 16 brands', builds);
  ok(by['nr-a5'] && by['nr-a5'].cause === 'crash' && /OUR BUG/.test(by['nr-a5'].action), 'a crash is ours, said plainly');
  const saved = (await P.query(`SELECT athlete_id, cause FROM night_review WHERE run_date = $1 AND athlete_id = ANY($2::text[]) ORDER BY 1`, [DAY, IDS])).rows;
  ok(saved.length === 4, 'every verdict is kept', saved);
  ok(r.lines[0] && /4 athlete\(s\) under 5\. Fixed for tonight: 2\. Needs the agent: 2\. Our side: 1\./.test(r.lines[0]), 'the summary line', r.lines[0]);

  // The 5:30 list, passed in: only those athletes are reviewed.
  const r3 = await NR.review(P, { runDate: DAY, resolve, library, apply: false, short: [{ athleteId: 'nr-a3', verified: 3 }] });
  ok(r3.rows.length === 1 && r3.rows[0].athleteId === 'nr-a3' && r3.rows[0].held === 3, 'given the 5:30 list, reviews exactly that list', r3.rows.map((x) => x.athleteId));

  console.log('\ntonight\'s pool build takes the request');
  const sched = new Map((await P.query(`SELECT * FROM market_pool_schedule WHERE market_key = 'nr-town1'`)).rows.map((x) => [x.market_key, x]));
  const counts = new Map([['nr-town1', { rows: 60, usable: 400 }]]);
  const plan = MP.planOf([{ key: 'nr-town1', region: 'Town One', query: 'Town One U', athletes: ['Ann Market'], agents: new Set(['a']) }], counts, sched, Date.now());
  ok(plan[0] && plan[0].due && plan[0].status === 'requested', 'a town with plenty of rows is still due when requested', plan[0]);
  ok(plan[0] && plan[0].startRadius === 16000, '  and starts one ring wider (8 km -> 16 km)', plan[0] && plan[0].startRadius);
  const fake = async (q, o) => ({ ok: true, placesCalls: 1, candidates: [] });
  await MP.buildMarket(P, plan[0], { build: fake, store: { recordMarketPool: async () => {} } });
  const after = (await P.query(`SELECT force_build FROM market_pool_schedule WHERE market_key = 'nr-town1'`)).rows[0];
  ok(after && after.force_build === false, 'the request is cleared once built', after);

  console.log('\nalready at the widest ring: not rebuilt (Google would sell the same list again)');
  await P.query(`UPDATE market_pool_schedule SET radius_m = 24000, force_build = FALSE WHERE market_key = 'nr-town1'`);
  const rw = await NR.review(P, { runDate: DAY, resolve, library, record: false });
  const aw = rw.rows.find((x) => x.athleteId === 'nr-a1');
  const sw = (await P.query(`SELECT force_build FROM market_pool_schedule WHERE market_key = 'nr-town1'`)).rows[0];
  ok(aw && !aw.applied && /widest ring/.test(aw.action) && sw.force_build === false, 'widest town: not flagged, said plainly', { aw, sw });
  ok(aw && /add a hometown/.test(aw.ask || ''), '  and asks for the hometown instead');
  await P.query(`UPDATE market_pool_schedule SET radius_m = 8000 WHERE market_key = 'nr-town1'`);

  console.log('\nswitched off');
  process.env.NIGHT_REVIEW_ON = 'off';
  await P.query(`UPDATE market_pool_schedule SET force_build = FALSE WHERE market_key = 'nr-town1'`);
  const r2 = await NR.review(P, { runDate: DAY, resolve, library });
  const a1 = r2.rows.find((x) => x.athleteId === 'nr-a1');
  const s2 = (await P.query(`SELECT force_build FROM market_pool_schedule WHERE market_key = 'nr-town1'`)).rows[0];
  ok(a1 && !a1.applied && s2.force_build === false, 'NIGHT_REVIEW_ON=off: verdicts only, nothing changed', { a1, s2 });
  delete process.env.NIGHT_REVIEW_ON;

  await clean();
  console.log(F ? `\n${F} FAILED` : '\nALL PASS');
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
