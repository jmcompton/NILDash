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
  // NOTHING NOBODY CHECKED. The draft JohnMark stopped on, Nov 30 2026.
  const mctx = { athlete: { name: 'Montorie Foster Jr.', athleteType: 'pro', sport: 'Football', position: 'Wide Receiver', team: 'Seattle Seahawks', city: 'Seattle, WA',
    notes: 'Super Bowl LX champion. Licensed real estate agent. Featured on HBO Hard Knocks.', contentNiche: ['faith', 'business'], contentThemes: 'faith, business' } };
  const lie = PW.framedBodyProblems("I am reaching out because our Seattle Seahawks Wide Receiver, Montorie Foster Jr., is someone whose audience and values align well with what a restaurant like Due' Cucina Italiana represents. Montorie is a Super Bowl LX champion who was featured on HBO Hard Knocks and is widely known in the Seattle market, while also posting regularly about faith and business.", mctx);
  ok('"audience and values align" is sent back', lie.some((x) => /audience|align/.test(x)), lie);
  ok('"widely known in the Seattle market" is sent back', lie.some((x) => /how well known/.test(x)), lie);
  ok('"posting regularly about faith and business" is sent back', lie.some((x) => /posts about/.test(x)), lie);
  const lie2 = PW.framedBodyProblems('I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., is a Super Bowl LX champion. He brings a grounded, community-oriented presence that resonates with people in the city.', mctx);
  ok('"grounded, community-oriented presence that resonates" is sent back', lie2.some((x) => /character/.test(x)) && lie2.some((x) => /resonates/.test(x)), lie2);
  const lie3 = PW.framedBodyProblems("I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., loves Due' Cucina Italiana. Montorie is a Super Bowl LX champion.", mctx);
  ok('"loves the business" is sent back', lie3.some((x) => /likes or uses/.test(x)), lie3);
  const truth = PW.framedBodyProblems("I am reaching out because our Seattle Seahawks wide receiver, Montorie Foster Jr., is a Super Bowl LX champion who was featured on HBO Hard Knocks. Montorie is also a licensed real estate agent, and we think he would be a great fit to represent Due' Cucina Italiana.", mctx);
  ok('the true version passes', truth.length === 0, truth);
  const thor = PW.framedBodyProblems('I am reaching out because our Kansas City Chiefs linebacker, Cooper McDonald, already has season-long partnerships with Wrangler, Oliver Cabell, and Sitka. Cooper is widely known as "Thor", and we think he would be a great fit to represent Joe\'s KC BBQ.', { athlete: { name: 'Cooper McDonald', athleteType: 'pro', sport: 'Football', team: 'Kansas City Chiefs', city: 'Kansas City, MO', notes: 'Widely known as "Thor".', partnerships: [{ brand: 'Wrangler' }, { brand: 'Oliver Cabell' }, { brand: 'Sitka' }] } });
  ok('"widely known as Thor" stands: the agent said it', thor.length === 0, thor);
  const shown = PW.framedPrompt({ athlete: mctx.athlete, business: { name: 'X', category: 'restaurant' } }, { intro: 'Intro line here for the test.', body: 'body [Athlete]', outro: 'Close line for the test.' });
  ok('content tags are never shown to the writer under a script', !/faith/.test(shown), shown.slice(0, 600));
  ok('the subject under a script is the two names', require('../server/services/pitchSubject').firstTouchSubject("Due' Cucina Italiana", { pro: true, framedFor: 'Montorie Foster Jr.' }) === "Montorie Foster Jr. and Due' Cucina Italiana");
  ok('the house subject is unchanged', require('../server/services/pitchSubject').firstTouchSubject('Trak Shak') === 'NIL opportunity for Trak Shak');
  ok('"building his presence in Oregon" is sent back', PW.framedBodyProblems('I am reaching out because our University of Oregon defensive back, Azel Banag, is currently building his presence in Oregon as a true freshman. We think Azel would be a great fit to represent your credit union.', { athlete: { name: 'Azel Banag', sport: 'Football', school: 'University of Oregon' } }).some((x) => /building a presence/.test(x)));
  ok('a brewing brand is never a target', !(await PB.targetsFor({ name: 'X', targetBrands: ['Athletic Brewing Co.', 'Ariat'] }, {})).some((x) => /brewing/i.test(x.brand_name)));
  // CONTENT CREATORS (Nov 30 2026).
  const cam = { name: 'Cameron Schmidt', athleteType: 'pro', creator: true, sport: 'Basketball', position: 'basketball content', team: null, city: 'Oklahoma City, OK', instagram: 301000,
    stats: 'More than 1 billion views across his content.', notes: '' };
  ok('a creator: five national seats, no local', DM.mixFor('creator').national === 5 && DM.mixFor('creator').local === 0 && DM.seatOk('creator', { lane: 'national', brand_name: 'Gatorade', agentTarget: true }).ok);
  ok('the brand judge is told this is a creator and the reach', /CONTENT CREATOR, not an athlete\. Makes: basketball content/.test(PB.athleteLines(cam)) && /301,000 Instagram followers/.test(PB.athleteLines(cam)) && !/Professional /.test(PB.athleteLines(cam)));
  const dc = PW.describeAthlete(cam);
  ok('the writer is told a creator is not an athlete', /CONTENT CREATOR the agency represents, NOT an athlete/.test(dc) && /What they make: basketball content/.test(dc) && !/Plays:/.test(dc) && !/PROFESSIONAL, not a college/.test(dc), dc);
  const cbody = PW.framedBodyProblems('I am reaching out because our creator, Cameron Schmidt, has more than 1 billion views across his content. We think Cameron would be a great fit to represent Gatorade.', { athlete: cam });
  ok('a true creator middle passes', cbody.length === 0, cbody);
  const cf = PW.verifyAthleteFacts('I am reaching out because our creator, Cameron Schmidt, has more than 1 billion views across his content. We think Cameron would be a great fit to represent Gatorade.', cam, {});
  ok('and passes the fact check', cf.ok, cf);
  // A college or high school athlete with a brand the agent named (Nov 30 2026).
  ok('local_named: three local, two for the named brands', DM.mixFor('local_named').local === 3 && DM.mixFor('local_named').national === 2 && DM.seatOk('local_named', { lane: 'national', brand_name: 'Phenom Elite', agentTarget: true }).ok);
  ok('a small named brand may be reached through its founder', DM.contactTitleOk('Founder & CEO', { owner: true }).ok && !DM.contactTitleOk('Founder & CEO').ok && DM.contactTitleOk('Marketing Manager').ok);
  ok('an intern never, even for a named brand', !DM.contactTitleOk('Marketing Intern', { owner: true }).ok);
  const greydon = await PB.targetsFor({ name: 'Greydon Howell', sport: 'Football', school: 'Broken Bow High School', targetBrands: ['Phenom Elite'] }, { oneShot: null });
  ok('a college athlete gets only the brands the agent named', greydon.length === 1 && greydon[0].brand_name === 'Phenom Elite' && greydon[0].agentTarget);
  const job = require('fs').readFileSync(require('path').join(__dirname, '../server/jobs/outreachQueue.js'), 'utf8');
  ok('a creator\'s empty brand seat never goes to a local business', /if \(_mix\.tier === 'creator'\) \{ _mix\.backfill\.done = true; return false; \}/.test(job));
  ok('a college athlete with named brands gets the local_named mix', /_namedTargets \? 'local_named'/.test(job) && /_proOneShot = !_proAthlete \? null/.test(job));
  ok('the fill gives a pro the pro mix and their named brands', /_proAthlete \? 'pro'/.test(job) && /proBrands'\)\.targetsFor\(_fitAthlete/.test(job) && /cand\.agentTarget \? null : await Fit\.research/.test(job));
  ok('a card for a named brand does not read a fit that was never researched', !/_mixFit\.reasons\.slice/.test(job) && /const _reasons = \(_mixFit && Array\.isArray\(_mixFit\.reasons\)/.test(job));
  // An answer cut off mid-way still gives its finished brands (Dec 3 2026).
  { const cut = '[{"brand":"Shure","website":"shure.com","category":"audio gear","why":"He hosts a radio show."},{"brand":"Ridge","website":"ridge.com","category":"accessories","why":"Creator sponsor."},{"brand":"Manscap';
    const got = await PB.suggest({ name: 'C', creator: true }, { oneShot: async () => cut });
    ok('two finished brands are kept, the unfinished one dropped', got.length === 2 && got[1].brand === 'Ridge', got);
    let asked = 0; await PB.suggest({ name: 'C' }, { oneShot: async (p, sys, max) => { asked = max; return '[]'; } });
    ok('and the answer is given room', asked >= 3000, asked);
    ok('a creator is matched to nationally recognized brands', /nationally recognized/.test(PB.athleteLines({ name: 'C', creator: true }))); }
  // Dec 7 2026: one ask left a creator with one brand. Ask again until there are enough.
  { let calls = 0; const seenAvoid = [];
    const one = async (prompt) => { calls++; seenAvoid.push(prompt);
      const names = calls === 1 ? ['Tried One', 'Tried Two', 'Fresh A'] : ['Fresh B', 'Fresh C', 'Fresh D', 'Fresh E', 'Fresh F', 'Fresh G', 'Fresh H', 'Fresh I', 'Fresh J'];
      return JSON.stringify(names.map((b) => ({ brand: b, website: null, category: 'gear', why: 'fits' }))); };
    const got = await PB.targetsFor({ name: 'C', creator: true }, { oneShot: one, tried: ['Tried One', 'Tried Two'] });
    ok('when most of an answer was already tried, the picker is asked again', calls === 2 && got.length === 10 && got[0].brand_name === 'Fresh A', [calls, got.map((g) => g.brand_name)]);
    ok('  and told not to repeat what it just named', /Fresh A/.test(seenAvoid[1]) && /Tried One/.test(seenAvoid[1]));
    const many = Array.from({ length: 200 }, (_, i) => 'Brand' + i);
    let p2 = ''; await PB.suggest({ name: 'C' }, { oneShot: async (p) => { p2 = p; return '[]'; }, avoid: many });
    ok('  the whole tried list is shown to it, not the first 80', /Brand199/.test(p2));
    let c3 = 0; await PB.targetsFor({ name: 'C' }, { oneShot: async () => { c3++; return '[]'; } });
    ok('  an empty answer is not asked for again and again', c3 === 1, c3); }
  { const got = await PB.targetsFor({ name: 'C' }, { oneShot: async () => '[]', reachable: ['Reach Co', 'Held Co'], skip: ['Held Co'] });
    ok('when the picker names nothing new, the open seats go to brands we can already reach (Dec 9 2026)', got.length === 1 && got[0].brand_name === 'Reach Co' && got[0].targetSource === 'reachable', got);
    const none = await PB.targetsFor({ name: 'C' }, { oneShot: null, reachable: ['Reach Co'] });
    ok('  never for an athlete who gets only the brands the agent named', none.length === 0, none); }
  console.log(`probrands: ${n} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
