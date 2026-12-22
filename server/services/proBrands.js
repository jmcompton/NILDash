'use strict';
const _gw = (g) => (/^(m|male)$/i.test(String(g || '')) ? "Plays a MEN'S sport: a business or brand built for women (tanning, nails, lashes, women's fashion) does not fit." : /^(f|female)$/i.test(String(g || '')) ? "Plays a WOMEN'S sport: a business or brand built for men does not fit." : null);
// ── NATIONAL BRANDS FOR A PROFESSIONAL ATHLETE ──────────────────────────────
//
// Zane Hampton, Nov 30 2026, on his two NFL players: "we want more on the
// national side". A receiver who is a licensed real estate agent belongs in
// front of Zillow, Realtor.com and Apartments.com; a linebacker already
// partnered with Wrangler belongs in front of boot and western brands. The
// brand index could not do this: it is ambassador and affiliate programs
// built for college athletes.
//
// Two sources, in this order:
//   1. targetBrands on the athlete record: brands the agent named. Always first.
//   2. suggest(): one model call that reads the record (what the athlete is
//      known for, their partners, what they post about) and names national
//      brands a sharp agent would call for THIS athlete, each with the reason.
//
// A target is only a name and a reason. It becomes a card the same way any
// national card does (jobs/outreachQueue under the deal mix): a named
// partnerships, sponsorship or marketing contact at a verified address on the
// brand's own domain, or nothing. No ambassador form, no general inbox.
//
// suggest() fails closed to []: the agent's own list still runs.

const MAX_TARGETS = 12;
// How many new brands a fill should start with, how many times the picker is
// asked to get there, and how many names it can be told to stay away from.
const WANT = 10;
const ASK_ROUNDS = 3;
const AVOID_MAX = 400;
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const SYSTEM = `You are a senior sports marketing agent choosing which NATIONAL brands to approach for one professional athlete or content creator you represent. You pick brands the way a person would: because of who this athlete is.

Use ONLY what is given about the athlete: what they are known for, their work and interests outside the sport, the brands they already partner with, what they post about, their team and market. Each brand you name must connect to one of those facts.

RULES:
- National consumer brands that sponsor athletes or creators and have a marketing or partnerships team. Not local businesses, not agencies, not leagues or teams, not media.
- Never a brand the athlete already partners with.
- Never alcohol, tobacco, vaping, cannabis, gambling, sports betting, firearms or adult brands.
- Never a product made for one ethnicity, skin type or heritage. You never know or guess who the athlete is in that way.
- Prefer the brand a fan would find believable for THIS athlete over the biggest brand in a category. A challenger brand that actually signs athletes beats a household giant that signs only superstars.
- Spread across the athlete's real angles. No more than three brands from one category.

Return ONLY JSON: [{"brand": "Name", "website": "domain.com or null", "category": "two words", "why": "one plain sentence tying the brand to a fact about the athlete"}]. Fifteen to twenty brands.`;

function athleteLines(a) {
  const L = [];
  L.push('Name: ' + (a.name || 'the athlete'));
  if (_gw(a.gender)) L.push(_gw(a.gender));
  if (a.creator) {
    // A content creator: what they make, where, and how many people see it.
    L.push('CONTENT CREATOR, not an athlete. Makes: ' + (a.position || 'sports content') + (a.team ? '. Show or channel: ' + a.team : ''));
    const n = (x) => Number(x) > 0 ? Number(x).toLocaleString('en-US') : null;
    const reach = [n(a.instagram) && (n(a.instagram) + ' Instagram followers'), n(a.tiktok) && (n(a.tiktok) + ' TikTok followers')].filter(Boolean);
    if (reach.length) L.push('Audience: ' + reach.join(', '));
    L.push('Choose brands that sponsor creators in this niche: the brands a viewer of this content would expect to see in it.');
    // JohnMark, Dec 3 2026: a creator's brands are "social media brands that are nationally recognized".
    if (!a._small) L.push('Every brand must be nationally recognized: a name this audience already knows from creator and influencer sponsorships on social media. No small, regional or unknown companies.');
  } else
  L.push('Professional ' + [a.position, a.sport].filter(Boolean).join(', ') + (a.team ? ' for the ' + a.team : ''));
  if (a.city) L.push('Market: ' + a.city);
  if (a.hometown) L.push('From: ' + a.hometown);
  if (a.stats) L.push('On the field: ' + String(a.stats).slice(0, 300));
  if (a.notes) L.push('Known for: ' + String(a.notes).slice(0, 400));
  const partners = (Array.isArray(a.partnerships) ? a.partnerships : []).map((p) => p && p.brand).filter(Boolean);
  if (partners.length) L.push('Current partners (never suggest these): ' + partners.join(', '));
  if (Array.isArray(a.contentNiche) && a.contentNiche.length) L.push('Posts about: ' + a.contentNiche.join(', '));
  if (a.productWants) L.push('Wants to work with: ' + String(a.productWants).slice(0, 200));
  if (a._lessons) L.push(String(a._lessons).slice(0, 4000).replace('Score a business like the approved ones 4 or 5. Score a business like the skipped ones 2 or lower.', 'Suggest brands like the approved ones. Never suggest one like the skipped ones.'));
  { const asked = listOf(a.athleteBrands).map((x) => String(x.brand).trim()); if (asked.length) L.push('Has asked to work with (already on the list, suggest others like them): ' + asked.join(', ')); }
  // THE SMALLER SOCIAL BRANDS (Dec 7 2026). JohnMark: when the big names cannot
  // be reached, "go find small social media brands that align with the person."
  // Asked for once the well-known brands are spent (jobs/outreachQueue).
  if (a._small) L.push('THE WELL-KNOWN BRANDS HAVE BEEN TRIED. Now choose SMALLER social-media brands instead: direct-to-consumer or founder-led companies that sell online, are active on Instagram or TikTok, and sign creators and athletes as partners or ambassadors. Each must still fit this person. A fan should be able to find the brand on social media. Not local shops, not agencies, not household giants.');
  return L.join('\n');
}

// "brew" alone is coffee (7 Brew, Dutch Bros): only the alcohol words are blocked.
const BLOCKED = /\b(beer|breweries|brewery|brewing|brewpub|vodka|whiskey|bourbon|tequila|wine|spirits|casino|sportsbook|betting|draftkings|fanduel|betmgm|caesars|vape|vapes|vaping|juul|zyn|tobacco|cigar|cannabis|thc|cbd|hemp|kratom|delta[- ]?8|mfused|dispensary|firearm|ammo|onlyfans)\b/i;

function listOf(v) {
  const raw = Array.isArray(v) ? v : String(v || '').split(/[,\n;]/);
  return raw.map((x) => (typeof x === 'string' ? { brand: x } : x)).filter((x) => x && String(x.brand || '').trim());
}
// The brands the athlete asked for come first (Zane Hampton, Dec 1 2026: "if
// an athlete gives him a list of brands, can he share it so the system targets
// those"), then the ones the agent named.
function fromAgent(a) {
  const mk = (x, why, source) => ({
    brand: String((x && x.brand) || '').trim().slice(0, 80), website: (x && x.website) ? String(x.website).trim().slice(0, 120) : null,
    category: (x && x.category) ? String(x.category).slice(0, 40) : null,
    why: (x && x.why) ? String(x.why).slice(0, 200) : why, source,
  });
  return listOf(a && a.athleteBrands).map((x) => mk(x, 'the athlete asked to work with this brand', 'athlete'))
    .concat(listOf(a && a.targetBrands).map((x) => mk(x, 'named by the agent for this athlete', 'agent')))
    .filter((x) => x.brand);
}

// avoid: brands already tried for this athlete (Dec 2 2026: Cameron Schmidt was
// handed the same seven every night, none reachable, and the night stopped).
// THE ANSWER, EVEN WHEN IT WAS CUT OFF (Dec 3 2026). Ten brands with a reason
// each ran right at the old 1,400-token limit. An answer cut one word short
// had no closing bracket, was read as nothing, and the creator's night ended
// with no brands at all (Cayden Kubler, two days running). Now the limit is
// higher, and a cut-off answer still gives every brand that was finished.
const MAX_TOKENS = 3000;
function parseList(raw) {
  const s = String(raw || '').replace(/```json/gi, '').replace(/```/g, '');
  const i = s.indexOf('[');
  if (i < 0) return [];
  const j = s.lastIndexOf(']');
  if (j > i) { try { const a = JSON.parse(s.slice(i, j + 1)); if (Array.isArray(a)) return a; } catch (e) { /* fall through to the salvage */ } }
  const out = [];
  for (const m of s.slice(i).match(/\{[^{}]*\}/g) || []) { try { out.push(JSON.parse(m)); } catch (e) { /* an unfinished one */ } }
  return out;
}

// KNOWN REACHABLE (services/brandReach): brands where a marketing or
// partnerships person's address has been confirmed. Offered to the picker as
// a place to look first, never as a reason to choose a brand that does not fit.
function reachLine(reachable, avoid) {
  const no = new Set((avoid || []).map(norm));
  const list = [...new Set((reachable || []).map((x) => String(x || '').trim()).filter(Boolean))].filter((x) => !no.has(norm(x))).slice(0, 60);
  if (!list.length) return '';
  return '\n\nKNOWN REACHABLE: a partnerships or marketing contact is already confirmed at each of these. When one truly fits this athlete, choose it before a brand that is not on this list. Never choose one that does not fit:\n' + list.join(', ');
}

async function suggest(a, { oneShot, avoid = [], reachable = [] } = {}) {
  if (typeof oneShot !== 'function') return [];
  try {
    const av = [...new Set((avoid || []).map((x) => String(x || '').trim()).filter(Boolean))].slice(0, AVOID_MAX);
    const raw = await oneShot('THE ATHLETE\n' + athleteLines(a || {})
      + (av.length ? '\n\nALREADY TRIED FOR THIS ATHLETE: never name any of these, or another name for the same company:\n' + av.join(', ') : '')
      + reachLine(reachable, av), SYSTEM, MAX_TOKENS);
    const arr = parseList(raw);
    if (!arr.length) console.warn('[pro-brands] no brands read from the answer (' + String(raw || '').length + ' chars)');
    return arr.map((x) => ({
      brand: String((x && x.brand) || '').trim().slice(0, 80),
      website: x && x.website && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(String(x.website).trim()) ? String(x.website).trim().toLowerCase() : null,
      category: x && x.category ? String(x.category).slice(0, 40) : null,
      why: String((x && x.why) || '').trim().slice(0, 200), source: 'judgment',
    })).filter((x) => x.brand && x.why);
  } catch (e) { console.warn('[pro-brands] ' + e.message); return []; }
}

// -> slate candidates for the national lane, the agent's own first.
// skip: brand names already held, tried or pitched (any spelling).
// tried: brands researched for this athlete lately and not placed. They keep
// the model's suggestions moving; a brand the agent named is still tried.
async function targetsFor(a, { oneShot, skip = [], tried = [], small = false, reachable = [] } = {}) {
  if (small) a = { ...(a || {}), _small: true };
  const partners = new Set((Array.isArray(a && a.partnerships) ? a.partnerships : []).map((p) => norm(p && p.brand)).filter(Boolean));
  const seen = new Set((skip || []).map(norm));
  const triedK = new Set((tried || []).map(norm));
  const out = [];
  const take = (list) => {
    for (const t of list) {
      const k = norm(t.brand);
      if (!k || seen.has(k) || partners.has(k)) continue;
      if (BLOCKED.test(t.brand) || BLOCKED.test(t.category || '')) continue;
      seen.add(k);
      out.push({
        brand_key: k, brand_name: t.brand, lane: 'national', pool: 'pro-targets', brandSize: 'national',
        website: t.website || null, category: t.category || null, why: t.why, agentTarget: true, targetSource: t.source,
      });
      if (out.length >= MAX_TARGETS) return;
    }
  };
  take(fromAgent(a));
  if (out.length < MAX_TARGETS) {
    for (const k of triedK) seen.add(k);
    // ASK UNTIL THERE ARE ENOUGH (Dec 7 2026). One ask used to be all: of the
    // ten brands it named, most had been tried already or belonged to another
    // of the agent's athletes, so a creator's night began with one brand
    // (Cameron Schmidt: "1 national brands to try (AG1)") and ended with one
    // pitch. Now the names it wasted are added to the list and it is asked
    // again, up to ASK_ROUNDS times, until WANT new brands are in hand.
    const avoid = [...(skip || []), ...(tried || [])];
    for (let round = 0; round < ASK_ROUNDS && out.length < WANT; round++) {
      const got = await suggest(a, { oneShot, avoid, reachable });
      if (!got.length) break;
      take(got);
      for (const g of got) avoid.push(g.brand);
    }
    // BRANDS WE CAN ALREADY REACH (Dec 9 2026). After weeks of nights the
    // "already tried" list shut the picker out (Cameron Schmidt and Cayden
    // Kubler: "no national brand named or chosen", two nights running). The
    // open seats are offered the brands where a partnerships or marketing
    // contact is already confirmed: the cheapest pitches there are. The fit
    // judge still decides whether each one suits this athlete.
    if (out.length < WANT && typeof oneShot === 'function') {
      take((reachable || []).map((b) => ({ brand: String(b || '').trim(), website: null, category: null,
        why: 'a partnerships or marketing contact is already confirmed at this brand', source: 'reachable' })).filter((x) => x.brand));
    }
  }
  return out;
}

module.exports = { reachLine, WANT, ASK_ROUNDS, AVOID_MAX, targetsFor, suggest, parseList, MAX_TOKENS, fromAgent, listOf, BLOCKED, athleteLines, SYSTEM, MAX_TARGETS };
