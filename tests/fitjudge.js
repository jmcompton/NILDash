'use strict';
// node tests/fitjudge.js
const assert = require('assert');
const FJ = require('../server/services/fitJudge');
let n = 0; const ok = (m, c, d) => { if (!c) { console.error('FAIL', m, d === undefined ? '' : JSON.stringify(d)); process.exit(1); } n++; };
const cooper = { name: 'Cooper McDonald', athleteType: 'pro', sport: 'Football', position: 'Linebacker', team: 'Kansas City Chiefs', city: 'Kansas City, MO',
  notes: 'Widely known as "Thor". Western wear and the outdoors are a natural fit.', partnerships: [{ brand: 'Wrangler' }, { brand: 'Sitka' }], contentNiche: ['faith', 'outdoors'] };
const picks = [
  { brand_name: 'Holliday Sand & Stone', lane: 'local', businessCategory: 'services' },
  { brand_name: 'First Bank KC', lane: 'local', businessCategory: 'bank' },
  { brand_name: "Joe's KC BBQ", lane: 'local', businessCategory: 'restaurant' },
  { brand_name: 'Boot Barn Western Outfitters', lane: 'local', businessCategory: 'retail' },
  { brand_name: 'Some Brand', lane: 'social' },
];
(async () => {
  ok('off outside production unless switched on', FJ.ON() === false);
  process.env.FIT_JUDGE_ON = '1'; ok('on when switched on', FJ.ON() === true); delete process.env.FIT_JUDGE_ON;

  let seen = '';
  const r = await FJ.rank(picks, cooper, { oneShot: async (p) => { seen = p; return '[{"n":1,"score":2,"why":"sells to builders"},{"n":2,"score":3,"why":"generic bank"},{"n":3,"score":4,"why":"KC institution"},{"n":4,"score":5,"why":"western wear, matches Wrangler"}]'; } });
  ok('best fit first', r.picks.map((c) => c.brand_name).join('|') === "Boot Barn Western Outfitters|Joe's KC BBQ|First Bank KC|Some Brand", r.picks.map((c) => c.brand_name));
  ok('a 1 or a 2 is dropped, with the reason', r.dropped.length === 1 && r.dropped[0].brand === 'Holliday Sand & Stone' && /builders/.test(r.dropped[0].why));
  ok('the score and reason ride on the candidate', r.picks[0].fitScore === 5 && /Wrangler/.test(r.picks[0].fitWhy));
  ok('brand picks are not judged and keep their place after', r.picks[r.picks.length - 1].brand_name === 'Some Brand' && !r.picks[r.picks.length - 1].fitScore);
  ok('the judge is told who the athlete is', /Thor/.test(seen) && /Current partners: Wrangler, Sitka/.test(seen) && /Professional Linebacker, Football for the Kansas City Chiefs/.test(seen) && /Posts about: faith, outdoors/.test(seen), seen);
  ok('and the businesses, numbered, with their type', /1\. Holliday Sand & Stone \(services\)/.test(seen) && !/Some Brand/.test(seen));

  for (const bad of ['', 'not json', '{"n":1}', '[{"n":99,"score":9}]']) {
    const x = await FJ.rank(picks, cooper, { oneShot: async () => bad });
    ok('a bad answer leaves the slate as it was: ' + (bad || 'empty'), x.picks === picks && x.judged === 0 && x.dropped.length === 0);
  }
  const boom = await FJ.rank(picks, cooper, { oneShot: async () => { throw new Error('down'); } });
  ok('an error leaves the slate as it was', boom.picks === picks);
  const part = await FJ.rank(picks, cooper, { oneShot: async () => '[{"n":3,"score":5,"why":"bbq"}]' });
  ok('an unscored business is kept in the middle', part.picks[0].brand_name === "Joe's KC BBQ" && part.picks.length === 5 && part.dropped.length === 0);
  ok('one business is not worth a call', (await FJ.rank([picks[0]], cooper, { oneShot: async () => { throw new Error('called'); } })).judged === 0);
  const job = require('fs').readFileSync(require('path').join(__dirname, '../server/jobs/outreachQueue.js'), 'utf8');
  ok('the nightly fill judges the first slate and every redraw', /slate = await judgeFit\(slate\)/.test(job) && /const _judged = await judgeFit\(fresh\)/.test(job));

  // A high school athlete's state is their hometown's (services/compliance).
  const C = require('../server/services/compliance');
  const hs = await C.stateCodeFor(null, { athleteType: 'college', school: 'Cleveland High School', hometown: 'Rio Rancho, NM' });
  ok('high school: the state comes from the hometown', hs.stateCode === 'NM' && hs.source === 'high-school-hometown', hs);
  const hs2 = await C.stateCodeFor(null, { athleteType: 'college', school: 'Yukon High School', hometown: 'Yukon' });
  ok('a hometown with no state is still not guessed', hs2.source !== 'high-school-hometown', hs2);
  const col = await C.stateCodeFor(null, { athleteType: 'college', school: 'Auburn University', hometown: 'Rio Rancho, NM' });
  ok('a college athlete is ruled on the school, not the hometown', col.stateCode === 'AL', col);
  console.log(`fitjudge: ${n} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
