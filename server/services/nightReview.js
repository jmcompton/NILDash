'use strict';
// ── THE MORNING REVIEW: WHY EACH ATHLETE CAME UP SHORT, AND THE FIX (Dec 18 2026)
//
// JohnMark: "we need it to constantly be learning from itself and fixing its
// mistakes overnight so that we get 5 pitches without our cost going up."
//
// Runs inside the 5:30 email (services/shortOfFive), after the second try.
// For every athlete still holding fewer than five, it reads the night's own
// record and puts the cause in one of a few buckets. The ones the system can
// fix itself are fixed for TONIGHT; the ones only the agent can fix (a
// missing hometown) are listed once, plainly. Every verdict is kept in
// night_review, so the same cause showing up night after night is visible.
//
//   market        the town's businesses ran out (stopped by "every source")
//                 -> the town is rebuilt tonight at the next ring out
//                    (market_pool_schedule.force_build, services/marketPools)
//   school        the school could not be placed and there is no hometown
//                 -> the agent is asked for a hometown or city
//   brand-seats   brand seats no brand could fill
//                 -> the brand library grows by more brands this morning
//   hunter        the night's Hunter allowance ran out first
//                 -> said, with the morning count check beside it
//   time          the athlete ran out of time
//                 -> said (the athlete goes first tonight: fewest cards first)
//   crash         our code failed for the athlete -> said, as our bug
//   paused        three nights with nothing -> said
//
// NIGHT_REVIEW_ON=off turns the fixes off (the verdicts are still written).

const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.NIGHT_REVIEW_ON || 'on').trim());
const LIBRARY_PER_SHORT = 4;     // extra library brands per brand seat left open
const LIBRARY_MAX = 60;

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS night_review (
      run_date DATE NOT NULL, athlete_id TEXT NOT NULL, agent_id TEXT, athlete_name TEXT,
      held INT, cause TEXT NOT NULL, action TEXT, applied BOOLEAN NOT NULL DEFAULT FALSE, detail TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (run_date, athlete_id))`);
  await require('./marketPools').ensureTables(pool);
}

// The cause, from the athlete's entry in outreach_queue_runs.details. Pure.
function causeOf(d, athlete) {
  if (!d) return { cause: 'no-run' };
  if (d.error) return { cause: 'crash', detail: String(d.error).slice(0, 200) };
  if (d.paused) return { cause: 'paused', detail: d.note || null };
  const faults = [].concat(d.nightFaults || []).map((f) => String((f && (f.reason || f.message)) || f || ''));
  const hometown = String((athlete && (athlete.hometown || athlete.city)) || '').trim();
  if (d.noMarket || d.schoolProblem || faults.some((f) => /school-location|could not resolve where/i.test(f))) {
    return { cause: 'school', detail: d.schoolProblem || faults.find((f) => /school/i.test(f)) || 'the school could not be placed', hometown: !!hometown };
  }
  const loop = d.loop || {};
  const mix = loop.mix || {};
  const er = d.emptyReason || null;
  const tried = Array.isArray(d.tried) ? d.tried.length : 0;
  if (loop.stop === 'cache' || faults.some((f) => /credits exhausted|allowance is spent/i.test(f))) return { cause: 'hunter' };
  if (loop.stop === 'time') return { cause: 'time' };
  if (['cost', 'agent-cap', 'share'].includes(loop.stop) || er === 'capped-out') return { cause: 'budget', detail: `stopped by ${loop.stop || er}` };
  if (er === 'our-fault') return { cause: 'crash', detail: (faults[0] || 'lookups failed on our side').slice(0, 200) };
  const brandOpen = Number(mix.backfillUnfilled) || 0;
  if (loop.stop === 'ladder' || er === 'market-exhausted' || er === 'no-pool-for-key' || /worked out/i.test(String(d.note || ''))) {
    return { cause: 'market', brandOpen, hometown: !!hometown, detail: er || null };
  }
  // THE NIGHT DID ITS JOB. Every open seat was filled ("floor"); the athlete
  // reads short at 5:30 only because cards have since been approved or sent
  // (the automatic accounts send overnight). Not a miss, and not fixed.
  if (loop.stop === 'floor' && (Number(d.filled) || 0) > 0) return { cause: 'filled', detail: `${d.filled} placed, every open seat filled` };
  if (er === 'below-bar' || (!loop.stop && d.loop && tried > 0)) return { cause: 'below-bar', brandOpen, detail: `${tried} tried, ${Number(d.filled) || 0} placed; the rest had no verified email or did not fit` };
  if (brandOpen) return { cause: 'brand-seats', brandOpen };
  // No loop record and nothing tried: the agent's night ended before this
  // athlete was reached (the night's clock or money, not the market).
  if (!d.loop && !tried) return { cause: 'not-reached', detail: d.note || 'the night ended before this athlete was tried' };
  return { cause: 'other', detail: `stop ${loop.stop || 'none'}, reason ${er || 'none'}, ${tried} tried${d.note ? ', ' + String(d.note).slice(0, 120) : ''}` };
}

// -> { rows: [{ athleteId, agentId, athlete, agent, held, cause, action, applied }], lines }
async function review(pool, opts = {}) {
  await ensureTable(pool);
  const OQ = require('../jobs/outreachQueue');
  const runDate = opts.runDate || OQ.today(opts.now);
  const apply = opts.apply !== false && ON();
  const runs = (await pool.query(
    `SELECT r.agent_id, u.name AS agent_name, r.details FROM outreach_queue_runs r LEFT JOIN users u ON u.id = r.agent_id
      WHERE r.run_date = $1`, [runDate])).rows;
  // Who is short: the 5:30 email's own list when it is passed (one definition
  // of "holds five", services/shortOfFive.collect); otherwise counted here.
  const held = new Map();
  if (Array.isArray(opts.short)) {
    for (const x of opts.short) if (x && x.athleteId) held.set(x.athleteId, Number(x.verified != null ? x.verified : x.held) || 0);
  } else {
    (await pool.query(
      `SELECT athlete_id, COUNT(*) FILTER (WHERE channel = 'email' AND email_verified)::int AS n
         FROM outreach_queue WHERE state = 'queued' GROUP BY athlete_id`)).rows.forEach((r) => held.set(r.athlete_id, r.n));
  }
  const shortOnly = Array.isArray(opts.short);
  const rows = [];
  for (const run of runs) {
    for (const d of (Array.isArray(run.details) ? run.details : [])) {
      if (!d || !d.athleteId || d.skipped) continue;
      if (shortOnly && !held.has(d.athleteId)) continue;
      const h = held.get(d.athleteId) || 0;
      if (h >= 5) continue;
      const a = (await pool.query(`SELECT id, data, agent_id FROM athletes WHERE id = $1`, [d.athleteId]).catch(() => ({ rows: [] }))).rows[0];
      if (!a) continue;
      const data = a.data || {};
      if (data.outreachHold) continue;          // on hold (transfer portal): not short by design
      const c = causeOf(d, data);
      rows.push({ athleteId: d.athleteId, agentId: run.agent_id, agent: run.agent_name || run.agent_id,
        athlete: d.athleteName || data.name || d.athleteId, held: h, ath: a, ...c, action: null, applied: false });
    }
  }

  // ── THE FIXES ───────────────────────────────────────────────────────────
  let libraryBrands = 0;
  for (const r of rows) {
    if (r.cause === 'market') {
      const key = apply ? await requestMarket(pool, r.ath, `${r.athlete} ran out of businesses on ${runDate}`, opts) : null;
      if (key && key.widest) { r.action = `town already searched at its widest ring (${key.key})`; r.applied = false; }
      else { r.action = key ? `town rebuilt tonight, one ring wider (${key})` : (apply ? 'town rebuild could not be requested' : 'town would be rebuilt one ring wider'); r.applied = !!key; }
      if (!r.hometown) r.ask = 'add a hometown, so the night has a second town to work';
      else if (key && key.widest) r.ours = true;
      if (r.brandOpen) libraryBrands += r.brandOpen * LIBRARY_PER_SHORT;
    } else if (r.cause === 'school') {
      if (r.hometown) { r.action = 'the hometown is used instead of the school (from Dec 18)'; r.applied = true; }
      else { r.action = null; r.ask = "add the athlete's hometown or city: the school could not be placed"; }
    } else if (r.cause === 'brand-seats') {
      libraryBrands += r.brandOpen * LIBRARY_PER_SHORT;
      r.action = 'brand library grows this morning'; r.applied = apply;
    } else if (r.cause === 'hunter') {
      r.action = "tonight's Hunter allowance ran out first (see the count check)";
    } else if (r.cause === 'time') {
      r.action = 'ran out of time; goes first tonight (fewest cards first)';
    } else if (r.cause === 'crash') {
      r.action = 'OUR BUG: the fill failed for this athlete';
    } else if (r.cause === 'budget') {
      r.action = "the night's money for this athlete ran out first";
    } else if (r.cause === 'not-reached') {
      r.action = 'not reached before the night ended; goes first tonight (fewest cards first)';
    } else if (r.cause === 'below-bar') {
      r.action = 'businesses were found but none passed the fit check';
      if (r.brandOpen) libraryBrands += r.brandOpen * LIBRARY_PER_SHORT;
    } else if (r.cause === 'filled') {
      r.action = 'every open seat was filled; cards approved or sent since';
    } else if (r.cause === 'paused') {
      r.action = 'paused after three nights with nothing';
    }
  }
  let built = null;
  if (apply && libraryBrands > 0) {
    const limit = Math.min(LIBRARY_MAX, libraryBrands);
    const B = opts.library || require('./brandLibraryBuilder');
    // In the background: the email does not wait for sixty brands.
    built = { limit };
    Promise.resolve().then(() => B.build(pool, { limit })).then((x) => console.log(`[night-review] brand library +${(x && x.verified) || 0} of ${(x && x.tried) || 0} tried`))
      .catch((e) => console.error('[night-review] library build: ' + e.message));
  }

  for (const r of (opts.record === false ? [] : rows)) {
    await pool.query(
      `INSERT INTO night_review (run_date, athlete_id, agent_id, athlete_name, held, cause, action, applied, detail)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (run_date, athlete_id) DO UPDATE SET held = EXCLUDED.held, cause = EXCLUDED.cause, action = EXCLUDED.action,
         applied = EXCLUDED.applied, detail = EXCLUDED.detail, at = NOW()`,
      [runDate, r.athleteId, r.agentId, r.athlete, r.held, r.cause, r.action, r.applied, r.detail || r.ask || null]).catch(() => {});
  }
  // The same cause three nights running is said as such.
  const repeat = new Map((await pool.query(
    `SELECT athlete_id, cause, COUNT(*)::int n FROM night_review WHERE run_date > $1::date - 3 AND run_date <= $1::date GROUP BY 1, 2`, [runDate])
    .catch(() => ({ rows: [] }))).rows.map((x) => [x.athlete_id + '|' + x.cause, x.n]));
  for (const r of rows) r.nights = repeat.get(r.athleteId + '|' + r.cause) || 1;
  return { runDate, rows, libraryBuild: built, lines: render(rows, built) };
}

// Ask tonight's pool build (services/marketPools) to rebuild this athlete's
// town at the next ring out. -> the market key, or null.
async function requestMarket(pool, athRow, why, opts = {}) {
  try {
    const resolve = opts.resolve || require('../jobs/outreachQueue').localContextFor;
    const ctx = await resolve(athRow);
    const p = (ctx && ctx.profile) || {};
    if (!p.marketKey) return null;
    // Already built at the widest ring: another build buys the same list
    // again from Google. Not flagged; the hometown is the next source.
    const MP = require('./marketPools');
    const s = (await pool.query(`SELECT radius_m FROM market_pool_schedule WHERE market_key = $1`, [p.marketKey])).rows[0];
    if (s && s.radius_m && s.radius_m >= MP.RADII[MP.RADII.length - 1]) return { widest: true, key: p.marketKey };
    await pool.query(
      `INSERT INTO market_pool_schedule (market_key, query, region, force_build, force_why) VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (market_key) DO UPDATE SET force_build = TRUE, force_why = EXCLUDED.force_why`,
      [p.marketKey, p.school || p.market || null, p.market || null, String(why).slice(0, 300)]);
    return p.marketKey;
  } catch (e) { console.error('[night-review] market request: ' + e.message); return null; }
}

function render(rows, built) {
  const done = rows.filter((r) => r.cause === 'filled');
  rows = rows.filter((r) => r.cause !== 'filled');
  if (!rows.length && !done.length) return [];
  const L = [];
  if (done.length) L.push(`NOT SHORT: ${done.length} athlete(s) had every open seat filled last night; their cards were approved or sent since.`);
  if (!rows.length) return L;
  const fixed = rows.filter((r) => r.applied);
  const asks = rows.filter((r) => r.ask);
  const ours = rows.filter((r) => ['crash', 'hunter', 'time', 'budget', 'not-reached', 'below-bar', 'other'].includes(r.cause) || r.ours);
  L.push(`MORNING REVIEW: ${rows.length} athlete(s) under 5. Fixed for tonight: ${fixed.length}. Needs the agent: ${asks.length}. Our side: ${ours.length}.`);
  const by = {};
  for (const r of rows) by[r.cause] = (by[r.cause] || 0) + 1;
  L.push('  Causes: ' + Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') + '.');
  if (built) L.push(`  Brand library: ${built.limit} more brands being looked up this morning for the open brand seats.`);
  for (const r of fixed) L.push(`  FIXED  ${r.athlete} (${r.agent}), ${r.held} of 5: ${r.action}${r.nights >= 3 ? `  [${r.nights} nights in a row]` : ''}`);
  for (const r of asks) L.push(`  ASK    ${r.athlete} (${r.agent}), ${r.held} of 5: ${r.ask}`);
  for (const r of ours) L.push(`  OURS   ${r.athlete} (${r.agent}), ${r.held} of 5: ${r.action}${r.detail ? ' (' + r.detail + ')' : ''}`);
  return L;
}

module.exports = { ON, ensureTable, causeOf, review, requestMarket, render };
