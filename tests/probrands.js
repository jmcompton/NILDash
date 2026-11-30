'use strict';
// node tests/probrands.js
const PB = require('../server/services/proBrands');
const DM = require('../server/services/dealMix');
const PW = require('../server/services/pitchWriter');
let n = 0; const ok = (m, c, d) => { if (!c) { console.error('FAIL', m, d === undefined ? '' : JSON.stringify(d)); process.exit(1); } n++; };
const mont = { name: 'Montorie Foster Jr.', athleteType: 'pro', sport: 'Football', position: 'Wide Receiver', team: 'Seattle Seahawks', city: 'Seattle, WA',
  notes: 'Super Bowl LX champion. Licensed real estate agent. Former substitute teacher.', partnerships: [{ brand: 'Wrangler' }],
  targetBrands: ['Zillow', 'Realtor.com', 'Apartments.com', 'wrangler'] };
(async () => {
  let seen = '';
  const one = async (p) => { seen = p; return '[{"brand":"Redfin","website":"redfin.com","category":"real estate","why":"He is a licensed real estate agent."},{"brand":"Zillow","website":"zillow.com","category":"real estate","why":"dup"},{"brand":"DraftKings","website":"draftkings.com","category":"betting","why":"fans bet"},{"brand":"Wrangler","website":null,"category":"apparel","why":"already"},{"brand":"NoWhy","why":""}]'; };
  const t = await PB.targetsFor(mont, { oneShot: one, skip: ['Apartments.com'] });
  ok("the agent's own brands come first", t[0].brand_name === 'Zillow' && t[1].brand_name === 'Realtor.com' && t[0].targetSource === 'agent', t.map((x) => x.brand_name));
  ok('a brand already carded for this athlete is skipped', !t.some((x) => /apartments/i.test(x.brand_name)));
  ok('a current partner is never a target, however it is spelled', !t.some((x) => /wrangler/i.test(x.brand_name)));
  ok('judgment adds brands, with the reason', t.some((x) => x.brand_name === 'Redfin' && x.targetSource === 'judgment' && /real estate agent/.test(x.why)));
  ok('no duplicates, no betting brand, no brand without a reason', t.filter((x) => x.brand_name === 'Zillow').length === 1 && !t.some((x) => /draftkings|nowhy/i.test(x.brand_name)));
  ok('every target is a national-lane candidate named for the athlete', t.every((x) => x.lane === 'national' && x.agentTarget === true && x.brandSize === 'national' && x.brand_key));
  ok('the judge is told who the athlete is and who they already work with', /Licensed real estate agent/.test(seen) && /Current partners \(never suggest these\): Wrangler/.test(seen));
  ok('a model failure still runs the agent\'s list', (await PB.targetsFor(mont, { oneShot: async () => { throw new Error('down'); } })).length === 3);
  ok('no model, no list: nothing', (await PB.targetsFor({ name: 'X' }, {})).length === 0);
  ok('a comma list works too', PB.fromAgent({ targetBrands: 'Ariat, Tecovas; Lucchese' }).map((x) => x.brand).join('|') === 'Ariat|Tecovas|Lucchese');

  // The pro mix (services/dealMix).
  ok('a pro: three national, two local', DM.mixFor('pro').national === 3 && DM.mixFor('pro').local === 2 && DM.mixFor('pro').social === 0);
  ok('a brand named for the athlete takes a national seat, household name or not', DM.seatOk('pro', { lane: 'national', brand_name: 'Zillow', agentTarget: true }).ok === true);
  ok('a social programme has no seat for a pro', DM.seatOk('pro', { lane: 'social', brand_name: 'X', brandSize: 'small' }).ok === false);
  ok('the college tiers are unchanged', DM.mixFor('local_star').local === 3 && DM.mixFor('local_only').local === 5);

  // What Zane does not want said (services/pitchWriter framed middle).
  const ctx = { athlete: { name: 'Montorie Foster Jr.', athleteType: 'pro', sport: 'Football', team: 'Seattle Seahawks', city: 'Seattle, WA' } };
  const bad1 = PW.framedBodyProblems('I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., is a fit. Montorie is building out his endorsement partnerships for this year.', ctx);
  ok('"building out his endorsement partnerships for this year" is sent back', bad1.some((x) => /building/.test(x)) && bad1.some((x) => /this year/.test(x)), bad1);
  const bad2 = PW.framedBodyProblems('I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., is a fit. We would love for you to learn more about this endorsement opportunity with Montorie.', ctx);
  ok('"learn more about this endorsement opportunity" is sent back', bad2.some((x) => /opportunity/.test(x)), bad2);
  const good = PW.framedBodyProblems('I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., is a Super Bowl champion and a licensed real estate agent. Montorie does an incredible job representing the brands he works with.', ctx);
  ok('a plain middle passes', good.length === 0, good);
  const pro = PW.framedBodyProblems('I am reaching out because our Kansas City Chiefs linebacker, Cooper McDonald, lives in boots and western wear. Cooper already has season-long partnerships with Wrangler and Sitka, and his posts on Instagram about the outdoors reach the people who buy your boots.', { athlete: { name: 'Cooper McDonald', athleteType: 'pro', sport: 'Football', team: 'Kansas City Chiefs', city: 'Kansas City, MO' } });
  ok('a middle that mentions posts is not refused as a post-only offer', !pro.some((x) => /social post/.test(x)), pro);
  const job = require('fs').readFileSync(require('path').join(__dirname, '../server/jobs/outreachQueue.js'), 'utf8');
  ok('the fill gives a pro the pro mix and their named brands', /_proAthlete \? 'pro'/.test(job) && /proBrands'\)\.targetsFor\(_fitAthlete/.test(job) && /cand\.agentTarget \? null : await Fit\.research/.test(job));
  console.log(`probrands: ${n} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
