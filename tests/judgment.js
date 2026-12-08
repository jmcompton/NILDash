'use strict';
// ── THINKING LIKE A SPORTS AGENT: KNOW IT BEFOREHAND, READ IT TWICE, LEARN ───
//   node tests/judgment.js
// JohnMark, Dec 7 2026: "we need to know beforehand all the brands that Zane has
// already partnered with and the AI needs to do deep research to find these
// things immediately." And: "train these AI agents to think like a sports agent."
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('judgmenttest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const store = require(REPO + 'server/store');
  const P = store.pool;
  const AF = require(REPO + 'server/services/agentFacts');
  const PRS = require(REPO + 'server/services/partnerResearch');
  const PR = require(REPO + 'server/services/pitchReview');
  const J = require(REPO + 'server/services/judgment');

  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('ag1','Zane Hampton','z@x.com','x','agent'), ('ag2','Other','o@x.com','x','agent')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('a1','ag1',$1), ('a2','ag1',$2)`,
    [JSON.stringify({ name: 'Cam Schmidt', sport: 'Basketball', creator: true }), JSON.stringify({ name: 'Cooper McDonald', sport: 'Football', athleteType: 'pro', team: 'Chiefs', position: 'LB' })]);

  console.log('-- research: who the account already works with --');
  const page = 'https://example.com/news/deal';
  ok('a find needs a page behind it', PRS.parseList(JSON.stringify([{ brand: 'Dude Wipes', evidence: 'ad', source: page }, { brand: 'Guess Co', evidence: 'x', source: '' }])).length === 1);
  ok('prose around the list is ignored, repeats folded', PRS.parseList('Here you go:\n[{"brand":"AG1","source":"' + page + '"},{"brand":"ag1","source":"' + page + '"}]\nDone.').length === 1);
  ok('junk is nothing, not an error', PRS.parseList('I could not find anything.').length === 0);
  ok('the athlete prompt says who they are', /Cooper McDonald/.test(PRS.athletePrompt({ name: 'Cooper McDonald', sport: 'Football', athleteType: 'pro', team: 'Chiefs', position: 'LB' })) && /for the Chiefs/.test(PRS.athletePrompt({ name: 'C', athleteType: 'pro', team: 'Chiefs' })));
  const asked = [];
  const search = async (p) => { asked.push(p);
    if (/Cam Schmidt/.test(p)) return JSON.stringify([{ brand: 'Dude Wipes', evidence: 'Sponsored post with Cam Schmidt', source: page }]);
    if (/KMM Sports/.test(p)) return JSON.stringify([{ brand: 'Raising Cane\'s', evidence: 'Agency announced campaign', source: page }, { brand: 'Dude Wipes', evidence: 'dup', source: page }]);
    return '[]'; };
  const r1 = await PRS.run(P, 'ag1', { agency: 'KMM Sports', holder: 'Zane Hampton' }, { search });
  ok('every athlete and the agency are searched', r1.checked === 3 && asked.length === 3, r1);
  ok('what was found is kept once, with its page', r1.found.length === 2 && r1.found.every((f) => /^https/.test(f.source)), r1.found);
  const f1 = await AF.get(P, 'ag1');
  ok('a found brand is blocked for the account', AF.neverContactHit(f1, 'DUDE Wipes') === 'Dude Wipes' && AF.neverContactHit(f1, "Raising Cane's") === "Raising Cane's", f1);
  ok('another account is not affected', AF.neverContactHit(await AF.get(P, 'ag2'), 'Dude Wipes') === null);
  asked.length = 0;
  const r2 = await PRS.run(P, 'ag1', { agency: 'KMM Sports' }, { search });
  ok('checked this week: not searched again', r2.checked === 0 && asked.length === 0, r2);
  await AF.set(P, 'ag1', { roleTitle: 'agent', neverContact: ['Liquid I.V.'] });
  const f2 = await AF.get(P, 'ag1');
  ok('saving the typed list keeps what research found', f2.found.length === 2 && f2.neverContact.length === 1, f2);
  await PRS.allow(P, 'ag1', "Raising Cane's", true);
  const f3 = await AF.get(P, 'ag1');
  ok('the holder can allow one', AF.neverContactHit(f3, "Raising Cane's") === null && AF.neverContactHit(f3, 'Dude Wipes') === 'Dude Wipes');
  await PRS.allow(P, 'ag1', "Raising Cane's", false);
  ok('and block it again', AF.neverContactHit(await AF.get(P, 'ag1'), "Raising Cane's") === "Raising Cane's");

  console.log('-- known before the first pitch --');
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('a3','ag1',$1)`, [JSON.stringify({ name: 'New Guy', sport: 'Baseball' })]);
  asked.length = 0;
  const e1 = await PRS.ensureFor(P, 'ag1', { id: 'a3', name: 'New Guy', sport: 'Baseball' }, { on: true, search: async (p) => { asked.push(p); return JSON.stringify([{ brand: 'Rawlings', evidence: 'NIL deal', source: page }]); } });
  ok('a never-researched athlete is researched by the fill', e1.ran === true && e1.found.length === 1 && asked.length === 1, e1);
  ok('and the find blocks at once', AF.neverContactHit(await AF.get(P, 'ag1'), 'Rawlings') === 'Rawlings');
  const e2 = await PRS.ensureFor(P, 'ag1', { id: 'a3', name: 'New Guy' }, { on: true, search: async () => { asked.push('again'); return '[]'; } });
  ok('once is enough', e2.ran === false && asked.length === 1);
  ok('off outside production', (await PRS.ensureFor(P, 'ag1', { id: 'zz', name: 'X' }, { on: false })).ran === false);
  const e3 = await PRS.ensureFor(P, 'ag1', { id: 'a9', name: 'Slow One' }, { on: true, waitMs: 30, search: () => new Promise((r) => setTimeout(() => r('[]'), 300)) });
  ok('slow research does not hold the night', e3.late === true);
  ok('a search that fails is not fatal', (await PRS.ensureFor(P, 'ag1', { id: 'a10', name: 'Err' }, { on: true, search: async () => { throw new Error('boom'); } })).ran === true);
  await new Promise((r) => setTimeout(r, 400));

  console.log('-- the athlete\'s own lines --');
  const prefs = J.athletePrefs({ neverPromote: ['Alcohol', 'Celsius'], exclusiveDeals: 'Nike, Gatorade' });
  ok('read as lists', prefs.never.length === 2 && prefs.exclusive.length === 2, prefs);
  ok('a named brand is refused by name', J.neverPromoteHit(prefs, 'CELSIUS') === 'Celsius' && J.neverPromoteHit(prefs, 'Red Bull') === null);
  const t0 = J.text({ prefs });
  ok('the picker is told both', /WILL NEVER PROMOTE[^\n]*Alcohol, Celsius/.test(t0) && /EXCLUSIVE DEAL WITH: Nike, Gatorade/.test(t0) && /competitor/.test(t0), t0);

  console.log('-- no direct competitors of a brand they are signed with --');
  await PRS.run(P, 'ag1', { only: ['a2'], force: true }, { search: async () => JSON.stringify([{ brand: 'SITKA Gear', category: 'hunting apparel', evidence: 'Paid partnership with SITKA', source: page }]) });
  const jc = await J.load(P, { id: 'a2', name: 'Cooper McDonald', partnerships: [{ brand: 'Oakley' }] }, 'ag1');
  ok('his partners: on the record and found by research', jc.partners.length === 2 && jc.partners.some((x) => x.brand === 'SITKA Gear' && /hunting apparel/.test(x.note)) && jc.partners.some((x) => x.brand === 'Oakley'), jc.partners);
  ok('the picker is told a rival is a conflict', /ALREADY HAS DEALS WITH:[\s\S]*SITKA Gear[\s\S]*NEVER OFFER A DIRECT COMPETITOR/.test(jc.text));
  ok('a store or a one-time sponsor rules out only itself', /merchandise or NIL store[^\n]*rules out nothing but itself/.test(jc.text));
  ok('another athlete on the account is free of it', !(await J.load(P, { id: 'a1', name: 'Cam Schmidt' }, 'ag1')).partners.some((x) => x.brand === 'SITKA Gear'));
  await PRS.allow(P, 'ag1', 'SITKA Gear', true);
  ok('a partner the holder allowed is no longer a conflict', !(await J.load(P, { id: 'a2' }, 'ag1')).partners.some((x) => x.brand === 'SITKA Gear'));
  await PRS.allow(P, 'ag1', 'SITKA Gear', false);
  ok('the reviewer checks it too', /direct competitor of a brand the athlete endorses/.test(PR.SYSTEM));
  { const q0 = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
    ok('research runs before the judgment is read', q0.indexOf("partnerResearch').ensureFor") < q0.indexOf('await JD.load(pool')); }

  console.log('-- house rules and the founder\'s calls --');
  ok('a rule needs words', (await J.addRule(P, ' ')).ok === false);
  const ru = await J.addRule(P, 'No clinics, dentists or law firms for anyone');
  ok('a rule is saved', ru.ok && (await J.rules(P)).length === 1);
  const mk = (id, agent, ath, brand, extra = '') => P.query(
    `INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no${extra ? ',' + extra.split('=')[0] : ''})
     VALUES ($1,$2,$3,$4,$5,'s','<p>x</p>','draft','p@x.com',1${extra ? ',' + extra.split('=')[1] : ''})`, [id, agent, ath, brand, brand.toLowerCase()]);
  await mk('l1', 'ag1', 'a2', 'Midwest Spine & Sport');
  await mk('l2', 'ag1', 'a2', 'Joe\'s KC BBQ');
  await mk('l3', 'ag1', 'a1', 'Cheba Hut', 'replied_at=NOW()');
  const tj = await J.toJudge(P, 20);
  ok('recent picks are offered for a ruling', tj.length === 3 && tj.some((x) => x.brand === 'Midwest Spine & Sport' && x.athlete === 'Cooper McDonald' && /pro football/.test(x.who)), tj);
  ok('a ruling is yes or no', (await J.judge(P, 'l1', 'maybe')).ok === false);
  ok('wrong, with a reason', (await J.judge(P, 'l1', 'no', 'no clinics for a linebacker')).ok === true);
  ok('right', (await J.judge(P, 'l2', 'yes', 'local institution, fans eat there')).ok === true);
  ok('a ruled pick is not offered again', (await J.toJudge(P, 20)).length === 1);
  const jl = await J.load(P, { neverPromote: ['Alcohol'] }, null);
  ok('all of it is read for a fill', jl.counts.rules === 1 && jl.counts.judged === 2 && jl.counts.replied === 1, jl.counts);
  ok('the rule is in the block', /HOUSE RULES[\s\S]*No clinics, dentists or law firms/.test(jl.text));
  ok('his no carries his reason', /CALLED THESE PICKS WRONG[\s\S]*Midwest Spine & Sport[^\n]*"no clinics for a linebacker"/.test(jl.text), jl.text);
  ok('his yes too', /CALLED THESE PICKS RIGHT[\s\S]*Joe's KC BBQ/.test(jl.text));
  ok('what wrote back is in the block', /WROTE BACK[\s\S]*Cheba Hut/.test(jl.text));
  await J.removeRule(P, ru.id);
  ok('a rule can be removed', (await J.rules(P)).length === 0);

  console.log('-- the second read --');
  ok('a pass', PR.parse('{"ok": true}').ok === true);
  ok('sent back with a reason', PR.parse('Sure.\n{"ok": false, "n": 1, "why": "Adidas competes with his exclusive Nike deal"}').why === 'Adidas competes with his exclusive Nike deal');
  ok('sent back with no reason is no answer', PR.parse('{"ok": false}') === null && PR.parse('nope') === null);
  const pp = PR.prompt({ athlete: { name: 'Cooper McDonald', sport: 'Football', athleteType: 'pro', team: 'Chiefs', _lessons: 'SECRET' }, business: { name: 'Adidas', category: 'apparel' },
    message: 'Hi Sam,\n\nCooper would be a great fit.', facts: { roleTitle: 'marketing manager', neverContact: ['Dude Wipes'] }, judgment: jl.text, senderName: 'Jamond DuBose' });
  ok('it reads the record, the sender, the account, the rules and the email', /Cooper McDonald/.test(pp) && /Title on file: marketing manager/.test(pp) && /Dude Wipes/.test(pp) && /WILL NEVER PROMOTE/.test(pp) && /THE EMAIL\nHi Sam/.test(pp), pp);
  ok('the record is not doubled with the lessons', !/SECRET/.test(pp));
  ok('a problem sends it back', (await PR.review({ message: 'x' }, { oneShot: async () => '{"ok": false, "n": 1, "why": "Adidas competes with his exclusive Nike deal"}' })).ok === false);
  ok('no answer lets it through', (await PR.review({ message: 'x' }, { oneShot: async () => 'hmm' })).ok === true);
  ok('an error lets it through', (await PR.review({ message: 'x' }, { oneShot: async () => { throw new Error('x'); } })).ok === true);
  // Dec 8 2026: the first night threw away every finished pitch on one account
  // because the sender's name was "not on file".
  ok('how the sender introduces himself is never questioned', (await PR.review({ message: 'x', facts: { roleTitle: '' } }, { oneShot: async () => '{"ok": false, "n": 3, "why": "The email identifies the sender as Zane Hampton of KMM Sports but no name is on file"}' })).ok === true);
  ok('unless a non-agent title is on file', (await PR.review({ message: 'x', facts: { roleTitle: 'marketing manager' } }, { oneShot: async () => '{"ok": false, "n": 3, "why": "calls the sender an agent"}' })).ok === false);
  ok('with no title to enforce the reviewer is not handed a sender to check', /Nothing to check/.test(PR.prompt({ athlete: { name: 'A' }, message: 'm', facts: { roleTitle: '' } })) && !/Title: agent/.test(PR.prompt({ athlete: { name: 'A' }, message: 'm' })));
  ok('style is not its job', /Do NOT send it back for tone, length, wording/.test(PR.SYSTEM));
  ok('off in tests, on in production', PR.ON() === false && PRS.ON() === false);

  console.log('-- wired in --');
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the fill researches before it reads the account', q.indexOf("partnerResearch').ensureFor") > 0 && q.indexOf("partnerResearch').ensureFor") < q.indexOf('const _facts = await AF.get'));
  ok('found partners and never-promote reach the picker', /_facts\.foundBlocked \|\| \[\]\), \.\.\.\(_judgment\.prefs\.never/.test(q));
  ok('the judge and the picker get the whole block', /_fitAthlete\._lessons = \[_judgment\.text, _lessons\.text\]/.test(q) && /_fitAthlete\._lessons = _judgment\.text;/.test(q));
  ok('a never-promote brand is skipped before research (both loops)', (q.match(/JD\.neverPromoteHit\(_judgment\.prefs, cand\.brand_name\)/g) || []).length === 2);
  ok('every finished draft is read again (both writes)', (q.match(/PR\.review\(\{ athlete: _fitAthlete/g) || []).length === 2 && (q.match(/the reviewer sent it back/g) || []).length >= 4);
  const ix = fs.readFileSync(REPO + 'server/index.js', 'utf8');
  ok('routes: judge, house rules, research, allow', /'\/admin\/judge'/.test(ix) && /'\/api\/admin\/house-rules'/.test(ix) && /'\/api\/admin\/partner-research'/.test(ix) && /'\/api\/agent\/settings\/facts\/allow'/.test(ix));
  ok('the weekly re-check starts with the server', /PRS\.startSweep\(store\.pool\)/.test(ix));
  const h = fs.readFileSync(REPO + 'public/index.html', 'utf8');
  ok('the athlete form asks', /id="a_never"/.test(h) && /id="a_exclusive"/.test(h) && (h.match(/neverPromote: document\.getElementById\('a_never'\)/g) || []).length === 2);
  ok('Settings shows what research found', /id="facts-found"/.test(h) && /function allowFound/.test(h));
  const ac = fs.readFileSync(REPO + 'server/services/athleteCreate.js', 'utf8');
  ok('a new athlete keeps them (and men\'s or women\'s)', /neverPromote: require\('\.\/judgment'\)/.test(ac) && /gender: \/\^\(male\|female\)\$\//.test(ac));
  ok('the judging page is real script', (() => { try { new Function(require(REPO + 'server/services/judgePage').html().match(/<script>([\s\S]*)<\/script>/)[1].replace('load();', '')); return true; } catch (e) { return false; } })());

  { const q1 = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
    ok('an athlete on hold is not researched or spent on', /outreachHold === true/.test(q1) && q1.indexOf('outreachHold === true') < q1.indexOf('PAUSED ATHLETES COST NOTHING') && /onHold: true/.test(q1)); }
  console.log(`\n${N - F} of ${N} passed`);
  await P.end().catch(() => {});
  process.exit(F ? 1 : 0);
})();
