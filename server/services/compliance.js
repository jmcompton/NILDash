'use strict';
// ── THE COMPLIANCE GATE ──────────────────────────────────────────────────────
//
// WHAT THIS IS: a deterministic pre-send gate. Rules are lookups, never
// judgments. No model decides whether something is compliant. A model may have
// classified a business category upstream; the rule that says a minor cannot
// promote alcohol is a table, and it lives here.
//
// WHAT IT IS NOT: it is not a legal opinion, and it does not check the six things
// we hold no data for. Every one of those is named in UNCHECKED below and
// surfaced on the record, because a check that silently passes is worse than no
// check at all -- it manufactures confidence nobody earned.
//
// ── WHAT WE CAN ACTUALLY VERIFY, AND FROM WHERE ─────────────────────────────
//
// VERIFIABLE (these are the rules below):
//
//   Business category
//     brand_evidence_cache, lane='places', evidence->'types' and ->>'primaryType'
//     Google Places types, persisted per brand+region by placesLookup.js.
//     COMPLETENESS: only for brands that got a Places lookup. A brand with no
//     row cannot be classified, and that is a HOLD, never a pass. Types are also
//     imperfect -- a bar typed `restaurant` classifies as a restaurant -- so a
//     name-marker pass runs alongside the type check. Both can only ever raise
//     severity, never lower it.
//
//   Athlete age, WHEN the agent has entered a date of birth
//     athletes.data->>'dob'. This field did not exist before this gate; nothing
//     backfills it. An athlete without one is UNKNOWN, and unknown age against a
//     restricted category is a HOLD. It is never assumed to be an adult.
//
//   Whether the gate could run at all
//     Fail closed. A throw, an unreachable database, a missing athlete -- all of
//     them hold. See evaluate()'s catch.
//
// NOT VERIFIABLE -- deliberately absent rather than approximated:
//
//   The athlete's school policy
//     No table, no column, no field anywhere in this codebase. Most policies sit
//     behind a school login. We cannot read them, so there is no rule here that
//     pretends to.
//
//   Conflicts with the school's existing sponsors
//     outreach_queue.sponsor_signal is OUR OWN deal history at that school (see
//     scout.js schoolSponsorSignals). It is a ranking boost. It is not the
//     school's multimedia-rights sponsor roster, and using it as one would flag
//     the wrong businesses and miss every real conflict.
//
//   State restricted-category rules
//     nilStateRules.js covers 51 jurisdictions but contains agent registration,
//     NIL statute framing, high-school association pointers and the disclosure
//     threshold. It contains ZERO category rules -- not one mention of alcohol,
//     tobacco, cannabis, gambling, firearms, adult or supplements. Only 6 of 51
//     entries are marked "confident"; the other 45 say in their own text to
//     verify the current rule. It is a reference layer, not a rule engine, so it
//     is ATTACHED to a hold as context and never used to decide one.
//
//   Disclosure thresholds as a send gate
//     The $600 House-settlement NIL Go threshold is real and is in
//     nilStateRules.NIL_GO_THRESHOLD. But at send time there is no deal and no
//     value -- the pitch has not been agreed. Disclosure is a post-agreement
//     duty, so it is prepared in prepareDisclosureFiling() against a CLOSED deal,
//     not enforced against an outbound email.
//
// FILING IS OUT OF SCOPE. We prepare, the agent submits.

const RULES_VERSION = '2026-08-1';

// Named so the record can say what was NOT looked at. Rendered with every hold.
const UNCHECKED = [
  'school policy — we hold no school NIL policy data',
  'conflicts with the school\'s existing sponsors — we hold no sponsor roster',
  'state category rules — the state layer carries no category restrictions',
];

// ── THE CATEGORY TABLE ───────────────────────────────────────────────────────
//
// TWO KINDS OF WORD, and the difference is the whole boundary.
//
//   nameMarkers  STRONG. A word or phrase that nearly every business carrying
//                it in its name actually sells the restricted thing: brewing,
//                distillery, casino, racetrack, dispensary, vape, ammunition,
//                strip club. Enough on its own.
//   weakMarkers  A word that is also ordinary English or common in unrelated
//                trades: "adult" (Adult Recreation Center, adult education),
//                "gentlemen" (Gentlemen's Grooming, a barbershop), "guns"
//                (Young Guns Roofing), "wine", "spirits", "poker", "keno",
//                "hemp", "greyhound". NEVER enough on its own. It counts only
//                when something else says the same thing: one of the
//                category's Google types, or Google's own description of the
//                place. Uncorroborated, it is reported as `possible` (for a
//                person to look at) and blocks nothing.
//
// Google's description ("Race Course", "Sports Bar") is matched against BOTH
// lists: it is Google stating what the place is, not a name that might be a
// pun.
// placesTypes: Google Places types. nameMarkers: word-boundary matched against
// the business name, for the cases Google types miss (cannabis has no type at
// all; a bar is frequently typed `restaurant`).
//
// minor / adult: the severity when the athlete is known to be under 18, and when
// they are known to be 18 or over. Unknown age never uses the adult column --
// see severityFor().
const CATEGORIES = [
  {
    key: 'alcohol', label: 'alcohol',
    placesTypes: ['bar', 'liquor_store', 'night_club', 'brewery', 'wine_bar', 'pub'],
    nameMarkers: ['brewery', 'breweries', 'brewing', 'brewpub', 'brewhouse', 'distillery', 'winery', 'liquor',
      'taproom', 'tap room', 'taphouse', 'tap house', 'alehouse', 'ale house', 'pub', 'tavern',
      'wine bar', 'wine shop', 'wine store', 'beer garden', 'biergarten', 'bottle shop', 'sports bar', 'cocktail bar'],
    weakMarkers: ['wine', 'spirits', 'saloon', 'cantina', 'beer', 'cocktail', 'cocktails'],
    // Promoting alcohol as a minor is not a policy question.
    minor: 'block', adult: 'hold',
    why: 'alcohol',
  },
  {
    key: 'tobacco', label: 'tobacco, vaping or nicotine',
    placesTypes: ['tobacco_shop'],
    nameMarkers: ['tobacco', 'cigar', 'cigars', 'cigarette', 'cigarettes', 'vape', 'vapes', 'smoke shop', 'smokeshop', 'hookah'],
    weakMarkers: ['vapor', 'smoke'],
    minor: 'block', adult: 'hold',
    why: 'tobacco or nicotine',
  },
  {
    key: 'cannabis', label: 'cannabis, THC or CBD',
    // Google publishes no cannabis type; the name is all we have.
    placesTypes: [],
    // Plus the dispensary chains whose names carry none of those words (a
    // Stiiizy or a MedMen reads as a clothing brand). Only unambiguous names.
    nameMarkers: ['cannabis', 'marijuana', 'dispensary', 'thc', 'kratom',
      'stiiizy', 'medmen', 'trulieve', 'curaleaf', 'cannabist', 'zen leaf', 'planet 13'],
    weakMarkers: ['cbd', 'hemp', 'kava'],
    minor: 'block', adult: 'hold',
    why: 'cannabis or a related product',
  },
  {
    key: 'gambling', label: 'gambling or sports betting',
    placesTypes: ['casino'],
    // A racetrack, card room, off-track betting parlour or bingo hall is a
    // gambling business whatever Google types it: Los Alamitos Race Course
    // came back typed `restaurant` (it has one inside) and reached a college
    // team's slate as "your restaurant". Matched against the name AND against
    // Google's own description of the place (primaryTypeDisplayName).
    nameMarkers: ['casino', 'casinos', 'sportsbook', 'sports book', 'betting', 'wager', 'wagering',
      'lottery', 'lotto', 'pachinko', 'poker room', 'bingo hall', 'keno lounge',
      'race course', 'racecourse', 'race track', 'racetrack', 'horse racing', 'harness racing',
      'turf club', 'jockey club', 'thoroughbred club', 'racing club', 'off track betting', 'off-track betting', 'simulcast', 'satellite wagering',
      'dog track', 'jai alai', 'card room', 'cardroom', 'card club', 'gaming hall', 'gaming club',
      // The betting operators by name ("bet" alone matched a legal-aid charity).
      'draftkings', 'fanduel', 'betmgm', 'bet365', 'pointsbet', 'prizepicks', 'underdog fantasy', 'caesars sportsbook'],
    weakMarkers: ['bets', 'poker', 'keno', 'bingo', 'slots', 'bookmaker', 'bookie', 'thoroughbred', 'otb',
      'off track', 'off-track', 'greyhound', 'fantasy sports', 'daily fantasy', 'sports wagering', 'gambling'],
    // Athlete endorsement of sports betting is prohibited by the NCAA for every
    // athlete, not only minors.
    minor: 'block', adult: 'block',
    why: 'gambling or sports betting',
  },
  {
    key: 'firearms', label: 'firearms',
    placesTypes: ['gun_store'],
    nameMarkers: ['firearm', 'firearms', 'ammo', 'ammunition', 'gun shop', 'gun store', 'gun range', 'gun club',
      'gunsmith', 'gunsmithing', 'shooting range', 'guns & ammo', 'guns and ammo'],
    weakMarkers: ['gun', 'guns', 'rifle', 'rifles', 'pistol', 'pistols', 'armory', 'tactical'],
    minor: 'block', adult: 'hold',
    why: 'firearms',
  },
  {
    key: 'adult', label: 'adult entertainment',
    placesTypes: ['adult_entertainment_store', 'strip_club'],
    nameMarkers: ['strip club', 'adult entertainment', 'adult store', 'adult boutique', 'adult video', 'adult novelty',
      'adult toys', 'adult superstore', 'sex shop', "gentlemen's club", 'gentlemens club', "gentleman's club",
      'escort', 'escorts', 'xxx'],
    weakMarkers: ['adult', 'gentlemen', 'gentlemens', 'cabaret', 'lingerie'],
    // Prohibited under a school's name at any age.
    minor: 'block', adult: 'block',
    why: 'adult entertainment',
  },
  {
    // A COLLECTIVE PAYS ATHLETES; IT DOES NOT SPONSOR THEM. Pitching one is a
    // category error, not an age question, so it is blocked for everyone.
    // Detected by services/collectives (a named list, collective-only
    // phrases, and the word "collective" when the business is not a consumer
    // business) -- see classifyBusiness below. No markers here: the detector
    // owns the rule, including the Coffee Collective exception.
    key: 'collective', label: 'NIL collective (pays athletes; not a sponsor)',
    placesTypes: [], nameMarkers: [], weakMarkers: [],
    minor: 'block', adult: 'block',
    why: 'an NIL collective, which pays athletes and is never a sponsor',
  },
  {
    // NOT A BUSINESS THAT BUYS ENDORSEMENTS: NIL media and valuation sites
    // (On3), recruiting services, NIL platforms, sports media, athletic
    // departments and teams. Detected by services/notASponsor. Blocked for
    // everyone: it is a category error, not an age question.
    key: 'not-a-sponsor', label: 'not a sponsor (media, valuation, recruiting, platform or athletic program)',
    placesTypes: [], nameMarkers: [], weakMarkers: [],
    minor: 'block', adult: 'block',
    why: 'not a business that buys athlete endorsements',
  },
  {
    key: 'supplements', label: 'supplements',
    placesTypes: [],
    nameMarkers: ['supplement', 'supplements', 'nutraceutical', 'sarms', 'peptide', 'pre-workout', 'preworkout'],
    // Not illegal, but NCAA banned-substance exposure sits on the athlete at any
    // age. A human decides.
    minor: 'hold', adult: 'hold',
    why: 'supplements, which carry NCAA banned-substance risk',
  },
];

const CATEGORY_BY_KEY = {};
for (const c of CATEGORIES) CATEGORY_BY_KEY[c.key] = c;

// Word-boundary match, so "gun" does not fire on "Burgundy" and "adult" does not
// fire on "Adulthood Coffee". Multi-word markers keep their spaces.
function _marks(name, markers) {
  const s = String(name || '').toLowerCase().replace(/[\u2018\u2019]/g, "'");
  if (!s) return null;
  for (const mk of markers) {
    const re = new RegExp('\\b' + mk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+') + '\\b', 'i');
    if (re.test(s)) return mk;
  }
  return null;
}

// Classify a business. Returns EVERY category it hits, because a business can be
// both (a brewery with a shooting range is not a hypothetical in this market).
//
// `evidence` is the lane='places' evidence JSONB, or null when we have no row --
// and null is the case that must never read as clean.
function classifyBusiness(brandName, evidence) {
  const types = (evidence && Array.isArray(evidence.types) ? evidence.types : [])
    .concat(evidence && evidence.primaryType ? [evidence.primaryType] : [])
    .map((t) => String(t).toLowerCase());
  // WHAT GOOGLE SAYS IT IS, in words ("Race Course", "Sports Bar"). The name
  // markers are checked against it too: a type list can say `restaurant` for a
  // racetrack that serves food, but its description says what it is.
  const described = evidence && (evidence.primaryTypeDisplayName || evidence.primaryTypeLabel || evidence.primary_type_label) || '';
  const describedAs = (evidence && evidence.primaryType ? String(evidence.primaryType).replace(/_/g, ' ') : '');
  const hits = [], possible = [];
  for (const c of CATEGORIES) {
    const all = c.nameMarkers.concat(c.weakMarkers || []);
    const byType = types.find((t) => c.placesTypes.indexOf(t) !== -1) || null;
    const byName = _marks(brandName, c.nameMarkers);
    const byDesc = byType || byName ? null : (_marks(described, all) || _marks(describedAs, all));
    if (byType || byName || byDesc) {
      hits.push({
        key: c.key, label: c.label, why: c.why,
        basis: byType ? `Google Places type "${byType}"`
          : byName ? `the business name contains "${byName}"`
          : `Google describes it as "${described || describedAs}"`,
      });
      continue;
    }
    // A weak word alone: reported, never enforced (see the table above).
    const weak = _marks(brandName, c.weakMarkers || []);
    if (weak) possible.push({ key: c.key, label: c.label, basis: `the name contains "${weak}", which alone is not enough` });
  }
  // THE COLLECTIVE RULE (services/collectives): its own detector, because the
  // word "collective" blocks only when the business is not a consumer one.
  // services/notASponsor asks the collective detector first, then its own
  // rules (media, valuation, recruiting, platforms, athletic programs).
  if (!hits.some((h) => h.key === 'collective' || h.key === 'not-a-sponsor')) {
    const col = require('./notASponsor').detect(brandName, {
      types, primaryType: evidence && evidence.primaryType, primaryTypeDisplayName: described || null,
      category: evidence && evidence.category,
      // The address it would go to: a .edu one is a university department.
      email: evidence && evidence.email, website: evidence && evidence.website,
    });
    if (col) {
      const c = CATEGORY_BY_KEY[col.key];
      hits.push({ key: c.key, label: c.label, why: c.why, basis: col.why, needsCategory: col.needsCategory });
    }
  }
  return {
    hits,
    possible,
    // THE DISTINCTION THAT MATTERS. "We looked and found nothing restricted" and
    // "we could not look" are different answers, and only the first is a pass.
    classified: !!(evidence && (types.length || evidence.found === true)),
    types,
  };
}

// ── AGE ──────────────────────────────────────────────────────────────────────
// Returns { known, minor, years } and never guesses. An unparseable or absent
// date of birth is known:false, which the severity table treats as its own case
// rather than as an adult.
// THREE OUTCOMES, NOT TWO. "We hold no date of birth for this athlete" and "we
// could not read this athlete at all" are different facts and need different
// responses, and collapsing them is how an empty roster table survived: every
// pitch held on unknown age, which is exactly what a correctly-working gate over
// a roster with no birthdays looks like. Indistinguishable, so nobody looked.
//
//   known:true                      an age we can act on
//   known:false, reason:'absent'    we read the athlete, there is no dob -> HOLD
//   known:false, reason:'unreadable' we could not read the athlete -> ERROR
//
// `reason` is also set for a dob we hold but cannot parse, because a corrupt
// value is a fault to fix rather than a blank to fill.
function ageFrom(dob, now, opts = {}) {
  // The caller could not produce an athlete record at all. Not the same as an
  // athlete with no birthday on file.
  if (opts.sourceUnreadable) {
    return { known: false, minor: null, years: null, reason: 'unreadable',
      detail: opts.sourceDetail || 'the athlete record could not be read' };
  }
  if (dob === undefined || dob === null || dob === '') {
    // ── THE ATTESTATION, WHEN THERE IS NO BIRTHDAY ─────────────────────────
    //
    // Requiring a date of birth meant every new athlete was held on every
    // restricted category until an agent went and found a birthday, which for a
    // roster of 45 is a wall between signing a client and doing anything for
    // them. The agent knows whether their own client is eighteen; they do not
    // always know the date.
    //
    // A DOB STILL WINS when we have one -- it is checkable and this is not, so
    // this only ever fills a gap, never overrides. `source` travels with the
    // answer so the compliance log records WHICH kind of evidence decided a
    // send, and an attested adult can be told apart from a verified one later.
    //
    // What this does NOT do is open the hard categories. Every restricted
    // category's `adult` severity is 'hold' or 'block', never 'pass', so an
    // attested adult still gets a human decision on alcohol, tobacco, cannabis,
    // gambling and firearms. It moves them from block to hold, not to send.
    if (opts.over18 === true) {
      return { known: true, minor: false, years: null, reason: null, source: 'attested' };
    }
    // An explicit "no" is stronger information than silence and is treated as
    // such: a known minor, blocked outright rather than merely held.
    if (opts.over18 === false) {
      return { known: true, minor: true, years: null, reason: null, source: 'attested' };
    }
    // ── A PRO IS AN ADULT BY DEFAULT ──────────────────────────────────────
    // There is no over-18 checkbox on a pro, because the answer is not in
    // doubt. The gate still runs the adult row of every restricted category,
    // so a pro is held (never passed) on alcohol, gambling and the rest; and a
    // date of birth or an explicit "no" above still wins over this default.
    if (opts.pro === true) {
      return { known: true, minor: false, years: null, reason: null, source: 'pro' };
    }
    return { known: false, minor: null, years: null, reason: 'absent' };
  }
  const d = new Date(dob);
  // ── A CORRUPT DATE MUST NOT OUTRANK THE CHECKBOX ──────────────────────────
  //
  // An unparseable stored date used to return "unknown" and never look at the
  // attestation, so an athlete with a junk `dob` was held on every restricted
  // category even with "18 or over" ticked. That was survivable while the form
  // still had a date field to correct it in. It is not survivable now: the
  // field is gone, so there is no way for an agent to fix the value, and the
  // athlete would be stuck behind a hold forever.
  //
  // The bad date is still REPORTED -- `detail` and `badDob` travel with the
  // answer so it reads as a fault to clean up rather than vanishing -- but the
  // agent's answer decides. A date we cannot read is not evidence of anything.
  const bad = (why) => {
    if (opts.over18 === true || opts.over18 === false) {
      return { known: true, minor: opts.over18 === false, years: null, reason: null,
        source: 'attested', badDob: true, detail: why };
    }
    if (opts.pro === true) {
      return { known: true, minor: false, years: null, reason: null,
        source: 'pro', badDob: true, detail: why };
    }
    return { known: false, minor: null, years: null, reason: 'unreadable', detail: why };
  };
  if (isNaN(d.getTime())) return bad(`the stored date of birth (${String(dob).slice(0, 32)}) is not a date`);
  const ref = now ? new Date(now) : new Date();
  if (d.getTime() > ref.getTime()) return bad('the stored date of birth is in the future');
  let years = ref.getUTCFullYear() - d.getUTCFullYear();
  const m = ref.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && ref.getUTCDate() < d.getUTCDate())) years--;
  if (years < 0 || years > 120) return bad(`the stored date of birth implies an age of ${years}`);
  // A real date, so `source` says so -- the attestation above never reaches here.
  return { known: true, minor: years < 18, years, reason: null, source: 'dob' };
}

// The severity table. Unknown age is ITS OWN ROW and always at least a hold: we
// will not send a minor an alcohol pitch because nobody filled in a birthday.
function severityFor(category, age) {
  const c = CATEGORY_BY_KEY[category];
  if (!c) return 'hold';
  if (!age.known) {
    // Never softer than the adult severity, never harder than a block.
    return c.adult === 'block' ? 'block' : 'hold';
  }
  return age.minor ? c.minor : c.adult;
}

// 'pass' MUST be in this table. It was not, and the consequence was the exact
// failure this gate exists to prevent: RANK['pass'] was undefined, every
// `RANK[b] > undefined` comparison was false, so worst() returned 'pass' no
// matter what it was given. The rules all fired, the findings were all correct,
// every severity was right -- and evaluate() returned "pass" on alcohol to a
// 16-year-old. A missing key in a lookup table is how a gate silently opens.
const RANK = { pass: -1, note: 0, hold: 1, block: 2 };
const worst = (a, b) => {
  // An unknown severity is treated as the most severe thing we know, never as
  // the least. A typo in a rule must not be a way through.
  if (!(a in RANK)) return 'block';
  if (!(b in RANK)) return 'block';
  return RANK[b] > RANK[a] ? b : a;
};

// ── EVALUATE ─────────────────────────────────────────────────────────────────
// The only entry point the send path calls. FAILS CLOSED: every path that is not
// an explicit, successful pass returns a hold or a block. It cannot throw.
//
// facts in: { brandName, evidence, dob, athleteName, school, stateCode,
//             athleteType ('college' | 'pro'), city, stateNote }
//
// ── COLLEGE AND PRO ─────────────────────────────────────────────────────────
// The restricted categories are about the ENDORSEMENT, not the enrollment: an
// alcohol brand is an alcohol brand whoever fronts it, and the state's rule on
// who may advertise it applies to a pro in Denver exactly as it does to a
// sophomore in Tuscaloosa. So the category table and the state rules run for
// both. What a pro does NOT have is a school: the agent-stated school
// restrictions are skipped, and the wording never asks about a school policy.
async function evaluate(pool, ctx) {
  const findings = [];
  let decision = 'pass';
  try {
    const brandName = String((ctx && ctx.brandName) || '').trim();
    if (!brandName) {
      return _closed('no-brand', 'this outreach has no business name on it, so nothing could be checked');
    }
    const isPro = ctx.athleteType === 'pro';

    const age = ageFrom(ctx.dob, ctx.now, {
      sourceUnreadable: !!ctx.athleteUnreadable,
      sourceDetail: ctx.athleteUnreadableDetail,
      // The agent's over-18 answer, used only when no date of birth is on file.
      over18: ctx.over18,
      // A pro with neither is an adult. See ageFrom.
      pro: isPro,
    });

    // ── THE SOURCE ITSELF IS BROKEN. ERROR, NOT HOLD. ───────────────────────
    // A hold says "a person needs to decide". Nobody can decide anything about
    // an athlete we cannot read, and a queue of holds that all say "unknown age"
    // is indistinguishable from a roster where nobody has entered a birthday --
    // which is precisely how an empty roster table went unnoticed. This is a
    // fault to fix, so it is reported as one and it stops the send either way.
    if (age.reason === 'unreadable') {
      return {
        decision: 'block',
        findings: [{
          ruleKey: 'source-unreadable',
          ruleLabel: 'the athlete record could not be read',
          severity: 'block',
          reason: `${age.detail || 'the athlete record could not be read'}. This is not a `
            + 'missing birthday, it is a broken read: nothing can be decided about this '
            + 'athlete until it is fixed. Nothing was sent.',
        }],
        unchecked: UNCHECKED, rulesVersion: RULES_VERSION, ranAt: new Date(),
        sourceError: true,
      };
    }

    // ── NO STATE IS A BLOCK, NEVER A QUIET PASS ─────────────────────────────
    // The state rules are keyed on the athlete's state. This used to be derived
    // from the school and, when the school did not resolve, the rules were
    // simply skipped: the category table still held, but "no state rule applied"
    // and "we never looked" were the same silence. Now an athlete with no state
    // -- a school that resolves nowhere, or a pro whose city was typed without
    // one -- is a block that names the fix. It is a block rather than a hold
    // because there is nothing for a person to decide: the record is missing a
    // field, and the missing field is on the athlete, not on this business.
    if (!ctx.stateCode) {
      findings.push({
        ruleKey: 'state-unknown',
        ruleLabel: 'no state on file for this athlete',
        severity: 'block',
        reason: `We could not work out which state ${ctx.athleteName || 'this athlete'} is in, so no `
          + 'state rules could be checked. '
          + (ctx.stateNote || (isPro
            ? 'Enter their city as "City, ST" on their profile.'
            : 'Correct the school on their profile, or enter it as "School, ST".'))
          + ' Nothing sends for this athlete until then.',
      });
      decision = worst(decision, 'block');
    }

    const cls = classifyBusiness(brandName, ctx.evidence);

    // 1. WE COULD NOT LOOK. Not a pass.
    if (!cls.classified && !cls.hits.length) {
      findings.push({
        ruleKey: 'category-unknown',
        ruleLabel: 'business category could not be verified',
        severity: 'hold',
        reason: `We hold no Google Places record for ${brandName}, so its category could not be `
          + 'checked against the restricted list. Confirm what this business does before it goes out.',
      });
      decision = worst(decision, 'hold');
    }

    // 2. RESTRICTED CATEGORIES.
    // AGENT-SUPPLIED SCHOOL RESTRICTIONS. The agent ticked this category on the
    // athlete, saying their school forbids it. We did not check with the school
    // and this never claims we did -- but a stated restriction is a block, not a
    // hold: the agent already made the decision when they ticked it, and asking
    // them to re-approve their own rule every time is not a safeguard.
    // A pro has no school, so a school restriction left over on the record
    // (from before the athlete went pro, say) does not apply.
    const stated = new Set(!isPro && Array.isArray(ctx.schoolRestrictions)
      ? ctx.schoolRestrictions.map((x) => String(x).toLowerCase()) : []);

    for (const h of cls.hits) {
      if (stated.has(h.key)) {
        findings.push({
          ruleKey: 'school-restricted-' + h.key,
          ruleLabel: h.label + ' — restricted by the school',
          severity: 'block',
          source: 'agent',
          reason: `${brandName} looks like ${h.why} — ${h.basis}. You recorded that `
            + `${ctx.school || 'this athlete\'s school'} restricts this category. `
            + 'That came from you, not from the school — we hold no school policy data and did not check.',
        });
        decision = worst(decision, 'block');
        continue;   // the school rule is the stricter answer; do not also file the age one
      }
      let sev = severityFor(h.key, age);
      // A STATE RULE CAN TIGHTEN, NEVER LOOSEN. If the table says this state
      // blocks the category, that wins. If it says 'allow', the category table's
      // answer still stands: a state permitting alcohol advertising says nothing
      // about whether this athlete's school does, and we hold no school policy.
      // The only thing 'allow' changes is what the record says.
      const sRule = ctx.stateRule && ctx.stateRule[h.key];
      let stateNote = null;
      if (sRule) {
        const stateSev = age.known && age.minor ? sRule.minor_rule : sRule.adult_rule;
        if (stateSev !== 'allow') sev = worst(sev, stateSev);
        stateNote = ` ${sRule.state_code} rule: ${sRule.citation}`
          + (sRule.confidence === 'verify' ? ' (marked for verification)' : '')
          + `, checked ${new Date(sRule.date_checked).toISOString().slice(0, 10)}.`;
      }
      // No age in years for an attested or a pro adult, so the sentence says
      // what we actually know instead of "is null".
      const nm = ctx.athleteName || 'This athlete';
      const who = age.known
        ? (age.years !== null && age.years !== undefined
          ? (age.minor ? `${nm} is ${age.years}, a minor` : `${nm} is ${age.years}`)
          : age.source === 'pro'
            ? `${nm} is a pro and is treated as an adult`
            : (age.minor ? `${nm} is recorded by you as a minor` : `${nm} is recorded by you as 18 or over`))
        : `We do not hold a date of birth for ${ctx.athleteName || 'this athlete'}, so we cannot rule out that they are a minor`;
      findings.push({
        ruleKey: 'category-' + h.key,
        ruleLabel: h.label,
        severity: sev,
        source: sRule ? 'state-rule' : 'rule',
        reason: `${brandName} looks like ${h.why} — ${h.basis}. ${who}.`
          + (stateNote || '')
          + (sev === 'block'
            ? ' This cannot be sent.'
            : (isPro
              ? ' A person needs to decide whether this endorsement is appropriate for them; there is no school policy to check, but the category is still a restricted one.'
              : ' A person needs to decide whether this is appropriate under the school\'s policy, which we do not hold.')),
      });
      decision = worst(decision, sev);
    }

    // 3. AGE UNKNOWN, on its own, is a note. It only becomes a hold when it
    //    meets a restricted category above -- an unknown birthday is not a
    //    reason to stop a pitch to a coffee shop.
    if (!age.known && !cls.hits.length) {
      findings.push({
        // POINTS AT THE CHECKBOX, NOT AT A BIRTHDAY. The date-of-birth field has
        // been removed from every form, so "until it is entered" was advice an
        // agent could no longer act on. The answerable question is the one that
        // is still on the profile.
        ruleKey: 'dob-missing', ruleLabel: 'age not on file', severity: 'note',
        reason: `No age on file for ${ctx.athleteName || 'this athlete'}. Nothing here needs it, `
          + 'but a restricted-category business would be held until "18 or over" is ticked '
          + 'on their profile.',
      });
      decision = worst(decision, 'note');
    }

    return { decision, findings, unchecked: UNCHECKED, rulesVersion: RULES_VERSION, ranAt: new Date() };
  } catch (e) {
    // FAIL CLOSED. A gate that throws must not become a gate that waves through.
    return _closed('gate-error', 'the compliance gate could not complete: ' + e.message);
  }
}

function _closed(ruleKey, reason) {
  return {
    decision: 'hold',
    findings: [{ ruleKey, ruleLabel: 'the check could not run', severity: 'hold', reason }],
    unchecked: UNCHECKED, rulesVersion: RULES_VERSION, ranAt: new Date(), failedClosed: true,
  };
}

// ── STATE CATEGORY RULES ─────────────────────────────────────────────────────
// Reads the structured table, never nilStateRules.js. That file is prose written
// to be read by a person; this is a lookup meant to be read by a gate, and the
// two must not be confused.
//
// A MISSING ROW IS NOT PERMISSION. There is deliberately no fallback: no row
// means the gate applies its own category table, which holds. Adding a state
// rule can tighten the outcome for that state, or record that the state
// genuinely allows it -- it can never loosen the gate by being absent.
async function stateRuleFor(pool, stateCode, category) {
  if (!pool || !stateCode || !category) return null;
  try {
    const r = await pool.query(
      `SELECT * FROM state_category_rules
        WHERE state_code = UPPER($1) AND category = LOWER($2) LIMIT 1`, [stateCode, category]);
    return r.rows[0] || null;
  } catch (e) {
    // A table that cannot be read is not a table that says yes.
    console.error('[compliance] state rule lookup failed:', e.message);
    return null;
  }
}

// Resolve the athlete's state from their school, using the SAME resolution the
// rest of the app uses. Returns null when it does not resolve, and null means
// no state rule applies -- which leaves the category table's answer standing.
function stateCodeForSchool(school) {
  if (!school) return null;
  try {
    const { stateCodeFromText } = require('../nilStateRules');
    // The resolver, not the bare map: case, spacing, aliases and a typo are
    // the same school, and a state rule keyed on the school must find it.
    const { resolveSchool } = require('./schoolResolver');
    const loc = resolveSchool(String(school));
    if (loc && loc.state) return stateCodeFromText(loc.state);
    return stateCodeFromText(String(school));
  } catch (_) { return null; }
}

// ── THE ATHLETE'S STATE, FROM WHATEVER THEY HAVE ─────────────────────────────
// The one resolver the gate uses. Returns { stateCode, source, note }: a code
// with where it came from, or null with a note saying what is missing -- and
// the note is what evaluate() puts on the block, so the agent reads the fix.
//
//   pro      -> the city they play in, "Denver, CO"      (source 'city')
//   college  -> the shipped school map                    (source 'school-map')
//            -> a state written into the school string    (source 'school-text')
//            -> the school geocode the nightly run cached  (source 'school-geocode')
//
// The geocode step is what keeps a real D2 school off the map from blocking
// every send: the nightly run already resolved "Bentley University" to
// Waltham, MA and wrote it down, so the gate reads the same answer.
async function stateCodeFor(pool, athlete) {
  const a = athlete || {};
  const isPro = a.athleteType === 'pro';
  let stateCodeFromText;
  try { ({ stateCodeFromText } = require('../nilStateRules')); } catch (_) { stateCodeFromText = () => null; }
  if (isPro) {
    const city = String(a.city || '').trim();
    if (!city) return { stateCode: null, source: null, note: 'No city on file for this pro. Enter it as "City, ST" on their profile.' };
    // Only the part after the comma, or a spelled-out state, counts. A bare
    // "Denver" is a city we can search but not a state we can rule on.
    const tail = city.includes(',') ? city.split(',').pop().trim() : null;
    const code = tail ? stateCodeFromText(tail) : null;
    if (code) return { stateCode: code, source: 'city', note: null };
    return { stateCode: null, source: null, note: `"${city}" has no state. Enter the city as "City, ST" on their profile.` };
  }
  const school = String(a.school || '').trim();
  if (!school) {
    // In the portal with no school on file: the hometown's state, where his deals are.
    if (a.inPortal || require('./athleteRecord').inPortalOf(a)) {
      const ht0 = String(a.hometown || '').trim();
      const code0 = ht0.includes(',') ? stateCodeFromText(ht0.split(',').pop().trim()) : null;
      if (code0) return { stateCode: code0, source: 'portal-hometown', note: null };
    }
    return { stateCode: null, source: null, note: 'No school on file. Enter one on their profile.' };
  }
  // A HIGH SCHOOL ATHLETE'S STATE IS THEIR HOMETOWN'S (services/athleteRecord
  // anchors their market there for the same reason): "Cleveland High School"
  // is a dozen schools and none is on the college map. Nov 30 2026: 79 of 94
  // businesses for one athlete were refused "no state on file".
  if (/\bhigh\s*school\b|\bh\.?s\.?$/i.test(school)) {
    const ht = String(a.hometown || '').trim();
    const tail = ht.includes(',') ? ht.split(',').pop().trim() : null;
    const code = tail ? stateCodeFromText(tail) : null;
    if (code) return { stateCode: code, source: 'high-school-hometown', note: null };
  }
  try {
    const { resolveSchool } = require('./schoolResolver');
    const loc = resolveSchool(school);
    const mapped = loc && loc.state ? stateCodeFromText(loc.state) : null;
    if (mapped) return { stateCode: mapped, source: 'school-map', note: null };
  } catch (_) { /* fall through to the text and the cache */ }
  const fromText = stateCodeFromText(school);
  if (fromText) return { stateCode: fromText, source: 'school-text', note: null };
  if (pool) {
    try {
      const SchoolGeo = require('./schoolGeocode');
      const key = 'school:' + school.toLowerCase().replace(/\s+/g, ' ');
      const r = await pool.query(
        `SELECT evidence FROM brand_evidence_cache
          WHERE brand_key = $1 AND lane = $2 AND outcome = 'OK'
          ORDER BY refreshed_at DESC LIMIT 1`, [key, SchoolGeo.CACHE_LANE]);
      const ev = r.rows[0] && r.rows[0].evidence;
      const code = ev && ev.state ? stateCodeFromText(String(ev.state)) : null;
      if (code) return { stateCode: code, source: 'school-geocode', note: null };
    } catch (e) {
      // A cache we cannot read is not a state we know.
      console.error('[compliance] school geocode cache read failed:', e.message);
    }
  }
  return { stateCode: null, source: null,
    note: `"${school}" did not resolve to a state. Correct the school on their profile, or enter it as "School, ST".` };
}

// ── THE RECORD ───────────────────────────────────────────────────────────────
// Every hold, block and note is written. This is the product: an agent asking
// "why did this not send" nine months later, and a school or a state asking the
// same question, both get the same answer from the same rows.
async function recordFindings(pool, ctx, result) {
  const ids = [];
  for (const f of result.findings) {
    try {
      const r = await pool.query(
        `INSERT INTO compliance_holds
           (agent_id, athlete_id, outreach_log_id, brand_name, brand_key,
            rule_key, rule_label, severity, reason, facts, rules_version, unchecked)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb)
         -- IDEMPOTENT. releaseDue re-evaluates every tick, so a held draft would
         -- otherwise write an identical row every fifteen minutes forever. The
         -- FIRST record of a hold is the one that counts; re-running the gate is
         -- not a new event.
         ON CONFLICT (outreach_log_id, rule_key) WHERE resolved_at IS NULL DO NOTHING
         RETURNING id`,
        [ctx.agentId || null, ctx.athleteId || null, ctx.outreachLogId || null,
          ctx.brandName || null, ctx.brandKey || null,
          f.ruleKey, f.ruleLabel, f.severity, f.reason,
          JSON.stringify({
            // WHERE THE RULE CAME FROM. 'agent' means a person ticked a box on
            // the athlete; 'rule' means a category table in this codebase. A
            // record that cannot tell those apart is a record that lets an
            // agent's own note be read back as something we verified.
            source: f.source || 'rule',
            schoolRestrictions: Array.isArray(ctx.schoolRestrictions) ? ctx.schoolRestrictions : [],
            dob: ctx.dob ? 'on file' : null,      // the VALUE never goes in the log
            // WHICH kind of evidence decided this, so an attested adult is never
            // mistaken for a verified one when someone audits a send later.
            age: ageFrom(ctx.dob, ctx.now, { over18: ctx.over18, pro: ctx.athleteType === 'pro' }),
            placesTypes: (ctx.evidence && ctx.evidence.types) || null,
            athleteType: ctx.athleteType === 'pro' ? 'pro' : 'college',
            school: ctx.school || null, city: ctx.city || null,
            stateCode: ctx.stateCode || null, stateSource: ctx.stateSource || null,
            failedClosed: !!result.failedClosed,
          }),
          result.rulesVersion, JSON.stringify(result.unchecked)]);
      // No row back means one is already open for this rule, which is the
      // intended outcome, not a failure.
      if (r.rows[0]) ids.push(r.rows[0].id);
    } catch (e) {
      console.error('[compliance] could not record a finding:', e.message);
      // A record that failed to write must not turn into a send. The caller
      // treats a throw here as a hold.
      throw e;
    }
  }
  return ids;
}

// An agent clearing a hold. Blocks are not overridable and the query enforces it
// rather than the caller remembering to.
async function overrideHold(pool, holdId, { agentId, reason }) {
  const why = String(reason || '').trim();
  if (why.length < 10) return { ok: false, error: 'Say why, in a sentence. This goes on the record.' };
  const r = await pool.query(
    `UPDATE compliance_holds
        SET resolved_at = NOW(), resolved_by = $2, resolution = 'overridden', resolution_reason = $3
      WHERE id = $1 AND agent_id = $2 AND resolved_at IS NULL AND severity = 'hold'
      RETURNING id, brand_name, rule_label, outreach_log_id`, [holdId, agentId, why]);
  // THE EMAIL IS DUE AGAIN NOW. The release queue waits a short while before
  // re-checking a held email; an agent who has just overridden the hold should
  // not wait for that. LEAST, so a not-before already in the past stays put.
  if (r.rowCount && r.rows[0].outreach_log_id) {
    await pool.query(
      `UPDATE outreach_logs
          SET scheduled_send_at = LEAST(COALESCE(scheduled_send_at, NOW()), NOW()),
              send_hold_reason = NULL, send_hold_at = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'approved' AND sent_at IS NULL`, [r.rows[0].outreach_log_id]).catch(() => {});
  }
  if (!r.rowCount) {
    const cur = await pool.query(
      `SELECT severity, resolved_at FROM compliance_holds WHERE id = $1 AND agent_id = $2`, [holdId, agentId]);
    const row = cur.rows[0];
    if (!row) return { ok: false, error: 'No such hold.' };
    if (row.severity === 'block') {
      return { ok: false, error: 'This is a hard block and cannot be overridden. Cancel the outreach instead.' };
    }
    if (row.resolved_at) return { ok: false, error: 'That hold was already resolved.' };
    return { ok: false, error: 'That hold could not be resolved.' };
  }
  return { ok: true, hold: r.rows[0] };
}

async function cancelHold(pool, holdId, { agentId, reason }) {
  const r = await pool.query(
    `UPDATE compliance_holds
        SET resolved_at = NOW(), resolved_by = $2, resolution = 'cancelled', resolution_reason = $3
      WHERE id = $1 AND agent_id = $2 AND resolved_at IS NULL
      RETURNING id`, [holdId, agentId, String(reason || 'the agent cancelled this outreach').slice(0, 500)]);
  return { ok: !!r.rowCount };
}

// ── HOLDS FILED ON AN UNKNOWN AGE, ONCE THE AGE IS KNOWN ─────────────────────
// Resolves, as 'auto-cleared', every open hold on this outreach whose recorded
// age fact was "not known". Called by the gate only after it has established
// that the age IS known now (a date of birth, the over-18 box, or a pro), and
// the gate re-evaluates immediately after, so a category that still holds for
// an adult is re-filed with the reason that is actually true. Nothing filed on
// a known age is touched: an agent's decision is not undone by a checkbox.
// Returns the ids cleared, so the caller and the tests can see it happen.
// ── WE COULD NOT LOOK, SO LOOK ──────────────────────────────────────────────
// A business found by a lane other than Places (a web pass, a social or
// national lane) has no Places record, so its category could not be checked
// and the email was held, forever, until someone confirmed it by hand: Cheer
// Athletics Philadelphia and Van Wagner Sports & Entertainment sat approved and
// unsent for days. So at release, one lookup (services/placesLookup: Serper
// first, cached 30 days including "no such place") fills the record; a record
// whose name is this business clears the "could not be verified" hold and the
// gate runs again on it. A result that names some other business is ignored,
// and the hold stays. Never more than once per business per FILL_RETRY_MS in
// one process, so a lookup that cannot answer is not retried every tick.
const FILL_RETRY_MS = 6 * 60 * 60 * 1000;
const _fillTried = new Map();
const _tokens = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9 ]+/g, ' ')
  .split(/\s+/).filter((t) => t.length >= 3 && !['the', 'and', 'inc', 'llc', 'co', 'company', 'group', 'services'].includes(t));
function placeMatches(brandName, place) {
  if (!place || place.found === false || !place.name) return false;
  const a = _tokens(brandName), b = new Set(_tokens(place.name));
  if (!a.length || !b.size) return false;
  // The business's first real word has to be in the place's name, and two
  // thirds of its words: "Cheer Athletics Philadelphia" matches "Cheer
  // Athletics - Philadelphia"; "Van Wagner Sports" does not match "Wagner
  // Law", nor "Floyd's Barbershop" a "Pink Floyd" bar.
  if (!b.has(a[0])) return false;
  return a.filter((t) => b.has(t)).length >= Math.ceil((a.length * 2) / 3);
}
async function fillCategory(pool, log, deps = {}) {
  const brand = String((log && log.brand_name) || '').trim();
  if (!brand || (log && log.places_evidence && log.places_evidence.found !== false)) return null;
  const k = brand.toLowerCase();
  const now = deps.now || Date.now();
  if (_fillTried.has(k) && now - _fillTried.get(k) < FILL_RETRY_MS) return null;
  _fillTried.set(k, now);
  const lookup = deps.lookup || require('./placesLookup').lookupPlaceResult;
  const hint = String(log.city || '').trim();
  let r = null;
  try { r = await lookup(brand, hint); } catch (e) { return null; }
  if (!r || !r.ok || !r.place) return null;
  if (!placeMatches(brand, r.place)) return null;
  if (!(Array.isArray(r.place.types) && r.place.types.length) && !r.place.primaryType) return null;
  if (pool && log.id) {
    const c = await pool.query(
      `UPDATE compliance_holds
          SET resolved_at = NOW(), resolved_by = 'system', resolution = 'auto-cleared',
              resolution_reason = 'filed because no Places record was held; one was found and the gate re-ran'
        WHERE outreach_log_id = $1 AND resolved_at IS NULL AND rule_key = 'category-unknown'
        RETURNING id`, [log.id]).catch(() => ({ rowCount: 0 }));
    if (c.rowCount) console.log(`[compliance] ${brand}: Places record found, cleared the could-not-verify hold on ${log.id}`);
  }
  return r.place;
}
function _resetFillForTests() { _fillTried.clear(); }

async function autoClearAgeHolds(pool, outreachLogId) {
  if (!pool || !outreachLogId) return [];
  const r = await pool.query(
    `UPDATE compliance_holds
        SET resolved_at = NOW(), resolved_by = 'system', resolution = 'auto-cleared',
            resolution_reason = 'filed while the athlete''s age was unknown; the age is now on file and the gate re-ran'
      WHERE outreach_log_id = $1 AND resolved_at IS NULL
        AND facts->'age'->>'known' = 'false'
      RETURNING id, rule_key`, [outreachLogId]);
  if (r.rowCount) console.log(`[compliance] auto-cleared ${r.rowCount} age-unknown hold(s) on ${outreachLogId}: ${r.rows.map((x) => x.rule_key).join(', ')}`);
  return r.rows.map((x) => x.id);
}

// Is this outreach clear to send RIGHT NOW? Reads the record rather than
// re-deriving, so an override actually takes effect and a block cannot be walked
// past by re-running the gate.
// Rules an agent has already decided for THIS outreach. Without this an override
// is theatre: the hold resolves, the gate re-runs on the next tick, re-derives
// the identical finding from the identical data and holds again forever. An
// override is a decision about a rule on a message, so it is remembered as one.
//
// Scoped to (log, rule). Overriding "we could not classify Mystery Co" does not
// clear an alcohol finding on the same message, and does not clear anything at
// all on a different message.
async function overriddenRulesFor(pool, outreachLogId) {
  const r = await pool.query(
    `SELECT DISTINCT rule_key FROM compliance_holds
      WHERE outreach_log_id = $1 AND resolution IN ('overridden', 'approved-by-agent')`, [outreachLogId]);
  return new Set(r.rows.map((x) => x.rule_key));
}

// APPROVAL WINS ON SOFT RULES (see HARD AND SOFT). Every open SOFT hold on
// an approved email is resolved as 'approved-by-agent', on the record, so the
// send gate goes on to the hard rules. -> the rule keys resolved.
const _HARD_SQL = `(rule_key LIKE 'school-restricted-%' OR facts->>'source' = 'state-rule'
  OR rule_key IN ('state-unknown', 'source-unreadable', 'gate-error', 'no-brand')
  OR (severity = 'block' AND rule_key IN ('category-alcohol', 'category-tobacco', 'category-cannabis', 'category-gambling', 'category-firearms', 'category-adult')))`;
async function resolveSoftForApproved(pool, outreachLogId, agentId) {
  const r = await pool.query(
    `UPDATE compliance_holds
        SET resolved_at = NOW(), resolved_by = COALESCE($2, 'agent'), resolution = 'approved-by-agent',
            resolution_reason = 'a judgment, not a legal rule: the agent approved this email, and approving it was the decision'
      WHERE outreach_log_id = $1 AND resolved_at IS NULL AND NOT ${_HARD_SQL}
      RETURNING rule_key`, [outreachLogId, agentId || null]);
  return r.rows.map((x) => x.rule_key);
}
// Soft findings the gate derived again on an approved email, written once as
// approved by the agent (and never again: overriddenRulesFor reads them).
async function recordApproved(pool, ctx, findings) {
  if (!findings.length) return [];
  await recordFindings(pool, ctx, { findings, rulesVersion: RULES_VERSION, unchecked: UNCHECKED });
  return resolveSoftForApproved(pool, ctx.outreachLogId, ctx.agentId);
}

async function openHoldsFor(pool, outreachLogId) {
  const r = await pool.query(
    `SELECT id, rule_key, rule_label, severity, reason, created_at
       FROM compliance_holds
      WHERE outreach_log_id = $1 AND resolved_at IS NULL AND severity IN ('hold','block')
      ORDER BY CASE severity WHEN 'block' THEN 0 ELSE 1 END, id`, [outreachLogId]);
  return r.rows;
}

// ── DISCLOSURE: PREPARED, NOT FILED ──────────────────────────────────────────
// Triggered by a CLOSED deal at or over the House-settlement threshold, not by an
// email. We produce what the agent pastes into the school's portal. We never
// submit -- almost every school requires a login we do not have and should not
// have.
function prepareDisclosureFiling(deal, athlete, stateRef) {
  const { NIL_GO_THRESHOLD, DISCLAIMER } = require('../nilStateRules');
  const value = Number(String((deal && deal.value) || '0').replace(/[^0-9.]/g, '')) || 0;
  if (value < NIL_GO_THRESHOLD) {
    return { required: false, threshold: NIL_GO_THRESHOLD, value,
      note: `$${value} is under the $${NIL_GO_THRESHOLD} threshold, so no NIL Go submission is triggered. `
        + 'The school may still require its own disclosure — check its policy.' };
  }
  return {
    required: true, threshold: NIL_GO_THRESHOLD, value,
    filing: {
      athlete: athlete && athlete.name, school: athlete && athlete.school,
      brand: deal && deal.brand, amount: value,
      closedAt: (deal && deal.closedAt) || null,
      basis: 'House v. NCAA settlement (2025), NIL Go clearinghouse',
    },
    // Said plainly, because an agent who believes we filed it will not file it.
    submission: 'NILDash does not submit this. Your school files NIL disclosures through its own '
      + 'portal, which requires your athlete\'s login. Copy this into that portal.',
    stateReference: stateRef || null,
    // The Protect College Sports Act's deadline (services/pcsa): within 5 days
    // of signing or 30 days of payment, Division I. A warning until it is law.
    pcsaDeadline: require('./pcsa').disclosure({ value, signedAt: (deal && (deal.signedAt || deal.closedAt)) || null,
      paidAt: (deal && deal.paidAt) || null, priorTwelveMonths: (deal && deal.priorTwelveMonths) || 0 }),
    disclaimer: DISCLAIMER,
  };
}

// ── HARD AND SOFT ────────────────────────────────────────────────────────────
// Nov 2026: an email an agent approved (Children's Hospital of Philadelphia
// Sports Medicine) was held at send on a soft judgment ("not a sponsor"), and
// 31 of one agent's approvals never left. The rule since:
//
//   AT SELECTION every finding counts: a business that fails is not a card,
//   before any Hunter credit is spent on it (screenCandidate).
//   AT SEND only a HARD finding stops an approved email. A soft one (a
//   judgment: not a sponsor, a collective, a category we could not verify,
//   supplements, an adult's restricted category under a school policy we do
//   not hold) is the agent's call, and approving it was the call. It is
//   written to the record as approved by the agent, so the record still says
//   what the gate thought.
//   AT APPROVAL a draft with a hard finding is refused with the reason
//   (closer.approve), so an agent never approves what cannot send.
//
// HARD: a school rule the agent entered (school-restricted-*), a state rule
// (source 'state-rule'), an athlete whose state or record cannot be read (the
// law cannot be checked), and a restricted trade the law blocks for this
// athlete (alcohol, tobacco, cannabis, gambling, firearms, adult at severity
// block: a minor). A check that could not run is not soft either: it holds and
// is re-run.
const LEGAL_TRADES = new Set(['alcohol', 'tobacco', 'cannabis', 'gambling', 'firearms', 'adult']);
const TECHNICAL = new Set(['gate-error', 'no-brand']);
function isHard(f) {
  if (!f) return false;
  const k = String(f.ruleKey || f.rule_key || '');
  const src = f.source || (f.facts && f.facts.source) || null;
  if (k.startsWith('school-restricted-')) return true;
  if (src === 'state-rule') return true;
  if (k === 'state-unknown' || k === 'source-unreadable') return true;
  if (TECHNICAL.has(k)) return true;
  const m = k.match(/^category-(.+)$/);
  if (m && LEGAL_TRADES.has(m[1]) && f.severity === 'block') return true;
  return false;
}

// The athlete side of evaluate(), the same way the send gate builds it
// (closer.complianceGate): state from the school or city, the state's rules,
// age, school restrictions. a: the athlete's data (athletes.data) plus
// athlete_type. Cached per athlete for a fill (cache: a Map).
async function athleteContext(pool, a, cache) {
  const d = a || {};
  const key = d.id || d.name || JSON.stringify([d.school, d.city]);
  if (cache && cache.has(key)) return cache.get(key);
  const athleteType = (d.athlete_type === 'pro' || d.athleteType === 'pro') ? 'pro' : 'college';
  const over18 = d.over18 === true || d.over18 === 'true' ? true : (d.over18 === false || d.over18 === 'false' ? false : undefined);
  const st = await stateCodeFor(pool, { athleteType, school: d.school || null, city: d.city || null, hometown: d.hometown || null, inPortal: require('./athleteRecord').inPortalOf(d) });
  const stateRule = {};
  if (st.stateCode) {
    for (const c of CATEGORIES) {
      const row = await stateRuleFor(pool, st.stateCode, c.key);
      if (row) stateRule[c.key] = row;
    }
  }
  const out = { athleteType, over18, stateCode: st.stateCode, stateNote: st.note, stateSource: st.source, stateRule,
    dob: d.dob || null, schoolRestrictions: Array.isArray(d.schoolRestrictions) ? d.schoolRestrictions : [],
    athleteName: d.name || null, school: d.school || null, city: d.city || null };
  if (cache) cache.set(key, out);
  return out;
}

// AT SELECTION: the send gate's evaluate(), on what is known before any
// Hunter credit is spent (the name, the Places record, the website). Every
// finding that would stop or hold a send counts, except two that are not
// about the business: "we could not verify its category" (no Places record
// is not evidence of anything; approving decides it) and supplements (held by
// design for the agent to decide). -> null, or { ruleKey, label, severity, hard, why }.
const SOFT_AT_SELECTION = new Set(['category-unknown', 'category-supplements', 'dob-missing']);
async function screenCandidate(pool, { brandName, place, website, email, athlete, cache, now } = {}) {
  const ax = await athleteContext(pool, athlete, cache);
  const ev = place ? { ...place, found: true } : { found: false };
  if (website) ev.website = website;
  if (email) ev.email = email;
  const r = await evaluate(pool, { ...ax, brandName, evidence: ev, now });
  if (r.decision === 'pass') return null;
  const f = (r.findings || []).filter((x) => x.severity !== 'note' && !SOFT_AT_SELECTION.has(x.ruleKey))
    .sort((x, y) => (RANK[y.severity] || 0) - (RANK[x.severity] || 0))[0];
  if (!f) return null;
  return { ruleKey: f.ruleKey, label: f.ruleLabel, severity: f.severity, hard: isHard(f), why: `${f.ruleLabel}: ${f.reason}` };
}

// AT APPROVAL: the hard findings for a draft, the way the send gate would
// find them. row: outreach_logs + athlete fields (as closer selects them).
async function hardFindingsFor(pool, row, { now } = {}) {
  const ax = await athleteContext(pool, {
    name: row.athlete_name, school: row.school, city: row.city, dob: row.dob, over18: row.over18,
    schoolRestrictions: row.school_restrictions || [], athlete_type: row.athlete_type, athleteType: row.athlete_type_data,
  });
  const r = await evaluate(pool, { ...ax, brandName: row.brand_name,
    evidence: { ...(row.places_evidence || {}), email: row.sent_to_email || row.to_email || null },
    athleteUnreadable: !!row.athlete_missing, now });
  return (r.findings || []).filter(isHard);
}

module.exports = {
  isHard, screenCandidate, hardFindingsFor, athleteContext, LEGAL_TRADES, resolveSoftForApproved, recordApproved,
  RULES_VERSION, UNCHECKED, CATEGORIES, CATEGORY_BY_KEY,
  classifyBusiness, ageFrom, severityFor, evaluate,
  recordFindings, overrideHold, cancelHold, openHoldsFor, overriddenRulesFor, autoClearAgeHolds,
  fillCategory, placeMatches, _resetFillForTests,
  stateRuleFor, stateCodeForSchool, stateCodeFor,
  prepareDisclosureFiling,
};
