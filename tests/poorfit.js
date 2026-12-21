'use strict';
// node tests/poorfit.js
const assert = require('assert');
const PF = require('../server/services/poorFit');
const DM = require('../server/services/dealMix');
const Q = require('../server/services/outreachQueue');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// The three from Zane Hampton's roster on Nov 30 2026.
ok(PF.reason({ name: 'Veterinary Emergency Referral Center', category: 'pet', lane: 'local', sport: 'Football' }), 'emergency vet refused');
ok(PF.reason({ name: 'Tower 28 Beauty', category: 'beauty', lane: 'social', sport: 'Football' }), 'beauty brand refused for football');
ok(PF.reason({ name: 'Après Beauty', lane: 'social', sport: 'Football' }), 'beauty by name');
ok(PF.typeCap('realestate', 2) === 1, 'one realtor in five');
ok(PF.typeCap('restaurant', 2) === 2, 'two restaurants still allowed');
ok(PF.typeCap(null, 2) === 2, 'unknown type keeps the default');

// Kept.
ok(!PF.reason({ name: "Joe's KC BBQ", category: 'restaurant', lane: 'local', sport: 'Football' }), 'bbq kept');
ok(!PF.reason({ name: 'Lewis Automotive Group', category: 'dealership', lane: 'local', sport: 'Football' }), 'dealer kept');
ok(!PF.reason({ name: 'First United Bank', category: 'bank', lane: 'local', sport: 'Football' }), 'bank kept');
ok(!PF.reason({ name: 'Tower 28 Beauty', category: 'beauty', lane: 'social', sport: "Women's Soccer" }), 'beauty kept for a women\'s sport');
// Dec 21 2026 (JohnMark: "we can't have beauty brands for male athletes"): offered only when the record says the athlete is a woman.
ok(!!PF.reason({ name: 'Tower 28 Beauty', lane: 'social', sport: 'Volleyball' }), 'beauty refused where the record does not say the athlete is a woman');
ok(!PF.reason({ name: 'Tower 28 Beauty', lane: 'social', sport: 'Volleyball', gender: 'Female' }), 'beauty kept for a woman by her stated gender');
ok(!!PF.reason({ name: 'Tower 28 Beauty', lane: 'national', sport: 'Basketball', gender: 'Male' }), 'beauty refused for a male basketball player');
ok(!PF.reason({ name: 'Glow Beauty Bar', category: 'beauty', lane: 'local', sport: 'Football' }), 'a local salon is the local lane\'s call, not this rule');
ok(!PF.reason({ name: 'Summer Moon Coffee', lane: 'local', sport: 'Football' }), 'no false hit on "er"');
ok(PF.reason({ name: 'Norman Regional ER', lane: 'local' }), 'ER refused');
ok(PF.reason({ name: 'Smith Funeral Home', lane: 'local' }), 'funeral refused');
ok(PF.reason({ name: 'Quick Cash Payday Loans', lane: 'local' }), 'payday refused');
ok(!PF.reason({}), 'empty is not a reason');
ok(PF.reason({ name: 'Holliday Sand & Stone', lane: 'local' }), 'a sand and stone supplier is refused');
ok(PF.reason({ name: 'Clarkson Construction Company', lane: 'local' }), 'a highway builder is refused');
ok(PF.reason({ name: 'Midwest Asphalt Paving', category: 'services', lane: 'local' }), 'a paving contractor is refused');
ok(!PF.reason({ name: 'Concrete Coffee', category: 'coffee', lane: 'local' }), 'a coffee shop is consumer-facing whatever its name');
ok(!PF.reason({ name: 'Steel City Pizza', category: 'restaurant', lane: 'local' }), 'a pizza place too');
// Zane Hampton, Nov 30 2026: "roofing and construction can probably get skipped."
ok(PF.reason({ name: 'Integrity Roofing & Construction', category: 'services', lane: 'local' }), 'a roofer is not offered (Zane)');

// The local-only mix.
ok(DM.mixFor('local_only').local === 5 && DM.mixFor('local_only').social === 0 && DM.mixFor('local_only').national === 0, 'five local seats');
ok(DM.lanesFor('local_only').social === false && DM.lanesFor('local_only').national === false, 'no brand lanes');
ok(DM.remaining('local_only', { local: 2 }).local === 3, 'held local cards come off the five');
ok(!DM.seatOk('local_only', { lane: 'social', brand_name: 'X', brandSize: 'small' }).ok, 'a social brand has no seat');
ok(typeof DM.describe('local_only', DM.remaining('local_only', {})) === 'string', 'describe works');
ok(Q.FIVE_TIME_CEILING_MS === 25 * 60 * 1000, '25 minutes per athlete');

// The cards already waiting follow the rules too (jobs/outreachQueue.retireMisfits).
(async () => {
  const closer = require('../server/services/closer');
  closer.skipDraft = async () => ({ ok: false });
  const { retireMisfits } = require('../server/jobs/outreachQueue');
  const rows = [
    { id: 1, brand_name: 'UPTIME Energy', lane: 'social', channel: 'program', outreach_log_id: null, offer_amount: null },
    { id: 2, brand_name: 'Lewis Automotive Group', business_category: 'dealership', lane: 'local', channel: 'email', outreach_log_id: 'L2', offer_amount: 250 },
    { id: 3, brand_name: 'Veterinary Emergency Referral Center', business_category: 'pet', lane: 'local', channel: 'email', outreach_log_id: null, offer_amount: 500 },
    { id: 4, brand_name: "Joe's KC BBQ", business_category: 'restaurant', lane: 'local', channel: 'email', outreach_log_id: null, offer_amount: null },
  ];
  const calls = [];
  const pool = { query: async (sql, params) => { if (/^\s*SELECT/i.test(sql)) return { rows }; calls.push([sql.replace(/\s+/g, ' ').trim().slice(0, 60), params]); return { rows: [] }; } };
  const r = await retireMisfits(pool, { agentId: 'a', athleteId: 'x', localOnly: true, noOffer: true, sport: 'Football' });
  ok(r.retired === 2, 'the program card and the emergency vet are retired');
  ok(r.offersCleared === 1, 'the dealer keeps its card and loses the dollar figure');
  ok(calls.filter((c) => /state = 'skipped'/.test(c[0])).map((c) => c[1][0]).join() === '1,3', 'the right two rows');
  ok(calls.some((c) => /UPDATE outreach_logs/.test(c[0]) && c[1][0] === 'L2'), 'the draft loses it too');
  const r2 = await retireMisfits({ query: async (sql) => (/^\s*SELECT/i.test(sql) ? { rows } : { rows: [] }) }, { agentId: 'a', athleteId: 'x', localOnly: false, noOffer: false, sport: 'Soccer' });
  const two = [
    { id: 7, brand_name: 'Stiles Realty Group', business_category: 'realestate', lane: 'local', channel: 'email' },
    { id: 8, brand_name: 'Yellow Dog Drive-Thru', business_category: 'coffee', lane: 'local', channel: 'email' },
    { id: 9, brand_name: 'Weichert Realtors Centennial', business_category: 'realestate', lane: 'local', channel: 'email' },
  ];
  const c3 = [];
  const r3 = await retireMisfits({ query: async (sql, params) => { if (/^\s*SELECT/i.test(sql)) return { rows: two }; c3.push(params[0]); return { rows: [] }; } }, { agentId: 'a', athleteId: 'x', localOnly: true, noOffer: true, sport: 'Football' });
  ok(r3.retired === 1 && c3.join() === '9', 'the second realtor goes, the first stays');
  // Dec 16 2026: no program applications for anyone; the UPTIME form goes too.
  ok(r2.retired === 2 && r2.offersCleared === 0, 'a self-serve college athlete keeps the offer; the program application is retired for everyone');
  const { isManagedAgent } = require('../server/jobs/outreachQueue');
  const mp = (row) => ({ query: async (sql) => (/SELECT managed_since/.test(sql) ? { rows: row ? [row] : [] } : { rows: [] }) });
  ok(await isManagedAgent(mp({ managed_since: new Date() }), 'a') === true, 'a done-for-you client is read as one');
  ok(await isManagedAgent(mp({ managed_since: null }), 'a') === false && await isManagedAgent(mp(null), 'a') === false, 'a self-serve agent is not');
  const jobSrc = require('fs').readFileSync(require('path').join(__dirname, '../server/jobs/outreachQueue.js'), 'utf8');
  ok(/_managedAgent = await isManagedAgent\(pool, agentId\)/.test(jobSrc), 'the fill asks through a function that exists');
  ok(/job\.localContextFor\(qRow\)/.test(require('fs').readFileSync(require('path').join(__dirname, '../server/index.js'), 'utf8')), 'the fill button reads the same market as the night');
  // Dec 7 2026: "a tanning salon for a dude. That's not going to work."
  { const PFx = require('../server/services/poorFit');
    const r = (name, sport, gender, lane) => PFx.reason({ name, category: 'salon', lane: lane || 'local', sport, gender });
    ok(!!r('Sun Tan City', 'Football') && !!r('Nail Bar & Spa', 'Baseball') && !!r('Amazing Lash Studio', 'football'), 'a tanning, nail or lash business is refused for a men\'s-sport athlete, local lane included');
    ok(r('Sun Tan City', "women's basketball") === null && r('Sun Tan City', 'Softball') === null && r('Sun Tan City', 'Basketball', 'female') === null, 'and kept for a women\'s-sport athlete');
    ok(!!r('Palm Beach Tan', 'Basketball', 'male') && r('Palm Beach Tan', 'Basketball') === null, 'a sport that does not say which team goes by the stated men\'s or women\'s');
    ok(r("Tanner's Barbecue", 'Football') === null && r('Titan Fitness', 'Football') === null && r('Lashbrook Chevrolet', 'Football') === null && r('Browning Auto', 'Football') === null && r('Nashville Wax Museum', 'Football') === null, 'a name that only contains the letters is not caught');
    const FJ = require('../server/services/fitJudge'); let seen = '';
    await FJ.rank([{ brand_name: 'A', lane: 'local' }, { brand_name: 'B', lane: 'local' }], { name: 'X', sport: 'Basketball', gender: 'male' }, { oneShot: async (p) => { seen = p; return '[{"n":1,"score":3,"why":"x"}]'; } });
    ok(/MEN'S sport/.test(seen), 'the fit judge is told it is a men\'s sport');
    const idx = require('fs').readFileSync(require('path').join(__dirname, '../public/index.html'), 'utf8');
    ok(/id="a_gender"/.test(idx) && /gender: document\.getElementById\('a_gender'\)/.test(idx) && /gender: \(ctx\.athleteRow \|\| \{\}\)\.gender/.test(jobSrc), 'the athlete form asks, saves it, and the fill passes it on'); }
  { const PFy = require('../server/services/poorFit'); const rr = (name) => PFy.reason({ name, category: '', lane: 'local', sport: 'Football' });
    ok(!!rr('Midwest Spine & Sport') && !!rr('KC Pain Management Center') && !!rr('Smile Dental Studio') && !!rr('Elite Sports Rehab'), 'a spine, pain, dental or rehab practice is refused like any clinic');
    ok(rr('Spinelli\'s Pizza') === null && rr('Rehabbed Furniture Co') === null && rr('The Painted Pig BBQ') === null, 'a name that only looks like one is not caught'); }
  // Dec 14 2026, Zane on KinderCare for Elijah: day care and preschool are refused; a plant nursery is not.
  { const PFz = require('../server/services/poorFit'); const rz = (name) => PFz.reason({ name, category: '', lane: 'local', sport: 'Football' });
    ok(!!rz('KinderCare Newcastle') && !!rz('Family Relief Nursery - Creswell') && !!rz('Choctaw Nation Idabel Child Development Center') && !!rz('Little Lambs Nursery School'), 'a day care, preschool or child development center is refused');
    ok(rz('Nursery Garden Center') === null && rz('Smith Tree Nursery') === null && rz('Kids Sports Academy') === null, 'a plant nursery or a kids sports academy is not'); }
  console.log(`poorfit: ${n} passed`);
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
