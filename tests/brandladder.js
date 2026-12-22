'use strict';
// Pitch a brand's contact ladder (services/hunterFirst.classifyRequested, Dec 21 2026):
// the right person first, then someone who can connect us, never nothing when Hunter knows someone.
const HF = require('../server/services/hunterFirst');
const DM = require('../server/services/dealMix');
let n = 0, fail = 0;
const ok = (c, m, g) => { n++; if (c) console.log('  ok  ', m); else { fail++; console.log('  FAIL', m, g === undefined ? '' : JSON.stringify(g)); } };
const P = (first, last, position, domain, confidence = 90) => ({ firstName: first, lastName: last, position, email: `${first}.${last}@${domain}`.toLowerCase(), type: 'personal', confidence });
(async () => {
  // Discover: the senior search gives a CFO and counsel; the marketing search has the person.
  const d1 = { marketingSearch: async (d) => ({ emails: [P('Ann', 'Lee', 'Senior Manager, Sponsorships', d)] }), peopleSearch: async (d) => ({ emails: [P('Bob', 'Cfo', 'Chief Financial Officer', d), P('Cal', 'Law', 'General Counsel', d)] }) };
  const r1 = await HF.classifyRequested({ brand: 'Discover', website: 'https://www.discover.com' }, d1);
  ok(r1.result === 'hit' && r1.person.name === 'Ann Lee' && !r1.connector, 'the marketing search finds the sponsorships person the senior search never would', r1);
  // No marketing person: someone who can connect us, communications first.
  const d2 = { marketingSearch: async () => ({ emails: [] }), peopleSearch: async (d) => ({ emails: [P('Dan', 'Dev', 'Software Engineer', d), P('Eve', 'Ops', 'Chief Operating Officer', d), P('Fay', 'Comms', 'Head of Events', d)] }) };
  const r2 = await HF.classifyRequested({ brand: 'Steel City', website: 'steelcity.com' }, d2);
  ok(r2.result === 'hit' && r2.connector === true && r2.person.connector === true && r2.person.name === 'Fay Comms', 'nobody right: the head of events can connect us (events before an executive)', r2.person);
  ok(!(r2.others || []).some((o) => /engineer/i.test(o.title)), '  an engineer is never the connector', r2.others);
  // The parent's domain when the brand's own has nobody.
  const d3 = { marketingSearch: async (d) => ({ emails: d === 'shamrockfoods.com' ? [P('Dan', 'Kubiak', 'Senior Brand Manager', d)] : [] }), peopleSearch: async () => ({ emails: [] }) };
  const r3 = await HF.classifyRequested({ brand: "Rockin' Protein", website: 'rockinprotein.com', altDomains: ['shamrockfoods.com'] }, d3);
  ok(r3.result === 'hit' && r3.domain === 'shamrockfoods.com' && r3.person.email === 'dan.kubiak@shamrockfoods.com', 'the parent company is asked when the brand has nobody', r3);
  // Hunter knows nobody: empty, not a made-up person.
  const r4 = await HF.classifyRequested({ brand: 'Nowhere', website: 'nowhere.com' }, { marketingSearch: async () => ({ emails: [], pattern: '{first}' }), peopleSearch: async () => ({ emails: [] }) });
  ok(r4.result === 'pattern' && !r4.person, 'nobody on record: no person is invented', r4);
  // A Hunter failure on one search does not stop the other.
  const r5 = await HF.classifyRequested({ brand: 'X', website: 'x.com' }, { marketingSearch: async () => { throw new Error('down'); }, peopleSearch: async (d) => ({ emails: [P('Gus', 'Owner', 'Founder', d)] }) });
  ok(r5.result === 'hit' && r5.person.name === 'Gus Owner' && !r5.connector, 'a small brand: its founder is the right person', r5);
  // No website: Hunter finds the domain by the brand's name.
  const r6 = await HF.classifyRequested({ brand: 'Discover', website: null }, { companyDomain: async () => 'discover.com', marketingSearch: async (d) => ({ emails: [P('Ann', 'Lee', 'Senior Manager, Sponsorships', d)] }), peopleSearch: async () => ({ emails: [] }) });
  ok(r6.result === 'hit' && r6.domain === 'discover.com' && r6.person.email === 'ann.lee@discover.com', 'no website: the domain is found by the brand name, then the person', r6);
  // Titles.
  ok(DM.contactTitleOk('VP of Sales', { owner: true }).ok === false && DM.contactTitleOk('VP of Sales', { owner: true, connector: true }).ok, 'a connector title passes only when the ladder chose a connector');
  ok(!DM.contactTitleOk('Software Engineer', { connector: true }).ok && !DM.contactTitleOk('Marketing Intern', { connector: true }).ok && !DM.contactTitleOk('Accountant', { connector: true }).ok, '  never engineering, an intern or finance');
  // The pass-along line.
  const BR = require('../server/services/brandRequest');
  ok(/pass this along/.test(BR.PASS_ALONG) && !/\?|\$|http/.test(BR.PASS_ALONG), 'the pass-along line asks plainly, no question mark, no link');
  ok(BR.stepOf('Steel City: no partnerships or marketing person on record; Fay Comms (Head of Events) can connect us', 'Steel City') === 'No partnerships person on record. Found Fay Comms, Head of Events, who can pass it along', 'the agent sees that step in words');
  const src = require('fs').readFileSync(require('path').join(__dirname, '../server/jobs/outreachQueue.js'), 'utf8');
  ok(/_request\s*\n?\s*\?\s*await HF\.classifyRequested/.test(src), 'a brand asked for by name goes through the ladder; the nightly run does not');
  console.log('\n' + (n - fail) + '/' + n + ' passed');
  console.log('failures: ' + fail);
  process.exit(fail ? 1 : 0);
})();
