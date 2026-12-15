'use strict';
// No database, no network.   node tests/badfit.js
//
// THE BAD-FIT CHECK (Dec 15 2026). The week's misses, each of which passed
// every check we had: Inicio Coffee (California) for a New Mexico player,
// McGovern Auto Group (Boston) for a Chicago one, KinderCare for a receiver, a
// Director of Claims at a tire chain, an insurer's head office. The reviewer
// that reads every finished pitch was shown only the business's name and type.
// Now it sees where the business is, how it was found and who the email is
// to, and sends back a pitch nobody there can say yes to, or a small local
// business in the wrong place.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
const fs = require('fs');
const PR = require(REPO + 'server/services/pitchReview.js');
const PF = require(REPO + 'server/services/poorFit.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };

OUT.push('-- what the reviewer is told --');
const p = PR.prompt({ athlete: { name: 'Evan Nanez', sport: 'Football', school: 'Cleveland High School', city: 'Rio Rancho, NM' },
  business: { name: 'Inicio Coffee', category: 'coffee_shop', address: '12 Main St, Fresno, CA 93721', lane: 'library', franchise: false, contactName: 'Hannah Lee', contactTitle: 'Owner' },
  message: 'Hi Hannah,\n\nA note.\n\nOpen to a quick call this week?\n\nZane' });
ok('the business\'s address', /Address: 12 Main St, Fresno, CA 93721/.test(p));
ok('how it was found', /Found as: a brand that has paid athletes before/.test(p));
ok('who the email is to', /Written to: Hannah Lee, Owner/.test(p));
ok('the athlete\'s market, to compare against', /Market: Rio Rancho, NM/.test(p));
const pc = PR.prompt({ athlete: { name: 'X' }, business: { name: 'Shop', franchise: true }, message: 'Hi' });
ok('a franchise location says so', /part of a franchise or chain/.test(pc));
const bare = PR.prompt({ athlete: { name: 'X' }, business: { name: 'Shop' }, message: 'Hi' });
ok('with nothing known, nothing is invented', !/Address:|Found as:|Written to:/.test(bare));

OUT.push('', '-- what it sends back --');
ok('6: nobody there can say yes', /6\. NOBODY THERE CAN SAY YES/.test(PR.SYSTEM) && /claims/.test(PR.SYSTEM) && /headquarters/.test(PR.SYSTEM) && /franchise location whose marketing is run by head office/.test(PR.SYSTEM));
ok('  an owner, a manager or a marketing person can', /An owner, founder, president, general manager, store or location manager, or a marketing, brand, partnerships or sponsorship person CAN say yes/.test(PR.SYSTEM));
ok('7: a small local business in the wrong place', /7\. WRONG PLACE/.test(PR.SYSTEM) && /different state from the athlete's school, team, market and hometown/.test(PR.SYSTEM));
ok('  an online brand that ships everywhere is not "wrong place"', /not an online brand that ships everywhere/.test(PR.SYSTEM));
ok('with no title or address it passes (no guessing)', /with no title, no address or no lane given, they pass/.test(PR.SYSTEM));
ok('the answer can name all seven', /"n": <1-7>/.test(PR.SYSTEM));
const back = PR.parse('{"ok": false, "n": 7, "why": "Inicio Coffee is a small shop in California; the athlete plays in New Mexico."}');
ok('a send-back is read', back && back.ok === false && back.n === 7 && /California/.test(back.why), back);
ok('a pass is read', PR.parse('{"ok": true}').ok === true);

OUT.push('', '-- the free rules, before anything is spent --');
ok('a corporate office is never offered', /corporate or regional office/.test(PF.reason({ name: 'Acme Insurance Corporate Headquarters' }) || ''));
ok('  a regional office too', /corporate or regional office/.test(PF.reason({ name: 'Fifth Third Bank Regional Office' }) || ''));
ok('KinderCare stays out', !!PF.reason({ name: 'KinderCare Learning Center' }));
ok('a coffee shop is fine', PF.reason({ name: 'Clarity Coffee', category: 'coffee' }) === null);

OUT.push('', '-- wiring --');
const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
ok('the night hands the reviewer the address, lane, chain flag and contact', /address: \(place && \(place\.address \|\| place\.formattedAddress\)\) \|\| null, lane: cand\.lane \|\| null,\s*franchise: !!\(out && out\.siteEmail && out\.siteEmail\.corporate\), contactName: _gr\.name \|\| null, contactTitle: _gr\.title \|\| null/.test(q));
ok('  a pitch sent back moves the night to the next business', /pitch = \{ skipped: true, reason: 'the reviewer sent it back: ' \+ _rv\.why, reviewer: true \}/.test(q));
const idx = fs.readFileSync(REPO + 'server/index.js', 'utf8');
ok('what was held is listed for the admin', /app\.get\('\/api\/admin\/held-fits'/.test(idx));

console.log(OUT.join('\n'));
console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
process.exit(F ? 1 : 0);
