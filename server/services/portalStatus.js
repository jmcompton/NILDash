'use strict';
// ── AN ATHLETE ENTERS THE TRANSFER PORTAL (Dec 23 2026) ─────────────────────
//
// Portal Status on the profile was saved and read by nothing. An athlete in
// the portal kept getting pitches to businesses around the school he had
// left. services/athleteRecord now reads it and makes his hometown the local
// market; this file handles the day it changes: the pitches still waiting for
// the old town leave the queue (and the stock found ahead of time), and his
// open slots fill from his hometown.
//
// Only what is waiting and unsent is touched. A national or social brand does
// not depend on the town and stays. A pitch already sent stays, and so do its
// follow-ups.

const AR = require('./athleteRecord');

const IN_PORTAL = 'in portal';
const LOCAL = new Set(['', 'local', 'local-wide']);

function _market(data) {
  const { resolveSchool } = require('./schoolResolver');
  return AR.resolveAthlete({ data: data || {} }, { schoolLocation: resolveSchool });
}

// Did this save change the town he is pitched in because of the portal?
function changed(before, after) {
  const a = AR.inPortalOf(before || {}), b = AR.inPortalOf(after || {});
  if (!a && !b) return false;
  return _market(before).marketKey !== _market(after).marketKey;
}

// The waiting cards for a town that is not his market now.
async function oldTownCards(pool, agentId, athleteId, marketKey) {
  if (!marketKey) return [];
  const rows = (await pool.query(
    `SELECT id, brand_name, lane, market_key, outreach_log_id FROM outreach_queue
      WHERE athlete_id = $1 AND agent_id = $2 AND state = 'queued' AND sent_at IS NULL ORDER BY slot`, [athleteId, agentId])).rows;
  return rows.filter((r) => LOCAL.has(String(r.lane || '')) && r.market_key && r.market_key !== marketKey);
}

async function clearOldTown(pool, agentId, athleteId, data) {
  const rec = _market(data);
  const out = { market: rec.market, cleared: [], stock: 0 };
  if (!rec.marketKey) return out;
  for (const r of await oldTownCards(pool, agentId, athleteId, rec.marketKey)) {
    let ok = false;
    if (r.outreach_log_id) {
      try { const s = await require('./closer').skipDraft(pool, agentId, r.outreach_log_id); ok = !!(s && s.ok); } catch (_) { ok = false; }
    }
    if (!ok) await pool.query(`UPDATE outreach_queue SET state = 'skipped', updated_at = NOW() WHERE id = $1 AND state = 'queued'`, [r.id]);
    out.cleared.push(r.brand_name);
  }
  await require('./cardReserve').ensureTable(pool);
  out.stock = (await pool.query(
    `UPDATE card_reserve SET dropped_at = NOW(), dropped_why = 'his market moved to his hometown (in the portal)'
      WHERE athlete_id = $1 AND agent_id = $2 AND used_at IS NULL AND dropped_at IS NULL
        AND COALESCE(lane, '') IN ('', 'local', 'local-wide') AND market_key IS NOT NULL AND market_key <> $3`, [athleteId, agentId, rec.marketKey])).rowCount || 0;
  // A saved local Deal Scan is of the old town too.
  await pool.query(`UPDATE athletes SET deal_scan_cache = deal_scan_cache - 'local' WHERE id = $1 AND deal_scan_cache ? 'local'`, [athleteId]).catch(() => {});
  return out;
}

// Clear the old town, then fill the open slots from the new one. fill: false
// skips the search (the next night does it).
async function moved(pool, agentId, athleteId, data, { fill = true, runFill } = {}) {
  const out = await clearOldTown(pool, agentId, athleteId, data);
  console.log(`[portal-status] athlete=${athleteId}: market is ${out.market || 'none'}; ${out.cleared.length} waiting pitch(es) and ${out.stock} in stock for the old town cleared`);
  if (fill) await (runFill || require('./athleteCreate').runOnDemandFill)(agentId, athleteId, { firstFill: true });
  return out;
}

// Admin: set it for one athlete. A hometown must carry its state, or there is
// no town to pitch in.
async function set(pool, athleteId, { inPortal, hometown } = {}) {
  const row = (await pool.query(`SELECT id, agent_id, data FROM athletes WHERE id = $1`, [String(athleteId)])).rows[0];
  if (!row) { const e = new Error('No such athlete'); e.status = 404; throw e; }
  const before = row.data || {};
  const after = { ...before };
  if (hometown !== undefined) after.hometown = String(hometown || '').trim().slice(0, 80);
  if (inPortal === true && !AR.inPortalOf(before)) after.transferReason = IN_PORTAL;
  if (inPortal === false && AR.inPortalOf(before)) after.transferReason = 'not in portal - current player';
  const cs = AR.cityStateFrom(after.hometown);
  if (AR.inPortalOf(after) && !(cs.city && cs.state)) { const e = new Error('An athlete in the portal needs a hometown with its state, like "Detroit, MI".'); e.status = 400; throw e; }
  await pool.query(`UPDATE athletes SET data = data || $2::jsonb WHERE id = $1`, [row.id, JSON.stringify({ hometown: after.hometown || '', transferReason: after.transferReason || '' })]);
  return { id: row.id, agentId: row.agent_id, name: after.name || null, data: after, changed: changed(before, after), market: _market(after).market };
}

// Admin, read only: one agent's roster with the town each athlete is pitched
// in and what is waiting for him.
async function roster(pool, agentId) {
  const rows = (await pool.query(`SELECT id, data FROM athletes WHERE agent_id = $1 ORDER BY created_at ASC`, [String(agentId)])).rows;
  const out = [];
  for (const r of rows) {
    const rec = _market(r.data);
    const q = (await pool.query(`SELECT brand_name, lane, market_key FROM outreach_queue WHERE athlete_id = $1 AND state = 'queued' AND sent_at IS NULL ORDER BY slot`, [r.id])).rows;
    const d = r.data || {};
    out.push({ id: r.id, name: d.name || null, sport: d.sport || null, position: d.position || null, year: d.year || null, school: d.school || null, hometown: d.hometown || null,
      portalStatus: d.transferReason || null, inPortal: rec.inPortal, market: rec.market, over18: d.over18 === undefined ? null : d.over18, hold: !!d.outreachHold,
      waiting: q.map((x) => ({ brand: x.brand_name, lane: x.lane, town: x.market_key })) });
  }
  return out;
}

module.exports = { changed, clearOldTown, oldTownCards, moved, set, roster, IN_PORTAL };
