'use strict';
// ── WHAT IS KNOWN ABOUT REACHING A BRAND (Dec 7 2026) ───────────────────────
//
// JohnMark: "we really need to make sure the database is really smart, can
// learn off itself."
//
// The night learned nothing from trying a brand. AG1 was researched for one
// athlete after another and failed the same way each time (its mail server
// accepts every address, so nobody's address can be confirmed); a brand whose
// partnerships lead DID verify was forgotten the moment the card was placed.
//
// Now every brand tried in the brand lanes leaves a row:
//   verified      a named marketing or partnerships person's address verified
//   catch_all     the domain accepts every address: nobody can be confirmed
//   unverifiable  a person was found, no address would verify
//   no_contact    no named person could be found at all
//
// WHO USES IT
//   - the brand picker is not asked for (and never offered) a brand that could
//     not be reached in the last UNREACHABLE_DAYS days, for ANY athlete: how a
//     brand is reached is a fact about the brand, not about the agent;
//   - the picker is shown the brands known to be reachable, to choose from
//     first when they fit the athlete. The one-brand-per-agent rule still
//     decides who may be pitched it.
//
// Best effort everywhere: a failed write or read never stops a fill.

const UNREACHABLE_DAYS = parseInt(process.env.BRAND_REACH_UNREACHABLE_DAYS, 10) || 30;
const REACHABLE_DAYS = parseInt(process.env.BRAND_REACH_REACHABLE_DAYS, 10) || 90;
const STATUSES = ['verified', 'catch_all', 'unverifiable', 'no_contact'];
const key = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`CREATE TABLE IF NOT EXISTS brand_reach (
      brand_key TEXT PRIMARY KEY, brand_name TEXT NOT NULL, domain TEXT, status TEXT NOT NULL,
      why TEXT, contact_title TEXT, tries INTEGER NOT NULL DEFAULT 1,
      first_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    .catch((e) => { _table = null; throw e; });
  return _table;
}

// What a refusal from the brand's contact step says about the brand itself.
function statusFromWhy(why) {
  const w = String(why || '');
  if (/catch-all/i.test(w)) return 'catch_all';
  if (/no contact name found/i.test(w)) return 'no_contact';
  if (/no verified address|none verified|no format verified|no other named/i.test(w)) return 'unverifiable';
  return null;       // a title refusal, a fault on our side: says nothing lasting about the brand
}

async function record(pool, { brand, domain, status, why, title } = {}) {
  try {
    const k = key(brand);
    if (!pool || !k || !STATUSES.includes(status)) return { ok: false };
    await ensureTable(pool);
    // A brand once verified is not downgraded by one bad night: only a later
    // 'verified' refreshes it, and a failure leaves it to age out.
    await pool.query(
      `INSERT INTO brand_reach (brand_key, brand_name, domain, status, why, contact_title)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (brand_key) DO UPDATE SET
         tries = brand_reach.tries + 1,
         domain = COALESCE(EXCLUDED.domain, brand_reach.domain),
         status = CASE WHEN brand_reach.status = 'verified' AND EXCLUDED.status <> 'verified'
                        AND brand_reach.checked_at > NOW() - INTERVAL '${REACHABLE_DAYS} days' THEN brand_reach.status ELSE EXCLUDED.status END,
         why = CASE WHEN brand_reach.status = 'verified' AND EXCLUDED.status <> 'verified'
                     AND brand_reach.checked_at > NOW() - INTERVAL '${REACHABLE_DAYS} days' THEN brand_reach.why ELSE EXCLUDED.why END,
         contact_title = COALESCE(EXCLUDED.contact_title, brand_reach.contact_title),
         checked_at = CASE WHEN brand_reach.status = 'verified' AND EXCLUDED.status <> 'verified'
                            AND brand_reach.checked_at > NOW() - INTERVAL '${REACHABLE_DAYS} days' THEN brand_reach.checked_at ELSE NOW() END`,
      [k, String(brand).slice(0, 120), domain ? String(domain).toLowerCase().slice(0, 120) : null, status, why ? String(why).slice(0, 300) : null, title ? String(title).slice(0, 120) : null]);
    return { ok: true };
  } catch (e) { console.error('[brand-reach] record:', e.message); return { ok: false }; }
}

// Brand names not worth another try yet.
async function unreachable(pool) {
  try {
    await ensureTable(pool);
    return (await pool.query(
      `SELECT brand_name FROM brand_reach WHERE status <> 'verified' AND checked_at > NOW() - ($1 || ' days')::interval`, [String(UNREACHABLE_DAYS)])).rows.map((r) => r.brand_name);
  } catch (e) { console.error('[brand-reach] unreachable:', e.message); return []; }
}

// Brand names with a confirmed marketing or partnerships contact, newest first.
async function reachable(pool, { limit = 60 } = {}) {
  try {
    await ensureTable(pool);
    return (await pool.query(
      `SELECT brand_name FROM brand_reach WHERE status = 'verified' AND checked_at > NOW() - ($1 || ' days')::interval
        ORDER BY checked_at DESC LIMIT $2`, [String(REACHABLE_DAYS), limit])).rows.map((r) => r.brand_name);
  } catch (e) { console.error('[brand-reach] reachable:', e.message); return []; }
}

async function summary(pool) {
  try {
    await ensureTable(pool);
    const r = (await pool.query(`SELECT status, COUNT(*)::int AS n FROM brand_reach GROUP BY status`)).rows;
    const out = { verified: 0, catch_all: 0, unverifiable: 0, no_contact: 0 };
    for (const x of r) out[x.status] = x.n;
    return out;
  } catch (e) { return { error: e.message }; }
}

module.exports = { ensureTable, record, unreachable, reachable, summary, statusFromWhy, key, STATUSES, UNREACHABLE_DAYS, REACHABLE_DAYS };
