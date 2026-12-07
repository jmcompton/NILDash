'use strict';
// ── WHAT THE ACCOUNT HOLDER TOLD US ABOUT THEMSELVES (Dec 7 2026) ───────────
//
// Two things went out wrong on one day because nothing had ever asked:
//
//   Jamond DuBose: every pitch said "I am an agent with True Path Management."
//   He is not an NFL-certified agent, he is a marketing manager, and saying
//   otherwise is a real problem for him. ("We have to be extremely careful
//   when using the term agent.")
//
//   Zane Hampton: Dude Wipes was pitched for one of his athletes while he was
//   already working with Dude Wipes on another campaign. ("The double outreach
//   is not the best look.")
//
// Both are facts only the account holder knows. They are asked for in
// Settings, kept here, and enforced by the night:
//
//   roleTitle     how the sender is described ("marketing manager"). When it
//                 is set and does not say agent, no pitch may call the sender
//                 an agent (services/pitchWriter sends such a draft back).
//   neverContact  brands and businesses the account already works with or
//                 does not want written to. Never offered, for any athlete on
//                 the account, even when an athlete's own list names one.

const MAX_NEVER = 300;
const key = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]/g, '');

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`CREATE TABLE IF NOT EXISTS agent_facts (
      agent_id TEXT PRIMARY KEY, role_title TEXT, never_contact JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
    // What research found (services/partnerResearch), and what the holder said is fine.
    .then(() => pool.query(`ALTER TABLE agent_facts ADD COLUMN IF NOT EXISTS found_partners JSONB NOT NULL DEFAULT '[]'::jsonb`))
    .then(() => pool.query(`ALTER TABLE agent_facts ADD COLUMN IF NOT EXISTS allowed JSONB NOT NULL DEFAULT '[]'::jsonb`))
    .then(() => pool.query(`ALTER TABLE agent_facts ADD COLUMN IF NOT EXISTS researched JSONB NOT NULL DEFAULT '{}'::jsonb`))
    .then(() => pool.query(`ALTER TABLE agent_facts ADD COLUMN IF NOT EXISTS researched_at TIMESTAMPTZ`))
    .catch((e) => { _table = null; throw e; });
  return _table;
}

const cleanTitle = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, 80);
function cleanList(list) {
  const raw = Array.isArray(list) ? list : String(list == null ? '' : list).split(/[\n,;]+/);
  const seen = new Set(); const out = [];
  for (const x of raw) {
    const name = String(x || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    const k = key(name);
    if (!k || seen.has(k)) continue;
    seen.add(k); out.push(name);
    if (out.length >= MAX_NEVER) break;
  }
  return out;
}

// -> { roleTitle, neverContact: [names] }. Never throws: no facts is not a fault.
async function get(pool, agentId) {
  const none = { roleTitle: '', neverContact: [], found: [], foundBlocked: [] };
  if (!pool || !agentId) return none;
  try {
    await ensureTable(pool);
    const r = (await pool.query(`SELECT role_title, never_contact, found_partners, allowed, researched_at FROM agent_facts WHERE agent_id = $1`, [String(agentId)])).rows[0];
    if (!r) return none;
    // FOUND BY RESEARCH (services/partnerResearch): brands a public page says
    // this account or one of its athletes already works with. Blocked like the
    // typed list unless the holder said one is fine.
    const allowed = new Set((Array.isArray(r.allowed) ? r.allowed : []).map(key));
    const found = (Array.isArray(r.found_partners) ? r.found_partners : []).filter((f) => f && f.brand)
      .map((f) => ({ brand: String(f.brand), evidence: f.evidence || '', source: f.source || '', about: f.about || '', athleteId: f.athleteId || null, category: f.category || '', allowed: allowed.has(key(f.brand)) }));
    return { roleTitle: cleanTitle(r.role_title), neverContact: cleanList(r.never_contact), found,
      foundBlocked: found.filter((f) => !f.allowed).map((f) => f.brand), researchedAt: r.researched_at || null };
  } catch (e) { console.error('[agent-facts] get:', e.message); return none; }
}

async function set(pool, agentId, patch = {}) {
  await ensureTable(pool);
  const cur = await get(pool, agentId);
  const next = {
    roleTitle: patch.roleTitle !== undefined ? cleanTitle(patch.roleTitle) : cur.roleTitle,
    neverContact: patch.neverContact !== undefined ? cleanList(patch.neverContact) : cur.neverContact,
  };
  await pool.query(
    `INSERT INTO agent_facts (agent_id, role_title, never_contact) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (agent_id) DO UPDATE SET role_title = EXCLUDED.role_title, never_contact = EXCLUDED.never_contact, updated_at = NOW()`,
    [String(agentId), next.roleTitle || null, JSON.stringify(next.neverContact)]);
  return { ...(await get(pool, agentId)), ...next };
}

// The name on the account's never-contact list this business matches, or null.
// "Dude Wipes" matches "DUDE Wipes" and "Dude Wipes, Inc."
function neverContactHit(facts, brandName) {
  const k = key(String(brandName || '').replace(/\b(inc|llc|co|corp|company|ltd)\b\.?/gi, ''));
  if (!k || !facts || !Array.isArray(facts.neverContact)) return null;
  for (const n of facts.neverContact.concat(Array.isArray(facts.foundBlocked) ? facts.foundBlocked : [])) {
    const nk = key(String(n).replace(/\b(inc|llc|co|corp|company|ltd)\b\.?/gi, ''));
    if (!nk) continue;
    if (nk === k || (nk.length >= 5 && (k.startsWith(nk) || nk.startsWith(k)) && Math.min(nk.length, k.length) >= 5)) return n;
  }
  return null;
}

// Does this text call the SENDER an agent? "Free agent" is about the athlete.
const SAYS_AGENT = /(?<!\bfree )\b(sports |nil |nfl |certified |player )?agents?\b(?! of change)/i;
const titleAllowsAgent = (facts) => !facts || !facts.roleTitle || /\bagent\b/i.test(facts.roleTitle);
// -> a reason the draft is sent back, or null.
function agentWordProblem(text, facts) {
  if (titleAllowsAgent(facts)) return null;
  return SAYS_AGENT.test(String(text || '')) ? `calls the sender an agent; the sender is a ${facts.roleTitle}, never an agent` : null;
}

module.exports = { ensureTable, get, set, neverContactHit, agentWordProblem, titleAllowsAgent, cleanList, cleanTitle, key, SAYS_AGENT, MAX_NEVER };
