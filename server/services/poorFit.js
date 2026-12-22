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

const ETHNIC = /\b((indian|desi|south asian|asian|african|afro|black|brown|latina|latino|latinx|hispanic|ethnic|melanin)[- ](skin|hair|beauty|skincare|haircare|complexion|cosmetics?)|(skin|hair|skincare|haircare|beauty) (care )?for (indian|desi|south asian|asian|african|black|brown|latina|latino|hispanic|ethnic|melanin\w*)|melanin)\b/i;
const NEVER = [
  [/\b(emergency|urgent care|trauma|\ber\b|referral (center|centre|hospital)|critical care|intensive care)\b/i, 'emergency or referral care is not a sponsor'],
  [/\b(funeral|mortuary|cremat|cemetery|memorial park|hospice)\b/i, 'a funeral or end-of-life business is not a sponsor'],
  [/\b(bail bonds?|pawn|payday|title loans?|check cashing|cash advance)\b/i, 'a bail, pawn or payday business is not a sponsor'],
  [/\b(rehab(ilitation)? center|detox|addiction|recovery center|crisis center|behavioral health|psychiatric)\b/i, 'a treatment or crisis center is not a sponsor'],
  // Sells to builders and other businesses, not to the people who follow an
  // athlete (Nov 30 2026: a sand and stone supplier, a paving contractor and a
  // highway builder for a Chiefs linebacker).
  // Zane Hampton, Nov 30 2026: "roofing and construction can probably get
  // skipped". Dec 2: Schulte Design Build still reached Montorie's queue.
  [/\b(design[- ]?build\w*|home ?builders?|custom homes|remodel\w*|renovation\w*|roofing|roofers?|contracting|contractors?)\b/i, 'a builder, roofer or contractor is not a fit for an athlete (Zane, Nov 30 2026)'],
  [/\b(sand\s*(&|and)\s*(stone|gravel)|aggregates?|asphalt|paving|ready[- ]?mix|concrete|excavat\w*|general contractors?|construction (co|company|inc|group|llc|corp)\b|industrial|wholesale|freight|logistics|manufactur\w*|steel|machin(e shop|ing)|fabricat\w*|quarry)\b/i, 'sells to other businesses, not to the people who follow an athlete'],
  // Clinics and hospitals (Zane Hampton, Nov 30 2026: "stay away from the
  // physical therapy"). Dec 1: Jamond Dubose's queue held four, and the pitch
  // to one claimed his safety had "an established interest in physical therapy".
  [/\b(physical therap\w*|physiotherap\w*|\bpt clinic|chiropract\w*|orthop(a)?edic\w*|sports ?med(icine)?|hospital|medical (center|centre|group|clinic)|health system|urgent)\b/i, 'a clinic or hospital is not a sponsor for an athlete'],
  // Dec 7 2026: "Midwest Spine & Sport" was placed for a pro. A spine, rehab, pain or injury practice is a clinic by another name.
  [/\b(spine|spinal|rehab(ilitation)?|pain (management|relief|center|clinic)|injury (center|clinic|care)|sports? (injury|rehab|therapy)|dermatolog\w*|dental|dentist\w*|orthodont\w*|pediatric\w*|surgery|surgical|clinic)\b/i, 'a clinic or medical practice is not a sponsor for an athlete'],
  // A PRODUCT MADE FOR ONE ETHNICITY (Dec 22 2026, agent feedback):
  // a skin care brand for Indian skin was offered for a male athlete. Nothing on
  // an athlete's record says who they are in that way, and NILDash never
  // guesses it, so the night never picks a product sold by skin, hair or
  // heritage. An agent can still ask for one by name (Pitch a brand).
  [ETHNIC, 'a product made for one ethnicity is never picked for an athlete'],
  [/\b(dmv|courthouse|city hall|county clerk|police|sheriff|fire department|post office|social security)\b/i, 'a government office is not a sponsor'],
  // Dec 15 2026: a company's own offices are not where a sponsorship is
  // decided for a local athlete (Philadelphia Insurance Companies' head office).
  [/\b(corporate (office|offices|headquarters|hq)|headquarters|\bhq\b|regional office|district office|home office)\b/i, 'a corporate or regional office is not a sponsor'],
  // Zane Hampton, Dec 14 2026, on KinderCare for a college receiver: "not sure
  // that would be a great fit". Day care and preschool sell to parents of
  // small children, not to an athlete's following (Family Relief Nursery and
  // a Head Start center were placed the same week).
  [/\b(kinder ?care|day ?care|daycare|child ?care|childcare|child development (center|centre)|early (learning|childhood)|pre-?school|pre-?k\b|nursery school|relief nursery|children'?s nursery|montessori|head start|learning (center|centre|academy) for (kids|children)|primrose school|goddard school|la petite academy|the learning experience|tutor time|children'?s (center|centre|academy))\b/i, 'a day care or preschool is not a fit for an athlete (Zane, Dec 14 2026)'],
];
const BEAUTY = /\b(beauty|cosmetics?|makeup|make-up|skincare|skin care|lash(es)?|brow|nail polish|lip (gloss|oil|balm)|haircare for women|women'?s)\b/i;
const MENS_SPORTS = /\b(football|baseball|men'?s [a-z]+|wrestling)\b/i;
const ONE_PER_FIVE = new Set(['realestate', 'insurance', 'bank', 'pet', 'services']);

// -> a plain reason this business is not offered to this athlete, or null.
function reason({ name, category, lane, sport, gender } = {}) {
  const n = String(name || '');
  const c = String(category || '');
  // A place people eat, drink, shop or work out is consumer-facing whatever
  // its name says ("Concrete Coffee", "Steel City Pizza").
  const consumer = /^(restaurant|coffee|bar|gym|fitness|retail|entertainment|food|wellness|salon|barber)$/i.test(c);
  for (const [re, why] of NEVER) { if (consumer && /other businesses/.test(why)) continue; if (re.test(n)) return why; }
  if (ETHNIC.test(c)) return 'a product made for one ethnicity is never picked for an athlete';
  if ((lane === 'social' || lane === 'national') && MENS_SPORTS.test(String(sport || '')) && !/women/i.test(String(sport || ''))
      && (BEAUTY.test(n) || BEAUTY.test(c))) {
    return `a beauty brand does not fit a ${String(sport).toLowerCase()} player`;
  }
  // ANY MALE ATHLETE, AND ANY ATHLETE WHOSE RECORD DOES NOT SAY (Dec 21 2026).
  // JohnMark: "we can't have beauty brands for male athletes." The rule above
  // only knew football, baseball and wrestling: a men's basketball player
  // entered as "Basketball" went through. A beauty brand is offered only when
  // the record says the athlete is a woman.
  if ((lane === 'social' || lane === 'national') && (BEAUTY.test(n) || BEAUTY.test(c))
      && require('./athleteMarkets').genderOf({ sport, gender }) !== 'f') {
    return 'a beauty brand is offered only to an athlete the record says is a woman';
  }
  // A LOCAL BUSINESS BUILT FOR WOMEN, FOR A MAN (Dec 7 2026). JohnMark: "one
  // was like a tanning salon for a dude. That's not going to work ... great
  // business for a girl, not for a guy." The beauty rule above only covered
  // brands; a local tanning, nail or lash studio went through for a football
  // player. Now refused in every lane for a men's-sport athlete.
  if (isMale({ sport, gender }) && WOMENS_LOCAL.test(n)) return `${n} is a business for women, and does not fit a men's ${String(sport || 'sport').toLowerCase()} athlete`;
  return null;
}

// Tanning, nails, lashes, brows, waxing, blow-dry bars, bridal and women's boutiques.
const WOMENS_LOCAL = /\b(tan(ning)?\b|spray tan|sun ?tan|nails?\b|nail (bar|salon|spa|studio)|manicure|pedicure|lash(es)?\b|brow(s)?\b|microblading|wax(ing)? (center|studio|bar|salon)|european wax|blow ?dry|blowout|bridal|bride\b|women'?s (boutique|clothing|apparel|fashion)|ladies|lingerie|maternity|med ?spa|medspa|hair extensions?)/i;
// A man, as far as the record says: a stated gender, or a men's sport.
function isMale({ sport, gender } = {}) {
  const g = String(gender || '').trim().toLowerCase();
  if (g) return /^(m|male|man|men|mens|men's)$/.test(g);
  const sp = String(sport || '');
  if (/women|\bgirls?\b|softball/i.test(sp)) return false;
  return MENS_SPORTS.test(sp);
}

function typeCap(category, fallback) {
  return ONE_PER_FIVE.has(String(category || '').toLowerCase()) ? 1 : fallback;
}

module.exports = { reason, typeCap, NEVER, ONE_PER_FIVE, WOMENS_LOCAL, isMale };
