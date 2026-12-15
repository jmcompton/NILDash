'use strict';
// Runs against the local test Postgres. No network: the provider is a recorder.
//   node tests/teamsender.js
//
// EACH TEAMMATE SENDS AS THEMSELVES (services/teamSender, Dec 15 2026). MET
// Agency's pitches all went out from Autumn's mailbox signed "AJS", whoever on
// the team worked the athlete. Now a teammate connects their own email, an
// athlete names the teammate who works them, and that athlete's emails are
// signed by and sent from that teammate, each mailbox under its own day's limit.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
process.env.BUSINESS_MAILING_ADDRESS = process.env.BUSINESS_MAILING_ADDRESS || '1 Main St, Auburn, AL 36830';
process.env.AGENT_SETUP_ON = '1';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const fs = require('fs');
const store = require(REPO + 'server/store.js');
const TS = require(REPO + 'server/services/teamSender.js');
const ES = require(REPO + 'server/services/emailStore.js');
const SIG = require(REPO + 'server/services/signature.js');
const Job = require(REPO + 'server/jobs/closerRelease.js');
const G = require(REPO + 'server/services/sendGuard.js');
const Home = require(REPO + 'server/services/homeQueue.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const read = (p) => fs.readFileSync(REPO + p, 'utf8');
const P = () => store.pool;

const OWNER = 'ts-owner', JAMES = 'ts-james', MAD = 'ts-madison', OTHER = 'ts-other-owner';
const ATH1 = 'ts-ath-1', ATH2 = 'ts-ath-2', ATH3 = 'ts-ath-3';

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  await TS.ensureColumns(P());
  await G.ensureTable(P());
  await P().query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS team_owner_id TEXT`).catch(() => {});
  await P().query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS team_removed_at TIMESTAMPTZ`).catch(() => {});
  const ids = [OWNER, JAMES, MAD, OTHER];
  const clean = async () => {
    for (const t of ['outreach_logs', 'outreach_queue', 'compliance_holds', 'email_sends']) await P().query(`DELETE FROM ${t} WHERE agent_id = ANY($1)`, [ids]).catch(() => {});
    await P().query(`DELETE FROM agent_send_budget WHERE agent_id = ANY($1)`, [ids]).catch(() => {});
    await P().query(`DELETE FROM brand_evidence_cache WHERE brand_key LIKE 'ts:%'`).catch(() => {});
    await P().query(`DELETE FROM email_accounts WHERE user_id = ANY($1)`, [ids]).catch(() => {});
    await P().query(`DELETE FROM athletes WHERE agent_id = ANY($1)`, [ids]).catch(() => {});
    await P().query(`DELETE FROM users WHERE id = ANY($1)`, [ids]).catch(() => {});
    Job._nextAt.clear();
  };
  await clean();
  await P().query(`INSERT INTO users (id,name,email,password,role,report_tz,sign_first_name,signature_text,daily_email_cap) VALUES
    ($1,'Autumn Seldon','ts-autumn@met.example','x','agent','America/Chicago','AJS','Autumn Seldon\nMET Agency Sports\n555-111-2222',2),
    ($2,'Other Owner','ts-other@x.example','x','agent','America/Chicago',NULL,NULL,NULL)`, [OWNER, OTHER]);
  await P().query(`INSERT INTO users (id,name,email,password,role,team_owner_id,signature_text) VALUES
    ($1,'James Bondi','ts-james@met.example','x','team_member',$3,'James Bondi\nMET Agency Sports\n555-333-4444'),
    ($2,'Madison Reed','ts-madison@met.example','x','team_member',$3,NULL)`, [JAMES, MAD, OWNER]);
  await P().query(`UPDATE users SET business_street='1 Test St', business_city='Testville', business_state='AL', business_zip='35201' WHERE id = $1`, [OWNER]);
  await P().query(`INSERT INTO athletes (id,agent_id,data) VALUES
    ($1,$4,'{"name":"Amari Allen","school":"Alabama","sport":"Football","dob":"2003-01-01"}'),
    ($2,$4,'{"name":"Beau Banks","school":"Alabama","sport":"Football","dob":"2003-01-01"}'),
    ($3,$4,'{"name":"Cal Cruz","school":"Alabama","sport":"Football","dob":"2003-01-01"}')`, [ATH1, ATH2, ATH3, OWNER]);
  const users = async () => Object.fromEntries((await P().query(`SELECT * FROM users WHERE id = ANY($1)`, [ids])).rows.map((u) => [u.id, u]));
  let U = await users();

  // ── 1. RE-SIGNING ─────────────────────────────────────────────────────────
  OUT.push('-- re-signing a draft written for someone else --');
  const txt = 'Hi Bob,\n\nA short note.\n\nBest,\nAJS';
  const jt = TS.resignText(txt, U[OWNER], U[JAMES]);
  ok('text: the owner\'s sign-off comes off and James signs', !/AJS/.test(jt) && /James Bondi\nMET Agency Sports\n555-333-4444$/.test(jt), jt);
  ok('  the body is untouched', jt.startsWith('Hi Bob,\n\nA short note.\n\nBest,'), jt);
  const signed = SIG.appendText('Hi Bob,\n\nNote.\n\nBest,\nAJS', SIG.signatureOf(U[OWNER]));
  const mt = TS.resignText(signed, U[OWNER], U[MAD]);
  ok('text: the owner\'s whole signature block comes off for Madison', !/Autumn|555-111/.test(mt) && /Best,\nMadison$/.test(mt), mt);
  const html = '<p>Hi Juan,</p><p>A short note.</p><p>AJS</p>';
  ok('html: a sign-off paragraph becomes Madison\'s', TS.resignHtml(html, U[OWNER], U[MAD]) === '<p>Hi Juan,</p><p>A short note.</p><p>Madison</p>');
  const sh = SIG.appendHtml('<div>Hi</div><div><br></div><div>Best,<br>AJS</div>', SIG.signatureOf(U[OWNER]));
  const jh = TS.resignHtml(sh, U[OWNER], U[JAMES]);
  ok('html: the signature block comes off and James\'s goes on', !/Autumn|555-111|AJS/.test(jh) && /James Bondi<br>MET Agency Sports<br>555-333-4444$/.test(jh), jh);
  const foreign = '<p>Hi</p><p>Thanks,<br>Zane</p>';
  ok('NOT SIGNED TWICE: no sign-off of the owner found, the email is left as it is', TS.resignHtml(foreign, U[OWNER], U[JAMES]) === foreign);
  ok('  and the same person is a no-op', TS.resignHtml(html, U[OWNER], U[OWNER]) === html);

  // ── 2. WHOSE MAILBOX ──────────────────────────────────────────────────────
  OUT.push('', '-- whose mailbox --');
  await ES.saveEmailAccount('ts-acct-owner', OWNER, 'imap', 'autumn@met.example', 'Autumn', 'pw', '{}', null, ['smtp.send'], true);
  await ES.saveEmailAccount('ts-acct-james', OWNER, 'imap', 'james@met.example', 'James', 'pw', '{}', null, ['smtp.send'], true, { memberId: JAMES });
  let accts = await ES.getEmailAccountsByUser(OWNER);
  ok('a teammate connecting does NOT retire the owner\'s mailbox', accts.filter((a) => a.status !== 'disconnected').length === 2, accts.map((a) => [a.email_address, a.status]));
  ok('the owner\'s pick is still the owner\'s', ES.pickSendingAccount(accts).email_address === 'autumn@met.example');
  ok('  and James\'s pick is James\'s', ES.pickSendingAccount(accts, JAMES).email_address === 'james@met.example');
  await ES.saveEmailAccount('ts-acct-james2', OWNER, 'imap', 'james2@met.example', 'James', 'pw', '{}', null, ['smtp.send'], true, { memberId: JAMES });
  accts = await ES.getEmailAccountsByUser(OWNER);
  ok('James reconnecting retires only his own older mailbox', accts.find((a) => a.email_address === 'james@met.example').status === 'disconnected'
    && accts.find((a) => a.email_address === 'autumn@met.example').status === 'active', accts.map((a) => [a.email_address, a.status]));

  // ── 3. WHO WORKS THE ATHLETE ──────────────────────────────────────────────
  OUT.push('', '-- who works the athlete --');
  let s1 = await TS.sender(P(), OWNER, ATH1, null);
  ok('no one named: the owner sends and signs', s1.memberId === null && s1.user.id === OWNER && s1.account.email_address === 'autumn@met.example', s1.memberId);
  await P().query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no)
    VALUES ('ts-d1',$1,$2,'Shop One','shop one','A note','<p>Hi Dana,</p><p>A short note.</p><p>AJS</p>','draft','dana@shopone.example',1)`, [OWNER, ATH1]);
  const a1 = await TS.assign(P(), OWNER, ATH1, JAMES);
  ok('naming James on the athlete', a1.ok && a1.memberId === JAMES && a1.sendsAs === 'James' && !a1.fellBack, a1);
  ok('  re-signs the athlete\'s waiting draft', a1.resigned === 1, a1);
  const d1 = (await P().query(`SELECT body_html FROM outreach_logs WHERE id='ts-d1'`)).rows[0].body_html;
  ok('  which now ends with James, not AJS', !/AJS/.test(d1) && /James Bondi/.test(d1), d1);
  s1 = await TS.sender(P(), OWNER, ATH1, null);
  ok('James sends from his own mailbox', s1.memberId === JAMES && s1.account.email_address === 'james2@met.example');
  const a2 = await TS.assign(P(), OWNER, ATH2, MAD);
  ok('Madison has no email yet: the owner still sends, and it says why', a2.ok && a2.fellBack && /Madison has not connected/.test(a2.why), a2);
  const s2 = await TS.sender(P(), OWNER, ATH2, null);
  ok('  her athlete signs and sends as the owner until she connects', s2.memberId === null && s2.user.id === OWNER);
  ok('someone from ANOTHER team cannot be named', (await TS.assign(P(), OWNER, ATH3, OTHER)).ok === false);
  ok('another account cannot name on this roster', (await TS.assign(P(), OTHER, ATH3, null)).ok === false);
  await P().query(`UPDATE users SET team_removed_at = NOW() WHERE id = $1`, [MAD]);
  ok('a removed teammate is no longer the sender', (await TS.pointMember(P(), OWNER, ATH2)) === null);
  await P().query(`UPDATE users SET team_removed_at = NULL WHERE id = $1`, [MAD]);
  const ppl = await TS.people(P(), OWNER);
  ok('the team page lists each person with their mailbox and athletes', ppl.length === 3 && ppl[0].owner && ppl[0].mailbox === 'autumn@met.example'
    && ppl.find((p) => p.id === JAMES).mailbox === 'james2@met.example' && ppl.find((p) => p.id === JAMES).athletes === 1
    && ppl.find((p) => p.id === MAD).mailbox === null, ppl);

  // ── 4. THE SEND: FROM, SIGNED AND COUNTED BY WHO SENDS ─────────────────────
  OUT.push('', '-- the send --');
  let n = 0;
  const approved = async (athleteId, body) => {
    const id = 'ts-s' + (++n); const brand = 'Store ' + n;
    await P().query(`INSERT INTO outreach_logs (id,agent_id,athlete_id,brand_name,brand_key,subject,body_html,status,sent_to_email,touch_no,approved_at,scheduled_send_at)
      VALUES ($1,$2,$3,$4,$5,'A note',$6,'approved',$7,1,NOW(),NOW() - INTERVAL '1 minute')`,
      [id, OWNER, athleteId, brand, brand.toLowerCase(), body || '<p>Hi Dana,</p><p>A note.</p><p>AJS</p>', `owner${n}@ts${n}.example`]);
    await P().query(`INSERT INTO brand_evidence_cache (brand_key, lane, brand, evidence, outcome, refreshed_at) VALUES ($1,'places',$2,$3::jsonb,'OK',NOW()) ON CONFLICT (brand_key, lane) DO NOTHING`,
      ['ts:' + n, brand, JSON.stringify({ found: true, types: ['clothing_store'], primaryType: 'clothing_store', name: brand })]);
    return id;
  };
  // Owner cap 2 (users.daily_email_cap); James has none of his own, so his is 2 as well.
  const capJ = await G.capFor(P(), JAMES);
  ok('a teammate with no limit of their own takes the owner\'s', capJ.cap === 2, capJ);
  const o1 = await approved(ATH3), o2 = await approved(ATH3), o3 = await approved(ATH3);
  const j1 = await approved(ATH1), j2 = await approved(ATH1);
  const sent = [];
  const rec = async (log) => { sent.push(log.id); return { providerMessageId: 'm' + sent.length }; };
  for (let i = 0; i < 8; i++) await Job.runOnce({ send: rec, paced: false, rnd: () => 0.5, sleep: async () => {} });
  ok('the owner\'s mailbox stops at its own limit (2 of 3)', [o1, o2, o3].filter((x) => sent.includes(x)).length === 2, sent);
  ok('  WITHOUT stopping James\'s: both of his go out', sent.includes(j1) && sent.includes(j2), sent);
  const rows = (await P().query(`SELECT id, sender_member_id FROM outreach_logs WHERE id = ANY($1)`, [[j1, o1]])).rows;
  ok('a sent email records which teammate\'s mailbox it left from', rows.find((r) => r.id === j1).sender_member_id === JAMES && rows.find((r) => r.id === o1).sender_member_id === null, rows);
  const bud = (await P().query(`SELECT agent_id, sent FROM agent_send_budget WHERE agent_id = ANY($1)`, [[OWNER, JAMES]])).rows;
  ok('  each mailbox has its own counter for the day', (bud.find((b) => b.agent_id === JAMES) || {}).sent === 2 && (bud.find((b) => b.agent_id === OWNER) || {}).sent === 2, bud);

  // The real send function signs the email by the sender (the provider is faked).
  const cache = new Map();
  const acct = await Job._senderFor(P(), OWNER, cache, ATH1);
  ok('the send loads James\'s mailbox and name for his athlete', acct && acct.email_address === 'james2@met.example' && acct.senderName === 'James Bondi' && acct.memberId === JAMES, acct && acct.email_address);
  const body = await Job._signedBy(P(), { agent_id: OWNER, body_html: '<p>Hi</p><p>Note.</p><p>AJS</p>' }, acct, cache);
  ok('  and an email still signed AJS goes out signed James', !/AJS/.test(body) && /James/.test(body), body);
  const oacct = await Job._senderFor(P(), OWNER, cache, ATH3);
  ok('the owner\'s athlete still sends from the owner\'s mailbox', oacct.email_address === 'autumn@met.example' && !oacct.memberId);

  // ── 5. THE TEAMMATE'S VIEW ────────────────────────────────────────────────
  OUT.push('', '-- the teammate\'s Today --');
  const h = await Home.buildHome(P(), OWNER, { memberId: JAMES });
  ok('James sees the athletes he works first', h.athletes[0] && h.athletes[0].id === ATH1 && h.athletes[0].mine === true, (h.athletes || []).map((a) => a.id));
  const hOwner = await Home.buildHome(P(), OWNER, {});
  ok('  the owner sees everyone, each with who works them', (hOwner.athletes.find((a) => a.id === ATH1) || {}).workedBy === JAMES);

  // ── 6. THE WIRING ─────────────────────────────────────────────────────────
  OUT.push('', '-- wiring --');
  const seats = read('server/services/teamSeats.js');
  ok('a teammate may connect their own email (no longer owner-only)', !/\['GET', '\/api\/email\/oauth\/'\]/.test(seats) && !/\['POST', '\/api\/email\/connect\/'\]/.test(seats));
  const er = read('server/routes/email.js');
  ok('  the connect remembers whose it is (Gmail, Outlook, other)', (er.match(/memberId: req\.session\.memberId \|\| undefined/g) || []).length === 2 && /\{ memberId: memberId \|\| null \}/.test(er)
    && /\{ memberId: st\.memberId \|\| null \}/.test(er) && /\{ memberId: req\.session\.memberId \|\| null \}/.test(er));
  ok('  a teammate removes only their own mailbox', /You can only disconnect your own email/.test(er));
  ok('  a teammate\'s grant never replaces the owner\'s calendar', /tokens\.refreshToken && !memberId/.test(er));
  const idx = read('server/index.js');
  ok('signature and sign-off name are each person\'s own', (idx.match(/req\.session\.memberId \|\| req\.session\.userId, text \|\| null, url \|\| null/g) || []).length === 1
    && /sign_first_name = \$2, updated_at = NOW\(\) WHERE id = \$1`, \[req\.session\.memberId \|\| req\.session\.userId, v\]/.test(idx));
  ok('every fill path signs as whoever sends', /teamSender'\)\.sender\(pool, ctx\.agentId, ctx\.athleteId/.test(read('server/jobs/outreachQueue.js')));
  ok('  and so do follow-ups', /require\('\.\/teamSender'\)\.sender\(pool, root\.agent_id, root\.athlete_id/.test(read('server/services/followUps.js')));
  ok('the logo stays the agency\'s, the signature the sender\'s', /sigUser: account\.senderUser/.test(read('server/jobs/closerRelease.js')));

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
