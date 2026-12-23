'use strict';
// Runs against the local test Postgres. No network: Hunter is stubbed.
//   node tests/portalcontacts.js
//
// THE CONTACTS TAB (services/portalRoom/directory, Dec 15 2026). Sample Agency
// could not find a school's contacts in the Portal Room: the book only opened
// from a client's pipeline. Now every FBS football staff is searchable with no
// client picked, and the people an agent calls get a verified email when the
// school's page prints none.
const _tp = require('path');
const REPO = _tp.join(__dirname, '..') + _tp.sep;
process.env.PGHOST = process.env.PGHOST || '/tmp';
process.env.PGPORT = process.env.PGPORT || '55432';
process.env.PGUSER = process.env.PGUSER || 'postgres';
process.env.PGDATABASE = process.env.PGDATABASE || 'postgres';
const TEST_INIT_WAIT_MS = parseInt(process.env.TEST_INIT_WAIT_MS, 10) || 6000;
const fs = require('fs');
const store = require(REPO + 'server/store.js');
const D = require(REPO + 'server/services/portalRoom/directory.js');

let OUT = [], F = 0;
const ok = (n, c, g) => { if (c) OUT.push('PASS ' + n); else { F++; OUT.push('FAIL ' + n + (g !== undefined ? '  got=' + JSON.stringify(g) : '')); } };
const P = () => store.pool;
const SRC = 'test://portalcontacts';

async function main() {
  await new Promise((r) => setTimeout(r, TEST_INIT_WAIT_MS));
  await D.ensureTable(P());
  const clean = async () => {
    await P().query(`DELETE FROM program_staff WHERE source_url = $1`, [SRC]);
    await P().query(`DELETE FROM portal_found_email WHERE school IN ('Alabama', 'Auburn', 'Ohio State')`);
    await P().query(`DELETE FROM program_staff WHERE school IN ('Alabama', 'Auburn', 'Ohio State') AND sport = 'football'`);
  };
  await clean();
  const add = (school, role, name, title, email, phone) => P().query(
    `INSERT INTO program_staff (school, sport, role, name, title, email, phone, source_url, status) VALUES ($1,'football',$2,$3,$4,$5,$6,$7,'current')`,
    [school, role, name, title, email || null, phone || null, SRC]);
  await add('Alabama', 'head_coach', 'Kalen DeBoer', 'Head Coach', null, null);
  await add('Alabama', 'general_manager', 'Courtney Morgan', 'General Manager', null, null);
  await add('Alabama', 'recruiting', 'Jake Ganus', 'Director of Recruiting', null, '205-000-0001');
  await add('Alabama', 'staff', 'Ryan Grubb', 'Offensive Coordinator / Quarterbacks', null, null);
  await add('Alabama', 'staff', 'Sam Pass', 'Football Analyst', null, null);
  await add('Auburn', 'recruiting', 'Ann Rec', 'Director of Player Personnel and Recruiting', 'arec@auburn.edu', null);
  await add('Auburn', 'staff', 'Bo Coach', 'Wide Receivers Coach', 'bcoach@auburn.edu', null);
  await add('Ohio State', 'recruiting', 'Ohio Rec', 'Director of Recruiting', 'rec.1@osu.edu', null);
  D._reset();

  OUT.push('-- roles --');
  ok('an offensive coordinator is a coordinator', D.roleOf({ role: 'staff', title: 'Offensive Coordinator / Quarterbacks' }) === 'coordinator');
  ok('an analyst is not a coach', D.roleOf({ role: 'staff', title: 'Football Analyst' }) === 'staff');
  ok('an associate head coach is not THE head coach', D.roleOf({ role: 'head_coach', title: 'Associate Head Coach / Wide Receivers' }) === 'position_coach');

  OUT.push('', '-- search --');
  let r = await D.search(P(), store, { school: 'alabama' });
  ok('a school by any spelling opens its staff', r.school === 'Alabama' && r.total === 5, r.total);
  ok('  in calling order: GM, personnel, recruiting, coordinator first', r.people[0].name === 'Courtney Morgan' && r.people[1].name === 'Jake Ganus', r.people.map((p) => p.name));
  r = await D.search(P(), store, { conference: 'SEC', role: 'recruiting' });
  ok('a role across a conference, with no client and no school', r.people.length === 2 && r.people.every((p) => p.conference === 'SEC'), r.people.map((p) => p.school));
  r = await D.search(P(), store, { conference: 'SEC', role: 'recruiting', emailOnly: '1' });
  ok('  "with an email" keeps only those with one', r.people.length === 1 && r.people[0].email === 'arec@auburn.edu');
  r = await D.search(P(), store, {});
  ok('the whole of FBS with no filter is the people you call, not every analyst', !r.people.some((p) => p.name === 'Sam Pass' || p.name === 'Bo Coach'));
  r = await D.search(P(), store, { school: 'Not A School U' });
  ok('an unknown school says so', !!r.notFound && r.total === 0);

  OUT.push('', '-- filling gaps with verified emails --');
  ok('the mail domain is the one the staff page prints', D.mailDomain('Auburn', await D.load(P(), store, { force: true })) === 'auburn.edu');
  ok('  and the university\'s for a page that prints none', D.mailDomain('Alabama', []) === 'ua.edu');
  const asked = [];
  const deps = {
    findEmail: async (f, l, dom) => { asked.push(`${f} ${l}@${dom}`); return l === 'Morgan' ? { email: 'cmorgan@ua.edu', score: 95 } : l === 'Ganus' ? { email: 'jganus@ua.edu', score: 80 } : { email: null }; },
    verifyEmail: async (e) => (e === 'cmorgan@ua.edu' ? { ok: true, status: 'valid', acceptAll: false } : { ok: true, status: 'accept_all', acceptAll: true }),
  };
  const out = await D.fillEmails(P(), store, { schools: ['Alabama', 'Auburn'], deps });
  ok('only people with no email are looked up (none at Auburn, whose page prints them)', asked.every((a) => /@ua\.edu$/.test(a)), asked);
  ok('  only the people an agent calls (not the analyst)', !asked.some((a) => /Pass/.test(a)) && asked.length === 4, asked);
  ok('a verified address is kept', out.found === 1 && out.rejected === 1, out);
  r = await D.search(P(), store, { school: 'Alabama' });
  const gm = r.people.find((p) => p.name === 'Courtney Morgan'), rec = r.people.find((p) => p.name === 'Jake Ganus');
  ok('  and shown, marked verified', gm.email === 'cmorgan@ua.edu' && gm.emailVia === 'verified');
  ok('a catch-all domain\'s guess is NOT shown', !rec.email);
  const again = []; deps.findEmail = async (f, l, dom) => { again.push(l); return { email: null }; };
  await D.fillEmails(P(), store, { schools: ['Alabama'], deps });
  ok('no one is asked twice within 60 days', again.length === 0, again);
  await P().query(`DELETE FROM program_staff WHERE source_url = $1`, [SRC]);
  await add('Alabama', 'general_manager', 'Courtney Morgan', 'General Manager', null, null);
  D._reset();
  r = await D.search(P(), store, { school: 'Alabama' });
  ok('the nightly staff refresh rewriting the school keeps the verified email', (r.people.find((p) => p.name === 'Courtney Morgan') || {}).email === 'cmorgan@ua.edu');

  OUT.push('', '-- wiring --');
  const idx = fs.readFileSync(REPO + 'server/index.js', 'utf8');
  ok('the contacts routes need a signed-in agent with a plan', /app\.get\('\/api\/portal\/contacts', requireAuth, requireAgentSubscription/.test(idx));
  ok('  the email fill is admin-only', /app\.post\('\/api\/admin\/portal\/fill-emails', async \(req, res\) => \{\s*if \(!\(await _statusAdminOk\(req\)\)\)/.test(idx));
  const page = fs.readFileSync(REPO + 'server/views/portal-crm.html', 'utf8');
  ok('the Portal Room has a Contacts tab that works with no client', /data-tab="contacts">Contacts/.test(page) && /if \(t === 'contacts'\) \{ loadContacts\(\); return; \}/.test(page));

  await clean();
  console.log(OUT.join('\n'));
  console.log(`\n${OUT.filter((l) => l.startsWith('PASS')).length} passed, ${F} failed`);
  await store.pool.end().catch(() => {});
  process.exit(F ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
