'use strict';
// ── READY FOR THE WEEK (Dec 12 2026) ──   node tests/readiness.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('readinesstest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const R = require(REPO + 'server/services/readiness');
  const user = (id, name, addr) => P.query(
    `INSERT INTO users (id, name, email, password, role, business_street, business_city, business_state, business_zip)
     VALUES ($1,$2,$3,'x','agent',$4,$5,$6,$7)`,
    [id, name, id + '@example.test', addr ? '1 Main St' : null, addr ? 'Raleigh' : null, addr ? 'NC' : null, addr ? '27616' : null]);
  const ath = (id, agent, data) => P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ($1,$2,$3)`, [id, agent, JSON.stringify(data)]);
  const card = (agent, a, slot, brand, o = {}) => P.query(
    `INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_name, brand_key, channel, email_verified, state, contact_name, contact_title, email, lane, category_key)
     VALUES ($1,$2,$3,$4,$5,'email',$6,'queued',$7,$8,$9,$10,$11)`,
    [agent, a, slot, brand, brand.toLowerCase().replace(/[^a-z0-9]/g, ''), o.verified !== false, o.name === undefined ? 'Pat Lee' : o.name,
     o.title || 'Head of Partnerships', 'pat@x.com', o.lane || 'national', o.cat || null]);

  await user('ag-good', 'Good Agent', true);
  await user('ag-noaddr', 'No Address Agent', false);
  await ath('a-ok', 'ag-good', { name: 'Ready Player', school: 'University of Alabama', athleteType: 'college', over18: true });
  await ath('a-nostate', 'ag-good', { name: 'Stateless Kid', school: 'Westinghouse High School', athleteType: 'college' });
  await ath('a-pro', 'ag-good', { name: 'Cityless Pro', athleteType: 'pro' });
  await ath('a-minor', 'ag-good', { name: 'Young Collegian', school: 'University of Massachusetts', athleteType: 'college', over18: false });
  await ath('a-held', 'ag-good', { name: 'Held Player', school: 'Nowhere HS', outreachHold: true });
  await ath('a-x', 'ag-noaddr', { name: 'Other Player', school: 'University of Alabama', athleteType: 'college', over18: true });
  await card('ag-good', 'a-ok', 1, 'Fine Brand');
  await card('ag-good', 'a-ok', 2, 'MFUSED Vape', { cat: 'vape' });
  await card('ag-good', 'a-ok', 3, 'Omorpho', { title: 'Head of Finance and Strategy' });
  await card('ag-good', 'a-ok', 4, 'Corner Diner', { lane: 'local', title: 'Owner' });
  await card('ag-good', 'a-ok', 6, 'Law Office', { lane: 'local', title: 'Personal Injury Attorney' });
  await card('ag-good', 'a-ok', 5, 'Ghost Co', { verified: false });

  const r = await R.collect(P);
  const ag = (n) => r.agents.find((a) => a.name === n);
  const athOf = (a, n) => (a ? a.athletes.find((x) => x.name === n) : null);
  const good = ag('Good Agent');
  ok('an agent with no business address is a blocker', ag('No Address Agent') && ag('No Address Agent').agentBlockers.some((b) => /address/.test(b.what)), ag('No Address Agent'));
  ok('  an agent with one is not', good && good.agentBlockers.length === 0, good);
  const ns = athOf(good, 'Stateless Kid');
  ok('an athlete with no state is a blocker that names the fix', ns && ns.findings.some((f) => f.level === 'blocker' && f.what === 'no state'), ns);
  const pro = athOf(good, 'Cityless Pro');
  ok('a pro with no city is a blocker', pro && pro.findings.some((f) => f.level === 'blocker'), pro);
  const mi = athOf(good, 'Young Collegian');
  ok('a college athlete marked under 18 is flagged', mi && mi.findings.some((f) => /under 18/.test(f.what)), mi);
  ok('a held athlete is skipped, not flagged', !athOf(good, 'Held Player') && r.totals.held === 1, r.totals);
  const okA = athOf(good, 'Ready Player');
  const skips = okA ? okA.badPitches.map((p) => p.brand) : [];
  ok('a restricted brand in the queue is named to skip', skips.includes('MFUSED Vape'), skips);
  ok('  a finance contact at a brand is named to skip', skips.includes('Omorpho'), skips);
  ok('  an unverified address is named to skip', skips.includes('Ghost Co'), skips);
  ok('  a local owner and a partnerships lead pass', !skips.includes('Corner Diner') && !skips.includes('Fine Brand'), skips);
  ok('  the title rule is for brands only, never a local business', !skips.includes('Law Office'), skips);
  ok('  the ready athlete itself has no profile findings', okA && okA.findings.length === 0, okA);
  const m = R.render(r);
  ok('the email leads with the counts and lists each agent', /blocker\(s\)/.test(m.text) && /== Good Agent/.test(m.text) && /skip MFUSED Vape/.test(m.text), m.text.slice(0, 400));

  const sent = [];
  const sun = Date.parse('2026-12-13T21:30:00Z'); // Sunday 3:30pm Central
  const sat = Date.parse('2026-12-12T21:30:00Z');
  ok('only on Sunday afternoon', (await R.runOnce(P, { now: sat, deps: { send: async (x) => sent.push(x) } })).skipped === 'not the window');
  const first = await R.runOnce(P, { now: sun, deps: { send: async (x) => sent.push(x) } });
  const second = await R.runOnce(P, { now: sun + 60000, deps: { send: async (x) => sent.push(x) } });
  ok('  once per Sunday', first.status === 'sent' && second.skipped === 'already sent' && sent.length === 1, { first, second, n: sent.length });

  console.log(`\n${N - F}/${N} passed`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
