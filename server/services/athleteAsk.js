'use strict';
// ── THE ATHLETE TELLS US WHAT THEY WANT (Dec 16 2026) ────────────────────────
//
// Of 43 athletes across the four busiest accounts, none had the brands they
// want on file and five had interests. JohnMark: "the social needs to be
// matched with what they want." The agent texts each athlete one link; the
// athlete answers in a minute, no login: the kinds of brands they would love,
// brands they already use and like, causes, and anything they would never
// promote. The answers go straight onto the athlete's record, where the night
// pitches the listed brands first (services/athleteList, services/proBrands)
// and the fit judge and writer read the rest.
//
// The link is signed with the athlete and the agent; nothing else is shown on
// the page but the athlete's first name and the agency's name.

const crypto = require('crypto');
const BASE = () => (process.env.APP_URL || 'https://mynildash.com').replace(/\/$/, '');
const secret = () => process.env.SESSION_SECRET || 'nildash-ask';
const CATEGORIES = ['Restaurants and food', 'Coffee and drinks', 'Sports drinks and supplements', 'Gyms and fitness', 'Apparel and shoes',
  'Skincare and grooming', 'Hair care', 'Gaming', 'Tech and apps', 'Cars and auto', 'Banks and payments', 'Insurance',
  'Local shops', 'Outdoors and hunting', 'Music and entertainment', 'Travel', 'Health and wellness', 'Home and real estate'];

const sig = (athleteId, agentId) => crypto.createHmac('sha256', secret()).update(`ask:${athleteId}:${agentId}`).digest('hex').slice(0, 24);
function link(athleteId, agentId) { return `${BASE()}/my-brands/${encodeURIComponent(athleteId)}?a=${encodeURIComponent(agentId)}&s=${sig(athleteId, agentId)}`; }
function check(athleteId, agentId, s) {
  const want = sig(athleteId, agentId);
  return typeof s === 'string' && s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want));
}
const clean = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const names = (v, max = 25) => {
  const raw = Array.isArray(v) ? v : String(v || '').split(/[,\n;]/);
  const out = [], seen = new Set();
  for (const x of raw) { const t = clean(x, 80); const k = t.toLowerCase(); if (t && !seen.has(k)) { seen.add(k); out.push(t); } if (out.length >= max) break; }
  return out;
};

// What the page shows: first name and agency only.
async function view(pool, athleteId, agentId) {
  const r = (await pool.query(
    `SELECT a.data, u.agency_name, u.name AS agent FROM athletes a JOIN users u ON u.id = a.agent_id WHERE a.id = $1 AND a.agent_id = $2`,
    [String(athleteId), String(agentId)])).rows[0];
  if (!r) return null;
  const d = r.data || {};
  const list = (v) => (Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? x.brand : x)).filter(Boolean) : names(v));
  return { first: String(d.name || '').split(/\s+/)[0] || 'there', agency: r.agency_name || r.agent || 'your agent', categories: CATEGORIES,
    current: { brands: list(d.athleteBrands), likes: Array.isArray(d.interestCategories) ? d.interestCategories : [], uses: clean(d.productWants, 300),
      causes: clean(d.causes, 300), never: list(d.brandRestrictions), instagram: clean(d.instagramHandle, 60) } };
}

// The athlete's answers onto the record. Brands they name are added to the
// list the night pitches first; nothing they leave blank erases what is there.
async function save(pool, athleteId, agentId, b = {}) {
  const r = (await pool.query(`SELECT data FROM athletes WHERE id = $1 AND agent_id = $2`, [String(athleteId), String(agentId)])).rows[0];
  if (!r) return { ok: false, status: 404, error: 'Not found.' };
  const d = { ...(r.data || {}) };
  const brands = names(b.brands);
  const uses = names(b.uses, 15);
  const likes = (Array.isArray(b.likes) ? b.likes : []).filter((x) => CATEGORIES.includes(x));
  const never = names(b.never, 25);
  if (!brands.length && !uses.length && !likes.length && !never.length && !clean(b.causes, 300)) return { ok: false, status: 400, error: 'Pick at least one kind of brand or name one brand.' };
  const had = (Array.isArray(d.athleteBrands) ? d.athleteBrands : names(d.athleteBrands)).map((x) => (x && typeof x === 'object' ? x.brand : x)).filter(Boolean);
  const merged = names([...had, ...brands, ...uses], 30);
  d.athleteBrands = merged;
  if (likes.length) {
    d.interestCategories = likes;
    d.tags = names([...(Array.isArray(d.tags) ? d.tags : []), ...likes.map((x) => x.toLowerCase())], 30);
  }
  if (uses.length) d.productWants = uses.join(', ').slice(0, 300);
  if (clean(b.causes, 300)) d.causes = clean(b.causes, 300);
  if (never.length) d.brandRestrictions = names([...(Array.isArray(d.brandRestrictions) ? d.brandRestrictions : []), ...never], 30);
  const ig = clean(b.instagram, 60).replace(/^@/, '');
  if (ig && /^[A-Za-z0-9._]{1,30}$/.test(ig) && !d.instagramHandle) d.instagramHandle = ig;
  d.athleteAnsweredAt = new Date().toISOString();
  await pool.query(`UPDATE athletes SET data = $3::jsonb, updated_at = NOW() WHERE id = $1 AND agent_id = $2`, [String(athleteId), String(agentId), JSON.stringify(d)]);
  return { ok: true, brands: merged.length };
}

// The text the agent sends, with the link.
function textFor(first, url, agency) {
  return `Hey ${first}, this is ${agency}. Can you take one minute and tell us which brands you'd love to work with? We'll pitch those for you first: ${url}`;
}

module.exports = { link, check, view, save, textFor, CATEGORIES };
