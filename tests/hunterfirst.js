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
  // ── THE BUSINESS'S OWN WEBSITE FIRST (Dec 16 2026) ──
  let hunterAsked = 0;
  const hunter = async () => { hunterAsked++; return { emails: [em('sam@claritycoffee.com', 'Sam', 'Ray', 'Owner')] }; };
  const site = (se) => async () => se;
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'jo@claritycoffee.com', personalSourceUrl: 'https://claritycoffee.com/about', people: [{ name: 'Jo Lee', title: 'Owner', sourceUrl: 'https://claritycoffee.com/about' }] }) });
  ok('the site names the owner and publishes her address: a hit, and Hunter is never asked', c.result === 'hit' && c.from === 'website' && c.person.email === 'jo@claritycoffee.com' && hunterAsked === 0, { c, hunterAsked });
  ok('  shaped like a contacts result, marked as from the website', c.out.via === 'site-first' && c.out.contacts[0].emailSource === 'website', c.out);
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'mike@claritycoffee.com', people: [{ name: 'Jo Lee', title: 'Owner' }] }) });
  ok('an address that is not the named owner\'s: Hunter is asked as before', c.result === 'hit' && c.from !== 'website' && hunterAsked === 1, { c, hunterAsked });
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'jo@claritycoffee.com', people: [{ name: 'Jo Lee', title: 'Barista' }] }) });
  ok('a barista on the site is not someone who says yes: Hunter is asked', hunterAsked === 1 && c.from !== 'website', { c, hunterAsked });
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'jo@gmail.com', people: [{ name: 'Jo Lee', title: 'Owner' }] }) });
  ok('an address off the business domain: Hunter is asked', hunterAsked === 1 && c.from !== 'website', { c, hunterAsked });
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'jo@claritycoffee.com', corporate: true, people: [{ name: 'Jo Lee', title: 'Owner' }] }) });
  ok('a corporate site: Hunter is asked', hunterAsked === 1 && c.from !== 'website', { c, hunterAsked });
  hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter, siteRead: async () => { throw new Error('timeout'); } });
  ok('a site that will not load: Hunter is asked', hunterAsked === 1 && c.result === 'hit', { c, hunterAsked });
  process.env.SITE_FIRST_ON = 'off'; hunterAsked = 0;
  c = await HF.classify({ brand: 'Clarity Coffee', website: 'claritycoffee.com' }, { peopleSearch: hunter,
    siteRead: site({ personalEmail: 'jo@claritycoffee.com', people: [{ name: 'Jo Lee', title: 'Owner' }] }) });
  ok('SITE_FIRST_ON=off asks Hunter first again', hunterAsked === 1 && c.from !== 'website', { c, hunterAsked });
  delete process.env.SITE_FIRST_ON;
  // ── PUBLISHED ON THE BUSINESS'S OWN SITE (Dec 17 2026) ──
  const GG = require('../server/services/greetingGuard');
  const pubHunter = async () => ({ emails: [{ email: 'elliot@jclicht.com', type: 'personal', confidence: 96, firstName: 'Elliot', lastName: 'Greenberg', position: 'Owner',
    sourceUrl: 'https://news.example.com/story', sourceUrls: ['https://news.example.com/story', 'https://www.jclicht.com/about'] }] });
  c = await HF.classify({ brand: 'JC Licht', website: 'jclicht.com' }, { peopleSearch: pubHunter });
  ok('Hunter saw the address on the business\'s own site: marked as the site\'s', c.result === 'hit' && c.person.sources.includes('site') && c.person.emailKind === 'published', c.person);
  ok('  and the greeting guard will open with that name', GG.greetableContacts([c.person]).length === 1, c.person);
  const offHunter = async () => ({ emails: [{ email: 'elliot@jclicht.com', type: 'personal', confidence: 96, firstName: 'Elliot', lastName: 'Greenberg', position: 'Owner',
    sourceUrl: 'https://news.example.com/story', sourceUrls: ['https://news.example.com/story'] }] });
  c = await HF.classify({ brand: 'JC Licht', website: 'jclicht.com' }, { peopleSearch: offHunter });
  ok('seen only on another site: a Hunter name, not greeted on its own', c.result === 'hit' && !c.person.sources.includes('site') && GG.greetableContacts([c.person]).length === 0, c.person);
  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})();
