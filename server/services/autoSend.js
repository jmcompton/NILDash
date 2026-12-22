'use strict';
// ── DONE FOR YOU: THE MORNING'S PITCHES GO OUT WITHOUT A LOGIN ─────────────
//
// WHY. As of Oct 27 2026, July to October: 4,006 businesses found for agents,
// 59 contacted, 2 replies, no signed deal. The engine fills five cards per
// athlete most nights; the cards wait for an agent who does not come (11 of 18
// accounts dormant). Nobody keeps paying for a tool that has not produced a
// reply. So an agent can say once "send my pitches every morning", from
// Settings or from a one-tap link in the nightly email, and NILDash approves
// that morning's email batch for them.
//
// HOW IT SENDS. Exactly the way the agent's own "approve all" does: the
// Closer's batch (services/closer buildBatch: the allocator, the daily
// ceiling, suppressed and missing addresses already dropped) is approved with
// approveBatch, and jobs/closerRelease sends each email from the agent's own
// mailbox with every send-time check unchanged (the send gate, a reply first,
// suppression, the compliance gate, the 4-day rule, duplicate subjects).
// Nothing here talks to a mailbox.
//
// WHEN. Weekdays, once a day per agent, from AUTO_SEND_AT (9:00 Central) to
// 3:00 Central. A claim row (auto_send_runs) makes it once, across restarts
// and instances.
//
// WHAT THE AGENT HEARS. One short email, AFTER the release queue has worked
// through the batch, naming only what actually went out (sent_at set) and
// saying how many were held back by a send-time check. Never "sent" for an
// email that was approved and then stopped. Replies come to their own inbox.
//
// THE SWITCHES. AUTO_SEND_ON=true turns the job on at all (off: nothing here
// runs, Settings hides the card, the digest offers nothing). Per agent,
// users.auto_send_on; turning it on needs a connected mailbox and a business
// address (or a past send, services/canSpam.senderAddress), and says which is
// missing. Checked again every morning before anything is approved.

const crypto = require('crypto');
const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v == null ? '' : v).trim());
const ON = () => truthy(process.env.AUTO_SEND_ON);
const intEnv = (k, d) => { const n = parseInt(process.env[k], 10); return Number.isFinite(n) ? n : d; };
const SEND_AT = () => intEnv('AUTO_SEND_AT', 9 * 60);       // Central minutes
const SEND_UNTIL = 15 * 60;
const NOTE_AFTER_MS = 12 * 3600 * 1000;                     // note goes anyway after this, naming what is still sending
const MAX_AGE_DAYS = 14;                                     // a draft older than this is not "this morning's" pitch
const CENTRAL = 'America/Chicago';
const APP_URL = () => (process.env.APP_URL || 'https://mynildash.com').replace(/\/+$/, '');

// ── A DONE-FOR-YOU CLIENT IS NEVER SENT FOR AUTOMATICALLY ───────────────────
// For an agent the founder runs outreach for (users.managed_since,
// services/managedClients), he reads every pitch and every follow-up before it
// goes out. So this job never approves for them, whatever their switch says:
// the switch cannot be turned on, the morning tick skips them, and the claim
// refuses them. Marking an agent done-for-you turns their switch off.
const NOT_MANAGED = `managed_since IS NULL`;
// ── THE PILOT (Dec 12 2026) ─────────────────────────────────────────────────
// The founder can switch ONE done-for-you account to automatic sending to test
// it (users.auto_send_pilot, set only from the admin route, never by the
// agent). A pilot account sends whether or not AUTO_SEND_ON is on for
// everyone else, under its own daily ceiling (users.daily_email_cap), and the
// founder gets a copy of every morning note. An athlete marked reviewFirst
// (athletes.data.reviewFirst) is never sent for automatically: those pitches
// wait for a person, as drafts.
const ELIGIBLE = `((auto_send_on = TRUE AND ${NOT_MANAGED}) OR auto_send_pilot = TRUE)`;
async function isManaged(pool, agentId) {
  await require('./managedClients').ensureColumns(pool);
  const r = (await pool.query(`SELECT managed_since FROM users WHERE id = $1`, [agentId])).rows[0];
  return !!(r && r.managed_since);
}

let _ready = null;
function ensureTables(pool) {
  if (_ready) return _ready;
  _ready = (async () => {
    await require('./managedClients').ensureColumns(pool);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_on BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_since TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_token TEXT`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_invited_at TIMESTAMPTZ`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_pilot BOOLEAN NOT NULL DEFAULT FALSE`);
    await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_send_start INTEGER`);
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS skip_reason TEXT`);
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS skip_source TEXT`);
    await pool.query(`CREATE TABLE IF NOT EXISTS auto_send_runs (
      agent_id TEXT NOT NULL, run_date DATE NOT NULL, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
      approved INTEGER NOT NULL DEFAULT 0, offered INTEGER NOT NULL DEFAULT 0, note TEXT, detail JSONB,
      note_at TIMESTAMPTZ, sent INTEGER, held INTEGER, emailed_at TIMESTAMPTZ,
      PRIMARY KEY (agent_id, run_date))`);
  })().catch((e) => { _ready = null; throw e; });
  return _ready;
}

function central(now) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: CENTRAL, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now ? new Date(now) : new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday };
}

// What Settings shows. -> { available, on, since, ready, missing: [..], last }
async function status(pool, agentId, deps = {}) {
  await ensureTables(pool);
  const u = (await pool.query(`SELECT auto_send_on, auto_send_since, auto_send_pilot FROM users WHERE id = $1`, [agentId])).rows[0] || {};
  const missing = await missingFor(pool, agentId, deps);
  const last = (await pool.query(`SELECT run_date::text AS date, approved, sent, held, note FROM auto_send_runs WHERE agent_id = $1 ORDER BY run_date DESC LIMIT 1`, [agentId])).rows[0] || null;
  const managed = await isManaged(pool, agentId).catch(() => false);
  const pilot = !!u.auto_send_pilot;
  return { available: pilot || (ON() && !managed), on: pilot || (!managed && !!u.auto_send_on), pilot, since: u.auto_send_since || null, ready: !missing.length, missing, last, sendsAt: '9:00 am Central, weekdays', managed };
}

const MISSING_MAILBOX = 'connect the mailbox your pitches send from (Settings, Email)';
const MISSING_ADDRESS = 'add your business address (Settings, the first box)';
// What must be in place before NILDash sends for an agent.
async function missingFor(pool, agentId, deps = {}) {
  const out = [];
  try {
    const mb = deps.mailbox ? await deps.mailbox(agentId) : await require('./emailStore').sendingMailbox(agentId);
    if (!mb || !mb.connected) out.push(MISSING_MAILBOX);
  } catch (_) { out.push(MISSING_MAILBOX); }
  try {
    const sa = deps.senderAddress ? await deps.senderAddress(agentId) : await require('./canSpam').senderAddress(pool, agentId);
    if (!sa || !sa.ok) out.push(MISSING_ADDRESS);
  } catch (_) { out.push(MISSING_ADDRESS); }
  return out;
}

// Settings' switch, and the one-tap page's. -> { ok, on, missing?, error? }
async function set(pool, agentId, on, deps = {}) {
  await ensureTables(pool);
  if (on) {
    if (!ON()) return { ok: false, error: 'Automatic sending is not available yet.' };
    if (await isManaged(pool, agentId)) return { ok: true, on: false, managed: true, note: 'Your pitches are reviewed and sent for you, so there is nothing to switch on.' };
    const missing = await missingFor(pool, agentId, deps);
    if (missing.length) return { ok: false, missing, error: 'Before NILDash can send for you: ' + missing.join('; ') + '.' };
    await pool.query(`UPDATE users SET auto_send_on = TRUE, auto_send_since = COALESCE(auto_send_since, NOW()) WHERE id = $1`, [agentId]);
  } else {
    // The old one-tap link stops working: a forwarded or months-old email
    // cannot switch it back on. The next nightly email carries a new one.
    // Off means off, the pilot included: the agent can always stop it themselves.
    await pool.query(`UPDATE users SET auto_send_on = FALSE, auto_send_pilot = FALSE, auto_send_since = NULL, auto_send_token = NULL WHERE id = $1`, [agentId]);
  }
  return { ok: true, on: !!on };
}

// ── THE ONE-TAP LINK ────────────────────────────────────────────────────────
// For the agent who never logs in: the nightly email carries it. The link
// opens a page with one button; the GET changes nothing, so a mail scanner
// that follows every link cannot turn it on. One token per agent, kept.
async function tokenFor(pool, agentId) {
  await ensureTables(pool);
  const t = crypto.randomBytes(24).toString('hex');
  await pool.query(`UPDATE users SET auto_send_token = $2 WHERE id = $1 AND auto_send_token IS NULL`, [agentId, t]);
  const r = (await pool.query(`SELECT auto_send_token FROM users WHERE id = $1`, [agentId])).rows[0];
  return (r && r.auto_send_token) || null;
}
// The link to offer, or null (off, or already on).
async function offerUrl(pool, agentId) {
  if (!ON()) return null;
  await ensureTables(pool);
  const u = (await pool.query(`SELECT auto_send_on FROM users WHERE id = $1`, [agentId])).rows[0];
  if (!u || u.auto_send_on) return null;
  const t = await tokenFor(pool, agentId);
  return t ? `${APP_URL()}/auto-send/on?t=${encodeURIComponent(t)}` : null;
}
// The one-tap "stop automatic sending" link for the morning note, or null.
async function offUrlFor(pool, agentId) {
  await ensureTables(pool);
  const u = (await pool.query(`SELECT auto_send_on FROM users WHERE id = $1`, [agentId])).rows[0];
  if (!u || !u.auto_send_on) return null;
  const t = await tokenFor(pool, agentId);
  return t ? `${APP_URL()}/auto-send/off?t=${encodeURIComponent(t)}` : null;
}
async function byToken(pool, token) {
  const t = String(token || '').trim();
  if (!/^[a-f0-9]{48}$/.test(t)) return null;
  await ensureTables(pool);
  return (await pool.query(`SELECT id, name, email, sign_first_name, auto_send_on FROM users WHERE auto_send_token = $1 AND archived IS NOT TRUE`, [t])).rows[0] || null;
}

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// "ASANTE BRADFORD" reads as shouting: an all-caps name is written Asante.
// Any other capitals stay as typed ("JohnMark").
const firstOf = (u) => {
  const f = String((u && (u.sign_first_name || u.name)) || '').trim().split(/\s+/)[0] || 'there';
  return f.length > 1 && f === f.toUpperCase() && /[A-Z]/.test(f) ? f[0] + f.slice(1).toLowerCase() : f;
};

// The one-tap page. state: 'ask' | 'on' | 'already' | 'missing' | 'off' | 'bad'
function page(state, { user, token, missing } = {}) {
  const body = {
    ask: `<h1>Send your pitches every morning?</h1>
      <p>Every weekday at 9:00 am Central, NILDash sends that morning's email pitches for your athletes from your own mailbox. You don't need to log in.</p>
      <p>Every email still passes the same checks as when you approve it yourself: verified addresses only, unsubscribes respected, and no follow-up after a business replies.</p>
      <p>Right before each pitch goes out, NILDash checks it is still right. If an athlete changed schools or positions, or a pitch looks weak, it waits for you instead.</p>
      <p>You get one short email listing what went out. Replies come straight to your inbox. It is optional: turn it off any time with one tap from that email, or in Settings.</p>
      <form method="post" action="/auto-send/on"><input type="hidden" name="t" value="${esc(token)}"><button type="submit">Yes, send my pitches every morning</button></form>`,
    offask: `<h1>Turn off automatic sending?</h1><p>Your pitches will wait for you to approve them, like before. You can turn it back on any time in Settings.</p>
      <form method="post" action="/auto-send/off"><input type="hidden" name="t" value="${esc(token)}"><button type="submit">Turn it off</button></form>`,
    offdone: `<h1>Automatic sending is off.</h1><p>Your pitches will wait for you to approve them. Turn it back on any time in Settings.</p>`,
    alreadyoff: `<h1>It's already off.</h1><p>Your pitches wait for you to approve them. Turn it back on any time in Settings.</p>`,
    on: `<h1>You're set, ${esc(firstOf(user))}.</h1><p>Your pitches go out every weekday at 9:00 am Central. You'll get a short email after each morning's send. Turn it off any time in Settings.</p>`,
    already: `<h1>It's already on.</h1><p>Your pitches go out every weekday at 9:00 am Central. Turn it off any time in Settings.</p>`,
    missing: `<h1>One thing first</h1><p>Before NILDash can send for you: ${esc((missing || []).join('; '))}.</p><p><a href="${esc(APP_URL())}/">Open NILDash</a>, then come back to this link.</p>`,
    off: `<h1>Not available yet</h1><p>Automatic sending isn't turned on yet. Your pitches are waiting in NILDash.</p>`,
    bad: `<h1>This link doesn't work</h1><p>Open NILDash and turn on "Send my pitches every morning" in Settings.</p>`,
  }[state] || '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>NILDash</title><style>body{margin:0;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#111827}
main{max-width:520px;margin:40px auto;background:#fff;border-radius:10px;padding:28px 24px}h1{font-size:22px;margin:0 0 14px}p{font-size:15px;line-height:1.55;color:#374151}
button{background:#111827;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:15px;font-weight:600;cursor:pointer;width:100%}a{color:#111827}</style></head>
<body><main>${body}</main></body></html>`;
}

// ── THE MORNING NOTE ────────────────────────────────────────────────────────
// sent: [{ athleteName, brand, to }]; held: how many a send-time check stopped
// for good; still: how many are still waiting to go when the note is written.
function noteFor(agent, sentAll, held = 0, still = 0, opts = {}) {
  const first = firstOf(agent);
  // Follow-ups are listed on their own, after the pitches.
  const fus = (sentAll || []).filter((x) => x && x.kind === 'follow-up');
  const sent = (sentAll || []).filter((x) => !(x && x.kind === 'follow-up'));
  const f = fus.length;
  const fuWord = (k) => `follow-up${k === 1 ? '' : 's'}`;
  const fuIntro = f ? `NILDash ${sent.length ? 'also ' : ''}sent ${f} ${fuWord(f)} to businesses that have not answered yet:` : null;
  const waiting = (opts && Array.isArray(opts.waiting)) ? opts.waiting : [];
  const offUrl = (opts && opts.offUrl) || null;
  const byAthlete = new Map();
  for (const it of sent) {
    const k = it.athleteName || 'Your athlete';
    if (!byAthlete.has(k)) byAthlete.set(k, []);
    byAthlete.get(k).push(it);
  }
  const n = sent.length, w = waiting.length;
  const subject = n
    ? `NILDash sent ${n} pitch${n === 1 ? '' : 'es'}${f ? ` and ${f} ${fuWord(f)}` : ''} for your athletes this morning`
    : f ? `NILDash sent ${f} ${fuWord(f)} for your athletes this morning`
    : `${w} pitch${w === 1 ? ' was' : 'es were'} skipped this morning, and tonight's run replaces ${w === 1 ? 'it' : 'them'}`;
  const heldLine = [
    held > 0 ? `${held} more didn't go out because a send check stopped ${held === 1 ? 'it' : 'them'} (for example the business replied first, or the address couldn't be confirmed). Your Home page shows why.` : null,
    still > 0 ? `${still} ${still === 1 ? 'is' : 'are'} still waiting to send and will go out shortly.` : null,
  ].filter(Boolean).join(' ') || null;
  const waitIntro = w
    ? `${w} pitch${w === 1 ? '' : 'es'} did not send, because NILDash checks every pitch is still right before it goes out. ${w === 1 ? 'It was' : 'They were'} skipped, and tonight's run finds new businesses in ${w === 1 ? 'its place' : 'their place'}:`
    : null;
  const offText = offUrl ? `Don't want NILDash sending for you? Turn automatic sending off here: ${offUrl}` : 'To stop automatic sending, turn it off in Settings.';
  const lines = [`Hi ${first},`, ''];
  if (n) {
    lines.push(`NILDash sent ${n} pitch${n === 1 ? '' : 'es'} from your mailbox this morning:`, '');
    for (const [ath, list] of byAthlete) {
      lines.push(`${ath}:`);
      for (const it of list) lines.push(`  - ${it.brand}${it.to ? ', to ' + it.to : ''}`);
      lines.push('');
    }
  }
  if (fuIntro) {
    lines.push(fuIntro, '');
    for (const it of fus) lines.push(`  - ${it.brand}${it.athleteName ? ' (' + it.athleteName + ')' : ''}`);
    lines.push('');
  }
  if (heldLine) lines.push(heldLine, '');
  if (waitIntro) {
    lines.push(waitIntro, '');
    for (const it of waiting) lines.push(`  - ${it.brand}${it.athleteName ? ' (' + it.athleteName + ')' : ''}: ${it.why}`);
    lines.push('');
  }
  lines.push((n || f) ? 'Replies come straight to your inbox.' : 'Nothing needs you: tonight\'s run replaces them.', offText, '', 'NILDash');
  const html = `<p>Hi ${esc(first)},</p>`
    + (n ? `<p>NILDash sent ${n} pitch${n === 1 ? '' : 'es'} from your mailbox this morning:</p>`
      + Array.from(byAthlete).map(([ath, list]) => `<p><b>${esc(ath)}</b></p><ul>${list.map((it) => `<li>${esc(it.brand)}${it.to ? ', to ' + esc(it.to) : ''}</li>`).join('')}</ul>`).join('') : '')
    + (fuIntro ? `<p>${esc(fuIntro)}</p><ul>${fus.map((it) => `<li>${esc(it.brand)}${it.athleteName ? ' (' + esc(it.athleteName) + ')' : ''}</li>`).join('')}</ul>` : '')
    + (heldLine ? `<p>${esc(heldLine)}</p>` : '')
    + (waitIntro ? `<p>${esc(waitIntro)}</p><ul>${waiting.map((it) => `<li>${esc(it.brand)}${it.athleteName ? ' (' + esc(it.athleteName) + ')' : ''}: ${esc(it.why)}</li>`).join('')}</ul>` : '')
    + `<p>${(n || f) ? 'Replies come straight to your inbox.' : 'Nothing needs you: tonight\'s run replaces them.'}</p>`
    + (offUrl ? `<p style="color:#6b7280;font-size:13px">Don't want NILDash sending for you? <a href="${esc(offUrl)}">Turn automatic sending off</a>.</p>` : `<p>To stop automatic sending, turn it off in Settings.</p>`)
    + `<p>NILDash</p>`;
  return { subject, text: lines.join('\n'), html };
}

async function sendNote(to, msg) {
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
  const resend = require('./resendChecked').makeResend(process.env.RESEND_API_KEY);
  const r = await resend.emails.send({ from: process.env.NIGHTLY_DIGEST_FROM || 'NILDash <noreply@mynildash.com>', to, subject: msg.subject, text: msg.text, html: msg.html });
  if (r && r.error) throw new Error(r.error.message || JSON.stringify(r.error));
  return r;
}

// Where each approved email stands now. -> Map(id -> 'sent' | 'pending' | 'stopped')
// PENDING includes a temporary hold (a retry, the 4-day rule, the ceiling, a
// compliance recheck): those still go out, so they are never reported as not
// sent. STOPPED is for good: the cadence stopped (a reply first, suppressed,
// the send gate turned it into a call or DM card) or no longer approved.
async function statusOf(pool, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const rows = (await pool.query(
    `SELECT id, status, sent_at, cadence_stopped_at FROM outreach_logs WHERE id = ANY($1::text[])`, [ids.map(String)])).rows;
  for (const r of rows) {
    out.set(String(r.id), r.sent_at ? 'sent'
      : (r.status === 'approved' && !r.cadence_stopped_at) ? 'pending' : 'stopped');
  }
  for (const id of ids) if (!out.has(String(id))) out.set(String(id), 'stopped');
  return out;
}

// ── ONE AGENT'S MORNING ─────────────────────────────────────────────────────
// deps.buildBatch / approveBatch / mailbox / senderAddress stand in for tests.
// ── STAGGERED, NOT A BURST (Dec 12 2026) ────────────────────────────────────
// Twenty pitches leaving one mailbox in ten minutes looks like a blast to
// Gmail and Outlook, and a blast is what lands in spam. The morning's batch is
// spread out instead: the first goes at once, each next one a random 3 to 8
// minutes later (what cold-email deliverability guides recommend for one
// mailbox: randomized, one at a time, never a fixed machine interval and never
// a batch fired together). Twenty take about an hour and a half. Squeezed to
// fit before SPREAD_UNTIL Central when the batch is large, never closer than 2
// minutes. closerRelease sends nothing before its time.
const SPREAD_UNTIL = 15 * 60 + 30;                 // 3:30pm Central, 4:30 Eastern
const GAP_MIN_MS = 3 * 60 * 1000;
const GAP_MAX_MS = 8 * 60 * 1000;
const GAP_FLOOR_MS = 2 * 60 * 1000;
function staggerTimes(n, nowMs, { rand = Math.random, untilMin = SPREAD_UNTIL } = {}) {
  const out = [];
  if (n < 1) return out;
  const nowMin = central(nowMs).minutes;
  const roomMs = Math.max(0, (untilMin - nowMin) * 60 * 1000);
  // Squeeze the gaps so the last one still lands inside the day, but never
  // closer than GAP_FLOOR_MS apart.
  const fit = n > 1 ? roomMs / (n - 1) : GAP_MAX_MS;
  const hi = Math.max(GAP_FLOOR_MS, Math.min(GAP_MAX_MS, fit));
  const lo = Math.max(GAP_FLOOR_MS, Math.min(GAP_MIN_MS, hi * 0.6));
  let t = nowMs;
  for (let i = 0; i < n; i++) {
    out.push(new Date(t));
    t += lo + (hi - lo) * rand();
  }
  return out;
}
async function stagger(pool, ids, nowMs, deps = {}) {
  const times = staggerTimes(ids.length, nowMs, deps);
  await pool.query(`ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS send_spread BOOLEAN NOT NULL DEFAULT FALSE`).catch(() => {});
  for (let i = 0; i < ids.length; i++) {
    await pool.query(`UPDATE outreach_logs SET scheduled_send_at = $2, send_spread = TRUE, updated_at = NOW()
                       WHERE id = $1 AND status = 'approved' AND sent_at IS NULL`, [ids[i], times[i]]);
  }
  return times;
}

// EACH MAILBOX ITS OWN SPREAD (Dec 16 2026). A team account's emails leave
// from several mailboxes (services/teamSender); each mailbox gets its own
// 3-to-8-minute spread from now, so four teammates send side by side rather
// than one long line. One mailbox: the same single spread as before.
async function staggerByMailbox(pool, agentId, ids, nowMs, deps = {}) {
  if (!ids.length) return [];
  const R = await require('./teamRoom').room(pool, agentId, {}, deps.teamRoom || {});
  const ath = new Map((await pool.query(`SELECT id, athlete_id FROM outreach_logs WHERE id = ANY($1::text[])`, [ids])
    .catch(() => ({ rows: [] }))).rows.map((r) => [String(r.id), r.athlete_id]));
  const groups = new Map();
  for (const id of ids) {
    const sk = await R.keyOf(ath.get(String(id)));
    if (!groups.has(sk)) groups.set(sk, []);
    groups.get(sk).push(id);
  }
  const all = [];
  for (const g of groups.values()) all.push(...await stagger(pool, g, nowMs, deps));
  return all;
}

// ── HELD MEANS SKIPPED, WITH THE REASON (Dec 14 2026) ───────────────────────
// On an automatic account nobody comes back to a held pitch: it sat in the
// account and the athlete stayed a slot short. So whatever the morning could
// not send is skipped at once, with its reason on the card (skip_reason,
// skip_source 'auto-send'), its draft stopped, and its slot freed for tonight's
// run to fill with another business.
//
// What it teaches: an address that could not be confirmed is recorded against
// the business (services/brandReach), so the night stops picking it. It is NOT
// counted as an agent's skip (services/engineSignals reads those as "this
// business is a poor fit"): a pitch held for a blank, a stale fact or a
// backup-written draft says nothing about the business.
//
// Left alone: cards for athletes on hold, and cards still waiting because the
// day's sending limit ran out (they are good pitches and go tomorrow).
function reachStatusOf(why) {
  const w = String(why || '');
  if (/is not .+'s address|could not be confirmed|no verified|not verified|catch-all|bounced/i.test(w)) return /catch-all/i.test(w) ? 'catch_all' : 'unverifiable';
  return null;
}
async function skipLeftovers(pool, agentId, held, deps = {}) {
  if (deps.skipLeftovers) return deps.skipLeftovers(agentId, held);
  const byLog = new Map((held || []).filter((h) => h && h.id).map((h) => [String(h.id), h]));
  const rows = (await pool.query(
    `SELECT q.id, q.outreach_log_id, q.brand_name, q.channel, q.athlete_id
       FROM outreach_queue q JOIN athletes a ON a.id = q.athlete_id
      WHERE q.agent_id = $1 AND q.state = 'queued'
        AND COALESCE(a.data->>'outreachHold', 'false') <> 'true'`, [agentId])).rows;
  const out = [];
  for (const r of rows) {
    const h = r.outreach_log_id ? byLog.get(String(r.outreach_log_id)) : null;
    let why = h ? h.why : null;
    if (!why && r.channel && r.channel !== 'email') why = 'not an email: automatic sending only sends emails';
    if (!why) continue;                       // not refused this morning: it stays
    await pool.query(`UPDATE outreach_queue SET state = 'skipped', skip_reason = $2, skip_source = 'auto-send', updated_at = NOW()
                       WHERE id = $1 AND state = 'queued'`, [r.id, String(why).slice(0, 300)]);
    if (r.outreach_log_id) {
      await pool.query(`UPDATE outreach_logs SET cadence_stopped_at = NOW(), cadence_stop_reason = $2, updated_at = NOW()
                         WHERE id = $1 AND status = 'draft' AND approved_at IS NULL AND cadence_stopped_at IS NULL`,
        [r.outreach_log_id, ('automatic sending skipped it: ' + why).slice(0, 300)]).catch(() => {});
    }
    const st = reachStatusOf(why);
    if (st) await require('./brandReach').record(pool, { brand: r.brand_name, status: st, why });
    out.push({ id: String(r.id), brand: r.brand_name, why });
  }
  return out;
}

// This morning's pitches: picked, checked (services/stillTrue), approved.
// What could not go is skipped with its reason (skipLeftovers).
async function pitchPass(pool, agent, Closer, deps, opts = {}) {
  const out = { approved: 0, offered: 0, list: [], waiting: [], skipped: [], note: null, blocked: false };
  const b = deps.buildBatch ? await deps.buildBatch(agent.id) : await Closer.buildBatch(pool, agent.id, { pitchesOnly: true });
  if (b && b.blocked) out.blocked = true;
  // Follow-ups have their own pass below, whatever the batch carried.
  let items = ((b && b.batch) || []).filter((x) => !(Number(x.touch || 1) > 1));
  // THIS MORNING'S PITCHES, NOT THE BACKLOG. buildBatch takes drafts oldest
  // first with no age limit; a draft older than MAX_AGE_DAYS (a card the
  // agent never saw, behind an expired slot) is left for the agent to approve
  // by hand, never sent under their name by this.
  const fresh = deps.freshIds ? await deps.freshIds(items.map((x) => x.id))
    : new Set((await pool.query(`SELECT id FROM outreach_logs WHERE id = ANY($1::text[]) AND created_at > NOW() - ($2 || ' days')::interval`,
      [items.map((x) => String(x.id)), String(MAX_AGE_DAYS)])).rows.map((r) => String(r.id)));
  const stale = items.length - items.filter((x) => fresh.has(String(x.id))).length;
  items = items.filter((x) => fresh.has(String(x.id)));
  if (!items.length) {
    out.note = stale ? `nothing new to send (${stale} older than ${MAX_AGE_DAYS} days left for the agent)` : ((b && b.note) || 'nothing ready to send');
    return out;
  }
  // STILL TRUE? The last look before a pitch goes out unread
  // (services/stillTrue). What fails is skipped with its reason.
  const chk = deps.stillTrue ? await deps.stillTrue(items.map((x) => String(x.id)))
    : await require('./stillTrue').check(pool, agent.id, items.map((x) => String(x.id)));
  const waiting = items.filter((x) => !chk.ok.has(String(x.id)))
    .map((x) => ({ id: String(x.id), athleteName: x.athleteName, brand: x.brand, why: chk.reasons.get(String(x.id)) || 'it needs your eyes' }));
  items = items.filter((x) => chk.ok.has(String(x.id)));
  // REVIEW FIRST: an athlete the founder marked is never sent for unread.
  const athIds = [...new Set(items.map((x) => String(x.athleteId || '')).filter(Boolean))];
  const reviewFirst = deps.reviewFirst ? await deps.reviewFirst(athIds)
    : new Set((await pool.query(`SELECT id FROM athletes WHERE id = ANY($1::text[]) AND (data->>'reviewFirst') = 'true'`, [athIds])
      .catch(() => ({ rows: [] }))).rows.map((r) => String(r.id)));
  for (const x of items.filter((y) => reviewFirst.has(String(y.athleteId)))) {
    waiting.push({ id: String(x.id), athleteName: x.athleteName, brand: x.brand, why: 'this athlete is marked review first' });
  }
  items = items.filter((x) => !reviewFirst.has(String(x.athleteId)));
  out.waiting = waiting;
  if (!items.length) {
    out.skipped = await skipLeftovers(pool, agent.id, waiting, deps).catch((e) => { console.error('[auto-send] skip leftovers:', e.message); return []; });
    out.note = `nothing sent: ${waiting.length} skipped (${waiting.map((w) => w.why).slice(0, 2).join('; ')})`;
    return out;
  }
  // ROOM LEFT AFTER THE FOLLOW-UPS (Dec 21 2026). The follow-ups now go first
  // and take the day's room before any new pitch. A pitch only gets what the
  // mailbox limit leaves after everything already approved for today; the rest
  // stay drafts for the next morning (never skipped, never sent past the limit).
  if (deps.pitchRoom != null) {
    out.held = Math.max(0, items.length - Math.max(0, Number(deps.pitchRoom)));
    items = items.slice(0, Math.max(0, Number(deps.pitchRoom)));
  } else if (opts.afterFollowUps && !deps.approveBatch) {
    const TR = require('./teamRoom');
    const R = await TR.room(pool, agent.id, {}, deps.teamRoom || {});
    await R.total();
    for (const a of (deps.pendingToday ? await deps.pendingToday() : await TR.pendingToday(pool, agent.id))) await R.charge(a);
    const kept = [];
    for (const x of items) if (await R.take(x.athleteId)) kept.push(x);
    out.held = items.length - kept.length;
    items = kept;
  }
  if (!items.length) {
    out.note = out.held ? `${out.held} new pitch${out.held === 1 ? '' : 'es'} wait for tomorrow: the follow-ups used today's room` : 'nothing ready to send';
    return out;
  }
  const r = deps.approveBatch ? await deps.approveBatch(agent.id, items.map((x) => x.id)) : await Closer.approveBatch(pool, agent.id, { ids: items.map((x) => x.id) });
  out.approved = (r && (r.approved || 0)) || 0;
  out.offered = items.length;
  out.note = r && (r.note || (r.blocked ? 'blocked' : null));
  if (r && r.blocked) out.blocked = true;
  // The ones approved, as approveBatch reports them (`when`: one per approved draft).
  const ids = new Set(((r && r.when) || []).map((w) => String(w.id)));
  // `to` from buildBatch is { name, title, kind }: the named person, else
  // "the general inbox".
  const toOf = (x) => (x.to && typeof x.to === 'object') ? (x.to.name || null) : (x.to || null);
  out.list = items.filter((x) => ids.has(String(x.id))).map((x) => ({ id: String(x.id), athleteName: x.athleteName, brand: x.brand, to: toOf(x) }));
  // Refused at approval (no address that matches the person, sent before):
  // skipped too, with the reason approveBatch gave.
  const refusedAtApprove = ((r && r.dropped) || []).filter((d) => d && d.id && !ids.has(String(d.id)) && !/send slot|not due until/i.test(String(d.why || '')))
    .map((d) => ({ id: String(d.id), brand: d.brand || null, why: String(d.why || '').replace(/^cannot be sent: /i, '') }));
  if (!(r && r.blocked)) {
    out.skipped = await skipLeftovers(pool, agent.id, waiting.concat(refusedAtApprove), deps).catch((e) => { console.error('[auto-send] skip leftovers:', e.message); return []; });
  }
  return out;
}

// Due follow-ups for an automatic account: written in the approved wording
// (services/followUps), founder-approved by the switch, on an athlete not on
// hold. Each is asked about its thread once more before it is approved.
async function dueFollowUps(pool, agentId, nowMs) {
  await require('./founderReview').ensureColumns(pool).catch(() => {});
  return (await pool.query(
    `SELECT l.id, l.agent_id, l.athlete_id, l.brand_name, l.touch_no, l.parent_id, l.body_html, l.sent_to_email,
            a.data->>'name' AS athlete_name
       FROM outreach_logs l JOIN athletes a ON a.id = l.athlete_id
      WHERE l.agent_id = $1 AND COALESCE(l.touch_no, 1) > 1 AND l.parent_id IS NOT NULL
        AND l.status = 'draft' AND l.approved_at IS NULL AND l.sent_at IS NULL AND l.cadence_stopped_at IS NULL
        AND l.founder_ok_at IS NOT NULL AND COALESCE(l.body_html, '') <> ''
        AND (l.next_follow_up_at IS NULL OR l.next_follow_up_at <= $2)
        AND COALESCE(a.data->>'outreachHold', 'false') <> 'true'
      ORDER BY l.next_follow_up_at NULLS FIRST, l.created_at`, [agentId, new Date(nowMs)])).rows;
}
async function followUpPass(pool, agentId, Closer, nowMs, deps = {}) {
  const out = { list: [], stops: [], offered: 0, approved: 0 };
  const rows = deps.dueFollowUps ? await deps.dueFollowUps(agentId) : await dueFollowUps(pool, agentId, nowMs);
  if (!rows.length) return out;
  const FU = require('./followUps');
  const ok = [];
  for (const r of rows) {
    const why = deps.followUpStop ? await deps.followUpStop(r)
      : await FU.stopForSend(pool, r).catch((e) => 'hold: the thread could not be checked: ' + e.message);
    if (why && /^hold: /.test(why)) continue;             // asked again tomorrow
    if (why) {
      if (!deps.dueFollowUps) {
        await pool.query(`UPDATE outreach_logs SET cadence_stopped_at = NOW(), cadence_stop_reason = $2, updated_at = NOW()
                           WHERE id = $1 AND sent_at IS NULL AND cadence_stopped_at IS NULL`, [r.id, String(why).slice(0, 300)]).catch(() => {});
      }
      out.stops.push({ id: String(r.id), athleteName: r.athlete_name, brand: r.brand_name, why });
      continue;
    }
    ok.push(r);
  }
  if (!ok.length) return out;
  // ROOM LEFT TODAY (Dec 15 2026). approveBatch counts what was SENT today,
  // and the pitches it just approved are spread over the morning, not sent: so
  // the follow-ups were approved past the limit (Zane 104 for a limit of 60).
  // Follow-ups get only the room the limit leaves after everything approved.
  // MAILBOX BY MAILBOX (services/teamRoom, Dec 16 2026): on a team account
  // each follow-up uses the room of the mailbox it leaves from (the athlete's
  // teammate, or the owner). With one mailbox this is the owner's room as
  // before. Only what the send loop will actually pick up today is charged
  // (scheduled, not stopped, due within the day): a row pulled back or parked
  // days out starved the follow-ups (Zane, 16 approved, 7 parked, Dec 16).
  if (deps.room != null) ok.splice(Math.max(0, Number(deps.room)));
  else if (!deps.approveBatch) {
    const TR = require('./teamRoom');
    const R = await TR.room(pool, agentId, {}, deps.teamRoom || {});
    await R.total();
    for (const a of (deps.pendingToday ? await deps.pendingToday() : await TR.pendingToday(pool, agentId))) await R.charge(a);
    const kept = [];
    for (const r of ok) if (await R.take(r.athlete_id)) kept.push(r);
    ok.splice(0, ok.length, ...kept);
  }
  out.left = rows.length - out.stops.length - ok.length;
  if (!ok.length) return out;
  out.offered = ok.length;
  const ids = ok.map((r) => String(r.id));
  const res = deps.approveBatch ? await deps.approveBatch(agentId, ids) : await Closer.approveBatch(pool, agentId, { ids });
  out.approved = (res && (res.approved || 0)) || 0;
  const done = new Set(((res && res.when) || []).map((w) => String(w.id)));
  out.list = ok.filter((r) => done.has(String(r.id)))
    .map((r) => ({ id: String(r.id), athleteName: r.athlete_name, brand: r.brand_name, kind: 'follow-up', touch: Number(r.touch_no) }));
  return out;
}

async function runAgent(pool, agent, { date, deps = {} } = {}) {
  // Claimed only while the switch is still on: an agent who turns it off after
  // the tick picked them is not sent for.
  // A RERUN (the founder's button) sends what is ready now on a day that
  // already ran: it reuses today's row instead of claiming a new one.
  const claim = deps.rerun
    ? await pool.query(`INSERT INTO auto_send_runs (agent_id, run_date)
        SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM users WHERE id = $1 AND archived IS NOT TRUE AND ${ELIGIBLE})
        ON CONFLICT (agent_id, run_date) DO UPDATE SET finished_at = NULL RETURNING agent_id`, [agent.id, date])
    : await pool.query(
    `INSERT INTO auto_send_runs (agent_id, run_date)
     SELECT $1, $2 WHERE EXISTS (SELECT 1 FROM users WHERE id = $1 AND archived IS NOT TRUE AND ${ELIGIBLE})
     ON CONFLICT DO NOTHING`, [agent.id, date]);
  if (!claim.rowCount) return { agentId: agent.id, skipped: deps.rerun ? 'not switched on' : 'already ran today' };
  const finish = async (approved, offered, note, detail) => {
    await pool.query(`UPDATE auto_send_runs SET finished_at = NOW(), approved = $3, offered = $4, note = $5, detail = $6 WHERE agent_id = $1 AND run_date = $2`,
      [agent.id, date, approved, offered, note ? String(note).slice(0, 300) : null, detail ? JSON.stringify(detail) : null]);
  };
  try {
    // Still ready? A mailbox can disconnect after the switch went on; approving
    // then would only park the emails in the release queue.
    const missing = await missingFor(pool, agent.id, deps);
    if (missing.length) { await finish(0, 0, 'not sent: ' + missing.join('; ')); return { agentId: agent.id, approved: 0, missing }; }
    const Closer = require('./closer');
    const nowMs = deps.now ? new Date(deps.now).getTime() : Date.now();
    // ── THE FOLLOW-UPS FIRST (Dec 21 2026) ───────────────────────────────
    // A business that already heard from us once is the likeliest reply, and
    // the follow-ups were piling up behind the new pitches (Zane: 67 waiting
    // for a limit of 60). So the due follow-ups, in the approved wording, take
    // the day's room first. One the thread stops (a reply, a bounce, marked
    // dead) is stopped with its reason; one held by a check that could not run
    // waits for tomorrow.
    const F = await followUpPass(pool, agent.id, Closer, nowMs, deps)
      .catch((e) => { console.error('[auto-send] follow-ups:', e.message); return { list: [], stops: [], offered: 0, approved: 0, error: e.message }; });
    // ── THEN THE NEW PITCHES, IN THE ROOM THAT IS LEFT ───────────────────
    // THE HOLIDAY BREAK (services/holidayBreak): the last morning before it
    // sends follow-ups only, no new pitch.
    const _hb = deps.pitchesOff != null ? deps.pitchesOff : require('./holidayBreak').pitchesOff(nowMs);
    const P = _hb ? { approved: 0, offered: 0, list: [], waiting: [], skipped: [], note: 'follow-ups only before the holiday break', blocked: false }
      : await pitchPass(pool, agent, Closer, deps, { afterFollowUps: true });
    const approved = P.approved + F.approved;
    const offered = P.offered + F.offered;
    const note = P.approved || !F.approved ? P.note
      : `${F.approved} follow-up${F.approved === 1 ? '' : 's'} sent; pitches: ${P.note || 'none ready'}`;
    await finish(approved, offered, note, { items: P.list.concat(F.list), waiting: P.waiting, skipped: P.skipped, followUpStops: F.stops });
    if (approved > 0) {
      // One spread for the whole morning: the follow-ups first, the new
      // pitches after them, 3 to 8 minutes apart.
      const order = F.list.map((x) => x.id).concat(P.list.map((x) => x.id));
      try { await (deps.stagger ? deps.stagger(order) : staggerByMailbox(pool, agent.id, order, nowMs)); }
      catch (e) { console.error('[auto-send] stagger failed, sending at the queue pace:', e.message); }
      try { require('../jobs/closerRelease').kick(); } catch (_) { /* the release tick will find them */ }
    }
    return { agentId: agent.id, approved, offered, waiting: P.waiting.length, skipped: P.skipped.length,
      followUps: F.approved, followUpStops: F.stops.length, ...(P.approved || F.approved ? {} : { note: P.note }) };
  } catch (e) {
    await finish(0, 0, 'failed: ' + String(e.message || e).slice(0, 200)).catch(() => {});
    try { require('./ourFault').record('auto-send', String(e.message || e).slice(0, 300), 'autoSend agent=' + agent.id); } catch (_) { /* best effort */ }
    return { agentId: agent.id, error: e.message };
  }
}

// ── THE NOTES, ONCE THE QUEUE HAS WORKED THROUGH ────────────────────────────
// A run is ready for its note when none of its emails is still waiting to go,
// or NOTE_AFTER_MS after it started, whichever is first. Claimed before the
// send (note_at), so two instances never both email: a crash costs one note.
async function notes(pool, { now, deps = {} } = {}) {
  const at = now ? new Date(now) : new Date();
  const runs = (await pool.query(
    `SELECT r.agent_id, r.run_date::text AS run_date, r.started_at, r.detail, u.email, u.name, u.sign_first_name, u.auto_send_pilot
       FROM auto_send_runs r JOIN users u ON u.id = r.agent_id
      WHERE (r.approved > 0 OR jsonb_array_length(COALESCE(r.detail->'waiting', '[]'::jsonb)) > 0)
        AND r.note_at IS NULL AND r.started_at > $1::timestamptz - INTERVAL '2 days'`, [at])).rows;
  const out = [];
  for (const run of runs) {
    const items = (run.detail && run.detail.items) || [];
    const st = deps.statusOf ? await deps.statusOf(items.map((x) => x.id)) : await statusOf(pool, items.map((x) => x.id));
    const pending = items.filter((x) => st.get(String(x.id)) === 'pending').length;
    if (pending && at - new Date(run.started_at) < NOTE_AFTER_MS) { out.push({ agentId: run.agent_id, waiting: pending }); continue; }
    const sent = items.filter((x) => st.get(String(x.id)) === 'sent');
    const held = items.filter((x) => st.get(String(x.id)) === 'stopped').length;
    const claim = await pool.query(`UPDATE auto_send_runs SET note_at = NOW(), sent = $3, held = $4 WHERE agent_id = $1 AND run_date = $2 AND note_at IS NULL`,
      [run.agent_id, run.run_date, sent.length, held]);
    if (!claim.rowCount) continue;
    const waiting = (run.detail && Array.isArray(run.detail.waiting)) ? run.detail.waiting : [];
    if (!sent.length && !waiting.length) { out.push({ agentId: run.agent_id, sent: 0, held }); continue; }
    // ONCE A WEEK (services/agentEmail.autoSendNote): the Monday report says it.
    if (!deps.send && !require('./agentEmail').enabled('autoSendNote')) { out.push({ agentId: run.agent_id, sent: sent.length, held, emailed: false, why: 'weekly report only' }); continue; }
    try {
      const offUrl = deps.offUrl !== undefined ? deps.offUrl : await offUrlFor(pool, run.agent_id).catch(() => null);
      const msg = noteFor(run, sent, held, pending, { waiting, offUrl });
      await (deps.send ? deps.send(run.email, msg) : sendNote(run.email, msg));
      // The pilot: the founder reads the same note.
      if (run.auto_send_pilot) {
        try {
          const founder = require('./managedClients').alertTo(process.env.ADMIN_ALERT_EMAIL || process.env.ADMIN_EMAIL || 'johnmarkcompton@gmail.com');
          const copy = { ...msg, subject: `[${run.name || 'pilot'}] ` + msg.subject };
          await (deps.send ? deps.send(founder, copy) : sendNote(founder, copy));
        } catch (e) { console.error('[auto-send] pilot copy failed:', e.message); }
      }
      await pool.query(`UPDATE auto_send_runs SET emailed_at = NOW() WHERE agent_id = $1 AND run_date = $2`, [run.agent_id, run.run_date]);
      out.push({ agentId: run.agent_id, sent: sent.length, held, emailed: true });
    } catch (e) {
      console.error(`[auto-send] note to ${run.agent_id} failed: ${e.message}`);
      out.push({ agentId: run.agent_id, sent: sent.length, held, error: e.message });
    }
  }
  return out;
}

// ── THE ONE-TIME INVITE ─────────────────────────────────────────────────────
// One email to every real agent with athletes who has not turned it on, with
// the one-tap link. Dry run unless send: true. Claimed per agent
// (auto_send_invited_at) before the send, so nobody gets it twice.
const INTERNAL_RE = /@(comptongroupllc\.com|example\.com)$|^claude[-+._]/i;
function inviteFor(user, url) {
  const first = firstOf(user);
  const subject = 'Your pitches can send themselves now';
  const paras = [
    `Hi ${first},`,
    'Quick update from NILDash. Every night we find businesses for your athletes and write the pitches, but they only go out when you approve them. Most mornings that doesn\'t happen, and I get it. You\'re busy.',
    'So now NILDash can send them for you. Every weekday at 9am Central, that morning\'s pitches go out from your own email. Same checks as before: verified addresses only, and no follow-up once a business replies. You get one short email listing what went out, and replies come straight to you.',
    'Before anything sends, NILDash checks the pitch is still right: if an athlete changed schools or positions, or a pitch looks weak, it waits for you instead.',
    'Want them in your own words? Add your pitch script in Settings and NILDash follows it.',
    'This is completely optional. Nothing changes unless you turn it on. If you\'d rather keep approving every pitch yourself, just ignore this email. If you turn it on, you can turn it off any time with one tap.',
    'Turn it on with one tap:',
  ];
  const sign = ['JohnMark', 'Founder, NILDash'];
  const text = paras.join('\n\n') + '\n' + url + '\n\n' + sign.join('\n');
  const html = paras.map((p) => `<p>${esc(p)}</p>`).join('')
    + `<p><a href="${esc(url)}" style="display:inline-block;background:#111827;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:600">Send my pitches every morning</a></p>`
    + `<p>${sign.map(esc).join('<br>')}</p>`;
  return { subject, text, html };
}
async function inviteList(pool) {
  await ensureTables(pool);
  const admin = String(process.env.ADMIN_EMAIL || '').toLowerCase();
  const rows = (await pool.query(
    `SELECT id, name, email, sign_first_name FROM users u
      WHERE role = 'agent' AND archived IS NOT TRUE AND auto_send_on IS NOT TRUE AND auto_send_invited_at IS NULL
        AND digest_unsubscribed IS NOT TRUE
        AND EXISTS (SELECT 1 FROM athletes a WHERE a.agent_id = u.id)
      ORDER BY created_at`)).rows;
  // Our own accounts never get it: the same test as the onboarding funnel's
  // (services/coldAgent.isInternal), plus the pattern above as a floor.
  const internal = (u) => { try { return !!require('./coldAgent').isInternal(u, { excludeNames: [], excludeEmails: [] }); } catch (_) { return false; } };
  return rows.filter((u) => u.email && !INTERNAL_RE.test(u.email) && String(u.email).toLowerCase() !== admin && !internal(u));
}
// READY ONLY. An agent with no connected mailbox or no business address
// would tap the button and land on "one thing first": a dead end from an
// email that promised one tap. They are listed, not sent; they get the offer
// in the nightly email once they are ready. exclude: emails never invited.
async function invite(pool, { send = false, deps = {}, exclude = [] } = {}) {
  if (!ON()) return { skipped: 'AUTO_SEND_ON is off: the link would not work yet' };
  const skip = new Set((exclude || []).map((e) => String(e).trim().toLowerCase()).filter(Boolean));
  if (send && !deps.send && !process.env.RESEND_API_KEY) return { skipped: 'RESEND_API_KEY is not set, so nothing was sent and nobody was marked invited' };
  const list = await inviteList(pool);
  const out = [];
  for (const u of list) {
    if (skip.has(String(u.email).toLowerCase())) { out.push({ id: u.id, email: u.email, name: u.name, excluded: true }); continue; }
    const missing = await missingFor(pool, u.id, deps);
    if (missing.length) { out.push({ id: u.id, email: u.email, name: u.name, missing, notReady: true }); continue; }
    if (!send) { out.push({ id: u.id, email: u.email, name: u.name, missing }); continue; }
    const claim = await pool.query(`UPDATE users SET auto_send_invited_at = NOW() WHERE id = $1 AND auto_send_invited_at IS NULL`, [u.id]);
    if (!claim.rowCount) continue;
    const url = await offerUrl(pool, u.id);
    if (!url) continue;
    try {
      const msg = inviteFor(u, url);
      if (deps.send) await deps.send(u.email, msg);
      else {
        if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
        const resend = require('./resendChecked').makeResend(process.env.RESEND_API_KEY);
        const r = await resend.emails.send({ from: process.env.NIGHTLY_DIGEST_FROM || 'NILDash <noreply@mynildash.com>',
          to: u.email, replyTo: process.env.SALES_FROM_ADDRESS || 'john@comptongroupllc.com', subject: msg.subject, text: msg.text, html: msg.html });
        if (r && r.error) throw new Error(r.error.message || JSON.stringify(r.error));
      }
      out.push({ id: u.id, email: u.email, sent: true, missing });
    } catch (e) {
      // Not sent, so not invited: the next run tries again.
      await pool.query(`UPDATE users SET auto_send_invited_at = NULL WHERE id = $1`, [u.id]).catch(() => {});
      out.push({ id: u.id, email: u.email, error: e.message });
    }
  }
  return { send, list: out };
}

let _running = false;
async function tick(pool, { now, force = false, deps = {} } = {}) {
  await ensureTables(pool);
  if (!ON()) {
    const p = (await pool.query(`SELECT 1 FROM users WHERE auto_send_pilot = TRUE AND archived IS NOT TRUE LIMIT 1`).catch(() => ({ rows: [] }))).rows;
    if (!p.length) return { skipped: 'AUTO_SEND_ON is off' };
  }
  if (_running) return { skipped: 'already running' };
  _running = true;
  try {
    const noted = await notes(pool, { now, deps }).catch((e) => { console.error('[auto-send] notes:', e.message); return []; });
    const c = central(now);
    // An agent can start earlier than the default (users.auto_send_start,
    // Central minutes): Zane's 9:00 Eastern is 8:00 Central.
    const early = (await pool.query(`SELECT MIN(auto_send_start)::int AS m FROM users WHERE auto_send_start IS NOT NULL AND archived IS NOT TRUE
        AND ${ON() ? ELIGIBLE : 'auto_send_pilot = TRUE'}`).catch(() => ({ rows: [{}] }))).rows[0].m;
    const opens = Math.min(SEND_AT(), Number.isFinite(early) ? Math.max(6 * 60, early) : SEND_AT());
    if (!force && (['Sat', 'Sun'].includes(c.weekday) || c.minutes < opens || c.minutes >= SEND_UNTIL)) return { skipped: 'not the window', notes: noted };
    // HOLIDAYS (services/noSendDays): no morning run. What is due waits for
    // the next business morning, in order.
    const _hol = require('./noSendDays').holiday(c.date);
    if (!force && _hol) return { skipped: 'no sending on ' + _hol, notes: noted };
    const agents = (await pool.query(
      `SELECT id, name, email, sign_first_name FROM users
        WHERE archived IS NOT TRUE AND role IN ('agent', 'admin')
          AND ${ON() ? ELIGIBLE : 'auto_send_pilot = TRUE'}
          AND (${force ? 'TRUE' : 'COALESCE(auto_send_start, $2) <= $3'})
          AND NOT EXISTS (SELECT 1 FROM auto_send_runs r WHERE r.agent_id = users.id AND r.run_date = $1)
        ORDER BY id`, force ? [c.date] : [c.date, SEND_AT(), c.minutes])).rows;
    const out = [];
    for (const a of agents) out.push(await runAgent(pool, a, { date: c.date, deps: { now, ...deps } }));
    return { date: c.date, agents: out, notes: noted };
  } finally { _running = false; }
}

let _timer = null;
function start(pool) {
  if (_timer) return;
  const go = () => tick(pool).catch((e) => console.error('[auto-send] tick:', e.message));
  _timer = setInterval(go, 5 * 60 * 1000);
  if (_timer.unref) _timer.unref();
  console.log(`[auto-send] ${ON() ? 'on' : 'off (AUTO_SEND_ON)'}`);
}

// The founder's switch for the pilot. -> { ok, pilot, dailyCap, reviewFirst, missing }
async function setPilot(pool, agentId, { on, dailyCap, reviewFirst, reviewOff, startCentral } = {}, deps = {}) {
  await ensureTables(pool);
  if (on) {
    const missing = await missingFor(pool, agentId, deps);
    if (missing.length) return { ok: false, missing, error: 'Not ready: ' + missing.join('; ') };
  }
  if (on !== undefined) {
    await pool.query(`UPDATE users SET auto_send_pilot = $2, auto_send_since = CASE WHEN $2 THEN COALESCE(auto_send_since, NOW()) ELSE auto_send_since END WHERE id = $1`, [agentId, !!on]);
  }
  if (dailyCap !== undefined) {
    const n = parseInt(dailyCap, 10);
    await pool.query(`UPDATE users SET daily_email_cap = $2 WHERE id = $1`, [agentId, Number.isFinite(n) && n > 0 ? Math.min(n, 500) : null]);
  }
  if (startCentral !== undefined) {
    const m = startCentral === null ? null : parseInt(startCentral, 10);
    await pool.query(`UPDATE users SET auto_send_start = $2 WHERE id = $1`, [agentId, Number.isFinite(m) ? Math.max(6 * 60, Math.min(14 * 60, m)) : null]);
  }
  for (const id of (reviewFirst || [])) {
    await pool.query(`UPDATE athletes SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{reviewFirst}', 'true'::jsonb) WHERE id = $1 AND agent_id = $2`, [id, agentId]);
  }
  for (const id of (reviewOff || [])) {
    await pool.query(`UPDATE athletes SET data = data - 'reviewFirst' WHERE id = $1 AND agent_id = $2`, [id, agentId]);
  }
  const u = (await pool.query(`SELECT auto_send_pilot, daily_email_cap, auto_send_start FROM users WHERE id = $1`, [agentId])).rows[0] || {};
  const rf = (await pool.query(`SELECT id, data->>'name' AS name FROM athletes WHERE agent_id = $1 AND (data->>'reviewFirst') = 'true'`, [agentId])).rows;
  const st = Number.isFinite(u.auto_send_start) ? u.auto_send_start : SEND_AT();
  const fmt = (m) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'am' : 'pm'}`;
  return { ok: true, pilot: !!u.auto_send_pilot, dailyCap: u.daily_email_cap || null, starts: `${fmt(st)} Central, ${fmt(st + 60)} Eastern`, reviewFirst: rf };
}

// The founder's "send what is ready now" for one switched-on account.
async function rerun(pool, agentId, { now, deps = {} } = {}) {
  await ensureTables(pool);
  const c = central(now == null ? Date.now() : now);
  return runAgent(pool, { id: agentId }, { date: c.date, deps: { now, ...deps, rerun: true } });
}

// For Today's header (Dec 14 2026): is this account sending on its own, and
// when. -> { on, at: "9:00 am Eastern" } or { on: false }
async function homeLine(pool, agentId) {
  try {
    await ensureTables(pool);
    const u = (await pool.query(`SELECT auto_send_start FROM users WHERE id = $1 AND archived IS NOT TRUE AND ${ELIGIBLE}`, [agentId])).rows[0];
    if (!u) return { on: false };
    const st = Number.isFinite(u.auto_send_start) ? u.auto_send_start : SEND_AT();
    const e = st + 60;
    return { on: true, at: `${((Math.floor(e / 60) + 11) % 12) + 1}:${String(e % 60).padStart(2, '0')} ${e < 720 ? 'am' : 'pm'} Eastern` };
  } catch (_) { return { on: false }; }
}
module.exports = { homeLine, followUpPass, dueFollowUps, pitchPass, skipLeftovers, reachStatusOf, rerun, setPilot, ELIGIBLE, staggerTimes, stagger, staggerByMailbox, ON, SEND_AT, ensureTables, status, set, missingFor, noteFor, runAgent, notes, statusOf, tick, start, central,
  tokenFor, offerUrl, offUrlFor, byToken, page, NOTE_AFTER_MS, inviteFor, inviteList, invite };
