'use strict';
// node tests/nightcap.js  (no database)
const path = require('path');
const fs = require('fs');
const REPO = path.join(__dirname, '..') + path.sep;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  const NC = require(REPO + 'server/services/nightCap');
  delete process.env.NIGHT_AI_CAP_USD;
  ok('the default ceiling is $2.50 a night', NC.CAP() === 2.5);
  ok('under the ceiling: no stop', (await NC.over(null, new Date(), { spent: async () => 1.2 })) === null);
  const r = await NC.over(null, new Date(), { spent: async () => 2.61 });
  ok('at the ceiling: the night stops, with the figure', /ceiling is reached \(\$2\.61 of \$2\.50\)/.test(r || ''), r);
  process.env.NIGHT_AI_CAP_USD = '4';
  ok('NIGHT_AI_CAP_USD moves it', NC.CAP() === 4 && (await NC.over(null, new Date(), { spent: async () => 3 })) === null);
  delete process.env.NIGHT_AI_CAP_USD;
  // 2 am Central on Dec 17 (08:00 UTC): the window opened 6 pm Dec 16.
  const w = NC.windowStart(new Date('2026-12-17T08:00:00Z'));
  ok('at 2 am the window is the evening before', w.day === '2026-12-17' && w.back === true, w);
  const w2 = NC.windowStart(new Date('2026-12-18T01:00:00Z'));   // 7 pm Central Dec 17
  ok('at 7 pm the window is tonight\'s', w2.day === '2026-12-17' && w2.back === false, w2);

  const job = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8').replace(/^\s*\/\/.*$/gm, '');
  ok('the contact ladder is off unless AI_CONTACT_SEARCH_ON says on', /AI_CONTACT_SEARCH_ON \|\| 'off'/.test(job));
  ok('  no contact on the website or Hunter: passed over before the ladder runs',
    /if \(!out && !AI_CONTACT_SEARCH\(\) && !cand\._fromCache\) \{[\s\S]{0,500}continue;\s*\}\s*if \(!out\) say\(`looking up/.test(job));
  ok('  the late owner-name search is off with it, except to confirm a name Hunter gave', /if \(!AI_CONTACT_SEARCH\(\) && !\(out && out\.via === 'hunter-first'\)\) found = null;\s*else try \{\s*found = await finalNameFor/.test(job));
  ok('  a social or national brand asks Hunter on its own domain, not a web search',
    /else if \(NAME_REQUIRED && !AI_CONTACT_SEARCH\(\)\) \{[\s\S]{0,400}HF\.classify\(/.test(job));
  ok('the discovery scan stops at the ceiling too', /const _ncD = \(ctx\.nightRun && !ctx\.nightCapOff\) \? await NightCap\.over\(pool\) : null;\s*if \(_ncD\)/.test(job));
  // Dec 20 2026: the ceiling refused an agent's Pitch a brand the next day.
  // ONLY the nightly run is held to it; every other caller is not, by default.
  const overCalls = job.match(/NightCap\.over\(pool\)/g) || [];
  const gated = job.match(/\(ctx\.nightRun && !ctx\.nightCapOff\) \? await NightCap\.over\(pool\) : null/g) || [];
  ok('every ceiling check in the fill is for the nightly run only', overCalls.length === 2 && gated.length === 2, { overCalls: overCalls.length, gated: gated.length });
  ok('  and only the nightly run says it is the night', (job.match(/nightRun: true/g) || []).length === 1 && /const ctxFor = \(ath, _ctx, extra\) => \(\{[\s\S]{0,160}nightRun: true/.test(job));
  const fs2 = require('fs'), path2 = require('path');
  const callers = ['brandRequest', 'skipReplace', 'nilTry', 'salesSample', 'coldAgent'].map((f) => fs2.readFileSync(path2.join(__dirname, '..', 'server', 'services', f + '.js'), 'utf8'));
  ok('  no customer path (pitch a brand, skip replacement, free sample, sales sample) claims to be the night', callers.every((c) => !/nightRun/.test(c)));
  ok('the shared contact library goes first: businesses verified for any agent, ahead of the slate',
    /HP\.cachedBrands\(pool\)[\s\S]{0,300}cands = _first\.concat\(cands\.filter/.test(job) && /SHARED_FIRST_ON \|\| 'on'/.test(job));
  const nc = fs.readFileSync(REPO + 'server/services/nightCost.js', 'utf8');
  ok('the 5:30 email carries cost per athlete and the ceiling', /Cost per athlete: /.test(nc) && /nightCap'\)\.CAP\(\)/.test(nc));
  const fk = fs.readFileSync(REPO + 'server/services/fiveKeeper.js', 'utf8');
  ok('the night sweep stops at the ceiling', /require\('\.\/nightCap'\)\.over\(pool\)/.test(fk));
  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
