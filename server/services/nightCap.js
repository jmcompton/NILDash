'use strict';
// ── ONE HARD CEILING ON THE NIGHT'S AI SPEND (Dec 17 2026) ──────────────────
//
// The night of Dec 16-17 ran DeepSeek dry: 11,286 calls, $9.17 by the ledger's
// list-price estimate (about $13 on DeepSeek's own bill), 88% of it the
// contact ladder searching the web for owners. Each agent had its own budget,
// and nothing added them up. This does: every model call is already in
// ai_call_ledger, so the night's total is one SUM, and once it passes the
// ceiling the night stops spending: no new lookup, no discovery, no sweep.
// Pitches already found still go out.
//
// NIGHT_AI_CAP_USD (default 2.50, the ledger's estimate, which reads low
// against DeepSeek's bill: about $3.50 billed). The window opens at 6 pm
// Central the evening before the run, so a daytime rewrite does not count
// against the night.

const TZ = 'America/Chicago';
const CAP = () => {
  const v = parseFloat(process.env.NIGHT_AI_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : 2.5;
};
const FRESH_MS = 30 * 1000;
let _memo = { at: 0, usd: 0 };

// The start of tonight's window: 6 pm Central of the evening this run began.
function windowStart(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour) % 24;
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  // Before 6 pm: the window opened 6 pm yesterday. From 6 pm: tonight's.
  return { day, back: hour < 18 };
}

async function spent(pool, now = new Date(), deps = {}) {
  if (deps.spent) return deps.spent();
  if (Date.now() - _memo.at < FRESH_MS) return _memo.usd;
  const w = windowStart(now);
  try {
    const r = (await pool.query(
      `SELECT COALESCE(SUM(est_usd), 0)::float AS usd FROM ai_call_ledger
        WHERE at >= ((($1::date - CASE WHEN $2 THEN 1 ELSE 0 END) + TIME '18:00')::timestamp AT TIME ZONE $3)`,
      [w.day, w.back, TZ])).rows[0];
    _memo = { at: Date.now(), usd: Number(r && r.usd) || 0 };
    return _memo.usd;
  } catch (e) {
    console.error('[night-cap] spend read failed: ' + e.message);
    return _memo.usd;          // the last known figure; a read error does not stop the night
  }
}

// null while there is room; the reason once the ceiling is reached.
async function over(pool, now, deps) {
  const usd = await spent(pool, now, deps);
  const cap = CAP();
  return usd >= cap ? `tonight's AI ceiling is reached ($${usd.toFixed(2)} of $${cap.toFixed(2)})` : null;
}

module.exports = { CAP, spent, over, windowStart, _reset: () => { _memo = { at: 0, usd: 0 }; } };
