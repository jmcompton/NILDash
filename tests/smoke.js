'use strict';
// ── IS IT SAFE TO DEPLOY, AND DID THE DEPLOY WORK ────────────────────────────
//   node tests/smoke.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('smoketest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 500) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const S = require(REPO + 'server/services/smoke');
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('sm-a','A','sm@x.test','x','agent')`);
  const by = (r, n) => r.checks.find((c) => c.name === n);
  delete process.env.HUNTER_API_KEY;
  let r = await S.run(P, {});
  ok('the database and the queue answer', by(r, 'database answers').ok && by(r, 'the approval queue can be read').ok && by(r, 'accounts and athletes can be read').ok, r.failed);
  ok('a missing key is a failure, named, never shown', !by(r, 'keys present: writer, sender, email finder').ok && /HUNTER_API_KEY/.test(by(r, 'keys present: writer, sender, email finder').error) && r.ok === false);
  ok('no night on record is a failure', !by(r, 'last night ran').ok);
  ok('the database size is reported with its largest tables', by(r, 'database size').ok && by(r, 'database size').detail.gb >= 0 && Array.isArray(by(r, 'database size').detail.largest));
  ok('nothing running: safe to deploy', r.safeToDeploy === true && r.running.length === 0);
  const runs = new Map([['qf_1', { done: false, startedAt: Date.now() - 5 * 60000 }], ['qf_2', { done: true, startedAt: Date.now() - 5 * 60000 }]]);
  r = await S.run(P, { fillRuns: runs });
  ok('a fill in progress: not safe to deploy, and it says which', r.safeToDeploy === false && r.running.length === 1 && r.running[0].id === 'qf_1' && r.running[0].minutes === 5, r.running);
  ok('one failing check does not stop the others', r.checks.length >= 8);
  ok('the admin can ask', /app\.get\('\/api\/admin\/smoke'/.test(require('fs').readFileSync(REPO + 'server/index.js', 'utf8')));
  console.log(`\n${N - F} of ${N} passed`);
  await P.end().catch(() => {}); process.exit(F ? 1 : 0);
})();
