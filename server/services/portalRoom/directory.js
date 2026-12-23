'use strict';
// ── THE CONTACTS TAB: EVERY FBS FOOTBALL STAFF, SEARCHABLE (Dec 15 2026) ─────
//
// The contact book (contacts.js) only opened from a client's pipeline, one
// school at a time, for his position. An agency could not find it, and on the
// call neither could we. This is the same program map (program_staff, built
// off each school's own football staff page) as a directory an agent can open
// with no client picked: search a school, or every recruiting coordinator in
// the SEC, and copy the email.
//
// FILLING THE GAPS. Many staff pages print no emails (Alabama, Georgia, Texas,
// Michigan...). For the people an agent actually calls (GM, personnel,
// recruiting, head coach, coordinators), fillEmails asks Hunter for that
// named person at the school's own .edu domain and keeps the address ONLY when
// Hunter's verifier says it is a real, deliverable mailbox (not catch-all).
// Those are kept in portal_found_email, apart from program_staff, so the
// nightly staff refresh (staffRefresh) cannot wipe them, and each one is shown
// as "verified, not printed on the staff page".

const Schools = require('./schools');

const ROLE_ORDER = ['gm', 'personnel', 'recruiting', 'coordinator', 'position_coach', 'head_coach', 'collective', 'staff'];
const ROLE_LABEL = {
  gm: 'GM / football ops', personnel: 'Player personnel', recruiting: 'Recruiting', coordinator: 'Coordinator',
  position_coach: 'Position coach', head_coach: 'Head coach', collective: 'NIL collective', staff: 'Other staff',
};
// Who fillEmails looks up: the people an agent calls about a portal player.
const CALL_ROLES = new Set(['gm', 'personnel', 'recruiting', 'coordinator', 'head_coach']);

const ALL_FCS = 'FCS (all)';
const NOT_COACH = /analyst|graduate assistant|\bga\b|quality control|intern|student/i;
function roleOf(r) {
  const t = String(r.title || '');
  if (r.role === 'general_manager') return 'gm';
  if (r.role === 'player_personnel') return 'personnel';
  if (r.role === 'recruiting') return 'recruiting';
  if (r.role === 'collective_director') return 'collective';
  const assocHc = /assistant head coach|associate head coach/i.test(t);
  if (!assocHc && (r.role === 'head_coach' || /\bhead\s+(football\s+)?coach\b/i.test(t))) return 'head_coach';
  if (/coordinator/i.test(t) && /offensive|defensive|special teams/i.test(t) && !/assistant (offensive|defensive|special teams) coordinator/i.test(t) && !NOT_COACH.test(t)) return 'coordinator';
  if (/\bcoach\b/i.test(t) && !NOT_COACH.test(t)) return 'position_coach';
  return 'staff';
}

let _ready = null;
function ensureTable(pool) {
  if (!_ready) {
    _ready = pool.query(`CREATE TABLE IF NOT EXISTS portal_found_email (
      school TEXT NOT NULL, name TEXT NOT NULL, email TEXT, score INT, status TEXT,
      checked_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (school, name))`).catch((e) => { _ready = null; throw e; });
  }
  return _ready;
}

// All current football staff, with any verified address we found, cached a
// few minutes: 8,000 rows is one query, and the tab filters in memory.
let _cache = { at: 0, rows: null };
const CACHE_MS = 5 * 60 * 1000;
async function load(pool, store, { force } = {}) {
  if (!force && _cache.rows && Date.now() - _cache.at < CACHE_MS) return _cache.rows;
  await ensureTable(pool).catch(() => {});
  const staff = await store.getProgramStaff(null, 'football').catch(() => []);
  const found = new Map((await pool.query(`SELECT school, name, email FROM portal_found_email WHERE email IS NOT NULL`).catch(() => ({ rows: [] }))).rows
    .map((f) => [f.school + '|' + f.name.toLowerCase(), f.email]));
  const contacts = new Map((await pool.query(`SELECT * FROM program_contact WHERE sport = 'football'`).catch(() => ({ rows: [] }))).rows.map((c) => [c.school, c]));
  const rows = [];
  for (const r of staff) {
    if ((r.status || 'current') !== 'current') continue;
    const info = Schools.info(r.school) || {};
    const printed = r.email ? String(r.email).toLowerCase() : null;
    const ours = !printed ? found.get(r.school + '|' + String(r.name || '').toLowerCase()) || null : null;
    rows.push({
      school: r.school, conference: info.conference || 'Group of 5', level: info.level || null, state: info.state || null,
      name: r.name, title: r.title || null, role: roleOf(r),
      email: printed || ours, emailVia: printed ? 'staff page' : ours ? 'verified' : null,
      emailNote: printed && !require('./contacts').emailIsTheirs(printed, r.name) ? 'Listed by his name; likely reaches his assistant or office' : null,
      phone: r.phone || null, source: r.source_url || null,
    });
  }
  _cache = { at: Date.now(), rows, contacts };
  return rows;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();

// -> { people, total, schools, withEmail, school (when one), office, collective, recruitingEmail }
async function search(pool, store, q = {}) {
  const rows = await load(pool, store);
  const school = q.school ? (Schools.canonical(q.school) || null) : null;
  if (q.school && !school) return { people: [], total: 0, schools: 0, withEmail: 0, notFound: `No FBS or FCS school matched "${String(q.school).slice(0, 60)}"` };
  const conf = q.conference ? String(q.conference) : null;
  const role = q.role && ROLE_LABEL[q.role] ? q.role : null;
  const text = norm(q.q);
  const emailOnly = q.emailOnly === true || q.emailOnly === '1' || q.emailOnly === 'true';
  let list = rows.filter((r) => (!school || r.school === school) && (!conf || r.conference === conf || (conf === ALL_FCS && r.level === 'FCS')) && (!role || r.role === role)
    && (!emailOnly || !!r.email) && (!text || norm([r.name, r.title, r.school].join(' ')).includes(text)));
  // A WHOLE-FBS LIST IS NOT A CONTACT BOOK. No school and no role: the people
  // an agent calls, not every analyst and equipment manager in the country.
  if (!school && !role && !text) list = list.filter((r) => CALL_ROLES.has(r.role));
  list.sort((a, b) => a.school.localeCompare(b.school) || ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || (b.email ? 1 : 0) - (a.email ? 1 : 0) || a.name.localeCompare(b.name));
  const limit = Math.min(parseInt(q.limit, 10) || 400, 2000);
  const out = {
    people: list.slice(0, limit).map((r) => ({ ...r, roleLabel: ROLE_LABEL[r.role] })),
    total: list.length, schools: new Set(list.map((r) => r.school)).size, withEmail: list.filter((r) => r.email).length,
    school, conference: conf, role,
  };
  if (school) {
    const c = (_cache.contacts && _cache.contacts.get(school)) || null;
    out.office = c && (c.office_phone || c.football_office_phone) ? (c.office_phone || c.football_office_phone) : null;
    out.recruitingEmail = c && c.recruiting_email ? c.recruiting_email : null;
    out.collective = c && (c.collective_name || c.collective_email) ? { name: c.collective_name || null, email: c.collective_email || null } : null;
    out.checkedAt = await require('./staffRefresh').checkedAt(pool, school).catch(() => null);
  }
  return out;
}

function meta() {
  const all = Schools.all();
  return { schools: all.map((s) => s.name), conferences: ['SEC', 'Big Ten', 'Big 12', 'ACC', 'Independent', 'Group of 5', ALL_FCS, ...Schools.FCS_CONFERENCES],
    roles: ROLE_ORDER.map((k) => ({ key: k, label: ROLE_LABEL[k] })) };
}

// THE SCHOOL'S MAIL DOMAIN. The domain most of its printed staff emails use
// (Alabama's football staff are @ia.ua.edu, not @ua.edu); for a school whose
// page prints none, the university's own domain, from this list.
const EDU = {
  Alabama: 'ua.edu', 'Arizona State': 'asu.edu', Georgia: 'uga.edu', 'Georgia State': 'gsu.edu', Illinois: 'illinois.edu',
  'Kansas State': 'ksu.edu', 'Louisiana-Monroe': 'ulm.edu', 'Louisiana Tech': 'latech.edu', Michigan: 'umich.edu', Minnesota: 'umn.edu',
  Navy: 'usna.edu', 'North Carolina': 'unc.edu', Tennessee: 'utk.edu', Texas: 'utexas.edu', 'Texas Tech': 'ttu.edu', Utah: 'utah.edu',
  'Colorado State': 'colostate.edu', 'Florida State': 'fsu.edu', 'Notre Dame': 'nd.edu', Oklahoma: 'ou.edu', Oregon: 'uoregon.edu',
  'South Carolina': 'sc.edu', 'Southern Miss': 'usm.edu', 'Texas State': 'txstate.edu', UAB: 'uab.edu', 'Washington State': 'wsu.edu', Wisconsin: 'wisc.edu',
};
function mailDomain(school, rows) {
  const tally = new Map();
  for (const r of rows || []) {
    if (r.school !== school || r.emailVia !== 'staff page' || !r.email) continue;
    const d = String(r.email).split('@')[1];
    if (d && !/gmail|yahoo|outlook|hotmail|icloud/i.test(d)) tally.set(d, (tally.get(d) || 0) + 1);
  }
  const top = [...tally.entries()].sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : (EDU[school] || null);
}

// ── FILLING THE GAPS WITH VERIFIED ADDRESSES ────────────────────────────────
// For each school with fewer than `under` emails, the call roles with no
// printed email: Hunter Email Finder at the school's .edu domain, then
// Hunter's verifier. Kept only when the verifier says valid and the domain is
// not catch-all. A person already asked about is not asked again for 60 days.
// deps (tests): { findEmail, verifyEmail, domainOf }
async function fillEmails(pool, store, { under = 5, schools: only = null, maxPeople = 300, deps = {} } = {}) {
  await ensureTable(pool);
  const H = require('../hunterLookup');
  const findEmail = deps.findEmail || H.findEmail;
  const verifyEmail = deps.verifyEmail || H.verifyEmail;
  const rows = await load(pool, store, { force: true });
  const domainOf = deps.domainOf || ((school) => mailDomain(school, rows));
  const bySchool = new Map();
  for (const r of rows) { if (!bySchool.has(r.school)) bySchool.set(r.school, []); bySchool.get(r.school).push(r); }
  const asked = new Set((await pool.query(`SELECT school || '|' || LOWER(name) AS k FROM portal_found_email WHERE checked_at > NOW() - INTERVAL '60 days'`)).rows.map((x) => x.k));
  const out = { schools: 0, asked: 0, found: 0, rejected: 0, noDomain: [], stopped: null, bySchool: {} };
  const targets = [...bySchool.entries()].filter(([s, list]) => (!only || only.includes(s)) && list.filter((r) => r.email).length < under);
  for (const [school, list] of targets) {
    const dom = domainOf(school);
    if (!dom) { out.noDomain.push(school); continue; }
    out.schools++;
    const people = list.filter((r) => CALL_ROLES.has(r.role) && !r.email && !asked.has(school + '|' + r.name.toLowerCase()));
    for (const p of people) {
      if (out.asked >= maxPeople) { out.stopped = `stopped at ${maxPeople} people`; break; }
      const parts = String(p.name).replace(/\b(jr|sr|ii|iii|iv)\.?$/i, '').trim().split(/\s+/);
      if (parts.length < 2) continue;
      out.asked++;
      const f = await findEmail(parts[0], parts[parts.length - 1], dom).catch((e) => ({ email: null, fault: { reason: e.message } }));
      if (f && (f.budget || f.fault)) { out.stopped = (f.why || (f.fault && f.fault.reason) || 'Hunter stopped'); break; }
      let email = f && f.email ? String(f.email).toLowerCase() : null, status = f && f.email ? 'candidate' : 'none';
      if (email) {
        const v = await verifyEmail(email).catch(() => ({ ok: false }));
        if (v && v.ok && v.status === 'valid' && !v.acceptAll) status = 'valid';
        else { status = (v && v.status) || 'unverified'; email = null; out.rejected++; }
      }
      await pool.query(`INSERT INTO portal_found_email (school, name, email, score, status, checked_at) VALUES ($1,$2,$3,$4,$5,NOW())
        ON CONFLICT (school, name) DO UPDATE SET email = EXCLUDED.email, score = EXCLUDED.score, status = EXCLUDED.status, checked_at = NOW()`,
      [school, p.name, email, f && typeof f.score === 'number' ? f.score : null, status]);
      if (email) { out.found++; out.bySchool[school] = (out.bySchool[school] || 0) + 1; }
    }
    if (out.stopped) break;
  }
  _cache = { at: 0, rows: null };
  return out;
}

module.exports = { mailDomain, EDU, roleOf, load, search, meta, fillEmails, ensureTable, ROLE_ORDER, ROLE_LABEL, CALL_ROLES, _reset: () => { _cache = { at: 0, rows: null }; } };
