'use strict';
// ── THE THREE-LANE DEAL MIX (MARKET_MIX_ON) ─────────────────────────────────
//
// The athlete's Market Score tier (services/marketScore) splits the five
// nightly slots between the lanes:
//
//   Local Star   3 local, 2 social (small brands)
//   Rising       2 local, 3 social (small to mid brands)
//   Regional     2 local, 2 social (small to mid), 1 national (mid to national)
//   National     1 local, 2 social (mid to national), 2 national (mid to national)
//
// A lane's seats are a ceiling, not a target to make up from another lane: a
// social seat nobody passes the bar for stays empty, and the night says so.
//
// BRAND SIZE MATCHES THE TIER. small / mid / national, read from what we
// hold: the size the social index recorded for the brand (social_brands.
// brand_size), else how many NIL deals we have logged for it (20 or more is
// national, 3-19 mid). A brand whose size we cannot read is never pitched on
// a size-limited seat, and a household incumbent (services/signingEvidence)
// never at all. A Local Star is never pitched a national brand: not on the
// social seat and not as a chain location in the local lane.
//
// THE SAME BAR ON EVERY LANE. A social or national card is one of:
//   program  the brand's official ambassador / athlete / creator application
//            page: on the brand's own domain or a creator platform it runs its
//            program on, with a program path, verified by the social index
//   email    a NAMED partnerships, influencer or marketing contact with a
//            verified address at the brand's own domain (services/emailFinder:
//            valid only, never a catch-all guess, never a desk inbox)
// Nothing else: no DM, no guessed address, no info@ / partnerships@ inbox.

// ON IN PRODUCTION (Nov 2026: JohnMark wants social brands for every athlete,
// every night). On when MARKET_MIX_ON=1, off when MARKET_MIX_ON=0, and when
// unset: on wherever Railway runs it (it sets RAILWAY_GIT_COMMIT_SHA /
// RAILWAY_ENVIRONMENT_NAME), off in tests and local development.
const ON = () => {
  const v = String(process.env.MARKET_MIX_ON || '').trim();
  if (v === '1') return true;
  if (v === '0') return false;
  return !!(process.env.RAILWAY_GIT_COMMIT_SHA || process.env.RAILWAY_ENVIRONMENT_NAME || process.env.RAILWAY_ENVIRONMENT);
};
const LANES = ['local', 'social', 'national'];

// AT LEAST TWO SOCIAL SEATS FOR EVERY TIER (Nov 2026): social media brands
// are where most athlete deals are done. Was 4+1 and 3+2.
const MIX = Object.freeze({
  // FIVE LOCAL, NO BRAND SEATS (Nov 30 2026). A done-for-you client and a
  // professional athlete get local businesses only: the brand index is
  // ambassador and affiliate programs built for college athletes, and
  // JohnMark does not want a pro applying to be an ambassador. Chosen by
  // the nightly job (jobs/outreachQueue), never stored as a Market Score tier.
  // 3 LOCAL AND 2 BRAND FOR EVERYONE (Dec 17 2026, JohnMark: "I agree, the
  // recommended 3 local and 2 brand pitches per day"). The brand seats take a
  // named brand of any size: the athlete's own list, then the brand library
  // (a contact verified once, reused for every athlete), then the picker. A
  // brand seat nobody could be reached for goes back to local, as always.
  local_only: Object.freeze({ local: 3, social: 0, national: 2 }),
  // A PROFESSIONAL ATHLETE (Nov 30 2026): three national brands chosen for who
  // they are (services/proBrands) and two local institutions. A national seat
  // nobody could be reached for goes back to the local lane, as for any tier.
  pro: Object.freeze({ local: 3, social: 0, national: 2 }),   // Dec 17 2026: 3 local, hometown first
  // A COLLEGE OR HIGH SCHOOL ATHLETE WITH BRANDS THE AGENT NAMED (Nov 30 2026:
  // Zane Hampton asked for Phenom Elite for a high school quarterback). Two
  // seats for the agent's brands, three local; an unfilled brand seat goes back
  // to local as for any tier.
  local_named: Object.freeze({ local: 3, social: 0, national: 2 }),
  // A CONTENT CREATOR: nationally recognised brands only (services/proBrands).
  creator: Object.freeze({ local: 0, social: 0, national: 5 }),
  local_star: Object.freeze({ local: 3, social: 2, national: 0 }),
  rising: Object.freeze({ local: 3, social: 2, national: 0 }),
  regional: Object.freeze({ local: 3, social: 1, national: 1 }),
  national: Object.freeze({ local: 3, social: 0, national: 2 }),
});
const SIZES = Object.freeze({
  local_only: { social: [], national: ['small', 'mid', 'national'] },
  pro: { social: [], national: ['small', 'mid', 'national'] },
  local_named: { social: [], national: ['small', 'mid', 'national'] },
  creator: { social: [], national: ['small', 'mid', 'national'] },
  local_star: { social: ['small'], national: [] },
  rising: { social: ['small', 'mid'], national: [] },
  regional: { social: ['small', 'mid'], national: ['mid', 'national'] },
  national: { social: ['mid', 'national'], national: ['mid', 'national'] },
});
const TIER_LABEL = { local_only: 'Local only', pro: 'Pro', creator: 'Creator', local_named: 'Local + named brands', local_star: 'Local Star', rising: 'Rising', regional: 'Regional', national: 'National' };
const SIZE_WORD = { small: 'a small brand', mid: 'a mid-size brand', national: 'a national brand' };

function mixFor(tier) { return MIX[tier] || MIX.local_star; }
function laneOf(cand) {
  const l = cand && cand.lane;
  if (l === 'social' || l === 'national') return l;
  return 'local';                         // local and hometown share the local seats
}
function lanesFor(tier) {
  const m = mixFor(tier);
  return { local: m.local > 0, social: m.social > 0, national: m.national > 0 };
}

// held: { local, social, national } cards already holding a slot.
// -> what each lane may still place tonight.
function remaining(tier, held) {
  const m = mixFor(tier);
  const h = held || {};
  const out = {};
  for (const l of LANES) out[l] = Math.max(0, m[l] - (Number(h[l]) || 0));
  return out;
}

// ── SIZE ────────────────────────────────────────────────────────────────────
// -> { size: 'small'|'mid'|'national'|'incumbent'|null, why }
function sizeOf(cand) {
  const c = cand || {};
  const name = c.brand_name || c.brand || '';
  // A BRAND NAMED FOR THIS ATHLETE (services/proBrands): the agent's own
  // target or one chosen for who the athlete is. The household-incumbent rule
  // is for college athletes with small followings; a pro's agent decides.
  if (c.agentTarget) return { size: 'national', why: 'named for this athlete' };
  let inc = null;
  try { inc = require('./signingEvidence').incumbent(name); } catch (_) { inc = null; }
  if (inc) return { size: 'incumbent', why: `a household incumbent (${inc})` };
  if (c.lane === 'local' || c.lane === 'hometown') {
    let chain = null;
    try { chain = require('./nationalChains').isChainLocation(name); } catch (_) { chain = null; }
    if (chain) return { size: 'national', why: `a national chain location (${chain})` };
    return { size: 'small', why: 'a local business' };
  }
  const recorded = String(c.brandSize || '').toLowerCase();
  if (recorded === 'national' || recorded === 'global') return { size: 'national', why: 'sized national by the social index' };
  if (recorded === 'small') return { size: 'small', why: 'sized small by the social index' };
  if (recorded === 'mid' || recorded === 'regional' || recorded === 'growth') return { size: 'mid', why: `sized ${recorded} by the social index` };
  const deals = Number(c.dealCount);
  if (Number.isFinite(deals) && deals >= 20) return { size: 'national', why: `${deals} logged NIL deals` };
  if (Number.isFinite(deals) && deals >= 3) return { size: 'mid', why: `${deals} logged NIL deals` };
  return { size: null, why: 'no size recorded for this brand and fewer than 3 logged NIL deals' };
}

// May this candidate take a seat on this tier's lane? -> { ok, why, size }
// NOT A BRAND (Dec 9 2026). A creator's backup list held "local gym
// franchise", "LSU" and "Multiple: Puma, JBL, Amazon, Meta, Samsung": a
// description, a school and a list, none of them one business to write to.
function notABrand(name) {
  const n = String(name || '').trim();
  if (!n) return 'no name';
  if (/^(multiple|various|several|many|other|misc)\b|^(a|an|the)\s+(local|small|regional)\b|^local\s/i.test(n)) return 'a description, not one business';
  if ((n.match(/,/g) || []).length >= 2 || /:\s*\S+,/.test(n)) return 'a list of brands, not one business';
  if (/^[a-z][a-z\s]+$/.test(n) && n.split(/\s+/).length >= 2) return 'a description, not one business';
  if (/^(university|college) of\b|\b(university|high school)$|\bstate (university|college)$|^[A-Z][\w.&' -]* (college|academy)$/i.test(n) && !/\b(hunks|hauling|junk|bar|grill|pizza|store|shop|cafe|coffee|gym|fitness)\b/i.test(n) || /^(LSU|USC|UCLA|TCU|SMU|BYU|UCF|UNLV|UTEP|FIU|FAU|OSU|MSU|ASU)$/.test(n)) return 'a school, not a sponsor';
  return null;
}

function seatOk(tier, cand) {
  const lane = laneOf(cand);
  const label = TIER_LABEL[tier] || tier;
  const nb = lane !== 'local' && lane !== 'hometown' ? notABrand((cand || {}).brand_name || (cand || {}).brand) : null;
  if (nb) return { ok: false, size: null, why: nb };
  const s = sizeOf(cand);
  if (s.size === 'incumbent') return { ok: false, size: s.size, why: `${s.why}: never pitched` };
  if (lane === 'local') {
    if (tier === 'local_star' && s.size === 'national') return { ok: false, size: s.size, why: `${s.why}; a Local Star is never pitched a national brand` };
    return { ok: true, size: s.size, why: null };
  }
  const allowed = (SIZES[tier] || SIZES.local_star)[lane] || [];
  if (!allowed.length) return { ok: false, size: s.size, why: `a ${label} has no ${lane} seats` };
  // EVERY SIZE WELCOME, SO NO SIZE NEEDED (Dec 9 2026). A Creator's or a
  // pro's national seats take small, mid and national brands alike, and an
  // unrecorded size refused every brand Cameron Schmidt and Cayden Kubler
  // were offered. Household incumbents are still caught above.
  if (!s.size && ['small', 'mid', 'national'].every((x) => allowed.includes(x))) return { ok: true, size: null, why: null };
  if (!s.size) return { ok: false, size: null, why: `${s.why}, so it cannot be matched to a ${label}` };
  if (!allowed.includes(s.size)) {
    return { ok: false, size: s.size, why: `${SIZE_WORD[s.size]} (${s.why}); a ${label}'s ${lane} seats take ${allowed.map((x) => SIZE_WORD[x].replace(/^an? /, '')).join(' or ')}` };
  }
  return { ok: true, size: s.size, why: null };
}

// ── THE OFFICIAL APPLICATION PAGE ───────────────────────────────────────────
// Creator platforms brands run their ambassador programs on.
const PROGRAM_HOSTS = /(^|\.)(grin\.co|grin\.live|aspire\.io|aspireiq\.com|creatoriq\.com|impact\.com|upfluence\.com|refersion\.com|shareasale\.com|collabs\.shopify\.com|goaffpro\.com|uppromote\.com|superfiliate\.com|social-snowball\.com|levanta\.io|partnerize\.com|awin\.com|tapfiliate\.com|influence\.co)$/i;
const PROGRAM_PATH = /(ambassador|athlete|creator|partner|affiliate|apply|application|program|collab|influencer|\bnil\b|sponsor|team-?[a-z]*-?rep|brand-?rep)/i;
function rootOf(host) {
  const h = String(host || '').toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  try { return require('./emailTier').rootDomain(h) || h; } catch (_) { return h.split('.').slice(-2).join('.'); }
}
function hostOf(u) { try { return new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u).hostname.toLowerCase(); } catch (_) { return ''; } }

// url: the candidate page; website: the brand's own site (or null).
// -> { ok, why }
function isOfficialProgramPage(url, website) {
  const u = String(url || '').trim();
  if (!u) return { ok: false, why: 'no application page' };
  let parsed;
  try { parsed = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u); } catch (_) { return { ok: false, why: 'not a valid address' }; }
  const host = parsed.hostname.toLowerCase();
  const path = decodeURIComponent(parsed.pathname + parsed.search).toLowerCase();
  const sub = host.split('.').slice(0, -2).join('.');
  const onPlatform = PROGRAM_HOSTS.test(host);
  const own = website ? rootOf(hostOf(website)) : null;
  const onOwn = !!own && rootOf(host) === own;
  if (!onPlatform && !onOwn) {
    return { ok: false, why: own ? `${host} is not ${own} or a creator platform` : `${host} is not a creator platform and the brand's own site is not known` };
  }
  if (!PROGRAM_PATH.test(path) && !PROGRAM_PATH.test(sub) && !onPlatform) {
    return { ok: false, why: `${host}${parsed.pathname} is not an ambassador or athlete program page` };
  }
  if (onOwn && (parsed.pathname === '/' || parsed.pathname === '') && !PROGRAM_PATH.test(sub)) {
    return { ok: false, why: 'the brand\'s home page, not an application page' };
  }
  return { ok: true, why: null };
}
// The candidate's official page or null. Only the index's VERIFIED page
// (social_brands.proof_url) is a candidate: the scout's fallback to the
// brand's website is not an application page.
function officialPageOf(cand) {
  const c = cand || {};
  const url = c.proofUrl || null;
  if (!url) return { url: null, why: 'no verified application page in the social index' };
  const v = isOfficialProgramPage(url, c.website || null);
  return v.ok ? { url, why: null } : { url: null, why: v.why };
}

// ── THE CONTACT ─────────────────────────────────────────────────────────────
// A BRAND MANAGER IS THE MARKETING CONTACT (Dec 8 2026). "Senior Brand
// Manager - Rockin' Protein" is the person who runs that brand's marketing,
// and the list refused him because the word marketing was not in the title.
// The people who run a brand, its social, its communications and its
// promotions are who a sponsorship email is for.
const CONTACT_TITLE = /\b(partnerships?|partner (marketing|relations|manager|lead)|influencer|marketing|sponsorships?|ambassadors?|creator|affiliate|nil|athlete (marketing|relations|partnerships)|brand (manager|management|director|lead|strategy|strategist|activation|development|communications?|engagement|experience)|(head|director|vp|vice president|chief|manager) of brand|chief brand officer|cmo|social media|communications?|public relations|community (manager|director|lead|engagement|relations)|promotions?|activations?|experiential|consumer engagement|advertising|growth|content (manager|director|lead|strategist|marketing)|digital (manager|director|lead|strategist|media))\b/i;
const NOT_A_LEAD = /\b(intern|internship|student|volunteer|trainee|apprentice)\b/i;
// A brand the agent named (services/proBrands) may be a ten-person company
// whose founder signs every partnership: there, the owner is the right person.
const OWNER_TITLE = /\b(founder|co-?founder|owner|ceo|chief executive|president|principal|managing (director|partner))\b/i;
// ── SOMEONE WHO CAN CONNECT US (Dec 21 2026) ─────────────────────────────────
// Pitch a brand, when the brand has no partnerships or marketing person on
// record: JohnMark, "just because there's no marketing or partnership contact
// doesn't mean we can't get another contact that can connect us to them". A
// connector gets a short note asking them to pass it on. Anyone in
// communications, PR, community, social, events, sales or business
// development, an owner or executive, or a senior person in another team; never
// engineering, finance, legal, HR, IT, support or a junior role.
const NOT_A_CONNECTOR = /\b(engineer\w*|software|developer|devops|data scien\w*|finance|financial|accounting|accountant|payroll|controller|legal|counsel|attorney|paralegal|compliance|human resources|hr|recruit\w*|talent acquisition|it|information technology|security|warehouse|logistics|driver|technician|mechanic|nurse|clinical|medical|assistant|associate|clerk|cashier|receptionist|customer service|support|billing|collections?|procurement|purchasing|quality|maintenance|facilities)\b/i;
function connectorTitleOk(title) {
  const t = String(title || '').trim();
  if (!t) return { ok: false, why: 'no title recorded for the contact' };
  if (NOT_A_LEAD.test(t) || NOT_A_CONNECTOR.test(t)) return { ok: false, why: `"${t}" is not someone who can pass a partnership along` };
  return { ok: true, why: null };
}
function contactTitleOk(title, { owner = false, connector = false } = {}) {
  const t = String(title || '').trim();
  if (!t) return { ok: false, why: 'no title recorded for the contact' };
  if (NOT_A_LEAD.test(t)) return { ok: false, why: `"${t}" is not a lead who can sign a partnership` };
  if (owner && OWNER_TITLE.test(t)) return { ok: true, why: null };
  if (connector && !CONTACT_TITLE.test(t)) return connectorTitleOk(t);
  if (!CONTACT_TITLE.test(t)) return { ok: false, why: `"${t}" is not a partnerships, influencer or marketing contact` };
  return { ok: true, why: null };
}

// ── WHAT HOLDS A SLOT ───────────────────────────────────────────────────────
// Under EMAIL_FIVE_ON a verified email card holds a slot (as before), and so
// does a program card on an official application page. Off: every queued
// card holds its slot.
function holdsUnderMix(row, { five } = {}) {
  if (!row) return false;
  if (!five) return true;
  if (row.channel === 'email' && row.email_verified === true) return true;
  if (row.channel === 'program' && row.program_url) {
    try { const p = new URL(row.program_url); return PROGRAM_PATH.test(p.pathname + p.search) || PROGRAM_HOSTS.test(p.hostname); } catch (_) { return false; }
  }
  return false;
}
function heldByLane(rows, opts) {
  const out = { local: 0, social: 0, national: 0 };
  for (const r of rows || []) if (holdsUnderMix(r, opts)) out[laneOf(r)]++;
  return out;
}

// The columns a mix card records (also added at boot, server/store.js).
let _cols = null;
function ensureColumns(pool) {
  if (_cols) return _cols;
  _cols = (async () => {
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS market_tier TEXT`);
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS brand_size TEXT`);
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS fit_reasons JSONB`);
    await pool.query(`ALTER TABLE outreach_queue ADD COLUMN IF NOT EXISTS backfill_for TEXT`);
  })().catch((e) => { _cols = null; throw e; });
  return _cols;
}

function describe(tier, rem) {
  const m = mixFor(tier);
  const sz = SIZES[tier] || SIZES.local_star;
  const parts = [`${m.local} local`];
  if (m.social) parts.push(`${m.social} social (${sz.social.join('/')})`);
  if (m.national) parts.push(`${m.national} national (${sz.national.join('/')})`);
  return `${TIER_LABEL[tier] || tier}: ${parts.join(', ')}` + (rem ? `; open tonight: ${LANES.map((l) => `${rem[l]} ${l}`).join(', ')}` : '');
}

module.exports = { notABrand,
  ON, MIX, SIZES, LANES, TIER_LABEL, mixFor, laneOf, lanesFor, remaining, sizeOf, seatOk,
  isOfficialProgramPage, officialPageOf, contactTitleOk, connectorTitleOk, holdsUnderMix, heldByLane, describe, ensureColumns,
  PROGRAM_HOSTS, PROGRAM_PATH, CONTACT_TITLE,
};
