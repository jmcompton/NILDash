'use strict';
// node tests/scriptframe.js
// An agent's script with a fixed opening and close: those words reach the
// business exactly as written, and only the middle is written per athlete.
const assert = require('assert');
const AS = require('../server/services/agentScript');
const PW = require('../server/services/pitchWriter');
let n = 0; const ok = (m, c, d) => { if (!c) { console.error('FAIL', m, d === undefined ? '' : JSON.stringify(d)); process.exit(1); } n++; };

const INTRO = "I am the Head of Marketing at KMM Sports Borchetta Entertainment. We are the sports division of Big Machine (Riley Green's Label).";
const OUTRO = 'I would love to jump on a call and discuss some ideas. Do you have time this week?';
const SCRIPT = `Hi [Owner],\n\n${INTRO}\n\nI am reaching out because our [Team or School] [Position], [Athlete], is a [Business] fanatic. [Athlete] already has season-long partnerships with [current partners]. [Athlete] is widely known as [what they are known for] and does an incredible job representing the brands he's partnered with.\n\n${OUTRO}`;

const f = AS.frame(SCRIPT);
ok('the script is read as opening, middle, close', f && f.intro === INTRO && f.outro === OUTRO && /\[Athlete\]/.test(f.body), f);
ok('a one-paragraph script has no frame', AS.frame('Hi [Owner], I represent [Athlete] and would love to talk about [Business]. Open to a call?') === null);
ok('a blank in the opening means it is not fixed', AS.frame(`Hi,\n\nI rep [Athlete] at KMM Sports, a real agency.\n\nMiddle here about them.\n\n${OUTRO}`) === null);
ok('no script, no frame', AS.frame('') === null && AS.frame(null) === null);

const cooper = { name: 'Cooper McDonald', sport: 'Football', position: 'Linebacker', athleteType: 'pro', team: 'Kansas City Chiefs', city: 'Kansas City, MO',
  stats: 'Year 2 with the Chiefs. Made the 53-man roster in 2025 as an undrafted rookie.',
  notes: 'Known as "Thor". Current season-long partners: Wrangler, Oliver Cabell, Sitka.' };
const biz = { name: "Joe's KC BBQ", category: 'restaurant', ownerName: 'Kelsey Smith', greetFirstName: 'Kelsey' };
const GOOD = 'I am reaching out because our Kansas City Chiefs linebacker, Cooper McDonald, would be a natural fit for a Kansas City institution like yours. Cooper already has season-long partnerships with Wrangler, Oliver Cabell, and Sitka. Cooper is widely known as "Thor" and does an incredible job representing the brands Cooper has partnered with.';

(async () => {
  let calls = 0, seenPrompt = '', seenSystem = '';
  const one = (bodies) => async (prompt, system) => { seenPrompt = prompt; seenSystem = system; return JSON.stringify({ angle: 'a Chiefs linebacker and a KC institution', angleKey: 'kc-institution', ask: 'an appearance day', confidence: 'strong', evidenceUsed: 0, body: bodies[Math.min(calls++, bodies.length - 1)] }); };

  const r = await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: SCRIPT, channel: 'email' }, { oneShot: one([GOOD]) });
  ok('a pitch is written', r && r.skipped === false && r.framed === true, r);
  const paras = r.message.split('\n\n');
  ok('it opens "Hi Kelsey,"', paras[0] === 'Hi Kelsey,', paras[0]);
  ok("the agent's opening, word for word", paras[1] === INTRO, paras[1]);
  ok('the middle is about this athlete', paras[2] === GOOD);
  ok("the agent's close, word for word", paras[3] === OUTRO, paras[3]);
  ok('signed with the agent\'s first name', paras[4] === 'Zane' && paras.length === 5, paras);
  ok('one model call when the middle passes', calls === 1);
  ok('the model is shown the opening and close as already written, and told not to write them',
    seenPrompt.includes(INTRO) && seenPrompt.includes(OUTRO) && /do not repeat it/.test(seenPrompt) && /never write a greeting/i.test(seenSystem));
  ok('the model is told a fan claim needs the record', /fan or a customer of this business ONLY if THE ATHLETE block says so/.test(seenSystem));

  calls = 0;
  const bad = 'I am reaching out because our Kansas City Chiefs linebacker, Cooper McDonald, would love to partner for $500 a post! Would you be open to it?';
  const r2 = await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: SCRIPT, channel: 'email' }, { oneShot: one([bad, GOOD]) });
  ok('a middle with a price, a question and an exclamation mark is sent back once and fixed', r2.skipped === false && r2.retried === true && calls === 2 && r2.message.includes(GOOD), r2);

  calls = 0;
  const r3 = await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: SCRIPT, channel: 'email' }, { oneShot: one([bad, bad]) });
  ok('twice wrong: no card, and the reason says why', r3.skipped === true && r3.lintFailed === true && /middle of the agent's script/.test(r3.reason), r3);

  calls = 0;
  const shout = 'I am reaching out because our Kansas City Chiefs linebacker, Cooper McDonald, is a FANATIC about great barbecue in this city. Cooper is widely known as "Thor" around the team.';
  const r4 = await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: SCRIPT, channel: 'email' }, { oneShot: one([shout, GOOD]) });
  ok('an all-capitals word is sent back', r4.retried === true && /all-capitals/.test((r4.firstProblems || []).join(';')), r4.firstProblems);

  calls = 0;
  const plain = await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: 'Hi [Owner], I represent [Athlete] and think [Business] is a fit. Would you be open to a quick call?', channel: 'email' },
    { oneShot: async () => JSON.stringify({ skip: true, reason: 'test' }) });
  ok('a script with no fixed opening and close still goes the old way', plain.skipped === true && plain.reason === 'test');

  ok('the skip from the model is honoured', (await PW.writePitch({ athlete: cooper, business: biz, agentFirstName: 'Zane', agentScript: SCRIPT }, { oneShot: async () => '{"skip":true,"reason":"nothing connects them"}' })).reason === 'nothing connects them');
  ok('no agent name, no card', (await PW.writePitch({ athlete: cooper, business: biz, agentScript: SCRIPT }, { oneShot: async () => '{}' })).noAgentName === true);
  console.log(`scriptframe: ${n} passed`);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
// A high school athlete's market is their hometown (services/athleteRecord).
{
  const AR = require('../server/services/athleteRecord');
  const hs = AR.resolveAthlete({ id: 'x', data: { name: 'Evan Nanez', sport: 'Football', school: 'Cleveland High School', hometown: 'Rio Rancho, NM' } }, { schoolLocation: () => ({ city: 'Cleveland', state: 'OH' }) });
  assert.ok(hs.hasLocalMarket && /Rio Rancho/.test(hs.market) && hs.marketSource === 'high-school-hometown', 'high school: hometown is the market');
  const col = AR.resolveAthlete({ id: 'y', data: { name: 'A B', sport: 'Football', school: 'University of Oregon', hometown: 'Columbia, SC' } }, { schoolLocation: () => ({ city: 'Eugene', state: 'OR' }) });
  assert.ok(/Eugene/.test(col.market), 'college: the school town, as before');
  const bare = AR.resolveAthlete({ id: 'z', data: { name: 'A B', sport: 'Football', school: 'Yukon High School', hometown: 'Yukon' } }, { schoolLocation: () => null });
  assert.ok(!bare.hasLocalMarket, 'a hometown with no state is not guessed');
}
// Partners the agent named reach the writer by name (pitchWriter.describeAthlete).
{
  const d = PW.describeAthlete({ name: 'Cooper McDonald', sport: 'Football', position: 'Linebacker', athleteType: 'pro', team: 'Kansas City Chiefs', city: 'Kansas City, MO',
    partnerships: [{ brand: 'Wrangler' }, { brand: 'Oliver Cabell' }, { brand: 'Sitka' }] });
  assert.ok(/Current partners, named by the agent: Wrangler, Oliver Cabell, Sitka\./.test(d) && !/NONE on file/.test(d), 'named partners replace "none on file"');
  const none = PW.describeAthlete({ name: 'A B', sport: 'Football', school: 'Auburn University' });
  assert.ok(/NONE on file/.test(none), 'with none named, the old line');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/index.js'), 'utf8');
  assert.ok(/rewriteWaitingInScript\(store\.pool, _aid\)/.test(src), 'saving a script rewrites the drafts already waiting');
}
