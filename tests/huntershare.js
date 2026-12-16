'use strict';
// ── EACH ATHLETE'S SHARE OF THE NIGHT'S HUNTER CREDITS (Dec 16 2026) ─────────
// Dec 16: 963 credits were gone halfway through the night (505 businesses
// tried for one athlete, none passed) and Greydon, Kalvin and Evan got 0.
// Now: each athlete gets what is left / athletes still to start; past it, that
// athlete alone goes to cache mode; the sweep splits what is left equally.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('huntersharetest', { schema: true });
process.env.TZ = 'America/Chicago';
process.env.HUNTER_API_KEY = 'test-key';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store');
const HP = require(REPO + 'server/services/hunterPace');
const Q = require(REPO + 'server/jobs/outreachQueue');

let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
const account = (used, available, reset) => async () => ({ ok: true, status: 200, json: async () => ({ data: { plan_name: 'Growth', reset_date: reset, requests: { credits: { used, available } } } }) });
const spend = (n, kind = 'search') => { let k = 0; for (let i = 0; i < n; i++) if (HP.take(kind).ok) k++; return k; };

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  process.env.HUNTER_PACE_ON = '1';
  HP._reset();
  // 1,100 of 2,000 left, a 200 reserve, one night to the reset: 900 tonight.
  const night = await HP.beginNight(P, { runDate: '2026-12-16', fetchImpl: account(900, 2000, '2026-12-17'), now: Date.parse('2026-12-16T07:00:00Z'), send: async () => {} });
  ok('tonight allows 900', night.plan.pools[0].allowance === 900, night.plan.pools[0]);
  HP.setRoster(10);

  console.log('\n-- the first pass --');
  let a = {};
  await HP.forAthlete('elijah', async () => {
    a.got = spend(500);
    a.inCache = HP.cacheOnly();
    a.refused = HP.take('search');
  });
  ok('a market that finds nothing stops at its share: 90 of 900 over 10 athletes', a.got === 90, a.got);
  ok('  the refusal names the athlete\'s share, not the night', a.refused.share === true && /share/.test(a.refused.why), a.refused);
  ok('  that athlete goes to cache mode', a.inCache === true);
  ok('  the night does not', HP.cacheOnly() === false && !HP.night().cacheOnly);
  ok('  and the night has 810 left', HP.leftTonight() === 810, HP.leftTonight());
  let b = {};
  await HP.forAthlete('greydon', async () => { b.got = spend(30); b.cache = HP.cacheOnly(); });
  ok('the next athlete gets a fresh share and spends what it needs', b.got === 30 && b.cache === false, b);
  let c = {};
  await HP.forAthlete('kalvin', async () => { c.share = HP.athleteShares().find((x) => x.athleteId === 'kalvin').share; });
  ok('what one athlete did not use goes to the athletes after: 780 / 8 = 97', c.share === 97, c.share);
  let d = {};
  await HP.forAthlete('evan', async () => { spend(5); HP.refund('search'); d.spent = HP.athleteShares().find((x) => x.athleteId === 'evan').spent; });
  ok('a call Hunter did not bill is given back to the athlete too', d.spent === 4, d.spent);
  ok('a verification counts half a credit against the share', await HP.forAthlete('azel', async () => { spend(2, 'verify'); return HP.athleteShares().find((x) => x.athleteId === 'azel').spent; }) === 1);

  console.log('\n-- side by side --');
  const shares = [];
  await Promise.all(['s1', 's2', 's3'].map((id) => HP.forAthlete(id, async () => { await new Promise((r) => setTimeout(r, 5)); shares.push([id, HP.athleteShares().find((x) => x.athleteId === id).share]); spend(1); })));
  ok('athletes run at once each get a share', shares.length === 3 && shares.every(([, s]) => s > 0), shares);

  console.log('\n-- the 2:15am sweep --');
  const left = HP.leftTonight();
  HP.setSweep(3);
  const sweep = [];
  await Promise.all(['greydon', 'kalvin', 'evan'].map((id) => HP.forAthlete(id, async () => { await new Promise((r) => setTimeout(r, 5)); sweep.push(HP.athleteShares().find((x) => x.athleteId === id)); }, { sweep: true })));
  const add = sweep.map((x) => x.share - x.spent);
  ok('the sweep splits what is left equally, at most 60 each per round', add.every((v) => v === Math.min(60, Math.floor(left / 3))), { left, add });
  // 8 of the 10 counted have started: what is left over the 2 still to come, not the sweep's 60.
  let fp = null; const leftNow = HP.leftTonight();
  await HP.forAthlete('late', async () => { fp = HP.athleteShares().find((x) => x.athleteId === 'late').share; });
  ok('a first-pass athlete running during the sweep keeps the first-pass share', fp === Math.floor(leftNow / 2), { fp, leftNow });

  console.log('\n-- the night still holds --');
  HP._reset();
  await HP.endNight(P, { check: false }).catch(() => {});
  await P.query(`DELETE FROM hunter_nights`);
  await HP.beginNight(P, { runDate: '2026-12-18', fetchImpl: account(1780, 2000, '2026-12-19'), now: Date.parse('2026-12-18T07:00:00Z'), send: async () => {} });
  HP.setRoster(1);
  const all = await HP.forAthlete('one', async () => spend(100));
  ok('one athlete can use the whole night, never more (20 allowed)', all === 20, all);
  ok('  and then the night is in cache mode for everyone', HP.cacheOnly() === true);

  console.log('\n-- off --');
  delete process.env.HUNTER_PACE_ON; HP._reset();
  ok('pacing off: forAthlete just runs, nothing refused', (await HP.forAthlete('x', async () => spend(1000))) === 1000);

  console.log('\n-- the roster count --');
  await P.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS managed_since TIMESTAMPTZ`);
  await P.query(`INSERT INTO users (id,name,email,password,role,managed_since) VALUES ('hs-a','A','hs-a@x.example','x','agent',NOW()),('hs-b','B','hs-b@x.example','x','agent',NULL)`);
  await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address, status) VALUES ('hs-ea','hs-a','gmail','hs-a@x.example','active'),('hs-eb','hs-b','gmail','hs-b@x.example','active')`).catch((e) => console.log('  note: ' + e.message));
  await P.query(`INSERT INTO athletes (id,agent_id,data) VALUES ('hs-1','hs-a','{"name":"One"}'),('hs-2','hs-a','{"name":"Two","outreachHold":true}'),('hs-3','hs-b','{"name":"Dormant"}')`);
  ok('the night counts athletes it will fill: not on hold, on an account it fills', (await Q.rosterTonight(P)) === 1, await Q.rosterTonight(P));

  console.log(`\n${N - F}/${N} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
