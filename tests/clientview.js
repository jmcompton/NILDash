'use strict';
// The client view: what an invited athlete sees, and that nothing of the
// agency's machinery reaches them.
const assert = require('assert');
const fs = require('fs');
const CV = require('../server/services/clientView');
let pass = 0, fail = 0;
const t = async (n, fn) => { try { await fn(); pass++; console.log('ok  ', n); } catch (e) { fail++; console.log('FAIL', n, '\n     ', e.message); } };
const rows = {
  athlete: { id: 'a1', agent_id: 'ag', data: { name: 'Zahir Ismaeli', sport: 'football', position: 'QB', school: 'Westinghouse' }, visibility: null, kit_slug: 'zahir' },
  agent: { id: 'ag', name: 'Ada Sample', email: 'ada@agency.test', agency_name: 'Sample Agency Sports' },
  work: { month: 4, total: 9, replies: 2, interested: 1, last_at: new Date() },
  biz: [{ brand_name: 'Chick-fil-A', sent_at: new Date(), replied: true, reply_intent: 'interested' }],
  deals: [{ data: { brand: 'Chick-fil-A', stage: 'Negotiating', value: 500 } }, { data: { brand: 'Gone', stage: 'Lost' } }, { data: { brand: 'Signed Co', stage: 'Closed', value: 900 } }],
};
const pool = (vis) => ({ query: async (sql) => {
  if (/FROM athletes a/.test(sql)) return { rows: [{ ...rows.athlete, visibility: vis }] };
  if (/FROM users/.test(sql)) return { rows: [rows.agent] };
  if (/COUNT\(\*\) FILTER/.test(sql)) return { rows: [rows.work] };
  if (/DISTINCT ON/.test(sql)) return { rows: rows.biz };
  if (/FROM deals/.test(sql)) return { rows: rows.deals };
  if (/athlete_deliverables/.test(sql)) return { rows: [] };
  return { rows: [] };
} });
(async () => {
  await t('counts and agency come through, business names hidden by default', async () => {
    const v = await CV.forAthlete(pool(null), 'a1');
    assert.strictEqual(v.work.month, 4); assert.strictEqual(v.work.interested, 1);
    assert.strictEqual(v.agency.name, 'Sample Agency Sports'); assert.strictEqual(v.businesses, null);
    assert.strictEqual(v.athlete.sport, 'Football'); assert.ok(v.managed);
  });
  await t('business names only when the agent turns brands on', async () => {
    const v = await CV.forAthlete(pool({ brands: true }), 'a1');
    assert.strictEqual(v.businesses.length, 1); assert.strictEqual(v.businesses[0].status, 'Interested');
  });
  await t('deals: lost ones dropped, open first, signed marked', async () => {
    const v = await CV.forAthlete(pool(null), 'a1');
    assert.deepStrictEqual(v.deals.map((d) => d.brand), ['Chick-fil-A', 'Signed Co']);
    assert.strictEqual(v.deals[1].stage, 'Signed'); assert.strictEqual(v.work.openDeals, 1);
  });
  await t('deals hidden when the agent turns them off', async () => {
    const v = await CV.forAthlete(pool({ deals: false }), 'a1'); assert.strictEqual(v.deals, null);
  });
  await t('the page never carries the token in the address bar', async () => {
    const page = fs.readFileSync(__dirname + '/../server/pages/client.html', 'utf8');
    assert.ok(/history\.replaceState\(null, '', '\/client'\)/.test(page));
    const stub = fs.readFileSync(__dirname + '/../public/athlete-dashboard.html', 'utf8');
    assert.ok(/location\.replace\(jwt \? '\/client'/.test(stub));
  });
  await t('getting an invite link does not email the athlete unless asked', async () => {
    const src = fs.readFileSync(__dirname + '/../server/index.js', 'utf8');
    assert.ok(/if \(athleteEmail && wantsEmail\)/.test(src));
  });
  console.log(`\n${pass} passed, ${fail} failures`); process.exit(fail ? 1 : 0);
})();
