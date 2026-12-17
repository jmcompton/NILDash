'use strict';
// ── THE DAY'S ROOM, MAILBOX BY MAILBOX (Dec 16 2026) ────────────────────────
//
// An account with teammates who connected their own email has more than one
// mailbox, each with its own day's limit (services/sendGuard, keyed by who
// sends: the teammate's id, or the owner's). The morning batch, the approve
// and the follow-up pass all sized themselves from the OWNER's limit alone,
// so a team of four sent what one person could. Now each athlete's emails are
// counted against the mailbox they leave from (services/teamSender.sender),
// and the account's room is the sum of its mailboxes'.
//
// An account with no teammate mailbox behaves exactly as before: one sender,
// the owner, with the owner's limit.

const SG = require('./sendGuard');

// Emails already approved and waiting to leave a mailbox today are charged to
// it with charge(athleteId). deps.sender / deps.status / deps.members stand in
// for tests.
async function room(pool, agentId, opts = {}, deps = {}) {
  const TS = require('./teamSender');
  const senderOf = deps.sender || ((athleteId, cache) => TS.sender(pool, agentId, athleteId, cache));
  const statusOf = deps.status || ((sk) => SG.status(pool, sk, opts.now ? { now: opts.now } : {}));
  const cache = new Map();
  const left = new Map();       // sk -> emails this mailbox may still take today
  const info = new Map();       // sk -> status
  const keyCache = new Map();   // athleteId -> sk

  async function ensure(sk) {
    if (left.has(sk)) return;
    const st = await statusOf(sk).catch(() => ({ remaining: 0, blocked: true }));
    left.set(sk, st.blocked ? 0 : Math.max(0, Number(st.remaining) || 0)); info.set(sk, st);
  }
  async function keyOf(athleteId) {
    const k = String(athleteId || '');
    if (keyCache.has(k)) return keyCache.get(k);
    let sk = String(agentId);
    try { const w = await senderOf(athleteId, cache); if (w && w.memberId) sk = String(w.memberId); } catch (_) { /* the owner sends */ }
    keyCache.set(k, sk);
    await ensure(sk);
    return sk;
  }
  // Takes one email's room from the athlete's mailbox; false when it is full.
  async function take(athleteId) {
    const sk = await keyOf(athleteId);
    const n = left.get(sk) || 0;
    if (n < 1) return false;
    left.set(sk, n - 1);
    return true;
  }
  // An email already approved for today: it uses its mailbox's room.
  async function charge(athleteId) {
    const sk = await keyOf(athleteId);
    left.set(sk, Math.max(0, (left.get(sk) || 0) - 1));
  }
  // The room across the account: the owner's mailbox plus every teammate
  // mailbox that can send.
  async function total() {
    await ensure(String(agentId));
    for (const id of (deps.members ? await deps.members() : await liveMembers(pool, agentId))) await ensure(String(id));
    let t = 0; for (const n of left.values()) t += n; return t;
  }
  return { keyOf, take, charge, total, left, info };
}

// Teammates of this account with a mailbox that can send.
async function liveMembers(pool, agentId) {
  const r = await pool.query(
    `SELECT DISTINCT m.id FROM users m JOIN email_accounts e ON e.member_id = m.id
      WHERE m.team_owner_id = $1 AND m.role = 'team_member' AND m.team_removed_at IS NULL
        AND COALESCE(e.status, 'active') <> 'disconnected'`, [String(agentId)]).catch(() => ({ rows: [] }));
  return r.rows.map((x) => x.id);
}

// The athletes of the approved emails waiting to leave today (what the send
// loop will pick up: scheduled, not stopped, due within the day), one row per
// email, so the caller can charge each to its mailbox.
async function pendingToday(pool, agentId) {
  const r = await pool.query(
    `SELECT athlete_id FROM outreach_logs
      WHERE agent_id = $1 AND status = 'approved' AND sent_at IS NULL
        AND cadence_stopped_at IS NULL AND scheduled_send_at IS NOT NULL
        AND scheduled_send_at < NOW() + INTERVAL '18 hours'`, [String(agentId)]).catch(() => ({ rows: [] }));
  return r.rows.map((x) => x.athlete_id);
}

module.exports = { room, liveMembers, pendingToday };
