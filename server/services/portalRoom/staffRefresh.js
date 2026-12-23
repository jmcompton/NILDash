'use strict';
// ── KEEPING THE CONTACT BOOK CURRENT ────────────────────────────────────────
//
// The Portal Room's contact book (contacts.js) reads program_staff, built
// from each school's own football staff page. Before Dec 2026 that table was
// only rebuilt by hand (server/jobs/programMapPilot.js), so after the 2026-27
// coaching carousel it still named fired head coaches and their staffs.
//
// Now, once a night (11pm to 1am Central), a slice of FBS schools is re-read:
//   1. schools with a head coaching change on file (coachingChanges) whose
//      staff was last read more than CHANGED_DAYS ago, first, because a new
//      head coach replaces most of the staff within weeks;
//   2. then every other school, the longest unread first, so all of FBS is
//      re-read about every two weeks.
// A read that comes back thin (fewer than MIN_RECORDS current people) never
// replaces what is on file: a page that failed to load is not a staff that
// left. Every attempt is logged in portal_staff_refresh with its time, so the
// contact book can say when the staff page was last checked.
//
// Off with PORTAL_STAFF_REFRESH=off.

const Schools = require('./schools');
const Coaching = require('./coachingChanges');

const SLICE = 20;          // schools a night
const CHANGED_DAYS = 3;    // a school with a new head coach is re-read this often
const MIN_RECORDS = 4;     // fewer current people than this: keep what is on file
const START_HOUR = 23, END_HOUR = 1;   // Central

const on = () => String(process.env.PORTAL_STAFF_REFRESH || '').toLowerCase() !== 'off';
const centralHour = (now) => parseInt(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23' }).format(now), 10);
const centralDay = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(now);
const inWindow = (now) => { const h = centralHour(now); return h >= START_HOUR || h < END_HOUR; };

let _ready = null;
function ensureTables(pool) {
  if (!_ready) {
    _ready = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS portal_staff_refresh (
        school TEXT PRIMARY KEY, refreshed_at TIMESTAMPTZ, attempted_at TIMESTAMPTZ,
        records INT, kept_old BOOLEAN DEFAULT FALSE, error TEXT)`);
      await pool.query(`CREATE TABLE IF NOT EXISTS portal_staff_refresh_runs (run_date DATE PRIMARY KEY, started_at TIMESTAMPTZ DEFAULT NOW(), summary JSONB)`);
    })().catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

// Which schools tonight, in order.
async function plan(pool, { now = new Date(), slice = SLICE } = {}) {
  await ensureTables(pool);
  const last = new Map((await pool.query(`SELECT school, attempted_at FROM portal_staff_refresh`)).rows
    .map((r) => [r.school, r.attempted_at ? new Date(r.attempted_at).getTime() : 0]));
  const changes = await Coaching.load(pool, { now });
  const ageDays = (s) => (now.getTime() - (last.get(s) || 0)) / 86400000;
  const changed = [...changes.keys()].filter((s) => ageDays(s) >= CHANGED_DAYS).sort((a, b) => (last.get(a) || 0) - (last.get(b) || 0));
  const rest = Schools.all().map((x) => x.name).filter((s) => !changes.has(s)).sort((a, b) => (last.get(a) || 0) - (last.get(b) || 0));
  return [...changed, ...rest].slice(0, slice);
}

// Re-read one school's staff page and save it, unless the read came back thin.
async function refreshOne(pool, store, school, { programMap = require('../programMap') } = {}) {
  await ensureTables(pool);
  let records = [], contacts = null, err = null;
  try {
    const built = await programMap.buildProgram(school, null, store, { sport: 'football', pageOnly: (Schools.info(school) || {}).level === 'FCS' });
    records = built.records || [];
    contacts = built.contacts || null;
  } catch (e) { err = e.message; }
  const current = records.filter((r) => (r.status || 'current') === 'current').length;
  const keep = !!err || current < MIN_RECORDS;
  if (!keep) {
    await store.saveProgramStaff(school, records, 'football');
    if (contacts && store.saveProgramContact) await store.saveProgramContact(school, contacts, 'football').catch(() => {});
  }
  await pool.query(`INSERT INTO portal_staff_refresh (school, refreshed_at, attempted_at, records, kept_old, error)
    VALUES ($1, ${keep ? 'NULL' : 'NOW()'}, NOW(), $2, $3, $4)
    ON CONFLICT (school) DO UPDATE SET attempted_at = NOW(), records = EXCLUDED.records, kept_old = EXCLUDED.kept_old, error = EXCLUDED.error,
      refreshed_at = COALESCE(EXCLUDED.refreshed_at, portal_staff_refresh.refreshed_at)`,
  [school, current, keep, err ? String(err).slice(0, 300) : (keep ? `only ${current} current people read; kept what was on file` : null)]);
  return { school, records: current, keptOld: keep, error: err };
}

// One night's run, claimed by date so a restart cannot run it twice.
async function tick(pool, store, { now = new Date(), programMap } = {}) {
  if (!on()) return { skipped: 'PORTAL_STAFF_REFRESH is off' };
  if (!inWindow(now)) return { skipped: 'outside the window' };
  await ensureTables(pool);
  const day = centralDay(now);
  const claim = await pool.query(`INSERT INTO portal_staff_refresh_runs (run_date) VALUES ($1) ON CONFLICT DO NOTHING RETURNING run_date`, [day]);
  if (!claim.rowCount) return { skipped: 'already ran tonight' };
  const schools = await plan(pool, { now });
  const results = [];
  for (const s of schools) {
    results.push(await refreshOne(pool, store, s, { programMap }));
  }
  const summary = { schools: results.length, refreshed: results.filter((r) => !r.keptOld).length, kept: results.filter((r) => r.keptOld).map((r) => r.school) };
  await pool.query(`UPDATE portal_staff_refresh_runs SET summary = $2 WHERE run_date = $1`, [day, JSON.stringify(summary)]);
  console.log(`[portal] staff refresh: ${summary.refreshed}/${summary.schools} re-read${summary.kept.length ? `, kept old for ${summary.kept.join(', ')}` : ''}`);
  return { ...summary, results };
}

// When this school's staff page was last read into the book, or null.
async function checkedAt(pool, school) {
  try {
    await ensureTables(pool);
    const r = await pool.query(`SELECT refreshed_at FROM portal_staff_refresh WHERE school = $1`, [school]);
    return r.rows[0] && r.rows[0].refreshed_at ? new Date(r.rows[0].refreshed_at).toISOString() : null;
  } catch (_) { return null; }
}

module.exports = { on, plan, refreshOne, tick, checkedAt, ensureTables, inWindow, SLICE, CHANGED_DAYS, MIN_RECORDS };
