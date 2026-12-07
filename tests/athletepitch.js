'use strict';
// node tests/athletepitch.js
// Zane Hampton, Dec 1 2026: his own pitch for one athlete (Cameron Schmidt),
// the brands an athlete asked for pitched first, and the current season only.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AS = require('../server/services/agentScript');
const PW = require('../server/services/pitchWriter');
const PB = require('../server/services/proBrands');
let n = 0; const ok = (m, c, d) => { if (!c) { console.error('FAIL', m, d === undefined ? '' : JSON.stringify(d)); process.exit(1); } n++; };

const INTRO = "I am the Head of Marketing at KMM Sports Borchetta Entertainment. We are the sports division of Big Machine (Riley Green's Label). We represent the most viral basketball creator on the internet right now: Cameron Schmidt (https://www.instagram.com/thecameronschmidt/). Cam posted a video recently that has over 100 MILLION views (Video (https://www.instagram.com/reel/DfalSTXhaXN/)), and in the last 30 days, he has delivered over 150 MILLION views.";
const MIDDLE = '7 Brew is a dream partnership of his and I would love to discuss creative integration.';
const OUTRO = 'Cam recently partnered with Nike on a campaign and has a ton of travel coming up, but he is based in OKC. I would love to discuss a collaboration! Let me know if you would like to see his analytics.';
const CAM_SCRIPT = `Hi Taylor,\n\n${INTRO}\n\n${MIDDLE}\n\n${OUTRO}`;

const cam = { name: 'Cameron Schmidt', athleteType: 'pro', creator: true, position: 'Basketball content', city: 'Oklahoma City, OK',
  stats: '160,639,664 views across his content in the last 30 days.', notes: 'Recently partnered with Nike on a campaign.',
  athleteBrands: ['7 Brew', 'Chipotle'], pitchScript: CAM_SCRIPT };

// ── An athlete's own pitch ───────────────────────────────────────────────────
ok("an athlete's own pitch is read", AS.forAthlete(cam) === AS.clean(CAM_SCRIPT));
ok('no pitch, or too short, is none', AS.forAthlete({}) === null && AS.forAthlete({ pitchScript: 'Hi there' }) === null);
const f = AS.frame(CAM_SCRIPT);
ok("Cam's pitch is read as opening, middle, close", f && f.intro === INTRO && f.body === MIDDLE && f.outro === OUTRO, f);
ok('Zane\'s view counts are not read as a price', !PW.containsPrice(CAM_SCRIPT, {}), PW.containsPrice(CAM_SCRIPT, {}));

// ── The current season ───────────────────────────────────────────────────────
const evan = 'Class of 2028. 1,227 receiving yards through 10 games in 2026. Had 900 yards in 2025. Ranked the No. 1 football player in New Mexico.';
const cur = PW.currentSeasonOnly(evan, '2026-12-01');
ok('last season is dropped', !/2025|900/.test(cur), cur);
ok('the class year, this season and the undated facts stay', /Class of 2028/.test(cur) && /1,227/.test(cur) && /No\. 1/.test(cur), cur);
const pin = 'Back with the New York Giants in 2026. Started all 16 games in 2023 and in 2024, with 85 tackles each season. Drafted by the New York Jets in 2021.';
ok('a pro with no 2026 numbers keeps his earlier seasons', PW.currentSeasonOnly(pin, '2026-12-01') === pin, PW.currentSeasonOnly(pin, '2026-12-01'));
ok('a career line stays when an old season goes', /Drafted/.test(PW.currentSeasonOnly('1,227 yards in 2026. 900 yards in 2025. Drafted in 2021 class rankings.', '2026-12-01')) && !/900/.test(PW.currentSeasonOnly('1,227 yards in 2026. 900 yards in 2025.', '2026-12-01')));
ok('one season on file is left alone', PW.currentSeasonOnly('Class of 2028. 1,227 yards in 2026.', '2026-12-01') === 'Class of 2028. 1,227 yards in 2026.');

// ── Brands the athlete asked for ─────────────────────────────────────────────
ok('7 Brew is one Cam asked for', PW.businessIsAsked(cam, '7 Brew Coffee') && PW.businessIsAsked(cam, '7 Brew'));
ok('Starbucks is not', !PW.businessIsAsked(cam, 'Starbucks'));
const list = PB.fromAgent({ athleteBrands: '7 Brew, Chipotle', targetBrands: ['Gatorade'] });
ok("the athlete's brands come first, then the agent's", list.map((x) => x.brand).join('|') === '7 Brew|Chipotle|Gatorade' && list[0].source === 'athlete' && list[2].source === 'agent', list);
ok('"7 Brew" is coffee, not alcohol', !PB.BLOCKED.test('7 Brew') && PB.BLOCKED.test('Sierra Nevada Brewing'));

(async () => {
  const t = await PB.targetsFor({ name: 'X', athleteBrands: ['7 Brew', 'Big Creek Brewery'] }, {
    oneShot: async () => JSON.stringify([{ brand: 'Lagunitas Brewing', why: 'test' }, { brand: 'Dutch Bros', why: 'coffee' }]) });
  const names = t.map((x) => x.brand_name);
  ok('7 Brew is pitched, a brewery never is, even one named', names.includes('7 Brew') && !names.includes('Big Creek Brewery') && !names.includes('Lagunitas Brewing') && names.includes('Dutch Bros'), names);

  // ── The pitch, written around Zane's words ────────────────────────────────
  let calls = 0, seen = '';
  const one = (bodies) => async (prompt) => { seen = prompt; return JSON.stringify({ angle: 'a', angleKey: 'a', ask: 'a', confidence: 'strong', evidenceUsed: 0, body: bodies[Math.min(calls++, bodies.length - 1)] }); };
  const seven = { name: '7 Brew', category: 'coffee', ownerName: 'Taylor Reed', greetFirstName: 'Taylor', isLocal: false };
  const r = await PW.writePitch({ athlete: cam, business: seven, agentFirstName: 'Zane', agentScript: AS.forAthlete(cam), channel: 'email' }, { oneShot: one([MIDDLE]) });
  ok('a one-line middle passes when Zane\'s middle is one line', r.skipped === false && calls === 1, r);
  const p = r.message.split('\n\n');
  ok("Zane's opening and close, word for word", p[0] === 'Hi Taylor,' && p[1] === INTRO && p[2] === MIDDLE && p[3] === OUTRO && p[4] === 'Zane', p);
  ok('the model is told the opening already introduces Cam', /already introduces the athlete/.test(seen) && !/I am reaching out because our \.\.\./.test(seen));
  ok('the model is shown the brands Cam asked for', /has asked to work with: 7 Brew, Chipotle/.test(seen));

  calls = 0;
  const star = { name: 'Starbucks', category: 'coffee', ownerName: 'Taylor Reed', greetFirstName: 'Taylor', isLocal: false };
  const fine = 'We think Cam would be a great fit to represent Starbucks and I would love to discuss creative integration.';
  const r2 = await PW.writePitch({ athlete: cam, business: star, agentFirstName: 'Zane', agentScript: AS.forAthlete(cam), channel: 'email' },
    { oneShot: one(['Starbucks is a dream partnership of his and I would love to discuss creative integration.', fine]) });
  ok('"dream partnership" for a brand Cam never named is sent back', r2.skipped === false && r2.retried === true
    && /never named this brand/.test((r2.firstProblems || []).join(';')) && r2.message.includes(fine), r2);

  // ── Wiring ────────────────────────────────────────────────────────────────
  const root = path.join(__dirname, '..');
  const q = fs.readFileSync(path.join(root, 'server/jobs/outreachQueue.js'), 'utf8');
  ok("the nightly writer uses the athlete's pitch ahead of the agent's", (q.match(/agentScript'\)\.scriptFor\(pool, agentId, ctx\.athleteRow\)/g) || []).length === 2);
  ok('and passes the brands the athlete asked for', (q.match(/athleteBrands: \(ctx\.athleteRow && ctx\.athleteRow\.athleteBrands\)/g) || []).length === 2);
  const rw = fs.readFileSync(path.join(root, 'server/services/scriptRewrite.js'), 'utf8');
  ok("waiting drafts are rewritten in the athlete's own pitch", /AS\.forAthlete\(a\.row\) \|\| agentWide/.test(rw));
  const idx = fs.readFileSync(path.join(root, 'server/index.js'), 'utf8');
  ok("saving an athlete's pitch rewrites that athlete's waiting drafts", /rewriteWaitingInScript\(store\.pool, _agent, \{\}, \{ athleteId: _ath \}\)/.test(idx));
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  ok('the athlete form has the brand lists and the pitch', /id="a_athletebrands"/.test(html) && /id="a_targetbrands"/.test(html) && /id="a_pitchscript"/.test(html));

  const fr = { intro: 'Intro line here for the test.', body: 'body [Athlete]', outro: 'Close line for the test.' };
  const eli = { name: 'Elijah Thomas', school: 'Oklahoma', sport: 'Football' };
  ok('a business the agent chose is not skipped for lack of a connection', /Do not skip it/.test(PW.framedPrompt({ athlete: eli, business: { name: 'Boomarang Diner', agentNamed: true } }, fr))
    && /return instead/.test(PW.framedPrompt({ athlete: eli, business: { name: 'Other Diner' } }, fr)));
  ok('the nightly writer tells it which businesses the agent chose', (q.match(/agentNamed: !!cand\.agentTarget/g) || []).length === 2);
  const PF = require('../server/services/poorFit');
  for (const nm of ['Proclinix Sports Physical Therapy & Chiropractic', 'Metro SportsMed', 'Houston Methodist Sports Medicine', 'Sterling Ridge Orthopaedics & Sports Medicine'])
    ok(nm + ' is not offered', !!PF.reason({ name: nm, category: 'health', lane: 'local', sport: 'football' }), nm);
  ok('a gym is still offered', !PF.reason({ name: 'Ethos Training Systems', category: 'gym', lane: 'local', sport: 'football' }));
  const pinA = { name: 'Jason Pinnock', stats: 'Started all 16 games for the Giants in the 2023 and 2024 seasons.' };
  for (const line of ['He has an established interest in physical therapy and recovery.', 'He is an active presence in the Houston market.', 'He started all 16 games in each of the past two seasons.'])
    ok('sent back: ' + line, PW.uncheckedClaims(line, pinA).length === 1, PW.uncheckedClaims(line, pinA));
  ok('his record itself passes', PW.uncheckedClaims('He started all 16 games for the Giants in the 2023 and 2024 seasons.', pinA).length === 0);
  // Dec 2 2026: Montorie Foster Jr.
  const mont = { name: 'Montorie Foster Jr.', notes: 'Licensed real estate agent. Super Bowl LX champion.' };
  const lic = 'I am reaching out because our Seattle Seahawks Wide Receiver, Montorie Foster Jr., is a licensed real estate agent. We think he would be a great fit to represent X.';
  const pr = (brand, cat) => PW.framedBodyProblems(lic.replace('X', brand), { athlete: mont, business: { name: brand, category: cat } }, fr).join(';');
  ok('the license belongs in the Redfin pitch', !/real estate license/.test(pr('Redfin', 'realestate')) && !/real estate license/.test(pr('Realtor.com', null)), pr('Redfin', 'realestate'));
  ok('not in the New Balance pitch', /his real estate license, which has nothing to do with New Balance/.test(pr('New Balance', 'apparel')), pr('New Balance', 'apparel'));
  ok('"no active endorsement partnerships on file" is sent back', /on file/.test(PW.framedBodyProblems('Montorie Foster Jr. is a Super Bowl LX champion. He currently has no active endorsement partnerships on file, which means New Balance would have his full focus.', { athlete: mont, business: { name: 'New Balance' } }, fr).join(';')));
  ok('a design-build firm is not offered', !!PF.reason({ name: 'Schulte Design Build', lane: 'local', sport: 'football' }) && !!PF.reason({ name: 'Ace Roofing', lane: 'local', sport: 'football' }));
  // Dec 2 2026: Cameron Schmidt was handed the same seven brands every night.
  let asked = '';
  const fresh = await PB.targetsFor({ name: 'Cameron Schmidt', creator: true }, { skip: ['Gatorade'], tried: ['wilson', 'spalding'],
    oneShot: async (p) => { asked = p; return JSON.stringify([{ brand: 'Wilson', why: 'x' }, { brand: 'Spalding', why: 'x' }, { brand: 'Chipotle', why: 'x' }]); } });
  ok('the picker is told what was already tried', /ALREADY TRIED FOR THIS ATHLETE/.test(asked) && /wilson/.test(asked) && /Gatorade/.test(asked), asked.slice(-200));
  ok('and a brand tried lately is not handed back', fresh.map((x) => x.brand_name).join('|') === 'Chipotle', fresh);
  const named = await PB.targetsFor({ name: 'Cooper', targetBrands: ['Lucchese'] }, { tried: ['lucchese'], oneShot: async () => '[]' });
  ok('a brand the agent named is still tried', named.length === 1 && named[0].brand_name === 'Lucchese');
  ok('when the first batch is spent, the fill asks for more before the generic pool', /const more = \(await moreNationalBrands\(\[\.\.\.knownBrands\]\)\)/.test(q));
  ok('"is a Huckberry fanatic" is sent back', PW.uncheckedClaims('Cooper McDonald is a Huckberry fanatic.', { name: 'Cooper McDonald' }).length === 1);
  // Dec 2 2026: Jamond's pitches were signed "Jamond" and then his signature.
  const SIG = require('../server/services/signature');
  const jsig = SIG.signatureOf({ signature_text: 'Jamond DuBose\nTrue Path Management\n555-0100' });
  ok('one sign-off when the signature opens with the name', SIG.appendText('Hi Amber,\n\nDo you have time this week?\n\nJamond', jsig) === 'Hi Amber,\n\nDo you have time this week?\n\nJamond DuBose\nTrue Path Management\n555-0100');
  ok('a signature that does not open with the name keeps the sign-off', /Zane\n\nKMM Sports/.test(SIG.appendText('Hi,\n\nText.\n\nZane', SIG.signatureOf({ signature_text: 'KMM Sports\n555' }))));
  ok('an approved email waiting to send can be pulled back, a sent one never', /app\.post\('\/api\/agent\/closer\/pull\/:id'/.test(idx) && /status = 'approved' AND sent_at IS NULL AND cadence_stopped_at IS NULL/.test(idx));
  ok('and the release skips anything stopped', /status = 'approved' AND sent_at IS NULL AND cadence_stopped_at IS NULL/.test(fs.readFileSync(path.join(root, 'server/jobs/closerRelease.js'), 'utf8')));
  // Dec 2 2026: "We should never be going back to 2 years ago."
  ok('a 2024 line never reaches the writer in 2026', PW.dropOldSeasons('Named to the 2024 All-Rookie Team. Joined the 49ers in 2026. 1,052 career return yards.', '2026-12-02') === 'Joined the 49ers in 2026. 1,052 career return yards.');
  ok('last season and a class year stay', PW.dropOldSeasons('Class of 2028. 900 yards in 2025.', '2026-12-02') === 'Class of 2028. 900 yards in 2025.');
  ok('a pitch naming 2024 is sent back', /cites 2024/.test(PW.framedBodyProblems('I am reaching out because our 49ers returner, Brandon Codrington, made the 2024 All-Rookie Team. We think Brandon would be a great fit to represent Lids.', { athlete: { name: 'Brandon Codrington' }, business: { name: 'Lids' } }, fr).join(';')));
  // Dec 3 2026: one brand, one athlete, per agent.
  const q3 = fs.readFileSync(path.join(root, 'server/jobs/outreachQueue.js'), 'utf8');
  ok('a brand already pitched for another of the agent\'s athletes is skipped, on both paths', (q3.match(/await takenByAnotherAthlete\(cand\.brand_name\)/g) || []).length === 2
    && /l\.agent_id = \$1 AND l\.athlete_id <> \$2/.test(q3) && /cand\.agentTarget \? null : await takenByAnotherAthlete/.test(q3));
  ok('and the brand picker is told not to suggest it', /const _triedAll = async \(\) => \[\.\.\.\(await _recentlyTried\(\)\), \.\.\.\(await _othersBrands\(\)\)/.test(q3) && (q3.match(/tried: await _triedAll\(\)/g) || []).length === 3);
  console.log(`athletepitch: ${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
