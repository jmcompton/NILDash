'use strict';
// ── SOMEONE ELSE AT THE SAME BRAND, WHEN THE FIRST ADDRESS WILL NOT VERIFY ───
//   node tests/brandcontact.js
// JohnMark, Dec 7 2026: "we need to find someone in that business that we can
// get a confirmed email for. We do not want info."
const path = require('path');
const REPO = path.join(__dirname, '..') + path.sep;
const BC = require(REPO + 'server/services/brandContact');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 600) : '')); } };

(async () => {
  const cand = { brand_name: 'Shure', website: 'shure.com', agentTarget: true };
  const people = { emails: [
    { email: 'info@shure.com', type: 'generic', confidence: 99, firstName: null, lastName: null, position: null },
    { email: 'a@shure.com', type: 'personal', confidence: 95, firstName: 'Ana', lastName: 'Ruiz', position: 'Software Engineer' },
    { email: 'b@shure.com', type: 'personal', confidence: 90, firstName: 'Ben', lastName: 'Cole', position: 'Influencer Marketing Manager' },
    { email: 'c@shure.com', type: 'personal', confidence: 70, firstName: 'Cy', lastName: 'Dunn', position: 'Partnerships Lead' },
    { email: 'd@shure.com', type: 'personal', confidence: 60, firstName: 'Lisa', lastName: 'Hart', position: 'Marketing Director' },
    { email: 'e@shure.com', type: 'personal', confidence: 50, firstName: 'Ed', lastName: 'Poe', position: 'Marketing Intern' },
    { email: 'f@shure.com', type: 'personal', confidence: 97, firstName: 'Nick', lastName: 'Moda', position: 'Vice President of Sales' },
    { email: 'g@shure.com', type: 'personal', confidence: 96, firstName: 'Sam', lastName: 'Gale', position: 'CEO' },
  ] };
  const deps = { domainSearch: async () => people };
  const fail = (why, extra) => ({ ok: false, stage: 'email', why, fin: { finder: { domain: 'shure.com', ...(extra || {}) } } });

  const alts = await BC.otherPeople({ domain: 'shure.com', person: { name: 'Lisa Hart' }, cand, deps });
  ok('only named marketing, partnerships or influencer people are offered: no general inbox, no engineer, no intern, no sales VP or CEO, not the same person',
    alts.map((a) => a.name).join('|') === 'Ben Cole|Cy Dunn', alts.map((a) => a.name + ' / ' + a.title));

  let calls = [];
  let r = await BC.verifiedAddress({ person: { name: 'Lisa Hart', title: 'Marketing Director' }, cand, deps,
    _one: async (a) => { calls.push(a.person.name); return a.person.name === 'Cy Dunn' ? { ok: true, ladder: { tiers: [] }, fin: {} } : fail('no verified address for ' + a.person.name + ': no format verified'); } });
  ok('when the first address will not verify, the next person at the brand is tried, then the next', r.ok === true && calls.join('|') === 'Lisa Hart|Ben Cole|Cy Dunn', calls);
  ok('  and the pitch goes to the person whose address verified', r.alternate === true && r.person.name === 'Cy Dunn' && r.person.title === 'Partnerships Lead', r.person);

  calls = [];
  r = await BC.verifiedAddress({ person: { name: 'Lisa Hart', title: 'Marketing Director' }, cand, deps,
    _one: async (a) => { calls.push(a.person.name); return fail('no verified address: catch-all domain', { catchAll: true }); } });
  ok('a catch-all domain confirms nobody, so nobody else there is tried', r.ok === false && calls.length === 1, calls);

  calls = [];
  r = await BC.verifiedAddress({ person: { name: 'Lisa Hart', title: 'Marketing Director' }, cand, deps,
    _one: async (a) => { calls.push(a.person.name); return fail('no verified address for ' + a.person.name + ': no format verified'); } });
  ok('when nobody verifies the brand is still refused, and the reason names who was tried', r.ok === false && calls.length === 3 && /2 other people at the brand tried \(Ben Cole, Cy Dunn\), none verified/.test(r.why), r.why);

  calls = [];
  r = await BC.verifiedAddress({ person: { name: 'X Y', title: 'CFO' }, cand, deps, _one: async (a) => { calls.push(a.person.name); return { ok: false, stage: 'title', why: 'not a marketing contact' }; } });
  ok('a refusal for the title, or a fault on our side, does not start a search for others', r.ok === false && calls.length === 1);
  r = await BC.verifiedAddress({ person: { name: 'Lisa Hart', title: 'Marketing Director' }, cand, deps, _one: async () => ({ ok: true, ladder: {}, fin: {} }) });
  ok('a first person who verifies is used as before', r.ok === true && !r.alternate);

  const fs = require('fs');
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the fill greets and writes to the person who verified', /if \(_mixContact\.alternate && _mixContact\.person\) \{[\s\S]{0,260}pperson = _mixContact\.person;/.test(q));
  ok('after the first fresh batch the fill asks for smaller social-media brands', /small: _moreBrandRounds >= 2/.test(q) && /_moreBrandRounds >= 4\) return \[\]/.test(q));
  // The small town that ran out (Dec 7 2026).
  ok('when every local source is spent, the fill goes to social-media brands before it gives up', /const _social = await socialFallback\(\);/.test(q) && /return libraryFallback\(\);/.test(q) && /_mix\.quota\.local -= openOwn; _mix\.backfill\.seats -= openBack; _mix\.quota\.social -= openSoc; _mix\.quota\.national \+= move;/.test(q) && /_mix\.tier = 'local_named'/.test(q));
  ok('  with the smaller-brand ask, and nothing pitched for another of the agent\'s athletes', /small: true, skip: \[\.\.\.held, \.\.\.knownBrands\], tried: await _triedAll\(\)/.test(q));
  ok('  never for a pro (who has brand seats already) or a high school athlete', /if \(!_mix \|\| _proAthlete \|\| dry \|\| _retrying \|\| _socialRounds >= SOCIAL_ROUNDS\) return \[\];/.test(q) && /high\\s\*school\|highschool/.test(q));
  ok('  and the brand cards it places are not retired the next night', /allowNational: true/.test(q));
  const PB = require(REPO + 'server/services/proBrands');
  let prompt = ''; await PB.targetsFor({ name: 'C', creator: true }, { small: true, oneShot: async (p) => { prompt = p; return '[]'; } });
  ok('  and that ask is for smaller brands that fit, not household names', /SMALLER social-media brands/.test(prompt) && !/must be nationally recognized/.test(prompt), prompt.slice(-300));

  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
