'use strict';
// ── WHAT A REPLY TEACHES EVERY AGENCY (Dec 17 2026) ─────────────────────────
//
// Two kinds of reply that should change who NILDash pitches, for everyone:
//
//   no-program   "we are not taking any new ambassadors or influencers"
//                (2UNDR, a VP, to Jamond). That brand is not pitched again by
//                ANY agency for 90 days.
//   corporate    "these are generally handled at the regional or corporate
//                level" (The CFWM Group at Morgan Stanley, to Zane). That
//                company's local offices cannot say yes: none of them is
//                pitched for 180 days. Learned from replies, one company at a
//                time, because most local offices CAN say yes (JohnMark).
//
// Keyed by the business's email domain (morganstanley.com, 2undr.com): a
// local office's website shares it. Free mail domains are never keyed, and
// the brand name is kept as a second key for a brand reached another way.

const FREE = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|aol|icloud|me|mac|comcast|att|sbcglobal|verizon|proton|protonmail|gmx|zoho)\.[a-z.]+$/i;
const DAYS = { 'no-program': 90, corporate: 180 };

async function ensureTable(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS brand_declines (
    key TEXT PRIMARY KEY, kind TEXT NOT NULL, brand_name TEXT, domain TEXT, why TEXT,
    agent_id TEXT, log_id TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  // The two replies that taught this (Dec 16-17 2026), so tonight already knows.
  await pool.query(`INSERT INTO brand_declines (key, kind, brand_name, domain, why, at) VALUES
      ('d:2undr.com', 'no-program', '2UNDR', '2undr.com', 'not taking any new ambassadors or influencers', '2026-12-16'),
      ('n:2undr', 'no-program', '2UNDR', '2undr.com', 'not taking any new ambassadors or influencers', '2026-12-16'),
      ('d:morganstanley.com', 'corporate', 'Morgan Stanley', 'morganstanley.com', 'sponsorships are handled at the regional or corporate level', '2026-12-16')
    ON CONFLICT (key) DO NOTHING`).catch(() => {});
}

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
function domainOf(x) {
  let s = String(x || '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('@')) s = s.split('@').pop();
  try { if (/^https?:\/\//.test(s)) s = new URL(s).hostname; } catch (_) { return null; }
  s = s.replace(/^www\./, '').split('/')[0];
  // The registrable part: advisor.morganstanley.com -> morganstanley.com.
  const parts = s.split('.').filter(Boolean);
  if (parts.length < 2) return null;
  const two = /\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(s) ? 3 : 2;
  const d = parts.slice(-two).join('.');
  return FREE.test(d) ? null : d;
}

// Records what one reply taught. -> { recorded }
async function record(pool, { kind, brand, email, website, why, agentId, logId }) {
  if (!DAYS[kind]) return { recorded: false };
  await ensureTable(pool);
  const keys = [];
  const d = domainOf(email) || domainOf(website);
  if (d) keys.push('d:' + d);
  // A corporate decline is about the company, not one office's name.
  if (kind === 'no-program' && norm(brand)) keys.push('n:' + norm(brand));
  for (const k of keys) {
    await pool.query(
      `INSERT INTO brand_declines (key, kind, brand_name, domain, why, agent_id, log_id) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (key) DO UPDATE SET kind = EXCLUDED.kind, why = EXCLUDED.why, at = NOW(), agent_id = EXCLUDED.agent_id, log_id = EXCLUDED.log_id`,
      [k, kind, brand || null, d, String(why || '').slice(0, 300), agentId || null, logId || null]);
  }
  _memo = null;
  return { recorded: keys.length > 0, keys };
}

let _memo = null;
async function active(pool) {
  if (_memo && Date.now() - _memo.at < 10 * 60000) return _memo.map;
  await ensureTable(pool).catch(() => {});
  const rows = (await pool.query(
    `SELECT key, kind, brand_name, why FROM brand_declines
      WHERE (kind = 'no-program' AND at > NOW() - INTERVAL '${DAYS['no-program']} days')
         OR (kind = 'corporate' AND at > NOW() - INTERVAL '${DAYS.corporate} days')`).catch(() => ({ rows: [] }))).rows;
  const map = new Map(rows.map((r) => [r.key, r]));
  _memo = { at: Date.now(), map };
  return map;
}

// null, or why this candidate is not pitched.
async function blocks(pool, cand) {
  const map = await active(pool);
  if (!map.size || !cand) return null;
  const d = domainOf(cand.website || cand.domain || cand.email);
  const hit = (d && map.get('d:' + d)) || map.get('n:' + norm(cand.brand_name || cand.brand));
  if (!hit) return null;
  return hit.kind === 'corporate'
    ? `${hit.brand_name || 'this company'} told an agent its local offices cannot approve a sponsorship; corporate decides`
    : `${hit.brand_name || 'this brand'} told an agent it is not taking new ambassadors or influencers`;
}

module.exports = { ensureTable, record, active, blocks, domainOf, DAYS, _reset: () => { _memo = null; } };
