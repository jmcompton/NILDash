'use strict';
// ── ASK HUNTER FIRST (Dec 14 2026) ──────────────────────────────────────────
//
// A night of 2,156 businesses tried for two agents placed 35 pitches. For each
// local business the queue ran the contact ladder first (web searches and AI
// calls looking for a name), and only then asked Hunter for an address: 222
// ladders found nobody, and 263 found a person whose address could not be
// confirmed. That ladder was 85% of three days of AI spend.
//
// Hunter is a flat monthly plan, and one Domain Search can return the named
// people in charge at a business with the addresses Hunter already holds. So
// the order flips: ask Hunter for its people first, and run the ladder only
// when Hunter has no one who can say yes.
//
// classify() answers, for one business:
//   hit       a named owner, manager or marketing person with an address at
//             the business's own domain and Hunter confidence >= MIN_CONF.
//             `out` is shaped like ai.getBrandContacts' result, so the rest
//             of the queue (ladder, address checks, finder, writer) runs on it
//             unchanged. No AI call, no web search.
//   pattern   Hunter knows how the domain spells addresses but holds nobody
//             useful: the ladder runs to find a name, and the finder builds
//             the address from the pattern.
//   empty     Hunter has nothing at all for the domain.
//   no-domain no website of the business's own to ask about.
//
// Pure apart from deps.peopleSearch (and deps.titleOk), so the replay and the
// tests run the code the night runs.

const MIN_CONF = parseInt(process.env.HUNTER_FIRST_MIN_CONF, 10) || 80;

function rootDomainOf(url) {
  const s = String(url || '').trim().toLowerCase();
  if (!s) return null;
  try {
    const u = new URL(/^https?:\/\//.test(s) ? s : 'https://' + s);
    return u.hostname.replace(/^www\./, '') || null;
  } catch (_) { return null; }
}

// Facebook, Instagram, Linktree, a page builder's subdomain: not the
// business's own domain, so nobody there works for the business.
const PLATFORM = /(^|\.)(facebook|instagram|linktr|linktree|yelp|google|square\.site|squareup|wixsite|godaddysites|business\.site|toasttab|clover|doordash|ubereats|grubhub|tripadvisor|weebly|wordpress|blogspot|shopify|myshopify|carrd|sites\.google)\./;
function isPlatform(domain) { return !domain || PLATFORM.test('.' + domain + '.'); }

function fullName(e) {
  const f = String(e.firstName || '').trim(), l = String(e.lastName || '').trim();
  return f && l ? `${f} ${l}` : null;
}

// Who can say yes at a local business, best first. Anything else is not a hit.
const RANK = [
  [/\b(owner|co-?owner|proprietor|founder|co-?founder)\b/i, 1],
  [/\b(president|ceo|chief executive|principal|managing (partner|director|member))\b/i, 2],
  [/\b(marketing|brand|partnership|sponsor|community|events?|promotions?|social media|communications?|public relations|pr)\b/i, 3],
  [/\b(general manager|gm|store manager|operations? manager|director of operations|coo|chief operating)\b/i, 4],
  [/\b(partner|director|vice president|vp|manager)\b/i, 5],
];
function rankOf(title) {
  const t = String(title || '');
  for (const [re, r] of RANK) if (re.test(t)) return r;
  return null;
}

async function classify({ brand, website }, deps) {
  const domain = rootDomainOf(website);
  if (!domain || isPlatform(domain)) return { result: 'no-domain', domain: domain || null };
  let h = null;
  try { h = await deps.peopleSearch(domain); } catch (e) { return { result: 'error', domain, why: e.message }; }
  if (h && h.fault) return { result: 'error', domain, why: h.fault.reason || h.fault.outcome };
  const emails = (h && Array.isArray(h.emails)) ? h.emails : [];
  const people = emails
    .filter((e) => e && e.email && e.type !== 'generic' && fullName(e))
    .filter((e) => String(e.email).toLowerCase().endsWith('@' + domain))
    .map((e) => ({ ...e, name: fullName(e), rank: rankOf(e.position) }))
    .filter((e) => e.rank != null && (e.confidence || 0) >= MIN_CONF)
    .filter((e) => (deps.titleOk ? deps.titleOk(e.position) : true))
    .sort((a, b) => a.rank - b.rank || (b.confidence || 0) - (a.confidence || 0));
  const pattern = (h && h.pattern) || null;
  if (!people.length) return { result: pattern ? 'pattern' : 'empty', domain, pattern, seen: emails.length };
  const contacts = people.map((p) => ({
    name: p.name, title: p.position || null, email: String(p.email).toLowerCase(),
    emailSource: 'hunter', emailSourceUrl: p.sourceUrl || null, emailScore: p.confidence || null,
    source: 'hunter', sourceUrl: p.sourceUrl || null,
  }));
  const out = {
    contacts, genericInbox: null, businessPhone: null, approach: null, mapsUrl: null,
    website: website || ('https://' + domain), cached: !!(h && h.cached), via: 'hunter-first',
    hunterPattern: pattern ? { domain, pattern, from: 'hunter' } : undefined,
  };
  return { result: 'hit', domain, pattern, person: contacts[0], out };
}

// The live dependency: Hunter's people search, cached per domain.
function liveDeps() {
  const H = require('./hunterLookup');
  return {
    peopleSearch: (domain) => H.findDomainEmails(domain, { people: true, withPattern: true }),
  };
}

const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.HUNTER_FIRST_ON || 'true').trim());

module.exports = { classify, liveDeps, rootDomainOf, isPlatform, rankOf, MIN_CONF, ON };
