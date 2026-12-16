'use strict';
// ── A SKIPPED PITCH IS REPLACED THE SAME DAY ────────────────────────────────
//
// JohnMark, Dec 7 2026: "You pulled 3 of Cayden's, but you're not replacing
// them ... We need 5 a day no matter what."
//
// A skip freed the athlete's slot and then nothing happened until the next
// night: skip three of five in the morning and that athlete had two pitches
// for the day. Now a skip (the dashboard, the one-tap link in the email, an
// admin sweep) schedules a top-up for that athlete: the same fill the night
// runs, for the open slots only, under every rule the night keeps (a named
// person, a verified address, nothing already pitched for another of the
// agent's athletes).
//
// HOW IT IS KEPT SANE
//   - WAITS A MOMENT. Several skips in a row are one top-up: the timer starts
//     over on each skip (DELAY_MS).
//   - ONE AT A TIME per athlete, and at most MAX_PER_DAY a day, so a morning
//     of skipping cannot spend without limit.
//   - NEVER IN THE WAY. A failed top-up is logged and the night still runs.

const DELAY_MS = parseInt(process.env.SKIP_REPLACE_DELAY_MS, 10) || 90 * 1000;
const MAX_PER_DAY = parseInt(process.env.SKIP_REPLACE_MAX_PER_DAY, 10) || 4;
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.SKIP_REPLACE_ON == null ? 'on' : process.env.SKIP_REPLACE_ON).trim());

const _timers = new Map();   // athleteId -> timeout
const _running = new Set();  // athleteId
const _again = new Set();    // athleteId skipped while its top-up was running
const _counts = new Map();   // athleteId|day -> runs
const _day = () => new Date().toISOString().slice(0, 10);

// -> { scheduled } | { skipped: reason }
function schedule(pool, agentId, athleteId, deps = {}) {
  if (!ON()) return { skipped: 'off' };
  if (!pool || !agentId || !athleteId) return { skipped: 'no athlete on the skipped pitch' };
  const key = String(athleteId);
  if (_running.has(key)) { _again.add(key); return { scheduled: true, after: 'the top-up already running' }; }
  if (_timers.has(key)) clearTimeout(_timers.get(key));
  const t = setTimeout(() => {
    _timers.delete(key);
    runNow(pool, agentId, athleteId, deps).catch((e) => console.error('[skip-replace] ' + key + ': ' + e.message));
  }, deps.delayMs != null ? deps.delayMs : DELAY_MS);
  if (t.unref) t.unref();
  _timers.set(key, t);
  return { scheduled: true };
}

async function runNow(pool, agentId, athleteId, deps = {}) {
  const key = String(athleteId);
  const ck = key + '|' + _day();
  const n = _counts.get(ck) || 0;
  if (n >= MAX_PER_DAY) { console.log(`[skip-replace] athlete=${key}: ${MAX_PER_DAY} top-ups already today; the night fills the rest`); return { skipped: 'daily limit' }; }
  if (_running.has(key)) { _again.add(key); return { skipped: 'already running' }; }
  _running.add(key); _counts.set(ck, n + 1);
  try {
    const fill = deps.fill || ((p, a, b) => defaultFill(p, a, b, { paidCap: deps.paidCap }));
    const r = await fill(pool, agentId, athleteId);
    console.log(`[skip-replace] athlete=${key}: ${r && r.filled != null ? r.filled : 0} placed after a skip${r && r.reason ? ' (' + r.reason + ')' : ''}`);
    return { ran: true, filled: (r && r.filled) || 0 };
  } finally {
    _running.delete(key);
    if (_again.delete(key)) schedule(pool, agentId, athleteId, deps);
  }
}

// The same fill the admin button and the night run, for one athlete.
async function defaultFill(pool, agentId, athleteId, opts = {}) {
  const job = require('../jobs/outreachQueue');
  const OQ = require('./outreachQueue');
  const qRow = (await job.loadAthletesForQueue(pool, agentId, athleteId))[0];
  if (!qRow) return { filled: 0, reason: 'athlete not found' };
  const agentFirstName = require('./agentName').pitchSignOffName({ name: qRow.agent_name, email: qRow.agent_email, sign_first_name: qRow.agent_sign_first_name });
  if (!agentFirstName) return { filled: 0, reason: 'no agent name to sign with' };
  let lc = {};
  try { lc = (await job.localContextFor(qRow)) || {}; } catch (e) { lc = {}; }
  return job.fillAthlete(pool, {
    agentId: qRow.agent_id, athleteId: qRow.id, athleteName: qRow.name, agentFirstName,
    athleteRow: qRow.data || null, signature: require('./signature').signatureOf(qRow),
    budget: OQ.newBudget(job.CAP_USD), region: lc.region || job.regionForAthlete(qRow), regionFault: lc.fault || null,
    athleteProfile: lc.profile || undefined,
    paidCap: opts.paidCap || undefined,
    // A stock pass (services/cardReserve): cards go to the stock, not the queue.
    reserve: !!opts.reserve,
    onProgress: (m) => console.log('[skip-replace] ' + m),
  });
}

function _reset() { for (const t of _timers.values()) clearTimeout(t); _timers.clear(); _running.clear(); _again.clear(); _counts.clear(); }

module.exports = { schedule, runNow, defaultFill, ON, DELAY_MS, MAX_PER_DAY, _reset };
