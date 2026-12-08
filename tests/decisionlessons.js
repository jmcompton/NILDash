'use strict';
// ── THE NIGHTLY PICKS LEARN FROM WHAT WAS APPROVED AND SKIPPED ───────────────
//
//   node tests/decisionlessons.js
//
// JohnMark, Dec 1 2026: "see the outreach that we have approved and skipped and
// learn from that ... on a daily basis." services/decisionLessons.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('decisionlessonstest', { schema: true });
const WAIT = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const fs = require('fs');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 800) : '')); } };

(async () => {
  await new Promise((r) => setTimeout(r, WAIT));
  const store = require(REPO + 'server/store');
  const P = store.pool;
  const DL = require(REPO + 'server/services/decisionLessons');
  const Closer = require(REPO + 'server/services/closer');
  const FJ = require(REPO + 'server/services/fitJudge');
  await DL.ensureColumns(P);
  await require(REPO + 'server/services/managedClients').ensureColumns(P);

  // Two done-for-you clients (the founder works both) and one self-serve agent.
  for (const [id, managed] of [['zane', true], ['jamond', true], ['solo', false]]) {
    await P.query(`INSERT INTO users (id, email, name, role, password, managed_since) VALUES ($1, $2, $1, 'agent', 'x', $3) ON CONFLICT (id) DO NOTHING`,
      [id, id + '@example.com', managed ? new Date() : null]);
  }
  const ath = async (id, agent, data) => P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`, [id, agent, JSON.stringify(data)]);
  await ath('cooper', 'zane', { name: 'Cooper McDonald', athleteType: 'pro', sport: 'football' });
  await ath('pinnock', 'jamond', { name: 'Jason Pinnock', athleteType: 'pro', sport: 'football' });
  await ath('kid', 'solo', { name: 'Solo Kid', athleteType: 'college', sport: 'football' });

  let seq = 0;
  const pitch = async (agent, athlete, brand, category, state) => {
    const id = 'oq-t-' + (++seq);
    await P.query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, status, body_html, created_at, updated_at)
                   VALUES ($1, $2, $3, $4, 'draft', '<p>x</p>', NOW(), NOW())`, [id, agent, athlete, brand]);
    await P.query(`INSERT INTO outreach_queue (agent_id, athlete_id, brand_name, brand_key, business_category, lane, state, outreach_log_id, slot, channel)
                   VALUES ($1, $2, $3, $4, $5, 'local', 'queued', $6, $7, 'email')`, [agent, athlete, brand, brand.toLowerCase(), category, id, seq]);
    if (state === 'approved') await P.query(`UPDATE outreach_logs SET approved_at = NOW(), status = 'approved' WHERE id = $1`, [id]);
    return id;
  };

  // Zane's account: what the founder said yes and no to.
  await pitch('zane', 'cooper', "Joe's KC BBQ", 'restaurant', 'approved');
  await pitch('zane', 'cooper', 'Garozzo\'s Italian', 'restaurant', 'approved');
  const clinics = [];
  for (const b of ['PRO SPORT Spine', 'Proclinix Physical Therapy', 'Metro SportsMed']) clinics.push(await pitch('zane', 'cooper', b, 'health'));
  for (const id of clinics) await Closer.skipDraft(P, 'zane', id, { why: 'fit' });
  // Jamond's account: a good bank, skipped only because the old writer's wording was bad.
  const wording = await pitch('jamond', 'pinnock', 'First Federal Bank', 'bank');
  await Closer.skipDraft(P, 'jamond', wording, { why: 'wording' });
  const bank2 = await pitch('jamond', 'pinnock', 'Second Bank', 'bank');
  const bank3 = await pitch('jamond', 'pinnock', 'Third Bank', 'bank');
  await Closer.skipDraft(P, 'jamond', bank2); await Closer.skipDraft(P, 'jamond', bank3);
  // The self-serve agent's own taste is his alone.
  await pitch('solo', 'kid', 'Solo Taco', 'restaurant', 'approved');

  console.log('-- what is learned --');
  const z = await DL.load(P, 'zane');
  ok('approvals and skips are both read', z.counts.approved === 2 && z.counts.skipped >= 3, z.counts);
  ok('a kind skipped three times and never approved is stopped', z.blocked.get('health') === 3, [...z.blocked]);
  ok('the examples are by name, with who they were for', /Joe's KC BBQ \(restaurant\) for a pro football athlete/.test(z.text) && /PRO SPORT Spine \(health\)/.test(z.text), z.text);
  // Dec 8 2026: skips nobody gave a reason for are not a verdict on the kind.
  { const u = []; for (const n of ['A Motors', 'B Motors', 'C Motors', 'D Motors']) u.push(await pitch('solo', 'kid', n, 'auto'));
    for (const id of u) await Closer.skipDraft(P, 'solo', id);
    ok('four skips with no reason given do not close a whole kind', !(await DL.load(P, 'solo')).blocked.has('auto'));
    ok('it takes eight of those', DL.BLOCK_UNEXPLAINED === 8 && DL.BLOCK_AFTER === 3); }
  const j = await DL.load(P, 'jamond');
  ok("the founder's decisions in Zane's account teach Jamond's (both done-for-you)", j.blocked.has('health') && /Joe's KC BBQ/.test(j.text), j.text);
  ok('a skip for the wording is not a lesson about the business', !/First Federal Bank/.test(j.text) && !j.blocked.has('bank'), [...j.blocked]);
  const s = await DL.load(P, 'solo');
  ok("a self-serve agent learns from his own decisions only", s.counts.approved === 1 && !s.blocked.size && !/Joe's/.test(s.text), s);
  const zs = await DL.load(P, 'zane');
  ok("and his decisions do not reach the founder's clients", !/Solo Taco/.test(zs.text));

  console.log('-- what it changes --');
  const picks = [{ brand_name: 'Movement Physio', businessCategory: 'health', lane: 'local' }, { brand_name: 'Q39 BBQ', businessCategory: 'restaurant', lane: 'local' },
    { brand_name: 'Spine Center', category: 'health', lane: 'local', agentTarget: true }];
  const b = DL.applyBlocks(picks, z);
  ok('a blocked kind is not offered, unless the agent named it', b.picks.map((x) => x.brand_name).join('|') === 'Q39 BBQ|Spine Center' && b.dropped[0].brand === 'Movement Physio', b);
  let seen = '';
  await FJ.rank([{ brand_name: 'Q39 BBQ', lane: 'local' }, { brand_name: 'Ace Roofing', lane: 'local' }], { name: 'Cooper McDonald', athleteType: 'pro', _lessons: z.text },
    { oneShot: async (p) => { seen = p; return '[{"n":1,"score":5,"why":"x"},{"n":2,"score":2,"why":"x"}]'; } });
  ok('the fit judge is shown the decisions', /WHAT THIS AGENT HAS ALREADY DECIDED/.test(seen) && /Joe's KC BBQ/.test(seen));
  const PB = require(REPO + 'server/services/proBrands');
  ok('so is the national-brand picker', /Never suggest one like the skipped ones/.test(PB.athleteLines({ name: 'X', _lessons: z.text })));

  console.log('-- the scout penalty too --');
  const sig = await store.loadSkipSignals('jamond', 'pinnock');
  ok('a wording skip keeps that business away from the athlete but does not count against banks', !(sig.athleteCats.get('bank') > 2) && (sig.athleteCats.get('bank') || 0) === 2, [...sig.athleteCats]);

  console.log('-- tagging after the fact --');
  const t = await DL.tagSkips(P, 'jamond', [bank2, bank3], 'wording');
  ok('skips can be tagged as not about the business', t.ok && t.tagged === 2, t);
  ok('and then teach nothing', !(await DL.load(P, 'jamond')).text.includes('Second Bank'));
  ok('a made-up reason is refused', !(await DL.tagSkips(P, 'jamond', [bank2], 'because')).ok);

  console.log('-- wiring --');
  const q = fs.readFileSync(REPO + 'server/jobs/outreachQueue.js', 'utf8');
  ok('every fill reads the decisions and hands them on', /DL\.load\(pool, agentId\)/.test(q) && /_fitAthlete\._lessons = \[_judgment\.text, _lessons\.text\]/.test(q) && /DL\.applyBlocks\(sl\.picks, _lessons\)/.test(q));

  console.log(`\n${N - F}/${N} passed`);
  await P.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
