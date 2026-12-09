'use strict';
// ── THE CLIENT VIEW (Dec 9 2026) ─────────────────────────────────────────────
//
// What an athlete sees when their agent invites them. Before this, an invited
// athlete landed in the agent app in "athlete mode": the agent's Today screen
// with "Could not load today's outreach", a Pitch a brand box, and a menu of
// agent tools that errored. An agency's client should see their own career,
// branded as the agency, and nothing of the agency's machinery.
//
// ONE PAGE (/client), READ-MOSTLY:
//   - the agency (its name, logo and color, services/agencyBrand) and the agent
//   - what the agent is doing for them, as counts: businesses contacted this
//     month, replies, interested replies, deals in progress
//   - the business names, only when the agent turned "brands" on for them
//   - their deals and deliverables, when the agent turned those on
//   - their media kit
//
// The agent's switches live in athlete_invites.visibility (set per athlete in
// the agent's Athlete portal card). Unset means the invite default below.
//
// Nothing here can send, pitch, approve or spend. Pure reads.

const DEFAULT_VIS = { rate: true, deals: true, contracts: true, brands: false, compliance: true };

function visOf(raw) {
  let v = raw;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { v = null; } }
  return { ...DEFAULT_VIS, ...(v && typeof v === 'object' ? v : {}) };
}

const STAGE_ORDER = ['Prospecting', 'Contacted', 'Negotiating', 'Contract Sent', 'Closed'];
function dealOf(d) {
  const stage = String(d.stage || 'Prospecting');
  const closed = stage === 'Closed' || d.status === 'closed';
  return {
    brand: String(d.brand || '').slice(0, 120),
    stage: closed ? 'Signed' : stage === 'Lost' ? 'Lost' : stage,
    value: Number(d.value) > 0 ? Number(d.value) : null,
    open: !closed && stage !== 'Lost',
    at: d.closedAt || d.updatedAt || d.createdAt || null,
  };
}

async function forAthlete(pool, athleteId) {
  const a = (await pool.query(
    `SELECT a.id, a.agent_id, a.data, ai.visibility,
            (SELECT slug FROM media_kits WHERE athlete_id = a.id AND slug IS NOT NULL LIMIT 1) AS kit_slug
       FROM athletes a LEFT JOIN athlete_invites ai ON ai.athlete_id = a.id
      WHERE a.id = $1 LIMIT 1`, [String(athleteId)])).rows[0];
  if (!a) return null;
  const d = a.data || {};
  const vis = visOf(d.portalVisibility || a.visibility);
  const agentRow = a.agent_id ? (await pool.query(`SELECT * FROM users WHERE id = $1`, [a.agent_id])).rows[0] : null;

  let agency = null;
  if (agentRow) {
    const AB = require('./agencyBrand');
    const b = AB.brandFor(agentRow);
    agency = {
      name: b.name || '', logo: b.logo || '', accent: b.accent || '',
      agentName: b.contactName || agentRow.name || '',
      email: b.contactEmail || '', phone: b.contactPhone || '',
    };
  }

  // What the agent did for this athlete. Sent emails only; drafts and skipped
  // cards are not work the athlete should count.
  const w = (await pool.query(
    `SELECT COUNT(*) FILTER (WHERE sent_at > NOW() - INTERVAL '30 days')::int AS month,
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE replied_at IS NOT NULL)::int AS replies,
            COUNT(*) FILTER (WHERE reply_intent = 'interested')::int AS interested,
            MAX(sent_at) AS last_at
       FROM outreach_logs WHERE athlete_id = $1 AND sent_at IS NOT NULL`, [a.id]).catch(() => ({ rows: [{}] }))).rows[0] || {};

  let businesses = null;
  if (vis.brands) {
    businesses = (await pool.query(
      `SELECT DISTINCT ON (LOWER(brand_name)) brand_name, sent_at, (replied_at IS NOT NULL) AS replied, reply_intent
         FROM outreach_logs WHERE athlete_id = $1 AND sent_at IS NOT NULL AND COALESCE(brand_name, '') <> ''
        ORDER BY LOWER(brand_name), sent_at DESC`, [a.id]).catch(() => ({ rows: [] }))).rows
      .sort((x, y) => new Date(y.sent_at) - new Date(x.sent_at)).slice(0, 25)
      .map((r) => ({ name: r.brand_name, at: r.sent_at, status: r.reply_intent === 'interested' ? 'Interested' : r.replied ? 'Replied' : 'Contacted' }));
  }

  let deals = null;
  if (vis.deals) {
    const rows = (await pool.query(`SELECT data FROM deals WHERE athlete_id = $1`, [a.id]).catch(() => ({ rows: [] }))).rows;
    deals = rows.map((r) => dealOf(r.data || {})).filter((x) => x.brand && x.stage !== 'Lost')
      .sort((x, y) => (x.open === y.open ? STAGE_ORDER.indexOf(y.stage) - STAGE_ORDER.indexOf(x.stage) : x.open ? -1 : 1));
  }

  // Deliverables: what the athlete owes a brand, from signed contracts.
  const deliverables = (await pool.query(
    `SELECT deliverable_description AS what, brand, due_date, status
       FROM athlete_deliverables
      WHERE athlete_id = $1 AND COALESCE(status, '') NOT IN ('completed', 'done', 'cancelled')
        AND (due_date IS NULL OR due_date >= CURRENT_DATE - INTERVAL '7 days')
      ORDER BY due_date ASC NULLS LAST LIMIT 20`, [a.id]).catch(() => ({ rows: [] }))).rows
    .map((r) => ({ what: String(r.what || '').slice(0, 200), brand: r.brand || '', due: r.due_date || null }));

  const base = String(process.env.APP_URL || 'https://mynildash.com').replace(/\/+$/, '');
  return {
    athlete: {
      name: d.name || '', first: String(d.name || '').split(/\s+/)[0] || '',
      sport: d.sport ? String(d.sport).charAt(0).toUpperCase() + String(d.sport).slice(1) : '', position: d.position || '', school: d.athleteType === 'pro' ? (d.team || '') : (d.school || ''),
      year: d.year || '',
    },
    agency,
    visibility: vis,
    work: {
      month: w.month || 0, total: w.total || 0, replies: w.replies || 0, interested: w.interested || 0,
      lastAt: w.last_at || null,
      openDeals: deals ? deals.filter((x) => x.open).length : null,
    },
    businesses,
    deals,
    deliverables,
    mediaKitUrl: a.kit_slug ? base + '/media-kit/' + a.kit_slug : null,
    managed: !!a.agent_id,
  };
}

module.exports = { forAthlete, visOf, dealOf, DEFAULT_VIS };
