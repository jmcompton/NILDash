'use strict';
// ── A SKIPPED PITCH IS REPLACED THE SAME DAY ────────────────────────────────
//   node tests/skipreplace.js
// JohnMark, Dec 7 2026: "You pulled 3 ... but you're not replacing them. We
// need 5 a day no matter what." services/skipReplace.
const path = require('path');
const REPO = path.join(__dirname, '..') + path.sep;
const SR = require(REPO + 'server/services/skipReplace');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const P = {};
  let calls = [];
  const deps = { delayMs: 30, fill: async (pool, agentId, athleteId) => { calls.push(athleteId); await wait(60); return { filled: 2 }; } };

  SR._reset();
  SR.schedule(P, 'ag', 'a1', deps); SR.schedule(P, 'ag', 'a1', deps); SR.schedule(P, 'ag', 'a1', deps);
  await wait(160);
  ok('three skips in a row for one athlete are one top-up', calls.length === 1 && calls[0] === 'a1', calls);

  calls = []; SR._reset();
  SR.schedule(P, 'ag', 'a1', deps); SR.schedule(P, 'ag', 'a2', deps);
  await wait(160);
  ok('each athlete skipped for gets their own', calls.slice().sort().join('|') === 'a1|a2', calls);

  calls = []; SR._reset();
  SR.schedule(P, 'ag', 'a1', deps);
  await wait(50);                       // the top-up is running now
  SR.schedule(P, 'ag', 'a1', deps);     // skipped again while it runs
  await wait(260);
  ok('a skip during a running top-up gets one more afterwards, never two at once', calls.length === 2, calls);

  calls = []; SR._reset();
  for (let i = 0; i < SR.MAX_PER_DAY + 2; i++) await SR.runNow(P, 'ag', 'a1', { fill: async () => { calls.push(1); return { filled: 0 }; } });
  ok('at most ' + SR.MAX_PER_DAY + ' top-ups an athlete a day', calls.length === SR.MAX_PER_DAY, calls.length);

  SR._reset();
  let threw = false;
  try { await SR.runNow(P, 'ag', 'a9', { fill: async () => { throw new Error('boom'); } }); } catch (e) { threw = true; }
  const again = await SR.runNow(P, 'ag', 'a9', { fill: async () => ({ filled: 1 }) });
  ok('a failed top-up does not leave the athlete locked', threw && again.ran === true, again);
  ok('no athlete on the pitch: nothing scheduled', !!SR.schedule(P, 'ag', null, deps).skipped);
  process.env.SKIP_REPLACE_ON = 'off';
  ok('it can be switched off', !!SR.schedule(P, 'ag', 'a1', deps).skipped);
  delete process.env.SKIP_REPLACE_ON;

  const fs = require('fs');
  const idx = fs.readFileSync(REPO + 'server/index.js', 'utf8');
  ok('every skip door schedules it: the dashboard, the one-tap link, the admin sweep', (idx.match(/require\('\.\/services\/skipReplace'\)\.schedule\(/g) || []).length === 3);
  const src = fs.readFileSync(REPO + 'server/services/skipReplace.js', 'utf8');
  ok('the top-up is the night\'s own fill, for that one athlete', /job\.fillAthlete\(pool, \{/.test(src) && /loadAthletesForQueue\(pool, agentId, athleteId\)/.test(src));

  SR._reset();
  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
