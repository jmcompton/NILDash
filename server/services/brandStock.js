'use strict';
// ── THE STOCK GAUGE: HOW MANY DAYS OF BRANDS EACH AGENT HAS LEFT (Dec 21 2026)
//
// JohnMark: "what i want is there to be 5 brands every morning." The top-up
// before morning (jobs/outreachQueue topUp) fills open seats from the brand
// library, and an agent may use a brand once (one brand per agent). So a big
// roster uses the list up faster than a small one, and the morning an agent
// runs out is the morning the promise breaks.
//
// For each agent the night fills: the reachable brands that agent has not
// used, over what the roster could take from the list in a day. Under
// LOW_DAYS days is LOW: the watchdog emails it (services/watchdog) and the
// daily build tries more brands that day (services/brandLibraryBuilder).
// No AI, no lookups: two database reads.

const PER_ATHLETE_DAY = parseFloat(process.env.BRAND_STOCK_PER_ATHLETE) || 2;   // seats a day the list may have to fill
const LOW_DAYS = parseInt(process.env.BRAND_STOCK_LOW_DAYS, 10) || 10;

// -> { total, low: [...], agents: [{ agentId, name, athletes, unused, perDay, days, low }] }
async function gauge(pool) {
  await require('./brandLibraryBuilder').ensureTable(pool);
  await require('./managedClients').ensureColumns(pool).catch(() => {});
  const total = (await pool.query(`SELECT COUNT(*)::int AS n FROM brand_library WHERE status = 'verified' AND COALESCE(email, '') <> ''`)).rows[0].n;
  const rows = (await pool.query(
    `SELECT u.id, u.name,
            (SELECT COUNT(*)::int FROM athletes a WHERE a.agent_id = u.id AND COALESCE(a.data->>'outreachHold', 'false') <> 'true') AS athletes,
            (SELECT COUNT(*)::int FROM brand_library b WHERE b.status = 'verified' AND COALESCE(b.email, '') <> ''
                AND NOT EXISTS (SELECT 1 FROM outreach_queue m WHERE m.agent_id = u.id
                      AND regexp_replace(lower(m.brand_name), '[^a-z0-9]', '', 'g') = b.brand_key)) AS unused
       FROM users u
      WHERE u.role IN ('agent','admin') AND u.archived IS NOT TRUE
        AND EXISTS (SELECT 1 FROM email_accounts e WHERE e.user_id = u.id AND COALESCE(e.status, 'active') = 'active')
        AND (u.managed_since IS NOT NULL OR EXISTS (SELECT 1 FROM outreach_queue_runs n
               WHERE n.agent_id = u.id AND n.run_date > CURRENT_DATE - 8 AND n.filled > 0))`)).rows;
  const agents = rows.filter((r) => r.athletes > 0).map((r) => {
    const perDay = Math.max(1, Math.ceil(r.athletes * PER_ATHLETE_DAY));
    const days = Math.floor(r.unused / perDay);
    return { agentId: r.id, name: r.name || r.id, athletes: r.athletes, unused: r.unused, perDay, days, low: days < LOW_DAYS };
  }).sort((a, b) => a.days - b.days);
  return { total, lowDays: LOW_DAYS, low: agents.filter((a) => a.low), agents };
}

// One line each, for the email and the morning report.
function lines(g) {
  if (!g || !g.agents.length) return ['Brand stock: no agent to measure.'];
  const L = [`Brand stock: ${g.total} reachable brands on the list.`];
  for (const a of g.agents) L.push(`  ${a.low ? 'LOW ' : '    '}${a.name}: ${a.days} day(s) left (${a.unused} unused brands, ${a.athletes} athlete(s))`);
  return L;
}

module.exports = { gauge, lines, LOW_DAYS, PER_ATHLETE_DAY };
