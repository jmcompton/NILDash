'use strict';
// ── FIVE A DAY: THE BRAND LIBRARY'S LEADS FROM HUNTER (Dec 18 2026) ──────────
// The library grew ~5 brands a day because each lead came from the AI name
// search, off since Dec 17. A brand's marketing lead is asked of Hunter first.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('fivefixtest', { schema: true });
delete process.env.AI_CONTACT_SEARCH_ON;
require('./helpers/offlineDns').install();
let OUT = [], F = 0, T = 0;
const ok = (n, c, g) => { T++; if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 400) : '')); } };

(async () => {
  const B = require(REPO + 'server/services/brandLibraryBuilder.js');
  const em = (first, last, position, extra = {}) => ({ email: `${first.toLowerCase()}@brand.com`, type: 'personal', firstName: first, lastName: last, position, confidence: 90, ...extra });
  ok('the marketing or partnerships lead is picked over the CEO', B.brandLead([em('Cal', 'Ceo', 'Chief Executive Officer'), em('Pat', 'Lee', 'Director of Brand Partnerships')]).name === 'Pat Lee');
  ok('a founder when no marketing lead is listed', B.brandLead([em('Fay', 'Founder', 'Co-Founder'), em('Ian', 'It', 'IT Manager')]).name === 'Fay Founder');
  ok('never finance, legal or IT', B.brandLead([em('Fin', 'Ance', 'VP Finance'), em('Leg', 'Al', 'General Counsel')]) === null);
  ok('a generic inbox or a nameless address is not a lead', B.brandLead([{ email: 'info@brand.com', type: 'generic', position: 'Marketing' }, em('No', '', 'Marketing Manager', { lastName: null })]) === null);

  const identify = async (b) => ({ found: true, name: b, website: 'goodbrand.com', category: 'food' });
  let finalCalls = 0;
  const verify = async ({ person }) => ({ ok: true, ladder: { tiers: [{ tier: 1, rows: [{ name: person.name, title: person.title, email: 'pat@goodbrand.com', emailVerify: { pass: true } }] }] } });
  const r1 = await B.research(null, { brand: 'Good Brand', source: 'nil-deal' }, { identify, verify,
    hunterPeople: async () => ({ emails: [em('Pat', 'Lee', 'Influencer Marketing Manager')] }), finalName: undefined });
  ok('a lead Hunter lists is researched to a verified library row, no AI search', r1.status === 'verified' && r1.name === 'Pat Lee' && r1.email === 'pat@goodbrand.com' && finalCalls === 0, r1);
  const r2 = await B.research(null, { brand: 'Good Brand', source: 'nil-deal' }, { identify, verify, hunterPeople: async () => ({ emails: [] }) });
  ok('nobody in Hunter and the AI search off: recorded as no contact, nothing else spent', r2.status === 'no_contact', r2);
  const r3 = await B.research(null, { brand: 'Good Brand', source: 'nil-deal' }, { identify, verify, hunterPeople: async () => ({ emails: [] }),
    finalName: async () => { finalCalls++; return { name: 'Jo Smith', title: 'Brand Manager' }; } });
  ok('the AI name search still runs when asked for (deps or AI_CONTACT_SEARCH_ON)', r3.status === 'verified' && finalCalls === 1, r3);
  ok('80 brands a day by default (was 30)', B.PER_DAY === 80, B.PER_DAY);
  console.log(OUT.join('\n'));
  console.log(`\n${T - F}/${T} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
