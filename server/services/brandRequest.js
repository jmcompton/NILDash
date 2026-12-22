'use strict';
// ── "PITCH THIS BRAND": THE AGENT NAMES IT, THE PITCH IS WAITING IN MINUTES ──
//
// Zane Hampton, Dec 8 2026: "let's say I see this brand online and I'm like
// that would be great for our athletes.. then there's a chat where I can type
// rockin protein and then it starts doing outreach to them." Asked whether he
// wants one athlete or several: "both, or I could just specify which athletes.
// Like rockin protein: cooper McDonald and azel Banag."
//
// An agent naming a brand is the best pick the system will ever get, and the
// cheapest: one business researched, not hundreds. A request:
//
//   1. IS CHECKED FIRST, before a cent is spent, against what the account told
//      us and what it has already done: a brand the account already works with
//      (services/agentFacts), a brand this account has written to in the last
//      CONTACTED_DAYS days (double outreach is how Dude Wipes happened), and a
//      brand one of the named athletes is already signed with.
//   2. GOES THROUGH THE SAME NIGHT PIPELINE AS EVERY OTHER PITCH, as the whole
//      slate for one athlete (jobs/outreachQueue, ctx.requestBrand + the
//      fixed-slate mode): a named marketing or partnerships contact, a verified
//      address, the agent's own script, every lint, the second read. Nothing
//      about a requested pitch is held to a lower bar.
//   3. LANDS IN THE APPROVAL QUEUE in its own seat, even when the athlete's
//      five are full. Nothing is sent: the agent approves it like any other.
//   4. SAYS WHY when it cannot be done ("no named contact with a verified
//      address was found at X"), in plain words, on the request.
//
// ONE BRAND, ONE EMAIL. When several athletes are named, the first is pitched
// now and the rest are kept on the request, in order. Two emails to the same
// person at the same brand on the same day is the mistake this account already
// complained about; the next athlete is offered only after the first pitch is
// answered or its follow-ups end.

const AF = require('./agentFacts');
const CONTACTED_DAYS = parseInt(process.env.BRAND_REQUEST_CONTACTED_DAYS, 10) || 120;
const MAX_ATHLETES = 5;
const MAX_PER_DAY = parseInt(process.env.BRAND_REQUEST_MAX_PER_DAY, 10) || 15;

let _table = null;
function ensureTable(pool) {
  if (_table) return _table;
  _table = pool.query(`CREATE TABLE IF NOT EXISTS agent_brand_asks (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, brand TEXT NOT NULL, athlete_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'working', message TEXT, athlete_id TEXT, athlete_name TEXT, contact TEXT, waiting JSONB NOT NULL DEFAULT '[]'::jsonb,
      detail JSONB, asked_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), done_at TIMESTAMPTZ)`)
    .then(() => pool.query(`CREATE INDEX IF NOT EXISTS agent_brand_asks_agent_idx ON agent_brand_asks (agent_id, created_at DESC)`))
    // The steps the agent watches, and when the "it's ready" email went (Dec 21 2026).
    .then(() => pool.query(`ALTER TABLE agent_brand_asks ADD COLUMN IF NOT EXISTS steps JSONB NOT NULL DEFAULT '[]'::jsonb`))
    .then(() => pool.query(`ALTER TABLE agent_brand_asks ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ`))
    // The agent cleared it from the list (Dec 22 2026). Kept, not deleted.
    .then(() => pool.query(`ALTER TABLE agent_brand_asks ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ`))
    .catch((e) => { _table = null; throw e; });
  return _table;
}

const tidy = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const first = (name) => String(name || '').split(/\s+/)[0] || 'this athlete';

// ── the checks that cost nothing ─────────────────────────────────────────────
// -> { ok: true, athletes: [rows in the order asked] } | { ok: false, status, error }
async function precheck(pool, agentId, { brand, athleteIds } = {}, deps = {}) {
  const b = tidy(brand, 80);
  if (b.length < 2) return { ok: false, status: 400, error: 'Type the brand\'s name.' };
  if (/^(https?:|www\.)|@/i.test(b)) return { ok: false, status: 400, error: 'Type the brand\'s name, not a link or an address.' };
  const PB = require('./proBrands');
  if (PB.BLOCKED.test(b)) return { ok: false, status: 400, error: `${b} is in a category NILDash does not pitch for athletes.` };
  const facts = await (deps.facts ? deps.facts(agentId) : AF.get(pool, agentId));
  const nc = AF.neverContactHit(facts, b);
  if (nc) return { ok: false, status: 409, error: `${nc} is on your list of brands you already work with, so NILDash will not write to them. Take it off in Settings if that has changed.` };
  // Already written to by this account, recently, for anyone.
  const prior = (await pool.query(
    `SELECT l.brand_name, l.sent_at, l.created_at, l.status, a.data->>'name' AS athlete
       FROM outreach_logs l LEFT JOIN athletes a ON a.id = l.athlete_id
      WHERE l.agent_id = $1 AND COALESCE(l.touch_no, 1) = 1 AND l.created_at > NOW() - ($2 || ' days')::interval
        AND l.cadence_stop_reason IS DISTINCT FROM 'skipped'
      ORDER BY l.created_at DESC LIMIT 800`, [String(agentId), String(CONTACTED_DAYS)])).rows
    .find((r) => AF.neverContactHit({ neverContact: [b] }, r.brand_name));
  if (prior) {
    const when = new Date(prior.sent_at || prior.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/Chicago' });
    return { ok: false, status: 409, error: prior.sent_at
      ? `You already wrote to ${prior.brand_name} on ${when}${prior.athlete ? ' for ' + prior.athlete : ''}. A second first email to the same brand is not sent.`
      : `A pitch to ${prior.brand_name}${prior.athlete ? ' for ' + prior.athlete : ''} is already waiting for your approval.` };
  }
  const roster = await (deps.roster ? deps.roster(agentId) : require('../store').getAthletesByAgent(agentId));
  const byId = new Map((roster || []).map((a) => [String(a.id), a]));
  if (!byId.size) return { ok: false, status: 400, error: 'Add an athlete first.' };
  const ids = [...new Set((Array.isArray(athleteIds) ? athleteIds : []).map(String))].slice(0, MAX_ATHLETES);
  const bad = ids.filter((id) => !byId.has(id));
  if (bad.length) return { ok: false, status: 404, error: 'One of those athletes is not on your roster.' };
  let athletes = ids.map((id) => byId.get(id));
  const usable = (a) => {
    if (a.outreachHold === true || a.outreachHold === 'true') return `outreach is on hold for ${a.name}`;
    if ((Array.isArray(a.partnerships) ? a.partnerships : []).some((p) => AF.neverContactHit({ neverContact: [b] }, p && p.brand))) return `${a.name} already has a deal with ${b}`;
    if (require('./judgment').neverPromoteHit(require('./judgment').athletePrefs(a), b)) return `${a.name} never promotes ${b}`;
    return null;
  };
  if (athletes.length) {
    const why = athletes.map(usable).find(Boolean);
    if (why) return { ok: false, status: 409, error: why.charAt(0).toUpperCase() + why.slice(1) + '.' };
  }
  return { ok: true, brand: b, athletes, roster: (roster || []).filter((a) => !usable(a)), facts };
}

// ── THE BRAND'S REAL NAME (Dec 8 2026) ───────────────────────────────────────
// An agent types "rockin protein". The brand is "Rockin' Protein", and an
// email that gets a company's own name wrong is finished before it is read.
// One web search settles the official spelling, the website (which is what
// the contact search and the email check work from) and what it sells. No
// answer is not a failure: the typed name is tidied and used.
function tidyName(typed) {
  const t = tidy(typed, 80);
  if (/[A-Z]/.test(t)) return t;                       // they wrote capitals: theirs stands
  return t.replace(/\b([a-z])([a-z']*)/g, (m, a, b) => a.toUpperCase() + b);
}
async function identify(typed, deps = {}) {
  const fallback = { name: tidyName(typed), website: null, category: null, found: false };
  const search = deps.identify || ((q) => { const ai = require('../ai'); return ai.oneShotWebSearch(q,
    'You identify consumer brands and businesses. You answer in JSON only, from what you find, and never guess a website.', 500, 2, ai.MODEL_FAST); });
  try {
    const raw = await search(`A sports agent typed this brand name: "${tidy(typed, 80)}". Find the brand they mean. Return ONLY JSON: {"name": "the brand's official name exactly as the brand writes it", "website": "its own website domain, like example.com, or null", "category": "what it sells in two or three words", "parent": "the company that owns or makes the brand if it is a different company, or null", "parentWebsite": "that company's own website domain, or null", "sure": true or false}. Set sure to false if more than one well-known brand could be meant or you could not find it.`);
    const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return fallback;
    const j = JSON.parse(m[0]);
    const name = tidy(j.name, 80);
    // The answer must still be the brand that was typed, not a different company.
    if (!name || j.sure === false || !AF.neverContactHit({ neverContact: [typed] }, name)) return fallback;
    const site = tidy(j.website, 120).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const psite = tidy(j.parentWebsite, 120).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    return { name, website: /^[a-z0-9.-]+\.[a-z]{2,}$/.test(site) ? site : null, category: tidy(j.category, 40) || null, found: true,
      parent: tidy(j.parent, 80) || null, parentWebsite: /^[a-z0-9.-]+\.[a-z]{2,}$/.test(psite) && psite !== site ? psite : null };
  } catch (e) { console.warn('[brand-request] identify: ' + e.message); return fallback; }
}

// When no athlete was named: which one fits best. One cheap call; no answer
// means the agent is asked to choose, never a guess.
async function choose(brand, roster, deps = {}) {
  if (!roster.length) return null;
  if (roster.length === 1) return roster[0];
  const oneShot = deps.oneShot; if (typeof oneShot !== 'function') return null;
  const FJ = require('./fitJudge');
  const lines = roster.slice(0, 40).map((a, i) => `${i + 1}. ${FJ.athleteLines({ ...a, _lessons: null }).split('\n').slice(0, 6).join('; ')}`);
  try {
    const raw = await oneShot(`BRAND: ${brand}\n\nTHE ROSTER\n${lines.join('\n')}\n\nWhich ONE of these is the most natural fit for this brand to sponsor? Go by what the brand sells and who buys it against each person's sport, level, following and what is on file. Return ONLY JSON: {"n": <number from the list>, "why": "one short sentence"}`,
      'You match athletes and creators to brands for a sports marketing agency. You answer in JSON only.', 200);
    const m = String(raw || '').match(/\{[\s\S]*\}/); if (!m) return null;
    const j = JSON.parse(m[0]); const a = roster[(parseInt(j.n, 10) || 0) - 1];
    return a ? { ...a, _chosenWhy: tidy(j.why, 200) } : null;
  } catch (_) { return null; }
}

async function get(pool, agentId, id) {
  await ensureTable(pool);
  const r = (await pool.query(`SELECT * FROM agent_brand_asks WHERE id = $1 AND agent_id = $2`, [String(id), String(agentId)])).rows[0];
  return r ? view(r) : null;
}
// What the run actually tried, for the admin only: the plain message the
// agent sees leaves out the detail a fix needs.
async function detail(pool, id) {
  await ensureTable(pool);
  const r = (await pool.query(`SELECT * FROM agent_brand_asks WHERE id = $1`, [String(id)])).rows[0];
  return r ? { ...view(r), agentId: r.agent_id, detail: r.detail || null } : null;
}
// THE LIST STAYS SHORT (Dec 22 2026, agent feedback: the results "continue
// building up" and could not be removed). One line per brand and athlete, the
// newest (a rerun replaces the ask it reran), and none the agent cleared.
async function list(pool, agentId, n = 10) {
  await ensureTable(pool);
  return (await pool.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (LOWER(brand), COALESCE(athlete_id, '')) * FROM agent_brand_asks
        WHERE agent_id = $1 AND dismissed_at IS NULL
        ORDER BY LOWER(brand), COALESCE(athlete_id, ''), created_at DESC) x
      ORDER BY created_at DESC LIMIT $2`, [String(agentId), Math.min(50, n)])).rows.map(view);
}
// One ask cleared, or every finished one (id 'done'). Never one still working.
async function dismiss(pool, agentId, id) {
  await ensureTable(pool);
  const r = id === 'done'
    ? await pool.query(`UPDATE agent_brand_asks SET dismissed_at = NOW() WHERE agent_id = $1 AND status <> 'working' AND dismissed_at IS NULL`, [String(agentId)])
    : await pool.query(`UPDATE agent_brand_asks SET dismissed_at = NOW() WHERE agent_id = $1 AND id = $2 AND status <> 'working'`, [String(agentId), String(id)]);
  return r.rowCount || 0;
}
// ── WHAT THE AGENT WATCHES (Dec 21 2026) ────────────────────────────────────
// An agency's team: "the process is somewhat glitchy, and the actual process
// of message generation is delayed and inconsistent". The research takes a
// few minutes and the screen said only "this takes a few minutes". Now each
// step is written as it happens ("Found Nike", "Found Jane Doe, Partnerships
// Lead", "Email confirmed", "Writing the pitch") and the screen shows them.
// Every step is a sentence built here from plain facts: no log line, cost or
// limit ever reaches the agent.
async function step(pool, id, text) {
  if (!id || !text) return;
  const t = tidy(text, 160);
  await pool.query(`UPDATE agent_brand_asks SET steps = steps || jsonb_build_array(jsonb_build_object('t', $2::text, 'at', NOW()))
                     WHERE id = $1 AND status = 'working' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(steps) e WHERE e->>'t' = $2::text)`, [String(id), t])
    .catch((e) => console.error('[brand-request] step: ' + e.message));
}
// The research's own progress line -> the step an agent reads, or null.
function stepOf(msg, brand) {
  const m = String(msg || '');
  const c = m.match(/no partnerships or marketing person on record; (.+?) \(([^)]*)\) can connect us/i);
  if (c) return `No partnerships person on record. Found ${c[1].trim()}${c[2] && !/^no title$/i.test(c[2]) ? ', ' + c[2].trim() : ''}, who can pass it along`;
  let p = m.match(/(?:its own website names|its website names, and Hunter found the email of,|Hunter has) (.+?)(?: \(([^)]*)\))?(?:;|,) no search/i)
    || m.match(/search found (.+?) \(([^)]*)\)/i);
  if (p) return `Found ${p[1].trim()}${p[2] && !/^no title$/i.test(p[2]) ? ', ' + p[2].trim() : ''}`;
  if (/asked for by name|slot.* to fill|looking up /i.test(m)) return `Looking for the right person at ${brand}`;
  if (/email finder: .*\(passes\)/i.test(m) || /channel=email\b/i.test(m)) return 'Email confirmed. Writing the pitch';
  if (/undeliverable|could not be checked|not a named person's verified address/i.test(m)) return 'That email could not be confirmed. Trying another way';
  if (/passed over, no named contact|knows no one/i.test(m)) return `No named contact found at ${brand} yet`;
  if (/reviewer sent it back/i.test(m)) return 'A second read sent the pitch back';
  if (/^slot \d+: .+\(email\)/i.test(m)) return 'Pitch written and checked';
  return null;
}

// ── A LINKEDIN MESSAGE WHEN NO EMAIL CAN BE CONFIRMED (Dec 21 2026) ─────────
// JohnMark: "send them with a LinkedIn link ... draft a message that they can
// send". Built from the record only (the athlete's name, sport or position,
// school or team, the brand), never a stat, a price or a claim about the
// brand. Under 300 characters, the LinkedIn connection-note limit.
function linkedinNote({ person, athlete, agentName, brand }) {
  const to = first(person && person.name);
  const a = athlete || {};
  const what = String(a.position || a.sport || '').trim().toLowerCase();
  const where = String(a.team || a.school || '').trim();
  const who = [what, where ? (a.team ? 'for the ' + where : 'at ' + where) : ''].filter(Boolean).join(' ');
  const me = first(agentName);
  const lines = [
    `Hi ${to},`,
    `${me && me !== 'this athlete' ? `I'm ${me}, and I ` : 'I '}represent ${a.name || 'an athlete'}${who ? ', ' + who : ''}.`,
    `I'd like to talk with you about a partnership between ${first(a.name)} and ${brand}. If it's a fit, I'd love to set up a quick call. Thanks!`,
  ];
  let out = lines.join(' ');
  if (out.length > 300) out = `Hi ${to}, I represent ${a.name || 'an athlete'}. I'd like to talk with you about a partnership with ${brand}. If it's a fit, I'd love to set up a quick call. Thanks!`;
  return out.slice(0, 300);
}

// ── THE EMAIL WHEN IT IS DONE (Dec 21 2026) ─────────────────────────────────
// So nobody has to watch the screen: one email when the pitch is ready to
// approve, or when no email could be confirmed (with the person, LinkedIn and
// the message to send). Once per ask. Asked by the founder working in a
// client's account: the email goes to him, not the agent.
async function notify(pool, id, deps = {}) {
  const r = (await pool.query(`SELECT b.*, u.email AS agent_email, u.name AS agent_name FROM agent_brand_asks b LEFT JOIN users u ON u.id = b.agent_id WHERE b.id = $1`, [String(id)])).rows[0];
  if (!r || r.notified_at || !['ready', 'not_possible'].includes(r.status)) return { sent: false };
  if (!require('./agentEmail').enabled('brandRequestDone')) return { sent: false, why: 'off' };
  let to = r.agent_email;
  if (r.asked_by && String(r.asked_by) !== String(r.agent_id)) {
    const asker = (await pool.query(`SELECT email FROM users WHERE id = $1`, [String(r.asked_by)]).catch(() => ({ rows: [] }))).rows[0];
    if (asker && asker.email && asker.email === process.env.ADMIN_EMAIL) to = asker.email;
  }
  if (!to) return { sent: false, why: 'no address' };
  const claimed = await pool.query(`UPDATE agent_brand_asks SET notified_at = NOW() WHERE id = $1 AND notified_at IS NULL`, [String(id)]);
  if (!claimed.rowCount) return { sent: false };
  const v = view(r);
  const app = (process.env.APP_URL || 'https://mynildash.com').replace(/\/+$/, '') + '/app';
  const esc = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let subject, text, html;
  if (r.status === 'ready') {
    subject = `Your pitch to ${r.brand} is ready`;
    text = `${v.message}\n\nOpen NILDash to read it and approve it: ${app}\n\nNILDash`;
    html = `<p>${esc(v.message)}</p><p><a href="${esc(app)}">Open NILDash</a> to read it and approve it.</p><p>NILDash</p>`;
  } else {
    subject = `${r.brand}: no email we could confirm${v.contact ? ', but here is who to reach' : ''}`;
    text = `${v.message}${v.lookup ? `\n\nFind them on LinkedIn: ${v.lookup}` : ''}${v.linkedinNote ? `\n\nA message you can send:\n\n${v.linkedinNote}` : ''}\n\nNILDash`;
    html = `<p>${esc(v.message)}</p>${v.lookup ? `<p><a href="${esc(v.lookup)}">Find them on LinkedIn</a></p>` : ''}${v.linkedinNote ? `<p>A message you can send:</p><blockquote style="border-left:3px solid #ddd;margin:0;padding:6px 12px;color:#333">${esc(v.linkedinNote)}</blockquote>` : ''}<p>NILDash</p>`;
  }
  if (deps.send) { await deps.send({ to, subject, text, html }); return { sent: true, to }; }
  if (!process.env.RESEND_API_KEY) return { sent: false, why: 'no mail key' };
  const resend = require('./resendChecked').makeResend(process.env.RESEND_API_KEY);
  const out = await resend.emails.send({ from: process.env.NIGHTLY_DIGEST_FROM || 'NILDash <noreply@mynildash.com>', to, subject, text, html });
  if (out && out.error) throw new Error(out.error.message || JSON.stringify(out.error));
  return { sent: true, to };
}

// A MESSAGE SAVED BEFORE THE RULE (Dec 21 2026). Asks refused before Dec 20
// kept "tonight's AI ceiling is reached ($2.83 of $2.50)" as their saved
// message, and the list kept serving it: the customer-error guard caught it 24
// times an hour (X Shadyside). Every saved message is read through the same
// rule as a new one, so our costs and limits never leave the server.
const INTERNAL = /\$\s?\d|ceiling|\bcap\b|budget|allowance|credits?\b|pot is spent|NIGHT_AI|_USD\b|stack|undefined|ECONN|ETIMEDOUT|status code \d{3}/i;
function plainMessage(brand, msg) {
  if (!msg) return null;
  if (!INTERNAL.test(String(msg))) return msg;
  return `Something on our side stopped the research on ${brand || 'that brand'} before it finished. Nothing was sent. Try again.`;
}
function view(r) {
  return { id: r.id, brand: r.brand, status: r.status, message: plainMessage(r.brand, r.message), athlete: r.athlete_name || null, contact: r.contact || null,
    waiting: Array.isArray(r.waiting) ? r.waiting : [], at: r.created_at, doneAt: r.done_at || null,
    steps: (Array.isArray(r.steps) ? r.steps : []).map((x) => (x && x.t) || '').filter(Boolean),
    linkedinNote: r.status === 'not_possible' && r.detail && r.detail.linkedin ? r.detail.linkedin : null,
    // Where to look the person up when no email could be used.
    lookup: r.status === 'not_possible' && r.detail && r.detail.person && r.detail.person.name
      ? 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(r.detail.person.name + ' ' + r.brand)
      // Nobody on record at all: the brand's partnerships people on LinkedIn.
      : r.status === 'not_possible' && r.detail && r.detail.lookupBrand
        ? 'https://www.linkedin.com/search/results/people/?keywords=' + encodeURIComponent(r.brand + ' partnerships') : null };
}
const finish = (pool, id, status, message, extra = {}) => pool.query(
  `UPDATE agent_brand_asks SET status = $2, message = $3, athlete_id = COALESCE($4, athlete_id), athlete_name = COALESCE($5, athlete_name), contact = $6, waiting = $7::jsonb, detail = $8::jsonb, done_at = NOW() WHERE id = $1`,
  [id, status, tidy(message, 600), extra.athleteId || null, extra.athleteName || null, extra.contact || null, JSON.stringify(extra.waiting || []), JSON.stringify(extra.detail || null)]);

// Why the pipeline did not produce a card, in the agent's words.
function reasonFor(brand, r) {
  const t = (r && Array.isArray(r.tried) ? r.tried : []).filter((x) => x && AF.neverContactHit({ neverContact: [brand] }, x.brand)).pop() || null;
  const why = String((t && t.reason) || (r && r.note) || '').trim();
  if (/no contact name|no name found/i.test(why)) return `No marketing or partnerships contact could be found at ${brand} by name. NILDash does not write to a general inbox.`;
  if (/catch-all/i.test(why)) return `NILDash found the right person at ${brand}, but ${brand}'s email system will not confirm whether any address is real, so it could not be sure the pitch would reach them. Nothing was written.`;
  if (/catch-all|no verified|could not be verified|no format|no address/i.test(why)) return `A contact was found at ${brand}, but no email address for them could be verified, so nothing was written.`;
  if (/reviewer sent it back/i.test(why)) return `The pitch was written and then held back on a second read: ${why.replace(/^.*reviewer sent it back:\s*/i, '')}`;
  if (/could not write the middle|returned nothing usable/i.test(why)) return `The pitch to ${brand} was written twice and both drafts said something that is not on the athlete's record, so it was held back. Nothing was sent. Try again, or add the missing detail to the athlete's profile.`;
  if (/on hold/i.test(why)) return 'Outreach is on hold for that athlete.';
  if (/never-contact|already works with/i.test(why)) return `${brand} is on your list of brands you already work with.`;
  // OUR COSTS AND LIMITS ARE NEVER THE AGENT'S MESSAGE (Dec 20 2026): no
  // dollar figure, ceiling, cap, budget or credit count reaches an agent.
  if (/\$\s?\d|ceiling|\bcap\b|budget|allowance|credits?\b|pot is spent/i.test(why)) return `Something on our side stopped the research on ${brand} before it finished. Nothing was sent. Try again in a few minutes.`;
  if (t && t.fault) return `Something on our side failed while researching ${brand}. Try again in a few minutes.`;
  if (/already researched/i.test(why)) return `${brand} was already tried for this athlete today and nothing has changed since. Nothing was written.`;
  return why ? `${brand} could not be pitched: ${tidy(why, 240)}.` : `${brand} could not be pitched this time. Nothing was sent.`;
}

// Starts a request and returns at once; the work runs in the background.
// deps: { fill(pool, agentId, athlete, cand, brand), oneShot, facts, roster, sync }
async function start(pool, agentId, body = {}, deps = {}) {
  await ensureTable(pool);
  const today = (await pool.query(`SELECT COUNT(*)::int AS n FROM agent_brand_asks WHERE agent_id = $1 AND created_at > NOW() - INTERVAL '24 hours'`, [String(agentId)])).rows[0].n;
  if (today >= MAX_PER_DAY && !deps.rerun) return { ok: false, status: 429, error: `That is ${MAX_PER_DAY} brand requests today. More tomorrow.` };
  const pre = await precheck(pool, agentId, body, deps);
  if (!pre.ok) return pre;
  const id = 'br_' + Date.now().toString(36) + '_' + require('crypto').randomBytes(3).toString('hex');
  await pool.query(`INSERT INTO agent_brand_asks (id, agent_id, brand, athlete_ids, asked_by) VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [id, String(agentId), pre.brand, JSON.stringify(pre.athletes.map((a) => a.id)), body.askedBy || (deps.rerun ? 'rerun' : null)]);
  await step(pool, id, `Looking up ${pre.brand}`);
  const job = work(pool, agentId, id, pre, deps).catch(async (e) => {
    console.error('[brand-request] ' + id + ': ' + e.message);
    await finish(pool, id, 'failed', `Something on our side failed while researching ${pre.brand}. Nothing was sent. Try again in a few minutes.`).catch(() => {});
  }).then(() => (deps.noEmail ? null : notify(pool, id, { send: deps.send }).catch((e) => console.error('[brand-request] notify ' + id + ': ' + e.message))));
  if (deps.sync) await job;
  return { ok: true, id, brand: pre.brand };
}

async function work(pool, agentId, id, pre, deps) {
  const ident = await identify(pre.brand, deps);
  const brand = ident.name;
  if (brand !== pre.brand) await pool.query(`UPDATE agent_brand_asks SET brand = $2 WHERE id = $1`, [id, brand]).catch(() => {});
  const _dom = String(ident.website || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/.*$/, '');
  await step(pool, id, `Found ${brand}${_dom ? ' (' + _dom + ')' : ''}`);
  let athletes = pre.athletes.slice();
  if (!athletes.length) {
    const pick = await choose(brand, pre.roster, { oneShot: deps.oneShot || ((p, s, mt) => { const ai = require('../ai'); return require('../scanMeter').label({ site: 'brand-request.choose', agentId }, () => ai.oneShot(p, s, mt, ai.MODEL_FAST)); }) });
    if (!pick) return finish(pool, id, 'needs_athlete', `Which athlete is ${brand} for? Pick one and send it again.`);
    athletes = [pick];
    await step(pool, id, `Best fit on your roster: ${pick.name}`);
  }
  const lead = athletes[0];
  const waiting = athletes.slice(1).map((a) => ({ id: a.id, name: a.name }));
  const PB = require('./proBrands');
  const cands = await PB.targetsFor({ ...lead, athleteBrands: [], targetBrands: [{ brand, website: ident.website, category: ident.category, why: 'asked for by name' }] }, { oneShot: null, skip: [], tried: [] });
  const cand = cands[0];
  if (!cand) return finish(pool, id, 'declined', `${brand} cannot be pitched for ${lead.name}: it is a brand they already have a deal with, or a category NILDash does not pitch.`, { athleteId: lead.id, athleteName: lead.name, waiting });
  const fill = deps.fill || defaultFill;
  await step(pool, id, `Looking for the right person at ${brand}`);
  const onStep = (m) => { const t = stepOf(m, brand); if (t) step(pool, id, t); };
  const r = await fill(pool, agentId, lead, { ...cand, requested: true, altDomains: ident.parentWebsite ? [ident.parentWebsite] : undefined }, brand, { onStep });
  if (r && Number(r.filled) > 0) {
    // ONE EMAIL, EVERY ATHLETE NAMED (Dec 9 2026). Zane: two athletes, one
    // brand, "it should be one email with both of their names". The pitch
    // written for the first athlete gains one paragraph per other athlete,
    // built only from what is on their record, and the subject names them all.
    let included = [];
    if (waiting.length) {
      included = await combine(pool, agentId, lead, waiting, brand).catch((e) => { console.error('[brand-request] combine: ' + e.message); return []; });
    }
    const left = waiting.filter((w) => !included.some((x) => x.id === w.id));
    const card = (await pool.query(
      `SELECT contact_name, contact_title, channel, email_label FROM outreach_queue WHERE athlete_id = $1 AND state = 'queued' AND LOWER(brand_name) = LOWER($2) ORDER BY created_at DESC LIMIT 1`, [String(lead.id), cand.brand_name])
      .catch(() => ({ rows: [] }))).rows[0] || {};
    const who = card.contact_name ? `${card.contact_name}${card.contact_title ? ', ' + card.contact_title : ''}` : null;
    // SOMEONE WHO CAN CONNECT US (Dec 21 2026): not the partnerships or
    // marketing person, so the pitch asks them to pass it on, and says so.
    const DM = require('./dealMix');
    const connector = !!(card.contact_title && !DM.contactTitleOk(card.contact_title, { owner: true }).ok);
    if (connector) await passAlong(pool, lead.id, cand.brand_name).catch((e) => console.error('[brand-request] pass-along: ' + e.message));
    const both = included.length ? ` One email names ${[lead, ...included].map((x) => first(x.name)).join(' and ')}.` : '';
    const more = left.length ? ` ${left.map((w) => first(w.name)).join(' and ')} ${left.length === 1 ? 'is' : 'are'} next in line for ${brand}: one brand gets one email at a time, so they are offered once this one is answered or runs its course.` : '';
    const unsure = /not confirmed/i.test(String(card.email_label || '')) ? ` Their email was found but ${brand}'s mail server will not confirm any address, so the card is marked "Found, not confirmed".` : '';
    const names = [lead, ...included].map((x) => x.name).join(' and ');
    const head = connector
      ? `A pitch to ${brand} for ${names}, written to ${who}, is waiting for your approval. ${brand} has no partnerships or marketing person on record, so the email asks ${first(card.contact_name)} to pass it to whoever handles partnerships.`
      : `A pitch to ${brand} for ${names}${who ? ', written to ' + who : ''}, is waiting for your approval.`;
    return finish(pool, id, 'ready', `${head}${both}${lead._chosenWhy ? ' Chosen because: ' + lead._chosenWhy : ''}${unsure}${more}`,
      { athleteId: lead.id, athleteName: lead.name, contact: who, waiting: left, detail: { channel: card.channel || null, included: included.map((x) => x.name) } });
  }
  // NEVER EMPTY-HANDED. No email NILDash will stand behind is not the end:
  // the person it found is named, so the agent can reach them directly.
  const tr = ((r && r.tried) || []).filter((x) => x && x.person && x.person.name && AF.neverContactHit({ neverContact: [brand] }, x.brand)).pop();
  const who = tr ? tr.person : null;
  // Every requested brand is a 'national' candidate, so size is read from what
  // identify() found, not from the candidate (it called every shop a big brand).
  const _big = !!ident.parent || /\b(inc|corp|corporation|company|brands)\b/i.test(String(ident.name || ''));
  const reach = who ? ` The person to reach is ${who.name}${who.title ? ', ' + tidy(who.title, 90) : ''}. Look them up on LinkedIn and send them the message below.`
    : ` Find ${brand}'s partnerships people on LinkedIn with the link below.${_big ? ` Big brands often run athlete deals through an agency, so their agency may be the better door.` : ''}`;
  let linkedin = null;
  if (who) {
    const ag = (await pool.query(`SELECT name FROM users WHERE id = $1`, [String(agentId)]).catch(() => ({ rows: [] }))).rows[0] || {};
    linkedin = linkedinNote({ person: who, athlete: lead, agentName: ag.name, brand });
  }
  return finish(pool, id, 'not_possible', reasonFor(brand, r) + reach, { athleteId: lead.id, athleteName: lead.name, waiting,
    contact: who ? `${who.name}${who.title ? ', ' + tidy(who.title, 90) : ''}` : null,
    detail: { ident, person: who, note: r && r.note, tried: ((r && r.tried) || []).slice(-3), linkedin, lookupBrand: !who } });
}

// The pass-along line, once, before the sign-off of the pitch waiting for approval.
const PASS_ALONG = "If partnerships aren't your area, I'd be grateful if you could pass this along to whoever handles them.";
async function passAlong(pool, athleteId, brand) {
  const d = (await pool.query(
    `SELECT l.id, l.body_html FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
      WHERE q.athlete_id = $1 AND q.state = 'queued' AND LOWER(q.brand_name) = LOWER($2) AND l.status = 'draft' AND l.sent_at IS NULL
      ORDER BY q.created_at DESC LIMIT 1`, [String(athleteId), brand])).rows[0];
  if (!d || !d.body_html || d.body_html.includes('pass this along')) return false;
  const paras = String(d.body_html).split(/(?=<p[ >])/i);
  let at = paras.findIndex((p) => /^<p[^>]*>\s*(thanks|thank you|best|cheers|sincerely|regards|talk soon|looking forward)/i.test(p));
  if (at < 0) at = Math.max(0, paras.length - 1);
  paras.splice(at, 0, `<p>${PASS_ALONG}</p>`);
  await pool.query(`UPDATE outreach_logs SET body_html = $2, updated_at = NOW() WHERE id = $1 AND sent_at IS NULL`, [d.id, paras.join('')]);
  return true;
}

// The other athletes, added to the first one's pitch. -> [{ id, name }] added.
function lineFor(a, brand) {
  const d = a.data || {};
  const name = String(d.name || a.name || '').trim();
  if (!name) return null;
  const pos = String(d.position || '').trim();
  const where = String(d.team || d.school || '').trim();
  const desc = [pos || (d.sport ? String(d.sport).toLowerCase() : ''), where ? (d.team ? 'for the ' + where : 'at ' + where) : ''].filter(Boolean).join(' ');
  const known = String(d.knownFor || d.stats || '').split(/(?<=[.!])\s+/)[0].replace(/\.$/, '').trim();
  const lines = [`We also work with ${name}${desc ? ', ' + desc : ''}.`];
  if (known && known.length <= 160 && !/\$\s?\d/.test(known)) lines.push(`${known}.`);
  lines.push(`We think ${first(name)} would be a great fit for ${brand} as well.`);
  return lines.join(' ');
}
async function combine(pool, agentId, lead, others, brand) {
  const draft = (await pool.query(
    `SELECT l.id, l.subject, l.body_html FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
      WHERE q.athlete_id = $1 AND q.state = 'queued' AND LOWER(q.brand_name) = LOWER($2) AND l.status = 'draft' AND l.sent_at IS NULL
      ORDER BY q.created_at DESC LIMIT 1`, [String(lead.id), brand])).rows[0];
  if (!draft) return [];
  const rows = (await pool.query(`SELECT id, data FROM athletes WHERE id = ANY($1::text[]) AND agent_id = $2`, [others.map((o) => String(o.id)), String(agentId)])).rows;
  const added = [];
  const paras = String(draft.body_html || '').split(/(?=<p>)/);
  const leadFirst = first(lead.name).toLowerCase();
  let at = -1;
  paras.forEach((p, i) => { if (p.toLowerCase().includes(leadFirst)) at = i; });
  if (at < 0) at = Math.max(0, paras.length - 3);
  const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const extra = [];
  for (const o of others) {
    const row = rows.find((r) => r.id === String(o.id));
    const line = row && lineFor({ name: o.name, data: row.data || {} }, brand);
    if (!line) continue;
    extra.push('<p>' + esc(line) + '</p>');
    added.push({ id: o.id, name: o.name });
  }
  if (!added.length) return [];
  paras.splice(at + 1, 0, ...extra);
  const names = [lead, ...added].map((x) => x.name);
  const subject = names.length === 2 ? `${names[0]}, ${names[1]} and ${brand}` : `${names.slice(0, -1).join(', ')}, ${names[names.length - 1]} and ${brand}`;
  await pool.query(`UPDATE outreach_logs SET body_html = $2, subject = $3, updated_at = NOW() WHERE id = $1 AND status = 'draft' AND sent_at IS NULL`, [draft.id, paras.join(''), subject]);
  return added;
}

// The night's own fill, for one athlete, with the request as the whole slate.
async function defaultFill(pool, agentId, athlete, cand, brand, hooks = {}) {
  const job = require('../jobs/outreachQueue');
  const OQ = require('./outreachQueue');
  const qRow = (await job.loadAthletesForQueue(pool, agentId, athlete.id))[0];
  if (!qRow) return { filled: 0, note: 'athlete not found' };
  const agentFirstName = require('./agentName').pitchSignOffName({ name: qRow.agent_name, email: qRow.agent_email, sign_first_name: qRow.agent_sign_first_name });
  if (!agentFirstName) return { filled: 0, note: 'no agent name to sign with' };
  let lc = {};
  try { lc = (await job.localContextFor(qRow)) || {}; } catch (_) { lc = {}; }
  return job.fillAthlete(pool, {
    agentId: qRow.agent_id, athleteId: qRow.id, athleteName: qRow.name, agentFirstName,
    athleteRow: qRow.data || null, signature: require('./signature').signatureOf(qRow),
    budget: OQ.newBudget(job.CAP_USD), region: lc.region || job.regionForAthlete(qRow), regionFault: lc.fault || null,
    athleteProfile: lc.profile || undefined,
    requestBrand: brand, retryCands: [cand], maxSlots: 1, noWiden: true, keepStale: true,
    // AN AGENT'S OWN ASK IS NOT THE NIGHT (Dec 20 2026). The night's AI
    // ceiling (services/nightCap) counts from 6 pm to 6 pm, so after a night
    // that reached it every "Pitch a brand" the next day was refused with
    // "tonight's AI ceiling is reached ($2.82 of $2.50)". The ceiling is for
    // the nightly run. This path has its own limits: MAX_PER_DAY asks per
    // agent and one lookup's budget each.
    nightCapOff: true,
    onProgress: (m) => { console.log('[brand-request] ' + m); try { if (hooks.onStep) hooks.onStep(m); } catch (_) { /* a step never stops the research */ } },
  });
}

module.exports = { dismiss, passAlong, PASS_ALONG, plainMessage, stepOf, step, linkedinNote, notify, lineFor, combine, detail, ensureTable, precheck, identify, tidyName, choose, start, get, list, reasonFor, CONTACTED_DAYS, MAX_ATHLETES, MAX_PER_DAY };
