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

// Who can say yes at a local business, best first. Anything else is not a hit:
// the first replay (Dec 14) showed why a bare "director", "manager" or "vice
// president" is not enough (a Director of Claims at Express Tire, a Kitchen
// Manager at Buffalo Wild Wings, a "Vice President Team Coach").
const NOT_THEM = /\b(kitchen|claims?|finance|financial|accounting|accounts|payroll|human resources|hr|recruit\w*|talent acquisition|it|information|technology|engineer\w*|software|developer|legal|counsel|compliance|safety|warehouse|logistics|driver|technician|mechanic|nurse|clinical|medical|teacher|coach|instructor|trainer|chef|cook|server|bartender|cashier|assistant|associate|clerk|intern|student|volunteer|receptionist|admin\w*|billing|collections?|procurement|purchasing|quality|maintenance|facilities|security|support|customer service)\b/i;
const RANK = [
  [/\b(owner|co-?owner|proprietor|founder|co-?founder)\b/i, 1],
  [/(^|[^-\w])(president|ceo|chief executive|principal|managing (partner|director|member))\b/i, 2],
  [/\b(marketing|brand|partnerships?|sponsorships?|community|events?|promotions?|social media|communications?|public relations)\b/i, 3],
  [/\b(general manager|store manager|location manager|restaurant manager|studio manager|gym manager|club manager)\b/i, 4],
];
function rankOf(title) {
  const t = String(title || '');
  if (!t || NOT_THEM.test(t)) return null;
  if (/\bvice[\s-]+president\b/i.test(t) && !/\b(marketing|brand|partnerships?|sponsorships?|communications?)\b/i.test(t)) return null;
  for (const [re, r] of RANK) if (re.test(t)) return r;
  return null;
}

async function classify({ brand, website }, deps) {
  const domain = rootDomainOf(website);
  if (!domain || isPlatform(domain)) return { result: 'no-domain', domain: domain || null };
  // A chain's or a parent organisation's corporate domain: the people Hunter
  // holds there run the parent (Choctaw Nation, Buffalo Wild Wings), not this
  // location. The ladder decides those, as before.
  const corp = deps.corporate ? deps.corporate(domain, brand) : null;
  if (corp) return { result: 'corporate', domain, why: corp };
  // ── THE BUSINESS'S OWN WEBSITE FIRST (Dec 16 2026) ──────────────────────
  // Reading the site is plain HTTP, free, and cached by domain. When the site
  // names an owner, manager or marketing person AND publishes an address at
  // its own domain that is that person's (nameMatch), that is the contact,
  // and the Hunter search (a credit) is not spent. Anything less, and Hunter
  // is asked exactly as before.
  let _se = null;
  if (deps.siteRead && SITE_FIRST()) {
    const hit = await siteHit({ brand, website, domain }, { ...deps, keep: (se) => { _se = se; } }).catch(() => null);
    if (hit) return hit;
  }
  // ── THE WEBSITE NAMES THE OWNER, HUNTER FINDS THEIR EMAIL (Dec 17 2026) ──
  // JohnMark: get Hunter's hit rate up and spend fewer credits. A Domain
  // Search only knows people Hunter has already seen at a small business's
  // domain (38% of ours had anyone). Hunter's Email Finder takes a name and
  // the domain and builds and verifies the address itself, and costs nothing
  // when it finds nothing. So when the business's own site names its owner,
  // manager or marketing person, that person is looked up by name first.
  if (_se && !_se.corporate && deps.findEmail && SITE_FINDER()) {
    const named = sitePeople(_se, deps).filter((p) => p.first && p.last);
    for (const p of named.slice(0, 2)) {
      let r = null;
      try { r = await deps.findEmail(p.first, p.last, domain); } catch (_) { r = null; }
      if (!r || r.fault || r.budget) break;               // Hunter unavailable or over budget: no more finder calls
      const email = String(r.email || '').toLowerCase();
      if (!email || !email.endsWith('@' + domain)) continue;
      if (r.hunterStatus === 'invalid' || (r.score != null && r.score < FINDER_MIN_SCORE)) continue;
      const contact = {
        name: p.name, title: p.title || null, email,
        emailSource: 'hunter', emailSourceUrl: r.sourceUrl || null, emailScore: r.score,
        source: 'website', sources: ['website', 'hunter'], sourceUrl: p.sourceUrl || _se.personalSourceUrl || null,
      };
      return {
        result: 'hit', domain, pattern: null, person: contact, from: 'website-finder',
        out: { contacts: [contact], genericInbox: _se.roleEmail || null, businessPhone: null, approach: null, mapsUrl: null,
          website: website || ('https://' + domain), cached: !!r.cached, via: 'site-finder', siteEmail: _se },
      };
    }
  }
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
  // ── PUBLISHED ON THE BUSINESS'S OWN SITE (Dec 17 2026) ──────────────────
  // Hunter lists the pages it saw each address on. One on the business's own
  // domain means the business published this person and this address there:
  // the same evidence as reading the site ourselves, so the greeting guard
  // may open with their name ('site' is a greetable source). Without it, a
  // Hunter name alone is not greeted (greetingGuard.weakSourceOnly), and
  // until now every such contact went on to an AI owner-name search.
  const onDomain = (p) => [p.sourceUrl, ...(Array.isArray(p.sourceUrls) ? p.sourceUrls : [])].some((u) => {
    try { const h = new URL(String(u)).hostname.toLowerCase().replace(/^www\./, ''); return h === domain || h.endsWith('.' + domain); } catch (_) { return false; }
  });
  const contacts = people.map((p) => {
    const pub = onDomain(p);
    return {
      name: p.name, title: p.position || null, email: String(p.email).toLowerCase(),
      emailSource: 'hunter', emailSourceUrl: p.sourceUrl || null, emailScore: p.confidence || null,
      source: pub ? 'site' : 'hunter', sources: pub ? ['site', 'hunter'] : ['hunter'], sourceUrl: p.sourceUrl || null,
      ...(pub ? { emailKind: 'published' } : {}),
    };
  });
  const out = {
    contacts, genericInbox: null, businessPhone: null, approach: null, mapsUrl: null,
    website: website || ('https://' + domain), cached: !!(h && h.cached), via: 'hunter-first',
    hunterPattern: pattern ? { domain, pattern, from: 'hunter' } : undefined,
  };
  return { result: 'hit', domain, pattern, person: contacts[0], out };
}

// ── A BRAND THE AGENT ASKED FOR BY NAME: THE LADDER (Dec 21 2026) ──────────
// 23 of 24 Pitch a brand asks in December ended with no pitch. The people
// search asks Hunter for two SENIOR people of any department, and at Discover
// or Dr Pepper those two are a CFO and a general counsel, so "no partnerships
// or marketing contact" was the answer every time. Now, on the brand's domain
// and then its parent's:
//   1. the marketing and communications search: a partnerships, influencer,
//      marketing or brand person (dealMix.contactTitleOk) is the right person;
//   2. the senior people search: the same, or an owner (a small brand's
//      founder signs its partnerships);
//   3. nobody right: someone who can connect us (dealMix.connectorTitleOk),
//      communications and PR first, then community, social, events, sales,
//      business development, then an executive. They get a short note asking
//      them to pass it on (person.connector = true).
// Every person needs a name, a title and an address at that domain.
const CONNECT_ORDER = [
  /\b(communications?|public relations|pr|media relations|press)\b/i,
  /\b(community|social media|social|content|digital|events?|promotions?)\b/i,
  /\b(business development|partnership|sales|growth|commercial|retail|account)\b/i,
  /\b(founder|co-?founder|owner|ceo|chief|president|vice president|vp|general manager|head of|director)\b/i,
];
function connectRank(title) { const t = String(title || ''); for (let i = 0; i < CONNECT_ORDER.length; i++) if (CONNECT_ORDER[i].test(t)) return i; return CONNECT_ORDER.length; }
async function classifyRequested({ brand, website, altDomains }, deps) {
  const DM = deps.dealMix || require('./dealMix');
  const domains = [...new Set([rootDomainOf(website), ...((altDomains || []).map(rootDomainOf))].filter((d) => d && !isPlatform(d)))];
  // No website for the brand (Discover, Dr Pepper): Hunter finds the domain by name.
  if (!domains.length && deps.companyDomain) {
    let d = null;
    try { d = await deps.companyDomain(brand); } catch (_) { d = null; }
    if (d && !isPlatform(d)) domains.push(rootDomainOf('https://' + d));
  }
  if (!domains.length) return { result: 'no-domain', domain: null };
  const toPerson = (e, domain, how) => ({ name: fullName(e), title: e.position || null, email: String(e.email).toLowerCase(),
    emailSource: 'hunter', emailSourceUrl: e.sourceUrl || null, emailScore: e.confidence || null, source: 'hunter', sources: ['hunter'],
    sourceUrl: e.sourceUrl || null, domain, how });
  const connectors = [];
  let pattern = null, seen = 0;
  for (const domain of domains) {
    // Everyone Hunter lists there, last: the pool a connector comes from when
    // neither search above names anyone (Rockin' Protein, Dec 21).
    for (const how of ['marketing', 'people', 'all']) {
      if (how === 'all' && (!deps.allSearch || connectors.length)) continue;
      let h = null;
      try { h = how === 'marketing' ? await deps.marketingSearch(domain) : how === 'people' ? await deps.peopleSearch(domain) : await deps.allSearch(domain); } catch (e) { h = null; }
      if (h && h.fault) continue;
      if (h && h.pattern && !pattern) pattern = { domain, pattern: h.pattern, from: 'hunter' };
      const list = ((h && Array.isArray(h.emails)) ? h.emails : [])
        .filter((e) => e && e.email && e.type !== 'generic' && fullName(e) && e.position && String(e.email).toLowerCase().endsWith('@' + domain))
        .sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
      seen += list.length;
      const right = list.find((e) => DM.contactTitleOk(e.position, { owner: true }).ok);
      if (right) return { result: 'hit', domain, pattern, person: toPerson(right, domain, how), connector: false };
      for (const e of list) if (DM.connectorTitleOk(e.position).ok && !connectors.some((c) => c.email === String(e.email).toLowerCase())) connectors.push(toPerson(e, domain, how));
    }
  }
  if (connectors.length) {
    connectors.sort((a, b) => connectRank(a.title) - connectRank(b.title) || (b.emailScore || 0) - (a.emailScore || 0));
    return { result: 'hit', domain: connectors[0].domain, pattern, person: { ...connectors[0], connector: true }, connector: true, others: connectors.slice(1, 3) };
  }
  return { result: pattern ? 'pattern' : 'empty', domain: domains[0], pattern, seen };
}
function requestedDeps() {
  const H = require('./hunterLookup');
  return {
    marketingSearch: (domain) => H.findDomainEmails(domain, { marketing: true, withPattern: true }),
    peopleSearch: (domain) => H.findDomainEmails(domain, { people: true, withPattern: true }),
    companyDomain: (brand) => H.findCompanyDomain(brand),
    allSearch: (domain) => H.findDomainEmails(domain, { withPattern: true }),
  };
}

// SITE_FIRST_ON=off asks Hunter first again.
const SITE_FIRST = () => !/^(0|false|off|no)$/i.test(String(process.env.SITE_FIRST_ON || 'true').trim());

// The Email Finder's floor: Hunter's own confidence score (0-100).
const FINDER_MIN_SCORE = parseInt(process.env.SITE_FINDER_MIN_SCORE, 10) || 70;
// SITE_FINDER_ON=off: no Email Finder on a name read from the website.
const SITE_FINDER = () => !/^(0|false|off|no)$/i.test(String(process.env.SITE_FINDER_ON || 'true').trim());

// Who the site names that can say yes, best first, with first and last name.
function sitePeople(se, deps) {
  return (Array.isArray(se && se.people) ? se.people : [])
    .map((p) => ({ ...p, rank: rankOf(p && p.title) }))
    .filter((p) => p && p.name && p.rank != null)
    .filter((p) => (deps.titleOk ? deps.titleOk(p.title) : true))
    .sort((a, b) => a.rank - b.rank)
    .map((p) => {
      const parts = String(p.name).replace(/\b(dr|mr|mrs|ms)\.?\s+/ig, '').trim().split(/\s+/).filter((w) => /^[A-Za-z][A-Za-z'.-]*$/.test(w));
      return { ...p, first: parts.length >= 2 ? parts[0] : null, last: parts.length >= 2 ? parts[parts.length - 1].replace(/[.,]$/, '') : null };
    });
}

async function siteHit({ brand, website, domain }, deps) {
  const se = await deps.siteRead(website);
  if (deps.keep) deps.keep(se);
  if (!se || se.corporate) return null;
  const email = String(se.personalEmail || '').trim().toLowerCase();
  if (!email || !email.endsWith('@' + domain)) return null;
  const NM = deps.nameMatch || require('./nameMatch').match;
  const people = sitePeople(se, deps);
  const who = people.find((p) => { try { return NM(email, p.name, { brand, website }).ok; } catch (_) { return false; } });
  if (!who) return null;
  const contact = {
    name: who.name, title: who.title || null, email,
    emailSource: 'website', emailSourceUrl: se.personalSourceUrl || who.sourceUrl || null, emailScore: null,
    source: 'website', sourceUrl: who.sourceUrl || se.personalSourceUrl || null,
  };
  return {
    result: 'hit', domain, pattern: null, person: contact, from: 'website',
    out: { contacts: [contact], genericInbox: se.roleEmail || null, businessPhone: null, approach: null, mapsUrl: null,
      website: website || ('https://' + domain), cached: !!se.cached, via: 'site-first', siteEmail: se },
  };
}

// The live dependency: Hunter's people search, cached per domain.
function liveDeps() {
  const H = require('./hunterLookup');
  const EF = require('./emailFinder');
  const DM = require('./dealMix');
  return {
    peopleSearch: (domain) => H.findDomainEmails(domain, { people: true, withPattern: true }),
    findEmail: (first, last, domain) => H.findEmail(first, last, domain),
    siteRead: (website) => require('./siteEmail').findSiteEmail(website),
    corporate: (domain, brand) => EF.corporateDomain(domain, brand, null),
    titleOk: (title) => DM.contactTitleOk(title, { owner: true }).ok || rankOf(title) === 4,
  };
}

// ON (approved Dec 14 2026 after the replay: 35 pitches for $4.04 became up
// to 70 for $1.63 on the same 600 businesses). HUNTER_FIRST_ON=off turns it off.
const ON = () => !/^(0|false|off|no)$/i.test(String(process.env.HUNTER_FIRST_ON || 'true').trim());
// Skip a business Hunter knows nothing about, instead of running the ladder.
// On (approved Dec 14 2026); HUNTER_FIRST_SKIP_EMPTY=off runs the ladder there.
const SKIP_EMPTY = () => !/^(0|false|off|no)$/i.test(String(process.env.HUNTER_FIRST_SKIP_EMPTY || 'true').trim());

module.exports = { classifyRequested, requestedDeps, connectRank, SKIP_EMPTY, SITE_FIRST, SITE_FINDER, FINDER_MIN_SCORE, sitePeople, siteHit, classify, liveDeps, rootDomainOf, isPlatform, rankOf, MIN_CONF, ON };
