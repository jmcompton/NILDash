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
3. WRONG ABOUT THE SENDER. Only this: the sender's title on file is NOT an agent, and the email calls the sender an agent. The sender's own name, company name and how they introduce themselves are their own words and are always right; never question them, even when they are not listed below.
4. WRONG ABOUT THE ATHLETE. The email states a fact about the athlete (a team, a stat, an award, a hometown, a partner, something they use or love) that is not in the record below. Judge only against the record. Do not use anything you remember.
5. WOULD EMBARRASS. A line the athlete's family or the business owner would find off, presumptuous or untrue.
6. NOBODY THERE CAN SAY YES. The person written to plainly cannot approve marketing money (their title is kitchen, claims, HR, IT, accounting, billing, receptionist, sales associate, cashier, technician or similar), OR the business is a corporate or regional office of a large company, a bank's or insurer's headquarters, a government office, a school or district, a hospital system, or a franchise location whose marketing is run by head office. An owner, founder, president, general manager, store or location manager, or a marketing, brand, partnerships or sponsorship person CAN say yes.
7. WRONG PLACE. A small local business (a shop, restaurant, gym, service or dealership that sells to people who walk in, not an online brand that ships everywhere) located in a different state from the athlete's school, team, market and hometown, or plainly far from all of them. Its customers would not know this athlete.

Do NOT send it back for tone, length, wording, or because another business would be a better fit. If none of the seven applies, it passes. Judge 6 and 7 only from THE BUSINESS block: with no title, no address or no lane given, they pass.

Return ONLY JSON: {"ok": true} or {"ok": false, "n": <1-7>, "why": "one plain sentence naming the exact problem"}`;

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
  // Dec 8 2026: with no name or title on file, "Name: on file / Title: agent" was
  // read as the record, and every email that said "Zane Hampton of KMM Sports"
  // was sent back as a made-up title. A whole account got nothing that night.
  // The sender block is given only when there is a non-agent title to enforce.
  { const _t = facts && facts.roleTitle && !/\bagent\b/i.test(facts.roleTitle) ? facts.roleTitle : null;
    L.push('', 'THE SENDER', _t ? `Title on file: ${_t} (not an agent)` : 'Nothing to check: however the sender introduces themselves is correct.'); }
  if (facts && facts.neverContact && facts.neverContact.length) L.push('The account already works with (never write to these): ' + facts.neverContact.slice(0, 80).join(', '));
  if (judgment) L.push('', String(judgment).slice(0, 5000));
  // WHERE IT IS AND WHO READS IT (Dec 15 2026): Inicio Coffee in California
  // for a New Mexico player, McGovern Auto Group in Boston for a Chicago one,
  // a Director of Claims at a tire chain. The reviewer could not catch any of
  // them: it was shown only the business's name and type.
  const b = business || {};
  L.push('', 'THE BUSINESS', b.name || '', b.category ? 'Type: ' + b.category : '');
  if (b.address) L.push('Address: ' + String(b.address).slice(0, 200));
  if (b.lane) L.push('Found as: ' + ({ local: 'a local business near the athlete', hometown: "a business in the athlete's hometown", social: 'an online brand', national: 'a national brand', library: 'a brand that has paid athletes before' }[b.lane] || b.lane));
  if (b.franchise) L.push('This location is part of a franchise or chain.');
  if (b.contactName || b.contactTitle) L.push('Written to: ' + [b.contactName, b.contactTitle].filter(Boolean).join(', '));
  L.push('', 'THE EMAIL', String(message || '').slice(0, 4000));
  return L.filter((x) => x !== undefined).join('\n');
}

// -> { ok: true } | { ok: false, why, n } ; reviewed: false when it did not run.
async function review(args, { oneShot } = {}) {
  if (typeof oneShot !== 'function' || !args || !args.message) return { ok: true, reviewed: false };
  try {
    const r = parse(await oneShot(prompt(args), SYSTEM, 300));
    if (!r) return { ok: true, reviewed: false };
    // Belt and braces: a sender complaint when there is no non-agent title on
    // file is never a reason to throw a finished pitch away.
    { const f = args.facts; const enforce = !!(f && f.roleTitle && !/\bagent\b/i.test(f.roleTitle));
      if (!r.ok && !enforce && (r.n === 3 || /\bsender\b/i.test(r.why))) return { ok: true, reviewed: true, overruled: r.why }; }
    return { ...r, reviewed: true };
  } catch (e) { console.warn('[pitch-review] ' + e.message); return { ok: true, reviewed: false }; }
}

module.exports = { ON, review, parse, prompt, SYSTEM };
