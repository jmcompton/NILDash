'use strict';
// ── A SECOND READ BEFORE THE AGENT SEES IT (Dec 7 2026) ─────────────────────
//
// JohnMark: "How can we train these AI agents to think like a sports agent."
// A senior agent reads a junior's pitch before it leaves the building. Until
// now the only reads were mechanical (the lint) or made before the pitch was
// written (the fit judge). Nothing with judgment looked at the finished email
// next to everything we know about the athlete and the account.
//
// One call per finished draft. It is sent back ONLY for something concrete
// that would embarrass the athlete or the sender:
//   - a conflict: a competitor of a brand the athlete is exclusive with, a
//     brand or kind of business the athlete will never promote, a brand the
//     account already works with, something a house rule forbids
//   - the wrong kind of business for this person (age, men's or women's sport)
//   - the sender described as something they are not
//   - a fact about the athlete that is not in the record given
// Style is not its job: the lint owns that, and a pitch sent back costs a seat.
//
// A draft sent back is treated as "nothing worth pitching": the night moves to
// the next business, so the athlete still gets five.
//
// FAILS OPEN. No answer or a bad answer lets the draft through as before.
// On in production, off in tests unless PITCH_REVIEW_ON=1.

const ON = () => {
  const v = String(process.env.PITCH_REVIEW_ON || '').trim();
  if (v === '1') return true;
  if (v === '0') return false;
  return !!(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);
};

const SYSTEM = `You are the senior partner at a sports marketing agency. A junior wrote the outreach email below. You read it once before the agent sees it, next to everything on file about the athlete and the account.

Send it back ONLY for a concrete problem from this list:
1. CONFLICT. The business is a direct competitor of a brand the athlete endorses or is sponsored by (same kind of product, same customer; a merchandise store, licensing deal or one-time event sponsor does not count), competes with a brand the athlete is exclusive with, is something the athlete will never promote, is a brand the account already works with, or breaks a house rule.
2. WRONG FIT FOR THIS PERSON. Alcohol, gambling, tobacco, vaping or cannabis for a high school or college athlete. A business built for women for a men's athlete, or the reverse. A medical, dental, therapy or legal practice. A business that sells only to other businesses.
3. WRONG ABOUT THE SENDER. The email calls the sender an agent when the sender's title says otherwise, or gives them any title or credential not on file.
4. WRONG ABOUT THE ATHLETE. The email states a fact about the athlete (a team, a stat, an award, a hometown, a partner, something they use or love) that is not in the record below. Judge only against the record. Do not use anything you remember.
5. WOULD EMBARRASS. A line the athlete's family or the business owner would find off, presumptuous or untrue.

Do NOT send it back for tone, length, wording, or because another business would be a better fit. If none of the five applies, it passes.

Return ONLY JSON: {"ok": true} or {"ok": false, "n": <1-5>, "why": "one plain sentence naming the exact problem"}`;

function parse(raw) {
  const s = String(raw || '');
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (j && j.ok === true) return { ok: true };
    if (j && j.ok === false && String(j.why || '').trim()) return { ok: false, n: parseInt(j.n, 10) || 0, why: String(j.why).replace(/\s+/g, ' ').trim().slice(0, 240) };
  } catch (_) {}
  return null;
}

function prompt({ athlete, business, message, facts, judgment, senderName } = {}) {
  const FJ = require('./fitJudge');
  const a = { ...(athlete || {}) }; delete a._lessons;
  const L = ['THE ATHLETE (the whole record)', FJ.athleteLines(a)];
  if (a.hometown) L.push('From: ' + a.hometown);
  if (a.year) L.push('Year: ' + a.year);
  const lvl = String(a.athleteType || '').toLowerCase();
  L.push('Level: ' + (lvl === 'pro' ? 'professional' : lvl === 'highschool' ? 'high school' : (a.creator ? 'content creator' : 'college')));
  L.push('', 'THE SENDER', 'Name: ' + (senderName || 'on file'), 'Title: ' + ((facts && facts.roleTitle) || 'agent'));
  if (facts && facts.neverContact && facts.neverContact.length) L.push('The account already works with (never write to these): ' + facts.neverContact.slice(0, 80).join(', '));
  if (judgment) L.push('', String(judgment).slice(0, 5000));
  L.push('', 'THE BUSINESS', (business && business.name) || '', (business && business.category) ? 'Type: ' + business.category : '');
  L.push('', 'THE EMAIL', String(message || '').slice(0, 4000));
  return L.filter((x) => x !== undefined).join('\n');
}

// -> { ok: true } | { ok: false, why, n } ; reviewed: false when it did not run.
async function review(args, { oneShot } = {}) {
  if (typeof oneShot !== 'function' || !args || !args.message) return { ok: true, reviewed: false };
  try {
    const r = parse(await oneShot(prompt(args), SYSTEM, 300));
    if (!r) return { ok: true, reviewed: false };
    return { ...r, reviewed: true };
  } catch (e) { console.warn('[pitch-review] ' + e.message); return { ok: true, reviewed: false }; }
}

module.exports = { ON, review, parse, prompt, SYSTEM };
