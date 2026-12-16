'use strict';
// ── THE MONDAY EMAIL: each agent's week (services/weeklyReport) ─────────────
//
// Monday from 7am Central, once per agent per week: every agent who sent at
// least one email last week (Monday 00:00 to Monday 00:00 Central) gets their
// week, with a link per athlete to forward. Then the founder gets one email
// with every agent's line and any count that does not agree.
//
// Only on Monday: a deploy on a Tuesday must not email last week's report out
// of the blue. weekly_report_sends has UNIQUE (agent_id, week_key) and the row
// is claimed before the send, so a restart never sends twice.
// Off unless services/agentEmail says weeklyReport.

const store = require('../store');
const WR = require('../services/weeklyReport');
const { weekStartCentral } = require('../services/weeklyDigest');
const SEND_HOUR_CENTRAL = 7;

function centralNow(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { dow: p.weekday, hour: parseInt(p.hour, 10) };
}
const windowOpen = (ms) => { const c = centralNow(ms); return c.dow === 'Mon' && c.hour >= SEND_HOUR_CENTRAL; };

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS weekly_report_sends (
    id SERIAL PRIMARY KEY, agent_id TEXT NOT NULL, week_key TEXT NOT NULL, email TEXT, subject TEXT,
    status TEXT NOT NULL DEFAULT 'claimed', provider_id TEXT, error TEXT, totals JSONB, created_at TIMESTAMPTZ DEFAULT NOW(), sent_at TIMESTAMPTZ,
    UNIQUE (agent_id, week_key))`);
}

// Agents who sent anything in the window. The agent_id on a sent email is the
// account owner, so a team gets one report, to the owner.
async function recipients(pool, w) {
  return (await pool.query(
    `SELECT u.id, u.email FROM users u
      WHERE u.email IS NOT NULL AND u.email NOT ILIKE '%.test' AND u.email NOT ILIKE '%@example.%'
        AND EXISTS (SELECT 1 FROM outreach_logs l WHERE l.agent_id = u.id AND l.sent_at >= $1 AND l.sent_at < $2)
      ORDER BY u.id`, [w.from, w.to])).rows;
}

// The founder: FOUNDER_EMAILS when set, else the admin address the app already uses.
const founders = () => String(process.env.FOUNDER_EMAILS || process.env.ADMIN_EMAIL || 'johnmarkcompton@gmail.com').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
function mailer(deps) {
  if (deps && deps.send) return deps.send;
  if (!process.env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
  const resend = require('../services/resendChecked').makeResend(process.env.RESEND_API_KEY);
  return async (msg) => {
    const r = await resend.emails.send({ from: 'NILDash <noreply@mynildash.com>', ...msg });
    if (r && r.error) throw new Error(r.error.message || JSON.stringify(r.error));
    return (r && r.data && r.data.id) || (r && r.id) || null;
  };
}

// opts: { nowMs, force, dryRun, onlyAgent, to (send every report to this address instead), deps: { send } }
async function run(opts = {}) {
  const pool = opts.pool || store.pool;
  const now = opts.nowMs || Date.now();
  const on = require('../services/agentEmail').enabled('weeklyReport');
  if (!opts.dryRun && !opts.to && !on) return { off: true };
  if (!opts.dryRun && !opts.to && !opts.force && !windowOpen(now)) return { notYet: true };
  await ensureTable(pool);
  const weekKey = weekStartCentral(now);
  const w = WR.windowForWeek(weekKey);
  let list = await recipients(pool, w);
  if (opts.onlyAgent) list = list.filter((u) => u.id === opts.onlyAgent);
  const send = opts.dryRun ? null : mailer(opts.deps);
  const out = { weekKey, considered: list.length, sent: 0, failed: 0, already: 0, lines: [] };
  for (const u of list) {
    let r;
    try { r = await WR.gather(pool, u.id, { from: w.from, to: w.to }); } catch (e) { out.failed++; out.lines.push({ agentId: u.id, error: e.message }); continue; }
    if (!r) continue;
    const line = { agentId: u.id, name: r.agent.name, headline: WR.headline(r), check: r.check };
    out.lines.push(line);
    if (opts.dryRun) continue;
    const to = opts.to || u.email;
    if (!opts.to) {
      const rule = await require('../services/sendRules').check(pool, { email: to, system: 'weekly-report' }).catch(() => ({ ok: true }));
      if (!rule.ok) { line.skipped = rule.reason; continue; }
      const claimed = (await pool.query(
        `INSERT INTO weekly_report_sends (agent_id, week_key, email, subject, totals) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (agent_id, week_key) DO NOTHING RETURNING id`, [u.id, weekKey, to, WR.subject(r), JSON.stringify(r.totals)])).rows[0];
      if (!claimed) { out.already++; line.already = true; continue; }
      line.claimId = claimed.id;
    }
    try {
      const pid = await send({ to, subject: WR.subject(r), html: WR.html(r, { weekKey }), text: WR.text(r, { weekKey }),
        ...(founders()[0] ? { replyTo: founders()[0] } : {}) });
      if (line.claimId) await pool.query(`UPDATE weekly_report_sends SET status='sent', provider_id=$2, sent_at=NOW() WHERE id=$1`, [line.claimId, pid]);
      out.sent++; line.sent = true;
    } catch (e) {
      out.failed++; line.error = e.message;
      if (line.claimId) await pool.query(`UPDATE weekly_report_sends SET status='failed', error=$2 WHERE id=$1`, [line.claimId, String(e.message).slice(0, 500)]);
    }
  }
  // The founder's copy: one line per agent, and anything that needs a look.
  if (!opts.dryRun && !opts.to && out.lines.length && founders().length && (out.sent || out.failed)) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const base = (process.env.APP_URL || 'https://mynildash.com').replace(/\/$/, '');
    const rows = out.lines.map((l) => `<li><b>${esc(l.name)}</b>: ${esc(l.headline || '')}${l.check && l.check.agree === false ? ' <b style="color:#b42318">counts disagree</b>' : ''}${l.error ? ' <b style="color:#b42318">not sent: ' + esc(l.error) + '</b>' : ''}${l.skipped ? ' (skipped: ' + esc(l.skipped) + ')' : ''} · <a href="${base}/admin/weekly/${encodeURIComponent(l.agentId)}?w=${weekKey}">view</a></li>`).join('');
    await send({ to: founders(), subject: `Weekly reports sent: ${out.sent} agents`, html: `<p>The week of ${esc(weekKey)} went to ${out.sent} agents${out.failed ? `, ${out.failed} failed` : ''}.</p><ul>${rows}</ul>`,
      text: out.lines.map((l) => `${l.name}: ${l.headline || ''}${l.error ? ' NOT SENT: ' + l.error : ''}`).join('\n') }).catch((e) => console.error('[weekly-report] founder copy:', e.message));
  }
  console.log(`[weekly-report] week=${weekKey} considered=${out.considered} sent=${out.sent} already=${out.already} failed=${out.failed}${opts.dryRun ? ' DRY RUN' : ''}`);
  return out;
}

module.exports = { run, windowOpen, recipients, ensureTable, founders };
