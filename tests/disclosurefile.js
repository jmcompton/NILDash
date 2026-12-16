'use strict';
// Runs against the local test Postgres.   node tests/disclosurefile.js
//
// THE NIL GO DISCLOSURE FILE (Dec 15 2026): one deal in NIL Go's order
// (Sponsor, Facilitator, obligations, time period, compensation, purpose),
// the checks NIL Go runs, proof of performance, and the 5% fee cap.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store.js');
const DF = require(REPO + 'server/services/disclosureFile.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const P = () => store.pool;
const AG = 'df-agent', OTHER = 'df-other';
const chk = (f, k) => f.checks.find((c) => c.key === k) || {};
const fld = (f, k) => f.fields.find((x) => x.key === k) || {};

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  await require(REPO + 'server/services/dealLog.js').ensureTable(P()).catch(() => {});
  await DF.ensureColumns(P());
  const clean = async () => {
    await P().query(`DELETE FROM deal_outcomes WHERE agent_id LIKE 'df-%'`).catch(() => {});
    await P().query(`DELETE FROM athlete_self_deals WHERE agent_id LIKE 'df-%'`).catch(() => {});
    await P().query(`DELETE FROM athletes WHERE id LIKE 'df-%'`).catch(() => {});
    await P().query(`DELETE FROM users WHERE id LIKE 'df-%'`).catch(() => {});
  };
  await clean();
  await P().query(`INSERT INTO users (id,name,email,password,role) VALUES ($1,'Df Agent','df@x.example','x','agent'),($2,'Other','dfo@x.example','x','agent')`, [AG, OTHER]);
  await P().query(`INSERT INTO athletes (id,agent_id,data) VALUES ('df-a1',$1,'{"name":"Kalvin Dinkins","school":"Mississippi State","sport":"Football","instagram":8000,"tiktok":2000}')`, [AG]);
  const deal = async (brand, value, extra = '') => (await P().query(
    `INSERT INTO athlete_self_deals (athlete_id, agent_id, brand_name, value, crm_stage, crm_stage_at${extra ? ', ' + extra.split('=')[0] : ''})
     VALUES ('df-a1',$1,$2,$3,'contract_signed',NOW()${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`, [AG, brand, value])).rows[0].id;

  OUT.push('-- a signed deal with nothing filled in --');
  const a = await deal('Clarity Coffee', 1000);
  let f = await DF.build(P(), AG, a);
  ok('the file builds', f && f.brand === 'Clarity Coffee' && f.value === 1000);
  ok('the fields come in NIL Go\'s order', f.fields.map((x) => x.key).slice(0, 7).join(',') === 'athlete,sponsor,sponsorSells,sponsorSite,contact,facilitator,obligations', f.fields.map((x) => x.key));
  ok('obligations, period, schedule, purpose and the signed contract are missing', ['obligations', 'period', 'schedule', 'purpose', 'contract'].every((k) => !fld(f, k).ok), f.missing);
  ok('it is not ready', !f.ready && /to add/.test(f.summary), f.summary);
  ok('$1,000 is reported', chk(f, 'report').level === 'ok' && /reported/.test(chk(f, 'report').text));
  ok('the 5-business-day deadline is shown', /Due .*: 5 business days from signing/.test(chk(f, 'deadline').text || ''), chk(f, 'deadline'));
  ok('the association question is asked', chk(f, 'associated').level === 'warn');
  ok('the facilitator defaults to none when the sponsor pays', /Sponsor pays directly/.test(fld(f, 'facilitator').value));
  ok('another agent cannot open it', (await DF.build(P(), OTHER, a)) === null);

  OUT.push('', '-- filled in --');
  let r = await DF.save(P(), AG, a, { sponsorType: 'business', sponsorSells: 'coffee and pastries', associated: 'no', startDate: '2026-12-16', endDate: '2027-02-28',
    paymentSchedule: '$500 on signing, $500 after the second post', contractSigned: true, feePct: 10,
    deliverables: [{ type: 'Instagram post', count: 2, platform: 'Instagram', detail: 'tag @claritycoffee' }, { type: 'Appearance', count: 1, due: '2027-01-15', detail: 'store opening', proofUrl: 'javascript:alert(1)' }] });
  f = r.file;
  ok('it saves', r.ok);
  ok('every required field is on file', !f.missing.length, f.missing);
  ok('it is ready to file', f.ready && f.summary === 'Ready to file', f.summary);
  ok('the purpose is written from the facts on file', /^Clarity Coffee sells coffee and pastries to the public\. Kalvin Dinkins will promote Clarity Coffee/.test(fld(f, 'purpose').value), fld(f, 'purpose').value);
  ok('  naming each obligation', /2 Instagram posts on Instagram/.test(fld(f, 'purpose').value) && /1 Appearance by Jan 15, 2027/.test(fld(f, 'purpose').value));
  ok('a fee over 5% is a warning, never a block', chk(f, 'fee').level === 'warn' && /5%/.test(chk(f, 'fee').text), chk(f, 'fee'));
  ok('a link that is not http is dropped', f.edit.deliverables[1].proofUrl === null);
  ok('copy all carries every field', /Sponsor \(who the money comes from and who benefits\): Clarity Coffee/.test(f.copyAll) && /Time period: Dec 16, 2026 to Feb 28, 2027/.test(f.copyAll), f.copyAll);
  r = await DF.save(P(), AG, a, { purpose: 'Our own words about the deal.' });
  ok('the agent\'s own purpose replaces the draft', fld(r.file, 'purpose').value === 'Our own words about the deal.');

  OUT.push('', '-- the checks --');
  r = await DF.save(P(), AG, a, { sponsorType: 'collective' });
  ok('a collective as Sponsor is flagged', chk(r.file, 'purpose').level === 'flag' && /cannot be the Sponsor/.test(chk(r.file, 'purpose').text));
  ok('  and the Facilitator becomes required', !fld(r.file, 'facilitator').ok || fld(r.file, 'facilitator').value === null, fld(r.file, 'facilitator'));
  ok('  and it is not ready', !r.file.ready);
  r = await DF.save(P(), AG, a, { sponsorType: 'business', facilitator: '' });
  r = await DF.save(P(), AG, a, { deliverables: [{ type: 'Instagram post', count: 1 }] });
  ok('an obligation without where or when is called out', chk(r.file, 'specific').level === 'warn', chk(r.file, 'specific'));
  r = await DF.save(P(), AG, a, { deliverables: [{ type: 'Instagram post', count: 1, platform: 'Instagram', due: '2026-12-01' }] });
  ok('an obligation past due and not done is flagged', chk(r.file, 'performed').level === 'flag');
  r = await DF.save(P(), AG, a, { deliverables: [{ type: 'Instagram post', count: 1, platform: 'Instagram', due: '2026-12-01', doneAt: '2026-12-01' }] });
  ok('done without a link asks for the proof', chk(r.file, 'performed').level === 'warn');
  r = await DF.save(P(), AG, a, { deliverables: [{ type: 'Instagram post', count: 1, platform: 'Instagram', due: '2026-12-01', doneAt: '2026-12-01', proofUrl: 'https://instagram.com/p/abc' }] });
  ok('done with a link is proof on file', chk(r.file, 'performed').level === 'ok');

  OUT.push('', '-- deals tied to a booster --');
  for (const v of [500, 700, 900, 1200, 1500]) await P().query(`INSERT INTO deal_outcomes (agent_id, athlete_id, brand, follower_band, deal_value, closed_at) VALUES ($1,'df-x','Comp',$2,$3,NOW())`, [OTHER, '5k-25k', v]);
  const b = await deal('Booster Motors', 2000);
  r = await DF.save(P(), AG, b, { sponsorType: 'booster_business', sponsorSells: 'new and used cars', deliverables: [{ type: 'Appearance', count: 1, platform: 'the dealership' }] });
  ok('a booster business is treated as tied to the school', r.file.associated === 'yes');
  ok('under $2,500 and under $15,000 for the year: not reviewed for range yet', /not reviewed for range/.test(chk(r.file, 'associated').text), chk(r.file, 'associated'));
  ok('$2,000 above what athletes this size got is flagged', chk(r.file, 'range').level === 'flag' && /5 deals/.test(chk(r.file, 'range').text), chk(r.file, 'range'));
  r = await DF.save(P(), AG, b, { value: 1000 });
  ok('$1,000 within the range is fine', chk(r.file, 'range').level === 'ok', chk(r.file, 'range'));
  await P().query(`UPDATE athlete_self_deals SET nil_go_associated = 'yes', nil_go_signed_at = NOW() WHERE agent_id = $1 AND brand_name = 'Booster Motors'`, [AG]);
  const big = await deal('Booster Bank', 14500);
  await P().query(`UPDATE athlete_self_deals SET nil_go_associated = 'yes', nil_go_signed_at = NOW() WHERE id = $1`, [big]);
  r = await DF.save(P(), AG, b, {});
  ok('past $15,000 of associated deals this year, it is reviewed', /checks the pay/.test(chk(r.file, 'associated').text) && r.file.associatedYear.total === 15500, r.file.associatedYear);

  OUT.push('', '-- small deals that add up --');
  const s1 = await deal('Tiny Tees', 350); await deal('Tiny Tees', 300);
  f = await DF.build(P(), AG, s1);
  ok('two deals with one business that pass $600 together are reported', chk(f, 'report').level === 'warn' && /add up to \$650/.test(chk(f, 'report').text), chk(f, 'report'));

  ok('a place reads "at", a network reads "on"', DF.describe({ type: 'Appearance', count: 1, platform: 'the dealership' }) === '1 Appearance at the dealership' && DF.describe({ type: 'TikTok video', count: 2, platform: 'TikTok' }) === '2 TikTok videos on TikTok');

  OUT.push('', '-- bad input --');
  r = await DF.save(P(), AG, a, { startDate: '2027-03-01', endDate: '2027-01-01' });
  ok('an end date before the start is refused', !r.ok && r.status === 400);
  r = await DF.save(P(), AG, a, { sponsorType: 'pirate' });
  ok('an unknown sponsor type is refused', !r.ok);
  r = await DF.save(P(), OTHER, a, { sponsorSells: 'x' });
  ok('another agent cannot save it', !r.ok && r.status === 404);

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch(async (e) => { console.error('THREW', e); process.exit(1); });
