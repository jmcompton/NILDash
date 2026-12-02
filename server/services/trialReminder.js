'use strict';
// ── THE DAY-10 TRIAL CALL ───────────────────────────────────────────────────
//
// Every no-card 14-day trial (server/index.js signup, trial_ends_at) gets one
// email to JohnMark when 4 days are left: who it is, when it ends, how many
// athletes they loaded and how many emails went out for them. He calls; the
// call is what turns a trial into a plan. Once per trial (trial_reminded_at).
// Checked hourly. Off with TRIAL_REMINDER=off.

const on = () => String(process.env.TRIAL_REMINDER || '').toLowerCase() !== 'off';
const DAYS_LEFT = 4;

async function ensureColumn(pool) {
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS trial_reminded_at TIMESTAMPTZ`);
}

// Trials with DAYS_LEFT or fewer days left, still running, not subscribed, not yet reminded.
async function due(pool, { now = new Date() } = {}) {
  await ensureColumn(pool);
  const r = await pool.query(`SELECT id, name, email, trial_ends_at FROM users
    WHERE role = 'agent' AND trial_ends_at IS NOT NULL AND trial_reminded_at IS NULL
      AND trial_ends_at > $1 AND trial_ends_at <= $1::timestamptz + ($2 || ' days')::interval
      AND COALESCE(subscription_status, '') NOT IN ('active', 'trialing')`, [now.toISOString(), String(DAYS_LEFT)]);
  return r.rows;
}

async function numbersFor(pool, userId) {
  const one = async (sql) => { try { return (await pool.query(sql, [userId])).rows[0].n; } catch (_) { return null; } };
  return {
    athletes: await one(`SELECT COUNT(*)::int AS n FROM athletes WHERE agent_id = $1`),
    sent: await one(`SELECT COUNT(*)::int AS n FROM email_sends WHERE agent_id = $1`),
  };
}

async function tick(pool, { now = new Date(), send } = {}) {
  if (!on()) return { skipped: 'TRIAL_REMINDER is off' };
  const rows = await due(pool, { now });
  const alert = send || ((m) => require('./salesAutopilot').alert(m));
  let sent = 0;
  for (const u of rows) {
    const n = await numbersFor(pool, u.id);
    const ends = new Date(u.trial_ends_at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/Chicago' });
    const text = [
      `${u.name} <${u.email}> has ${DAYS_LEFT} days or less left on the free trial (ends ${ends}).`,
      `Athletes loaded: ${n.athletes == null ? 'unknown' : n.athletes}. Emails sent for them: ${n.sent == null ? 'unknown' : n.sent}.`,
      '', 'Call them today and walk them to a plan.',
    ].join('\n');
    try {
      await alert({ subject: `Trial call today: ${u.name} (ends ${ends})`, text });
      await pool.query(`UPDATE users SET trial_reminded_at = NOW() WHERE id = $1`, [u.id]);
      sent++;
    } catch (e) { console.error('[trial-reminder] ' + u.id + ': ' + e.message); }
  }
  return { due: rows.length, sent };
}

module.exports = { on, due, tick, DAYS_LEFT };
