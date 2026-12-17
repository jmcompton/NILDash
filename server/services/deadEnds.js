'use strict';
// ── A BUSINESS NOBODY COULD BE FOUND AT, REMEMBERED 90 DAYS (Dec 17 2026) ────
//
// JohnMark: "Remember, dead ends for 90 days." A local business whose own
// website and Hunter both had nobody who can say yes is not looked at again
// for DEAD_END_DAYS, for any athlete or agency: the night spends its time on
// businesses it can still reach. Keyed by the business's own domain, or by
// its name and town when it has no website.

const DAYS = parseInt(process.env.DEAD_END_DAYS, 10) || 90;

let _ready = null;
function ensureTable(pool) {
  if (!_ready) _ready = pool.query(`CREATE TABLE IF NOT EXISTS business_dead_ends (
      key TEXT PRIMARY KEY, brand_name TEXT, why TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`).catch((e) => { _ready = null; throw e; });
  return _ready;
}

function keyOf({ brand, website, region }) {
  const HF = require('./hunterFirst');
  const d = HF.rootDomainOf(website);
  if (d && !HF.isPlatform(d)) return 'd:' + d;
  const n = String(brand || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const r = String(region || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return n ? `n:${n}|${r}` : null;
}

async function record(pool, cand, why) {
  const k = keyOf(cand);
  if (!k) return false;
  try {
    await ensureTable(pool);
    await pool.query(`INSERT INTO business_dead_ends (key, brand_name, why) VALUES ($1, $2, $3)
      ON CONFLICT (key) DO UPDATE SET why = EXCLUDED.why, at = NOW()`, [k, cand.brand || null, String(why || '').slice(0, 300)]);
    return true;
  } catch (_) { return false; }
}

// null, or why it is passed over.
async function check(pool, cand) {
  const k = keyOf(cand);
  if (!k) return null;
  try {
    await ensureTable(pool);
    const r = (await pool.query(`SELECT why, at FROM business_dead_ends WHERE key = $1 AND at > NOW() - make_interval(days => $2)`, [k, DAYS])).rows[0];
    return r ? `a dead end since ${new Date(r.at).toISOString().slice(0, 10)} (${r.why || 'no contact'})` : null;
  } catch (_) { return null; }
}

module.exports = { DAYS, keyOf, record, check, ensureTable };
