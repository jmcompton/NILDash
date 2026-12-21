'use strict';
// ── THE WIDER BRAND POOL, AND NO PROOF RULE (Dec 21 2026) ──   node tests/brandpool.js
// JohnMark: "we need a wider pool and we need to eliminate that rule."
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('brandpooltest', { schema: true });
process.env.HUNTER_API_KEY = 'test-key';
delete process.env.MILLIONVERIFIER_API_KEY;
require('./helpers/offlineDns').install();
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
const co = (organization, domain, personal = 3) => ({ organization, domain, emails_count: { personal, generic: 1, total: personal + 1 } });

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const BP = require(REPO + 'server/services/brandPool');
  const B = require(REPO + 'server/services/brandLibraryBuilder');
  const L = require(REPO + 'server/services/brandLibrary');
  const Fit = require(REPO + 'server/services/fitReasons');
  const H = require(REPO + 'server/services/hunterLookup');

  // ── THE SEARCH ITSELF ──────────────────────────────────────────────────
  const seg = BP.segmentOf('sporting-goods');
  const body = BP.bodyFor(seg, 0);
  ok('a segment asks Hunter for US consumer companies of 11 to 500 people', body.industry.include.includes('Sporting Goods') && body.headquarters_location.include[0].country === 'US'
    && body.headcount.join() === '11-50,51-200,201-500' && body.limit === 100 && body.offset === undefined, body);
  ok('  and never for alcohol, betting, cannabis, tobacco or firearms', ['beer', 'cbd', 'vape', 'sportsbook', 'firearms'].every((w) => body.keywords.exclude.includes(w)), body.keywords);
  ok('  a later page carries its offset', BP.bodyFor(seg, 200).offset === 200);
  const s = BP.sift(seg, [co('Swift Paddle Co', 'swiftpaddle.com'), co('Nike', 'nike.com'), co('Iron Hops Brewing', 'ironhops.com'), co('Nobody Home', 'nobodyhome.com', 0),
    co('Peak Sourcing Solutions', 'peaksourcing.com'), co('Lakeside University', 'lakeside.edu'), co('Swift Paddle Co', 'swiftpaddle.com'), co('', 'x.com'), co('Bad Site', 'not a site')]);
  ok('only a consumer brand with a named person on record is kept', s.keep.length === 1 && s.keep[0].brand_name === 'Swift Paddle Co' && s.keep[0].website === 'swiftpaddle.com', s);
  ok('  with what it sells, in plain words, and a label the fit screen reads', s.keep[0].sells === 'sporting goods and athletic gear' && s.keep[0].category === 'sporting goods', s.keep[0]);
  ok('  an incumbent, a brewer, a company nobody is named at, a supplier and a school are dropped, each with why',
    s.dropped['a household incumbent'] === 1 && s.dropped['a restricted trade'] === 1 && s.dropped['no named person on record'] === 1
    && s.dropped['sells to other businesses'] === 1 && s.dropped['a school or an association'] === 1 && s.dropped['listed twice'] === 1, s.dropped);

  // ── PAGES ──────────────────────────────────────────────────────────────
  let asked = [];
  const pageOf = (names, total) => async (url, init) => { asked.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ data: names.map((n) => co(n, n.toLowerCase().replace(/[^a-z]/g, '') + '.com')), meta: { results: total } }) }; };
  const hundred = Array.from({ length: 100 }, (_, i) => 'Trail Brand ' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + Math.floor(i / 26)));
  const dry = await BP.page(P, seg, { dry: true, fetchImpl: pageOf(hundred, 250) });
  ok('a dry page shows what would be kept and stores nothing', dry.kept === 100 && dry.sample.length === 15 && (await BP.summary(P)).brands === 0, dry);
  const p1 = await BP.page(P, seg, { fetchImpl: pageOf(hundred, 250) });
  ok('a page is stored and the segment moves to its next page', p1.added === 100 && (await BP.summary(P)).segments[0].next_offset === 100, p1);
  asked = [];
  await BP.page(P, seg, { fetchImpl: pageOf(['Late Brand One'], 250) });
  const st = (await BP.summary(P)).segments[0];
  ok('  the next call asks from that offset, and a short page ends the segment', asked[0].offset === 100 && st.done === true, { asked: asked[0], st });
  ok('  a Hunter error is reported, never thrown', (await BP.page(P, BP.segmentOf('apparel'), { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ errors: [{ details: 'slow down' }] }) }) })).error === 'slow down');
  asked = [];
  const rf = await BP.refill(P, { target: 400, maxPages: 6, fetchImpl: async (url, init) => { const b = JSON.parse(init.body); asked.push(b); const tag = b.industry.include[0].replace(/[^A-Za-z]/g, '').slice(0, 8);
    return { ok: true, status: 200, json: async () => ({ data: Array.from({ length: 100 }, (_, i) => co(`${tag} Maker ${i}x${b.offset || 0}`, `${tag.toLowerCase()}${i}x${b.offset || 0}.com`)), meta: { results: 5000 } }) }; } });
  ok('a refill takes pages from the segments in turn until enough brands are waiting', rf.waiting >= 400 && rf.pages.length === 3 && new Set(rf.pages.map((x) => x.segment)).size === 3 && !rf.pages.some((x) => x.segment === 'sporting-goods'), rf);

  // ── THE BUILDER: PROOF FIRST, THEN THE OLD MISSES, THEN THE POOL ───────
  await P.query(`INSERT INTO deal_comps (brand, source, sport, followers, created_at) VALUES ('Proof Shake Co', 'https://news.test/a', 'football', 5000, NOW() - interval '20 days')`);
  await B.ensureTable(P);
  await P.query(`INSERT INTO brand_library (brand_key, brand_name, website, status, why, source, method) VALUES ('oldmissbrand', 'Old Miss Brand', 'oldmiss.com', 'no_contact', 'no marketing or partnerships lead found', 'nil-deal', 1),
    ('nositebrand', 'No Site Brand', NULL, 'no_contact', 'no website found for the brand', 'nil-deal', 1)`);
  const due = await B.due(P, 6);
  ok('due: a brand with proof first, then one the old search missed, then the wider pool', due[0].brand === 'Proof Shake Co' && due[1].brand === 'Old Miss Brand' && due[1].website === 'oldmiss.com'
    && due[2].source === 'wider-pool' && !!due[2].website && !!due[2].sells, due.slice(0, 4));
  ok('  a missed brand with no site on file is not retried (that would ask the AI)', !due.some((d) => d.brand === 'No Site Brand'), due.map((d) => d.brand));
  ok('  the pool brands come from different segments, not one', new Set(due.filter((d) => d.source === 'wider-pool').map((d) => d.segment)).size >= 3, due.map((d) => d.segment));
  let identified = [], looked = [];
  const deps = {
    identify: async (b) => { identified.push(b); return { found: true, name: b, website: 'proofshake.com', category: 'food' }; },
    hunterPeople: async (d) => { looked.push(d); return /maker 0x|oldmiss|proofshake|trailbrandaa/.test(d) || /0x0\.com$/.test(d) || d === 'oldmiss.com' || d === 'proofshake.com'
      ? { found: true, emails: [{ email: 'cfo@' + d, type: 'personal', firstName: 'Fin', lastName: 'Ance', position: 'Chief Financial Officer', confidence: 99 },
        { email: 'jo@' + d, type: 'personal', firstName: 'Jo', lastName: 'Smith', position: 'Partnerships Manager', confidence: 90 }] } : null; },
    verify: async ({ person, cand }) => ({ ok: true, ladder: { tiers: [{ tier: 1, rows: [{ name: person.name, title: person.title, email: 'jo@' + cand.website.replace('https://', ''), emailVerify: { pass: true } }] }] } }),
  };
  const r = await B.build(P, { limit: 6, deps });
  ok('a build tries all six and keeps the ones with a marketing person', r.tried === 6 && r.verified >= 3, r);
  ok('  the AI is asked only for the brand that came without a site', identified.length === 1 && identified[0] === 'Proof Shake Co', identified);
  ok('  the partnerships person is chosen, never finance', (await B.verified(P)).every((v) => v.contact_title === 'Partnerships Manager'), await B.verified(P));
  ok('  the result says how each source did', r.bySource['wider-pool'] && r.bySource['wider-pool'].tried === 4 && r.bySource['nil-deal'].tried === 2, r.bySource);
  const v = await B.verified(P);
  const wide = v.find((x) => x.source === 'wider-pool');
  ok('  a pool brand is stored with what it sells', wide && !!wide.sells && !!wide.segment && !!wide.category, wide);
  ok('  a brand tried the new way is not due again', !(await B.due(P, 50)).some((d) => d.brand === 'Old Miss Brand'));
  const om = (await P.query(`SELECT status, method FROM brand_library WHERE brand_key = 'oldmissbrand'`)).rows[0];
  ok('  the old miss was reached the second time', om.status === 'verified' && om.method === 2, om);

  // ── THE NIGHT'S CREDITS COME FIRST ─────────────────────────────────────
  const acct = (left, reset) => ({ ok: true, resetDate: reset, credits: { used: 25000 - left, available: 25000, left } });
  ok('credits: plenty left, the build may spend', B.roomFrom(acct(22000, '2027-01-08'), '2026-12-21').ok === true, B.roomFrom(acct(22000, '2027-01-08'), '2026-12-21'));
  const tight = B.roomFrom(acct(9000, '2027-01-08'), '2026-12-21');
  ok('  under the nightly keep for the nights left, it may not', tight.ok === false && tight.nights === 18 && tight.keep === 18 * B.NIGHT_KEEP && /kept for the 18 night/.test(tight.why), tight);
  ok('  an account that cannot be read spends nothing', B.roomFrom({ ok: false }, '2026-12-21').ok === false);
  const stopped = await B.build(P, { limit: 5, deps, room: async () => tight });
  ok('  a build stops before the first brand when the night needs the credits', stopped.tried === 0 && stopped.stoppedFor === 'night-credits', stopped);

  // ── THE MARKETING SEARCH ───────────────────────────────────────────────
  let url = null;
  await H.findDomainEmails('swiftpaddle.com', { marketing: true, fetchImpl: async (u) => { url = String(u); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: { emails: [] } }) }; } });
  ok('the lead search asks Hunter for marketing and communications people with a name and a title', /department=marketing%2Ccommunication/.test(url) && /type=personal/.test(url) && /required_field=full_name%2Cposition/.test(url) && !/seniority=/.test(url), url);

  // ── THE LIBRARY OFFERS THEM, HONESTLY ──────────────────────────────────
  const A = { sport: 'Football', instagram: 5000 };
  const c1 = await L.candidates(P, { agentId: 'agent1', athleteId: 'ath1', athlete: A, limit: 40 });
  const w1 = c1.find((x) => x.sells && !x.signingEvidence);
  ok('the library offers a pool brand with its person and what it sells', w1 && w1.knownPerson.name === 'Jo Smith' && /^https:\/\//.test(w1.website) && w1.pool === 'library', c1.slice(0, 3));
  ok('  and never says it has worked with athletes', w1 && /^A brand that sells /.test(w1.why) && !/worked with athletes/.test(w1.why), w1 && w1.why);
  const proof = c1.find((x) => x.brand_name === 'Proof Shake Co');
  ok('  a brand with proof still says so, and goes first', proof && /worked with athletes/.test(proof.why) && Array.isArray(proof.signingEvidence) && c1[0].brand_name === 'Proof Shake Co', c1[0]);
  const c2 = await L.candidates(P, { agentId: 'agent1', athleteId: 'ath2', athlete: A, limit: 40 });
  const order = (c) => c.filter((x) => !x.signingEvidence).map((x) => x.brand_name).join('|');
  ok('  two athletes are handed the pool brands in different orders', c1.length === c2.length && order(c1) !== order(c2), [order(c1).slice(0, 80), order(c2).slice(0, 80)]);
  await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, state) VALUES ('agent1','ath9',1,$1,$2,'email','queued')`, [w1.brand_name, w1.brand_key]);
  ok('  never a brand the agent already holds; another agent still gets it', !(await L.candidates(P, { agentId: 'agent1', athleteId: 'ath1', athlete: A, limit: 40 })).some((x) => x.brand_name === w1.brand_name)
    && (await L.candidates(P, { agentId: 'agent2', athleteId: 'ath1', athlete: A, limit: 40 })).some((x) => x.brand_name === w1.brand_name));

  // ── THE FIT CHECK NO LONGER REFUSES THEM ───────────────────────────────
  const fit = Fit.build(w1, { sport: 'Football', instagram: 5000 }, {});
  ok('a brand with no athlete deal on record is pitched on what it sells', Fit.researched(fit) && fit.lines.length === 1 && fit.lines[0] === 'Sells ' + w1.sells && fit.kinds.join() === 'category', fit);
  ok('  the pitch line claims nothing about athletes', !/athlete|signed|program|partner/i.test(fit.lines[0]), fit.lines);
  ok('  and the card tells the agent there is no athlete deal on record', /No athlete deal on record/.test(fit.reasons[0]) && /company listing/.test(fit.reasons[0]), fit.reasons);
  const fitP = Fit.build({ ...proof, sells: 'food and drinks' }, { sport: 'Football', instagram: 5000 }, {});
  ok('  a brand with proof is pitched on the proof, not on what it sells', Fit.researched(fitP) && !fitP.kinds.includes('category') && /^Signed /.test(fitP.lines[0]), fitP);
  ok('  a brand with neither is still refused', !Fit.researched(Fit.build({ brand_name: 'Mystery Co' }, { sport: 'Football' }, {})));
  const PW = require(REPO + 'server/services/pitchWriter');
  const chk = PW.checkEvidence('Hi Jo, I saw that Swift Paddle sells sporting goods and athletic gear, and I represent a quarterback who would wear it well.', ['Sells sporting goods and athletic gear'], 1);
  ok('  the writer\'s own check accepts a pitch that states the line', chk.ok && chk.used === 1, chk);

  // ── JUDGEMENT: THE BRAND HAS TO SUIT THE ATHLETE ───────────────────────
  const AM = require(REPO + 'server/services/athleteMarkets');
  const PF = require(REPO + 'server/services/poorFit');
  const glow = { brand_name: 'Glow Lab', category: 'cosmetics and beauty', sells: 'cosmetics and beauty products', segment: 'cosmetics' };
  ok('a beauty brand is never offered to a male athlete', /male athlete/.test(AM.refuse({ sport: 'Basketball', gender: 'Male' }, glow)) && !!AM.refuse({ sport: 'Football' }, glow));
  ok('  nor to an athlete whose record does not say', /does not say/.test(AM.refuse({ sport: 'Basketball' }, glow)));
  ok('  it is offered to a woman', AM.refuse({ sport: "Women's Basketball" }, glow) === null && AM.refuse({ sport: 'Soccer', gender: 'female' }, glow) === null);
  ok('  the night\'s own fit screen says the same for a basketball player', !!PF.reason({ name: 'Glow Lab', category: 'cosmetics and beauty', lane: 'national', sport: 'Basketball' })
    && PF.reason({ name: 'Glow Lab', category: 'cosmetics and beauty', lane: 'national', sport: "Women's Basketball" }) === null);
  ok('a brand built around another sport is not offered', /another sport/.test(AM.refuse({ sport: 'Football' }, { brand_name: 'Fairway Golf Co', segment: 'sporting-goods' }))
    && AM.refuse({ sport: "Men's Golf" }, { brand_name: 'Fairway Golf Co', segment: 'sporting-goods' }) === null);
  ok("  a women's brand is not offered to a man, nor a men's brand to a woman", !!AM.refuse({ sport: 'Football' }, { brand_name: "Luna Women's Apparel" }) && !!AM.refuse({ sport: 'Softball' }, { brand_name: 'Iron Beard Co' }));
  ok('the athlete is studied: their own sport, then what their record points to, then the rest',
    AM.score({ sport: 'Golf' }, { brand_name: 'Fairway Golf Co', segment: 'sporting-goods' }) > AM.score({ sport: 'Golf' }, { brand_name: 'Trail Gear', segment: 'sporting-goods' })
    && AM.score({ sport: 'Football', contentNiche: 'gaming and streaming' }, { brand_name: 'Pixel Forge', segment: 'gaming' }) > AM.score({ sport: 'Football' }, { brand_name: 'Pixel Forge', segment: 'gaming' })
    && AM.score({ sport: 'Football' }, { brand_name: 'Peak Fuel', segment: 'fitness' }) > AM.score({ sport: 'Football' }, { brand_name: 'Shelf Co', segment: 'consumer-goods' }));
  await P.query(`INSERT INTO brand_library (brand_key, brand_name, website, category, contact_name, contact_title, email, status, source, verified_at, sells, segment, method)
    VALUES ('glowlab', 'Glow Lab', 'glowlab.com', 'cosmetics and beauty', 'Ava Lee', 'Marketing Manager', 'ava@glowlab.com', 'verified', 'wider-pool', NOW(), 'cosmetics and beauty products', 'cosmetics', 2),
           ('fairwaygolfco', 'Fairway Golf Co', 'fairwaygolf.com', 'sporting goods', 'Sam Roe', 'Brand Manager', 'sam@fairwaygolf.com', 'verified', 'wider-pool', NOW(), 'sporting goods and athletic gear', 'sporting-goods', 2)`);
  const man = await L.candidates(P, { agentId: 'agent7', athleteId: 'm1', athlete: { sport: 'Basketball', gender: 'male' }, limit: 40 });
  const woman = await L.candidates(P, { agentId: 'agent7', athleteId: 'w1', athlete: { sport: "Women's Golf" }, limit: 40 });
  ok('the library hands a male basketball player no beauty brand and no golf brand', !man.some((x) => /Glow Lab|Fairway Golf/.test(x.brand_name)) && man.length > 0, man.map((x) => x.brand_name).slice(0, 6));
  ok("  and a women's golfer both, her own sport's brand ahead of the other pool brands", woman.some((x) => x.brand_name === 'Glow Lab')
    && woman.filter((x) => !x.signingEvidence)[0].brand_name === 'Fairway Golf Co', woman.map((x) => x.brand_name).slice(0, 6));

  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
