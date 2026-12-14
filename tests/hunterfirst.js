'use strict';
// ── ASK HUNTER FIRST (Dec 14 2026) ──   node tests/hunterfirst.js
const HF = require('../server/services/hunterFirst');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
const em = (email, first, last, position, confidence = 92, type = 'personal') => ({ email, firstName: first, lastName: last, position, confidence, type });
const dep = (h) => ({ peopleSearch: async () => h });
(async () => {
  let c = await HF.classify({ brand: 'Clarity Coffee', website: 'https://www.claritycoffee.com/menu' },
    dep({ emails: [em('jo@claritycoffee.com', 'Jo', 'Lee', 'Barista'), em('sam@claritycoffee.com', 'Sam', 'Ray', 'Owner')], pattern: '{first}' }));
  ok('the owner with an address at the business is a hit', c.result === 'hit' && c.person.name === 'Sam Ray' && c.domain === 'claritycoffee.com', c);
  ok('  shaped like a contacts result the queue already reads', c.out && Array.isArray(c.out.contacts) && c.out.contacts[0].emailSource === 'hunter' && c.out.via === 'hunter-first', c.out);
  ok('  a barista is not someone who says yes', !c.out.contacts.some((x) => /Jo Lee/.test(x.name)), c.out.contacts);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, dep({ emails: [em('a@x.com', 'A', 'B', 'Marketing Manager'), em('c@x.com', 'C', 'D', 'Owner')] }));
  ok('owner ranks ahead of marketing', c.person.name === 'C D', c.person);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, dep({ emails: [em('a@x.com', 'A', 'B', 'Owner', 60)], pattern: '{first}.{last}' }));
  ok('low confidence is not a hit; a known pattern says run the ladder', c.result === 'pattern', c);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, dep({ emails: [em('a@gmail.com', 'A', 'B', 'Owner')] }));
  ok('an address off the business domain is not a hit', c.result === 'empty', c);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, dep({ emails: [em('info@x.com', null, null, null, 95, 'generic')] }));
  ok('an inbox with no person is not a hit', c.result === 'empty', c);
  c = await HF.classify({ brand: 'X', website: 'https://www.facebook.com/xcafe' }, dep(null));
  ok('a Facebook page is not the business domain', c.result === 'no-domain', c);
  c = await HF.classify({ brand: 'X', website: null }, dep(null));
  ok('no website: no-domain', c.result === 'no-domain', c);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, dep({ found: false, emails: [], fault: { reason: 'HTTP 502' } }));
  ok('a Hunter failure is an error, not empty', c.result === 'error', c);
  c = await HF.classify({ brand: 'X', website: 'x.com' }, { peopleSearch: async () => ({ emails: [em('a@x.com', 'A', 'B', 'Owner')] }), titleOk: () => false });
  ok('the agent title rule can still refuse', c.result === 'empty', c);
  // ── WHAT THE FIRST REPLAY TAUGHT ──
  for (const t of ['Director of Claims', 'Kitchen Manager', 'Vice President Team Coach', 'Director', 'Manager', 'IT Director']) ok(`"${t}" is not someone who says yes`, HF.rankOf(t) === null, HF.rankOf(t));
  for (const t of ['Owner', 'President', 'Digital Marketing Director', 'General Manager', 'VP of Marketing', 'Founder & CEO']) ok(`"${t}" is`, HF.rankOf(t) != null, t);
  c = await HF.classify({ brand: 'Buffalo Wild Wings', website: 'buffalowildwings.com' }, { peopleSearch: async () => ({ emails: [em('g@buffalowildwings.com', 'G', 'A', 'President')] }), corporate: () => 'chain domain' });
  ok('a chain\'s corporate domain is not a hit for a local location', c.result === 'corporate', c);
  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})();
