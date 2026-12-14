'use strict';
// ── FIVE READY, ALL DAY (Dec 9 2026) ────────────────────────────────────────
//
// JohnMark: "We also need to always have 5 sourced." The night filled what
// it could, the 5:30 second try filled once more, and after that an athlete
// who was short stayed short until the next night. Approving or skipping a
// pitch in the afternoon left the slot empty too.
//
// Every TICK_MINUTES on weekdays between FROM_HOUR and UNTIL_HOUR Central,
// the keeper looks at every athlete holding fewer than FIVE ready pitches
// and fills the open slots with the same fill the night runs, under every
// rule the night keeps. Accounts we run for the client come first, then
// paying accounts, then the rest.
//
// KEPT CHEAP AND SANE
//   - A few athletes per tick (PER_TICK), one at a time.
//   - An athlete whose last top-up placed nothing rests REST_HOURS: a market
//     with nothing new in it at 10am has nothing new at 10:30 either.
//   - At most MAX_PER_DAY top-ups per athlete per day.
//   - On hold, test athletes and accounts with no connected mailbox are left out.
//   - Never while a fill for that athlete is already running (skipReplace).
//   - Each run is still held to the athlete's paid-lookup cap
//     (jobs/outreachQueue ATHLETE_PAID_CAP).
//
// FIVE_KEEPER_ON: on unless set to 0/off.

// Dec 9 2026: turned off. Its first day ran the contact search all day long,
// about $76 of AI in 8 hours, because the cheap provider was out of credit and
// every call fell back to the expensive one (since removed: services/
// anthropicOff). Dec 11 2026: back ON, under a daily budget (DAILY_USD): once
// the AI and search spend since the keeper's window opened reaches it, the
// keeper stops for the day. FIVE_KEEPER_ON=off still turns it off.
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.FIVE_KEEPER_ON || '').trim());
const DAILY_USD = parseFloat(process.env.FIVE_KEEPER_DAILY_USD) || 4;
const FIVE = 5;
const TICK_MINUTES = parseInt(process.env.FIVE_KEEPER_TICK_MINUTES, 10) || 30;
const FROM_HOUR = parseInt(process.env.FIVE_KEEPER_FROM_HOUR, 10) || 7;
const UNTIL_HOUR = parseInt(process.env.FIVE_KEEPER_UNTIL_HOUR, 10) || 21;
const PER_TICK = parseInt(process.env.FIVE_KEEPER_PER_TICK, 10) || 4;
const REST_HOURS = parseFloat(process.env.FIVE_KEEPER_REST_HOURS) || 3;
const MAX_PER_DAY = parseInt(process.env.FIVE_KEEPER_MAX_PER_DAY, 10) || 4;
const TZ = 'America/Chicago';
const KEEPER_PAID_CAP = parseFloat(process.env.FIVE_KEEPER_PAID_CAP) || 15;

const _last = new Map();     // athleteId -> { at, filled }
const _counts = new Map();   // athleteId|day -> runs
let _busy = false;

function central(ms) {
  const d = new Date(ms == null ? Date.now() : ms);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t) => (parts.find((p) => p.type === t) || {}).value;
  return { hour: Number(g('hour')) % 24, weekday: g('weekday'), day: `${g('year')}-${g('month')}-${g('day')}` };
}
function windowOpen(ms) {
  const c = central(ms);
  if (c.weekday === 'Sat' || c.weekday === 'Sun') return false;
  return c.hour >= FROM_HOUR && c.hour < UNTIL_HOUR;
}

// Who is short right now, in the order they are filled. -> [{ agentId, athleteId, name, ready, rank }]
async function shortList(pool) {
  await require('./autoSend').ensureTables(pool).catch(() => {});
  const rows = (await pool.query(
    `SELECT a.id AS athlete_id, a.agent_id, a.data->>'name' AS name, a.data->>'outreachHold' AS hold,
            u.managed_since, u.subscription_status,
            (SELECT COUNT(*)::int FROM outreach_queue q WHERE q.athlete_id = a.id AND q.state = 'queued'
               AND ((q.channel = 'email' AND q.email_verified) OR q.channel = 'program')) AS ready,
            EXISTS (SELECT 1 FROM email_accounts e WHERE e.user_id = a.agent_id AND COALESCE(e.status, 'active') = 'active') AS mailbox,
            -- AN AUTOMATIC ACCOUNT THAT ALREADY SENT TODAY (Dec 14 2026): what
            -- the day writes now is tomorrow's, and the night writes those.
            -- Topping up after the morning send left pitches sitting in the
            -- account all day; the founder reads 0 waiting as "all went out".
            EXISTS (SELECT 1 FROM auto_send_runs r WHERE r.agent_id = a.agent_id
                     AND r.run_date = (NOW() AT TIME ZONE 'America/Chicago')::date) AS sent_today
       FROM athletes a JOIN users u ON u.id = a.agent_id
      WHERE COALESCE(a.data->>'name', '') !~* '\\mtest\\M'
        -- A team login has no roster of its own (services/teamSeats).
        AND u.role IN ('agent','admin') AND u.archived IS NOT TRUE`)).rows;
  return rows
    .filter((r) => String(r.hold) !== 'true' && r.mailbox && !r.sent_today && Number(r.ready) < FIVE)
    .map((r) => ({ agentId: r.agent_id, athleteId: r.athlete_id, name: r.name, ready: Number(r.ready),
      rank: r.managed_since ? 0 : (r.subscription_status === 'active' ? 1 : 2) }))
    .sort((a, b) => a.rank - b.rank || a.ready - b.ready);
}

// One tick. opts: { now, fill (tests), force }
async function tick(pool, opts = {}) {
  if (!opts.force && !ON()) return { skipped: 'off' };
  if (!opts.force && !windowOpen(opts.now)) return { skipped: 'outside the day window' };
  if (_busy) return { skipped: 'previous tick still running' };
  _busy = true;
  const out = { looked: 0, ran: [], rested: 0 };
  try {
    const now = opts.now == null ? Date.now() : opts.now;
    const day = central(now).day;
    const spentToday = opts.spent ? await opts.spent() : await spentSinceWindow(pool, now);
    if (spentToday >= DAILY_USD) {
      out.budget = { spent: spentToday, cap: DAILY_USD };
      out.skipped = `today's budget is spent ($${spentToday.toFixed(2)} of $${DAILY_USD.toFixed(2)})`;
      return out;
    }
    const list = await shortList(pool);
    out.looked = list.length;
    // A daytime top-up spends less per run than the night: KEEPER_PAID_CAP.
    const fill = opts.fill || ((p, agentId, athleteId) => require('./skipReplace').runNow(p, agentId, athleteId, { paidCap: KEEPER_PAID_CAP }));
    for (const x of list) {
      if (out.ran.length >= (opts.perTick || PER_TICK)) break;
      // The budget is read again before each fill: one tick can spend it.
      if (out.ran.length && (opts.spent ? await opts.spent() : await spentSinceWindow(pool, now)) >= DAILY_USD) { out.budget = { cap: DAILY_USD }; break; }
      const last = _last.get(x.athleteId);
      if (last && last.filled === 0 && now - last.at < REST_HOURS * 3600 * 1000) { out.rested++; continue; }
      const ck = x.athleteId + '|' + day;
      if ((_counts.get(ck) || 0) >= MAX_PER_DAY) { out.rested++; continue; }
      _counts.set(ck, (_counts.get(ck) || 0) + 1);
      let filled = 0;
      try { const r = await fill(pool, x.agentId, x.athleteId); filled = Number(r && r.filled) || 0; }
      catch (e) { console.error(`[five-keeper] ${x.name}: ${e.message}`); }
      _last.set(x.athleteId, { at: Date.now(), filled });
      out.ran.push({ athlete: x.name, had: x.ready, added: filled });
      console.log(`[five-keeper] ${x.name}: had ${x.ready}, added ${filled}`);
    }
    return out;
  } finally { _busy = false; }
}

// AI and web-search spend (services/aiLedger) since FROM_HOUR Central today.
async function spentSinceWindow(pool, now) {
  try {
    const c = central(now);
    const r = (await pool.query(
      `SELECT COALESCE(SUM(est_usd), 0)::float AS usd FROM ai_call_ledger
        WHERE at >= (($1::date + make_interval(hours => $2::int))::timestamp AT TIME ZONE $3)`,
      [c.day, FROM_HOUR, TZ])).rows[0];
    return Number(r && r.usd) || 0;
  } catch (e) {
    // Cannot read the spend: do not spend blind.
    console.error('[five-keeper] budget read failed: ' + e.message);
    return Infinity;
  }
}

function start(pool) {
  const t = setInterval(() => { tick(pool).catch((e) => console.error('[five-keeper] tick failed: ' + e.message)); }, TICK_MINUTES * 60 * 1000);
  if (t.unref) t.unref();
  return t;
}

function _reset() { _last.clear(); _counts.clear(); _busy = false; }

module.exports = { ON, DAILY_USD, spentSinceWindow, tick, start, shortList, windowOpen, central, FIVE, PER_TICK, REST_HOURS, MAX_PER_DAY, _reset };
