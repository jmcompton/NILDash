'use strict';
// ── THE ATHLETE'S OWN LIST: LOCAL ONES GO TO THE LOCAL OWNER (Dec 16 2026) ──
//
// Zane sent Kalvin Dinkins's list: Crest, TheraBreath, PlayStation, Subway,
// CapCut, State Farm, Discord, Hotworx, Uber Eats, DoorDash, Shell, La
// Roche-Posay, Propel, Umi Japanese Steakhouse (Starkville), Cash App,
// Jamaican Mango & Lime, As I Am. JohnMark: "the social needs to be matched
// with what they want ... we are doing outreach to brands."
//
// The night already pitched an athlete's listed brands first, as national
// brands: a partnerships or marketing person at the brand's own domain
// (services/proBrands). That is right for CapCut or TheraBreath and wrong for
// Umi Japanese Steakhouse, which is one restaurant in Starkville whose owner
// decides. So a listed brand that is a business in the athlete's own market
// (and not a national chain location, whose domain is head office) becomes a
// LOCAL candidate, pitched to its owner like any local business; the rest
// stay national. The market pool is read first (free); a name the pool does
// not have is looked up once in the athlete's market (Places, cached).

const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').trim();
const MAX_LOOKUPS = 20;

// The athlete's list and the agent's, as names, athlete's first.
function listed(row) {
  const raw = [].concat(row && row.athleteBrands || [], row && row.targetBrands || []);
  const out = [], seen = new Set();
  for (const x of raw) {
    const name = String((x && typeof x === 'object' ? x.brand : x) || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    const k = norm(name);
    if (!k || seen.has(k)) continue;
    seen.add(k); out.push(name);
  }
  return out;
}

// Does the place's name read as the listed name? Both ways, at least 4 letters.
function sameName(a, b) {
  const x = norm(a).replace(/\s+/g, ''), y = norm(b).replace(/\s+/g, '');
  if (!x || !y) return false;
  return x === y || (y.length >= 4 && x.startsWith(y)) || (x.length >= 4 && y.startsWith(x));
}
// Is the address in the athlete's market? The market's city, or its state
// code with the city's name somewhere in the address.
function inMarket(address, region) {
  const a = String(address || '').toLowerCase(), r = String(region || '').toLowerCase();
  if (!a || !r) return false;
  const city = r.split(',')[0].trim();
  return !!city && a.includes(city);
}

// -> [{ brand_name, lane: 'local', pool: 'athlete-list', category, listedAs, why }]
async function localMatches(pool, { row, marketKey, region, lookup, chainOf, max = MAX_LOOKUPS } = {}) {
  const names = listed(row);
  if (!names.length || (!marketKey && !region)) return [];
  const isChain = chainOf || ((n) => require('./nationalChains').isChainLocation(n));
  const find = lookup || (async (n, r) => (await require('./placesLookup').lookupPlaceResult(n, r)));
  const out = [];
  let lookups = 0;
  for (const name of names) {
    if (isChain(name)) continue;
    let hit = null;
    if (marketKey) {
      const k = norm(name);
      const r = (await pool.query(
        `SELECT brand, category FROM market_business_seen WHERE market_key = $1
           AND (LOWER(brand) LIKE $2 || '%' OR $2 LIKE LOWER(brand) || '%') ORDER BY LENGTH(brand) ASC LIMIT 5`,
        [marketKey, k.split(' ')[0].length >= 3 ? String(name).toLowerCase().slice(0, 60) : '~no match~']).catch(() => ({ rows: [] }))).rows;
      const m = r.find((x) => sameName(x.brand, name) && !isChain(x.brand));
      if (m) hit = { brand_name: m.brand, category: m.category || null, how: 'market' };
    }
    if (!hit && region && lookups < max) {
      lookups++;
      const pr = await find(name, region).catch(() => null);
      const p = pr && pr.place;
      if (p && sameName(p.name, name) && inMarket(p.address, region) && !isChain(p.name)
          && (!p.businessStatus || p.businessStatus === 'OPERATIONAL')) {
        hit = { brand_name: p.name, category: p.primaryType || null, how: 'places' };
      }
    }
    if (hit) out.push({ brand_name: hit.brand_name, brand_key: null, lane: 'local', pool: 'athlete-list', category: hit.category,
      businessCategory: hit.category, listedAs: name, athleteListed: true, found: hit.how,
      why: 'the athlete named this business as one they want to work with' });
  }
  return out;
}

module.exports = { listed, localMatches, sameName, inMarket };
