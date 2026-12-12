'use strict';
// ── READY FOR THE WEEK: WHAT WILL STOP A PITCH, FOUND BEFORE MONDAY ─────────
//
// Dec 12 2026. Every miss last week was knowable in advance: an athlete with
// no state (every pitch blocked by compliance), a college athlete marked under
// 18, a pro with no city, an agent with no business address (nothing sends),
// a cannabis brand or a finance contact sitting in the queue. The short-of-five
// email finds these the morning after. This finds them the day before.
//
// collect() reads every agent with athletes and every waiting card, and
// returns plain findings in two groups:
//   blockers  nothing goes out for this athlete or agent until it is fixed
//   pitches   a waiting card that should be skipped before anyone approves it
//
// It spends nothing: no AI, no search, no email lookups. Sunday at 3pm Central
// the admin gets one email with the list (or "all clear"), once per date,
// claimed in readiness_alerts so two instances send one email.

const C = require('./compliance');
const DM = require('./dealMix');
const CS = require('./canSpam');
const { RESTRICTED } = require('./brandLibraryBuilder');

const SEND_DOW = 'Sun';
const SEND_FROM_MIN = 15 * 60;   // 3pm Central
const SEND_UNTIL_MIN = 21 * 60;
const TZ = 'America/Chicago';

const TO = () => require('./managedClients').alertTo(process.env.ADMIN_ALERT_EMAIL || process.env.ADMIN_EMAIL || 'johnmarkcompton@gmail.com');
const FROM = () => process.env.ADMIN_ALERT_FROM || process.env.NIGHTLY_DIGEST_FROM || 'NILDash <noreply@mynildash.com>';

function truthy(v) { return v === true || v === 'true'; }
function falsy(v) { return v === false || v === 'false'; }
const COLLEGE = /\b(university|college|univ\.?|state u|institute|academy of)\b/i;
const HIGH_SCHOOL = /\bhigh\s*school\b|\bh\.?s\.?$|\bprep\b/i;
const MIDDLE_SCHOOL = /\bmiddle\s*school\b|\bjunior\s*high\b|\bm\.?s\.?$/i;

async function athleteFindings(pool, row) {
  const d = row.data || {};
  const name = String(d.name || row.name || 'Unnamed athlete').trim();
  const type = d.athleteType || row.athlete_type || 'college';
  const school = String(d.school || '').trim();
  const out = [];
  if (truthy(d.outreachHold)) return { name, held: true, findings: [] };
  let st = { stateCode: null, note: null };
  try { st = await C.stateCodeFor(pool, { ...d, athleteType: type }); } catch (e) { st = { stateCode: null, note: 'state could not be read: ' + e.message }; }
  if (!st.stateCode) out.push({ level: 'blocker', what: 'no state', fix: st.note || 'Add the state to the school or city on their profile.' });
  if (type === 'pro' && !String(d.city || '').trim()) {
    if (st.stateCode) out.push({ level: 'blocker', what: 'no city', fix: 'Enter the city they play in as "City, ST".' });
  }
  const over18 = truthy(d.over18) ? true : (falsy(d.over18) ? false : undefined);
  if (type !== 'pro' && COLLEGE.test(school) && over18 === false && !d.dob) {
    out.push({ level: 'warn', what: 'marked under 18 at a college', fix: 'Confirm their age. A known minor is blocked from many brands.' });
  }
  if (type !== 'pro' && !d.dob && over18 === undefined && !COLLEGE.test(school)) {
    out.push({ level: 'warn', what: 'age not set', fix: 'Set "18 or older" yes or no. Until then, age-limited brands are held.' });
  }
  if (MIDDLE_SCHOOL.test(school)) out.push({ level: 'warn', what: 'middle school athlete', fix: 'Only family-safe local businesses; confirm the agent wants them pitched.' });
  if (!school && type !== 'pro') out.push({ level: 'blocker', what: 'no school', fix: 'Add their school.' });
  return { name, held: false, findings: out, highSchool: HIGH_SCHOOL.test(school) };
}

function cardFindings(c) {
  const out = [];
  const text = [c.brand_name, c.category_key, c.business_category].filter(Boolean).join(' ');
  if (RESTRICTED.test(text)) out.push('restricted category (alcohol, cannabis, vape, betting or similar)');
  if (c.channel === 'email') {
    // The marketing-title rule is for BRANDS. At a local business the owner,
    // general manager or partner is the right person, whatever the title says.
    const brand = c.lane === 'national' || c.lane === 'social' || c.brand_size === 'national' || c.brand_size === 'regional';
    if (brand) {
      const t = DM.contactTitleOk(c.contact_title, { owner: c.brand_size === 'regional' });
      if (c.contact_name && !t.ok) out.push(t.why);
    }
    if (!c.contact_name) out.push('no named person');
    if (!c.email_verified && !/not confirmed/i.test(String(c.email_label || ''))) out.push('email not verified');
  }
  return out;
}

async function collect(pool) {
  const agents = (await pool.query(
    `SELECT u.id, u.name, u.business_street, u.business_city, u.business_state, u.business_zip,
            COUNT(a.id)::int AS athletes
       FROM users u JOIN athletes a ON a.agent_id = u.id
      WHERE COALESCE(u.archived, FALSE) = FALSE
      GROUP BY u.id ORDER BY u.name`)).rows;
  const queued = (await pool.query(
    `SELECT id, agent_id, athlete_id, brand_name, category_key, business_category, channel, lane,
            market_tier, brand_size, contact_name, contact_title, email_verified, email_label
       FROM outreach_queue WHERE state = 'queued'`)).rows;
  const byAthlete = new Map();
  for (const c of queued) { if (!byAthlete.has(c.athlete_id)) byAthlete.set(c.athlete_id, []); byAthlete.get(c.athlete_id).push(c); }

  const report = { agents: [], totals: { blockers: 0, warns: 0, badPitches: 0, athletes: 0, held: 0 } };
  for (const ag of agents) {
    const entry = { id: ag.id, name: ag.name || ag.id, agentBlockers: [], athletes: [] };
    const hasAddr = !!CS.formatAddress(ag);
    if (!hasAddr) entry.agentBlockers.push({ what: 'no business mailing address', fix: 'Nothing sends until the agent adds one in Settings, or sends it to us.' });
    const aths = (await pool.query(`SELECT id, data, athlete_type FROM athletes WHERE agent_id = $1 ORDER BY created_at`, [ag.id])).rows;
    for (const a of aths) {
      const f = await athleteFindings(pool, a);
      report.totals.athletes++;
      if (f.held) { report.totals.held++; continue; }
      const cards = byAthlete.get(a.id) || [];
      const bad = [];
      for (const c of cards) { const why = cardFindings(c); if (why.length) bad.push({ cardId: c.id, brand: c.brand_name, lane: c.lane || null, why }); }
      const waiting = cards.length;
      if (!f.findings.length && !bad.length) continue;
      for (const x of f.findings) { if (x.level === 'blocker') report.totals.blockers++; else report.totals.warns++; }
      report.totals.badPitches += bad.length;
      entry.athletes.push({ id: a.id, name: f.name, waiting, findings: f.findings, badPitches: bad });
    }
    report.totals.blockers += entry.agentBlockers.length;
    if (entry.agentBlockers.length || entry.athletes.length) report.agents.push(entry);
  }
  return report;
}

function render(r) {
  const L = [];
  const t = r.totals;
  if (!t.blockers && !t.warns && !t.badPitches) {
    return { subject: 'NILDash: ready for the week, all clear', text: `All clear. ${t.athletes} athletes checked (${t.held} on hold). No missing states, ages, cities or addresses, and no waiting pitch to skip.` };
  }
  L.push(`${t.blockers} blocker(s), ${t.warns} warning(s), ${t.badPitches} waiting pitch(es) to skip. ${t.athletes} athletes checked, ${t.held} on hold.`);
  L.push('');
  for (const ag of r.agents) {
    L.push(`== ${ag.name}`);
    for (const b of ag.agentBlockers) L.push(`  BLOCKER (agent): ${b.what}. ${b.fix}`);
    for (const a of ag.athletes) {
      L.push(`  ${a.name} (${a.waiting} waiting)`);
      for (const f of a.findings) L.push(`    ${f.level === 'blocker' ? 'BLOCKER' : 'check'}: ${f.what}. ${f.fix}`);
      for (const p of a.badPitches) L.push(`    skip ${p.brand}: ${p.why.join('; ')}`);
    }
    L.push('');
  }
  return { subject: `NILDash: ${t.blockers} blocker(s) to fix before Monday`, text: L.join('\n') };
}

function centralParts(ms) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ms == null ? Date.now() : ms));
  const g = (k) => (parts.find((p) => p.type === k) || {}).value;
  return { weekday: g('weekday'), minutes: (Number(g('hour')) % 24) * 60 + Number(g('minute')), date: `${g('year')}-${g('month')}-${g('day')}` };
}

async function runOnce(pool, { now, force, deps = {} } = {}) {
  const c = centralParts(now);
  if (!force && (c.weekday !== SEND_DOW || c.minutes < SEND_FROM_MIN || c.minutes >= SEND_UNTIL_MIN)) return { skipped: 'not the window' };
  await pool.query(`CREATE TABLE IF NOT EXISTS readiness_alerts (alert_date DATE PRIMARY KEY, status TEXT NOT NULL,
    blockers INT NOT NULL DEFAULT 0, subject TEXT, body TEXT, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  if (!force) {
    const claim = await pool.query(`INSERT INTO readiness_alerts (alert_date, status) VALUES ($1, 'claimed') ON CONFLICT DO NOTHING RETURNING alert_date`, [c.date]);
    if (!claim.rows.length) return { skipped: 'already sent' };
  }
  const report = await collect(pool);
  const msg = render(report);
  const send = deps.send || (async (m) => {
    if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
    const resend = require('./resendChecked').makeResend(process.env.RESEND_API_KEY);
    const r = await resend.emails.send({ from: FROM(), to: TO(), subject: m.subject, text: m.text });
    if (r && r.error) throw new Error(r.error.message || JSON.stringify(r.error));
    return r;
  });
  let status = 'sent';
  try { await send(msg); } catch (e) { status = 'failed: ' + e.message; }
  if (!force) {
    await pool.query(`UPDATE readiness_alerts SET status = $2, blockers = $3, subject = $4, body = $5, sent_at = NOW() WHERE alert_date = $1`,
      [c.date, status, report.totals.blockers, msg.subject, msg.text]).catch(() => {});
  }
  return { status, totals: report.totals };
}

function start(pool) {
  const tick = () => runOnce(pool).catch((e) => console.error('[readiness] tick failed:', e.message));
  setTimeout(tick, 60 * 1000);
  return setInterval(tick, 15 * 60 * 1000);
}

module.exports = { collect, render, runOnce, start, athleteFindings, cardFindings, centralParts };
