'use strict';
// node tests/portalstatus.js
// Dec 23 2026, agent feedback: athletes in the transfer portal should get
// local deals from their hometown, not the town around the school they left,
// and the Portal Room should cover FCS. Local test Postgres, no network.
const path = require('path');
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('portalstatustest', { schema: true });
require('./helpers/offlineDns').install();
const R = path.join(__dirname, '..') + '/';
const fs = require('fs');
const store = require(R + 'server/store.js');
const AR = require(R + 'server/services/athleteRecord');
const C = require(R + 'server/services/compliance');
const { resolveSchool } = require(R + 'server/services/schoolResolver');
let F = 0; const ok = (n, c, g) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (c || g === undefined ? '' : '  got=' + JSON.stringify(g).slice(0, 400))); if (!c) F++; };
const rec = (d) => AR.resolveAthlete({ data: d }, { schoolLocation: resolveSchool });

(async () => {
  await new Promise((r) => setTimeout(r, parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000));
  const P = store.pool;
  const base = { name: 'Test Player', sport: 'football', position: 'DB', school: 'Auburn University', hometown: 'Detroit, MI' };
  // The market
  let r = rec({ ...base, transferReason: 'in portal - coaching staff change' });
  ok('in the portal: the market is the hometown', r.market === 'Detroit, MI' && r.marketSource === 'portal-hometown' && r.inPortal === true, r);
  ok('  and his state is his hometown\'s', r.stateCode === 'MI');
  ok('a plain "in portal" counts too', rec({ ...base, transferReason: 'in portal' }).market === 'Detroit, MI');
  ok('not in the portal: the school\'s town, as before', /Auburn/.test(rec({ ...base, transferReason: 'not in portal - current player' }).market) && /Auburn/.test(rec(base).market));
  ok('in the portal with no state on the hometown: the school\'s town, never a guess', /Auburn/.test(rec({ ...base, hometown: 'Detroit', transferReason: 'in portal' }).market));
  ok('in the portal with no school on file: the hometown, and no "no school" note', (() => { const x = rec({ ...base, school: '', transferReason: 'in portal' }); return x.market === 'Detroit, MI' && x.localLaneNote === null; })());
  ok('a pro is untouched', rec({ ...base, athleteType: 'pro', city: 'Denver, CO', transferReason: 'in portal' }).market === 'Denver, CO');
  ok('the state rules read the hometown when there is no school', (await C.stateCodeFor(null, { school: '', hometown: 'Detroit, MI', transferReason: 'in portal' })).stateCode === 'MI'
    && (await C.stateCodeFor(null, { school: '', hometown: 'Detroit, MI' })).stateCode === null);

  // The queue keeps the hometown
  const Q = require(R + 'server/jobs/outreachQueue');
  const SM = require(R + 'server/services/schoolMarketCheck');
  const real = SM.checkAndCorrect; let asked = 0;
  SM.checkAndCorrect = async () => { asked++; return { corrected: true, market: 'Auburn, AL' }; };
  const lc = await Q.localContextFor({ id: 'x1', data: { ...base, transferReason: 'in portal' } });
  ok('the overnight run works in the hometown and never "corrects" it to the school\'s', lc.region === 'Detroit, MI' && lc.profile.marketKey === 'detroit, mi' && asked === 0, { region: lc.region, asked });
  SM.checkAndCorrect = real;

  // The pool for the hometown is searched by town, not by the school's name
  const MP = require(R + 'server/services/marketPools');
  let q = null;
  await MP.ensureForAthlete(P, { id: 'x1', data: { ...base, transferReason: 'in portal' } }, { force: true, build: async (o) => { q = JSON.stringify(o); return { ok: true, calls: 0, inserted: 0 }; } }).catch((e) => { q = q || 'ERR ' + e.message; });
  ok('his town is built from the hometown, not the school', q && /detroit/i.test(q) && !/auburn/i.test(q), q);

  // The pitch
  const PW = require(R + 'server/services/pitchWriter');
  const desc = PW.describeAthlete ? PW.describeAthlete(r) : null;
  if (desc) {
    ok('the writer is told they left the school and to lead with the hometown', /Most recent school: Auburn University/.test(desc) && /LEFT/.test(desc) && !/ at Auburn University \(/.test(desc) && /From: Detroit, MI/.test(desc), desc);
  } else ok('the writer is told they left the school', /Most recent school/.test(fs.readFileSync(R + 'server/services/pitchWriter.js', 'utf8')));

  // The change: old town out, hometown in
  await P.query(`INSERT INTO users (id, name, email, role, password) VALUES ('ag1','Ada Agent','ada@example.com','agent','x') ON CONFLICT DO NOTHING`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('ap1','ag1',$1)`, [JSON.stringify({ ...base, id: 'ap1', transferReason: '' })]);
  await require(R + 'server/services/cardReserve').ensureTable(P);
  const card = (slot, brand, lane, mk, state = 'queued') => P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_key, brand_name, lane, market_key, channel, state) VALUES ('ag1','ap1',$1,$2,$2,$3,$4,'email',$5)`, [slot, brand, lane, mk, state]);
  await card(1, 'Auburn Gym', 'local', 'auburn, al'); await card(2, 'Detroit Diner', 'local', 'detroit, mi'); await card(3, 'Big Social Brand', 'social', 'auburn, al');
  await card(4, 'Sent Shop', 'local', 'auburn, al', 'sent');
  await P.query(`INSERT INTO card_reserve (agent_id, athlete_id, brand_name, brand_norm, lane, market_key, card) VALUES ('ag1','ap1','Auburn Cafe','auburn cafe','local','auburn, al','{}')`);
  const S = require(R + 'server/services/portalStatus');
  ok('a hometown with no state is refused', await S.set(P, 'ap1', { inPortal: true, hometown: 'Detroit' }).then(() => false, (e) => e.status === 400));
  const s1 = await S.set(P, 'ap1', { inPortal: true, hometown: 'Detroit, MI' });
  ok('setting it moves the market', s1.changed && s1.market === 'Detroit, MI', s1);
  const c1 = await S.clearOldTown(P, 'ag1', 'ap1', s1.data);
  const st = Object.fromEntries((await P.query(`SELECT brand_name, state FROM outreach_queue WHERE athlete_id='ap1'`)).rows.map((x) => [x.brand_name, x.state]));
  ok('only the school-town pitch still waiting goes', c1.cleared.join() === 'Auburn Gym' && st['Auburn Gym'] === 'skipped' && st['Detroit Diner'] === 'queued' && st['Big Social Brand'] === 'queued' && st['Sent Shop'] === 'sent', { c1, st });
  ok('and the school-town one in stock', c1.stock === 1);
  const d1 = (await P.query(`SELECT data FROM athletes WHERE id='ap1'`)).rows[0].data;
  ok('the rest of the record is untouched', d1.school === 'Auburn University' && d1.position === 'DB' && d1.transferReason === 'in portal');
  ok('no change, nothing moves', S.changed(d1, { ...d1, notes: 'x' }) === false && S.changed({ ...base }, { ...base, hometown: 'Ohio, OH' }) === false);
  const ro = await S.roster(P, 'ag1');
  ok('the roster says the town and what waits', ro.length === 1 && ro[0].market === 'Detroit, MI' && ro[0].waiting.length === 2, ro);

  // The page
  const H = fs.readFileSync(R + 'public/index.html', 'utf8');
  ok('the profile offers a plain In Portal and says what it does', /<option value="in portal">In Portal<\/option>/.test(H) && /local deals come from the hometown above/.test(H));
  ok('one athlete\'s status never carries into the next one opened', /trEl\.value = a\.transferReason \|\| 'not in portal - current player'/.test(H));
  ok('Deal Scan reads the portal status', /noSchool \|\| inPortal \? homeLoc\(\)/.test(fs.readFileSync(R + 'server/ai.js', 'utf8')) && /transferReason: \(ath\.data && ath\.data\.transferReason\)/.test(fs.readFileSync(R + 'server/index.js', 'utf8')));

  // FCS in the Portal Room
  const Sch = require(R + 'server/services/portalRoom/schools'), B = require(R + 'server/services/portalRoom/board');
  const all = Sch.all(), fcs = all.filter((x) => x.level === 'FCS');
  ok('128 FCS schools, each with a state, a conference and a site; 138 FBS', fcs.length === 128 && fcs.every((x) => x.state && x.conference && x.domain) && Sch.fbs().length === 138, [fcs.length, Sch.fbs().length]);
  ok('names as agents type them', Sch.canonical('Samford University') === 'Samford' && Sch.canonical('Southern University') === 'Southern' && Sch.canonical('Jackson State Tigers') === 'Jackson State' && Sch.canonical('North Dakota State') === 'North Dakota State');
  ok('a different school is never taken for one', ['Howard Payne', 'Southern California Trojans', 'Georgetown College', 'Cornell College', 'Montana Tech', 'Graceland University'].every((n) => [null, 'USC'].includes(Sch.canonical(n))));
  const mk = (back, leaving) => [...Array(back)].map((_, i) => ({ name: 'A' + i, pos: 'DB', group: 'DB', year: 'So.', cls: 'SO', leaving: false })).concat([...Array(leaving)].map((_, i) => ({ name: 'L' + i, pos: 'DB', group: 'DB', year: 'Sr.', cls: 'SR', leaving: true })));
  const rosters = Sch.fbs().slice(0, 30).map((s) => ({ school: s.name, status: 'ok', players: mk(12, 4) })).concat(fcs.slice(0, 30).map((s, i) => ({ school: s.name, status: 'ok', players: mk(i ? 8 : 3, 4) })));
  const b = B.rank({ group: 'DB', rosters, prefs: { currentLevel: 'NAIA' }, limit: 500 });
  const thin = b.options.find((x) => x.school === fcs[0].name), usual = b.options.find((x) => x.school === fcs[1].name);
  ok('an FCS room is measured against FCS rooms, an FBS one against FBS', b.median === 12 && b.medianFcs === 8 && thin.need.rating === 'high' && usual.need.rating === 'low' && /FCS median 8/.test(usual.need.line), { m: b.median, f: b.medianFcs, u: usual.need });
  ok('FCS only', B.rank({ group: 'DB', rosters, prefs: { level: 'FCS' }, limit: 500 }).options.every((x) => x.level === 'FCS'));
  const pub = B.rank({ group: 'DB', rosters, prefs: {}, limit: 500, fbsOnly: true });
  ok('the public FBS pages stay FBS', pub.totalSchools === 138 && pub.options.every((x) => x.level !== 'FCS') && /fbsOnly: true/.test(fs.readFileSync(R + 'server/services/portalRoom/positionPages.js', 'utf8')) && /fbsOnly: true/.test(fs.readFileSync(R + 'server/services/portalRoom/freeBoard.js', 'utf8')));
  console.log(F ? `portalstatus: ${F} FAILED` : 'portalstatus: all passed');
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error('FAIL ' + e.stack); process.exit(1); });
