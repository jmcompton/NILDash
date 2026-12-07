'use strict';
// ── THE NIGHT REMEMBERS WHICH BRANDS CAN BE REACHED, AND WHY A PITCH WAS SKIPPED
//   node tests/brandreach.js
// JohnMark, Dec 7 2026: "make sure the database is really smart, can learn off itself."
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('brandreachtest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 500) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const store = require(REPO + 'server/store');
  const P = store.pool;
  const BR = require(REPO + 'server/services/brandReach');
  const PB = require(REPO + 'server/services/proBrands');
  const DL = require(REPO + 'server/services/decisionLessons');

  console.log('-- what a refusal says about the brand --');
  ok('a catch-all domain', BR.statusFromWhy('no verified address for Lisa at drinkag1.com: catch-all domain') === 'catch_all');
  ok('nobody verified', BR.statusFromWhy('no verified address for A: no format verified; 2 other people at the brand tried (B, C), none verified') === 'unverifiable');
  ok('no named person', BR.statusFromWhy('no contact name found after all sources, including the final owner and marketing-director search') === 'no_contact');
  ok('a wrong title or a fault on our side says nothing lasting', BR.statusFromWhy('X: "CFO" is not a partnerships, influencer or marketing contact') === null && BR.statusFromWhy('the email finder failed on our side: timeout') === null);

  console.log('-- it is remembered, for every athlete --');
  await BR.record(P, { brand: 'AG1', domain: 'drinkag1.com', status: 'catch_all', why: 'catch-all domain' });
  await BR.record(P, { brand: 'Dribble Up', status: 'no_contact', why: 'no contact name found' });
  await BR.record(P, { brand: 'Skillshare', domain: 'skillshare.com', status: 'verified', title: 'Partnerships Lead' });
  await BR.record(P, { brand: 'Oura Ring', domain: 'ouraring.com', status: 'verified', title: 'Influencer Marketing Manager' });
  const un = await BR.unreachable(P), re = await BR.reachable(P);
  ok('brands nobody could be confirmed at are held back', un.slice().sort().join('|') === 'AG1|Dribble Up', un);
  ok('brands with a confirmed contact are known', re.slice().sort().join('|') === 'Oura Ring|Skillshare', re);
  await BR.record(P, { brand: 'Skillshare', status: 'unverifiable', why: 'no format verified' });
  ok('one bad night does not undo a confirmed brand', (await BR.reachable(P)).includes('Skillshare') && !(await BR.unreachable(P)).includes('Skillshare'));
  await BR.record(P, { brand: 'ag1', status: 'verified' });
  ok('a brand that later verifies is reachable again, however its name was spelled', (await BR.reachable(P)).some((x) => /ag1/i.test(x)) && !(await BR.unreachable(P)).some((x) => /ag1/i.test(x)));
  await P.query(`UPDATE brand_reach SET checked_at = NOW() - INTERVAL '45 days' WHERE brand_key = 'dribbleup'`);
  ok('an unreachable brand is tried again after a month', !(await BR.unreachable(P)).includes('Dribble Up'));
  ok('a made-up status is not stored', (await BR.record(P, { brand: 'X', status: 'maybe' })).ok === false);

  console.log('-- the picker uses it --');
  let prompt = '';
  await PB.targetsFor({ name: 'C', creator: true }, { oneShot: async (p) => { prompt = p; return '[]'; }, tried: ['AG1'], reachable: ['Skillshare', 'Oura Ring', 'AG1'] });
  ok('it is shown the brands with a confirmed contact, to choose first when they fit', /KNOWN REACHABLE/.test(prompt) && /Skillshare, Oura Ring/.test(prompt) && /Never choose one that does not fit/.test(prompt), prompt.slice(-400));
  ok('  never one it was told to stay away from', !/KNOWN REACHABLE[\s\S]*AG1/.test(prompt));
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('every ask for brands leaves out the unreachable and offers the reachable', (q.match(/tried: await _triedAll\(\), reachable: await _reachableBrands\(\)/g) || []).length === 3 && /\.\.\.\(await BR\.unreachable\(pool\)\)/.test(q));
  ok('the fill records what it learned: no contact, a refusal, a verified person', /status: 'no_contact', why: reason/.test(q) && /BR\.statusFromWhy\(_mixContact\.why\)/.test(q) && /status: 'verified',/.test(q));

  console.log('-- why a pitch was skipped --');
  ok('"wrong contact" is a reason, and is not held against the business', DL.normWhy('bad_contact') === 'bad_contact' && DL.NOT_ABOUT_FIT.includes('bad_contact') && DL.normWhy('Wrong Athlete') === 'wrong_athlete' && DL.normWhy('nonsense') === null);
  const idx = fs.readFileSync(REPO + 'server/index.js', 'utf8'), ui = fs.readFileSync(REPO + 'public/index.html', 'utf8');
  ok('an agent can say why, for a pitch of theirs that is already skipped', /app\.post\('\/api\/agent\/closer\/skip-why'/.test(idx) && /cadence_stop_reason = \$3/.test(idx) && /Closer\.SKIP_REASON\]\);/.test(idx));
  ok('both Skip buttons ask, after the skip, and never block it', (ui.match(/skipWhyAsk\(/g) || []).length === 3 && /\['wrong_athlete', 'Not right for this athlete'\], \['fit', 'Wrong kind of business'\], \['bad_contact', 'Wrong contact'\], \['wording', 'The wording'\]/.test(ui));

  console.log(`\n${N - F}/${N} passed`);
  await P.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
