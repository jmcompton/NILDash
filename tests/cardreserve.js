'use strict';
// THE STOCK (Dec 16 2026): cards found ahead of time are kept with no draft;
// open slots take them first, through insertCard's gates; stale, stopped and
// already-worked ones are dropped, never placed.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = require('./helpers/freshDb').freshDb('cardreservetest', { schema: true });
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store');
const Q = require(REPO + 'server/services/outreachQueue');
const JOB = require(REPO + 'server/jobs/outreachQueue');
const CR = require(REPO + 'server/services/cardReserve');
const S = require(REPO + 'server/services/suppression');
let F = 0, N = 0;
const ok = (n, c, g) => { N++; if (c) console.log('  PASS  ' + n); else { F++; console.log('  FAIL  ' + n + (g !== undefined ? '   got=' + JSON.stringify(g).slice(0, 400) : '')); } };
const AG = 'cr-agent', ATH = 'cr-ath', ATH2 = 'cr-ath2';
const ladder = (email, name) => ({ mainLine: { phone: '205-555-0100' }, tiers: [{ tier: 1, label: 'Decision makers', rows: [{ name, title: 'Owner', email, emailVerified: true }] }] });
const cardFor = (brand, first, email) => {
  const c = Q.buildCard({ brand, pitch: { message: `Hi ${first}, Kalvin plays for Mississippi State.\n\nOpen to a quick call this week?` } },
    { mainLine: {}, tiers: [{ tier: 1, label: 'Decision makers', rows: [{ name: first + ' Lee', title: 'Owner' }] }, { tier: 3, label: 'Business channels', rows: [{ label: 'General inbox', email, kind: 'named' }] }] }, null);
  return { ...c, channel: 'email', email, emailVerified: true, contactName: first + ' Lee', contactTitle: 'Owner', brandKey: 'name:' + brand.toLowerCase(), lane: 'local' };
};

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  await P.query(`INSERT INTO users (id,name,email,password,role) VALUES ($1,'Zane','z@x.example','x','agent')`, [AG]);
  await P.query(`INSERT INTO athletes (id,agent_id,data) VALUES ($1,$3,'{"name":"Kalvin Dinkins","school":"Mississippi State","state":"MS"}'),($2,$3,'{"name":"Other Guy","school":"Mississippi State","state":"MS"}')`, [ATH, ATH2, AG]);

  console.log('-- into the stock --');
  const c1 = cardFor('Umi Steakhouse', 'Dana', 'dana@umi.example');
  ok('a built card is a sendable email card', c1.channel === 'email' && !Q.cardNameProblem(c1), Q.cardNameProblem(c1));
  const w = await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 900, card: c1, reserve: true });
  ok('a stock pass stores it', w === true);
  ok('  with no queue row', (await P.query(`SELECT COUNT(*)::int n FROM outreach_queue WHERE athlete_id=$1`, [ATH])).rows[0].n === 0);
  ok('  and no draft, so nothing can send it', (await P.query(`SELECT COUNT(*)::int n FROM outreach_logs WHERE athlete_id=$1`, [ATH])).rows[0].n === 0);
  ok('the stock counts it and knows the name', (await CR.count(P, ATH)) === 1 && (await CR.names(P, ATH)).has('umi steakhouse'));
  ok('the same business is not stocked twice', (await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 901, card: c1, reserve: true })) === false);
  const bad = { ...cardFor('Vape Town', 'Rob', 'rob@vape.example'), brandName: 'Cloud Vape Shop' };
  ok('a card the gates refuse is never stocked (vape)', (await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 902, card: bad, reserve: true })) === false);

  console.log('\n-- out of the stock --');
  await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 901, card: cardFor('Bin Six Twelve', 'Ana', 'ana@bin612.example'), reserve: true });
  await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 902, card: cardFor('Stopped Diner', 'Tom', 'tom@stopped.example'), reserve: true });
  await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 903, card: cardFor('Old Grill', 'Sue', 'sue@old.example'), reserve: true });
  await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: 904, card: cardFor('Shared Gym', 'Max', 'max@sharedgym.example'), reserve: true });
  await P.query(`UPDATE card_reserve SET created_at = NOW() - INTERVAL '30 days' WHERE brand_name = 'Old Grill'`);
  await S.optOut(P, 'tom@stopped.example', { reason: 'they asked us to stop', agentId: AG });
  await JOB.insertCard(P, { agentId: AG, athleteId: ATH2, slot: 1, card: cardFor('Shared Gym', 'Max', 'max@sharedgym.example') });
  const pr = await CR.promote(P, { agentId: AG, athleteId: ATH, slots: [1, 2, 3, 4, 5], place: (slot, card) => JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot, card }) });
  ok('open slots take stocked cards, oldest first', pr.placed.map((x) => x.brand).join() === 'Umi Steakhouse,Bin Six Twelve', pr);
  ok('a card older than 21 days is dropped', pr.dropped.some((x) => x.brand === 'Old Grill' && /older than 21/.test(x.why)), pr.dropped);
  ok('a business that asked us to stop is dropped', pr.dropped.some((x) => x.brand === 'Stopped Diner' && /asked not to be contacted/.test(x.why)), pr.dropped);
  ok('a business another of the agent\'s athletes holds is dropped', pr.dropped.some((x) => x.brand === 'Shared Gym' && /another/.test(x.why)), pr.dropped);
  const q = (await P.query(`SELECT slot, brand_name, outreach_log_id FROM outreach_queue WHERE athlete_id=$1 AND state='queued' ORDER BY slot`, [ATH])).rows;
  ok('a placed card is a real queue card with its draft', q.length === 2 && q[0].slot === 1 && q.every((r) => r.outreach_log_id), q);
  ok('the stock is empty after', (await CR.count(P, ATH)) === 0);
  const again = await CR.promote(P, { agentId: AG, athleteId: ATH, slots: [3], place: async () => true });
  ok('nothing left, nothing placed', again.placed.length === 0);

  console.log('\n-- who gets stocked --');
  await P.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS managed_since TIMESTAMPTZ`);
  await P.query(`UPDATE users SET managed_since = NOW() WHERE id = $1`, [AG]);
  await P.query(`INSERT INTO email_accounts (id, user_id, provider, email_address, status) VALUES ('cr-ea',$1,'gmail','z@x.example','active')`, [AG]);
  let list = await CR.underTarget(P);
  ok('an athlete whose five are not full is not stocked (the sweep fills them)', !list.some((x) => x.athleteId === ATH), list);
  for (let i = 3; i <= 5; i++) await JOB.insertCard(P, { agentId: AG, athleteId: ATH, slot: i, card: cardFor('Fill Shop ' + i, 'Kim', `kim${i}@fill${i}.example`) });
  list = await CR.underTarget(P);
  ok('an athlete with five full and an empty stock is stocked', list.some((x) => x.athleteId === ATH && x.stock === 0), list);

  console.log(`\n${N - F}/${N} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
