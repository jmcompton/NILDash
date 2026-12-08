'use strict';
// ── WHAT THE AGENT SAID YES AND NO TO, FED BACK INTO EVERY NIGHT'S PICKS ─────
//
// JohnMark, Dec 1 2026: "I want you to see the outreach that we have approved
// and skipped and learn from that. The agents built in the inside need to
// learn from these things on a daily basis."
//
// Before this, a skip pushed a whole category down a few points in the Scout's
// ranking (store.loadSkipSignals), an approval taught nothing, and the fit
// judge (services/fitJudge), the one place the system uses judgment about a
// business, never saw a single decision. So a barbecue restaurant Zane said
// yes to and a spine clinic he said no to looked the same the next night.
//
// Now, every fill reads the decisions (the last WINDOW_DAYS days) and:
//   1. hands the fit judge and the national-brand picker real examples, by
//      name: "approved Joe's KC BBQ (restaurant) for a pro linebacker",
//      "skipped PRO SPORT Spine (health) for a pro receiver". The model is told
//      to score like the approvals high and like the skips low.
//   2. stops a kind of business outright once it has been skipped
//      BLOCK_AFTER times with no approval at all. One-and-done: no fourth
//      clinic offered after three were turned down.
//
// WHOSE DECISIONS. The agent's own, always. A done-for-you client's queue is
// worked by the founder (services/managedClients), so his yeses and nos in one
// client's account are the house standard for every client he runs: Zane's
// "no physical therapy" also keeps clinics out of Jamond's queue.
//
// A SKIP IS NOT ALWAYS ABOUT THE BUSINESS. A draft skipped for its wording
// (Jamond, Dec 1: twelve good businesses skipped because the old writer said
// "building out his partnerships for this year"), for the wrong athlete or as
// a duplicate says nothing about the business. Those carry skip_why and are
// left out here and in the Scout's skip penalty.

const BC = require('./businessCategory');

const WINDOW_DAYS = parseInt(process.env.LESSONS_WINDOW_DAYS, 10) || 60;
const MAX_EACH = 25;
const BLOCK_AFTER = 3;
// Dec 8 2026: three skips of any kind blocked a whole category for the account.
// A skip with no reason given (a pulled pitch, a repeat brand removed by the
// admin, a bad contact nobody labelled) is not a verdict on the category, and
// one account lost "auto", "insurance" and more: 102 businesses refused for one
// athlete in a night. A category is blocked on BLOCK_AFTER skips the agent
// MARKED as a bad fit, or on BLOCK_UNEXPLAINED skips of any kind.
const BLOCK_UNEXPLAINED = 8;
// skip_why values that are not a judgment of the business.
// bad_contact (Dec 7 2026): the business was fine, the person it was addressed to was not.
const NOT_ABOUT_FIT = ['wording', 'wrong_athlete', 'duplicate', 'already_contacted', 'bad_contact'];
const WHY_OK = new Set(['fit', ...NOT_ABOUT_FIT]);

let _cols = null;
function ensureColumns(pool) {
  if (_cols) return _cols;
  _cols = (async () => {
    await pool.query(`ALTER TABLE outreach_logs ADD COLUMN IF NOT EXISTS skip_why TEXT`);
    await pool.query(`ALTER TABLE card_skips ADD COLUMN IF NOT EXISTS reason TEXT`).catch(() => {});
  })().catch((e) => { _cols = null; throw e; });
  return _cols;
}

function normWhy(w) {
  const s = String(w || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return WHY_OK.has(s) ? s : null;
}

function who(r) {
  const pro = String(r.athlete_type || '').toLowerCase() === 'pro';
  const creator = String(r.creator || '') === 'true';
  if (creator) return 'a content creator';
  const sport = String(r.sport || '').toLowerCase();
  const level = pro ? 'pro' : (String(r.athlete_type || '').toLowerCase() === 'highschool' ? 'high school' : 'college');
  return 'a ' + level + (sport ? ' ' + sport : '') + ' athlete';
}

// -> { approved: [...], skipped: [...], votes: Map, blocked: Map cat -> n, text, counts }
async function load(pool, agentId, { skipReason } = {}) {
  const out = { approved: [], skipped: [], votes: new Map(), blocked: new Map(), text: '', counts: { approved: 0, skipped: 0 } };
  if (!pool || !agentId) return out;
  try {
    await ensureColumns(pool);
    const SKIP = skipReason || require('./closer').SKIP_REASON;
    const managed = !!((await pool.query(`SELECT managed_since FROM users WHERE id = $1`, [String(agentId)]).catch(() => ({ rows: [] }))).rows[0] || {}).managed_since;
    const rows = (await pool.query(
      `SELECT l.agent_id, l.brand_name, l.approved_at, l.sent_at, l.cadence_stop_reason, l.skip_why,
              q.business_category, q.lane,
              COALESCE(a.data->>'athleteType', a.athlete_type) AS athlete_type, a.data->>'sport' AS sport, a.data->>'creator' AS creator
         FROM outreach_logs l
         LEFT JOIN outreach_queue q ON q.outreach_log_id = l.id
         LEFT JOIN athletes a ON a.id = l.athlete_id
        WHERE (l.agent_id = $1 OR ($2::boolean AND l.agent_id IN (SELECT id FROM users WHERE managed_since IS NOT NULL)))
          AND COALESCE(l.touch_no, 1) = 1
          AND (l.approved_at IS NOT NULL OR l.sent_at IS NOT NULL OR l.cadence_stop_reason = $3)
          AND COALESCE(l.approved_at, l.sent_at, l.updated_at) > NOW() - ($4 || ' days')::interval
        ORDER BY COALESCE(l.approved_at, l.sent_at, l.updated_at) DESC
        LIMIT 400`, [String(agentId), managed, SKIP, String(WINDOW_DAYS)])).rows;
    const seen = new Set();
    for (const r of rows) {
      const yes = !!(r.approved_at || r.sent_at);
      if (!yes && NOT_ABOUT_FIT.includes(String(r.skip_why || ''))) continue;
      const name = String(r.brand_name || '').trim();
      if (!name) continue;
      const k = (yes ? 'y|' : 'n|') + name.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      const cat = r.business_category || BC.categoryOf({ brand_name: name }).category || null;
      const item = { brand: name, category: cat, who: who(r), mine: r.agent_id === String(agentId) };
      (yes ? out.approved : out.skipped).push(item);
      if (cat) {
        const v = out.votes.get(cat) || { yes: 0, no: 0, fit: 0 };
        if (yes) v.yes++; else { v.no++; if (String(r.skip_why || '') === 'fit') v.fit++; }
        out.votes.set(cat, v);
      }
    }
    for (const [cat, v] of out.votes) if (v.yes === 0 && (v.fit >= BLOCK_AFTER || v.no >= BLOCK_UNEXPLAINED)) out.blocked.set(cat, v.no);
    out.counts = { approved: out.approved.length, skipped: out.skipped.length };
    out.text = text(out);
  } catch (e) {
    // Lessons that cannot be read are absent, never fatal: the night runs as it
    // did before, and says so.
    console.error('[lessons] could not read decisions:', e.message);
  }
  return out;
}

function line(x) { return `${x.brand}${x.category ? ' (' + x.category + ')' : ''} for ${x.who}`; }

// The block handed to the fit judge and the national-brand picker.
function text(l) {
  if (!l || (!l.approved.length && !l.skipped.length)) return '';
  const L = ['WHAT THIS AGENT HAS ALREADY DECIDED (learn from it: it outranks the general guide)'];
  if (l.approved.length) L.push('Approved and sent:\n' + l.approved.slice(0, MAX_EACH).map((x) => '- ' + line(x)).join('\n'));
  if (l.skipped.length) L.push('Skipped, not a fit:\n' + l.skipped.slice(0, MAX_EACH).map((x) => '- ' + line(x)).join('\n'));
  L.push('Score a business like the approved ones 4 or 5. Score a business like the skipped ones 2 or lower.');
  return L.join('\n');
}

// Drops the candidates whose kind of business is blocked. A brand the agent
// or the athlete named is never dropped here: that is their call.
function applyBlocks(picks, lessons) {
  const all = Array.isArray(picks) ? picks : [];
  const dropped = [];
  if (!lessons || !lessons.blocked || !lessons.blocked.size) return { picks: all, dropped };
  const keep = all.filter((c) => {
    if (!c || c.agentTarget) return true;
    const cat = c.businessCategory || c.business_category || c.category || BC.categoryOf(c).category;
    if (cat && lessons.blocked.has(cat)) {
      dropped.push({ brand: c.brand_name, why: `${cat}: skipped ${lessons.blocked.get(cat)} times, never approved` });
      return false;
    }
    return true;
  });
  return { picks: keep, dropped };
}

// Tags skips that are not about the business (admin, after the fact).
async function tagSkips(pool, agentId, ids, why) {
  await ensureColumns(pool);
  const w = normWhy(why);
  if (!w) return { ok: false, error: 'why must be one of ' + [...WHY_OK].join(', ') };
  const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean).slice(0, 200);
  if (!list.length) return { ok: false, error: 'no ids' };
  const r = await pool.query(
    `UPDATE outreach_logs SET skip_why = $3 WHERE agent_id = $1 AND id = ANY($2::text[]) AND approved_at IS NULL
      RETURNING id, athlete_id, brand_name`, [String(agentId), list, w]);
  for (const x of r.rows) {
    await pool.query(`UPDATE card_skips SET reason = $4 WHERE agent_id = $1 AND athlete_id = $2 AND brand_name = $3`,
      [String(agentId), x.athlete_id, x.brand_name, w]).catch(() => {});
  }
  return { ok: true, tagged: r.rows.length, why: w };
}

module.exports = { WHY_OK, load, text, applyBlocks, tagSkips, normWhy, ensureColumns, NOT_ABOUT_FIT, BLOCK_AFTER, BLOCK_UNEXPLAINED, WINDOW_DAYS };
