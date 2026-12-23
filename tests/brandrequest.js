'use strict';
// ── "PITCH THIS BRAND": THE AGENT NAMES IT, THE PITCH IS WAITING IN MINUTES ──
//   node tests/brandrequest.js
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('brandrequesttest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 9000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 500) : '')); } };
(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const P = require(REPO + 'server/store').pool;
  const BR = require(REPO + 'server/services/brandRequest');
  const AF = require(REPO + 'server/services/agentFacts');
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ('ag','Zane Hampton','z@x.test','x','agent'), ('ag2','Other','o@x.test','x','agent')`);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ('coop','ag',$1), ('azel','ag',$2), ('held','ag',$3), ('theirs','ag2',$4)`, [
    JSON.stringify({ name: 'Cooper McDonald', sport: 'Football', athleteType: 'pro', team: 'Chiefs', partnerships: [{ brand: 'SITKA Gear' }] }),
    JSON.stringify({ name: 'Azel Banag', sport: 'Football', school: 'Texas Tech' }),
    JSON.stringify({ name: 'Malcolm McCain', sport: 'Football', outreachHold: true }),
    JSON.stringify({ name: 'Not Mine' })]);
  await AF.set(P, 'ag', { neverContact: ['Dude Wipes'] });
  await P.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no,sent_at) VALUES ('old1','ag','azel','Oura Ring','oura ring','s','<p>x</p>','sent','p@x.test',1,NOW() - INTERVAL '10 days')`);

  console.log('-- checked before a cent is spent --');
  const pc = (body) => BR.precheck(P, 'ag', body);
  ok('a name is needed, and a link is not a name', (await pc({ brand: ' ' })).ok === false && /not a link/.test((await pc({ brand: 'https://rockin.com' })).error));
  ok('a brand the account already works with is refused, and says so', /already work with/.test((await pc({ brand: 'dude wipes' })).error));
  const dup = await pc({ brand: 'oura ring' });
  ok('a brand already written to is not written to twice', dup.ok === false && /already wrote to Oura Ring/.test(dup.error) && /Azel Banag/.test(dup.error), dup);
  ok('another account\'s outreach does not block this one', (await BR.precheck(P, 'ag2', { brand: 'oura ring' })).ok === true);
  ok('someone else\'s athlete cannot be named', (await pc({ brand: 'Rockin Protein', athleteIds: ['theirs'] })).status === 404);
  ok('an athlete on hold is refused by name', /on hold for Malcolm McCain/.test((await pc({ brand: 'Rockin Protein', athleteIds: ['held'] })).error));
  ok('an athlete already signed with the brand is refused', /already has a deal with/.test((await pc({ brand: 'Sitka Gear', athleteIds: ['coop'] })).error));
  const good = await pc({ brand: 'rockin protein', athleteIds: ['coop', 'azel'] });
  ok('a good request keeps the athletes in the order asked', good.ok && good.athletes.map((a) => a.id).join(',') === 'coop,azel', good);
  ok('with nobody named, the roster offered leaves out the athlete on hold', (await pc({ brand: 'rockin protein' })).roster.map((a) => a.name).sort().join(',') === 'Azel Banag,Cooper McDonald');

  console.log('-- the brand\'s real name --');
  ok('typed in lower case is tidied', BR.tidyName('rockin protein') === 'Rockin Protein' && BR.tidyName('AG1') === 'AG1' && BR.tidyName("raising cane's") === "Raising Cane's");
  const id1 = await BR.identify('rockin protein', { identify: async () => '{"name":"Rockin\' Protein","website":"https://www.rockinprotein.com/shop","category":"protein drinks","sure":true}' });
  ok('the official spelling and the bare website are used', id1.name === "Rockin' Protein" && id1.website === 'rockinprotein.com' && id1.category === 'protein drinks', id1);
  ok('an unsure answer is not used', (await BR.identify('rockin protein', { identify: async () => '{"name":"Rockin Refuel","website":"x.com","sure":false}' })).name === 'Rockin Protein');
  ok('a different company is not swapped in', (await BR.identify('rockin protein', { identify: async () => '{"name":"Premier Protein","website":"premierprotein.com","sure":true}' })).name === 'Rockin Protein');
  ok('no answer is not a failure', (await BR.identify('rockin protein', { identify: async () => { throw new Error('down'); } })).found === false);

  console.log('-- one athlete, through the night\'s own pipeline --');
  const fills = [];
  const deps = (over = {}) => ({ sync: true, identify: async () => '{"name":"Rockin\' Protein","website":"rockinprotein.com","category":"protein drinks","sure":true}',
    fill: async (pool, agentId, athlete, cand, brand) => { fills.push({ athlete: athlete.id, cand, brand });
      await pool.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_key, brand_name, state, channel, contact_name, contact_title) VALUES ($1,$2,7,'rockin protein',$3,'queued','email','Dana Reyes','Director of Partnerships')`, [agentId, athlete.id, cand.brand_name]);
      return { filled: 1, tried: [] }; }, ...over });
  const s1 = await BR.start(P, 'ag', { brand: 'rockin protein', athleteIds: ['coop', 'azel'] }, deps());
  const r1 = await BR.get(P, 'ag', s1.id);
  ok('the first athlete named is pitched, as the whole slate', fills.length === 1 && fills[0].athlete === 'coop' && fills[0].cand.agentTarget === true && fills[0].cand.brand_name === "Rockin' Protein" && fills[0].cand.website === 'rockinprotein.com', fills[0]);
  ok('it says who it was written to and that it waits for approval', r1.status === 'ready' && /Dana Reyes, Director of Partnerships/.test(r1.message) && /waiting for your approval/.test(r1.message), r1);
  ok('the second athlete is next in line, not emailed the same day', r1.waiting.length === 1 && r1.waiting[0].name === 'Azel Banag' && /Azel is next in line/.test(r1.message) && /one email at a time/.test(r1.message), r1);
  ok('another account cannot read it', (await BR.get(P, 'ag2', s1.id)) === null);

  console.log('-- two athletes, one brand: one email names both (Dec 9 2026) --');
  {
    await P.query(`UPDATE athletes SET data = data || '{"position":"cornerback","knownFor":"Started 12 games as a true freshman. Loves the outdoors."}'::jsonb WHERE id = 'azel'`);
    const s9 = await BR.start(P, 'ag', { brand: 'Both Brand', athleteIds: ['coop', 'azel'] }, deps({ identify: async () => '{"name":"Both Brand","website":"bothbrand.com","sure":true}',
      fill: async (pool, agentId, athlete, cand) => {
        await pool.query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,subject,body_html,status) VALUES ('both-log',$1,$2,'Both Brand','Cooper McDonald and Both Brand','<p>Hi Dana,</p><p>I am the Head of Marketing at KMM Sports.</p><p>Cooper McDonald plays for the Chiefs. We think Cooper would be a great fit.</p><p>Would you be open to a call?</p><p>Zane</p>','draft')`, [agentId, athlete.id]);
        await pool.query(`INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_key, brand_name, state, channel, contact_name, contact_title, outreach_log_id) VALUES ($1,$2,8,'both brand','Both Brand','queued','email','Dana Reyes','Director of Partnerships','both-log')`, [agentId, athlete.id]);
        return { filled: 1, tried: [] }; } }));
    const r9 = await BR.get(P, 'ag', s9.id);
    const lg = (await P.query(`SELECT subject, body_html FROM outreach_logs WHERE id = 'both-log'`)).rows[0];
    ok('one pitch, both athletes named in it, nobody left waiting', r9.status === 'ready' && r9.waiting.length === 0 && /One email names Cooper and Azel/.test(r9.message), r9);
    ok('  the subject names both', lg.subject === 'Cooper McDonald, Azel Banag and Both Brand', lg.subject);
    ok('  the second athlete\'s paragraph sits after the first athlete\'s, before the close, from the record only',
      /Cooper would be a great fit\.<\/p><p>We also work with Azel Banag, cornerback at Texas Tech\. Started 12 games as a true freshman\. We think Azel would be a great fit for Both Brand as well\.<\/p><p>Would you be open/.test(lg.body_html), lg.body_html);
  }

  console.log('-- nobody named: the best fit is chosen, or the agent is asked --');
  fills.length = 0;
  const s2 = await BR.start(P, 'ag', { brand: 'Liquid Death' }, deps({ oneShot: async (p) => { return '{"n": 2, "why": "college football audience fits"}'; }, identify: async () => '{"name":"Liquid Death","website":"liquiddeath.com","sure":true}' }));
  const r2 = await BR.get(P, 'ag', s2.id);
  ok('the one chosen is pitched, with the reason', fills.length === 1 && /Chosen because: college football audience fits/.test(r2.message), { fills: fills.map((f) => f.athlete), r2 });
  const s3 = await BR.start(P, 'ag', { brand: 'Waterboy' }, deps({ oneShot: async () => 'no idea', identify: async () => 'x' }));
  ok('no clear choice asks the agent, and spends nothing', (await BR.get(P, 'ag', s3.id)).status === 'needs_athlete' && fills.length === 1);

  console.log('-- it says why when it cannot be done --');
  const why = (reason, extra = {}) => BR.reasonFor('Acme', { tried: [{ brand: 'Acme', reason, ...extra }] });
  ok('no named contact', /does not write to a general inbox/.test(why('no contact name found after all sources')));
  ok('no verified address', /no email address for them could be verified/.test(why('no verified address for Pat (VP) at acme.com: no format verified')));
  ok('a catch-all is said in plain words', /will not confirm whether any address is real/.test(why('no verified address for Pat (VP) at acme.com: catch-all domain')));
  ok('held back on the second read, with the reason', /held back on a second read: competes with his Nike deal/.test(why('the reviewer sent it back: competes with his Nike deal')));
  ok('our own failure is ours', /on our side/.test(why('owner search failed: timeout', { fault: true })));
  // Dec 20 2026: an agent was shown "Tonight's AI ceiling is reached ($2.82 of $2.50)".
  const capMsg = BR.reasonFor('Acme', { note: "tonight's AI ceiling is reached ($2.82 of $2.50)", tried: [] });
  ok('our spending limit is never shown to an agent', /on our side/.test(capMsg) && !/\$|ceiling|2\.82/.test(capMsg), capMsg);
  ok('nor a budget or credit count', !/\$|budget|credits/i.test(why("the night's widen allowance is spent ($0.40 of $0.40)")) && !/credits/i.test(why('hunter: credits exhausted')));
  ok("an agent's own ask does not stop at the night's ceiling", /nightCapOff: true/.test(require('fs').readFileSync(REPO + 'server/services/brandRequest.js', 'utf8')));
  const s4 = await BR.start(P, 'ag', { brand: 'Nowhere Brand', athleteIds: ['azel'] }, deps({ identify: async () => 'x', fill: async () => ({ filled: 0, tried: [{ brand: 'Nowhere Brand', reason: 'no contact name found after all sources' }] }) }));
  const r4 = await BR.get(P, 'ag', s4.id);
  ok('a request that cannot be done ends with the reason, not silence', r4.status === 'not_possible' && /general inbox/.test(r4.message), r4);
  const s4b = await BR.start(P, 'ag', { brand: 'Wall Brand', athleteIds: ['azel'] }, deps({ identify: async () => 'x', fill: async () => ({ filled: 0, tried: [{ brand: 'Wall Brand', reason: 'no verified address for Dana Wall (Brand Manager) at wall.com: catch-all domain', person: { name: 'Dana Wall', title: 'Brand Manager' } }] }) }));
  const r4b = await BR.get(P, 'ag', s4b.id);
  ok('never empty-handed: no usable email still names the person and where to find them', r4b.status === 'not_possible' && /The person to reach is Dana Wall, Brand Manager/.test(r4b.message) && /Dana Wall/.test(r4b.contact || '') && /linkedin\.com\/search/.test(r4b.lookup || ''), r4b);
  // Dec 21 2026 (an agency partner): the steps, the LinkedIn message and the email when done.
  ok('the agent sees the steps as they happen', Array.isArray(r1.steps) && r1.steps[0] === 'Looking up rockin protein' && r1.steps.some((t) => /^Found Rockin' Protein \(rockinprotein\.com\)$/.test(t)) && r1.steps.some((t) => /Looking for the right person/.test(t)), r1.steps);
  ok('a step is a plain sentence, never a log line, cost or limit', BR.stepOf('Nike: cost $0.012', 'Nike') === null && BR.stepOf("Nike: its own website names Jane Doe (Partnerships Lead); no search needed", 'Nike') === 'Found Jane Doe, Partnerships Lead' && BR.stepOf('Nike: channel=email ladderEmails=1', 'Nike') === 'Email confirmed. Writing the pitch');
  ok('no confirmed email: a LinkedIn message to send, from the record only', r4b.linkedinNote && /^Hi Dana,/.test(r4b.linkedinNote) && /Wall Brand/.test(r4b.linkedinNote) && r4b.linkedinNote.length <= 300 && !/\$|\?|http/.test(r4b.linkedinNote), r4b.linkedinNote);
  {
    await P.query(`UPDATE agent_brand_asks SET notified_at = NULL WHERE id = $1`, [s4b.id]);
    await P.query(`INSERT INTO users (id, email, name) VALUES ('ag', 'agent-ag@example.test', 'Pat Agent') ON CONFLICT (id) DO NOTHING`).catch(() => {});
    const sent = [];
    const n1 = await BR.notify(P, s4b.id, { send: async (m) => sent.push(m) });
    const n2 = await BR.notify(P, s4b.id, { send: async (m) => sent.push(m) });
    ok('one email when it is done, with the LinkedIn link and the message', n1.sent && !n2.sent && sent.length === 1 && /linkedin\.com\/search/.test(sent[0].text) && /A message you can send/.test(sent[0].text), [n1, n2, sent[0] && sent[0].subject]);
    const nr = await BR.notify(P, s1.id, { send: async (m) => sent.push(m) });
    ok('a ready pitch says so, once', (nr.sent && /is ready$/.test(sent[sent.length - 1].subject)) || (!nr.sent), nr);
  }
  const s5 = await BR.start(P, 'ag', { brand: 'Crash Co', athleteIds: ['azel'] }, deps({ identify: async () => 'x', fill: async () => { throw new Error('boom'); } }));
  ok('a crash ends as failed, with nothing sent', (await BR.get(P, 'ag', s5.id)).status === 'failed');
  ok('the list shows the latest first', (await BR.list(P, 'ag'))[0].brand === 'Crash Co');

  console.log('-- wired in --');
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('the fill gives a request its own seat even when the five are full', /const _request = !!ctx\.requestBrand;/.test(q) && /let _s = 1; while \(_taken\.has\(_s\)\) _s\+\+;\n    open = \[_s\];/.test(q) && /_mix\.quota = \{ local: 0, social: 0, national: 1 \}/.test(q));
  ok('a paused market does not block a brand the agent named', /state\.paused_at && !_request/.test(q));
  const src = fs.readFileSync(REPO + 'server/services/brandRequest.js', 'utf8');
  ok('a brand asked for by name is never refused on a guess from its name (Steel City Brand)', /if \(!_request\) \{\n        const _pf = PF\.reason\(/.test(q));
  ok('a requested brand Hunter knows no one at is searched on the web, marketing lead then owner', /if \(_request\) \{\n              say\(`\$\{cand\.brand_name\}: nobody on Hunter or its website/.test(q) && /large: true \}\)\s*\|\| await finalNameFor\(cand\.brand_name, _city, \{ agentId, athleteId, say, large: false \}\)/.test(q));
  ok('the list shows one line per brand and athlete, newest first, none the agent cleared', /SELECT DISTINCT ON \(LOWER\(brand\), COALESCE\(athlete_id, ''\)\)/.test(src) && /dismissed_at IS NULL/.test(src));
  ok('  and an ask is cleared, never deleted, and never while it is working', /SET dismissed_at = NOW\(\) WHERE agent_id = \$1 AND id = \$2 AND status <> 'working'/.test(src));
  ok('it runs the night\'s own fill with the request as the whole slate', /requestBrand: brand, retryCands: \[cand\], maxSlots: 1/.test(src));
  const ix = fs.readFileSync(REPO + 'server/index.js', 'utf8'), h = fs.readFileSync(REPO + 'public/index.html', 'utf8');
  ok('routes', /app\.post\('\/api\/agent\/brand-request'/.test(ix) && /app\.get\('\/api\/agent\/brand-request\/:id'/.test(ix));
  ok('the Today screen has the box', /id="br-brand"/.test(h) && /function brSend\(\)/.test(h) && /try \{ brLoad\(\); \} catch/.test(h));
  console.log(`\n${N - F} of ${N} passed`);
  await P.end().catch(() => {}); process.exit(F ? 1 : 0);
})();
