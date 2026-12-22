process.env.HOLIDAY_BREAK = 'off';   // the Dec 2026 break is covered by tests/holidaybreak.js
'use strict';
// ── THE TOP-UP BEFORE MORNING (Dec 21 2026) ──   node tests/topup.js
// JohnMark: "what i want is there to be 5 brands every morning."
// Runs against the local test Postgres. Real job, real insert; the paid
// lookups (the address check, the writer) are stubbed. Nothing may search.
process.env.ROSTER_DEDUPE = 'off';
process.env.MARKET_MIX_ON = '1';
process.env.EMAIL_FIVE_ON = '1';
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('topuptest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;

const searched = [];
const Module = require('module');
const originalLoad = Module._load;
Module._load = function (request) {
  const m = originalLoad.apply(this, arguments);
  if (request === '../services/placesLookup') {
    const hit = (b) => { searched.push('places:' + b); return null; };
    return { ...m, lookupPlace: async (b) => hit(b), lookupPlaceResult: async (b) => ({ ok: true, place: hit(b) }) };
  }
  return m;
};
const store = require(REPO + 'server/store');
const ai = require(REPO + 'server/ai');
const PW = require(REPO + 'server/services/pitchWriter');
const EF = require(REPO + 'server/services/emailFinder');
const ONS = require(REPO + 'server/services/ownerNameSearch');
const { checkDomain } = require(REPO + 'server/services/domainGate');
ai.webSearchJson = async () => { searched.push('web'); throw new Error('the top-up must not search the web'); };
ai.getDealRecommendations = async () => { searched.push('recs'); return []; };
ai.getBrandContacts = async (b) => { searched.push('contacts:' + b); return { contacts: [] }; };
ONS.findOwnerName = async ({ brand }) => { searched.push('name:' + brand); return null; };
const written = [];
PW.writePitch = async (ctx) => {
  const b = ctx.business || {};
  const ev = Array.isArray(b.evidence) ? b.evidence : [];
  written.push({ brand: b.name, evidence: ev });
  return { message: `Hi ${b.greetFirstName || 'there'},\nI saw that ${b.name} ${String(ev[0] || '').toLowerCase()}.\n\nJohn`, angle: 'fit', angleKey: 'fit', categoryKey: 'brand', ask: '2 posts', evidence: ev, evidenceUsed: ev.length ? 1 : 0 };
};
const VALID = new Set();
EF.liveDeps = () => ({
  verify: async (e) => (VALID.has(e) ? { result: 'valid', status: 'valid', source: 'hunter' } : { result: 'invalid', status: 'invalid', source: 'hunter' }),
  peek: async () => new Map(), domainSearch: async () => null, hunterCached: async () => null,
  emailFinder: async (first, last, domain) => ({ email: `${first}.${last}@${domain}`.toLowerCase() }),
  resolveDomain: async () => ({ website: null, tried: [] }), checkDomain, siteEmail: async () => null,
  placeLookup: async () => null, facebookPage: async () => null, corporate: () => null,
});
const job = require(REPO + 'server/jobs/outreachQueue');
const Q = require(REPO + 'server/services/outreachQueue');
const AR = require(REPO + 'server/services/athleteRecord');
const SR = require(REPO + 'server/services/schoolResolver');
const B = require(REPO + 'server/services/brandLibraryBuilder');

let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 700) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = store.pool;
  await B.ensureTable(P);
  const SEG = [['sporting-goods', 'sporting goods', 'sporting goods and athletic gear'], ['fitness', 'wellness and fitness', 'health, wellness and fitness products or services'],
    ['food-drink', 'food and beverage brand', 'food and drinks'], ['apparel', 'apparel brand', 'apparel'], ['cosmetics', 'cosmetics and beauty', 'cosmetics and beauty products']];
  const brands = [];
  for (let i = 0; i < 20; i++) {
    const [segment, category, sells] = SEG[i % SEG.length];
    const name = `Tu ${segment === 'cosmetics' ? 'Glow Beauty' : 'Peak'} ${segment.replace(/-/g, ' ')} ${i}`;
    const site = name.toLowerCase().replace(/[^a-z0-9]/g, '') + '.com';
    brands.push({ name, site, segment });
    await P.query(`INSERT INTO brand_library (brand_key, brand_name, website, category, contact_name, contact_title, email, status, source, verified_at, sells, segment, method)
                   VALUES ($1,$2,$3,$4,'Jo Smith','Partnerships Manager',$5,'verified','wider-pool',NOW(),$6,$7,2)`,
    [name.toLowerCase().replace(/[^a-z0-9]/g, ''), name, site, category, 'jo.smith@' + site, sells, segment]);
    VALID.add('jo.smith@' + site);
  }
  const AG = 'tu-agent', SKIP = 'tu-skipped';
  for (const [id, mail] of [[AG, 'tu@x.test'], [SKIP, 'tus@x.test']]) await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ($1,'John Agent',$2,'x','agent')`, [id, mail]);
  const athlete = async (id, agent, extra) => {
    const data = { name: 'Tu ' + id, school: 'Baylor University', sport: 'Football', instagram: 8000, ...(extra || {}) };
    await P.query(`INSERT INTO athletes (id,agent_id,data) VALUES ($1,$2,$3::jsonb)`, [id, agent, JSON.stringify(data)]);
    return data;
  };
  const cards = async (id) => (await P.query(`SELECT brand_name, lane, channel, email, email_verified, contact_name, business_category FROM outreach_queue WHERE athlete_id=$1 AND state='queued' ORDER BY slot`, [id])).rows;

  // ── 1. ONE ATHLETE, NOTHING HELD, NOTHING SEARCHED ─────────────────────
  const d1 = await athlete('tu-a1', AG);
  const profile = AR.resolveAthlete({ id: 'tu-a1', data: d1 }, { schoolLocation: SR.resolveSchool });
  const r1 = await job.fillAthlete(P, { agentId: AG, agentFirstName: 'John', athleteId: 'tu-a1', athleteName: d1.name, budget: Q.newBudget(5), region: profile.market,
    athleteProfile: profile, athleteRow: d1, marketScore: { tier: 'rising', score: 45, confidence: 0.7 }, libraryOnly: true, noWiden: true,
    onProgress: (m) => { if (process.env.TU_DEBUG) console.log('  >> ' + m); } });
  const c1 = await cards('tu-a1');
  ok('a list-only fill takes an athlete from zero to five', r1.filled === 5 && c1.length === 5, { filled: r1.filled, note: r1.note, tried: (r1.tried || []).slice(0, 6) });
  ok('  every card is a brand from the list, at its named person\'s verified address', c1.every((c) => c.channel === 'email' && c.email_verified === true && c.contact_name === 'Jo Smith' && /^jo\.smith@tu/.test(c.email) && c.lane === 'national'), c1);
  ok('  nothing was searched for: no Places, no web, no name search', searched.length === 0, searched);
  ok('  no beauty brand for a football player', !c1.some((c) => /Glow Beauty/.test(c.brand_name)), c1.map((c) => c.brand_name));
  ok('  each pitch was written from what the brand sells', written.length >= 5 && written.every((w) => w.evidence.length === 1 && /^Sells /.test(w.evidence[0])), written.slice(0, 2));
  ok('  a Rising athlete\'s social and local seats all went to the list', r1.loop && r1.loop.mix && r1.loop.mix.short.length === 0, r1.loop && r1.loop.mix);

  // ── 2. THE MORNING PASS ────────────────────────────────────────────────
  await athlete('tu-a2', AG);                                   // holds nothing
  await athlete('tu-a3', AG, { outreachHold: true });           // on hold
  await athlete('tu-s1', SKIP);                                 // an account the night skipped
  for (const [id] of [[AG], [SKIP]]) await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address, status) VALUES ($1, $1, 'gmail', $2, 'active')`, [id, id + '@mail.test']).catch(async (e) => {
    console.log('  (email_accounts insert: ' + e.message + ')'); });
  const today = job.today();
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date, filled, finished_at) VALUES ($1,$2,5,NOW())`, [AG, today]);
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date, filled, note, finished_at) VALUES ($1,$2,0,'skipped: dormant, last login 30 days ago',NOW())`, [SKIP, today]);
  const due = await job.topUpDue(P, today);
  ok('due for a top-up: only the athlete under five on an account the night ran, not on hold', due.length === 1 && due[0].id === 'tu-a2' && due[0].held === 0, due);
  searched.length = 0;
  const t = await job.topUp(P, {});
  const c2 = await cards('tu-a2');
  ok('the top-up fills that athlete to five from the list', t.athletes === 1 && t.filled === 5 && t.reachedFive === 1 && t.stillShort === 0 && c2.length === 5, t);
  ok('  with different brands from the first athlete of the same agent (one brand per agent)', !c2.some((c) => c1.some((x) => x.brand_name === c.brand_name)), [c1.map((c) => c.brand_name), c2.map((c) => c.brand_name)]);
  ok('  and searches for nothing', searched.length === 0, searched);
  ok('  the skipped account and the athlete on hold got nothing', (await cards('tu-s1')).length === 0 && (await cards('tu-a3')).length === 0);
  const again = await job.topUp(P, {});
  ok('a second pass the same morning does nothing more', again.athletes === 0 && again.filled === 0, again);
  const unfinished = 'tu-late';
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ($1,'John Agent','tul@x.test','x','agent')`, [unfinished]);
  await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address, status) VALUES ($1, $1, 'gmail', 'late@mail.test', 'active')`, [unfinished]).catch(() => {});
  await athlete('tu-l1', unfinished);
  await P.query(`INSERT INTO outreach_queue_runs (agent_id, run_date) VALUES ($1,$2)`, [unfinished, today]);
  ok('an athlete whose agent\'s run is still going waits for the next pass', (await job.topUpDue(P, today)).length === 0);
  await P.query(`UPDATE outreach_queue_runs SET finished_at = NOW() WHERE agent_id = $1`, [unfinished]);
  ok('  and is due once it finishes', (await job.topUpDue(P, today)).map((d) => d.id).join() === 'tu-l1');
  process.env.TOPUP_ON = 'off';
  ok('TOPUP_ON=off stops it', (await job.topUp(P, {})).skipped === 'off');
  delete process.env.TOPUP_ON;
  ok('the window is 5 to 7am Central', job.topUpWindowOpen(Date.parse('2026-12-22T11:10:00Z')) && job.topUpWindowOpen(Date.parse('2026-12-22T12:50:00Z')) && !job.topUpWindowOpen(Date.parse('2026-12-22T10:50:00Z')) && !job.topUpWindowOpen(Date.parse('2026-12-22T13:05:00Z')));

  console.log(`\n${N - F}/${N} passed`);
  await P.end(); process.exit(F ? 1 : 0);
})().catch((e) => { console.error('THREW', e); process.exit(1); });
