'use strict';
// ── ONE ATHLETE RECORD ───────────────────────────────────────────────────────
//
// The Scout and the Writer read the same resolved profile, and every field is
// either PRESENT or EXPLICITLY ABSENT. There are no defaults here, no guesses,
// and no filling a blank with something plausible.
//
// That last rule is the whole point. A missing hometown used to be a blank that
// something downstream would helpfully fill -- the school's city, the market
// region, whatever was nearby -- and the result was a pitch that told a real
// business an athlete grew up somewhere they have never been. `null` means we do
// not know, it travels as null, and the Writer's fact guard refuses to let the
// copy mention anything that arrived as null.
//
// resolveAthlete() therefore returns a record where a field is a value or null,
// plus `missing` naming the nulls, so a caller can say "no market for this
// athlete" instead of inventing one.

const { canonicalRegion } = require('./regionKey');

// "Auburn, AL 36832, USA" -> { city: 'Auburn', state: 'AL' }
// "Fayetteville, AR"      -> { city: 'Fayetteville', state: 'AR' }
// Returns nulls rather than partial guesses.
function cityStateFrom(text) {
  const s = String(text || '').trim();
  if (!s) return { city: null, state: null };
  const parts = s.replace(/,?\s*(USA|United States)\s*$/i, '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return { city: null, state: null };
  const last = parts[parts.length - 1];
  // "AL 36832" or "AL"
  const m = last.match(/^([A-Za-z]{2})\b(?:\s+\d{5}(?:-\d{4})?)?$/);
  if (m && parts.length >= 2) {
    return { city: parts[parts.length - 2] || null, state: m[1].toUpperCase() };
  }
  // No state token: a bare city is still a city, but say so honestly.
  return { city: parts.length === 1 ? parts[0] : parts[parts.length - 1], state: null };
}

const _int = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
const _str = (v) => { const s = (v === null || v === undefined) ? '' : String(v).trim(); return s || null; };
const _handle = (v) => {
  const s = _str(v);
  if (!s) return null;
  // A follower COUNT is not a handle. data.instagram holds the count in this
  // schema, so a bare number here is not an @name and must not become one.
  if (/^\d[\d,]*$/.test(s)) return null;
  return s.replace(/^@+/, '').replace(/^https?:\/\/(www\.)?(instagram|tiktok)\.com\//i, '').replace(/\/+$/, '') || null;
};

// "in portal - seeking more playing time" and the other In Portal choices on
// the athlete's Portal Status. "not in portal - ..." and a blank are not.
function inPortalOf(d) { return /^\s*in\s+(the\s+)?(transfer\s+)?portal\b/i.test(String((d && d.transferReason) || '')); }
// The market came from a town on the record, not from where the school is.
const TOWN_SOURCES = new Set(['portal-hometown', 'lives-in', 'high-school-hometown']);
function marketIsTown(rec) { return !!(rec && TOWN_SOURCES.has(rec.marketSource)); }

// row: an athletes row. opts.schoolLocation: an injected lookup
// (ai.lookupSchoolLocation) so this module never imports ai.js.
function resolveAthlete(row, opts = {}) {
  const d = (row && (row.data || row)) || {};
  const name = _str(row && row.name) || _str(d.name);
  // ── COLLEGE OR PRO ─────────────────────────────────────────────────────────
  // A pro has no school. Their local market is the city they play in and their
  // "program" is a team, so the two fields that replace the school are read
  // here and the market below is anchored on the city instead. Everything
  // downstream reads `market`/`marketKey`/`hasLocalMarket` and never asks how
  // the market was found, so the pro branch is confined to this function.
  const athleteType = (_str(row && row.athlete_type) === 'pro' || _str(d.athleteType) === 'pro') ? 'pro' : 'college';
  const isPro = athleteType === 'pro';
  const school = isPro ? null : (_str(row && row.school) || _str(d.school));
  const city = isPro ? (_str(row && row.city) || _str(d.city)) : null;
  const team = isPro ? (_str(row && row.team) || _str(d.team)) : null;
  const hometown = _str(row && row.hometown) || _str(d.hometown);

  // THE MARKET. The school's city is the local lane's anchor, and it is resolved
  // ONLY from a real lookup. An unresolved school yields null, which is a market
  // this athlete does not have rather than one to substitute.
  let schoolCity = null, schoolState = null, marketSource = null, schoolMatched = null;
  // A pro's city is typed by the agent as "Denver, CO" and is the market as
  // given. A bare "Denver" is still a town the local lane can work in; the
  // missing state is reported below as `stateNote`, never guessed.
  if (isPro && city) {
    const cs = cityStateFrom(city);
    if (cs.city) { schoolCity = cs.city; schoolState = cs.state; marketSource = 'pro-city'; }
  }
  let _keptAmbiguous = false;
  if (school && typeof opts.schoolLocation === 'function') {
    let loc = null;
    try { loc = opts.schoolLocation(school); } catch (_) { loc = null; }
    // A name that is more than one school, narrowed by the state on the
    // athlete's own record ("Miami" + OH): resolved as that one school.
    if (!loc && _str(d.state) && !/\(/.test(school)) {
      try {
        const amb = require('./schoolResolver').ambiguity(school, { state: d.state });
        if (amb && amb.narrowed) loc = { city: amb.narrowed.city, state: amb.narrowed.state };
      } catch (_) { /* the name alone */ }
    }
    // AN AMBIGUOUS NAME THAT IS ALREADY WORKING KEEPS ITS MARKET: the one it
    // resolved to before the stop has produced cards for this athlete
    // (services/schoolKeep). Home asks passively instead of stopping them.
    if (!loc) {
      const _id = (row && row.id) || d.id;
      try {
        const k = _id ? require('./schoolKeep').keepFor(_id) : null;
        if (k) { loc = { city: k.city, state: k.state, method: 'kept-producing' }; _keptAmbiguous = true; }
      } catch (_) { /* nothing kept */ }
    }
    if (loc && loc.city) {
      schoolCity = _str(loc.city); schoolState = _str(loc.state);
      // The resolver reports HOW it matched, which is worth keeping: a fuzzy
      // match on a misspelling is right far more often than not, but it is the
      // one an agent should be able to eyeball.
      marketSource = _str(loc.method) || 'school-lookup';
      schoolMatched = _str(loc.matched) || null;
    }
  }
  // A school string that already carries its own city ("Auburn, AL") is a fact
  // we hold, not a guess.
  if (!schoolCity && school && /,/.test(school)) {
    const cs = cityStateFrom(school);
    if (cs.city) { schoolCity = cs.city; schoolState = cs.state; marketSource = 'school-string'; }
  }

  // ── WHERE THEY LIVE NOW (livesIn) ──────────────────────────────────────────
  // A college athlete who has graduated or left school, kept on the roster
  // because they still post: "Readfield, ME". Typed by the agent (or set for
  // them), never guessed. It anchors the local lane on that town instead of a
  // campus they have left; the school stays on the record as where they played.
  const livesIn = isPro ? null : _str(d.livesIn);
  if (livesIn) {
    const cs = cityStateFrom(livesIn);
    if (cs.city) { schoolCity = cs.city; schoolState = cs.state; marketSource = 'lives-in'; schoolMatched = null; }
  }

  // ── A HIGH SCHOOL ATHLETE'S MARKET IS THEIR HOMETOWN ──────────────────────
  // "Cleveland High School" is a dozen schools and none of them is on the
  // college map, so three high school athletes got "no town to work in" (Nov
  // 30 2026). The agent typed the town they live and play in as the hometown
  // ("Rio Rancho, NM"); that is the market, whatever the school name resolves
  // to. Only when the hometown carries a city AND a state, and nobody has set
  // where they live now.
  if (!isPro && !livesIn && hometown && /\bhigh\s*school\b|\bh\.?s\.?$/i.test(school || '')) {
    const cs = cityStateFrom(hometown);
    if (cs.city && cs.state) { schoolCity = cs.city; schoolState = cs.state; marketSource = 'high-school-hometown'; schoolMatched = null; }
  }

  // ── IN THE TRANSFER PORTAL: THE HOMETOWN (Dec 23 2026) ────────────────────
  // An athlete in the portal has left the school on his record, so the town
  // around it is no place to find him a local deal. His hometown is, once the
  // agent has set Portal Status to "In Portal" and typed the hometown with its
  // state. Read here, the one record every search, pool and pitch reads.
  const inPortal = !isPro && inPortalOf(d);
  if (inPortal && !livesIn && hometown) {
    const cs = cityStateFrom(hometown);
    if (cs.city && cs.state) { schoolCity = cs.city; schoolState = cs.state; marketSource = 'portal-hometown'; schoolMatched = null; }
  }

  const rec = {
    id: (row && row.id) || null,
    inPortal,
    name,
    sport: _str(d.sport),
    position: _str(d.position),
    // A pro has no class year. One left over from a college record must not
    // reach the writer, which would call a 31-year-old a "junior".
    year: isPro ? null : _str(d.year),
    athleteType,
    school,
    city, team,
    schoolCity, schoolState, marketSource, schoolMatched,
    hometown,
    livesIn: livesIn || null,
    hometownCity: hometown ? cityStateFrom(hometown).city : null,
    hometownState: hometown ? cityStateFrom(hometown).state : null,
    instagramHandle: _handle(d.instagramHandle || d.instagram_handle || (row && row.instagram_handle)),
    tiktokHandle: _handle(d.tiktokHandle || d.tiktok_handle || (row && row.tiktok_handle)),
    // Counts, not handles. Null when we hold none -- never 0, because 0 reads as
    // "an athlete with no audience" and null reads as "we have not measured".
    instagram: _int(d.instagram) || _int(row && row.instagram_followers),
    tiktok: _int(d.tiktok) || _int(row && row.tiktok_followers),
    // WHEN THOSE COUNTS WERE MEASURED, AND BY WHOM. This record is what the
    // Writer and the queue job see, and it is built from a fixed field list --
    // so a field missing here is a field that does not exist as far as they are
    // concerned. Without these two the Writer reads every athlete as having an
    // undated follower count forever, including athletes who had just entered
    // their own numbers minutes earlier, and quietly stops citing reach for
    // everyone. See services/reachProvenance.
    // The school's level as the agent confirmed it (D1, D2, D3, NAIA, JUCO);
    // services/athleteTier treats an unconfirmed school as low tier.
    division: _str(d.division),
    // The connected Instagram's engagement rate, a percent (instagramConnect).
    engagement: Number.isFinite(Number(d.engagement)) && d.engagement !== null && d.engagement !== '' ? Number(d.engagement) : null,
    reachSource: _str(d.reachSource),
    reachAsOf: _str(d.reachAsOf),
    stats: _str(d.stats),
    tags: Array.isArray(d.tags) ? d.tags.filter((x) => typeof x === 'string' && x.trim()) : [],
    productWants: _str(d.productWants),
    notes: _str(d.notes),
    // THE AGENT'S PROFILE FOR PITCHES (services/athleteProfile): the content
    // niche, causes and what makes them marketable feed the writer's one line,
    // "why this brand fits". Not counted as missing: none of it is required.
    contentNiche: Array.isArray(d.contentNiche) ? d.contentNiche.filter((x) => typeof x === 'string' && x.trim()).slice(0, 3) : [],
    causes: _str(d.causes),
    marketable: Array.isArray(d.marketable) ? d.marketable.filter((x) => typeof x === 'string' && x.trim()).slice(0, 3) : [],
  };
  rec.reach = (rec.instagram || 0) + (rec.tiktok || 0) || null;
  // The fields that do not apply to this athlete's type are absent by
  // construction, not missing: a pro has no school, a college athlete no team.
  const notApplicable = isPro ? new Set(['school', 'year', 'schoolMatched']) : new Set(['city', 'team']);
  rec.missing = Object.keys(rec).filter((k) =>
    k !== 'missing' && k !== 'tags' && k !== 'marketSource' && !notApplicable.has(k)
      && k !== 'contentNiche' && k !== 'causes' && k !== 'marketable' && k !== 'livesIn'
      && (rec[k] === null || rec[k] === undefined));
  // Does the local lane have a market to work in at all?
  rec.hasLocalMarket = !!rec.schoolCity;
  // SURFACED, NOT SWALLOWED. A school we could not match is a data problem the
  // agent can fix in ten seconds, but only if something tells them. The local
  // lane producing nothing looks identical to a quiet night otherwise.
  rec.schoolUnmatched = !!(rec.school && !rec.schoolCity);
  // A name that is more than one real school is not "unmatched": the agent
  // picks which (Home, services/localLaneCheck).
  let _amb = null;
  if (!isPro && rec.schoolUnmatched) {
    try { _amb = require('./schoolResolver').ambiguity(rec.school, { state: d && d.state }); } catch (_) { _amb = null; }
  }
  rec.schoolAmbiguous = !!(_amb && _amb.candidates);
  // Kept running on the market it already works in; Home asks, passively.
  rec.schoolAskPassive = _keptAmbiguous;
  rec.localLaneNote = isPro
    ? (!rec.city ? 'No city on file for this pro, so the local lane has no town to work in.' : null)
    : rec.schoolAmbiguous
      ? `"${rec.school}" could be ${_amb.candidates.length} schools (${_amb.candidates.map((c) => c.name).join(', ')}). Pick which on Home; no cards until then.`
      : rec.schoolUnmatched
      ? `We could not match "${rec.school}" to a school we know, so the local lane has no town to work in. Correct the school on this athlete and it will start.`
      : (!rec.school && !rec.schoolCity ? 'No school on file, so the local lane has no town to work in.' : null);
  rec.market = rec.schoolCity ? (rec.schoolCity + (rec.schoolState ? ', ' + rec.schoolState : '')) : null;
  rec.marketKey = rec.market ? canonicalRegion(rec.market) : null;
  // ── THE STATE, OR A NOTE SAYING THERE IS NONE ─────────────────────────────
  // The compliance gate keys state category rules on this. It used to be
  // derived from the school alone, and an athlete whose school did not resolve
  // to a state got NO state rules, silently. Now the athlete carries either a
  // state code or an explicit note that they have none -- and the gate turns
  // that note into a block rather than a quiet pass (see compliance.evaluate).
  rec.stateCode = rec.schoolState || null;
  rec.stateNote = rec.stateCode ? null
    : isPro
      ? (rec.city
        ? `"${rec.city}" has no state. Enter the city as "City, ST" so state rules can run.`
        : 'No city on file, so no state rules can run.')
      : (rec.school
        ? `"${rec.school}" did not resolve to a state, so no state rules can run. Enter the school as "School, ST" or correct its name.`
        : 'No school on file, so no state rules can run.');
  return rec;
}

module.exports = { resolveAthlete, cityStateFrom, inPortalOf, marketIsTown };
