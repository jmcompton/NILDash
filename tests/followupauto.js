process.env.HOLIDAY_BREAK = 'off';   // dates here are not the Dec 2026 break (tests/holidaybreak.js covers it)
// Follow-ups on an automatic account (Dec 14 2026).
//   written in the approved wording only: day 4 points back at the first email,
//     day 11 is the last note with an easy no; no stats, no writer
//   an automatic account's follow-up is founder-approved by the switch, so it
//     is a draft the morning send can take, and pullBack leaves it alone;
//     everyone else's still waits in founder_review
//   ready 12 hours before its day, so the morning of day 4 has it
//   older follow-ups for an automatic account are rewritten to the approved
//     wording and handed to the morning send
//   the morning send: pitches first, follow-ups after, in one spread; a thread
//     that stopped (a reply) is stopped with its reason, never approved
//   the note lists the follow-ups on their own
//   sent as a reply: In-Reply-To and References from the earlier emails, the
//     Gmail thread, and the first email quoted underneath
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-never-used';
process.env.FOUNDER_REVIEW = process.env.FOUNDER_REVIEW || 'on';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const store = require(REPO + 'server/store.js');
const FUP = require(REPO + 'server/services/followUps.js');
const AS = require(REPO + 'server/services/autoSend.js');
const FR = require(REPO + 'server/services/founderReview.js');
const CR = require(REPO + 'server/jobs/closerRelease.js');
const GM = require(REPO + 'server/services/providers/gmail.js');
const SR = require(REPO + 'server/services/sendRules.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g).slice(0, 900) : '')); } };
const AUTO = 'fa-auto', MAN = 'fa-man', ATH = 'fa-ath', ATH2 = 'fa-ath2';
const DAY = 86400000;
const FIRST = '<p>Hi Pat,</p><p>Evan Nanez is a receiver at Cleveland High and grew up nearby. Would you be open to a quick call about a partnership?</p><p>Zane</p>';

(async () => {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  const P = store.pool;
  await require(REPO + 'server/services/dealLog.js').ensureTable(P);
  await SR.ensureTable(P);
  await AS.ensureTables(P);
  await FR.ensureColumns(P);
  const clean = async () => {
    for (const ag of [AUTO, MAN]) {
      await P.query(`DELETE FROM outreach_logs WHERE agent_id = $1`, [ag]).catch(() => {});
      await P.query(`DELETE FROM outreach_queue WHERE agent_id = $1`, [ag]).catch(() => {});
      await P.query(`DELETE FROM auto_send_runs WHERE agent_id = $1`, [ag]).catch(() => {});
      await P.query(`DELETE FROM athletes WHERE agent_id = $1`, [ag]).catch(() => {});
      await P.query(`DELETE FROM users WHERE id = $1`, [ag]).catch(() => {});
    }
    await P.query(`DELETE FROM brand_engagement WHERE athlete_id = ANY($1)`, [[ATH, ATH2]]).catch(() => {});
    await P.query(`DELETE FROM email_sends WHERE email LIKE '%@fa.example'`).catch(() => {});
  };
  await clean();
  await P.query(`INSERT INTO users (id, name, email, role, password, auto_send_pilot) VALUES ($1, 'Zane Hampton', 'zane@fa.example', 'agent', 'x', TRUE), ($2, 'Mo Manual', 'mo@fa.example', 'agent', 'x', FALSE)`, [AUTO, MAN]);
  await P.query(`INSERT INTO athletes (id, agent_id, data) VALUES ($1, $2, '{"name":"Evan Nanez","school":"Cleveland High","sport":"Football","stats":"20 receiving touchdowns","over18":"true"}'::jsonb),
                 ($3, $4, '{"name":"Evan Nanez","school":"Cleveland High","sport":"Football","over18":"true"}'::jsonb)`, [ATH, AUTO, ATH2, MAN]);
  const first = async (ag, ath, key, brand, email, sentDaysAgo, extra = {}) => {
    const id = 'fa-' + key;
    await P.query(
      `INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, brand_key, subject, body_html, status, touch_no, sent_to_email, sent_at, approved_at, created_at, category_key, message_id, email_message_id)
       VALUES ($1,$2,$3,$4,$5,'Evan Nanez x ' || $4, $6, 'sent', 1, $7, $8, $8, $8, 'restaurant', $9, $10)`,
      [id, ag, ath, brand, 'place:' + key, FIRST, email, new Date(Date.now() - sentDaysAgo * DAY), '<' + id + '.x@mynildash.com>', extra.gmailId || null]);
    await P.query(
      `INSERT INTO outreach_queue (agent_id, athlete_id, slot, brand_key, brand_name, state, channel, sent_via, sent_at, contact_name, lane, outreach_log_id, business_category, market_key)
       VALUES ($1,$2,1,$3,$4,'sent','email','email',$5,'Pat Owner','local',$6,'restaurant','fa-town, nm')`,
      [ag, ath, 'place:' + key, brand, new Date(Date.now() - sentDaysAgo * DAY), id]);
    await P.query(`INSERT INTO brand_engagement (agent_id, athlete_id, brand_key, brand_name, lane, state, contacted_at) VALUES ($1,$2,$3,$4,'local','contacted',NOW()) ON CONFLICT DO NOTHING`,
      [ag, ath, 'place:' + key, brand]);
    return id;
  };
  const gate = { verify: async () => ({ status: 'valid' }) };

  // ── 1. THE APPROVED WORDING ────────────────────────────────────────────────
  OUT.push('-- the approved wording --');
  const m = { athlete: { name: 'Evan Nanez', first: 'Evan' }, brand: 'Lalo Tactical', contactFirst: 'Shannon', agentFirst: 'Zane' };
  const n2 = FUP.nudge(m, 2, [FIRST]);
  ok('day 4: version A, word for word', n2 && n2.text === 'Hi Shannon,\n\nSending my note about Evan Nanez back to the top of your inbox. Would you be open to a quick call about Evan working with Lalo Tactical?\n\nZane', n2 && n2.text);
  const n3 = FUP.nudge(m, 3, [FIRST]);
  ok('day 11: the last note, word for word', n3 && n3.text === "Hi Shannon,\n\nLast note from me on Evan. If Lalo Tactical isn't looking at athlete partnerships right now, no problem, just let me know and I'll stop. If you are, I'd love to talk.\n\nZane", n3 && n3.text);
  ok('no stats in either', n2 && n3 && !/touchdown|\d/.test(n2.text + n3.text));
  ok('asking again is not refused as a repeat of the first email', n2 && !FUP.checkFollowUp({ subject: 'Re: x', body: n2.html, earlier: [FIRST], touch: 2 }).length,
    FUP.checkFollowUp({ subject: 'Re: x', body: n2 && n2.html, earlier: [FIRST], touch: 2 }));

  // ── 2. WRITTEN FOR THE MORNING SEND ───────────────────────────────────────
  OUT.push('-- written for the morning send --');
  const a1 = await first(AUTO, ATH, 'a1', 'FA Grill', 'pat@fa.example', 5, { gmailId: '18c0ffee' });
  const aEarly = await first(AUTO, ATH, 'aearly', 'FA Early', 'early@fa.example', 3.6);
  const m1 = await first(MAN, ATH2, 'm1', 'FA Manual', 'man@fa.example', 5);
  const mEarly = await first(MAN, ATH2, 'mearly', 'FA Manual Early', 'manearly@fa.example', 3.6);
  const run = await FUP.run(P, { gateDeps: gate });
  const row = async (id) => (await P.query(`SELECT * FROM outreach_logs WHERE id = $1`, [id])).rows[0];
  const t2 = await row(a1 + '-t2');
  ok('an automatic account: a draft, founder-approved by the switch', t2 && t2.status === 'draft' && !!t2.founder_ok_at, t2 && [t2.status, t2.founder_ok_at]);
  ok('  in the approved wording', t2 && /Sending my note about Evan Nanez back to the top of your inbox/.test(FUP.textOf(t2.body_html)), t2 && FUP.textOf(t2.body_html));
  const mt2 = await row(m1 + '-t2');
  ok('everyone else: still waits for the founder', mt2 && mt2.status === 'founder_review' && !mt2.founder_ok_at, mt2 && mt2.status);
  ok('ready 12 hours before day 4 on an automatic account', !!(await row(aEarly + '-t2')), run.written);
  ok('  not on a manual one', !(await row(mEarly + '-t2')));
  ok('pullBack leaves the automatic one alone', (await FR.pullBack(P)) >= 0 && (await row(a1 + '-t2')).status === 'draft');

  // ── 3. OLDER ONES ARE ADOPTED ─────────────────────────────────────────────
  OUT.push('-- older follow-ups for an automatic account --');
  await P.query(`UPDATE outreach_logs SET status = 'founder_review', founder_ok_at = NULL, body_html = '<p>Hi Pat,</p><p>I wanted to bring my note about Evan Nanez back to the top of your inbox. I think Evan would be a great fit for FA Grill.</p><p>Zane</p>' WHERE id = $1`, [a1 + '-t2']);
  const ad = await FUP.adoptForAuto(P, { agentId: AUTO });
  const t2b = await row(a1 + '-t2');
  ok('rewritten to the approved wording and handed to the morning send', ad.rewritten >= 1 && t2b.status === 'draft' && !!t2b.founder_ok_at && /Would you be open to a quick call about Evan working with FA Grill\?/.test(FUP.textOf(t2b.body_html)), [ad, t2b.status]);
  ok('  and left alone the second time', (await FUP.adoptForAuto(P, { agentId: AUTO })).rewritten === 0);
  ok('a manual account is not touched', (await row(m1 + '-t2')).status === 'founder_review');

  // ── 4. THE MORNING SEND ───────────────────────────────────────────────────
  OUT.push('-- the morning send --');
  const due = await AS.dueFollowUps(P, AUTO, Date.now());
  ok('due: the automatic account\'s follow-ups', due.some((r) => r.id === a1 + '-t2') && due.every((r) => r.agent_id === AUTO), due.map((r) => r.id));
  let asked = null;
  const Fp = await AS.followUpPass(P, AUTO, null, Date.now(), {
    followUpStop: async (r) => (r.id === aEarly + '-t2' ? 'they replied on this thread' : null),
    approveBatch: async (ag, ids) => { asked = ids; return { approved: ids.length, when: ids.map((id) => ({ id })) }; },
    dueFollowUps: async () => due,
  });
  ok('a thread that stopped is not approved, and says why', Fp.stops.some((s) => s.id === aEarly + '-t2' && /replied/.test(s.why)) && !(asked || []).includes(aEarly + '-t2'), Fp);
  ok('the rest are approved as follow-ups', (asked || []).includes(a1 + '-t2') && Fp.list.every((x) => x.kind === 'follow-up'), [asked, Fp.list]);
  // runAgent: pitches first, follow-ups after, one spread.
  const date = new Date().toISOString().slice(0, 10);
  let order = null;
  const res = await AS.runAgent(P, { id: AUTO, email: 'zane@fa.example' }, { date, deps: {
    mailbox: async () => ({ connected: true }), senderAddress: async () => ({ ok: true }),
    buildBatch: async () => ({ batch: [{ id: 'p1', athleteId: ATH, athleteName: 'Evan Nanez', brand: 'Pitch One', touch: 1 }, { id: 'stray-fu', athleteId: ATH, athleteName: 'Evan Nanez', brand: 'Stray', touch: 2 }] }),
    freshIds: async (ids) => new Set(ids.map(String)),
    stillTrue: async (ids) => ({ ok: new Set(ids), reasons: new Map() }),
    reviewFirst: async () => new Set(),
    approveBatch: async (ag, ids) => ({ approved: ids.length, when: ids.map((id) => ({ id })) }),
    dueFollowUps: async () => [{ id: 'fu1', athlete_name: 'Evan Nanez', brand_name: 'FA Grill', touch_no: 2 }],
    followUpStop: async () => null,
    stagger: async (o) => { order = o; },
    skipLeftovers: async () => [],
  } });
  ok('follow-ups first, then the pitches, in one spread (Dec 21)', JSON.stringify(order) === JSON.stringify(['fu1', 'p1']) && res.approved === 2 && res.followUps === 1, [order, res]);
  {
    const AS2 = require('../server/services/autoSend');
    const P0 = await AS2.pitchPass(null, { id: 'x' }, null, {
      buildBatch: async () => ({ batch: [{ id: 'p1', athleteId: 'a1' }, { id: 'p2', athleteId: 'a1' }] }),
      freshIds: async (ids) => new Set(ids), stillTrue: async (ids) => ({ ok: new Set(ids), reasons: new Map() }),
      reviewFirst: async () => new Set(), approveBatch: async (_a, ids) => ({ approved: ids.length, when: ids.map((id) => ({ id })) }),
      pitchRoom: 1,
    }, { afterFollowUps: true });
    ok('a new pitch only gets the room the follow-ups left; the rest wait as drafts', P0.approved === 1 && P0.held === 1 && !(P0.skipped || []).length, P0);
  }
  ok('a follow-up the batch carried is not sent as a pitch', !(order || []).includes('stray-fu'));
  const runRow = (await P.query(`SELECT detail FROM auto_send_runs WHERE agent_id = $1 AND run_date = $2`, [AUTO, date])).rows[0];
  ok('the run records the follow-ups with the pitches', runRow && runRow.detail.items.some((x) => x.id === 'fu1' && x.kind === 'follow-up'), runRow && runRow.detail);

  // ── 4b. THE DAY'S LIMIT (Dec 15 2026) ─────────────────────────────────────
  OUT.push('-- the day\'s limit --');
  let asked2 = null;
  const F2 = await AS.followUpPass(P, AUTO, null, Date.now(), {
    room: 1, followUpStop: async () => null, dueFollowUps: async () => [{ id: 'x1', athlete_name: 'E', brand_name: 'A', touch_no: 2 }, { id: 'x2', athlete_name: 'E', brand_name: 'B', touch_no: 2 }],
    approveBatch: async (ag, ids) => { asked2 = ids; return { approved: ids.length, when: ids.map((id) => ({ id })) }; },
  });
  ok('follow-ups take only the room the limit leaves after the pitches', JSON.stringify(asked2) === '["x1"]' && F2.approved === 1, [asked2, F2]);
  const F3 = await AS.followUpPass(P, AUTO, null, Date.now(), { room: 0, followUpStop: async () => null,
    dueFollowUps: async () => [{ id: 'x1', touch_no: 2 }], approveBatch: async () => { throw new Error('must not approve'); } });
  ok('  none when there is no room', F3.approved === 0, F3);
  await P.query(`INSERT INTO outreach_logs (id, agent_id, athlete_id, brand_name, subject, body_html, status, approved_at, scheduled_send_at, send_spread, touch_no)
                 VALUES ('fa-over', $1, $2, 'Over Co', 'Re: x', '<p>x</p>', 'approved', NOW(), NOW(), TRUE, 2)`, [AUTO, ATH]);
  await require(REPO + 'server/services/closer.js').backToDraft(P, { id: 'fa-over' }, 'daily limit reached');
  const ov = (await P.query(`SELECT status, approved_at, scheduled_send_at, send_spread, send_hold_reason FROM outreach_logs WHERE id = 'fa-over'`)).rows[0];
  ok('an email over the day\'s limit on an automatic account goes back to draft for the next morning', ov.status === 'draft' && !ov.approved_at && !ov.scheduled_send_at && ov.send_spread === false && /next morning/.test(ov.send_hold_reason), ov);
  const csrc = require('fs').readFileSync(REPO + 'server/services/closer.js', 'utf8');
  ok('  wired where the release meets the limit', /if \(await _isAuto\(pool, log\.agent_id, autoCache\)\) \{\s*await backToDraft/.test(csrc));

  // ── 5. THE NOTE ───────────────────────────────────────────────────────────
  OUT.push('-- the note --');
  const note = AS.noteFor({ name: 'Zane Hampton' }, [{ athleteName: 'Evan Nanez', brand: 'Pitch One' }, { athleteName: 'Evan Nanez', brand: 'FA Grill', kind: 'follow-up' }], 0, 0, {});
  ok('the subject counts both', /1 pitch and 1 follow-up/.test(note.subject), note.subject);
  ok('the follow-ups are listed on their own', /also sent 1 follow-up to businesses that have not answered yet/.test(note.text) && /FA Grill \(Evan Nanez\)/.test(note.text), note.text);
  const note2 = AS.noteFor({ name: 'Zane Hampton' }, [{ athleteName: 'Evan Nanez', brand: 'FA Grill', kind: 'follow-up' }], 0, 0, {});
  ok('only follow-ups: said so', /sent 1 follow-up for your athletes/.test(note2.subject) && /Replies come straight to your inbox/.test(note2.text), note2.subject);

  // ── 6. SENT AS A REPLY ────────────────────────────────────────────────────
  OUT.push('-- sent as a reply in the thread --');
  const th = await CR.threadFor(P, { parent_id: a1, touch_no: 2 }, { senderName: 'Zane Hampton', email_address: 'zane@fa.example' });
  ok('In-Reply-To and References are the first email\'s Message-ID', th && th.inReplyTo === '<' + a1 + '.x@mynildash.com>' && th.references === '<' + a1 + '.x@mynildash.com>', th);
  ok('the Gmail thread is the first email\'s', th && th.gmailThreadId === '18c0ffee');
  ok('the first email is quoted underneath', th && /wrote:/.test(th.quoteHtml) && /blockquote/.test(th.quoteHtml) && /Evan Nanez is a receiver at Cleveland High/.test(th.quoteHtml) && /Zane Hampton/.test(th.quoteHtml), th && th.quoteHtml);
  const mime = GM.buildMimeMessage({ to: ['pat@fa.example'], subject: 'Re: x', bodyHtml: '<p>hi</p>', messageId: '<b@x>', inReplyTo: th.inReplyTo, references: th.references });
  ok('the Gmail message carries the thread headers', /\nIn-Reply-To: <fa-a1\.x@mynildash\.com>/.test(mime) && /\nReferences: <fa-a1\.x@mynildash\.com>/.test(mime), mime.slice(0, 400));
  ok('a pitch carries none', !/In-Reply-To/.test(GM.buildMimeMessage({ to: ['a@b.c'], subject: 'x', bodyHtml: '<p>x</p>' })));

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => /^PASS/.test(l)).length}/${OUT.filter((l) => /^(PASS|FAIL)/.test(l)).length} checks, failures: ${F}`);
  process.exit(F ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
