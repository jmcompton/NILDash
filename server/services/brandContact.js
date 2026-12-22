'use strict';
// ── A BRAND'S NAMED CONTACT, AT A VERIFIED ADDRESS (MARKET_MIX_ON) ──────────
//
// The email route for a social or national card under the deal mix
// (services/dealMix): the person the name search found must be a
// partnerships, influencer or marketing contact, and their address at the
// brand's own domain must verify VALID (services/emailFinder, validOnly: a
// catch-all accepts any guess, so on a brand's domain it proves nothing).
// No desk inbox, no general inbox, no guessed address.
//
// The brand's domain is its website when the index holds one; otherwise the
// finder looks it up and the domain gate confirms it (emailFinder.findWebsite).
// A brand's own corporate domain is exactly where its partnerships lead is,
// so the local lane's corporate-domain refusal does not apply here.
//
// -> { ok, ladder, fin, why, fault, stage }

// ── SOMEONE ELSE AT THE SAME BRAND (Dec 7 2026) ─────────────────────────────
// JohnMark: "we need to find someone in that business that we can get a
// confirmed email for." The night used to stop at the first person: when the
// partnerships lead's address would not verify, the brand was dropped and the
// athlete went short. Now, when that address fails and the domain is not a
// catch-all (where nobody's address can be confirmed), the brand's other
// people on record (Hunter's domain search) are tried in turn: partnerships,
// influencer and marketing staff only, a named person each, up to MAX_ALTS,
// each held to the same test (their own address, verified valid). Never a
// general inbox.
const MAX_ALTS = 3;
const _nk = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
async function otherPeople({ domain, person, cand, deps = {} }) {
  const DM = require('./dealMix');
  const search = deps.domainSearch || ((d) => require('./hunterLookup').findDomainEmails(d));
  const h = await search(domain).catch(() => null);
  const list = (h && Array.isArray(h.emails)) ? h.emails : [];
  const seen = new Set([_nk(person && person.name)]);
  const out = [];
  for (const e of list.slice().sort((x, y) => (y.confidence || 0) - (x.confidence || 0))) {
    const name = [e.firstName, e.lastName].filter(Boolean).join(' ').trim();
    if (!e.firstName || !e.lastName || !e.position || String(e.type || '') === 'generic') continue;
    if (seen.has(_nk(name))) continue;
    // A stand-in must be a marketing, partnerships or influencer person by
    // title. Not an owner or chief (Dec 7 2026: the first night offered a
    // "Vice President of Sales" and a large brand's CEO, let through because
    // "president" and "CEO" read as an owner's title).
    if (!DM.contactTitleOk(e.position, { owner: false }).ok) continue;
    seen.add(_nk(name));
    out.push({ name, title: e.position, query: 'marketing', confidence: (e.confidence || 0) >= 80 ? 'high' : 'likely', sourceUrl: e.sourceUrl || null, viaAlternate: true });
    if (out.length >= MAX_ALTS) break;
  }
  return out;
}

async function verifiedAddress(args) {
  const first = await (args._one || _oneAddress)(args);
  if (first.ok || first.stage !== 'email' || first.fault || args.noAlt) return first;
  const f = (first.fin && first.fin.finder) || {};
  const domain = f.domain || null;
  // A catch-all domain confirms nobody: another name there cannot do better.
  if (!domain || f.catchAll || /catch-all/i.test(String(first.why || ''))) return first;
  let alts = [];
  try { alts = await otherPeople({ domain, person: args.person, cand: args.cand, deps: args.deps }); } catch (_) { alts = []; }
  const triedNames = [];
  for (const alt of alts) {
    triedNames.push(alt.name);
    const r = await (args._one || _oneAddress)({ ...args, person: alt, noAlt: true });
    if (r.ok) return { ...r, person: alt, alternate: true, firstWhy: first.why };
  }
  return { ...first, why: first.why + (triedNames.length ? `; ${triedNames.length} other ${triedNames.length === 1 ? 'person' : 'people'} at the brand tried (${triedNames.join(', ')}), none verified` : '; no other named marketing or partnerships contact on record there') };
}

// THE COMPANY IN THE CONTACT'S OWN TITLE (Dec 9 2026). "Senior Brand Manager
// - Rockin' Protein, Shamrock Foods Company": his mailbox is at the company
// that makes the brand, and the lookup asked the brand's domain and a guessed
// parent (Shamrock Farms) instead. The companies a title names, other than
// the brand itself, are looked up and their domains tried too.
function companiesInTitle(title, brand) {
  const t = String(title || '');
  const b = String(brand || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const parts = t.split(/\s+[-|@]\s+|,\s*|\s+at\s+/i).map((x) => x.trim()).filter(Boolean).slice(1);
  return parts.filter((x) => /[A-Z]/.test(x) && x.length >= 3 && !/^(inc|llc|ltd|co)\.?$/i.test(x)
    && !require('./dealMix').contactTitleOk(x).ok
    && x.toLowerCase().replace(/[^a-z0-9]/g, '') !== b).slice(0, 2);
}

async function _oneAddress({ pool, person, cand, agentId, athleteId, more, noAlt }) {
  const DM = require('./dealMix');
  const EF = require('./emailFinder');
  const Q = require('./outreachQueue');
  const ONS = require('./ownerNameSearch');
  const _owner = !!(cand && cand.agentTarget) && !noAlt;   // a stand-in is never accepted on an owner's title
  const _conn = !!(cand && cand.connectorOk) && !noAlt;   // someone who can connect us (Pitch a brand)
  const t = DM.contactTitleOk(person && person.title, { owner: _owner, connector: _conn });
  if (!t.ok) return { ok: false, stage: 'title', why: `${(person && person.name) || 'the contact'}: ${t.why}` };
  const ladder = ONS.attachToLadder({ tiers: [] }, person);
  let fin = null;
  try {
    const deps = { ...EF.liveDeps(pool, { agentId, athleteId, business: cand.brand_name, source: 'nightly' }), corporate: null };
    const _alt = [...((cand && cand.altDomains) || [])];
    for (const co of companiesInTitle(person && person.title, cand && cand.brand_name)) {
      try { const r = await deps.resolveDomain(co, {}); const w = r && r.website; if (w) _alt.push(String(w).replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')); } catch (_) { /* the brand's own domain is still tried */ }
    }
    cand = { ...cand, altDomains: _alt.length ? [...new Set(_alt)] : undefined };
    fin = await EF.finishLadder({ ladder, out: { website: cand.website || null }, ig: null, brand: cand.brand_name, region: '', place: null,
      more: !!more, smart: false, allowGeneral: false, validOnly: true, altDomains: (cand && cand.altDomains) || undefined, acceptFound: !!(cand && cand.requested) }, deps);
  } catch (e) {
    return { ok: false, stage: 'email', fault: e.message, why: 'the email finder failed on our side: ' + e.message };
  }
  // The greeted person's own address, verified (the same test the local
  // lane's five use: jobs/outreachQueue.verifiedNamedEmail).
  const g = Q.greetRowOf(ladder);
  const inbox = Q.inboxOf(ladder);
  const verified = Q.channelFor(ladder, null) === 'email' && !!(g && inbox && g.email
    && String(g.email).toLowerCase() === String(inbox.email).toLowerCase() && g.emailVerify && g.emailVerify.pass);
  const f = (fin && fin.finder) || {};
  if (!verified) {
    return { ok: false, stage: 'email', ladder, fin,
      why: `no verified address for ${person.name} (${person.title}) at ${f.domain || cand.website || 'the brand\'s domain'}: `
        + (f.stop || (fin && fin.verify && fin.verify.why) || 'nothing passed') };
  }
  const gt = DM.contactTitleOk(g.title, { owner: _owner, connector: _conn });
  if (!gt.ok) return { ok: false, stage: 'title', ladder, fin, why: `${g.name}: ${gt.why}` };
  // Found, not confirmed: written down, so the send gate knows this address was let through on purpose.
  if (g.emailVerify && g.emailVerify.unconfirmed) {
    await require('./sendGate').allowFound(pool, { email: g.email, brand: cand.brand_name, agentId, score: f.score }).catch((e) => console.error('[brand-contact] allowFound: ' + e.message));
  }
  return { ok: true, ladder, fin, why: null };
}

module.exports = { verifiedAddress, otherPeople, companiesInTitle, MAX_ALTS };
