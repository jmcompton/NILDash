'use strict';
// ── FOLLOW-UPS, WITH THE SAME APPROVE BUTTON ────────────────────────────────
//
// 52 businesses contacted, 2 replies, and not one follow-up ever reached a
// business. Three reasons, all in the old code:
//   1. closer.scheduleNextTouch wrote touch 2 the moment touch 1 sent, with an
//      EMPTY BODY, and nothing ever wrote one. On Home it read "This draft has
//      no body yet."
//   2. It was stamped created_at = the send, and shiftReport expires every
//      draft 7 days after created_at. Touch 3 was due at +9 days: it expired
//      before it was due, every time.
//   3. A reply never stopped anything. markReplied stamped the reply on the
//      row it threaded to and left the pending follow-up live.
//
// Now: a follow-up is written WHEN IT IS DUE, with its body, as an ordinary
// draft in the agent's morning queue (same card, same Approve, same send path
// with every guard in closer.releaseDue). Nothing is sent without the agent.
//
//   touch 1  the first email
//   touch 2  4 days after touch 1, no reply
//   touch 3  7 days after touch 2, no reply. The last, and the easiest to say no to.
//   then     done; the address rests 90 days (sendRules)
//
// IT NEVER STARTS, OR IT STOPS, when any of these is true:
//   they replied (to any touch, in any connected mailbox, or marked by hand)
//   the address bounced, unsubscribed or is suppressed
//   the agent marked it dead, not interested, signed, or skipped a follow-up
//   the first email never actually sent
//
// WHAT IT SAYS. Never "just following up", "checking in", "circling back",
// "bumping this" -- the cold agent's banned list, plus those. Every follow-up
// carries something the earlier touches did not: a concrete deliverable with
// a count, something the athlete has on record, a smaller way to start.
// NO PRICES: pitchWriter's rule, the one slip that reaches a business as a
// real number. And no sentence from an earlier touch is ever reused.
//
// IT NAMES NO OTHER BUSINESS. The last touch used to offer "a joint night
// with <another business> nearby", and the other business was whichever came
// first in the alphabet in that market: an insurance company was offered a
// joint night with a hardware store whose name starts with a digit. Nobody
// had agreed to it and it made no sense. A follow-up now talks about the
// business it is written to and the athlete, and nothing else
// (checkFollowUp refuses a body that carries the old lines).

const suppression = require('./suppression');
const SIG = require('./signature');

const GAP_DAYS = { 2: 4, 3: 7 };
const MAX_TOUCHES = 3;
const REST_DAYS = 90;
// Sent more than this long ago and never followed: too old to pick up again.
const LOOKBACK_DAYS = parseInt(process.env.FOLLOWUP_LOOKBACK_DAYS, 10) || 60;
const DAY = 86400000;

// The old last-touch lines (see the header). Any draft still carrying one is
// rewritten at start-up (retireOldDrafts) and refused here.
const OTHER_BUSINESS = /\bjoint night with\b|\bpair with another local spot\b/i;
// A real email has a greeting, a point and a name under it.
const MIN_WORDS = 12;

let _coldBanned = [];
try { _coldBanned = require('./coldAgent').BANNED || []; } catch (_) { _coldBanned = []; }
const BANNED = _coldBanned.concat([
  /follow(ing|ed)?[- ]?up/i, /check(ing)?[- ]in\b/i, /circl(e|ing) back/i, /\bbump(ing)?\b/i,
  /touch(ing)? base/i, /just (wanted|checking|circling|following)/i, /\bper my (last|previous)\b/i,
  /\bas (i|we) (mentioned|said)\b/i, /\bin case (you|it) (missed|got)\b/i, /did you (get|see) my/i,
  /\bmy (last|previous|earlier) (email|note|message)\b/i, /\bfloat(ing)? this\b/i, /\bresurfac/i,
]);

// ── WHAT A BUSINESS OF THIS KIND COULD GET, AS A COUNT ─────────────────────
// Whole words only, most specific first. "bar" used to match a barbershop and
// "shop" a bookshop; an emergency vet matched nothing sensible. A kind of
// business with no natural fit gets the plain default.
const DELIVERABLES = [
  [/\b(salon|barber\w*|spa|beauty|nails?|lash\w*|tattoo)\b/i,
    'one reel filmed at the shop and two story mentions'],
  [/\b(gym|fitness|crossfit|yoga|pilates|training|martial|boxing|climbing)\b/i,
    'four short training videos filmed at the gym over a month'],
  [/\b(dental|dentist\w*|orthodont\w*|optometr\w*|eye care|veterinar\w*|animal|pet)\b/i,
    'two posts and one visit to the office'],
  [/\b(clinic|chiropract\w*|physical therapy|wellness|massage|recovery)\b/i,
    'one recovery-day video at the clinic and two story mentions'],
  [/\b(auto|cars?|dealer\w*|tires?|detailing|motors?)\b/i,
    'one photo shoot on the lot and two posts the dealership can reuse'],
  [/\b(restaurant|food|cafe|coffee|bakery|pizza\w*|grill|brew\w*|tacos?|burgers?|bbq|dessert|ice cream|deli|diner|kitchen|eatery|bar)\b/i,
    'two Instagram posts and one in-store meet-up'],
  [/\b(apparel|clothing|boutique|outfitters?|shoes?|sporting goods|sportswear)\b/i,
    'three posts wearing the product and one in-store signing'],
  [/\b(bank|credit union|insurance|realty|real estate|law|financial|mortgage)\b/i,
    'one appearance at a community event and two posts'],
];
const DEFAULT_DELIVERABLE = 'two Instagram posts and one appearance at the business';
function deliverableFor(category, brand) {
  const s = `${category || ''} ${brand || ''}`;
  for (const [re, d] of DELIVERABLES) if (re.test(s)) return d;
  return DEFAULT_DELIVERABLE;
}

// ── TEXT ────────────────────────────────────────────────────────────────────
function textOf(html) {
  return String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').trim();
}
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function words(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean); }
function shingles(s, n) {
  const w = words(s), out = new Set();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}
function sentencesOf(s) {
  return String(s || '').split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter((x) => words(x).length >= 4);
}

// NEVER REUSES AN EARLIER TOUCH. No sentence of an earlier touch appears, and
// no run of seven words is shared (a greeting and a sign-off are too short to
// count, and the business name alone is not a run).
// The approved ask may repeat the first email's: asking again is the point.
const STOCK_ASK = 'would you be open to a quick call about';
function reuses(body, earlier) {
  const b = textOf(body).toLowerCase();
  const bs = shingles(b, 7);
  for (const e of earlier || []) {
    const et = textOf(e);
    for (const sent of sentencesOf(et)) if (b.includes(sent.toLowerCase())) return 'repeats a sentence from an earlier email: "' + sent.slice(0, 80) + '"';
    for (const sh of shingles(et, 7)) if (bs.has(sh) && !STOCK_ASK.includes(sh)) return 'repeats a phrase from an earlier email: "' + sh + '"';
  }
  return null;
}

function checkFollowUp({ subject, body, earlier, touch }) {
  const problems = [];
  const all = `${subject || ''}\n${textOf(body)}`;
  // The subject threads ("Re: ...") and is the first email's, so it is not
  // held to the reuse rule; the body is.
  for (const re of BANNED) if (re.test(textOf(body))) problems.push('uses a phrase it may not: ' + re.source);
  try {
    const W = require('./pitchWriter');
    if (W.containsPrice(all)) problems.push('names a price');
    // The first pitch's season rule holds here too: we do not hold the
    // schedule, so a follow-up never anchors on one.
    const lint = W.lintMessage(textOf(body), {});
    for (const p of (lint && lint.problems) || []) if (/season|practice schedule/i.test(p)) problems.push(p);
  } catch (_) { /* rules unavailable */ }
  const r = reuses(body, earlier);
  if (r) problems.push(r);
  if (OTHER_BUSINESS.test(textOf(body))) problems.push('offers a tie-in with another business nobody agreed to');
  if (words(textOf(body)).length < MIN_WORDS) problems.push('has almost nothing in it');
  if (Number(touch) >= MAX_TOUCHES && !/(tell me|let me know) and i( will|'ll|\u2019ll) stop/i.test(textOf(body))) problems.push('the last touch must make no easy to say');
  return problems;
}

// ── THE MATERIAL ────────────────────────────────────────────────────────────
// Only what we hold: the card, the athlete record, the market the card was
// found in. Nothing is invented and nothing is dated.
async function materialFor(pool, root) {
  const card = (await pool.query(
    `SELECT contact_name, business_category, category_key, market_key, lane
       FROM outreach_queue WHERE outreach_log_id = $1 ORDER BY id DESC LIMIT 1`, [root.id]).catch(() => ({ rows: [] }))).rows[0] || {};
  const ath = (await pool.query(`SELECT data FROM athletes WHERE id = $1`, [root.athlete_id]).catch(() => ({ rows: [] }))).rows[0];
  const a = (ath && ath.data) || {};
  // Signed by whoever sends it: the teammate who works the athlete, when they
  // have their own mailbox (services/teamSender), else the agent.
  const _who = await require('./teamSender').sender(pool, root.agent_id, root.athlete_id, null).catch(() => null);
  const agent = (_who && _who.memberId && _who.user)
    || (await pool.query(`SELECT name, email, signature_text, scheduling_url, sign_first_name FROM users WHERE id = $1`, [root.agent_id]).catch(() => ({ rows: [] }))).rows[0] || {};
  const category = card.business_category || card.category_key || root.category_key || null;
  const first = String(card.contact_name || '').trim().split(/\s+/)[0] || null;
  return {
    contactFirst: first && /^[A-Za-z][A-Za-z'-]+$/.test(first) ? first : null,
    brand: root.brand_name || 'your business',
    category,
    athlete: { name: a.name || null, first: String(a.name || '').split(/\s+/)[0] || null, sport: a.sport || null,
      position: a.position || null, school: a.school || a.team || null,
      stats: a.stats ? String(a.stats).replace(/\s+/g, ' ').trim().slice(0, 140) : null,
      knownFor: a.knownFor ? String(a.knownFor).replace(/\s+/g, ' ').trim().slice(0, 140) : null },
    deliverable: deliverableFor(category, root.brand_name),
    // Their "First name for sign-offs" under AGENT_SETUP_ON when set
    // (services/agentName.signOffSetting); otherwise the first word, as before.
    agentFirst: require('./agentName').signOffSetting(agent) || String(agent.name || '').split(/\s+/)[0] || null,
    signature: SIG.signatureOf(agent),
  };
}

// ── THE WRITING ─────────────────────────────────────────────────────────────
// Short, specific, and different every touch. Several phrasings per idea, and
// the first one that clears the reuse rule against what was already sent wins.
function linesFor(m, touch) {
  const who = m.athlete.name || 'our athlete';
  const whoFirst = m.athlete.first || who;
  const out = [];
  const fact = m.athlete.stats || m.athlete.knownFor;
  if (touch === 2) {
    out.push({ key: 'deliverable', lines: [
      `Here is something concrete for ${m.brand}: ${m.deliverable}, with ${whoFirst} on camera and the content yours to keep.`,
      `A specific version for ${m.brand}: ${m.deliverable}. You approve every post before it goes up.`,
    ] });
    if (fact) out.push({ key: 'season', lines: [`A bit more on ${whoFirst}: ${fact}.`, `For context on ${whoFirst}: ${fact}.`] });
    out.push({ key: 'ask', lines: ['Would a ten-minute call this week be useful?', 'Is that worth a short call?', 'Want me to send over how that would run?'] });
  } else {
    // The last note: a smaller way in, and an easy no. Nothing else.
    out.push({ key: 'smaller', lines: [
      `Last note from me on this. If a full partnership is more than ${m.brand} wants right now, it can start small: one post and one visit from ${whoFirst}, and you see how your customers respond.`,
      `One last thought: this can start with a single post and one visit from ${whoFirst}, nothing longer, so ${m.brand} can judge it before doing more.`,
    ] });
    out.push({ key: 'no', lines: [`If this is not for ${m.brand}, tell me and I will stop.`, 'If this is not a fit, tell me and I will stop.'] });
  }
  return out;
}

// ── THE NUDGE (Dec 8 2026) ──────────────────────────────────────────────────
// A follow-up is a short note that puts the first email back in front of
// them. It does not pitch a new idea: "One simple way to start would be..."
// on every follow-up read as a template and buried the first email under a
// second pitch. Fixed wording, three ways to say each touch so a business
// never gets the same lines twice, the athlete and business by name, and the
// last one gives an easy no. No model is called.
// THE APPROVED WORDING (Dec 14 2026): one way to say each touch, word for
// word as the founder approved it. No stats and no new facts: a number the
// database got wrong would go out unread under the agent's name.
const NUDGES = {
  2: [
    (x) => `Sending my note about ${x.ath} back to the top of your inbox. Would you be open to a quick call about ${x.athFirst} working with ${x.brand}?`,
  ],
  3: [
    (x) => `Last note from me on ${x.athFirst}. If ${x.brand} isn't looking at athlete partnerships right now, no problem, just let me know and I'll stop. If you are, I'd love to talk.`,
  ],
};
function _pickStart(seed) { let h = 0; for (const ch of String(seed || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; }
// -> { html, text, material: ['nudge'], variant } or null. opts.seed varies the
// wording by thread; opts.skip leaves out a variant (the one being replaced).
function nudge(m, touch, earlier, opts = {}) {
  const SIG = require('./signature');
  const t = Number(touch) >= MAX_TOUCHES ? 3 : 2;
  const list = NUDGES[t];
  const ath = (m.athlete && m.athlete.name) || 'my athlete';
  const x = { ath, athFirst: (m.athlete && m.athlete.first) || ath, brand: m.brand || 'your business' };
  const greet = m.contactFirst ? `Hi ${m.contactFirst},` : 'Hi,';
  const start = _pickStart(opts.seed) % list.length;
  for (let k = 0; k < list.length; k++) {
    const v = (start + k) % list.length;
    if (opts.skip != null && v === opts.skip && list.length > 1) continue;
    let text = [greet, list[v](x), m.agentFirst || ''].filter(Boolean).join('\n\n');
    text = SIG.appendText(text, m.signature);
    const html = text.split(/\n\n/).map((p) => '<p>' + String(p).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>') + '</p>').join('');
    // The approved wording points back at the first email on purpose, so it
    // is not held to the reuse rule (a pitch that also asked "would you be
    // open to a quick call" would refuse it); every other rule holds.
    if (!checkFollowUp({ subject: '', body: html, earlier: [], touch: t }).length) return { html, text, material: ['nudge'], variant: v };
  }
  return null;
}

function compose(m, touch, earlier) {
  const greet = m.contactFirst ? `Hi ${m.contactFirst},` : 'Hi,';
  const parts = linesFor(m, touch);
  const chosen = [];
  for (const p of parts) {
    let pick = null;
    for (const line of p.lines) {
      if (!reuses(line, earlier)) { pick = line; break; }
    }
    if (pick) chosen.push({ key: p.key, line: pick });
  }
  // NEVER ONLY AN ASK. Every idea for this touch was already said: offer the
  // smaller first step instead, and failing that there is nothing new to send
  // (checkFollowUp refuses it and the run reports it).
  if (!chosen.some((c) => c.key !== 'ask' && c.key !== 'no')) {
    const smaller = [
      `It can also start smaller: a single post and a visit, to see how ${m.brand}'s customers respond.`,
      `A lighter way to try it: one post and one visit from ${m.athlete.first || 'the athlete'}, nothing longer.`,
    ].find((l) => !reuses(l, earlier));
    if (smaller) chosen.unshift({ key: 'smaller', line: smaller });
  }
  const sign = m.agentFirst ? m.agentFirst : '';
  // The idea, then the question (or the easy no) on a line of its own.
  const closeKeys = new Set(['ask', 'no']);
  const paras = [greet, chosen.filter((c) => !closeKeys.has(c.key)).map((c) => c.line).join(' '), chosen.filter((c) => closeKeys.has(c.key)).map((c) => c.line).join(' ')].filter(Boolean);
  if (sign) paras.push(sign);
  let text = paras.join('\n\n');
  text = SIG.appendText(text, m.signature);
  const html = text.split(/\n\n/).map((p) => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>').join('');
  return { html, text, material: chosen.map((c) => c.key) };
}

function subjectFor(subject, touch) {
  const s = String(subject || '').trim();
  const base = !s ? 'An idea for you' : (/^re:/i.test(s) ? s : 'Re: ' + s);
  if (Number(touch) >= 3) return /\(last note\)$/i.test(base) ? base : base + ' (last note)';
  return base;
}

// ── THE CHAIN AND WHY IT STOPS ──────────────────────────────────────────────
async function chainOf(pool, rootId) {
  return (await pool.query(
    `SELECT * FROM outreach_logs WHERE id = $1 OR parent_id = $1 ORDER BY COALESCE(touch_no, 1), created_at`, [rootId])).rows;
}

// Every stop, in words, or null. Read fresh, so it is as true at Approve and
// at send as it was when the card was written.
// A reason that is not a stop: the address check could not run this pass, so
// the follow-up waits for the next one. Never written to the row.
const HOLD = 'hold: ';
const isHold = (why) => typeof why === 'string' && why.startsWith(HOLD);

// opts.atSend: called by the send loop, which verifies the address itself
//   (sendGate.check, live, right after this), so only a known-invalid stops.
// opts.gateDeps: { verifier } for tests.
async function stopReason(pool, root, chain, opts = {}) {
  chain = chain || await chainOf(pool, root.id);
  if (!root.sent_at) return 'the first email never sent';
  if (chain.some((c) => c.replied_at)) return 'they replied';
  // An athlete on hold (in the portal, say) gets no follow-ups either, until the hold comes off.
  if (root.athlete_id) {
    const h = await pool.query(`SELECT data->>'outreachHold' AS h FROM athletes WHERE id = $1`, [String(root.athlete_id)]).catch(() => ({ rows: [] }));
    if (h.rows[0] && String(h.rows[0].h) === 'true') return HOLD + 'outreach is on hold for this athlete';
  }
  const addr = suppression.normalize(root.sent_to_email);
  if (!addr) return 'no address on the first email';
  const sup = await suppression.isSuppressed(pool, addr).catch(() => ({ suppressed: false }));
  if (sup && sup.suppressed) return sup.reason || 'the address is suppressed';
  // ── NEVER A FOLLOW-UP TO AN ADDRESS NOBODY VERIFIED (SEND_GATE_ON) ─────
  // A follow-up to an address that was never verified valid, or that has
  // verified invalid since the first email, is the same bounce twice more.
  // Known valid at the first send (recorded on the row), or valid in the
  // cache; never an invalid verdict since.
  if (require('./sendGate').ON()) {
    const SG = require('./sendGate');
    const v = await SG.verificationOf(pool, addr);
    if (v && v.result === 'invalid') return `the address verified invalid${v.checked_at && new Date(v.checked_at) > new Date(root.sent_at) ? ' since the first email' : ''} (${v.detail || 'the verifier says invalid'})`;
    if (!opts.atSend && root.send_verify_status !== 'valid' && !(v && v.result === 'valid')) {
      const cat = SG.categoryOf(v);
      if (cat === 'catch-all') return 'the address is on a domain that accepts any address, so it cannot be verified and no follow-up goes to it';
      // No check on record, or a check that got no answer: check it NOW
      // instead of giving up on a thread nobody ever verified. (Nov 13: follow-
      // ups died as "never verified (no check on record)" for addresses that
      // were simply never asked about.) The send loop checks again at send.
      const who = await SG.contactNameFor(pool, root).catch(() => null);
      const g = await SG.check(pool, { email: addr, contactName: who, agentId: root.agent_id, athleteId: root.athlete_id, business: root.brand_name },
        opts.gateDeps || {}).catch((e) => ({ ok: false, retry: true, why: 'the address check failed on our side: ' + e.message }));
      if (g.retry) return HOLD + g.why;
      if (!g.ok) return `the address did not verify (${g.why}), so no follow-up goes to it`;
    }
  }
  // A reply that reached a connected mailbox and has not been matched yet.
  const inbound = (await pool.query(
    `SELECT 1 FROM emails e WHERE e.user_id = $1 AND e.direction = 'received' AND LOWER(e.from_address) = $2 AND e.sent_at > $3 AND COALESCE(e.subject, '') !~* '^(automatic reply|auto[- ]?reply|out of (the )?office|autoreply|auto:|away from)' LIMIT 1`,
    [root.agent_id, addr, root.sent_at]).catch(() => ({ rows: [] }))).rows[0];
  if (inbound) return 'they replied (in the connected mailbox)';
  // What the agent said on the card or the ledger: replied, no, signed, dead.
  const card = (await pool.query(
    `SELECT outcome, replied_at FROM outreach_queue WHERE outreach_log_id = $1 OR (athlete_id = $2 AND LOWER(brand_name) = LOWER($3) AND state = 'sent')
      ORDER BY (outcome IS NOT NULL) DESC LIMIT 1`, [root.id, root.athlete_id, root.brand_name || '']).catch(() => ({ rows: [] }))).rows[0];
  if (card && card.replied_at) return 'they replied';
  if (card && card.outcome && card.outcome !== 'no_reply') return `the agent marked it ${card.outcome === 'closed' ? 'signed' : card.outcome}`;
  const led = (await pool.query(
    `SELECT state, outcome FROM brand_engagement WHERE athlete_id = $1 AND (brand_key = $2 OR LOWER(brand_name) = LOWER($3)) LIMIT 1`,
    [root.athlete_id, root.brand_key || '', root.brand_name || '']).catch(() => ({ rows: [] }))).rows[0];
  if (led && ['responded', 'closed', 'dead'].includes(led.state)) return led.state === 'dead' ? 'the agent marked it dead' : 'they ' + (led.state === 'closed' ? 'signed' : 'replied');
  // A follow-up the agent skipped ends the sequence: that was a no from them.
  if (chain.some((c) => Number(c.touch_no || 1) > 1 && (c.status === 'skipped' || (c.cadence_stopped_at && c.body_html && /skip/i.test(c.cadence_stop_reason || ''))))) return 'the agent skipped a follow-up';
  return null;
}

// ── REPLIES AND BOUNCES IN CONNECTED MAILBOXES ──────────────────────────────
// emailSync copies every agent's Gmail / Outlook / IMAP into `emails`, and
// nothing ever matched a received message back to the outreach it answered.
// A business that wrote back to the agent's own inbox was never a reply here.
// ── WHO COUNTS AS HAVING REPLIED (Dec 8 2026) ───────────────────────────────
// Two replies were missed on one account in a week. The mailbox scan matched a
// reply ONLY when it came from the exact address we wrote to, so an owner
// answering from another address, or a colleague answering for them, was
// never seen. And a card the agent marked "replied" by hand stamped the card
// and the pipeline but not the email's own record, which is what the inbox,
// the reply alert and the weekly report all read.
//
// A reply is now any received email, after ours, that is not an auto-reply or
// a bounce, and is EITHER from the address we wrote to (as before) OR from
// anyone at all with a subject that is exactly ours behind "Re:" (a colleague,
// or the owner on a personal address). "Anyone at the same domain" was tried
// and dropped: two people pitched at one company would each be marked by the
// other's answer.
// And a card marked replied, declined or closed by hand marks the email too.
const FREE_MAIL = ['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'icloud.com', 'aol.com', 'me.com', 'live.com', 'msn.com', 'comcast.net', 'att.net', 'protonmail.com', 'proton.me', 'ymail.com', 'mail.com'];
const ADDR_SQL = (col) => `LOWER(SUBSTRING(${col} FROM '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}'))`;
const SUBJ_SQL = (col) => `LOWER(BTRIM(REGEXP_REPLACE(COALESCE(${col}, ''), '^(\\s*(re|fw|fwd)\\s*:\\s*)+', '', 'i')))`;
// NOT THE AGENT'S OWN EMAIL (Dec 8 2026). A copy of the agent's own
// follow-up ("Re: Quick idea for Pet Wants...") sitting in their mailbox was
// read as the business replying: Jamond was told Pet Wants wrote back, and
// nobody had. A reply comes from someone other than the agent: not their
// sign-in address, not any mailbox they connected, not anyone at their own
// domain (a colleague), and not NILDash.
const _FROM_ADDR = `LOWER(COALESCE(SUBSTRING(e.from_address FROM '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+'), e.from_address, ''))`;
const NOT_SELF = `${_FROM_ADDR} NOT IN (SELECT LOWER(email_address) FROM email_accounts WHERE user_id = l.agent_id)
                        AND ${_FROM_ADDR} <> LOWER(COALESCE((SELECT email FROM users WHERE id = l.agent_id), ''))
                        AND SPLIT_PART(${_FROM_ADDR}, '@', 2) NOT IN (SELECT SPLIT_PART(LOWER(email_address), '@', 2) FROM email_accounts WHERE user_id = l.agent_id AND SPLIT_PART(LOWER(email_address), '@', 2) NOT IN (${FREE_MAIL.map((d) => `'${d}'`).join(', ')}))
                        AND SPLIT_PART(${_FROM_ADDR}, '@', 2) <> 'mynildash.com'`;
const NOT_AUTO = `COALESCE(e.subject, '') !~* '^(automatic reply|auto[- ]?reply|out of (the )?office|autoreply|undeliverable|delivery status|mail delivery)'
                        AND LOWER(e.from_address) !~ '(mailer-daemon|postmaster|no-?reply|donotreply|do-not-reply|notifications?@|newsletter)'
                        AND ${NOT_SELF}`;

// A card marked by hand is a reply on the email's record too. Idempotent.
async function syncCardReplies(pool, { agentId } = {}) {
  const FU = require('./followUpAutomation');
  const rows = (await pool.query(
    `SELECT l.id, q.replied_at, q.outcome FROM outreach_queue q JOIN outreach_logs l ON l.id = q.outreach_log_id
      WHERE q.replied_at IS NOT NULL AND l.replied_at IS NULL AND l.sent_at IS NOT NULL ${agentId ? 'AND l.agent_id = $1' : ''}`, agentId ? [agentId] : [])
    .catch((e) => { console.error('[followUps] card replies:', e.message); return { rows: [] }; })).rows;
  for (const r of rows) await FU.markReplied(r.id, r.replied_at, { via: 'card', subject: null, text: null, from: null }).catch((e) => console.error('[followUps] card reply:', e.message));
  return rows.length;
}

// The words of a received email: its text part, or its HTML read as text.
function _replyText(r) {
  const t = String((r && r.body_text) || '').trim();
  if (t) return t;
  const h = String((r && r.body_html) || '');
  if (!h.trim()) return null;
  return h.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim() || null;
}
// UNDO what the agent's own email marked as a reply (see NOT_SELF). Once per
// row: the reply is taken off, the sequence and the card are put back, and
// the deal goes back to sent if the false reply was all that moved it.
async function undoSelfReplies(pool, { agentId } = {}) {
  const FROM = `LOWER(COALESCE(SUBSTRING(l.reply_from FROM '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+'), l.reply_from, ''))`;
  const rows = (await pool.query(
    `SELECT l.id, l.agent_id, l.athlete_id, l.brand_name, COALESCE(l.parent_id, l.id) AS root FROM outreach_logs l
      WHERE l.replied_at IS NOT NULL AND l.reply_from IS NOT NULL ${agentId ? 'AND l.agent_id = $1' : ''}
        AND ( ${FROM} IN (SELECT LOWER(email_address) FROM email_accounts WHERE user_id = l.agent_id)
              OR ${FROM} = LOWER(COALESCE((SELECT email FROM users WHERE id = l.agent_id), ''))
              OR SPLIT_PART(${FROM}, '@', 2) = 'mynildash.com'
              OR SPLIT_PART(${FROM}, '@', 2) IN (SELECT SPLIT_PART(LOWER(email_address), '@', 2) FROM email_accounts WHERE user_id = l.agent_id
                                                   AND SPLIT_PART(LOWER(email_address), '@', 2) NOT IN (${FREE_MAIL.map((d) => `'${d}'`).join(', ')})) )`,
    agentId ? [agentId] : []).catch((err) => { console.error('[followUps] undo self replies:', err.message); return { rows: [] }; })).rows;
  for (const r of rows) {
    await pool.query(`UPDATE outreach_logs SET replied_at = NULL, status = 'sent', reply_text = NULL, reply_from = NULL, reply_subject = NULL, updated_at = NOW() WHERE id = $1`, [r.id])
      .catch((err) => console.error('[followUps] undo self reply:', err.message));
    // The reply reader's own columns, where they exist.
    await pool.query(`UPDATE outreach_logs SET reply_handled_at = NULL, reply_intent = NULL, reply_summary = NULL, reply_draft = NULL WHERE id = $1`, [r.id]).catch(() => {});
    await pool.query(`UPDATE outreach_logs SET cadence_stopped_at = NULL, cadence_stop_reason = NULL, updated_at = NOW()
                       WHERE (id = $1 OR parent_id = $1) AND sent_at IS NULL AND cadence_stop_reason = 'they replied'`, [r.root]).catch(() => {});
    await pool.query(`UPDATE outreach_queue SET replied_at = NULL WHERE agent_id = $1 AND athlete_id = $2 AND LOWER(brand_name) = LOWER($3) AND outcome IS NULL`,
      [r.agent_id, r.athlete_id, r.brand_name || '']).catch(() => {});
    await pool.query(`UPDATE athlete_self_deals SET crm_stage = 'sent', crm_stage_at = NOW(), updated_at = NOW()
                       WHERE athlete_id = $1 AND LOWER(TRIM(brand_name)) = LOWER(TRIM($2)) AND crm_stage = 'replied'`, [r.athlete_id, r.brand_name || '']).catch(() => {});
    console.log(`[followUps] undid a false reply (the agent's own email): ${r.brand_name} / ${r.id}`);
  }
  return rows.length;
}

async function detectMailboxReplies(pool, { agentId, since } = {}) {
  const FU = require('./followUpAutomation');
  await undoSelfReplies(pool, { agentId });
  const fromCards = await syncCardReplies(pool, { agentId });
  const A = ADDR_SQL('e.from_address'), T = `LOWER(BTRIM(l.sent_to_email))`;
  const rows = (await pool.query(
    `SELECT l.id, l.agent_id, l.sent_to_email, l.sent_at, e.sent_at AS reply_at, e.from_address, e.subject, e.body_text, e.body_html
       FROM outreach_logs l
       JOIN LATERAL (SELECT sent_at, from_address, subject, body_text, body_html FROM emails e
                      WHERE e.user_id = l.agent_id AND e.direction = 'received' AND e.sent_at > l.sent_at
                        AND ${NOT_AUTO}
                        AND ( ${A} = ${T}
                              OR ( COALESCE(l.subject, '') <> '' AND e.subject ~* '^\\s*re\\s*:' AND ${SUBJ_SQL('e.subject')} = ${SUBJ_SQL('l.subject')} ) )
                      ORDER BY e.sent_at ASC LIMIT 1) e ON TRUE
      WHERE l.sent_at IS NOT NULL AND l.replied_at IS NULL AND l.sent_to_email IS NOT NULL
        AND l.sent_at > $1 ${agentId ? 'AND l.agent_id = $2' : ''}
      ORDER BY l.sent_at`, agentId ? [since || new Date(Date.now() - 120 * DAY), agentId] : [since || new Date(Date.now() - 120 * DAY)]).catch((e) => { console.error('[followUps] reply scan:', e.message); return { rows: [] }; })).rows;
  let n = 0;
  for (const r of rows) {
    await FU.markReplied(r.id, r.reply_at, { text: _replyText(r), from: r.from_address, subject: r.subject, via: 'mailbox' });
    n++;
  }
  // A REPLY WITH NO WORDS IS NOT A REPLY THE AGENT CAN USE (Dec 8 2026). Jamond
  // was told "the reply had no text we could read": the email was HTML only,
  // or the card was marked replied by hand and no email was ever looked for.
  // Any reply of the last 30 days still without its words gets them from the
  // mailbox, by the same match as above.
  const bare = (await pool.query(
    `SELECT l.id, e.from_address, e.subject, e.body_text, e.body_html
       FROM outreach_logs l
       JOIN LATERAL (SELECT from_address, subject, body_text, body_html FROM emails e
                      WHERE e.user_id = l.agent_id AND e.direction = 'received' AND e.sent_at > l.sent_at
                        AND ${NOT_AUTO}
                        AND ( ${A} = ${T}
                              OR ( COALESCE(l.subject, '') <> '' AND e.subject ~* '^\\s*re\\s*:' AND ${SUBJ_SQL('e.subject')} = ${SUBJ_SQL('l.subject')} ) )
                      ORDER BY e.sent_at ASC LIMIT 1) e ON TRUE
      WHERE l.replied_at IS NOT NULL AND l.replied_at > NOW() - INTERVAL '30 days' AND COALESCE(BTRIM(l.reply_text), '') = ''
        AND l.sent_at IS NOT NULL AND l.sent_to_email IS NOT NULL ${agentId ? 'AND l.agent_id = $1' : ''} LIMIT 200`, agentId ? [agentId] : []).catch((e) => { console.error('[followUps] reply text:', e.message); return { rows: [] }; })).rows;
  for (const r of bare) {
    const text = _replyText(r); if (!text) continue;
    await pool.query(`UPDATE outreach_logs SET reply_text = $2, reply_from = COALESCE(reply_from, $3), reply_subject = COALESCE(reply_subject, $4) WHERE id = $1`,
      [r.id, text.slice(0, 20000), r.from_address || null, r.subject || null]).catch(() => {});
  }
  // BOUNCES that landed in the mailbox (mailer-daemon / postmaster naming the
  // address): suppressed, and the sequence never starts or stops.
  const b = (await pool.query(
    `SELECT l.*, e.body_text AS bounce_text FROM outreach_logs l
       JOIN LATERAL (SELECT body_text FROM emails e
                      WHERE e.user_id = l.agent_id AND e.direction = 'received' AND e.sent_at > l.sent_at
                        AND (LOWER(e.from_address) LIKE 'mailer-daemon@%' OR LOWER(e.from_address) LIKE 'postmaster@%')
                        AND POSITION(LOWER(l.sent_to_email) IN LOWER(COALESCE(e.body_text, ''))) > 0 LIMIT 1) e ON TRUE
      WHERE l.sent_at IS NOT NULL AND l.sent_to_email IS NOT NULL AND l.sent_at > $1 ${agentId ? 'AND l.agent_id = $2' : ''}`,
    agentId ? [since || new Date(Date.now() - 120 * DAY), agentId] : [since || new Date(Date.now() - 120 * DAY)]).catch(() => ({ rows: [] }))).rows;
  for (const l of b) {
    if (await suppression.isSuppressed(pool, l.sent_to_email).then((x) => x.suppressed).catch(() => false)) continue;
    await suppression.onBounce(pool, l, { reason: 'bounced (mailbox)', text: 'permanent failure ' + String(l.bounce_text || '').slice(0, 300) }).catch(() => {});
  }
  return { replies: n + fromCards, bounces: b.length, fromCards };
}

// ── WHAT IS DUE ─────────────────────────────────────────────────────────────
// Every first email sent in the lookback, and for each: the next touch, when
// it is due, and whether anything stops it.
// An automatic account's follow-up is ready 12 hours before its day, so the
// morning send of day 4 (and day 11) has it rather than the morning after.
const AUTO_LEAD_MS = 12 * 3600 * 1000;
async function plan(pool, { now, agentId, gateDeps, autoCache } = {}) {
  const t = now ? new Date(now) : new Date();
  const roots = (await pool.query(
    `SELECT * FROM outreach_logs
      WHERE parent_id IS NULL AND COALESCE(touch_no, 1) = 1 AND sent_at IS NOT NULL
        AND sent_at > $1 ${agentId ? 'AND agent_id = $2' : ''}
      ORDER BY sent_at`, agentId ? [new Date(t.getTime() - LOOKBACK_DAYS * DAY), agentId] : [new Date(t.getTime() - LOOKBACK_DAYS * DAY)])).rows;
  const out = [];
  for (const root of roots) {
    const chain = await chainOf(pool, root.id);
    const sent = chain.filter((c) => c.sent_at);
    const last = sent[sent.length - 1];
    const lastTouch = Number(last.touch_no || 1);
    if (lastTouch >= MAX_TOUCHES) { out.push({ root, done: 'three touches sent' }); continue; }
    const next = lastTouch + 1;
    const lead = autoCache && await isAutoAgent(pool, root.agent_id, autoCache) ? AUTO_LEAD_MS : 0;
    const dueAt = new Date(new Date(last.sent_at).getTime() + GAP_DAYS[next] * DAY - lead);
    const pending = chain.find((c) => Number(c.touch_no || 1) === next && !c.sent_at);
    const why = await stopReason(pool, root, chain, { gateDeps });
    if (isHold(why)) { out.push({ root, next, dueAt, waiting: true, hold: why.slice(HOLD.length), pending }); continue; }
    if (why) { out.push({ root, next, dueAt, stop: why, pending }); continue; }
    // The agent let a written follow-up lapse: that sequence is over.
    if (pending && pending.status === 'expired' && pending.body_html) { out.push({ root, next, dueAt, done: 'the follow-up expired unapproved', pending }); continue; }
    // Stopped with a body: the agent saw it and said no. Stopped WITHOUT one
    // was the old empty card ("This draft has no body yet") -- there was
    // nothing to approve, so skipping it is not an answer. It is written now.
    // EXCEPT the ones stopped by the old "never verified (no check on record)"
    // rule: nobody said no to those, the address was just never asked about.
    // It has been checked above (stopReason), so the follow-up is written again.
    const wrongStop = !!(pending && pending.cadence_stopped_at && !pending.sent_at && /address was never verified \(no check on record\)/.test(pending.cadence_stop_reason || ''));
    if (!wrongStop && pending && pending.cadence_stopped_at && pending.body_html) { out.push({ root, next, dueAt, done: 'stopped: ' + (pending.cadence_stop_reason || ''), pending }); continue; }
    // Written and waiting on the agent (or approved and on its way).
    if (!wrongStop && pending && pending.body_html && ['draft', 'approved', 'founder_review'].includes(pending.status)) { out.push({ root, next, dueAt, waiting: true, pending }); continue; }
    out.push({ root, next, dueAt, due: dueAt.getTime() <= t.getTime(), pending, chain });
  }
  return out;
}

// ── WRITE THE DUE ONES ──────────────────────────────────────────────────────
// ── AUTOMATIC ACCOUNTS (Dec 14 2026) ────────────────────────────────────────
// An agent the founder switched to automatic sending (services/autoSend
// ELIGIBLE) gets follow-ups the same way: written in the approved wording only
// (never by the writer), marked founder-approved, and sent by the morning
// auto-send after the new pitches. Everyone else's still wait for the founder.
async function isAutoAgent(pool, agentId, cache) {
  if (cache && cache.has(agentId)) return cache.get(agentId);
  let on = false;
  try {
    const { ELIGIBLE } = require('./autoSend');
    on = !!(await pool.query(`SELECT 1 FROM users WHERE id = $1 AND archived IS NOT TRUE AND ${ELIGIBLE}`, [agentId])).rowCount;
  } catch (_) { on = false; }
  if (cache) cache.set(agentId, on);
  return on;
}
// Follow-ups already written for an automatic account, before it was one or
// in the old wording: rewritten in the approved wording and handed to the
// morning send. Idempotent: a row already in the approved wording is left.
async function adoptForAuto(pool, { agentId } = {}) {
  const out = { rewritten: 0, refused: 0 };
  try {
    await require('./founderReview').ensureColumns(pool);
    const { ELIGIBLE } = require('./autoSend');
    const rows = (await pool.query(
      `SELECT l.* FROM outreach_logs l JOIN users u ON u.id = l.agent_id
        WHERE COALESCE(l.touch_no, 1) > 1 AND l.sent_at IS NULL AND l.approved_at IS NULL
          AND l.cadence_stopped_at IS NULL AND l.status IN ('draft', 'founder_review')
          AND l.parent_id IS NOT NULL AND u.archived IS NOT TRUE AND ${ELIGIBLE.replace(/\b(auto_send_on|managed_since|auto_send_pilot)\b/g, 'u.$1')}
          ${agentId ? 'AND l.agent_id = $1' : ''}`, agentId ? [agentId] : [])).rows;
    out.failed = [];
    for (const l of rows) {
     // One bad row is reported, never the end of the pass.
     try {
      const root = (await pool.query(`SELECT * FROM outreach_logs WHERE id = $1`, [l.parent_id])).rows[0];
      if (!root) { out.failed.push({ id: l.id, why: 'the first email is gone' }); continue; }
      const touch = Number(l.touch_no);
      const chain = await chainOf(pool, root.id);
      const earlier = chain.filter((c) => c.sent_at).map((c) => c.body_html);
      const m = await materialFor(pool, root);
      const body = nudge(m, touch, earlier, { seed: root.id });
      if (!body) { out.refused++; out.failed.push({ id: l.id, why: 'the approved wording did not pass the checks' }); continue; }
      const subject = subjectFor(root.subject, touch);
      if (l.status === 'draft' && l.founder_ok_at && l.body_html === body.html && l.subject === subject) continue;
      const r = await pool.query(
        `UPDATE outreach_logs SET body_html = $2, subject = $3, status = 'draft', founder_ok_at = NOW(),
                angle_key = $4, updated_at = NOW()
          WHERE id = $1 AND sent_at IS NULL AND approved_at IS NULL AND cadence_stopped_at IS NULL`,
        [l.id, body.html, subject, 'follow-up-' + body.material.join('+')]);
      out.rewritten += r.rowCount;
     } catch (e) { out.failed.push({ id: l.id, why: e.message }); }
    }
    out.failed = out.failed.slice(0, 20);
  } catch (e) { console.error('[followUps] adopt for auto:', e.message); out.error = e.message; }
  return out;
}

async function prepare(pool, item, { now, aiDeps, autoCache } = {}) {
  const { root, next } = item;
  const auto = await isAutoAgent(pool, root.agent_id, autoCache);
  const chain = item.chain || await chainOf(pool, root.id);
  const earlier = chain.filter((c) => c.sent_at).map((c) => c.body_html);
  const m = await materialFor(pool, root);
  const subject = subjectFor(root.subject, next);
  // THE WRITER FIRST (services/followUpWriter): it is given the whole thread
  // and writes for this business. Held to every rule below; the fixed wording
  // is what goes in when it cannot clear them.
  // THE NUDGE FIRST (Dec 8 2026): short, points back at the first email.
  // The writer and the old fixed lines are only what goes in when no
  // wording of the nudge clears the checks.
  let body = nudge(m, next, earlier, { seed: root.id });
  // An automatic account sends only the approved wording, never a writer's.
  if (!body && auto) return { ok: false, root: root.id, why: 'the approved follow-up wording did not pass the checks' };
  if (!body) {
    const W = require('./followUpWriter');
    const ai = await W.write(m, next, earlier.map(textOf), { ...(aiDeps || {}),
      check: (html) => checkFollowUp({ subject, body: html, earlier, touch: next }) }).catch((e) => { console.error('[followUps] writer:', e.message); return null; });
    body = ai || compose(m, next, earlier);
  }
  const problems = checkFollowUp({ subject, body: body.html, earlier: body.material.includes('nudge') ? [] : earlier, touch: next });
  if (!body.material.some((k) => k !== 'ask' && k !== 'no')) problems.push('nothing new to say that the earlier emails did not');
  if (problems.length) return { ok: false, root: root.id, why: problems.join('; ') };
  const id = `${root.id}-t${next}`;
  await require('./founderReview').ensureColumns(pool);
  // created_at is NOW, so the 7-day draft expiry counts from when the agent
  // could first see it, not from the first send.
  await pool.query(
    `INSERT INTO outreach_logs
       (id, agent_id, athlete_id, brand_name, brand_key, contact_id, enrichment_id,
        subject, body_html, status, touch_no, parent_id, sent_to_email,
        angle, angle_key, category_key, next_follow_up_at, source, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$18,$10,$11,$12,$13,$14,$15,$16,'follow-up',$17,$17)
     ON CONFLICT (id) DO UPDATE
       SET subject = EXCLUDED.subject, body_html = EXCLUDED.body_html, status = EXCLUDED.status, founder_ok_at = $19,
           angle_key = EXCLUDED.angle_key,
           next_follow_up_at = EXCLUDED.next_follow_up_at, source = 'follow-up',
           created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at,
           cadence_stopped_at = NULL, cadence_stop_reason = NULL, approved_at = NULL
     WHERE outreach_logs.sent_at IS NULL`,
    [id, root.agent_id, root.athlete_id, root.brand_name, root.brand_key, root.contact_id, root.enrichment_id,
      subject, body.html, next, root.id, root.sent_to_email, 'follow-up', 'follow-up-' + body.material.join('+'),
      root.category_key, item.dueAt || new Date(), now ? new Date(now) : new Date(),
      // NOTHING REACHES THE AGENT'S QUEUE, AUTO-SEND OR THE SEND LOOP until the
      // founder has approved it (services/founderReview). FOUNDER_REVIEW=off
      // puts it back to an ordinary draft.
      (auto || !require('./founderReview').ON()) ? 'draft' : 'founder_review',
      // An automatic account's follow-up is founder-approved by the switch
      // the founder turned on, so founderReview.pullBack leaves it alone.
      auto ? new Date() : null]);
  if (auto) await pool.query(`UPDATE outreach_logs SET founder_ok_at = NOW() WHERE id = $1 AND sent_at IS NULL`, [id]).catch(() => {});
  return { ok: true, id, touch: next, material: body.material, auto };
}

// ── A REFUSED FOLLOW-UP IS NOT WRITTEN AGAIN EVERY HOUR (Dec 8 2026) ────────
// A due follow-up whose draft failed the checks left nothing behind, so the
// hourly pass found it due again and paid the writer again: 1,376 Sonnet calls
// in 36 hours for follow-ups nobody ever saw, the largest line on the API bill.
// A refusal is now remembered per first email and touch, and that follow-up is
// left alone for REFUSAL_REST_DAYS. Our own failures (a model error) are not
// refusals and are tried again next pass.
const REFUSAL_REST_DAYS = parseInt(process.env.FOLLOW_UP_REFUSAL_REST_DAYS, 10) || 7;
let _refTable = null;
function ensureRefusals(pool) {
  if (_refTable) return _refTable;
  _refTable = pool.query(`CREATE TABLE IF NOT EXISTS follow_up_refusals (
      root_id TEXT NOT NULL, touch_no INT NOT NULL, why TEXT, tries INT NOT NULL DEFAULT 1, at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (root_id, touch_no))`).catch((e) => { _refTable = null; throw e; });
  return _refTable;
}
async function refusedRecently(pool) {
  try {
    await ensureRefusals(pool);
    return new Set((await pool.query(`SELECT root_id, touch_no FROM follow_up_refusals WHERE at > NOW() - ($1 || ' days')::interval`, [String(REFUSAL_REST_DAYS)])).rows
      .map((r) => r.root_id + '|' + r.touch_no));
  } catch (e) { console.error('[followUps] refusals:', e.message); return new Set(); }
}
async function noteRefusal(pool, rootId, touch, why) {
  try {
    await ensureRefusals(pool);
    await pool.query(`INSERT INTO follow_up_refusals (root_id, touch_no, why) VALUES ($1, $2, $3)
      ON CONFLICT (root_id, touch_no) DO UPDATE SET why = EXCLUDED.why, tries = follow_up_refusals.tries + 1, at = NOW()`, [String(rootId), Number(touch) || 0, String(why || '').slice(0, 400)]);
  } catch (e) { console.error('[followUps] note refusal:', e.message); }
}

// The whole pass: match replies, then write what is due. Run by the hourly
// poller (followUpAutomation) and on demand from admin.
async function run(pool, { now, agentId, gateDeps, aiDeps } = {}) {
  const out = { replies: 0, bounces: 0, written: [], refused: [], stopped: [], waiting: 0, notYet: 0, done: 0 };
  try { const d = await detectMailboxReplies(pool, { agentId }); out.replies = d.replies; out.bounces = d.bounces; }
  catch (e) { console.error('[followUps] mailbox scan failed:', e.message); }
  // Any reply still without its words gets them now (replyWords.js).
  try {
    const R = require('./replyWords');
    const rs = process.env.RESEND_API_KEY ? require('./resendChecked').makeResend(process.env.RESEND_API_KEY) : null;
    out.refilled = await R.refillBlank(pool, { resend: rs });
  } catch (e) { console.error('[followUps] refill reply words:', e.message); }
  await require('./founderReview').pullBack(pool).catch((e) => console.error('[followUps] pull back:', e.message));
  await retireOldDrafts(pool);
  out.adopted = await adoptForAuto(pool, { agentId });
  const autoCache = new Map();
  const items = await plan(pool, { now, agentId, gateDeps, autoCache });
  const _refused = await refusedRecently(pool);
  for (const it of items) {
    if (it.stop) {
      out.stopped.push({ root: it.root.id, brand: it.root.brand_name, why: it.stop });
      if (it.pending && !it.pending.sent_at && !it.pending.cadence_stopped_at) await suppression.stopCadence(pool, it.root, it.stop).catch(() => {});
      continue;
    }
    if (it.done) { out.done++; continue; }
    if (it.waiting) { out.waiting++; continue; }
    if (!it.due) { out.notYet++; continue; }
    if (_refused.has(it.root.id + '|' + it.next)) { out.resting = (out.resting || 0) + 1; continue; }
    const r = await prepare(pool, it, { now, aiDeps, autoCache }).catch((e) => ({ ok: false, root: it.root.id, why: 'our failure: ' + e.message }));
    if (!r.ok && !/^our failure/.test(String(r.why || ''))) await noteRefusal(pool, it.root.id, it.next, r.why);
    if (r.ok) out.written.push({ id: r.id, brand: it.root.brand_name, touch: r.touch, material: r.material });
    else out.refused.push({ root: it.root.id, brand: it.root.brand_name, why: r.why });
  }
  if (out.written.length || out.replies || out.refused.length) {
    console.log(`[followUps] wrote ${out.written.length}, matched ${out.replies} mailbox repl${out.replies === 1 ? 'y' : 'ies'}, refused ${out.refused.length}, stopped ${out.stopped.length}`);
  }
  return out;
}

// Follow-ups written before this rule and not yet sent: cleared, so the next
// pass writes them again the new way. An approved one goes back to a draft.
// Nothing that already went out is touched.
async function retireOldDrafts(pool) {
  const r = await pool.query(
    `UPDATE outreach_logs SET body_html = NULL, status = 'draft', approved_at = NULL, updated_at = NOW()
      WHERE sent_at IS NULL AND COALESCE(touch_no, 1) > 1 AND status IN ('draft', 'approved', 'founder_review')
        AND body_html ~* 'joint night with|pair with another local spot'`).catch((e) => { console.error('[followUps] retire old drafts:', e.message); return { rowCount: 0 }; });
  if (r.rowCount) console.log(`[followUps] ${r.rowCount} follow-up draft(s) written the old way were cleared to be rewritten`);
  return r.rowCount || 0;
}

// Called at send time by closer.releaseDue for any touch above 1.
async function stopForSend(pool, log) {
  if (Number(log.touch_no || 1) <= 1 || !log.parent_id) return null;
  if (OTHER_BUSINESS.test(textOf(log.body_html))) return 'this follow-up was written the old way and is being rewritten';
  const root = (await pool.query(`SELECT * FROM outreach_logs WHERE id = $1`, [log.parent_id])).rows[0];
  if (!root) return 'the first email is gone';
  const chain = await chainOf(pool, root.id);
  if (chain.filter((c) => c.sent_at).length >= MAX_TOUCHES) return 'three touches already sent';
  return stopReason(pool, root, chain, { atSend: true });
}

// ── A CARD'S HISTORY, IN ORDER ──────────────────────────────────────────────
// "Sent Sep 12 · no reply · follow-up 1 sent Sep 16 · replied Sep 18"
function historyOf(chain, now) {
  const t = now ? new Date(now) : new Date();
  const d = (x) => new Date(x).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const ev = [];
  for (const c of chain) {
    const n = Number(c.touch_no || 1);
    if (c.sent_at) ev.push({ at: c.sent_at, text: (n === 1 ? 'Sent ' : `Follow-up ${n - 1} sent `) + d(c.sent_at) });
    if (c.replied_at) ev.push({ at: c.replied_at, text: 'Replied ' + d(c.replied_at), replied: true });
    if (!c.sent_at && c.cadence_stopped_at && n > 1) ev.push({ at: c.cadence_stopped_at, text: `Follow-up ${n - 1} stopped: ${c.cadence_stop_reason || 'stopped'}` });
  }
  ev.sort((a, b) => new Date(a.at) - new Date(b.at));
  const out = ev.map((e) => e.text);
  const anyReply = ev.some((e) => e.replied);
  const lastSent = chain.filter((c) => c.sent_at).pop();
  if (!anyReply && lastSent && t - new Date(lastSent.sent_at) > DAY) out.push('no reply');
  return out;
}

module.exports = {
  syncCardReplies, undoSelfReplies, FREE_MAIL,
  refusedRecently, noteRefusal, REFUSAL_REST_DAYS,
  isAutoAgent, adoptForAuto, GAP_DAYS, MAX_TOUCHES, REST_DAYS, LOOKBACK_DAYS, BANNED,
  deliverableFor, textOf, reuses, checkFollowUp, materialFor, compose, nudge, NUDGES, subjectFor,
  chainOf, stopReason, isHold, retireOldDrafts, OTHER_BUSINESS, MIN_WORDS, detectMailboxReplies, plan, prepare, run, stopForSend, historyOf,
};
