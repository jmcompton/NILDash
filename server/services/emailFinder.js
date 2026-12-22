'use strict';
// ── A VERIFIED ADDRESS FOR THE PERSON THE PITCH OPENS TO ────────────────────
//
// Seven nights of DM and call cards in production, 177 of them, and why none
// was an email (email-finder-report):
//   70  an address at the business, but not the named person's
//   36  no website
//   32  a role address only (info@ ...)
//   31  Hunter's domain search empty
// Hunter: 357 of 2,000 searches and 5 of 4,000 verifications used. Budget was
// never the cause. Pattern guessing never ran.
//
// This runs after the contact ladder, once the business is chosen and the
// person the pitch opens to is known, and does five things:
//
//   1. SAME-DOMAIN PATTERN. A real person's address at the business's domain
//      shows how the domain spells addresses. Read the format off it (from the
//      name it belongs to, or Hunter's own pattern for the domain), build the
//      named person's address the same way, verify it.
//   2. NAME + DOMAIN, NOTHING FOUND. Hunter Email Finder for the person. Empty
//      or not valid: the common formats, cheapest first, each verified, first
//      valid wins.
//   3. ROLE ADDRESS ONLY. Step 2, on that address's domain, before giving up.
//   4. VERIFY WHAT WE SEND. The card's address gets a Hunter verification.
//      Valid passes. Catch-all passes only for an address built from a
//      confirmed pattern with a real name. Invalid never passes; neither does a
//      check that could not run.
//   5. NO WEBSITE. The Google Places record's website, then a web search for
//      the domain, before the business is treated as having none.
//
// What it never does: pick a different business, change the floor, touch the
// writer. It changes WHICH ADDRESS a chosen business is reached at, and so its
// channel. An address it cannot verify is not used.
//
// Pure where it can be. Every network call is injected (deps), so the dry run
// and the tests run the same code the night does.

const EP = require('./emailPattern');
const ET = require('./emailTier');

// ── NEVER, FOR A PITCH ──────────────────────────────────────────────────────
// Department inboxes nobody who can sign a sponsorship reads. Never built,
// never used as a pattern example, never sent to.
const NEVER_LOCAL = /^(customer[._-]?(service|services|care|support|success|relations)|cs|support|help|helpdesk|webmaster|web|legal|general[._-]?counsel|counsel|careers?|jobs?|hiring|recruit(ing|ment)?|hr|human[._-]?resources|no[._-]?reply|do[._-]?not[._-]?reply|donotreply|postmaster|mailer[._-]?daemon|abuse|privacy|compliance|security|billing|invoices?|accounts?([._-]?payable)?|unsubscribe|bounces?|returns?|warranty|claims?)$/i;
const lc = (s) => String(s || '').trim().toLowerCase();
const localOf = (e) => lc(e).split('@')[0] || '';
const domainOf = (e) => lc(e).split('@')[1] || '';
function isNever(email) {
  const l = localOf(email).replace(/\d+$/, '').split('+')[0];
  return NEVER_LOCAL.test(l) || NEVER_LOCAL.test(l.replace(/[._-]/g, '')) || NEVER_LOCAL.test(l.split(/[._-]+/)[0]);
}
// Not a person: a generic desk (Tier 4), a role word, or a department.
function isDesk(email) { return ET.isGeneric(email) || ET.isRoleMailbox(email) || isNever(email); }
const rootOf = (x) => ET.rootDomain(x);
const sameDomain = (email, domain) => !!domain && rootOf(domainOf(email)) === rootOf(domain);
// ── NEVER THE PLATFORM'S ADDRESS ────────────────────────────────────────────
// ce@squareup.com went on a card for "Eyebrows by Corrina": the business books
// through Square, and Square's own domain was taken for hers. An address at a
// platform's domain (Square, Wix, Shopify, Vagaro, Google, Facebook ...; the
// lists in services/websiteValidation) is the platform's, never the
// business's. Never returned, never verified, no Hunter credit spent on it.
const platformOf = (x) => require('./websiteValidation').platformDomainOf(x);
const platformWhy = (x) => `${domainOf(x) || rootOf(x) || lc(x)} is the platform's address, not the business's`;

// The formats tried when nothing on the domain shows its pattern, in the order
// small businesses use them. Each costs one verification unless cached.
const COMMON_FORMATS = ['{first}.{last}', '{first}', '{f}{last}', '{first}{last}'];
// A ceiling per business, so one stubborn domain cannot spend a night's checks.
const MAX_VERIFIES = parseInt(process.env.FINDER_MAX_VERIFIES, 10) || 6;
const PAID_GUESSES_AFTER_FINDER = Number.isFinite(parseInt(process.env.FINDER_PAID_GUESSES, 10)) ? parseInt(process.env.FINDER_PAID_GUESSES, 10) : 2;
// Off by default: the rule as written lets a catch-all pass only for an
// address built from a confirmed pattern. With this on, an address FOUND
// stated for the named person (on their site, or listed by Hunter) also
// passes on a catch-all domain. The dry run counts what it would add.
const CATCHALL_STATED = process.env.FINDER_CATCHALL_STATED === '1';

// ── ONE VERDICT WORD ────────────────────────────────────────────────────────
// From emailVerify.verifyMany's entry: { result, status, notRun }.
const ACCEPT_FOUND_SCORE = parseInt(process.env.ACCEPT_FOUND_SCORE, 10) || 90;
function verdictOf(v) {
  if (!v) return 'not-run';
  if (v.notRun) return 'not-run';
  const st = lc(v.status);
  if (v.result === 'valid') return 'valid';
  if (v.result === 'invalid') return 'invalid';
  if (st === 'accept_all') return 'catch-all';
  if (v.source === 'mx' || v.source === 'deadline') return 'not-run';
  return 'unknown';
}

// ── RULE 4 ──────────────────────────────────────────────────────────────────
//   valid                                            passes
//   catch-all, built from a confirmed pattern,
//     a real name, on a domain confirmed as theirs   passes
//   everything else                                  does not
// `strictDomain`: the domain was accepted on weaker evidence (a Places record
// whose own website the domain gate could not confirm). Only valid passes there.
// `validOnly`: a brand's partnerships or marketing contact (MARKET_MIX_ON,
// services/dealMix). Only a mailbox the verifier calls valid is used: a
// catch-all accepts any guess, so on a brand's domain it proves nothing.
function passes({ verdict, built, patternConfirmed, realName, stated, strictDomain, validOnly, detail }) {
  if (verdict === 'valid') return { ok: true };
  if (validOnly && verdict === 'catch-all') return { ok: false, why: 'catch-all, and a brand contact\'s address must verify as valid' };
  if (verdict === 'catch-all') {
    if (strictDomain) return { ok: false, why: 'catch-all, and the domain is not confirmed as the business\'s own, so only a valid mailbox is used' };
    if (built && patternConfirmed && realName) return { ok: true, catchAll: true };
    if (CATCHALL_STATED && stated && realName) return { ok: true, catchAll: true };
    return { ok: false, why: built ? 'catch-all, and the format was a guess rather than a confirmed pattern' : 'catch-all, and not built from a confirmed pattern', heldStated: !!(stated && realName) };
  }
  if (verdict === 'invalid') return { ok: false, why: 'the verifier says the mailbox does not exist' };
  if (verdict === 'not-run') return { ok: false, why: 'could not be verified (the check did not run' + (detail ? ': ' + String(detail).slice(0, 120) : '') + ')' };
  return { ok: false, why: 'the verifier could not confirm the mailbox' };
}

// ── PATTERN EXAMPLES ────────────────────────────────────────────────────────
// A real person's address on the domain, with the name it belongs to when we
// know it. Only sources we trust to have seen the address count as confirming
// a pattern; a model's search result can still suggest a shape.
const TRUSTED_KINDS = new Set(['published', 'hunter', 'bio']);
function examplesOf(ladder, out, domain, hunter) {
  const ex = [];
  const seen = new Set();
  const add = (email, name, kind, sourceUrl) => {
    const e = lc(email);
    if (!e || seen.has(e) || !sameDomain(e, domain) || isDesk(e)) return;
    seen.add(e);
    ex.push({ email: e, name: name || null, kind: kind || 'published', sourceUrl: sourceUrl || null });
  };
  for (const t of ((ladder && ladder.tiers) || [])) {
    for (const r of (t.rows || [])) if (r && r.email && r.emailKind !== 'pattern') add(r.email, r.name, r.emailKind, r.emailSourceUrl);
  }
  const se = out && out.siteEmail;
  if (se && se.personalEmail) add(se.personalEmail, null, 'published', se.personalSourceUrl);
  for (const h of ((hunter && hunter.emails) || [])) {
    if (h && h.email && h.type !== 'generic') add(h.email, [h.firstName, h.lastName].filter(Boolean).join(' ') || null, 'hunter', h.sourceUrl);
  }
  return ex;
}

// The format an unnamed address suggests, when its shape says it plainly:
// "austin.mitchell@" is {first}.{last}, "a.mitchell@" is {f}.{last}. A single
// token says nothing (amitchell@ could be {f}{last} or a nickname). Never a
// CONFIRMED pattern: it names nobody.
function shapeOf(email) {
  const lp = localOf(email);
  const m = lp.match(/^([a-z]+)([._-])([a-z]+)$/);
  if (!m) return null;
  if (m[1].length === 1) return `{f}${m[2]}{last}`;
  if (m[3].length === 1) return `{first}${m[2]}{l}`;
  return `{first}${m[2]}{last}`;
}

function realNameOf(name) {
  const n = EP.splitName(name);
  if (!n || !n.first || n.first.length < 2) return null;
  return n;
}

// ── THE FINDER ──────────────────────────────────────────────────────────────
// ctx:  { name, domain, examples, strictDomain, hunter (a domain search already
//         in hand, or null), roleOnly }
// deps: { verify(email) -> verifyMany entry, peek(emails) -> Map of cached,
//         domainSearch(domain) -> Hunter domain search | null,
//         emailFinder(first, last, domain) -> { email, ... } }
// -> { email, kind, how, verdict, pattern, patternFrom, confirmed, steps,
//      credits: { search, verify }, catchAll, stop }
async function find(ctx, deps) {
  const steps = [];
  const credits = { search: 0, verify: 0 };
  const res = (extra) => ({ email: null, steps, credits, ...extra });
  const n = realNameOf(ctx.name);
  const domain = rootOf(ctx.domain);
  if (!n) return res({ stop: 'no usable name' });
  if (!domain) return res({ stop: 'no domain' });
  if (platformOf(ctx.domain) || platformOf(domain)) {
    return res({ stop: `${domain} is the platform's domain, not the business's`, platform: true });
  }
  // Addresses already checked and refused (the card's own, in rule 4).
  const tried = new Set((ctx.skip || []).map(lc));
  let verifies = 0, catchAll = false, notRun = false;

  const attempt = async (email, how, meta) => {
    const e = lc(email);
    if (!e || tried.has(e)) return null;
    tried.add(e);
    if (!sameDomain(e, domain)) { steps.push({ how, email: e, ok: false, why: 'not at the business domain' }); return null; }
    if (platformOf(e)) { steps.push({ how, email: e, ok: false, why: platformWhy(e) }); return null; }
    if (isDesk(e)) { steps.push({ how, email: e, ok: false, why: 'a desk address, not a person' }); return null; }
    if (verifies >= (ctx.maxVerifies || MAX_VERIFIES)) { steps.push({ how, email: e, ok: false, why: 'per-business check limit reached' }); return null; }
    const v = await deps.verify(e);
    // The limit is on credits: a cached verdict is free and does not count.
    if (!(v && v.cached)) verifies++;
    if (v && !v.cached && !v.notRun) credits.verify++;
    const verdict = verdictOf(v);
    const p = passes({ verdict, built: !!meta.built, patternConfirmed: !!meta.confirmed, realName: true,
      stated: !!meta.stated, strictDomain: !!ctx.strictDomain, validOnly: !!ctx.validOnly, detail: v && v.detail });
    steps.push({ how, email: e, verdict, ok: p.ok, why: p.why || null, cached: !!(v && v.cached), heldStated: !!p.heldStated });
    if (verdict === 'catch-all') catchAll = true;
    if (verdict === 'not-run') notRun = true;
    if (!p.ok) return null;
    return { email: e, how, verdict, kind: meta.kind, pattern: meta.pattern || null, patternFrom: meta.from || null,
      confirmed: !!meta.confirmed, sourceUrl: meta.sourceUrl || null, catchAllPass: !!p.catchAll };
  };
  const done = (hit) => ({ ...hit, steps, credits, catchAll });

  // ── 1. THE DOMAIN'S OWN PATTERN ────────────────────────────────────────
  let hunter = ctx.hunter || null;
  const examples = (ctx.examples || []).filter((x) => sameDomain(x.email, domain) && !isDesk(x.email));
  const confirmed = [];   // { pattern, from, example, sourceUrl }
  const shapes = [];
  const addConfirmed = (pattern, from, example, sourceUrl) => {
    const p = EP.normalizePattern(pattern);
    if (p && !confirmed.some((c) => c.pattern === p)) confirmed.push({ pattern: p, from, example: example || null, sourceUrl: sourceUrl || null });
  };
  for (const x of examples) {
    // The person's own address, found stated: no building needed.
    if (x.name && TRUSTED_KINDS.has(x.kind) && sameNameLoose(x.name, ctx.name)) {
      const hit = await attempt(x.email, 'found stated for them', { kind: x.kind, built: false, stated: true, sourceUrl: x.sourceUrl });
      if (hit) return done(hit);
      continue;
    }
    if (x.name && TRUSTED_KINDS.has(x.kind)) {
      const p = EP.inferPattern(x.email, x.name);
      if (p) addConfirmed(p, 'inferred', x.email, x.sourceUrl);
    } else {
      const s = shapeOf(x.email);
      if (s && !shapes.includes(s)) shapes.push(s);
    }
  }
  // Nothing on the domain names who an address belongs to: ask Hunter for
  // the domain's pattern (one search, cached 30 days by domain). Skipped
  // when there are no examples at all; that is step 2's case.
  if (examples.length && !confirmed.length && !hunter && typeof deps.domainSearch === 'function') {
    hunter = await deps.domainSearch(domain);
    if (hunter && !hunter.cached && !hunter.fault) credits.search++;
    steps.push({ how: 'Hunter domain search', ok: !!hunter, why: hunter ? (hunter.pattern ? `pattern ${hunter.pattern}` : `${(hunter.emails || []).length} address(es), no pattern`) : 'nothing', cached: !!(hunter && hunter.cached) });
  }
  if (hunter) {
    // Hunter listed this person.
    for (const h of (hunter.emails || [])) {
      if (!h || !h.email || h.type === 'generic') continue;
      const hn = [h.firstName, h.lastName].filter(Boolean).join(' ');
      if (hn && sameNameLoose(hn, ctx.name)) {
        const hit = await attempt(h.email, 'listed by Hunter for them', { kind: 'hunter', built: false, stated: true, sourceUrl: h.sourceUrl });
        if (hit) return done(hit);
      }
    }
    const hp = EP.patternFromHunter(hunter);
    if (hp) addConfirmed(hp.pattern, hp.from === 'hunter' ? 'hunter' : 'inferred', hp.example, hp.exampleSourceUrl);
  }
  for (const c of confirmed) {
    const built = EP.construct(c.pattern, n, domain);
    if (!built) continue;
    const hit = await attempt(built, `built from the domain's pattern (${c.pattern})`, { kind: 'pattern', built: true, confirmed: true, pattern: c.pattern, from: c.from, sourceUrl: c.sourceUrl });
    if (hit) return done(hit);
  }
  for (const s of shapes) {
    const built = EP.construct(s, n, domain);
    if (!built) continue;
    const hit = await attempt(built, `built from the shape of an address at the domain (${s})`, { kind: 'pattern', built: true, confirmed: false, pattern: s, from: 'shape' });
    if (hit) return done(hit);
  }
  // A catch-all domain accepts every guess, so no further guess can be told
  // apart from a real mailbox. Stop rather than spend checks proving nothing.
  // A BRAND THE AGENT ASKED FOR (ctx.acceptFound, Dec 21 2026) goes on to the
  // Email Finder first: 19 of 24 Pitch a brand asks in December ended with no
  // pitch, most of them here, before the finder was even asked.
  if (catchAll && !ctx.acceptFound) return res({ stop: 'catch-all domain, and no confirmed pattern built a passing address', catchAll });
  if (notRun) return res({ stop: 'verification could not run', notRun });

  // ── A DOMAIN KNOWN TO ACCEPT EVERY ADDRESS (Dec 9 2026) ───────────────
  // A catch-all domain confirms nobody, and the Email Finder bills a credit
  // for an address it then cannot confirm. Once any address there has come
  // back accept-all, a finder call is only paid for when the agent asked for
  // this brand by name (where a found address may be used, marked as such).
  if (!ctx.acceptFound && typeof deps.knownCatchAll === 'function') {
    let known = false;
    try { known = await deps.knownCatchAll(domain); } catch (_) { known = false; }
    if (known) { steps.push({ how: 'known catch-all domain', ok: false, why: 'no address there can be confirmed; nothing paid for' }); return res({ stop: 'catch-all domain (known): no address there can be confirmed', catchAll: true }); }
  }

  // ── 2. HUNTER EMAIL FINDER, THEN THE COMMON FORMATS ────────────────────
  if (n.last && typeof deps.emailFinder === 'function') {
    const f = await deps.emailFinder(n.first, n.last, domain);
    if (f && !f.cached && !f.fault && !f.budget) credits.search++;
    steps.push({ how: 'Hunter Email Finder', ok: !!(f && f.email), why: f && f.email ? `${f.email}${f.score != null ? ' score ' + f.score : ''}` : ((f && (f.why || (f.fault && f.fault.reason))) || 'no address'), cached: !!(f && f.cached) });
    if (f && f.email) {
      // THE FINDER'S OWN CHECK IS THE CHECK (Dec 9 2026). Hunter's Email
      // Finder includes verification in the one credit it charges (and
      // charges nothing when it finds no one). Checking its answer again was
      // half a credit more for the same verdict. Its status is written down
      // as the address's verdict, so the step below reads it for free.
      if (f.hunterStatus && typeof deps.seedVerdict === 'function') {
        try { await deps.seedVerdict(f.email, f.hunterStatus); } catch (_) { /* the paid check still runs */ }
      }
      const matches = confirmed.find((c) => EP.construct(c.pattern, n, domain) === lc(f.email));
      const hit = await attempt(f.email, 'Hunter Email Finder', { kind: 'hunter', built: true, confirmed: !!matches,
        pattern: matches ? matches.pattern : null, from: matches ? matches.from : 'hunter-finder', stated: (f.sources || 0) > 0, sourceUrl: f.sourceUrl });
      if (hit) return done(hit);
      // FOUND, NOT CONFIRMED (Dec 8 2026). A brand's mail server that accepts
      // every address confirms nobody, and that is most large brands: the
      // ones agents ask for by name. For a brand the agent asked for
      // (ctx.acceptFound), an address the finder FOUND for this person, seen
      // published or scored as near certain, is used and labelled as what it
      // is. An address built from a guessed format never is.
      const last = steps[steps.length - 1] || {};
      if (ctx.acceptFound && last.email === lc(f.email) && last.verdict === 'catch-all'
        && ((Number(f.sources) || 0) > 0 || (Number(f.score) || 0) >= ACCEPT_FOUND_SCORE)) {
        last.ok = true; last.why = 'found by the email finder; the domain cannot confirm any address';
        return done({ email: lc(f.email), how: 'Hunter Email Finder (found; the domain cannot confirm any address)', verdict: 'catch-all', kind: 'hunter',
          pattern: null, patternFrom: 'hunter-finder', confirmed: false, sourceUrl: f.sourceUrl || null, catchAllPass: true,
          unconfirmed: true, score: f.score != null ? f.score : null, sources: Number(f.sources) || 0 });
      }
      if (catchAll && !ctx.acceptFound) return res({ stop: 'catch-all domain', catchAll });
    }
  }
  // ── A BRAND ASKED FOR BY NAME, ON A DOMAIN THAT CONFIRMS NOBODY ───────────
  // (Dec 21 2026). The person was found by name, and the domain's address
  // pattern is known from real addresses (published on its own site, or
  // Hunter's pattern from addresses it has seen). The address that pattern
  // gives for this person is used, labelled "Found, not confirmed", the same
  // way a found Email Finder address is. A pattern guessed from nothing never
  // is, and nothing more is paid for once the domain has said catch-all.
  if (catchAll && ctx.acceptFound) {
    const c = confirmed.find((x) => (x.from === 'hunter' || x.from === 'inferred') && x.example);
    const built = c ? EP.construct(c.pattern, n, domain) : null;
    if (built && sameDomain(built, domain) && !isDesk(built)) {
      steps.push({ how: `built from the domain's known pattern (${c.pattern})`, email: lc(built), verdict: 'catch-all', ok: true,
        why: 'the domain cannot confirm any address; the pattern comes from real addresses there' });
      return done({ email: lc(built), how: `built from the domain's known pattern (${c.pattern}); the domain cannot confirm any address`,
        verdict: 'catch-all', kind: 'pattern', pattern: c.pattern, patternFrom: c.from, confirmed: false, sourceUrl: c.sourceUrl || null,
        catchAllPass: true, unconfirmed: true });
    }
    return res({ stop: 'catch-all domain, and no known pattern for this person', catchAll });
  }
  // Cheapest first: an address already verified costs nothing to look at.
  const formats = COMMON_FORMATS.map((p) => ({ p, e: EP.construct(p, n, domain) })).filter((x) => x.e && !tried.has(x.e));
  let cachedSet = new Set();
  if (typeof deps.peek === 'function') {
    try { const m = await deps.peek(formats.map((x) => x.e)); cachedSet = new Set([...m.keys()]); } catch (_) { /* order stays */ }
  }
  formats.sort((a, b) => (cachedSet.has(b.e) ? 1 : 0) - (cachedSet.has(a.e) ? 1 : 0));
  // FEWER PAID GUESSES (Dec 9 2026). The Email Finder already tried this
  // person and charges nothing when it finds no one, so a long run of paid
  // guesses after it mostly proved what it had just said. A guess checked
  // before is free and always looked at; after the finder ran, at most two
  // new guesses are paid for (the two formats small businesses use most).
  const finderRan = typeof deps.emailFinder === 'function' && n.last && !steps.some((st) => st.how === 'Hunter Email Finder' && /budget|fault|could not|spent|HTTP/i.test(String(st.why || '')));
  let paidLeft = finderRan ? PAID_GUESSES_AFTER_FINDER : Infinity;
  for (const x of formats) {
    if (!cachedSet.has(x.e)) { if (paidLeft <= 0) continue; paidLeft--; }
    const hit = await attempt(x.e, `common format (${x.p})`, { kind: 'pattern', built: true, confirmed: false, pattern: x.p, from: 'common-format' });
    if (hit) return done(hit);
    if (catchAll) return res({ stop: 'catch-all domain: a guessed format cannot be confirmed', catchAll });
    if (notRun) return res({ stop: 'verification could not run', notRun });
  }
  return res({ stop: 'no format verified', catchAll });
}

// First and last name agree, loosely: "Tom Smith" and "Thomas Smith" are not
// assumed to be one person, but "Tom Smith" and "tom smith (owner)" are.
function sameNameLoose(a, b) {
  const x = EP.splitName(a), y = EP.splitName(b);
  if (!x || !y) return false;
  if (x.last && y.last) return x.first === y.first && x.last === y.last;
  return x.first === y.first && !x.last && !y.last;
}

// ── NO WEBSITE (5) ──────────────────────────────────────────────────────────
// place: the Google Places record the night already looked up.
// resolve: domainResolve.resolveDomain-shaped. checkDomain: the domain gate.
// -> { website, via, strict, why }
function _nameKey(s) {
  return lc(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ')
    .replace(/\b(the|llc|inc|co|company)\b/g, ' ').replace(/[^a-z0-9]/g, '');
}
function placeIsThisBusiness(brand, place) {
  if (!place || !place.name) return false;
  const a = _nameKey(brand), b = _nameKey(place.name);
  return !!a && !!b && (a === b || (a.length >= 6 && b.includes(a)) || (b.length >= 6 && a.includes(b)));
}
async function findWebsite({ brand, region, place, more }, deps) {
  const checkDomain = deps.checkDomain;
  const tried = [];
  // THE PLACES RECORD'S WEBSITE FIELD, ASKED FOR WHEN THE NIGHT HAD NO RECORD
  // (a Places outage, or a lookup that came back empty). Cached 30 days.
  let placeLooked = false;
  if (more && (!place || !place.website) && typeof deps.placeLookup === 'function') {
    try { const p2 = await deps.placeLookup(brand, region); if (p2 && (p2.website || !place)) place = p2; placeLooked = true; } catch (_) { /* no record */ }
  }
  const placesSite = place && place.website ? place.website : null;
  if (placesSite) {
    const v = checkDomain(brand, placesSite);
    if (v.ok) return { website: placesSite, via: 'the Places record', strict: false, tried };
    tried.push({ url: placesSite, from: 'places', code: v.code });
  }
  let r = null;
  if (typeof deps.resolveDomain === 'function') {
    try { r = await deps.resolveDomain(brand, { city: region, address: (place && (place.address || place.formattedAddress)) || null }); } catch (_) { r = null; }
    if (r && r.website) return { website: r.website, via: 'a web search for the domain', strict: false, searched: !r.cached, tried };
    for (const t of ((r && r.tried) || [])) tried.push({ url: t.url, from: 'search', code: t.code });
  }
  // TWO SOURCES AGREE. Google's own record for this business and the search
  // both point at the same domain: confirmed, though the name is not in it.
  if (placesSite && r && Array.isArray(r.tried)) {
    const pr = rootOf(placesSite);
    const hit = r.tried.find((t) => t && t.url && rootOf(t.url) === pr);
    if (pr && hit) return { website: placesSite, via: 'the Places record, and the web search found the same domain', strict: false, tried };
  }
  // THE PLACES RECORD IS THIS BUSINESS. Its own website, when the record's
  // name is the business's name, even though the domain does not spell it.
  // Weaker than the gate, so only a VALID mailbox is ever used on it.
  if (placesSite && placeIsThisBusiness(brand, place)) {
    const v = checkDomain(brand, placesSite);
    if (v.code !== 'third-party-host' && v.code !== 'no-domain') {
      return { website: placesSite, via: `the Places record for "${place.name}" (domain not confirmed by name)`, strict: true, tried };
    }
  }
  // ── THE BUSINESS'S OWN FACEBOOK PAGE ───────────────────────────────────
  // What its Intro lists: a website, an email, or both (services/facebookPage).
  // A website it lists that the gate confirms, or that Google's record agrees
  // with, is the business's; one the gate cannot confirm is used with only a
  // valid mailbox accepted on it. An email at a domain of its own names that
  // domain the same way.
  let fb = null;
  if (more && typeof deps.facebookPage === 'function') {
    try { fb = await deps.facebookPage(brand, { city: region }); } catch (_) { fb = null; }
    const fbSearched = !!(fb && !fb.cached && fb.searches);
    if (fb && fb.website) {
      const v = checkDomain(brand, fb.website);
      const agrees = placesSite && rootOf(placesSite) === rootOf(fb.website);
      if (v.code !== 'third-party-host' && v.code !== 'no-domain') {
        return { website: fb.website, via: `its Facebook page${v.ok ? '' : agrees ? ' (the Places record agrees)' : ' (domain not confirmed by name)'}`,
          strict: !(v.ok || agrees), searched: fbSearched, fbEmail: fb.email || null, facebookUrl: fb.facebookUrl, tried };
      }
      tried.push({ url: fb.website, from: 'facebook', code: v.code });
    }
    if (fb && fb.email && !ET.isFreeMail(fb.email)) {
      const d = rootOf(domainOf(fb.email));
      const v = d ? checkDomain(brand, 'https://' + d) : { ok: false, code: 'no-domain' };
      if (d && v.code !== 'third-party-host' && v.code !== 'no-domain') {
        return { website: 'https://' + d, via: `the email on its Facebook page (${fb.email})`, strict: !v.ok, searched: fbSearched,
          fbEmail: fb.email, facebookUrl: fb.facebookUrl, tried };
      }
    }
    if (fb && fb.email) {
      return { website: null, via: null, strict: false, searched: fbSearched, fbEmail: fb.email, facebookUrl: fb.facebookUrl, tried,
        why: `no website; its Facebook page lists only ${fb.email}` };
    }
    if (fbSearched) tried.push({ url: (fb && fb.facebookUrl) || null, from: 'facebook', code: (fb && fb.facebookUrl) ? 'no-website-listed' : 'no-page' });
  }
  const fbWhy = more ? (fb && fb.facebookUrl ? '; its Facebook page lists no website' : '; no Facebook page found') : '';
  return { website: null, via: null, strict: false, tried, searched: !!(fb && !fb.cached && fb.searches), placeLooked,
    why: (placesSite ? 'the Places website is not this business\'s own and the search found none' : 'no website on the Places record and the search found none') + fbWhy };
}

// ── THE NIGHT'S FINISHING STEP ──────────────────────────────────────────────
// Runs on a chosen business, after the ladder, the bar and the name. Mutates
// the ladder: the address that passes goes on the greeted person's row,
// marked verified; an address that fails is marked so it is never offered.
//   args: { ladder, out, ig, brand, region, place, Q }
//   deps: verify, peek, domainSearch, emailFinder, resolveDomain, checkDomain,
//         siteEmail(website) -> findSiteEmail result, corporate(domain, brand)
// -> record for the run row: { before, after, verify, website, finder, credits }
async function finishLadder(args, deps) {
  const { ladder, out, ig, brand, region, place } = args;
  const Q = args.Q || require('./outreachQueue');
  const credits = { search: 0, verify: 0, webSearch: 0 };
  const rec = { before: Q.channelFor(ladder, ig), after: null, verify: null, website: null, finder: null, credits };
  // ── THE CONTACT ORDER (EMAIL_SMART_PICK): OWNER, MARKETING LEAD, GM ──────
  // The first person tried is the owner when the ladder named one the guard
  // would greet, then a marketing lead, then a general manager or manager.
  const smart = !!args.smart;
  if (smart) {
    const order = smartPeople(ladder, Q);
    if (order[0] && order[0] !== Q.greetRowOf(ladder)) ladder.greetPreferred = order[0];
  }
  const person = Q.greetRowOf(ladder);

  // ── 4. THE ADDRESS THE CARD WOULD USE, VERIFIED ────────────────────────
  const inbox = Q.inboxOf(ladder);
  // THE PLATFORM'S ADDRESS IS NEVER THE BUSINESS'S (ce@squareup.com): refused
  // without a check, and the finder looks for one at the business's own domain.
  if (inbox && platformOf(inbox.email)) {
    const why = platformWhy(inbox.email);
    const row = rowWith(ladder, inbox.email);
    if (row) row.emailVerify = { verdict: 'not-checked', status: null, pass: false, why };
    rec.verify = { email: inbox.email, kind: inbox.kind, verdict: 'not-checked', pass: false, why, cached: false, platform: true };
  }
  // A DESK IS NEVER A PERSON'S ADDRESS. outreachQueue.addressIsTheirs matches
  // a name inside the local part, so "customerservice@" reads as Tom's (it
  // contains "tom"). customerservice@, support@, careers@ and the rest are
  // refused here outright, without spending a check.
  if (inbox && !rec.verify && !inbox.general && isDesk(inbox.email)) {
    const row = rowWith(ladder, inbox.email);
    if (row) row.emailVerify = { verdict: 'not-checked', status: null, pass: false, why: `${localOf(inbox.email)}@ is a desk address, not a person` };
    rec.verify = { email: inbox.email, kind: inbox.kind, verdict: 'not-checked', pass: false, why: `${localOf(inbox.email)}@ is a desk address, not a person`, cached: false };
  }
  if (inbox && !rec.verify) {
    const row = rowWith(ladder, inbox.email);
    const v = await deps.verify(inbox.email);
    if (v && !v.cached && !v.notRun) credits.verify++;
    const verdict = verdictOf(v);
    const ep = row && row.emailPattern;
    const p = passes({ verdict, built: !!(row && row.emailKind === 'pattern'),
      patternConfirmed: !!(ep && (ep.from === 'hunter' || ep.from === 'inferred')),
      realName: !!(row && realNameOf(row.name)), stated: !!(row && TRUSTED_KINDS.has(row.emailKind || 'published')), strictDomain: false, validOnly: !!args.validOnly });
    if (row) row.emailVerify = { verdict, status: (v && v.status) || null, pass: p.ok, why: p.why || null, catchAll: !!p.catchAll };
    rec.verify = { email: inbox.email, kind: inbox.kind, verdict, pass: p.ok, why: p.why || null, heldStated: !!p.heldStated, cached: !!(v && v.cached) };
    if (p.ok) { rec.after = Q.channelFor(ladder, ig); return rec; }
    // Hunter is down or the month's checks are spent: nothing can pass, so
    // nothing more is spent looking.
    if (verdict === 'not-run') { rec.finder = { stop: 'verification could not run' }; rec.after = Q.channelFor(ladder, ig); return rec; }
  }
  if (!person) { rec.finder = { stop: 'nobody named to find an address for' }; rec.after = Q.channelFor(ladder, ig); return rec; }

  // ── THE DOMAIN ─────────────────────────────────────────────────────────
  let domain = (ladder && ladder.businessDomain) || (out && out.website ? rootOf(out.website) : null);
  // A Square, Wix or Vagaro page is where the business books, not its domain:
  // looked for like a business with no website.
  let platformSite = null;
  if (domain && (platformOf(domain) || platformOf((ladder && ladder.businessDomain) || (out && out.website)))) {
    platformSite = domain; domain = null;
  }
  let strict = false;
  let siteOut = out;
  const more = !!args.more;
  if (!domain && typeof deps.checkDomain === 'function') {
    const w = await findWebsite({ brand, region, place, more }, deps);
    if (w.searched) credits.webSearch++;
    rec.website = { website: w.website, via: w.via, strict: w.strict, why: w.why || null, facebookUrl: w.facebookUrl || null, fbEmail: w.fbEmail || null };
    // THE OWNER'S OWN MAILBOX, LISTED ON THE BUSINESS'S FACEBOOK PAGE: a
    // personal address (gmail and the like) that carries their name. Used
    // only once it verifies; an unnamed one (joespizza@gmail.com) is a desk.
    if (more && w.fbEmail && ET.isFreeMail(w.fbEmail) && !platformOf(w.fbEmail) && carriesName(w.fbEmail, person.name)) {
      const v = await deps.verify(w.fbEmail);
      if (v && !v.cached && !v.notRun) credits.verify++;
      const verdict = verdictOf(v);
      if (verdict === 'valid') {
        const ok = attachTo(ladder, person, { email: lc(w.fbEmail), kind: 'bio', verdict, how: 'listed on their Facebook page', sourceUrl: w.facebookUrl || null }, Q);
        rec.finder = { domain: null, email: ok ? lc(w.fbEmail) : null, how: 'listed on their Facebook page', verdict, kind: 'bio',
          stop: ok ? null : 'the found address would cost the person their greeting, so it was not used', steps: [`facebook: ${w.fbEmail} ${verdict}${ok ? ' OK' : ''}`] };
        if (ok) { rec.after = Q.channelFor(ladder, ig); return rec; }
      }
    }
    if (w.website && platformOf(w.website)) {
      rec.website.why = `${rootOf(w.website)} is the platform's domain, not the business's`;
    } else if (w.website) {
      domain = rootOf(w.website);
      strict = !!w.strict;
      // The site was never read: read it now (free, cached by domain).
      if (typeof deps.siteEmail === 'function') {
        try { const se = await deps.siteEmail(w.website); if (se) siteOut = { ...(out || {}), siteEmail: se }; } catch (_) { /* no site read */ }
      }
    }
  }
  // ── 3. A ROLE ADDRESS NAMES THE DOMAIN ─────────────────────────────────
  let roleOnly = false;
  if (!domain) {
    for (const t of ((ladder && ladder.tiers) || [])) {
      for (const r of (t.rows || [])) {
        if (!r || !r.email || ET.isFreeMail(r.email) || platformOf(r.email)) continue;
        const d = rootOf(domainOf(r.email));
        if (d && typeof deps.checkDomain === 'function' && deps.checkDomain(brand, 'https://' + d).ok) { domain = d; break; }
      }
      if (domain) break;
    }
  }
  if (domain) {
    const all = ((ladder && ladder.tiers) || []).flatMap((t) => t.rows || []).filter((r) => r && r.email && sameDomain(r.email, domain));
    roleOnly = all.length > 0 && all.every((r) => isDesk(r.email));
  }
  // THE COMPANY THAT OWNS THE BRAND (Dec 8 2026). Rockin' Protein is made by
  // Shamrock Foods and its brand manager's mailbox is at Shamrock's domain,
  // not the brand's. args.altDomains are domains the brand's people may be at
  // (a parent company the request's lookup named). Only a mailbox the
  // verifier confirms as valid is ever used there.
  const altDomains = (Array.isArray(args.altDomains) ? args.altDomains : []).map((d) => rootOf(String(d || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')))
    .filter((d, i, arr) => d && !platformOf(d) && arr.indexOf(d) === i);
  if (!domain && altDomains.length) domain = altDomains.shift();
  if (!domain) {
    rec.finder = { stop: platformSite ? `${platformSite} is the platform's domain, not the business's, and no website of its own was found`
      : (rec.website ? 'no website found' : 'no domain'), platform: platformSite || undefined };
    rec.after = Q.channelFor(ladder, ig);
    return rec;
  }
  if (typeof deps.corporate === 'function') {
    const corp = deps.corporate(domain, brand, siteOut);
    if (corp) { rec.finder = { stop: corp, domain }; rec.after = Q.channelFor(ladder, ig); return rec; }
  }

  // ── 1 AND 2 ────────────────────────────────────────────────────────────
  // What Hunter already told us about the domain, if the ladder asked: free,
  // and its pattern is a confirmed one.
  let hunterKnown = null;
  if (typeof deps.hunterCached === 'function') { try { hunterKnown = await deps.hunterCached(domain); } catch (_) { hunterKnown = null; } }
  const examples = examplesOf(ladder, siteOut, domain, null);
  const r = await find({ name: person.name, domain, examples, strictDomain: strict, roleOnly, hunter: hunterKnown,
    skip: rec.verify && !rec.verify.pass ? [rec.verify.email] : [], validOnly: !!args.validOnly, acceptFound: !!args.acceptFound }, deps);
  credits.search += r.credits.search;
  credits.verify += r.credits.verify;
  rec.finder = { domain, roleOnly, examples: examples.length, email: r.email || null, how: r.how || null, verdict: r.verdict || null,
    kind: r.kind || null, pattern: r.pattern || null, patternFrom: r.patternFrom || null, catchAll: !!r.catchAll,
    catchAllPass: !!r.catchAllPass, unconfirmed: !!r.unconfirmed, score: r.score != null ? r.score : undefined, stop: r.stop || null, heldStated: r.steps.some((s) => s.heldStated),
    steps: r.steps.map((s) => `${s.how}: ${s.email || ''}${s.verdict ? ' ' + s.verdict : ''}${s.ok ? ' OK' : ''}${s.why ? ' (' + s.why + ')' : ''}`).slice(0, 10) };
  if (r.email && !attachTo(ladder, person, r, Q)) {
    rec.finder.email = null;
    rec.finder.stop = 'the found address would cost the person their greeting, so it was not used';
  }

  // ── ANOTHER NAMED DECISION MAKER AT THE SAME BUSINESS ──────────────────
  // The person the pitch would open to cannot be verified; a general manager,
  // a marketing lead or a manager the ladder also named, on the same domain,
  // may be. The card then goes to them, greeted by name. Not tried when the
  // check could not run or the domain is catch-all: neither changes for a
  // different name.
  const ALT_STOPS = /no format verified|no usable name|cost the person their greeting|per-business check limit/;
  if ((more || smart) && !rec.finder.email && ALT_STOPS.test(String(rec.finder.stop || ''))) {
    let left = ALT_MAX_VERIFIES;
    const tried = new Set(r.steps.map((x) => x.email).filter(Boolean));
    if (rec.verify && rec.verify.email) tried.add(lc(rec.verify.email));
    const alts = (smart ? smartPeople(ladder, Q).filter((x) => x !== person) : alternatesFor(ladder, person, Q)).slice(0, ALT_MAX_PEOPLE);
    rec.finder.alternates = [];
    for (const alt of alts) {
      if (left <= 0) break;
      const ra = await find({ name: alt.name, domain, examples, strictDomain: strict, hunter: hunterKnown, skip: [...tried], maxVerifies: left, validOnly: !!args.validOnly }, deps);
      credits.search += ra.credits.search;
      credits.verify += ra.credits.verify;
      left -= ra.credits.verify;
      for (const x of ra.steps) if (x.email) tried.add(x.email);
      rec.finder.alternates.push({ name: alt.name, title: alt.title || null, email: ra.email || null, stop: ra.stop || null });
      if (!ra.email) continue;
      ladder.greetPreferred = alt;
      if (attachTo(ladder, alt, ra, Q)) {
        Object.assign(rec.finder, { email: ra.email, how: `${ra.how}, for ${alt.name} (${alt.title || 'named at the business'}) instead of ${person.name}`,
          verdict: ra.verdict, kind: ra.kind, pattern: ra.pattern || null, patternFrom: ra.patternFrom || null, catchAllPass: !!ra.catchAllPass,
          stop: null, switchedTo: { name: alt.name, title: alt.title || null, from: person.name } });
        break;
      }
      delete ladder.greetPreferred;
    }
    // Nobody else verified: back to the first person in the order.
    if (!rec.finder.email && smart && person !== Q.greetRowOf(ladder)) ladder.greetPreferred = person;
  }

  // ── THE SAME PEOPLE, AT THE PARENT COMPANY'S DOMAIN ────────────────────
  if (!rec.finder.email && altDomains.length && !/could not run|credits/i.test(String(rec.finder.stop || ''))) {
    const people = [person].concat(smart ? smartPeople(ladder, Q).filter((x) => x !== person) : alternatesFor(ladder, person, Q)).slice(0, 1 + ALT_MAX_PEOPLE);
    rec.finder.parent = [];
    outer: for (const d of altDomains.filter((x) => x !== rootOf(domain)).slice(0, 2)) {
      let hk = null;
      if (typeof deps.hunterCached === 'function') { try { hk = await deps.hunterCached(d); } catch (_) { hk = null; } }
      for (const who of people) {
        const rp = await find({ name: who.name, domain: d, examples: [], strictDomain: false, hunter: hk, validOnly: true, acceptFound: !!args.acceptFound }, deps);
        credits.search += rp.credits.search;
        credits.verify += rp.credits.verify;
        rec.finder.parent.push({ domain: d, name: who.name, email: rp.email || null, stop: rp.stop || null });
        if (!rp.email) continue;
        if (who !== person) ladder.greetPreferred = who;
        if (attachTo(ladder, who, rp, Q)) {
          Object.assign(rec.finder, { domain: d, email: rp.email, how: `${rp.how}, at ${d}, the company behind ${brand}` + (who !== person ? `, for ${who.name}` : ''),
            verdict: rp.verdict, kind: rp.kind, pattern: rp.pattern || null, patternFrom: rp.patternFrom || null, catchAllPass: !!rp.catchAllPass, unconfirmed: !!rp.unconfirmed, stop: null });
          break outer;
        }
        if (who !== person) delete ladder.greetPreferred;
      }
    }
  }

  // ── THE GENERAL INBOX, LAST, AND ONLY FOR A VERY SMALL BUSINESS ──────────
  // EMAIL_SMART_PICK. Only when no named person's address verified (and not
  // because the check could not run), only for a business of about five or
  // fewer people, only info@ / hello@ / contact@ at the business's own domain,
  // only VERIFIED VALID (a catch-all is not a confirmation), and only greeting
  // the owner by name. The night allows one of these per athlete
  // (args.allowGeneral). customerservice@, support@ and every other role or
  // department address are never used.
  if (smart && !rec.finder.email && !/could not run|catch-all/.test(String(rec.finder.stop || ''))) {
    rec.finder.generalInbox = await generalInbox({ ladder, siteOut, out, domain, hunterKnown, type: args.type, brand, allowGeneral: args.allowGeneral !== false, Q }, deps, credits);
  }
  rec.after = Q.channelFor(ladder, ig);
  return rec;
}

// The people to try, in the contact order: owner (founder, officer), then a
// marketing lead, then a general manager or manager. Only people the greeting
// guard would open to, never a junior title.
const NOT_A_LEAD = /\b(coordinator|intern|associate|specialist|assistant|representative|rep|clerk|cashier|crew|staff|team member|barista|server|stylist|technician|trainee)\b/i;
function smartPeople(ladder, Q) {
  const R = require('./reachability');
  const GG = require('./greetingGuard');
  let JUNIOR = null;
  try { JUNIOR = require('./ownerNameSearch').JUNIOR_TITLE; } catch (_) { JUNIOR = null; }
  const rows = Q.namedRows(ladder);
  return rows
    .map((r, i) => ({ r, i, cls: R.contactClass(r && r.title) }))
    .filter((x) => x.r && x.r.name && realNameOf(x.r.name) && x.cls !== 'other')
    .filter((x) => !(x.r.title && (NOT_A_LEAD.test(x.r.title) || (JUNIOR && JUNIOR.test(x.r.title)))))
    .filter((x) => GG.greetableContacts([x.r]).length > 0)
    .sort((a, b) => (R.CLASS_ORDER[a.cls] - R.CLASS_ORDER[b.cls]) || (a.i - b.i))
    .map((x) => x.r);
}

const GENERAL_LOCALS = /^(info|hello|contact)$/;
async function generalInbox({ ladder, siteOut, out, domain, hunterKnown, type, brand, allowGeneral, Q }, deps, credits) {
  const R = require('./reachability');
  const owner = smartPeople(ladder, Q).find((p) => R.contactClass(p.title) === 'owner') || null;
  if (!allowGeneral) return { used: false, why: 'this athlete already has a general-inbox card tonight' };
  if (!owner) return { used: false, why: 'no owner named to greet' };
  const people = new Set();
  for (const r of Q.namedRows(ladder)) if (r && r.name) people.add(lc(r.name));
  for (const p of ((siteOut && siteOut.siteEmail && siteOut.siteEmail.people) || [])) if (p && p.name) people.add(lc(p.name));
  for (const h of ((hunterKnown && hunterKnown.emails) || [])) if (h && h.firstName && h.type !== 'generic') people.add(lc(`${h.firstName} ${h.lastName || ''}`));
  let chain = false;
  try { chain = !!require('./nationalChains').isChainLocation(brand); } catch (_) { chain = false; }
  const size = R.sizeBucket({ headcount: hunterKnown && hunterKnown.headcount, people: people.size, chain, type });
  if (size !== 'about 5 or fewer') return { used: false, why: `not a business of about five or fewer people (${size})`, size };
  const found = [];
  const add = (e) => { const x = lc(e); if (x && sameDomain(x, domain) && !platformOf(x) && GENERAL_LOCALS.test(localOf(x)) && !found.includes(x)) found.push(x); };
  for (const t of ((ladder && ladder.tiers) || [])) for (const r of (t.rows || [])) if (r && r.email) add(r.email);
  const se = siteOut && siteOut.siteEmail;
  if (se) { add(se.roleEmail); add(se.email); }
  if (out && out.genericInbox) add(out.genericInbox);
  for (const h of ((hunterKnown && hunterKnown.emails) || [])) if (h && h.email) add(h.email);
  if (!found.length) return { used: false, why: 'no info@, hello@ or contact@ at the business domain', size };
  for (const e of found.slice(0, 2)) {
    const v = await deps.verify(e);
    if (v && !v.cached && !v.notRun) credits.verify++;
    const verdict = verdictOf(v);
    if (verdict !== 'valid') continue;
    ladder.generalInbox = { email: e, verdict, owner: owner.name, size };
    ladder.greetPreferred = owner;
    return { used: true, email: e, owner: owner.name, size };
  }
  return { used: false, why: `${found.join(', ')} did not verify as valid`, size };
}

// Put a verified address on a person's row and mark it. Undone, and false
// returned, when it would cost the person their greeting: a person greetable
// only through a published address would lose that standing to a built one.
function attachTo(ladder, row, r, Q) {
  const was = { email: row.email || null, emailKind: row.emailKind || null, emailPattern: row.emailPattern || null,
    emailVerify: row.emailVerify || null, emailCheck: row.emailCheck || null, emailSourceUrl: row.emailSourceUrl };
  if (row.email && lc(row.email) !== r.email) row.emailRejected = { email: row.email, verdict: row.emailVerify ? row.emailVerify.verdict : null };
  row.email = r.email;
  row.emailKind = r.kind === 'pattern' ? 'pattern' : (r.kind || 'hunter');
  row.emailPattern = r.pattern ? { pattern: r.pattern, from: r.patternFrom, example: null } : null;
  row.emailSourceUrl = r.sourceUrl || null;
  row.emailVerify = { verdict: r.verdict, pass: true, catchAll: !!r.catchAllPass, how: r.how, unconfirmed: !!r.unconfirmed };
  row.emailCheck = { ok: true, reason: r.verdict === 'valid' ? 'the verifier confirmed the mailbox' : r.unconfirmed ? 'found by the email finder; the company\'s mail server will not confirm any address' : 'catch-all domain, built from its confirmed pattern', source: 'hunter' };
  delete row.emailTier;
  ET.annotateLadder(ladder);
  if (Q.greetRowOf(ladder) === row) return true;
  Object.assign(row, was);
  delete row.emailTier;
  ET.annotateLadder(ladder);
  return false;
}

// The other people the ladder named who can say yes and can be greeted:
// owner, officer, general manager, marketing, manager -- never a junior or
// staff title -- best first.
const ALT_MAX_PEOPLE = 2;
const ALT_MAX_VERIFIES = parseInt(process.env.FINDER_ALT_MAX_VERIFIES, 10) || 4;
function alternatesFor(ladder, person, Q) {
  const CR = require('./contactRank');
  const GG = require('./greetingGuard');
  let JUNIOR = null;
  try { JUNIOR = require('./ownerNameSearch').JUNIOR_TITLE; } catch (_) { JUNIOR = null; }
  const pk = person ? lc(person.name) : '';
  return Q.namedRows(ladder)
    .filter((r) => r && r !== person && r.name && lc(r.name) !== pk && realNameOf(r.name))
    .filter((r) => CR.authorityOf(r.title).rank <= CR.RANK.MANAGER)
    .filter((r) => !(JUNIOR && r.title && JUNIOR.test(r.title)))
    .filter((r) => GG.greetableContacts([r]).length > 0)
    .sort((a, b) => CR.authorityOf(a.title).rank - CR.authorityOf(b.title).rank);
}

// The local part carries a first or last name of three letters or more.
function carriesName(email, name) {
  const local = localOf(email).replace(/[^a-z]/g, '');
  const n = EP.splitName(name);
  if (!local || !n) return false;
  return [n.first, n.last].filter((t) => t && t.length >= 3).some((t) => local.includes(t));
}

function rowWith(ladder, email) {
  const e = lc(email);
  for (const t of ((ladder && ladder.tiers) || [])) for (const r of (t.rows || [])) if (r && lc(r.email) === e) return r;
  return null;
}

// ── THE REAL DEPENDENCIES ───────────────────────────────────────────────────
// Verification goes through emailVerify (90-day verdict cache) with Hunter as
// the verifier. Every credit is logged to email_verify_credit_log, tagged with
// the agent, the athlete, the business and `source` ('nightly', 'finder-dryrun'),
// and checked against the month's verification pool -- never against the
// per-athlete daily budget, which is Home's.
// FREE ONLY (Dec 9 2026): what an athlete gets once their run has spent its
// share of paid lookups. Only answers already known are read: verdicts on
// file, the finder's earlier answers. Nothing new is paid for.
function freeOnly(deps, pool) {
  const EV = require('./emailVerify');
  return { ...deps,
    emailFinder: null, domainSearch: null,
    verify: async (email) => {
      const m = await EV.cached(pool, [email]).catch(() => new Map());
      const hit = m.get(EV.norm(email));
      if (hit) return { result: hit.result, detail: hit.detail, source: hit.source, status: EV.statusOf(hit), cached: true };
      return { result: 'unknown', detail: "this athlete's paid lookups for the run are used up", source: 'cap' };
    } };
}

function liveDeps(pool, { agentId = null, athleteId = null, business = null, source = 'nightly', day = null, fetchImpl = null } = {}) {
  const EV = require('./emailVerify');
  const H = require('./hunterLookup');
  const VB = require('./verifyBudget');
  const today = day || new Date().toISOString().slice(0, 10);
  const vopts = fetchImpl ? { fetchImpl } : {};
  const verifier = async (email) => {
    // MILLIONVERIFIER FIRST, AND OUTSIDE HUNTER'S LIMITS. A check it answers
    // costs no Hunter credit, so neither tonight's Hunter allowance nor the
    // month's Hunter verification pool may stop it, and it is not logged as a
    // Hunter credit. Before this, a spent Hunter allowance stopped every check
    // even with the MillionVerifier key set, so the key changed nothing.
    if (H.MV_ON()) {
      const mv = await H.verifyWithMillion(String(email || '').trim().toLowerCase(), vopts);
      if (mv && mv.ok) return mv;
    }
    // Tonight's allowance spent (services/hunterPace): no credit log row for a
    // check that will not be made.
    const paced = require('./hunterPace').blocked('verify');
    if (paced) return { ok: false, why: paced, budget: true };
    const wrote = await VB.record(pool, { agentId, athleteId, business, email, day: today, source });
    if (!wrote) return { ok: false, why: 'the verification credit log is not writable, so nothing is being spent' };
    return H.verifyEmail(email, { ...vopts, hunterOnly: H.MV_ON() });
  };
  // A platform's address or domain is never checked or searched: no credit
  // is spent on it, whoever asks. Free and final (not a check that could not
  // run, which the night would try again).
  const platformVerdict = (email) => ({ email: lc(email), result: null, status: 'platform', platform: true, cached: true, why: platformWhy(email) });
  return {
    verify: async (email) => {
      if (platformOf(email)) return platformVerdict(email);
      // CACHE MODE (services/hunterPace): tonight's Hunter credits are spent,
      // and only a verdict from the last 30 days counts.
      const HP = require('./hunterPace');
      // With MillionVerifier on, a fresh check does not need a Hunter credit,
      // so cache mode does not hold verification back.
      const m = await EV.verifyMany(pool, [email], { verifier, concurrency: 1, maxAgeDays: HP.cacheOnly() && !H.MV_ON() ? HP.CACHE_DAYS : undefined });
      return m.get(EV.norm(email)) || null;
    },
    peek: (emails) => EV.cached(pool, emails),
    knownCatchAll: async (domain) => {
      const d = String(domain || '').toLowerCase();
      if (!d) return false;
      const r = await pool.query(`SELECT 1 FROM email_verification WHERE email LIKE $1 AND LOWER(COALESCE(status, '')) = 'accept_all' AND checked_at > NOW() - INTERVAL '90 days' LIMIT 1`, ['%@' + d]);
      return r.rowCount > 0;
    },
    seedVerdict: async (email, hunterStatus) => {
      const m = EV.mapHunter(hunterStatus);
      await EV.record(pool, email, m.result, 'checked by the Hunter Email Finder: ' + String(hunterStatus).toLowerCase(), 'hunter', String(hunterStatus).toLowerCase());
    },
    domainSearch: async (domain) => {
      if (platformOf(domain)) return null;
      const h = await H.findDomainEmails(domain, { withPattern: true });
      return h && !h.fault ? h : null;
    },
    emailFinder: async (first, last, domain) => (platformOf(domain) ? null : H.findEmail(first, last, domain)),
    // Read only: never spends. The ladder's own Domain Search, when it ran.
    hunterCached: async (domain) => {
      const c = await require('../store').getBrandEvidence(String(domain).toLowerCase(), H.LANE, H.CACHE_DAYS);
      return c && c.evidence && H.ANSWERED.has(c.outcome) ? { ...c.evidence, cached: true } : null;
    },
    resolveDomain: async (brand, opts) => {
      const ai = require('../ai');
      return require('./domainResolve').resolveDomain(brand, { ...opts, webSearch: ai.webSearchJson, refreshNoneAfterDays: 7 });
    },
    checkDomain: (brand, url) => require('./domainGate').checkDomain(brand, url),
    placeLookup: async (brand, region) => (await require('./placesLookup').lookupPlaceResult(brand, region)).place,
    facebookPage: (brand, opts) => require('./facebookPage').findFacebookPage(brand, { ...opts, webSearch: require('../ai').webSearchJson }),
    siteEmail: (website) => require('./siteEmail').findSiteEmail(website, { brand: business }),
    corporate: (domain, brand, out) => corporateDomain(domain, brand, out),
  };
}

// A national brand's corporate domain is never where a local owner is reached.
function corporateDomain(domain, brand, out) {
  if (out && out.siteEmail && out.siteEmail.corporate) return `${domain} is a corporate site (${out.siteEmail.corporateVia || 'franchise'})`;
  try { const hit = require('./campusQuality').chainDomain(domain); if (hit) return `${domain} is ${hit}'s corporate domain`; } catch (_) { /* no list */ }
  // A chain or franchise location whose domain carries the chain's own name
  // (dominos.com for Domino's): the parent company's, not the local owner's.
  try {
    const NC = require('./nationalChains');
    const squash = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const sld = squash(String(rootOf(domain) || '').split('.')[0]);
    const hit = (NC.isChainLocation && NC.isChainLocation(brand || ''))
      || (NC.NATIONAL_CHAINS || []).find((c) => String(brand || '').toLowerCase().includes(String(c).toLowerCase()));
    if (hit && squash(hit).length >= 4 && sld.includes(squash(hit))) return `${brand} is a chain location and ${domain} is the chain's corporate domain`;
  } catch (_) { /* no list */ }
  return null;
}

module.exports = { freeOnly,
  find, finishLadder, findWebsite, liveDeps, passes, verdictOf, examplesOf, shapeOf, isNever, isDesk,
  alternatesFor, attachTo, carriesName, ALT_MAX_PEOPLE, ALT_MAX_VERIFIES, smartPeople, generalInbox, GENERAL_LOCALS,
  corporateDomain, placeIsThisBusiness, sameNameLoose, COMMON_FORMATS, MAX_VERIFIES, NEVER_LOCAL,
  platformOf, platformWhy,
};
