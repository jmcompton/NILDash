'use strict';
// ── A BUSINESS NOBODY WOULD PITCH AN ATHLETE TO ─────────────────────────────
//
// Nov 30 2026, the first done-for-you roster (a Chiefs linebacker, a Seahawks
// receiver, an Oklahoma receiver): the cards held a veterinary emergency
// referral center, two realtor groups for one athlete, and a women's beauty
// brand for three football players. Each passed every existing bar (a real
// business, a verified address, a category we carry) and none of them is a
// business a person would pick for that athlete.
//
// Two rules, both free and both applied before anything is spent:
//
//   reason()   a business that is the wrong kind of place whoever the athlete
//              is (emergency and crisis care, funeral, bail, pawn, payday
//              lending, government offices), or a brand whose product is made
//              for the other audience (women's beauty and cosmetics for a
//              football or baseball player).
//   typeCap()  how many of the five may share one business type. Two for
//              most; one for the types where a second adds nothing (real
//              estate, insurance, banks, pet, professional services).
//
// Pure. jobs/outreachQueue reads both.

const NEVER = [
  [/\b(emergency|urgent care|trauma|\ber\b|referral (center|centre|hospital)|critical care|intensive care)\b/i, 'emergency or referral care is not a sponsor'],
  [/\b(funeral|mortuary|cremat|cemetery|memorial park|hospice)\b/i, 'a funeral or end-of-life business is not a sponsor'],
  [/\b(bail bonds?|pawn|payday|title loans?|check cashing|cash advance)\b/i, 'a bail, pawn or payday business is not a sponsor'],
  [/\b(rehab(ilitation)? center|detox|addiction|recovery center|crisis center|behavioral health|psychiatric)\b/i, 'a treatment or crisis center is not a sponsor'],
  [/\b(dmv|courthouse|city hall|county clerk|police|sheriff|fire department|post office|social security)\b/i, 'a government office is not a sponsor'],
];
const BEAUTY = /\b(beauty|cosmetics?|makeup|make-up|skincare|skin care|lash(es)?|brow|nail polish|lip (gloss|oil|balm)|haircare for women|women'?s)\b/i;
const MENS_SPORTS = /\b(football|baseball|men'?s [a-z]+|wrestling)\b/i;
const ONE_PER_FIVE = new Set(['realestate', 'insurance', 'bank', 'pet', 'services']);

// -> a plain reason this business is not offered to this athlete, or null.
function reason({ name, category, lane, sport } = {}) {
  const n = String(name || '');
  const c = String(category || '');
  for (const [re, why] of NEVER) if (re.test(n)) return why;
  if ((lane === 'social' || lane === 'national') && MENS_SPORTS.test(String(sport || '')) && !/women/i.test(String(sport || ''))
      && (BEAUTY.test(n) || BEAUTY.test(c))) {
    return `a beauty brand does not fit a ${String(sport).toLowerCase()} player`;
  }
  return null;
}

function typeCap(category, fallback) {
  return ONE_PER_FIVE.has(String(category || '').toLowerCase()) ? 1 : fallback;
}

module.exports = { reason, typeCap, NEVER, ONE_PER_FIVE };
