'use strict';
// THE ATHLETE'S OWN LIST (Dec 16 2026): a listed business in the athlete's own
// market is a LOCAL candidate pitched to its owner; national brands stay
// national; a national chain location is never treated as local.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('athletelisttest', { schema: true });
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store');
const AL = require(REPO + 'server/services/athleteList');
const PW = require(REPO + 'server/services/pitchWriter');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 500) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  await P.query(`INSERT INTO market_business_seen (market_key, brand) VALUES ('starkville, ms', 'Umi Japanese Steakhouse'), ('starkville, ms', 'Subway'), ('starkville, ms', 'Bin 612')`);
  const row = { athleteBrands: ['Crest', 'TheraBreath', 'Subway', 'CapCut', 'State Farm', 'Hotworx', 'Umi Japanese Steakhouse (Starkville)', 'Cash App'] };
  const asked = [];
  const lookup = async (name, region) => {
    asked.push(name);
    if (name === 'Hotworx') return { ok: true, place: { name: 'HOTWORX - Starkville, MS', address: '100 Russell St, Starkville, MS 39759', businessStatus: 'OPERATIONAL', primaryType: 'gym' } };
    if (name === 'CapCut') return { ok: true, place: { name: 'Cap City Cuts', address: '1 Main St, Starkville, MS', businessStatus: 'OPERATIONAL' } };
    if (name === 'Crest') return { ok: true, place: { name: 'Crest Dental', address: '9 Oak St, Columbus, MS', businessStatus: 'OPERATIONAL' } };
    return { ok: true, place: null };
  };
  const got = await AL.localMatches(P, { row, marketKey: 'starkville, ms', region: 'Starkville, MS', lookup });
  const names = got.map((c) => c.brand_name);
  ok('the listed local restaurant is found in the market pool, free', names.includes('Umi Japanese Steakhouse') && got.find((c) => c.brand_name === 'Umi Japanese Steakhouse').found === 'market', got);
  ok('  and it was not looked up', !asked.includes('Umi Japanese Steakhouse'));
  ok('a listed franchise in town is local, pitched to its owner', names.includes('HOTWORX - Starkville, MS'), names);
  ok('a national chain location (Subway, State Farm) is never local', !names.includes('Subway') && !asked.includes('Subway') && !asked.includes('State Farm'), { names, asked });
  ok('a place that only looks like the name is not the brand (CapCut is not Cap City Cuts)', !names.some((n) => /Cap City/.test(n)));
  ok('a place out of the market is not local (Crest Dental in Columbus)', !names.some((n) => /Crest/.test(n)));
  ok('every one is a local candidate marked as from the athlete\'s list', got.every((c) => c.lane === 'local' && c.athleteListed && c.pool === 'athlete-list'));
  ok('the list reads names with a place in brackets as the name', AL.listed(row).includes('Umi Japanese Steakhouse'));
  ok('no list, nothing looked up', (await AL.localMatches(P, { row: {}, marketKey: 'starkville, ms', region: 'Starkville, MS', lookup })).length === 0);

  // The writer is told the athlete asked for it.
  const ctx = { athlete: { name: 'Kalvin Dinkins', athleteBrands: row.athleteBrands }, business: { name: 'Umi Japanese Steakhouse', athleteListed: true }, agentScript: null };
  const fp = PW._framedPromptForTest ? PW._framedPromptForTest(ctx) : null;
  ok('the writer sees the athlete\'s own list', /asked to work with: .*Umi Japanese Steakhouse/.test(PW.describeAthlete(ctx.athlete)), PW.describeAthlete(ctx.athlete));

  console.log(`\n${N - F}/${N} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
