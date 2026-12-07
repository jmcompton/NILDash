'use strict';
// ── WHAT A GOOD AGENT KNOWS, HANDED TO EVERY PICK (Dec 7 2026) ───────────────
//
// JohnMark: "this goes back to training the AI agents and making them have
// judgement... How can we train these AI agents to think like a sports agent."
//
// A real agent has judgment because he knows things nobody wrote down and
// remembers what happened last time. services/decisionLessons already feeds
// the picker and the fit judge what was approved and skipped. This adds the
// rest, in the same block, for every account:
//
//   HOUSE RULES     standing rules the founder wrote ("no clinics of any kind").
//   HIS JUDGMENTS   picks he marked right or wrong, with his one-line reason
//                   (the judging page, /admin/judge).
//   WHAT REPLIED    businesses that actually wrote back, on any account.
//   THE ATHLETE     what this athlete will never promote, and any exclusive
//                   deal that rules a whole category out.
//
// Read once per fill. Anything that cannot be read is absent, never fatal.

const BC = require('./businessCategory');
const MAX_RULES = 60, MAX_JUDGED = 30, MAX_REPLIED = 25, REPLY_DAYS = 365;

let _tables = null;
function ensureTables(pool) {
  if (_tables) return _tables;
  _tables = (async () => {
    await pool.query(`CREATE TABLE IF NOT EXISTS house_rules (
      id BIGSERIAL PRIMARY KEY, rule TEXT NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE TABLE IF NOT EXISTS pick_judgments (
      log_id TEXT PRIMARY KEY, verdict TEXT NOT NULL, why TEXT, brand_name TEXT, category TEXT, who TEXT, judged_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  })().catch((e) => { _tables = null; throw e; });
  return _tables;
}

const tidy = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
function who(r) {
  if (String(r.creator || '') === 'true') return 'a content creator';
  const t = String(r.athlete_type || '').toLowerCase();
  const level = t === 'pro' ? 'pro' : (t === 'highschool' ? 'high school' : 'college');
  const sport = String(r.sport || '').toLowerCase();
  return 'a ' + level + (sport ? ' ' + sport : '') + ' athlete';
}

// ── house rules ──────────────────────────────────────────────────────────────
async function rules(pool) {
  await ensureTables(pool);
  return (await pool.query(`SELECT id, rule FROM house_rules WHERE active ORDER BY id DESC LIMIT $1`, [MAX_RULES])).rows
    .map((r) => ({ id: Number(r.id), rule: r.rule }));
}
async function addRule(pool, rule) {
  await ensureTables(pool);
  const t = tidy(rule, 300);
  if (t.length < 4) return { ok: false, error: 'Write the rule in a few words.' };
  const r = await pool.query(`INSERT INTO house_rules (rule) VALUES ($1) RETURNING id`, [t]);
  return { ok: true, id: Number(r.rows[0].id), rule: t };
}
async function removeRule(pool, id) {
  await ensureTables(pool);
  const r = await pool.query(`UPDATE house_rules SET active = FALSE WHERE id = $1`, [parseInt(id, 10) || 0]);
  return { ok: r.rowCount === 1 };
}

// ── the judging page: picks the founder has not ruled on yet ────────────────
const PICK_SQL = `
  SELECT l.id, l.brand_name, l.contact_name, l.approved_at, l.sent_at, l.cadence_stop_reason, l.created_at,
         q.business_category, q.lane, a.data->>'name' AS athlete, a.data->>'school' AS school, a.data->>'team' AS team,
         COALESCE(a.data->>'athleteType', a.athlete_type) AS athlete_type, a.data->>'sport' AS sport, a.data->>'creator' AS creator,
         u.name AS account
    FROM outreach_logs l
    LEFT JOIN outreach_queue q ON q.outreach_log_id = l.id
    LEFT JOIN athletes a ON a.id = l.athlete_id
    LEFT JOIN users u ON u.id = l.agent_id`;
async function toJudge(pool, n = 20) {
  await ensureTables(pool);
  const rows = (await pool.query(`${PICK_SQL}
    WHERE COALESCE(l.touch_no, 1) = 1 AND l.brand_name IS NOT NULL AND l.created_at > NOW() - INTERVAL '21 days'
      AND NOT EXISTS (SELECT 1 FROM pick_judgments j WHERE j.log_id = l.id)
    ORDER BY l.created_at DESC LIMIT 300`)).rows;
  // One of each business, spread across athletes, newest first.
  const seen = new Set(); const perAthlete = new Map(); const out = [];
  for (const r of rows) {
    const k = String(r.brand_name).toLowerCase();
    if (seen.has(k)) continue;
    const c = perAthlete.get(r.athlete) || 0;
    if (c >= 3) continue;
    seen.add(k); perAthlete.set(r.athlete, c + 1);
    out.push({ id: r.id, brand: r.brand_name, category: r.business_category || BC.categoryOf({ brand_name: r.brand_name }).category || null,
      lane: r.lane || null, contact: r.contact_name || null, athlete: r.athlete || null, where: r.team || r.school || null, who: who(r), account: r.account || null,
      state: r.sent_at ? 'sent' : (r.approved_at ? 'approved' : (r.cadence_stop_reason ? 'skipped' : 'waiting')) });
    if (out.length >= n) break;
  }
  return out;
}
async function judge(pool, logId, verdict, why) {
  await ensureTables(pool);
  const v = String(verdict || '').toLowerCase();
  if (v !== 'yes' && v !== 'no') return { ok: false, error: 'yes or no' };
  const r = (await pool.query(`${PICK_SQL} WHERE l.id = $1`, [String(logId)])).rows[0];
  if (!r) return { ok: false, error: 'No such pick.' };
  const cat = r.business_category || BC.categoryOf({ brand_name: r.brand_name }).category || null;
  await pool.query(
    `INSERT INTO pick_judgments (log_id, verdict, why, brand_name, category, who) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (log_id) DO UPDATE SET verdict = EXCLUDED.verdict, why = EXCLUDED.why, judged_at = NOW()`,
    [String(logId), v, tidy(why, 240) || null, r.brand_name, cat, who(r)]);
  return { ok: true };
}
async function judged(pool) {
  await ensureTables(pool);
  return (await pool.query(`SELECT verdict, why, brand_name, category, who FROM pick_judgments ORDER BY judged_at DESC LIMIT $1`, [MAX_JUDGED * 2])).rows;
}

// ── what actually got an answer, on any account ─────────────────────────────
async function replied(pool) {
  const rows = (await pool.query(
    `SELECT DISTINCT ON (lower(l.brand_name)) l.brand_name, q.business_category, q.lane, l.contact_title,
            COALESCE(a.data->>'athleteType', a.athlete_type) AS athlete_type, a.data->>'sport' AS sport, a.data->>'creator' AS creator
       FROM outreach_logs l
       LEFT JOIN outreach_queue q ON q.outreach_log_id = l.id
       LEFT JOIN athletes a ON a.id = l.athlete_id
      WHERE l.replied_at IS NOT NULL AND l.replied_at > NOW() - ($1 || ' days')::interval
        AND COALESCE(l.last_inbound_kind, '') <> 'bounce'
      ORDER BY lower(l.brand_name), l.replied_at DESC LIMIT $2`, [String(REPLY_DAYS), MAX_REPLIED])
    .catch(() => pool.query(
      `SELECT DISTINCT ON (lower(l.brand_name)) l.brand_name, q.business_category, q.lane, NULL AS contact_title,
              COALESCE(a.data->>'athleteType', a.athlete_type) AS athlete_type, a.data->>'sport' AS sport, a.data->>'creator' AS creator
         FROM outreach_logs l
         LEFT JOIN outreach_queue q ON q.outreach_log_id = l.id
         LEFT JOIN athletes a ON a.id = l.athlete_id
        WHERE l.replied_at IS NOT NULL AND l.replied_at > NOW() - ($1 || ' days')::interval
        ORDER BY lower(l.brand_name), l.replied_at DESC LIMIT $2`, [String(REPLY_DAYS), MAX_REPLIED]))).rows;
  return rows.map((r) => ({ brand: r.brand_name, category: r.business_category || BC.categoryOf({ brand_name: r.brand_name }).category || null,
    title: r.contact_title || null, who: who(r) }));
}

// ── the athlete's own lines ──────────────────────────────────────────────────
const listOf = (v) => (Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\n,;]+/)).map((x) => tidy(x, 80)).filter(Boolean).slice(0, 40);
function athletePrefs(a) {
  const never = listOf(a && a.neverPromote);
  const exclusive = listOf(a && a.exclusiveDeals);
  return { never, exclusive };
}

// ── WHO THIS ATHLETE IS ALREADY SIGNED WITH, AND SO WHO IS OFF LIMITS ───────
// JohnMark, Dec 7 2026: "we can't contact direct competitors if they are in
// contract." The brand itself was already blocked. Its rivals were not: an
// athlete with an outdoor-apparel deal could be pitched to that brand's rival
// the same night. The partners on the record, and the ones research found for
// THIS athlete, are handed over with what the deal is, and the picker, the
// judge and the reviewer are told a direct competitor is a conflict.
function currentPartners(athlete, found) {
  const out = []; const seen = new Set();
  const AF = require('./agentFacts');
  const add = (brand, note) => { const k = AF.key(brand); if (!k || seen.has(k)) return; seen.add(k); out.push({ brand: tidy(brand, 80), note: tidy(note, 160) }); };
  for (const p of (Array.isArray(athlete && athlete.partnerships) ? athlete.partnerships : [])) {
    const b = typeof p === 'string' ? p : (p && (p.brand || p.name));
    if (b) add(b, (p && (p.category || p.type)) || '');
  }
  for (const f of (found || [])) {
    if (!f || !f.brand || f.allowed) continue;
    if (!athlete || !athlete.id || String(f.athleteId || '') !== String(athlete.id)) continue;
    add(f.brand, [f.category, f.evidence].filter(Boolean).join('. '));
  }
  return out.slice(0, 20);
}

function text({ rules: rl, judged: jd, replied: rp, prefs, partners } = {}) {
  const L = [];
  if (rl && rl.length) L.push('HOUSE RULES (these always apply, for every athlete):\n' + rl.map((r) => '- ' + r.rule).join('\n'));
  if (jd && jd.length) {
    const ln = (x) => `- ${x.brand_name}${x.category ? ' (' + x.category + ')' : ''} for ${x.who}${x.why ? ': "' + x.why + '"' : ''}`;
    const no = jd.filter((x) => x.verdict === 'no').slice(0, MAX_JUDGED), yes = jd.filter((x) => x.verdict === 'yes').slice(0, MAX_JUDGED);
    if (no.length) L.push('THE HEAD OF THE AGENCY CALLED THESE PICKS WRONG (never offer one like them; his reason is the rule):\n' + no.map(ln).join('\n'));
    if (yes.length) L.push('HE CALLED THESE PICKS RIGHT (offer more like them):\n' + yes.map(ln).join('\n'));
  }
  if (rp && rp.length) L.push('THESE BUSINESSES WROTE BACK (the kind of business that answers; favor ones like them when they fit):\n'
    + rp.map((x) => `- ${x.brand}${x.category ? ' (' + x.category + ')' : ''} for ${x.who}${x.title ? ', answered by a ' + x.title : ''}`).join('\n'));
  if (partners && partners.length) L.push('THIS ATHLETE ALREADY HAS DEALS WITH:\n' + partners.map((p) => '- ' + p.brand + (p.note ? ' (' + p.note + ')' : '')).join('\n')
    + '\nNEVER OFFER A DIRECT COMPETITOR of a brand they endorse or are sponsored by: a business that sells the same kind of product to the same customer. Work it out yourself from what each brand sells. '
    + 'A merchandise or NIL store, a licensing deal, a collective, or a one-time camp or event sponsor is not an endorsement and rules out nothing but itself. A brand in a different category is fine, and a brand that pairs well with one of these is a good pick.');
  if (prefs && prefs.never.length) L.push('THIS ATHLETE WILL NEVER PROMOTE (a brand, or a whole kind of business): ' + prefs.never.join(', '));
  if (prefs && prefs.exclusive.length) L.push('THIS ATHLETE HAS AN EXCLUSIVE DEAL WITH: ' + prefs.exclusive.join(', ')
    + '. Never offer a competitor of these, or any brand in the same category.');
  return L.join('\n\n');
}

// -> { text, prefs, counts }. Never throws.
async function load(pool, athlete, agentId) {
  const out = { text: '', prefs: athletePrefs(athlete), counts: { rules: 0, judged: 0, replied: 0 } };
  let rl = [], jd = [], rp = [];
  if (pool) {
    try { rl = await rules(pool); } catch (e) { console.error('[judgment] rules:', e.message); }
    try { jd = await judged(pool); } catch (e) { console.error('[judgment] judged:', e.message); }
    try { rp = await replied(pool); } catch (e) { console.error('[judgment] replied:', e.message); }
  }
  let found = [];
  if (pool && agentId) { try { found = (await require('./agentFacts').get(pool, agentId)).found || []; } catch (_) {} }
  out.partners = currentPartners(athlete, found);
  out.counts = { rules: rl.length, judged: jd.length, replied: rp.length, partners: out.partners.length };
  out.text = text({ rules: rl, judged: jd, replied: rp, prefs: out.prefs, partners: out.partners });
  return out;
}

// A brand the athlete named as never-promote, by name. (A whole kind of
// business, "alcohol", is the picker's and the reviewer's to judge.)
function neverPromoteHit(prefs, brandName) {
  const AF = require('./agentFacts');
  return AF.neverContactHit({ neverContact: (prefs && prefs.never) || [] }, brandName);
}

module.exports = { ensureTables, rules, addRule, removeRule, toJudge, judge, judged, replied, athletePrefs, currentPartners, text, load, neverPromoteHit, who, listOf };
