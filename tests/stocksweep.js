'use strict';
// THE SWEEP BUILDS THE STOCK (Dec 16 2026): once nobody short can be filled,
// what is left of the night goes to stock passes for athletes whose five are
// full, fewest in stock first, at most two passes each, and a pass that finds
// nothing rests that athlete for the night.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('stocksweeptest', { schema: true });
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store');
const FK = require(REPO + 'server/services/fiveKeeper');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  FK._reset();
  const calls = [];
  const list = async () => [{ agentId: 'a', athleteId: 'x1', name: 'Kalvin', stock: 0 }, { agentId: 'a', athleteId: 'x2', name: 'Evan', stock: 2 }];
  const stockFill = async (p, a, b) => { calls.push(b); return { filled: b === 'x1' ? 3 : 0 }; };
  const out = await FK.tick(P, { force: true, spent: async () => 0, stockList: list, stockFill, conc: 2 });
  ok('with nobody short, the sweep runs stock passes', out.ran.some((r) => r.stock), out);
  ok('  fewest in stock first, side by side', calls[0] === 'x1' && calls.includes('x2'), calls);
  ok('  an athlete whose pass found nothing rests for the night', calls.filter((c) => c === 'x2').length === 1, calls);
  ok('  at most two passes for one that keeps finding', calls.filter((c) => c === 'x1').length === 2, calls);
  FK._reset();
  const out2 = await FK.tick(P, { force: true, spent: async () => 0, fill: async () => ({ filled: 0 }) });
  ok('a caller that passes only a fill (the old tests) never stocks', !out2.ran.some((r) => r.stock), out2);
  FK._reset();
  const out3 = await FK.tick(P, { force: true, spent: async () => 99, stockList: list, stockFill });
  ok('the night\'s budget spent: no stock pass', !out3.ran.length, out3);
  console.log(`\n${N - F}/${N} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
