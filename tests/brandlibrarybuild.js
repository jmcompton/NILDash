'use strict';
// ── GROWING THE BRAND LIBRARY (Dec 11 2026) ──   node tests/brandlibrarybuild.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('brandlibbuildtest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const B = require(REPO + 'server/services/brandLibraryBuilder');
  const L = require(REPO + 'server/services/brandLibrary');
  for (const [b, src] of [['Good Shake Co', 'https://news.test/a'], ['Nike', 'https://news.test/b'], ['Smith Brewing Company', 'https://news.test/c'], ['Cloud Vapor Labs', 'https://news.test/f'], ['Quiet Brand', 'https://news.test/d'], ['Sunset Labs', 'https://news.test/g'], ['Good Shake Co', 'https://news.test/e']]) {
    await P.query(`INSERT INTO deal_comps (brand, source, sport, followers, created_at) VALUES ($1, $2, 'football', 5000, NOW() - interval '20 days')`, [b, src]).catch((e) => console.log('deal insert', e.message));
  }
  const due = await B.due(P, 10);
  const names = due.map((d) => d.brand);
  ok('brands with public proof are due, most-dealt first', names[0] === 'Good Shake Co' && names.includes('Quiet Brand'), names);
  ok('  never a household incumbent or a restricted trade', !names.includes('Nike') && !names.includes('Smith Brewing Company') && !names.includes('Cloud Vapor Labs'), names);
  const deps = {
    identify: async (b) => ({ found: true, name: b, website: b === 'Quiet Brand' ? null : b.toLowerCase().replace(/[^a-z]/g, '') + '.com', category: b === 'Sunset Labs' ? 'cannabis edibles' : 'food' }),
    finalName: async (b) => ({ name: 'Jo Smith', title: 'Director of Brand Partnerships', query: 'marketing' }),
    verify: async ({ person, cand }) => ({ ok: true, ladder: { tiers: [{ tier: 1, rows: [{ name: person.name, title: person.title, email: 'jo@' + cand.website.replace('https://', ''), emailVerify: { pass: true } }] }] } }),
  };
  const r = await B.build(P, { limit: 10, deps });
  ok('a build researches each due brand and keeps the verified lead', r.tried === 3 && r.verified === 1, r);
  ok('  a brand whose category is a restricted trade is refused before any search', r.results.some((x) => x.brand === 'Sunset Labs' && x.status === 'refused'), r.results);
  ok('  a brand with no website is recorded, not guessed', r.results.some((x) => x.brand === 'Quiet Brand' && x.status === 'no_contact'), r.results);
  const v = await B.verified(P);
  ok('  the verified row holds the person and the address', v.length === 1 && v[0].contact_name === 'Jo Smith' && /^jo@goodshakeco\.com$/.test(v[0].email), v);
  ok('a brand tried is not due again until the retry window', !(await B.due(P, 10)).some((d) => d.brand === 'Good Shake Co'));
  const c = await L.candidates(P, { agentId: 'me', athleteId: 'a1', athlete: { sport: 'Football', instagram: 5000 } });
  const g = c.find((x) => x.brand_name === 'Good Shake Co');
  ok('the library offers the built brand, with its person', g && g.knownPerson.name === 'Jo Smith' && g.website === 'https://goodshakeco.com', c);
  ok('  with its public proof read for this athlete, for the fit check', g && Array.isArray(g.signingEvidence) && g.signingEvidence.some((e) => e.kind === 'deal'), g);
  const big = await L.candidates(P, { agentId: 'me2', athleteId: 'a1', athlete: { sport: 'Football', instagram: 5000000 } });
  const gb = big.find((x) => x.brand_name === 'Good Shake Co');
  ok('  an athlete far bigger than the brand\'s deals still gets its proof (any college athlete counts)', gb && Array.isArray(gb.signingEvidence) && gb.signingEvidence.length > 0 && gb.signingEvidence[0].any === true, gb);
  await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, state) VALUES ('me','a9',1,'Good Shake Co','goodshakeco','email','queued')`);
  ok('  never to an agent who already has that brand', !(await L.candidates(P, { agentId: 'me', athleteId: 'a1' })).some((x) => x.brand_name === 'Good Shake Co'));
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
