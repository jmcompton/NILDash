'use strict';
// ── FIVE READY, ALL DAY (Dec 9 2026) ────────────────────────────────────────
//
// JohnMark: "We also need to always have 5 sourced." The night filled what
// it could, the 5:30 second try filled once more, and after that an athlete
// who was short stayed short until the next night. Approving or skipping a
// pitch in the afternoon left the slot empty too.
//
// (Dec 14 2026: overnight only, see OVERNIGHT ONLY below.) Every TICK_MINUTES,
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
// ── OVERNIGHT ONLY (Dec 14 2026) ────────────────────────────────────────────
// JohnMark: "we dont want a daytime top up we want this all done overnight."
// The night's first pass (jobs/outreachQueue, 1am Central) took 1h13m on Dec
// 14 and left athletes short with three hours of the window unused. The keeper
// now runs in that time: from NIGHT_FROM to NIGHT_UNTIL Central, after an
// agent's first pass has finished, every athlete still under five gets
// another fill, NIGHT_CONC at a time, round after round, until they reach five,
// a fill finds nothing (that market is done for the night), MAX_PER_DAY fills,
// the budget, or the window closes. Nothing runs in the day.
const TICK_MINUTES = parseInt(process.env.FIVE_KEEPER_TICK_MINUTES, 10) || 15;
const NIGHT_FROM_MIN = parseInt(process.env.FIVE_KEEPER_NIGHT_FROM_MIN, 10) || (2 * 60 + 15);   // 2:15am Central
const NIGHT_UNTIL_MIN = parseInt(process.env.FIVE_KEEPER_NIGHT_UNTIL_MIN, 10) || (5 * 60);      // 5:00am Central
const NIGHT_CONC = parseInt(process.env.FIVE_KEEPER_NIGHT_CONC, 10) || 3;
const FROM_HOUR = Math.floor(NIGHT_FROM_MIN / 60);
const PER_TICK = parseInt(process.env.FIVE_KEEPER_PER_TICK, 10) || 1000;
const REST_HOURS = parseFloat(process.env.FIVE_KEEPER_REST_HOURS) || 3;
const MAX_PER_DAY = parseInt(process.env.FIVE_KEEPER_MAX_PER_DAY, 10) || 4;   // fills per athlete per night
const TZ = 'America/Chicago';
const KEEPER_PAID_CAP = parseFloat(process.env.FIVE_KEEPER_PAID_CAP) || 15;

const _last = new Map();     // athleteId -> { at, filled }
const _counts = new Map();   // athleteId|day -> runs
let _busy = false;

function central(ms) {
  const d = new Date(ms == null ? Date.now() : ms);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: '2-digit', hour12: false, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const g = (t) => (parts.find((p) => p.type === t) || {}).value;
  const minute = Number(new Intl.DateTimeFormat('en-US', { timeZone: TZ, minute: '2-digit' }).format(d)) || 0;
  return { hour: Number(g('hour')) % 24, minute, weekday: g('weekday'), day: `${g('year')}-${g('month')}-${g('day')}` };
}
function windowOpen(ms) {
  const c = central(ms);
  const m = c.hour * 60 + c.minute;
  return m >= NIGHT_FROM_MIN && m < NIGHT_UNTIL_MIN;
}

// Who is short right now, in the order they are filled. -> [{ agentId, athleteId, name, ready, rank }]
async function shortList(pool, { runDate } = {}) {
  await require('./autoSend').ensureTables(pool).catch(() => {});
  const day = runDate || central().day;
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
                     AND r.run_date = (NOW() AT TIME ZONE 'America/Chicago')::date) AS sent_today,
            -- The agent's first pass tonight has finished (or there is nothing
            -- to wait for: no night row at all means the night skipped them).
            EXISTS (SELECT 1 FROM outreach_queue_runs n WHERE n.agent_id = a.agent_id AND n.run_date = $1::date
                     AND n.finished_at IS NOT NULL) AS first_pass_done
       FROM athletes a JOIN users u ON u.id = a.agent_id
      WHERE COALESCE(a.data->>'name', '') !~* '\\mtest\\M'
        -- A team login has no roster of its own (services/teamSeats).
        AND u.role IN ('agent','admin') AND u.archived IS NOT TRUE`, [day])).rows;
  return rows
    .filter((r) => String(r.hold) !== 'true' && r.mailbox && !r.sent_today && r.first_pass_done && Number(r.ready) < FIVE)
    .map((r) => ({ agentId: r.agent_id, athleteId: r.athlete_id, name: r.name, ready: Number(r.ready),
      rank: r.managed_since ? 0 : (r.subscription_status === 'active' ? 1 : 2) }))
    .sort((a, b) => a.rank - b.rank || a.ready - b.ready);
}

// One tick: the night sweep. opts: { now, fill, spent, force, perTick, maxRounds } (tests)
async function tick(pool, opts = {}) {
  if (!opts.force && !ON()) return { skipped: 'off' };
  if (!opts.force && !windowOpen(opts.now)) return { skipped: 'outside the night window' };
  if (_busy) return { skipped: 'previous tick still running' };
  _busy = true;
  let paced = null;
  const out = { looked: 0, ran: [], rested: 0, rounds: 0 };
  try {
    const nowOf = () => (opts.now == null ? Date.now() : opts.now);
    const day = central(nowOf()).day;
    const spent = async () => (opts.spent ? opts.spent() : spentSinceWindow(pool, nowOf()));
    const spentNow = await spent();
    if (spentNow >= DAILY_USD) {
      out.budget = { spent: spentNow, cap: DAILY_USD };
      out.skipped = `tonight's budget is spent ($${spentNow.toFixed(2)} of $${DAILY_USD.toFixed(2)})`;
      return out;
    }
    // A night top-up spends less per run than the first pass: KEEPER_PAID_CAP.
    const fill = opts.fill || ((p, agentId, athleteId) => require('./skipReplace').runNow(p, agentId, athleteId, { paidCap: KEEPER_PAID_CAP }));
    const conc = Math.max(1, opts.conc || NIGHT_CONC);
    // TONIGHT'S HUNTER CREDITS (Dec 16 2026): the sweep spends from the same
    // night as the first pass, what is left of it, split among the athletes in
    // each round (services/hunterPace). Before this the sweep ran outside the
    // night and Hunter was not paced at all.
    const HP = require('./hunterPace');
    paced = HP.ON() && !opts.fill ? await HP.beginNight(pool, { runDate: day }).catch((e) => { console.error('[five-keeper] Hunter pace: ' + e.message); return null; }) : null;
    const maxRounds = opts.maxRounds || 1000;
    const limit = opts.perTick || PER_TICK;
    // Round after round: everyone still short and still finding, a few at a time.
    while (out.rounds < maxRounds && out.ran.length < limit) {
      if (!opts.force && !windowOpen(opts.now)) { out.closed = true; break; }
      if (out.ran.length && (await spent()) >= DAILY_USD) { out.budget = { cap: DAILY_USD }; break; }
      // THE NIGHT'S AI CEILING (services/nightCap, Dec 17 2026), across every agent.
      if (!opts.spent) { const nc = await require('./nightCap').over(pool); if (nc) { out.budget = { why: nc }; break; } }
      const list = await shortList(pool, { runDate: day });
      if (!out.rounds) out.looked = list.length;
      const pick = [];
      for (const x of list) {
        if (pick.length >= conc || out.ran.length + pick.length >= limit) break;
        const last = _last.get(x.athleteId);
        // A fill that found nothing tonight: that market is done until tomorrow night.
        if (last && last.day === day && last.filled === 0) { if (!out.rounds) out.rested++; continue; }
        const ck = x.athleteId + '|' + day;
        if ((_counts.get(ck) || 0) >= MAX_PER_DAY) { if (!out.rounds) out.rested++; continue; }
        pick.push(x);
      }
      if (!pick.length) {
        // EVERYONE WHO CAN BE FILLED IS FILLED: BUILD THE STOCK (services/
        // cardReserve, Dec 16 2026). What is left of tonight's credits goes to
        // cards found ahead of time for athletes whose five are full, fewest
        // in stock first, STOCK_PASSES per athlete per night.
        const stock = (opts.noStock || (opts.fill && !opts.stockFill)) ? [] : await stockPicks(pool, day, conc, opts);
        if (!stock.length) break;
        out.rounds++;
        if (paced) require('./hunterPace').setSweep(stock.length);
        await Promise.all(stock.map(async (x) => {
          const sk = 'stock|' + x.athleteId + '|' + day;
          _counts.set(sk, (_counts.get(sk) || 0) + 1);
          let filled = 0;
          try {
            const run = opts.stockFill || ((p, a, b) => require('./skipReplace').defaultFill(p, a, b, { paidCap: KEEPER_PAID_CAP, reserve: true }));
            const r = await require('./hunterPace').forAthlete(paced ? x.athleteId : null, () => run(pool, x.agentId, x.athleteId), { sweep: true });
            filled = Number(r && r.filled) || 0;
          } catch (e) { console.error(`[five-keeper] stock ${x.name}: ${e.message}`); }
          _last.set('stock|' + x.athleteId, { day, filled });
          out.ran.push({ athlete: x.name, had: x.stock, added: filled, stock: true });
          console.log(`[five-keeper] night: ${x.name} stock had ${x.stock}, added ${filled}`);
        }));
        continue;
      }
      out.rounds++;
      if (paced) require('./hunterPace').setSweep(pick.length);
      await Promise.all(pick.map(async (x) => {
        const ck = x.athleteId + '|' + day;
        _counts.set(ck, (_counts.get(ck) || 0) + 1);
        let filled = 0;
        try { const r = await require('./hunterPace').forAthlete(paced ? x.athleteId : null, () => fill(pool, x.agentId, x.athleteId), { sweep: true }); filled = Number(r && r.filled) || 0; }
        catch (e) { console.error(`[five-keeper] ${x.name}: ${e.message}`); }
        _last.set(x.athleteId, { at: Date.now(), filled, day });
        out.ran.push({ athlete: x.name, had: x.ready, added: filled });
        console.log(`[five-keeper] night: ${x.name} had ${x.ready}, added ${filled}`);
      }));
    }
    return out;
  } finally {
    _busy = false;
    if (paced) await require('./hunterPace').endNight(pool, { check: false }).catch((e) => console.error('[five-keeper] Hunter pace end: ' + e.message));
  }
}

// Athletes to stock this round: five full, stock under target, not stocked
// STOCK_PASSES times tonight, and not one whose last stock pass tonight found nothing.
const STOCK_PASSES = parseInt(process.env.FIVE_KEEPER_STOCK_PASSES, 10) || 2;
async function stockPicks(pool, day, conc, opts = {}) {
  const list = opts.stockList ? await opts.stockList() : await require('./cardReserve').underTarget(pool).catch((e) => { console.error('[five-keeper] stock list: ' + e.message); return []; });
  const pick = [];
  for (const x of list) {
    if (pick.length >= conc) break;
    if ((_counts.get('stock|' + x.athleteId + '|' + day) || 0) >= STOCK_PASSES) continue;
    const last = _last.get('stock|' + x.athleteId);
    if (last && last.day === day && last.filled === 0) continue;
    pick.push(x);
  }
  return pick;
}

// AI and web-search spend (services/aiLedger) since FROM_HOUR Central today.
async function spentSinceWindow(pool, now) {
  try {
    const c = central(now);
    const r = (await pool.query(
      `SELECT COALESCE(SUM(est_usd), 0)::float AS usd FROM ai_call_ledger
        WHERE at >= (($1::date + make_interval(mins => $2::int))::timestamp AT TIME ZONE $3)`,
      [c.day, NIGHT_FROM_MIN, TZ])).rows[0];
    return Number(r && r.usd) || 0;
  } catch (e) {
    // Cannot read the spend: do not spend blind.
    console.error('[five-keeper] budget read failed: ' + e.message);
    return Infinity;
  }
}

function start(pool) {
  const t = setInterval(() => { if (require('./holidayBreak').nightOff()) return; tick(pool).catch((e) => console.error('[five-keeper] tick failed: ' + e.message)); }, TICK_MINUTES * 60 * 1000);
  if (t.unref) t.unref();
  return t;
}

function _reset() { _last.clear(); _counts.clear(); _busy = false; }

module.exports = { NIGHT_FROM_MIN, NIGHT_UNTIL_MIN, NIGHT_CONC, ON, DAILY_USD, spentSinceWindow, tick, start, shortList, windowOpen, central, FIVE, PER_TICK, REST_HOURS, MAX_PER_DAY, _reset };
