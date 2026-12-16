'use strict';
// ── THE STOCK: PITCHES FOUND AHEAD OF TIME (Dec 16 2026) ────────────────────
//
// JohnMark: "its pissing me off that we keep falling short." Each night
// started from zero: find, look up and verify every athlete's five inside a few
// hours on one night's credits. A small town or a thin night meant a short
// athlete the next morning, every time.
//
// Now the night also builds a stock. When an athlete's five are full and the
// night still has credits (the 2:15am sweep, Friday and Saturday nights above
// all, when the slots sit full until Monday), the same fill runs again under
// every rule it keeps, but each finished card goes HERE instead of into the
// queue: no draft, nothing that can send. At the start of every athlete's
// fill, open slots are taken from the stock first, oldest first, and each one
// goes through insertCard's gates again (compliance, the named person, the
// business name) before it becomes a real card and draft.
//
// A stocked card is dropped, never placed, when: it is older than MAX_AGE_DAYS;
// the business or the address has asked us to stop; the athlete already holds
// or was sent a card for that business; or another of the agent's athletes
// holds one for it.

const TARGET = () => Math.max(0, parseInt(process.env.CARD_RESERVE_TARGET, 10) || 5);
const MAX_AGE_DAYS = () => Math.max(1, parseInt(process.env.CARD_RESERVE_MAX_AGE_DAYS, 10) || 21);
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`
    CREATE TABLE IF NOT EXISTS card_reserve (
      id           SERIAL PRIMARY KEY,
      agent_id     TEXT NOT NULL,
      athlete_id   TEXT NOT NULL,
      brand_name   TEXT NOT NULL,
      brand_norm   TEXT NOT NULL,
      lane         TEXT,
      email        TEXT,
      market_key   TEXT,
      card         JSONB NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      used_at      TIMESTAMPTZ,
      used_slot    INT,
      dropped_at   TIMESTAMPTZ,
      dropped_why  TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS uq_card_reserve_live ON card_reserve (athlete_id, brand_norm) WHERE used_at IS NULL AND dropped_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_card_reserve_athlete ON card_reserve (athlete_id) WHERE used_at IS NULL AND dropped_at IS NULL;
  `).then(() => true).catch((e) => { _table = null; console.error('[reserve] table: ' + e.message); throw e; });
  return _table;
}

// A finished card into the stock. -> true when stored.
async function stash(pool, { agentId, athleteId, card, marketKey }) {
  await ensureTable(pool);
  const keep = { ...card };
  for (const k of Object.keys(keep)) if (k.startsWith('_')) delete keep[k];
  const r = await pool.query(
    `INSERT INTO card_reserve (agent_id, athlete_id, brand_name, brand_norm, lane, email, market_key, card)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb) ON CONFLICT DO NOTHING RETURNING id`,
    [String(agentId), String(athleteId), String(card.brandName || ''), norm(card.brandName), card.lane || null,
      card.email ? String(card.email).toLowerCase() : null, card.marketKey || marketKey || null, JSON.stringify(keep)]);
  return (r.rowCount || 0) > 0;
}

// How many live cards the athlete has in stock.
async function count(pool, athleteId) {
  await ensureTable(pool);
  return (await pool.query(`SELECT COUNT(*)::int AS n FROM card_reserve WHERE athlete_id = $1 AND used_at IS NULL AND dropped_at IS NULL`, [String(athleteId)])).rows[0].n;
}
// Business names in stock for the athlete, normalised: never researched again.
async function names(pool, athleteId) {
  await ensureTable(pool);
  return new Set((await pool.query(`SELECT brand_norm FROM card_reserve WHERE athlete_id = $1 AND used_at IS NULL AND dropped_at IS NULL`, [String(athleteId)])).rows.map((r) => r.brand_norm));
}

// Fill open slots from the stock. place(slot, card) -> true when the card was
// written (insertCard). -> { placed: [{slot, brand}], dropped: [{brand, why}] }
async function promote(pool, { agentId, athleteId, slots, place, now }) {
  await ensureTable(pool);
  const out = { placed: [], dropped: [] };
  if (!slots || !slots.length) return out;
  const drop = async (id, brand, why) => {
    await pool.query(`UPDATE card_reserve SET dropped_at = NOW(), dropped_why = $2 WHERE id = $1`, [id, why]);
    out.dropped.push({ brand, why });
  };
  const rows = (await pool.query(
    `SELECT * FROM card_reserve WHERE athlete_id = $1 AND agent_id = $2 AND used_at IS NULL AND dropped_at IS NULL ORDER BY created_at ASC`,
    [String(athleteId), String(agentId)])).rows;
  const S = require('./suppression');
  const free = slots.slice();
  for (const r of rows) {
    if (!free.length) break;
    const ageDays = ((now ? new Date(now).getTime() : Date.now()) - new Date(r.created_at).getTime()) / 86400000;
    if (ageDays > MAX_AGE_DAYS()) { await drop(r.id, r.brand_name, `older than ${MAX_AGE_DAYS()} days`); continue; }
    if (r.email) {
      const sup = await S.isSuppressed(pool, r.email).catch(() => null);
      if (sup && sup.suppressed) { await drop(r.id, r.brand_name, 'the business asked not to be contacted'); continue; }
    }
    const taken = (await pool.query(
      `SELECT athlete_id, state FROM outreach_queue WHERE agent_id = $1 AND LOWER(brand_name) = LOWER($2)
         AND (athlete_id = $3 OR (state = 'queued' OR created_at > NOW() - INTERVAL '30 days')) LIMIT 1`,
      [String(agentId), r.brand_name, String(athleteId)]).catch(() => ({ rows: [] }))).rows[0];
    if (taken) { await drop(r.id, r.brand_name, taken.athlete_id === String(athleteId) ? 'already worked for this athlete' : 'held or pitched for another of the agent\'s athletes'); continue; }
    const slot = free[0];
    const ok = await place(slot, r.card).catch((e) => { console.error(`[reserve] ${r.brand_name}: ${e.message}`); return false; });
    if (!ok) { await drop(r.id, r.brand_name, 'refused by the checks a card passes when it is written'); continue; }
    free.shift();
    await pool.query(`UPDATE card_reserve SET used_at = NOW(), used_slot = $2 WHERE id = $1`, [r.id, slot]);
    out.placed.push({ slot, brand: r.brand_name });
  }
  return out;
}

// Athletes whose stock is under TARGET, fewest first: the sweep's stock rounds.
async function underTarget(pool) {
  await ensureTable(pool);
  const rows = (await pool.query(
    `SELECT a.id AS athlete_id, a.agent_id, a.data->>'name' AS name,
            (SELECT COUNT(*) FROM card_reserve c WHERE c.athlete_id = a.id AND c.used_at IS NULL AND c.dropped_at IS NULL)::int AS stock,
            u.managed_since,
            (SELECT COUNT(*) FROM outreach_queue q WHERE q.athlete_id = a.id AND q.state = 'queued'
               AND q.channel = 'email' AND q.email_verified)::int AS ready
       FROM athletes a JOIN users u ON u.id = a.agent_id
      WHERE u.role IN ('agent','admin') AND u.archived IS NOT TRUE
        AND COALESCE(a.data->>'outreachHold', 'false') <> 'true'
        AND COALESCE(a.data->>'name', '') !~* '\\mtest\\M'
        AND EXISTS (SELECT 1 FROM email_accounts e WHERE e.user_id = a.agent_id AND COALESCE(e.status, 'active') = 'active')
        AND (u.managed_since IS NOT NULL OR EXISTS (SELECT 1 FROM outreach_queue_runs n
               WHERE n.agent_id = a.agent_id AND n.run_date > CURRENT_DATE - 8 AND n.filled > 0))`)).rows;
  // Only an athlete whose five are full: one still short is the sweep's, and a
  // market that could not fill tonight would not fill a stock either.
  return rows.filter((r) => r.stock < TARGET() && r.ready >= 5)
    .map((r) => ({ agentId: r.agent_id, athleteId: r.athlete_id, name: r.name, stock: r.stock, rank: r.managed_since ? 0 : 1 }))
    .sort((a, b) => a.rank - b.rank || a.stock - b.stock);
}

module.exports = { ensureTable, stash, count, names, promote, underTarget, TARGET, MAX_AGE_DAYS, norm };
