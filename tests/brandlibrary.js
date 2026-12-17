'use strict';
// ── THE BRAND LIBRARY (Dec 11 2026) ──   node tests/brandlibrary.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('brandlibrarytest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 300) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const L = require(REPO + 'server/services/brandLibrary');
  const card = (agent, ath, slot, brand, o = {}) => P.query(
    `INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, email_verified, state, contact_name, contact_title, email, lane, brand_size, signing_evidence, created_at)
     VALUES ($1,$2,$3,$4,$5,'email',$6,'queued',$7,$8,$9,$10,$11,$12, NOW() - ($13 || ' days')::interval)`,
    [agent, ath, slot, brand, brand.toLowerCase().replace(/[^a-z0-9]/g, ''), o.verified !== false, o.name === undefined ? 'Pat Lee' : o.name, 'Head of Partnerships',
     o.email || ('pat@' + brand.toLowerCase().replace(/[^a-z0-9]/g, '') + '.com'), o.lane || 'national', o.size || null,
     o.ev ? JSON.stringify(o.ev) : null, String(o.days || 3)]);
  await card('other', 'o1', 1, 'Brand One', { ev: [{ kind: 'deal', athlete: 'A Player', sport: 'Football' }] });
  await card('other', 'o1', 2, 'Brand Two');
  await card('other', 'o2', 1, 'Local Diner', { lane: 'local' });                       // a local business: never
  await card('other', 'o2', 2, 'Regional Co', { lane: 'local', size: 'regional' });     // sized regional: in
  await card('other', 'o2', 3, 'Unverified Co', { verified: false });                   // no verified address: never
  await card('other', 'o2', 4, 'Nameless Co', { name: '' });                            // nobody named: never
  await card('other', 'o2', 5, 'Old Co', { days: 400 });                                // too old: never
  await card('me', 'm1', 1, 'Brand Two');                                               // this agent has it already
  await card('other', 'o3', 1, 'Cooling Co', { email: 'sam@cooling.com' });
  await P.query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, status, sent_to_email, sent_at) VALUES ('log-cool','x','x1','Cooling Co','sent','sam@cooling.com', NOW() - interval '3 days')`)
    .catch((e) => console.log('log insert', e.message));
  const got = await L.candidates(P, { agentId: 'me', athleteId: 'm2' });
  const names = got.map((c) => c.brand_name);
  ok('only brands with a named person whose address verified', names.includes('Brand One') && !names.includes('Unverified Co') && !names.includes('Nameless Co'), names);
  ok('  never a local business; a brand sized regional is in', !names.includes('Local Diner') && names.includes('Regional Co'), names);
  ok('  never a brand this agent already has for another athlete', !names.includes('Brand Two'), names);
  ok('  never a person any agent emailed in the last two weeks', !names.includes('Cooling Co'), names);
  ok('  nothing older than the lookback', !names.includes('Old Co'), names);
  ok('  brands with evidence first, carrying it for the fit check', got[0].brand_name === 'Brand One' && Array.isArray(got[0].signingEvidence) && got[0].signingEvidence.length === 1, got[0]);
  ok('  each one carries its person, routed to the brand lane, at the address\'s own domain', got[0].knownPerson && got[0].knownPerson.name === 'Pat Lee' && got[0].lane === 'national' && got[0].website === 'https://brandone.com', got[0]);
  ok('  the exclude list is honoured', !(await L.candidates(P, { agentId: 'me', athleteId: 'm2', exclude: ['Brand One'] })).some((c) => c.brand_name === 'Brand One'));
  process.env.BRAND_LIBRARY_ON = 'off';
  ok('BRAND_LIBRARY_ON=off turns it off', (await L.candidates(P, { agentId: 'me', athleteId: 'm2' })).length === 0);
  delete process.env.BRAND_LIBRARY_ON;
  ok('size counts the library', (await L.size(P)) >= 4);
  // A LOCAL SPONSOR STAYS LOCAL (Dec 14 2026): Inicio Coffee, a California shop.
  const PB = require(REPO + 'server/services/payingBrands');
  await PB.ensureTables(P);
  await P.query(`INSERT INTO paying_brands (brand_key, brand, handle) VALUES ('inicio coffee','Inicio Coffee Company','iniciocoffee') ON CONFLICT DO NOTHING`);
  await P.query(`INSERT INTO paying_brand_proof (brand_key, school, school_key, school_state, athlete, sport, kind, source_url) VALUES ('inicio coffee','Cal Poly','cal poly','CA','A Kid','football','post','https://ig.example/p/1')`);
  await card('other', 'o4', 1, 'Inicio Coffee Company', { lane: 'social', email: 'hannah@iniciocoffee.com' });
  await card('other', 'o4', 2, 'Tiny Shop', { lane: 'social', size: 'local', email: 'amy@tinyshop.com' });
  const nm = (await L.candidates(P, { agentId: 'me', athleteId: 'm2', athlete: { name: 'Evan Nanez', school: 'Cleveland High School', hometown: 'Rio Rancho, NM' } })).map((c) => c.brand_name);
  ok('a one-state sponsor never goes to an athlete in another state', !nm.includes('Inicio Coffee Company') && nm.includes('Brand One'), nm);
  ok('  nor a card sized local', !nm.includes('Tiny Shop'), nm);
  const ca = (await L.candidates(P, { agentId: 'me', athleteId: 'm2', athlete: { name: 'Cal Kid', school: 'Cal Poly', city: 'San Luis Obispo, CA' } })).map((c) => c.brand_name);
  ok('  and does go to an athlete in its own state', ca.includes('Inicio Coffee Company'), ca);
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the fill goes to the library when the social side is spent', /const _social = await socialFallback\(\);\s*if \(_social\.length\) return _social;\s*return libraryFallback\(\);/.test(q));
  ok('  for a pro and a high school athlete too (no pro or school-level exclusion)', /if \(!_mix \|\| dry \|\| _retrying \|\| _libraryRounds >= LIBRARY_ROUNDS\) \{ if \(early\) _libraryRounds\+\+; return \[\]; \}/.test(q));
  ok('  a library brand skips the name search but is verified again', /cand\.knownPerson && cand\.knownPerson\.name/.test(q) && /BrandContact\.verifiedAddress/.test(q));
  ok('  a pro\'s brand seats take a library brand (not skipped as "not named for this pro")', /!cand\.agentTarget && cand\.pool !== 'library'\)/.test(q));
  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
